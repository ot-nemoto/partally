import { roundEndsAt, roundRevealEndsAt } from "@partally/shared";
import type { Repository, RoundRecord } from "./repository.js";
import type { createRoundExpiry } from "./round-expiry.js";

/**
 * 制限時間のあるラウンドの見張り（#443）。誰も画面を開いていなくても、時間で進める。
 * 「確認 → 返された時刻まで待つ → 確認」を、Step Functions（infra/lib/partally-stack.ts の RoundTimer）が繰り返す。
 * 毎回ラウンドの今の状態を読むので、手で次の問題へ進めても待ち直し、終了したり下書きに戻したりしていれば止まる
 */
export interface RoundTimerInput {
  roundId: string;
  /** 見張りを始めたときの開始の時刻と制限時間。違っていれば、開始し直したか時間を変えていて、新しい見張りがいる */
  openedAt: string;
  timeLimitSeconds: number;
}

export type RoundTimerResult = RoundTimerInput & ({ done: true } | { done: false; waitUntil: string });

/** 終了できない問題などで進められないときに、もう一度確かめるまでの間 */
const BLOCKED_RETRY_MS = 60_000;
/** 進められないまま制限時間からこの間がたったら、見張りをやめる（止めたまま忘れたとき。後は画面からの確認で進む） */
const BLOCKED_GIVE_UP_MS = 6 * 60 * 60_000;
/** 待つ時間の下限（時計のずれで、続けて何度も確かめないように） */
const MIN_WAIT_MS = 1_000;
/** Step Functions は待つ時刻のミリ秒を切り捨てるので、早く起きないよう秒に切り上げて渡す */
const toWaitUntil = (ms: number) => new Date(Math.ceil(ms / 1000) * 1000).toISOString();

/** 見張りに渡すもの。開始中でないか、制限時間が無ければ undefined */
export function roundTimerInput(round: RoundRecord): RoundTimerInput | undefined {
  const { roundId, openedAt, timeLimitSeconds } = round;
  if (round.status !== "open" || !openedAt || !timeLimitSeconds) return undefined;
  return { roundId, openedAt, timeLimitSeconds };
}

/** 1 回の確認。時間を過ぎていれば進め、次に確かめる時刻を返す */
export async function checkRoundTimer(
  deps: {
    repo: Pick<Repository, "getRound">;
    now: () => Date;
    expireRound: ReturnType<typeof createRoundExpiry>["expireRound"];
  },
  { roundId, openedAt, timeLimitSeconds }: RoundTimerInput,
): Promise<RoundTimerResult> {
  const input = { roundId, openedAt, timeLimitSeconds };
  /**
   * 見張っているラウンドのままなら、次に確かめる時刻。ふつうは今の問題（まとめて出すならラウンド）が終わる時刻で、
   * 時間になった後に答えを出している間（#482）は、答えを出し終えて次の問題を出す時刻
   */
  const deadlineOf = (round: RoundRecord | undefined, at: number) => {
    if (round?.openedAt !== openedAt || round.timeLimitSeconds !== timeLimitSeconds) return undefined;
    const endsAt = roundEndsAt(round);
    const revealEndsAt = roundRevealEndsAt(round);
    if (endsAt && revealEndsAt && Date.parse(endsAt) <= at && at < Date.parse(revealEndsAt)) return revealEndsAt;
    return endsAt;
  };

  const round = await deps.repo.getRound(roundId);
  if (!deadlineOf(round, deps.now().getTime())) return { ...input, done: true };
  const checkedAt = deps.now().getTime();
  const result = await deps.expireRound(round);
  // 答えを出し始めた時点で答えを出す時間も過ぎていたら（確かめるのが遅れた・答えを出す時間が短い）、待たずに次の問題を出す
  if (result === "revealing") {
    const revealing = await deps.repo.getRound(roundId);
    const until = revealing && roundRevealEndsAt(revealing);
    if (until && deps.now().toISOString() >= until) await deps.expireRound(revealing);
  }
  // 進めた後（画面からの確認が先に進めたときも）の、次に確かめる時刻
  const now = deps.now().getTime();
  const endsAt = deadlineOf(await deps.repo.getRound(roundId), now);
  if (!endsAt) return { ...input, done: true };
  const remaining = Date.parse(endsAt) - now;
  if (remaining <= -BLOCKED_GIVE_UP_MS) {
    console.warn(`ラウンド ${roundId} は終了できない問題があって進められないため、見張りをやめました`);
    return { ...input, done: true };
  }
  // 確かめる間に時間になっただけなら、進められない問題があるのではないので、すぐに確かめ直す
  const blocked = Date.parse(endsAt) <= checkedAt;
  const wait = blocked ? BLOCKED_RETRY_MS : Math.max(remaining, MIN_WAIT_MS);
  return { ...input, done: false, waitUntil: toWaitUntil(now + wait) };
}
