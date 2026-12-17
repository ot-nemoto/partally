import { describe, expect, it } from "vitest";
import { allowsChallengeInRound } from "./game-rules.js";
import { formatTimeLimit, readTimeLimitSeconds, roundEndsAt, roundFinish, roundProgress } from "./round.js";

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

  it("問題と問題の間では、最初の下書きを次に出す", () => {
    expect(roundProgress([g("a", "confirmed"), g("b", "draft"), g("c", "draft")]).next).toEqual(g("b", "draft"));
  });

  it("全問を終了すると、出している問題も次も無い", () => {
    expect(roundProgress([g("a", "confirmed"), g("b", "confirmed")])).toEqual({ done: 2, total: 2 });
  });
});

describe("roundFinish", () => {
  it("終了した・今の答えで終了する・終了できず下書きに戻す・まだ出していない問題に分ける（#450）", () => {
    const quiz = { format: "quiz" as const, slots: [], ranks: [] };
    const games = [
      { ...g("a", "confirmed"), ...quiz },
      { ...g("b", "open"), ...quiz },
      { ...g("c", "open"), format: "challenge" as const, slots: [], ranks: [] },
      { ...g("d", "draft"), ...quiz },
    ];
    const { done, ends, drops, skipped } = roundFinish(games);
    const ids = [done, ends, drops, skipped].map((list) => list.map((x) => x.gameId));
    expect(ids).toEqual([["a"], ["b"], ["c"], ["d"]]);
  });
});

describe("roundEndsAt", () => {
  const openedAt = "2026-01-01T00:00:00.000Z";
  const questionOpenedAt = "2026-01-01T00:05:00.000Z";

  it("まとめて出すラウンドは、開始の時刻から数える（#380）", () => {
    expect(roundEndsAt({ status: "open", openedAt, questionOpenedAt, timeLimitSeconds: 180 })).toBe(
      "2026-01-01T00:03:00.000Z",
    );
  });

  it("1 問ずつ出すラウンドは、今の問題を出した時刻から数える。その時刻が無い前の版のラウンドは、開始の時刻から（#421）", () => {
    const round = { status: "open" as const, mode: "sequential" as const, openedAt, timeLimitSeconds: 180 };
    expect(roundEndsAt({ ...round, questionOpenedAt })).toBe("2026-01-01T00:08:00.000Z");
    expect(roundEndsAt(round)).toBe("2026-01-01T00:03:00.000Z");
  });

  it("制限時間が無いか、開始中でなければ無し", () => {
    expect(roundEndsAt({ status: "open", openedAt })).toBeUndefined();
    expect(roundEndsAt({ status: "confirmed", openedAt, timeLimitSeconds: 180 })).toBeUndefined();
  });
});

describe("代表チャレンジを入れられるラウンド（#441）", () => {
  it("1 問ずつ出し、制限時間が無いときだけ", () => {
    expect(allowsChallengeInRound({ mode: "sequential" })).toBe(true);
    expect(allowsChallengeInRound({ mode: "sequential", timeLimitSeconds: null })).toBe(true);
    expect(allowsChallengeInRound({ mode: "sequential", timeLimitSeconds: 60 })).toBe(false);
    expect(allowsChallengeInRound({ mode: "all" })).toBe(false);
    // 出し方の無いラウンドは「まとめて出す」
    expect(allowsChallengeInRound({})).toBe(false);
  });
});

describe("制限時間（#444）", () => {
  it("秒を「分」と「秒」で表示する", () => {
    expect([30, 60, 90, 10800].map((s) => formatTimeLimit(s, "ja"))).toEqual(["30 秒", "1 分", "1 分 30 秒", "180 分"]);
    expect([30, 60, 90].map((s) => formatTimeLimit(s, "en"))).toEqual(["30 sec", "1 min", "1 min 30 sec"]);
  });

  it("前の版が「分」で保存した値は秒にして読み、秒があればそちらを使う", () => {
    expect(readTimeLimitSeconds({ timeLimitMinutes: 3 })).toBe(180);
    expect(readTimeLimitSeconds({ timeLimitSeconds: 30, timeLimitMinutes: 3 })).toBe(30);
    expect(readTimeLimitSeconds({})).toBeUndefined();
  });
});
