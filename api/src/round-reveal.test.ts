import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoundExpiry } from "./round-expiry.js";
import { checkRoundTimer, type RoundTimerInput } from "./round-timer.js";
import { type Client, useApiTest } from "./test-support.js";

const MIN = 60_000;
const SEC = 1_000;

describe("1 問ずつ出すラウンドの、答えを出す時間（#482）", () => {
  /** API が始めた見張り */
  const started: RoundTimerInput[] = [];
  const t = useApiTest({
    startRoundTimer: async (input) => {
      started.push(input);
    },
  });
  beforeEach(() => {
    started.length = 0;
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
        answerText: `${name} の答え`,
        choices: [
          { text: "A", points: 10 },
          { text: "B", points: 0 },
        ],
      })
    ).body.game;
  const statusesOf = async (games: { gameId: string }[]) =>
    Promise.all(games.map(async (g) => (await t.repo.getGame(g.gameId))?.status));
  /** 答えを 10 秒出す、1 問 3 分のラウンドを作って開始する */
  async function open(extra: Record<string, unknown> = {}, count = 3) {
    const admin = await t.adminClient();
    const games = [];
    for (let i = 1; i <= count; i++) games.push(await quiz(admin, `Q${i}`));
    const body = { name: "答えを出す", gameIds: games.map((g) => g.gameId) };
    const created = await admin("POST", "/api/admin/rounds", {
      ...body,
      mode: "sequential",
      timeLimitSeconds: 180,
      revealSeconds: 10,
      ...extra,
    });
    expect(created.status).toBe(201);
    const { round } = created.body;
    const post = (action: string, data?: unknown) =>
      admin("POST", `/api/admin/rounds/${round.roundId}/${action}`, data);
    const put = (changes: Record<string, unknown>) =>
      admin("PUT", `/api/admin/rounds/${round.roundId}`, { ...body, ...changes });
    const opened = await post("open");
    expect(opened.status).toBe(200);
    return { admin, games, post, put, roundId: round.roundId as string };
  }

  it("見張りは、時間になったら今の問題だけを終了し、答えを出す時間がたってから次の問題を出す。最後の問題はすぐラウンドを終える", async () => {
    const { games, roundId } = await open();
    let result = await check(started[0]!);
    expect(result).toMatchObject({ done: false, waitUntil: iso(3 * MIN) });

    // 1 問目の時間: 1 問目を終了し、出している問題が無いまま、答えを出し終える 10 秒後まで待つ
    advance(3 * MIN);
    const firstEnd = iso();
    result = await check(result);
    expect(await statusesOf(games)).toEqual(["confirmed", "draft", "draft"]);
    expect((await t.repo.getGame(games[0].gameId))?.confirmedAt).toBe(firstEnd);
    expect(await t.repo.getOpenState()).toEqual({ roundId, gameIds: [] });
    expect(result).toMatchObject({ done: false, waitUntil: iso(10 * SEC) });

    // 答えを出している間に起きても、まだ次の問題を出さない
    advance(5 * SEC);
    result = await check(result);
    expect(await statusesOf(games)).toEqual(["confirmed", "draft", "draft"]);
    expect(result).toMatchObject({ done: false, waitUntil: iso(5 * SEC) });

    // 10 秒たったら 2 問目を出し、その時刻から 3 分を数える
    advance(5 * SEC);
    result = await check(result);
    expect(await statusesOf(games)).toEqual(["confirmed", "open", "draft"]);
    expect(result).toMatchObject({ done: false, waitUntil: iso(3 * MIN) });
    advance(3 * MIN);
    result = await check(result);
    advance(10 * SEC);
    result = await check(result);
    expect(await statusesOf(games)).toEqual(["confirmed", "confirmed", "open"]);

    // 最後の問題は答えを出す時間を待たず、時間になったらラウンドを終える（答えは、終わったラウンドとして出る）
    advance(3 * MIN);
    result = await check(result);
    expect(result.done).toBe(true);
    expect(await statusesOf(games)).toEqual(["confirmed", "confirmed", "confirmed"]);
    expect(await t.repo.getRound(roundId)).toMatchObject({ status: "confirmed" });
  });

  it("見張りが答えを出し終える時刻を過ぎてから起きたら、今の問題を終了して、待たずに次の問題を出す", async () => {
    const { games } = await open();
    advance(3 * MIN + 15 * SEC);
    const result = await check(started[0]!);
    expect(await statusesOf(games)).toEqual(["confirmed", "open", "draft"]);
    expect(result).toMatchObject({ done: false, waitUntil: iso(3 * MIN) });
  });

  it("答えを出している間は、画面が覚えているゲームに関係なく、そのラウンドでいちばん最近終わった問題の答えを返す", async () => {
    const { games } = await open();
    const a = await t.register("田中", [0, 0]);
    // 1 問目の答えの時間を過ぎて 2 問目を出し、2 問目の時間にする
    advance(3 * MIN);
    await a.request("GET", "/api/game/current");
    advance(10 * SEC);
    await a.request("GET", "/api/game/current");
    advance(3 * MIN);
    expect((await a.request("GET", "/api/game/current")).body).toMatchObject({
      games: [],
      revealEndsAt: iso(10 * SEC),
    });
    const q2 = { reveals: [{ gameId: games[1].gameId, name: "Q2", answerText: "Q2 の答え" }] };
    // 前の問題を覚えていても、何も覚えていなくても、2 問目の答え
    expect((await a.request("GET", `/api/game/reveals?ids=${games[0].gameId}`)).body).toEqual(q2);
    expect((await a.request("GET", "/api/game/reveals")).body).toEqual(q2);
  });

  it("参加者には、答えを出している間は問題を返さず、次の問題を出す時刻と終わった問題の答えを返す。その間の答えは断る", async () => {
    const { admin, games } = await open();
    const a = await t.register("田中", [0, 0]);
    const first = (await a.request("GET", "/api/game/current")).body;
    expect(first.games.map((g: any) => g.gameId)).toEqual([games[0].gameId]);
    expect(first.endsAt).toBe(iso(3 * MIN));
    expect(first).not.toHaveProperty("revealEndsAt");

    // 時間になったら、画面からの確認で 1 問目を終了して答えを出す
    advance(3 * MIN);
    const revealing = (await a.request("GET", "/api/game/current")).body;
    expect(revealing).toMatchObject({ game: null, games: [], revealEndsAt: iso(10 * SEC) });
    expect(revealing).not.toHaveProperty("endsAt");
    expect((await a.request("GET", `/api/game/reveals?ids=${games[0].gameId}`)).body).toEqual({
      reveals: [{ gameId: games[0].gameId, name: "Q1", answerText: "Q1 の答え" }],
    });
    // 答えを出している間は、中のゲームを読まない（数秒ごとに呼ばれるため）
    const getGame = vi.spyOn(t.repo, "getGame");
    advance(4 * SEC);
    expect((await a.request("GET", "/api/game/current")).body).toMatchObject({ revealEndsAt: iso(6 * SEC) });
    expect(getGame).not.toHaveBeenCalled();
    getGame.mockRestore();
    // 終わった問題への答えは断る
    const choiceId = games[0].choices[0].choiceId;
    expect((await a.request("PUT", `/api/game/${games[0].gameId}/answer`, { choiceId })).status).toBe(409);
    // 管理画面のラウンドにも、答えを出す時間と、出し終える時刻が出る
    const listed = (await admin("GET", "/api/admin/rounds")).body.rounds[0];
    expect(listed).toMatchObject({ revealSeconds: 10, revealEndsAt: iso(6 * SEC) });

    // 答えを出し終えたら、2 問目を返す
    advance(6 * SEC);
    const second = (await a.request("GET", "/api/game/current")).body;
    expect(second.games.map((g: any) => g.gameId)).toEqual([games[1].gameId]);
    expect(second.endsAt).toBe(iso(3 * MIN));
    expect(second).not.toHaveProperty("revealEndsAt");
  });

  it("幹事は、答えを出している間に「次の問題へ」で待たずに次の問題を出せる。時間になった瞬間に押すと、答えを出し始めたことを知らせる", async () => {
    const { games, post } = await open();
    advance(3 * MIN);
    const late = await post("next", { currentGameId: games[0].gameId });
    expect(late.status).toBe(409);
    expect(late.body.message).toBe("制限時間になったため、今の問題を終了して答えを出しています");
    expect(await statusesOf(games)).toEqual(["confirmed", "draft", "draft"]);
    advance(2 * SEC);
    const next = await post("next", { currentGameId: null });
    expect(next.status).toBe(200);
    expect(await statusesOf(games)).toEqual(["confirmed", "open", "draft"]);
    expect(next.body.round.endsAt).toBe(iso(3 * MIN));
  });

  it("答えを出す時間は 0〜300 秒で、0 か null なら無し（今までどおりすぐ次の問題へ）。開始中にも直せる", async () => {
    const { games, put } = await open({ revealSeconds: 0 });
    expect((await put({ revealSeconds: 301 })).status).toBe(400);
    expect((await put({ revealSeconds: 1.5 })).status).toBe(400);
    const listed = await put({ revealSeconds: null });
    expect(listed.status).toBe(200);
    expect(listed.body.round).not.toHaveProperty("revealSeconds");
    advance(3 * MIN);
    await check(started[0]!);
    expect(await statusesOf(games)).toEqual(["confirmed", "open", "draft"]);

    // 開始中に付けると、次の切り替えから使う。省いたら今のまま
    expect((await put({ revealSeconds: 20 })).body.round.revealSeconds).toBe(20);
    expect((await put({})).body.round.revealSeconds).toBe(20);
    advance(3 * MIN);
    expect(await check(started[0]!)).toMatchObject({ waitUntil: iso(20 * SEC) });
    expect(await statusesOf(games)).toEqual(["confirmed", "confirmed", "draft"]);
    // 0 にすると、答えを出している途中でも、次の確認で次の問題を出す
    expect((await put({ revealSeconds: 0 })).body.round).not.toHaveProperty("revealSeconds");
    await check(started[0]!);
    expect(await statusesOf(games)).toEqual(["confirmed", "confirmed", "open"]);
  });

  it("まとめて出すラウンドでは、答えを出す時間を使わない（時間になったら全問を終了する）", async () => {
    const { games } = await open({ mode: "all" });
    advance(3 * MIN);
    expect((await check(started[0]!)).done).toBe(true);
    expect(await statusesOf(games)).toEqual(["confirmed", "confirmed", "confirmed"]);
  });
});
