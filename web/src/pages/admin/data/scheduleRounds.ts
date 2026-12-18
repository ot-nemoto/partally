import type { RoundMode } from "@partally/shared";
import type { GameArchiveItem } from "@partally/shared/game-archive";
import type { ScheduleFileRoundItem } from "@partally/shared/schedule-file";

/** ファイルのゲームが入っていたラウンド（並びの順）。games は items の何番目か（出す順） */
export interface FileRound {
  name: string;
  /** ファイルの中でのラウンドの並び */
  position: number;
  mode?: RoundMode;
  timeLimitSeconds?: number;
  /** 答えを出す時間（秒。#482） */
  revealSeconds?: number;
  games: number[];
}

/** 取り込むゲームから、作り直すラウンドを決める。名前と並びが同じものを 1 つのラウンドとみなす（名前は重なることがある） */
export function fileRounds(items: readonly GameArchiveItem[]): FileRound[] {
  const rounds = new Map<string, FileRound>();
  for (const [i, { round: from }] of items.entries()) {
    if (!from) continue;
    const key = `${from.position}\u0000${from.name}`;
    const round = rounds.get(key) ?? { name: from.name, position: from.position, games: [] };
    if (from.mode) round.mode = from.mode;
    if (from.timeLimitSeconds) round.timeLimitSeconds = from.timeLimitSeconds;
    if (from.revealSeconds) round.revealSeconds = from.revealSeconds;
    round.games.push(i);
    rounds.set(key, round);
  }
  const indexOf = (i: number) => items[i]!.round!.index;
  for (const round of rounds.values()) round.games.sort((a, b) => indexOf(a) - indexOf(b));
  return [...rounds.values()].sort((a, b) => a.position - b.position);
}

/** ラウンドの項目をつなぐ先のラウンド */
export interface RoundTarget {
  name: string;
  /** ファイルの中での並び。ゲームも一緒に取り込んで作り直すラウンドだけが持つ（今あるラウンドには無い） */
  position?: number;
  /** 始める前の一覧で、まだ作っていないラウンドには無い */
  roundId?: string;
}

export interface PlannedRoundItem {
  item: ScheduleFileRoundItem;
  /** つなぐラウンド。problem があれば取り込まない */
  target?: RoundTarget;
  /** 取り込まない理由。noRound: つなぐラウンドが無い、overlap: ほかのラウンドの項目と時間が重なる */
  problem?: "noRound" | "overlap";
}

type Times = { startMinute: number; durationMinutes: number };
const overlaps = (a: Times, b: Times) =>
  a.startMinute < b.startMinute + b.durationMinutes && b.startMinute < a.startMinute + a.durationMinutes;

/**
 * 取り込むラウンドの項目を、どのラウンドにつなぐか・取り込めるかを決める（#418）。
 * - targets: 一緒に取り込むゲームのラウンド（並びも持つ）なら、名前と並びが同じもの。今あるラウンドなら、名前が同じもの
 *   （複数あれば並びの先のもの）
 * - current: 取り込んだ後も残る、今のラウンドの項目（置き換えで消すものは除く）。時間が重なるものはサーバが断るので取り込まない
 */
export function planRoundItems(
  file: readonly ScheduleFileRoundItem[],
  targets: readonly RoundTarget[],
  current: readonly Times[],
): PlannedRoundItem[] {
  const placed: Times[] = [...current];
  return file.map((item) => {
    const target = targets.find(
      (r) => r.name === item.round.name && (r.position === undefined || r.position === item.round.position),
    );
    if (!target) return { item, problem: "noRound" };
    if (placed.some((p) => overlaps(p, item))) return { item, target, problem: "overlap" };
    placed.push(item);
    return { item, target };
  });
}
