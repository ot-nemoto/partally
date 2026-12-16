import type { GameStatus } from "./types.js";

/** 1 問ずつ出すラウンドの進み具合を読むのに要る、ゲームの項目 */
export interface RoundStepGame {
  gameId: string;
  status: GameStatus;
}

/** 1 問ずつ出すラウンドの、今の位置 */
export interface RoundProgress<G extends RoundStepGame> {
  /** 今出している問題（無ければ、まだ始めていないか、問題と問題の間。問題と問題の間は、前の版で問題だけを中断した状態で、新しくはできない。#417） */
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

/** 制限時間を読むのに要る、ラウンドの項目 */
export interface RoundDeadlineSource {
  status: GameStatus;
  openedAt?: string;
  timeLimitMinutes?: number;
}

/**
 * 開始中のラウンドの終了の時刻（開始の時刻＋制限時間）。制限時間が無いか、開始中でなければ undefined（#380）。
 * 終了の時刻は保存せず、ここで決める（開始し直すと数え直し、開始中に制限時間を直すと変わる）
 */
export function roundEndsAt(round: RoundDeadlineSource): string | undefined {
  if (round.status !== "open" || !round.openedAt || !round.timeLimitMinutes) return undefined;
  return new Date(Date.parse(round.openedAt) + round.timeLimitMinutes * 60_000).toISOString();
}
