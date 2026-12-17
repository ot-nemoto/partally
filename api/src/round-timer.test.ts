import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoundExpiry } from "./round-expiry.js";
import { checkRoundTimer, type RoundTimerInput } from "./round-timer.js";
import { type Client, useApiTest } from "./test-support.js";

const MIN = 60_000;

describe("制限時間のあるラウンドの見張り（#443）", () => {
  /** API が始めた見張り */
  const started: RoundTimerInput[] = [];
  let failStart = false;
  const t = useApiTest({
    startRoundTimer: async (input) => {
      if (failStart) throw new Error("始められない");
      started.push(input);
    },
  });
  beforeEach(() => {
    started.length = 0;
    failStart = false;
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Math.ceil(Date.now() / 1000) * 1000);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const now = () => new Date();
  const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const check = (input: RoundTimerInput) => {
    const { expireRound } = createRoundExpiry({ repo: t.repo, now, rand: () => 0, settle: async () => {} });
    return checkRoundTimer({ repo: t.repo, now, expireRound }, input);
  };
  const quiz = async (admin: Client, name: string) =>
    (
      await admin("POST", "/api/admin/games", {
        format: "quiz",
        name,
        choices: [
          { text: "A", points: 10 },
          { text: "B", points: 0 },
        ],
      })
    ).body.game;
  const statusesOf = async (games: { gameId: string }[]) =>
    Promise.all(games.map(async (g) => (await t.repo.getGame(g.gameId))?.status));
  /** ラウンドを作って開始する */
  async function open(extra: Record<string, unknown> = {}, count = 3) {
    const admin = await t.adminClient();
    const games = [];
    for (let i = 1; i <= count; i++) games.push(await quiz(admin, `Q${i}`));
    const body = { name: "見張る", gameIds: games.map((g) => g.gameId) };
    const { round } = (
      await admin("POST", "/api/admin/rounds", { ...body, mode: "sequential", timeLimitSeconds: 180, ...extra })
    ).body;
    const post = (action: string, data?: unknown) =>
      admin("POST", `/api/admin/rounds/${round.roundId}/${action}`, data);
    const put = (changes: Record<string, unknown>) =>
      admin("PUT", `/api/admin/rounds/${round.roundId}`, { ...body, ...changes });
    const opened = await post("open");
    expect(opened.status).toBe(200);
    return {
      admin,
      games,
      post,
      put,
      roundId: round.roundId as string,
      openedAt: opened.body.round.openedAt as string,
    };
  }

  it("画面からの確認が無くても、返された時刻ごとに確かめると 1 問ずつ進み、最後の問題でラウンドも終わる", async () => {
    const { games, roundId, openedAt } = await open();
    expect(started).toEqual([{ roundId, openedAt, timeLimitSeconds: 180 }]);
    const input = started[0]!;
    const ends: string[] = [];
    let result = await check(input);
    // 見張りが少し遅れて起きても、終了は制限時間になった時刻で、次の問題の時間は出た時刻から数える
    while (!result.done) {
      expect(result.waitUntil).toBe(iso(3 * MIN));
      ends.push(result.waitUntil);
      vi.setSystemTime(Date.parse(result.waitUntil) + 2_000);
      result = await check(result);
    }
    expect(ends).toHaveLength(3);
    expect(await Promise.all(games.map(async (g) => (await t.repo.getGame(g.gameId))?.confirmedAt))).toEqual(ends);
    expect(await t.repo.getRound(roundId)).toMatchObject({ status: "confirmed", confirmedAt: ends[2] });
    expect(await t.repo.getOpenState()).toBeUndefined();
  });

  it("待つ時刻は秒に切り上げて渡す（Step Functions がミリ秒を切り捨てて、早く起きないように）", async () => {
    advance(250);
    await open();
    expect(await check(started[0]!)).toMatchObject({ waitUntil: iso(3 * MIN + 750) });
  });

  it("確かめる間に時間になっただけなら、1 分待たずにすぐ確かめ直して進める", async () => {
    const { games, roundId } = await open();
    advance(3 * MIN - 5);
    const getRound = t.repo.getRound.bind(t.repo);
    let reads = 0;
    vi.spyOn(t.repo, "getRound").mockImplementation(async (id) => {
      // 進めるかを確かめた後の読み取りの間に、制限時間になる
      if (id === roundId && ++reads === 2) advance(10);
      return getRound(id);
    });
    const result = await check(started[0]!);
    expect(await statusesOf(games)).toEqual(["open", "draft", "draft"]);
    expect(result.done === false && Date.parse(result.waitUntil) - Date.now()).toBeLessThanOrEqual(2_000);
    advance(2_000);
    await check(started[0]!);
    expect(await statusesOf(games)).toEqual(["confirmed", "open", "draft"]);
  });

  it("まとめて出すラウンドは、時間になったら全問を終了して止まる", async () => {
    const { games } = await open({ mode: "all" });
    expect(await check(started[0]!)).toMatchObject({ done: false, waitUntil: iso(3 * MIN) });
    advance(3 * MIN);
    expect((await check(started[0]!)).done).toBe(true);
    expect(await statusesOf(games)).toEqual(["confirmed", "confirmed", "confirmed"]);
  });

  it("制限時間の無いラウンドは見張らず、開始中に付けると始める", async () => {
    const { put, roundId } = await open({ timeLimitSeconds: null });
    expect(started).toEqual([]);
    await put({ name: "名前だけ" });
    expect(started).toEqual([]);
    expect((await put({ timeLimitSeconds: 300 })).status).toBe(200);
    expect(started).toMatchObject([{ roundId, timeLimitSeconds: 300 }]);
  });

  it("手で次の問題へ進めたら待ち直し、画面からの確認と重なっても 1 問しか進まない", async () => {
    const { admin, games, post } = await open();
    advance(MIN);
    await post("next", { currentGameId: games[0].gameId });
    // 1 問目の時間に起きても、2 問目の時間はまだ残っている
    advance(2 * MIN);
    expect(await check(started[0]!)).toMatchObject({ done: false, waitUntil: iso(MIN) });
    expect(await statusesOf(games)).toEqual(["confirmed", "open", "draft"]);
    advance(MIN);
    const [a, b] = await Promise.all([check(started[0]!), check(started[0]!), admin("GET", "/api/admin/rounds")]);
    expect([a.done, b.done]).toEqual([false, false]);
    expect(await statusesOf(games)).toEqual(["confirmed", "confirmed", "open"]);
  });

  it("下書きに戻す・開始し直し・制限時間の変更・消したラウンドでは、前の見張りは何もせずに止まる", async () => {
    const { admin, games, post, put, roundId } = await open();
    await put({ timeLimitSeconds: 60 });
    expect(started).toHaveLength(2);
    advance(MIN);
    expect((await check(started[0]!)).done).toBe(true);
    expect(await statusesOf(games)).toEqual(["open", "draft", "draft"]);
    // 新しい見張りは進める
    expect((await check(started[1]!)).done).toBe(false);
    expect(await statusesOf(games)).toEqual(["confirmed", "open", "draft"]);

    await post("stop", { currentGameId: games[1].gameId });
    expect((await check(started[1]!)).done).toBe(true);
    advance(1);
    await post("open");
    expect(started).toHaveLength(3);
    advance(MIN);
    expect((await check(started[1]!)).done).toBe(true);
    expect(await statusesOf(games)).toEqual(["open", "draft", "draft"]);
    expect((await check(started[2]!)).done).toBe(false);

    await post("stop", { currentGameId: games[1].gameId });
    await admin("DELETE", `/api/admin/rounds/${roundId}`);
    expect((await check(started[2]!)).done).toBe(true);
  });

  it("終了できない問題があれば 1 分ごとに確かめ、直すと進む。6 時間直らなければ止まる", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const admin = await t.adminClient();
    const number = (await admin("POST", "/api/admin/games", { format: "number", name: "予想" })).body.game;
    const { round } = (
      await admin("POST", "/api/admin/rounds", { name: "止まる", gameIds: [number.gameId], timeLimitSeconds: 60 })
    ).body;
    await admin("POST", `/api/admin/rounds/${round.roundId}/open`);
    advance(MIN);
    expect(await check(started[0]!)).toMatchObject({ done: false, waitUntil: iso(MIN) });
    const fixed = await admin("PUT", `/api/admin/games/${number.gameId}`, {
      format: "number",
      name: "予想",
      correctNumber: 5,
      ranks: [{ from: 1, to: 1, points: 10 }],
    });
    expect(fixed.status).toBe(200);
    expect((await check(started[0]!)).done).toBe(true);
    expect((await t.repo.getRound(round.roundId))?.status).toBe("confirmed");

    const blocked = (await admin("POST", "/api/admin/games", { format: "number", name: "直さない" })).body.game;
    const next = (
      await admin("POST", "/api/admin/rounds", { name: "止まる 2", gameIds: [blocked.gameId], timeLimitSeconds: 60 })
    ).body.round;
    await admin("POST", `/api/admin/rounds/${next.roundId}/open`);
    advance(6 * 60 * MIN);
    expect((await check(started[1]!)).done).toBe(false);
    advance(MIN);
    expect((await check(started[1]!)).done).toBe(true);
    expect((await t.repo.getRound(next.roundId))?.status).toBe("open");
  });

  it("見張りを始められなくても、開始と制限時間の変更は成功する", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    failStart = true;
    const { games, put } = await open();
    expect(await statusesOf(games)).toEqual(["open", "draft", "draft"]);
    expect((await put({ timeLimitSeconds: 300 })).status).toBe(200);
    expect(error).toHaveBeenCalledTimes(2);
  });
});
