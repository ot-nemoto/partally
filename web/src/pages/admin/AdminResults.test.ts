import type { RankingResponse } from "@partally/shared";
import { describe, expect, it } from "vitest";
import { clipAtEnd } from "./AdminResults";

const entry = (userId: string, points: number, history: { at: string; points: number }[]) =>
  ({ userId, points, history }) as unknown as RankingResponse["ranking"][number];

describe("clipAtEnd（結果発表の推移を、イベントを終了した時刻で切る。#475）", () => {
  it("終了した時刻より後の点を除き、終了した時刻に今のポイントの点を置いて、終わりを終了した時刻にする", () => {
    const data = {
      generatedAt: "2026-12-17T12:00:00.000Z",
      from: "2026-12-17T09:00:00.000Z",
      ranking: [
        entry("a", 30, [
          { at: "2026-12-17T09:00:00.000Z", points: 0 },
          { at: "2026-12-17T10:00:00.000Z", points: 30 },
          { at: "2026-12-17T12:00:00.000Z", points: 30 },
        ]),
        // 終了した後に登録した人は、終了した時刻の 0 だけになる
        entry("late", 0, [
          { at: "2026-12-17T11:30:00.000Z", points: 0 },
          { at: "2026-12-17T12:00:00.000Z", points: 0 },
        ]),
      ],
    } as RankingResponse;
    const clipped = clipAtEnd(data, "2026-12-17T11:00:00.000Z");
    expect(clipped.generatedAt).toBe("2026-12-17T11:00:00.000Z");
    expect(clipped.from).toBe(data.from);
    expect(clipped.ranking[0]!.history).toEqual([
      { at: "2026-12-17T09:00:00.000Z", points: 0 },
      { at: "2026-12-17T10:00:00.000Z", points: 30 },
      { at: "2026-12-17T11:00:00.000Z", points: 30 },
    ]);
    expect(clipped.ranking[1]!.history).toEqual([{ at: "2026-12-17T11:00:00.000Z", points: 0 }]);
  });
});
