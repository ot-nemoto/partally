import { describe, expect, it } from "vitest";
import { buildScheduleFile, readScheduleFile } from "./schedule-file.js";

const items = [
  { title: "乾杯", detail: "", startMinute: 18 * 60 + 15, durationMinutes: 5 },
  { title: "開場", detail: "受付は 1 階\n名札を受け取る", startMinute: 18 * 60, durationMinutes: 15 },
];
const file = (extra: Record<string, unknown>) =>
  JSON.stringify({ format: "partally-schedule", version: 1, exportedAt: "t", items, ...extra });
const errorOf = (text: string) => {
  const result = readScheduleFile(text);
  return result.ok ? undefined : result.error;
};

describe("スケジュールの JSON", () => {
  it("書き出して読むと、開始時刻の早い順の同じ項目と日付に戻る", () => {
    const text = buildScheduleFile({ date: "2026-12-24", items }, "2026-01-01T00:00:00.000Z");
    expect(JSON.parse(text).items.map((i: { title: string }) => i.title)).toEqual(["開場", "乾杯"]);
    expect(readScheduleFile(text)).toEqual({ ok: true, date: "2026-12-24", items: [items[1], items[0]] });
  });

  it("日付が無ければ日付なし。詳細を省くと空、先頭の BOM は無視する", () => {
    expect(readScheduleFile(buildScheduleFile({ items }, "t"))).toEqual({ ok: true, items: [items[1], items[0]] });
    expect(
      readScheduleFile(`﻿${file({ date: "", items: [{ title: "開場", startMinute: 0, durationMinutes: 30 }] })}`),
    ).toEqual({ ok: true, items: [{ title: "開場", detail: "", startMinute: 0, durationMinutes: 30 }] });
  });

  it("色は書き出して読むと戻る。標準の項目には色を書かず、決まっていない色は取り込まない", () => {
    const colored = [
      { title: "乾杯", detail: "", startMinute: 0, durationMinutes: 5, color: "orange" as const },
      { title: "挨拶", detail: "", startMinute: 5, durationMinutes: 5 },
    ];
    const text = buildScheduleFile({ items: colored }, "t");
    expect(JSON.parse(text).items[1]).not.toHaveProperty("color");
    expect(readScheduleFile(text)).toEqual({ ok: true, items: colored });
    // "" は標準として読む
    expect(readScheduleFile(file({ items: [{ ...colored[1], color: "" }] }))).toEqual({
      ok: true,
      items: [colored[1]],
    });
    expect(errorOf(file({ items: [{ ...colored[1], color: "pink" }] }))).toContain("1 件目（挨拶）");
  });

  it("列の名前は書き出して読むと戻る。名前の無い項目には書かない", () => {
    const named = [
      { title: "乾杯", detail: "", startMinute: 0, durationMinutes: 5, column: 0, columnName: "メイン" },
      { title: "準備", detail: "", startMinute: 5, durationMinutes: 5, column: 1 },
    ];
    const text = buildScheduleFile({ items: named }, "t");
    expect(JSON.parse(text).items[1]).not.toHaveProperty("columnName");
    expect(readScheduleFile(text)).toEqual({ ok: true, items: named });
    expect(readScheduleFile(file({ items: [{ ...named[1], columnName: " " }] }))).toEqual({
      ok: true,
      items: [named[1]],
    });
    expect(errorOf(file({ items: [{ ...named[1], columnName: "あ".repeat(21) }] }))).toContain("1 件目（準備）");
  });

  it("紐づけたラウンドは書き出さず、ファイルにあっても読まない（ラウンドの ID は環境ごとに違うため。#381）", () => {
    const linked = [{ title: "クイズ", detail: "", startMinute: 0, durationMinutes: 30, roundId: "R1" }];
    const text = buildScheduleFile({ items: linked }, "t");
    expect(JSON.parse(text).items[0]).not.toHaveProperty("roundId");
    const read = readScheduleFile(file({ items: linked }));
    expect(read.ok && read.items[0]).not.toHaveProperty("roundId");
  });

  describe("ラウンドの項目（#418）", () => {
    const roundItems = [
      { startMinute: 1200, durationMinutes: 20, detail: "", round: { name: "第 2 部", position: 1 } },
      {
        startMinute: 1140,
        durationMinutes: 30,
        detail: "司会: 田中",
        color: "blue" as const,
        round: { name: "第 1 部", position: 0 },
      },
    ];
    const sorted = [roundItems[1], roundItems[0]];

    it("ラウンドの名前・並びと一緒に書き出して読むと、開始時刻の早い順に戻る。ID は書かない", () => {
      const linked = roundItems.map((i) => ({ ...i, roundId: "R1", itemId: "I1" }));
      const text = buildScheduleFile({ items, roundItems: linked }, "t");
      expect(JSON.parse(text).roundItems).toEqual(sorted);
      expect(readScheduleFile(text)).toEqual({ ok: true, items: [items[1], items[0]], roundItems: sorted });
    });

    it("ラウンドの項目だけでも読める。どちらも無ければ読めない", () => {
      expect(readScheduleFile(buildScheduleFile({ items: [], roundItems }, "t"))).toEqual({
        ok: true,
        items: [],
        roundItems: sorted,
      });
      expect(errorOf(buildScheduleFile({ items: [], roundItems: [] }, "t"))).toContain("1 つも入っていません");
    });

    it("一覧が無い以前のファイルと、1 件も無いファイルを見分ける", () => {
      expect(readScheduleFile(file({}))).not.toHaveProperty("roundItems");
      expect(readScheduleFile(buildScheduleFile({ items, roundItems: [] }, "t"))).toMatchObject({ roundItems: [] });
    });

    it("決まりに合わなければ、どの項目かを出して全体を読まない", () => {
      const bad = (item: unknown) => errorOf(file({ roundItems: [item] }));
      expect(errorOf(file({ roundItems: {} }))).toContain("roundItems");
      expect(bad({ ...roundItems[0], round: undefined })).toContain("ラウンドの項目の 1 件目");
      expect(bad({ ...roundItems[0], round: { name: "", position: 0 } })).toContain("round.name");
      expect(bad({ ...roundItems[0], round: { name: "第 2 部", position: -1 } })).toContain("round.position");
      expect(bad({ ...roundItems[0], startMinute: 1430 })).toContain("24:00 を越えています");
    });
  });

  it("形の違うファイルや、項目の決まりに合わない中身は、理由を出して何も取り込まない", () => {
    expect(errorOf("{")).toContain("JSON の形になっていません");
    expect(errorOf(file({ format: "partally-prizes" }))).toContain("スケジュールのエクスポートの形ではありません");
    expect(errorOf(file({ version: 2 }))).toContain("対応していない版");
    expect(errorOf(file({ items: [] }))).toContain("1 つも入っていません");
    expect(errorOf(file({ date: "12/24" }))).toContain("日付");
    expect(errorOf(file({ items: [{ title: "", startMinute: 0, durationMinutes: 30 }] }))).toContain("1 件目");
    // 24:00 を越える・5 分未満
    expect(errorOf(file({ items: [{ title: "二次会", startMinute: 23 * 60 + 30, durationMinutes: 60 }] }))).toContain(
      "24:00 を越えています",
    );
    expect(errorOf(file({ items: [items[0], { title: "短い", startMinute: 0, durationMinutes: 1 }] }))).toContain(
      "2 件目（短い）",
    );
  });
});
