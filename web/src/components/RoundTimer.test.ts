import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { repeatWithBackoff } from "./RoundTimer";

describe("repeatWithBackoff", () => {
  beforeEach(() => {
    vi.useFakeTimers({ now: 0 });
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** 応答に ms かかる呼び出し。始まった時刻を覚える */
  function slowCall(ms: number) {
    const startedAt: number[] = [];
    const call = () => {
      startedAt.push(Date.now());
      return ms === 0 ? Promise.resolve() : new Promise<void>((resolve) => setTimeout(resolve, ms));
    };
    return { startedAt, call };
  }

  it("すぐに呼び、1 秒・2 秒・4 秒…と間を空けて呼び直す", async () => {
    const { startedAt, call } = slowCall(0);
    const stop = repeatWithBackoff(call);
    await vi.advanceTimersByTimeAsync(8_000);
    stop();
    expect(startedAt).toEqual([0, 1_000, 3_000, 7_000]);
  });

  it("応答が遅いときは、返ってから間を数える（前の応答を捨てさせない。#448）", async () => {
    const { startedAt, call } = slowCall(2_500);
    const stop = repeatWithBackoff(call);
    await vi.advanceTimersByTimeAsync(9_000);
    stop();
    expect(startedAt).toEqual([0, 3_500, 8_000]);
  });

  it("失敗しても、応答が返らなくても呼び直す", async () => {
    const call = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error("通信エラー"))
      .mockReturnValue(new Promise<void>(() => {}));
    const stop = repeatWithBackoff(call);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(12_000);
    expect(call).toHaveBeenCalledTimes(3);
    stop();
  });

  it("止めると、応答を待っている途中でももう呼ばない", async () => {
    const { startedAt, call } = slowCall(500);
    const stop = repeatWithBackoff(call);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(startedAt).toEqual([0]);
  });
});
