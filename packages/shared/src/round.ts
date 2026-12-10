import type { GameStatus } from "./types.js";

/** 1 問ずつ出すラウンドの進み具合を読むのに要る、ゲームの項目 */
export interface RoundStepGame {
  gameId: string;
  status: GameStatus;
}

/** 1 問ずつ出すラウンドの、今の位置 */
export interface RoundProgress<G extends RoundStepGame> {
  /** 今出している問題（無ければ問題と問題の間か、まだ始めていない） */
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
 * 下書きの問題は出す順に出すので、次に出すのは最初の下書き（中断して下書きに戻した問題も、もう一度ここから出す）
 */
export function roundProgress<G extends RoundStepGame>(games: G[]): RoundProgress<G> {
  return {
    current: games.find((g) => g.status === "open"),
    next: games.find((g) => g.status === "draft"),
    done: games.filter((g) => g.status === "confirmed").length,
    total: games.length,
  };
}
