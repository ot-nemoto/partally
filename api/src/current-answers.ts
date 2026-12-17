import type { GameAnswerRecord, GameRecord } from "./repository.js";

type AnswerPeriod = Pick<GameRecord, "status" | "answersFrom">;

/**
 * ゲームの今の答えだけを残す（#452）。下書きのゲームには答えが無く、開始した後は、開始の時刻（answersFrom）からの答えだけを数える。
 * 下書きに戻すときに答えを消すが、一覧（GSI）の遅れや保存の遅れで消し漏れることがあるので、答えを読むときに必ず通す。
 * answersFrom が無いのは、これを記録する前に開始したゲーム。今までどおり、すべての答えを数える
 */
export function currentAnswers(game: AnswerPeriod, answers: GameAnswerRecord[]): GameAnswerRecord[] {
  return answers.filter((a) => isCurrent(game, a));
}

/** 1 人分の答え。前に開催したときの答えなら、無いものとして undefined */
export function currentAnswer(game: AnswerPeriod, answer: GameAnswerRecord | undefined): GameAnswerRecord | undefined {
  return answer && isCurrent(game, answer) ? answer : undefined;
}

function isCurrent(game: AnswerPeriod, answer: GameAnswerRecord): boolean {
  if (game.status === "draft") return false;
  return game.answersFrom === undefined || answer.answeredAt >= game.answersFrom;
}
