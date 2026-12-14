import { describe, expect, it } from "vitest";
import { rankingFromOf } from "./useRanking";

describe("rankingFromOf", () => {
  it("イベントの日付と時刻から、端末の時刻での開始日時を作る（#403）", () => {
    expect(rankingFromOf("19:00", "2026-12-24")).toBe(new Date(2026, 11, 24, 19, 0).toISOString());
  });

  it("イベントの日付が無ければ今日の日付、時刻が無ければ全期間（undefined）", () => {
    const now = new Date();
    expect(rankingFromOf("07:30", "")).toBe(
      new Date(now.getFullYear(), now.getMonth(), now.getDate(), 7, 30).toISOString(),
    );
    expect(rankingFromOf("", "2026-12-24")).toBeUndefined();
  });
});
