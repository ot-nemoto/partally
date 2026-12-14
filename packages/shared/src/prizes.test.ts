import { describe, expect, it } from "vitest";
import {
  formatPositionLabel,
  formatPositions,
  type PrizeDto,
  parsePositions,
  prizePositions,
  prizeRequestSchema,
  prizesByPosition,
  prizesForDisplay,
  type RankingEntryDto,
} from "./index.js";

describe("parsePositions", () => {
  it("区切り・範囲・全角を読み、小さい順・重複なしにする", () => {
    expect(parsePositions("3, 1、５〜７ 6")).toEqual({ positions: [1, 3, 5, 6, 7] });
    expect(parsePositions("10-12")).toEqual({ positions: [10, 11, 12] });
    expect(parsePositions("5‐6, 8―9")).toEqual({ positions: [5, 6, 8, 9] });
    expect(parsePositions("  ")).toEqual({ positions: [] });
  });

  it("順位として読めない指定はエラーにする", () => {
    expect(parsePositions("1, a")).toEqual({ error: "「a」を順位として読めません" });
    expect(parsePositions("0")).toHaveProperty("error");
    expect(parsePositions("5-3")).toHaveProperty("error");
    expect(parsePositions("1-1001")).toHaveProperty("error");
  });

  it("英語の画面では英語の誤りの文", () => {
    expect(parsePositions("1, a", "en")).toEqual({ error: "“a” isn’t a rank" });
    expect(parsePositions("5-3", "en")).toEqual({ error: "“5-3” isn’t a valid rank range" });
    expect(parsePositions("1-1001", "en")).toEqual({ error: "Ranks go up to 1000" });
  });
});

describe("formatPositions", () => {
  it("続いている所は範囲にまとめる", () => {
    expect(formatPositions([5, 1, 2, 3, 7, 8])).toBe("1-3, 5, 7-8");
    expect(formatPositions([])).toBe("");
  });
});

const prize = (prizeId: string, positions: number[]): PrizeDto => ({
  prizeId,
  name: prizeId,
  quantity: positions.length,
  positions,
  createdAt: "2026-01-01T00:00:00.000Z",
});

describe("prizesByPosition", () => {
  it("順位ごとに、登録した順で景品をまとめる", () => {
    const map = prizesByPosition([prize("A", [2, 1]), prize("B", [1])]);
    expect([...map].map(([p, list]) => [p, list.map((x) => x.prizeId)])).toEqual([
      [1, ["A", "B"]],
      [2, ["A"]],
    ]);
  });
});

describe("formatPositionLabel", () => {
  it("参加者向けに「1〜3 位・5 位」のように書く", () => {
    expect(formatPositionLabel([5, 1, 2, 3])).toBe("1〜3 位・5 位");
    expect(formatPositionLabel([4])).toBe("4 位");
    expect(formatPositionLabel([])).toBe("");
  });

  it("英語では「1st–3rd, 5th」のように書く（11〜13 は th）", () => {
    expect(formatPositionLabel([5, 1, 2, 3], "en")).toBe("1st–3rd, 5th");
    expect(formatPositionLabel([11, 12, 13, 21, 22, 23, 101], "en")).toBe("11th–13th, 21st–23rd, 101st");
  });
});

describe("prizesForDisplay", () => {
  it("割り当てていない景品を除き、渡す順位の最も小さい順・渡す人数の少ない順・元の並びにする", () => {
    const list = prizesForDisplay([
      prize("A", [3]),
      prize("B", []),
      prize("C", [1, 5]),
      prize("D", [2, 1]),
      prize("E", [1]),
    ]);
    expect(list.map((p) => p.prizeId)).toEqual(["E", "C", "D", "A"]);
  });
});

describe("prizePositions", () => {
  it("同点でも並び順で 1 人ずつ数え、紐づけを解除した人は数えない", () => {
    const entry = (userId: string, rank: number, status: RankingEntryDto["status"] = "active"): RankingEntryDto => ({
      rank,
      userId,
      name: userId,
      epithet: "",
      displayName: userId,
      status,
      points: 0,
      history: [],
    });
    const map = prizePositions([entry("a", 1), entry("b", 1), entry("x", 3, "unbound"), entry("c", 4)]);
    expect([...map]).toEqual([
      ["a", 1],
      ["b", 2],
      ["c", 3],
    ]);
    // ランキング・景品の対象外にした人（幹事）も数えない（#397）
    const withBoss = prizePositions([{ ...entry("boss", 1), excluded: true }, entry("a", 2), entry("b", 3)]);
    expect([...withBoss]).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });
});

describe("prizeRequestSchema", () => {
  it("数量を超える割り当てと重複した順位を拒否する", () => {
    expect(prizeRequestSchema.safeParse({ name: "A", quantity: 2, positions: [1, 2] }).success).toBe(true);
    expect(prizeRequestSchema.safeParse({ name: "A", quantity: 1, positions: [1, 2] }).success).toBe(false);
    expect(prizeRequestSchema.safeParse({ name: "A", quantity: 2, positions: [1, 1] }).success).toBe(false);
  });
});
