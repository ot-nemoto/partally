import { describe, expect, it } from "vitest";
import { roundProgress } from "./round.js";

const g = (gameId: string, status: "draft" | "open" | "confirmed") => ({ gameId, status });

describe("roundProgress", () => {
  it("始める前は、出している問題が無く、次は 1 問目", () => {
    expect(roundProgress([g("a", "draft"), g("b", "draft")])).toEqual({ next: g("a", "draft"), done: 0, total: 2 });
  });

  it("出している問題と、その次の下書き、終了した数を返す", () => {
    expect(roundProgress([g("a", "confirmed"), g("b", "open"), g("c", "draft")])).toEqual({
      current: g("b", "open"),
      next: g("c", "draft"),
      done: 1,
      total: 3,
    });
  });

  it("中断して下書きに戻した問題は、後ろの問題より先に次に出す", () => {
    expect(roundProgress([g("a", "confirmed"), g("b", "draft"), g("c", "draft")]).next).toEqual(g("b", "draft"));
  });

  it("全問を終了すると、出している問題も次も無い", () => {
    expect(roundProgress([g("a", "confirmed"), g("b", "confirmed")])).toEqual({ done: 2, total: 2 });
  });
});
