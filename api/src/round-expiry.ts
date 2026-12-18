import {
  gameConfirmProblem,
  gameStartProblem,
  type RandomInt,
  roundEndsAt,
  roundProgress,
  roundRevealEndsAt,
  shuffle,
} from "@partally/shared";
import { currentAnswers } from "./current-answers.js";
import {
  type GameRecord,
  InvalidStateError,
  NotFoundError,
  type Repository,
  type RoundRecord,
  type RoundStep,
} from "./repository.js";

/** 制限時間で抽選を終えるとき、直前の参加の保存を待つのは、終了の時刻からこの間だけ */
const LOTTERY_SETTLE_WINDOW_MS = 5_000;

export interface RoundExpiryDeps {
  repo: Repository;
  now: () => Date;
  rand: RandomInt;
  settle: () => Promise<void>;
}

/** 制限時間になったラウンドを進める処理。API（画面からの確認）と、見張りの Lambda（#443）で同じものを使う */
export function createRoundExpiry({ repo, now, rand, settle }: RoundExpiryDeps) {
  /** 抽選の順番を決める。紐づけを解除した人（会場を離れた人）は除き、userId で並べてから並べ替える */
  const drawLottery = async (entrants: string[]) => {
    const active = (await repo.getUsers(entrants)).filter((u) => u.status === "active").map((u) => u.userId);
    return shuffle(active.sort(), rand);
  };

  /**
   * 制限時間を過ぎた開始中のラウンドを進める（#380）。まとめて出すラウンドは、時間になった時刻で全問とラウンドを終了する。
   * 1 問ずつ出すラウンドは、出している問題を時間になった時刻で終了して次の問題を出し、最後の問題ならラウンドも終了する（#421）。
   * 次の問題の時間は、実際に出した今の時刻から数える（1 回に進むのは 1 問だけで、答える時間が短くならないように）。
   * 1 問ずつ出すラウンドで答えを出す時間があり（#482）、次の問題があれば、時間になったら今の問題だけを終了し（出している問題が無い状態）、
   * 答えを出し終える時刻（roundRevealEndsAt）になってから次の問題を出す。
   * したことを返す（ended: ラウンドを終了した、advanced: 次の問題に切り替えた、revealing: 今の問題を終了して答えを出し始めた、
   * undefined: 何もしていない）。
   * 同時に何人が呼んでも、条件付きの書き込みで 1 回だけ進める（先を越されたら undefined）。
   * 終了できない問題（枠の無い結果入力など）や、出せない次の問題があれば進めない（答えは時刻で断るので、結果は変わらない）
   */
  const expireRound = async (
    round: RoundRecord | undefined,
  ): Promise<"ended" | "advanced" | "revealing" | undefined> => {
    const endsAt = round ? roundEndsAt(round) : undefined;
    if (!round || !endsAt || now().toISOString() < endsAt) return undefined;
    const games = (await Promise.all(round.gameIds.map((id) => repo.getGame(id)))).filter(
      (g): g is GameRecord => g !== undefined,
    );
    const sequential = round.mode === "sequential";
    const { current, next } = roundProgress(games);
    // 答えを出す時間（#482）: 次の問題があれば、今の問題を終えて答えを出し、その時間がたつまで次の問題を出さない
    const revealEndsAt = sequential && next ? roundRevealEndsAt(round) : undefined;
    if (revealEndsAt && !current && now().toISOString() < revealEndsAt) return undefined;
    const revealing = revealEndsAt !== undefined && current !== undefined;
    const ending = sequential ? (current ? [current] : []) : games;
    if (ending.some((g) => gameConfirmProblem(g))) return undefined;
    if (sequential && next && !revealing && gameStartProblem(next)) return undefined;
    // 抽選は、終了の時刻までに参加した人で順番を決める。終了の時刻の直後だけ、直前に受け付けた参加の保存を少し待つ
    // （時間になった瞬間は参加者の確認が重なるので、それより後は待たない）
    const lotteries = ending.filter((g) => g.format === "lottery");
    const entryOf = async (g: GameRecord) =>
      currentAnswers(g, await repo.listGameAnswersByGame(g.gameId)).filter((a) => a.entry && a.answeredAt <= endsAt);
    const first = await Promise.all(lotteries.map(entryOf));
    const wait = lotteries.length > 0 && now().getTime() - Date.parse(endsAt) < LOTTERY_SETTLE_WINDOW_MS;
    if (wait) {
      await settle();
      // 待つ間に幹事が下書きに戻して開始し直す・次の問題へ進む・制限時間を直すなどしていたら、古い時刻で終えない
      const fresh = await repo.getRound(round.roundId);
      if (!fresh || roundEndsAt(fresh) !== endsAt) return undefined;
    }
    const second = wait ? await Promise.all(lotteries.map(entryOf)) : first;
    const drawOrders: Record<string, string[]> = {};
    for (const [i, game] of lotteries.entries()) {
      drawOrders[game.gameId] = await drawLottery([...new Set([...first[i]!, ...second[i]!].map((a) => a.userId))]);
    }
    try {
      if (sequential) {
        const expect = current ? [current.gameId] : [];
        const ended: RoundStep["games"] = current
          ? [{ gameId: current.gameId, from: "open", to: "confirmed", drawOrder: drawOrders[current.gameId] }]
          : [];
        const step: RoundStep = revealing
          ? // 今の問題だけを終了し、出している問題が無い状態にする（次の問題は、答えを出し終えてから出す）
            { games: ended, confirmedAt: endsAt, marker: { kind: "set", gameIds: [], expect } }
          : next
            ? {
                games: [...ended, { gameId: next.gameId, from: "draft", to: "open" }],
                confirmedAt: endsAt,
                marker: { kind: "set", gameIds: [next.gameId], expect },
              }
            : {
                round: { from: "open", to: "confirmed" },
                games: ended,
                confirmedAt: endsAt,
                marker: { kind: "delete", expect },
              };
        await repo.stepRound(round, step, now().toISOString());
        return revealing ? "revealing" : next ? "advanced" : "ended";
      }
      await repo.changeRoundStatus(round, "open", "confirmed", endsAt, drawOrders);
      return "ended";
    } catch (e) {
      // ほかの人が先に進めた・幹事が先に操作した
      if (e instanceof InvalidStateError || e instanceof NotFoundError) return undefined;
      throw e;
    }
  };

  return { expireRound, drawLottery };
}
