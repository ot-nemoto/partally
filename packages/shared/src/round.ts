import { gameConfirmProblem } from "./game-rules.js";
import type { RoundMode } from "./schemas.js";
import type { GameStatus } from "./types.js";

/** 1 問ずつ出すラウンドの進み具合を読むのに要る、ゲームの項目 */
export interface RoundStepGame {
  gameId: string;
  status: GameStatus;
}

/** 1 問ずつ出すラウンドの、今の位置 */
export interface RoundProgress<G extends RoundStepGame> {
  /** 今出している問題（無ければ、まだ始めていないか、問題と問題の間。問題と問題の間は、前の版で問題だけを下書きに戻した状態で、新しくはできない。#417） */
  current?: G;
  /** 次に出す問題（出す順で最初の下書き） */
  next?: G;
  /** 終了した問題の数 */
  done: number;
  /** 問題の数 */
  total: number;
}

/**
 * 1 問ずつ出すラウンドの進み具合。games は出す順に並べた中のゲーム（見つからないものは除く）。
 * 下書きの問題は出す順に出すので、次に出すのは最初の下書き
 */
export function roundProgress<G extends RoundStepGame>(games: G[]): RoundProgress<G> {
  return {
    current: games.find((g) => g.status === "open"),
    next: games.find((g) => g.status === "draft"),
    done: games.filter((g) => g.status === "confirmed").length,
    total: games.length,
  };
}

/** 途中で終えるとき（「ここで終了」。#450）に、中のゲームをどうするか */
export interface RoundFinish<G> {
  /** すでに終了した問題（ポイントはそのまま） */
  done: G[];
  /** 出していて、今の答えで終了する問題 */
  ends: G[];
  /** 出しているが終了できないので、ポイント無しで下書きに戻す問題（判定していない代表チャレンジなど） */
  drops: G[];
  /** まだ出していない問題（下書きのまま） */
  skipped: G[];
}

/** 開始中のラウンドを途中で終えるときの、中のゲームの分け方。done と ends が無ければ、残る結果が無いので終えられない */
export function roundFinish<G extends RoundStepGame & Parameters<typeof gameConfirmProblem>[0]>(
  games: G[],
): RoundFinish<G> {
  const open = games.filter((g) => g.status === "open");
  return {
    done: games.filter((g) => g.status === "confirmed"),
    ends: open.filter((g) => !gameConfirmProblem(g)),
    drops: open.filter((g) => gameConfirmProblem(g)),
    skipped: games.filter((g) => g.status === "draft"),
  };
}

/** 制限時間を読むのに要る、ラウンドの項目 */
export interface RoundDeadlineSource {
  status: GameStatus;
  mode?: RoundMode;
  openedAt?: string;
  /** 1 問ずつ出すラウンドで、今の問題を出した時刻（#421） */
  questionOpenedAt?: string;
  timeLimitSeconds?: number;
  /** 1 問ずつ出すラウンドで、時間になった後に答えを出す時間（#482） */
  revealSeconds?: number;
}

/**
 * 開始中のラウンドの、制限時間になる時刻。制限時間が無いか、開始中でなければ undefined（#380）。
 * まとめて出すラウンドは開始の時刻から、1 問ずつ出すラウンドは今の問題を出した時刻から数える（1 問ごとの制限時間。#421）。
 * この時刻は保存せず、ここで決める（開始し直す・次の問題を出すと数え直し、開始中に制限時間を直すと変わる）
 */
export function roundEndsAt(round: RoundDeadlineSource): string | undefined {
  // 問題を出した時刻を持つ前の版で開始したラウンドは、開始の時刻から数える
  const from = (round.mode === "sequential" ? round.questionOpenedAt : undefined) ?? round.openedAt;
  if (round.status !== "open" || !from || !round.timeLimitSeconds) return undefined;
  return new Date(Date.parse(from) + round.timeLimitSeconds * 1000).toISOString();
}

/**
 * 1 問ずつ出すラウンドで、時間になった後に答えを出し終える（次の問題を出す）時刻（#482）。今の問題の制限時間になる時刻から数える。
 * 答えを出す時間が無いか、1 問ずつ出す開始中のラウンドでなければ undefined。答えを出すのは次の問題があるときだけ（最後の問題はすぐ終了する）で、
 * それは中のゲームを読まないと分からないので、ここでは時刻だけを決める
 */
export function roundRevealEndsAt(round: RoundDeadlineSource): string | undefined {
  const endsAt = roundEndsAt(round);
  if (!endsAt || round.mode !== "sequential" || !round.revealSeconds) return undefined;
  return new Date(Date.parse(endsAt) + round.revealSeconds * 1000).toISOString();
}

/** 制限時間（秒）の表示。「30 秒」「1 分 30 秒」「3 分」（#444） */
export function formatTimeLimit(seconds: number, lang: "ja" | "en"): string {
  const [m, s] = [Math.floor(seconds / 60), seconds % 60];
  const parts = lang === "ja" ? [m && `${m} 分`, s && `${s} 秒`] : [m && `${m} min`, s && `${s} sec`];
  return parts.filter(Boolean).join(" ");
}

/** #444 より前に「分」で保存した制限時間を、秒にして読む（秒があればそちら）。数でなければ undefined */
export function readTimeLimitSeconds(raw: { timeLimitSeconds?: unknown; timeLimitMinutes?: unknown }) {
  if (typeof raw.timeLimitSeconds === "number") return raw.timeLimitSeconds;
  return typeof raw.timeLimitMinutes === "number" ? raw.timeLimitMinutes * 60 : undefined;
}
