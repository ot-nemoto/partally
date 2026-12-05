import { describe, expect, it } from "vitest";
import { MIN_PX_PER_MINUTE, SCHEDULE_VIEW_MINUTES, schedulePxPerMinute } from "./useScheduleScale";

describe("schedulePxPerMinute", () => {
  it("見る場所の高さに 3 時間分が入る", () => {
    // スマホ（390×844）から下のタブを除いた高さ
    const height = 780;
    expect(schedulePxPerMinute(height) * SCHEDULE_VIEW_MINUTES).toBe(height);
  });

  it("高い画面では、3 時間分がそのまま入るよう大きくなる", () => {
    expect(schedulePxPerMinute(1440)).toBe(8);
  });

  it("低い画面では下限になり、5 分の項目が 20px より低くならない", () => {
    expect(schedulePxPerMinute(500)).toBe(MIN_PX_PER_MINUTE);
    expect(schedulePxPerMinute(500) * 5).toBe(20);
  });

  it("高さが 0（まだ表示していない枠など）でも下限になる", () => {
    expect(schedulePxPerMinute(0)).toBe(MIN_PX_PER_MINUTE);
  });
});
