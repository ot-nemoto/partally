import { describe, expect, it } from "vitest";
import { numberBins } from "./GameResultCharts";

describe("numberBins（数値予想の分布の区間。#469）", () => {
  it("整数で幅が狭ければ、1 つの数に 1 本の棒にし、正解も範囲に入れる", () => {
    const bins = numberBins([3, 5, 5, 7], 10);
    expect([bins.lo, bins.hi]).toEqual([3, 10]);
    expect(bins.counts).toEqual([1, 0, 2, 0, 1, 0, 0, 0]);
    expect(bins.binOf(5)).toBe(2);
    // 正解の線は、その数の棒の真ん中
    expect(bins.positionOf(10)).toBeCloseTo(7.5 / 8);
  });

  it("幅が広ければ 20 本の同じ幅の区間にまとめ、いちばん大きい数は最後の区間に入れる", () => {
    const bins = numberBins([0, 50, 99, 100]);
    expect(bins.counts).toHaveLength(20);
    expect(bins.counts.reduce((a, b) => a + b, 0)).toBe(4);
    expect(bins.binOf(0)).toBe(0);
    expect(bins.binOf(100)).toBe(19);
    // 正解の線は、その数が入る区間の棒の真ん中（区間の境目に来ても、棒と棒の間にしない）
    expect(bins.binOf(50)).toBe(10);
    expect(bins.positionOf(50)).toBeCloseTo(10.5 / 20);
    expect(bins.positionOf(25)).toBeCloseTo(5.5 / 20);
  });

  it("小数を含むときと、全員が同じ数のときも区間を作れる", () => {
    expect(numberBins([1.5, 2.5]).counts).toHaveLength(20);
    const same = numberBins([7, 7, 7], 7);
    expect(same.counts).toEqual([3]);
    expect(same.positionOf(7)).toBe(0.5);
  });
});
