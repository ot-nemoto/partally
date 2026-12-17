import { isRecord, issueText } from "./archive-json.js";
import {
  roundRequestSchema,
  type ScheduleColor,
  scheduleItemRequestSchema,
  updateSettingsRequestSchema,
} from "./schemas.js";

/**
 * スケジュールのエクスポート・インポートに使う JSON ファイル。項目とイベントの日付を入れる
 * （画像が無いので ZIP にせず、手で直しやすい 1 つの JSON にする）。API は使わないので index からは読み込まない。
 * 画面から `@partally/shared/schedule-file` で読み込む
 */

/** format。別のアプリの JSON や、景品・ゲームの一覧を取り違えて取り込まないための印 */
export const SCHEDULE_FILE_FORMAT = "partally-schedule";
export const SCHEDULE_FILE_VERSION = 1;
/** 取り込めるファイルの大きさ */
export const SCHEDULE_FILE_MAX_BYTES = 1024 * 1024;

export interface ScheduleFileItem {
  title: string;
  detail: string;
  /** 0:00 からの分 */
  startMinute: number;
  durationMinutes: number;
  /** 置く列（0 から）。列を持つ前に書き出したファイルには無い（取り込むと左端の列から置く） */
  column?: number;
  /** 参加者に見せない項目（列ごとにそろう）。見せる項目には無い */
  hidden?: boolean;
  /** 項目の色。標準（テーマの色）の項目と、色を持つ前に書き出したファイルには無い */
  color?: ScheduleColor;
  /** 置いた列の名前（列ごとにそろう）。名前の無い列の項目と、列の名前を持つ前に書き出したファイルには無い */
  columnName?: string;
}

/**
 * ラウンドの列の項目（いつ・どのラウンドを行うか。#418）。ラウンドの ID は環境ごとに違い、取り込みでも新しい ID で作り直すので、
 * 名前と並びで表す
 */
export interface ScheduleFileRoundItem {
  startMinute: number;
  durationMinutes: number;
  detail: string;
  color?: ScheduleColor;
  /** つないだラウンドの名前と、ラウンドの一覧での並び（0 から。ゲームの一覧の round.position と同じ） */
  round: { name: string; position: number };
}

export interface ScheduleFile {
  /** イベントの日付（YYYY-MM-DD）。決めていなければ無い */
  date?: string;
  items: ScheduleFileItem[];
  /** ラウンドの列の項目。これを持つ前に書き出したファイルには無い（取り込んでも、今のラウンドの項目には触らない） */
  roundItems?: ScheduleFileRoundItem[];
}

/** スケジュールを JSON にする（項目は開始時刻の早い順） */
export function buildScheduleFile(schedule: ScheduleFile, exportedAt: string): string {
  const file = {
    format: SCHEDULE_FILE_FORMAT,
    version: SCHEDULE_FILE_VERSION,
    exportedAt,
    ...scheduleManifest(schedule),
  };
  return `${JSON.stringify(file, null, 2)}\n`;
}

export type ScheduleFileResult = ({ ok: true } & ScheduleFile) | { ok: false; error: string };

/**
 * JSON を読み、取り込める形か確かめる。各項目はスケジュールの項目の作成と同じ決まり（scheduleItemRequestSchema）で確かめ、
 * 1 つでも問題があれば、何も取り込まないよう全体を失敗にする
 */
export function readScheduleFile(text: string): ScheduleFileResult {
  if (text.length > SCHEDULE_FILE_MAX_BYTES) return fail("ファイルが大きすぎます（1MB まで）。");
  let file: unknown;
  try {
    file = JSON.parse(text.replace(/^﻿/, ""));
  } catch {
    return fail("ファイルを読めませんでした（JSON の形になっていません）。エクスポートしたファイルを選んでください。");
  }
  if (!isRecord(file) || file.format !== SCHEDULE_FILE_FORMAT) {
    return fail("スケジュールのエクスポートの形ではありません。");
  }
  if (file.version !== SCHEDULE_FILE_VERSION) {
    return fail(`対応していない版のファイルです（${String(file.version)}）。`);
  }
  return parseSchedule(file);
}

/** スケジュール（日付と項目の一覧）を、ファイルに書く形にする（項目は開始時刻の早い順） */
export function scheduleManifest(schedule: ScheduleFile): ScheduleFile {
  const items = [...schedule.items]
    .sort((a, b) => a.startMinute - b.startMinute)
    .map(({ title, detail, startMinute, durationMinutes, column, hidden, color, columnName }) => ({
      title,
      detail,
      startMinute,
      durationMinutes,
      ...(column === undefined ? {} : { column }),
      ...(hidden ? { hidden: true } : {}),
      ...(color ? { color } : {}),
      ...(columnName ? { columnName } : {}),
    }));
  const roundItems =
    schedule.roundItems &&
    [...schedule.roundItems]
      .sort((a, b) => a.startMinute - b.startMinute)
      .map(({ startMinute, durationMinutes, detail, color, round }) => ({
        startMinute,
        durationMinutes,
        detail,
        ...(color ? { color } : {}),
        round: { name: round.name, position: round.position },
      }));
  return {
    ...(schedule.date ? { date: schedule.date } : {}),
    items,
    ...(roundItems ? { roundItems } : {}),
  };
}

/**
 * スケジュール（{date?, items, roundItems?}）を確かめる。各項目はスケジュールの項目の作成と同じ決まり（scheduleItemRequestSchema）で確かめ、
 * 1 つでも問題があれば、何も取り込まないよう全体を失敗にする
 */
export function parseSchedule(raw: unknown): ScheduleFileResult {
  if (!isRecord(raw) || !Array.isArray(raw.items)) return fail("スケジュールの項目の一覧（items）がありません。");
  const rawRounds = raw.roundItems ?? undefined;
  if (rawRounds !== undefined && !Array.isArray(rawRounds)) {
    return fail("ラウンドの項目（roundItems）の一覧の形になっていません。");
  }
  if (raw.items.length === 0 && !rawRounds?.length) return fail("項目が 1 つも入っていません。");
  let date: string | undefined;
  if (raw.date !== undefined && raw.date !== null && raw.date !== "") {
    const parsed = updateSettingsRequestSchema.shape.scheduleDate.safeParse(raw.date);
    if (!parsed.success || !parsed.data) {
      return fail("イベントの日付（date）が正しくありません（YYYY-MM-DD の形にしてください）。");
    }
    date = parsed.data;
  }
  const items: ScheduleFileItem[] = [];
  for (const [i, item] of raw.items.entries()) {
    const label = `${i + 1} 件目`;
    if (!isRecord(item)) return fail(`${label}: 項目の形になっていません。`);
    const parsed = scheduleItemRequestSchema.safeParse({
      title: item.title,
      detail: item.detail ?? "",
      startMinute: item.startMinute,
      durationMinutes: item.durationMinutes,
      column: item.column ?? undefined,
      hidden: item.hidden ?? undefined,
      color: item.color ?? undefined,
      columnName: item.columnName ?? undefined,
    });
    if (!parsed.success) return fail(`${label}（${String(item.title ?? "")}）: ${issueText(parsed.error.issues)}`);
    const { hidden, color, columnName, ...rest } = parsed.data;
    items.push({
      ...rest,
      ...(hidden ? { hidden: true } : {}),
      ...(color ? { color } : {}),
      ...(columnName ? { columnName } : {}),
    });
  }
  items.sort((a, b) => a.startMinute - b.startMinute);
  let roundItems: ScheduleFileRoundItem[] | undefined;
  if (rawRounds) {
    roundItems = [];
    for (const [i, item] of rawRounds.entries()) {
      const label = `ラウンドの項目の ${i + 1} 件目`;
      if (!isRecord(item) || !isRecord(item.round)) return fail(`${label}: 項目の形になっていません。`);
      const name = roundRequestSchema.shape.name.safeParse(item.round.name);
      const { position } = item.round;
      if (!name.success || typeof position !== "number" || !Number.isInteger(position) || position < 0) {
        return fail(`${label}: ラウンドの名前（round.name）か並び（round.position）が正しくありません。`);
      }
      // タイトルはラウンドの名前になる
      const parsed = scheduleItemRequestSchema.safeParse({
        title: name.data,
        detail: item.detail ?? "",
        startMinute: item.startMinute,
        durationMinutes: item.durationMinutes,
        color: item.color ?? undefined,
      });
      if (!parsed.success) return fail(`${label}（${name.data}）: ${issueText(parsed.error.issues)}`);
      const { startMinute, durationMinutes, detail, color } = parsed.data;
      roundItems.push({
        startMinute,
        durationMinutes,
        detail,
        ...(color ? { color } : {}),
        round: { name: name.data, position },
      });
    }
    roundItems.sort((a, b) => a.startMinute - b.startMinute);
  }
  return { ok: true, ...(date ? { date } : {}), items, ...(roundItems ? { roundItems } : {}) };
}

function fail(error: string): ScheduleFileResult {
  return { ok: false, error };
}
