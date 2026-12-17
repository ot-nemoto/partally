import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("下書きに戻すと、答えと参加も消える（#452）", () => {
    let participantSeq = 0;
    const participant = (name: string) => t.register(name, [4, participantSeq++]);
    const choices = [
      { text: "A", points: 10 },
      { text: "B", points: 0 },
    ];
    const ranks = [{ from: 1, to: 1, points: 10 }];

    // 1 回呼ぶごとに進む時計（同じ時刻の操作が並ばないように）
    beforeEach(() => {
      vi.useFakeTimers({ toFake: ["Date"], now: Date.parse("2026-01-01T00:00:00.000Z") });
    });
    afterEach(() => {
      vi.useRealTimers();
    });
    const tick = () => vi.setSystemTime(Date.now() + 1_000);

    const setup = async (format: string, extra: object) => {
      const admin = await t.adminClient();
      const [a, b] = [await participant("一郎"), await participant("二郎")];
      const { game } = (await admin("POST", "/api/admin/games", { format, name: "やり直す", ...extra })).body;
      const post = async (action: string, body?: object) => {
        tick();
        return admin("POST", `/api/admin/games/${game.gameId}/${action}`, body);
      };
      const answer = async (body: object) => {
        tick();
        return a.request("PUT", `/api/game/${game.gameId}/answer`, body);
      };
      const mine = async () => (await a.request("GET", "/api/game/current")).body.game;
      const points = async () => (await a.request("GET", "/api/me")).body.user.gamePoints;
      const dto = async () => (await admin("GET", "/api/admin/games")).body.games[0];
      return { admin, a, b, game, post, answer, mine, points, dto };
    };

    const FORMATS: [string, object, (s: Awaited<ReturnType<typeof setup>>) => object][] = [
      ["quiz", { choices }, (s) => ({ choiceId: s.game.choices[0].choiceId })],
      ["dobon", { choices }, (s) => ({ choiceIds: [s.game.choices[0].choiceId] })],
      [
        "majority",
        { choices: choices.map(({ text }) => ({ text, points: 0 })), majorityPoints: 10 },
        (s) => ({
          choiceId: s.game.choices[0].choiceId,
        }),
      ],
      ["number", { ranks, correctNumber: 5 }, () => ({ value: 5 })],
      ["vote", { ranks, voterPoints: 10 }, (s) => ({ targetUserId: s.b.userId })],
      ["keyword", { ranks, keyword: "かぎ", keywordMaxAttempts: 2 }, () => ({ text: "かぎ" })],
      ["lottery", { ranks }, () => ({ entry: true })],
    ];
    it.each(FORMATS)(
      "%s: 終了から下書きに戻して開始し直すと、前の答えは数えず、もう一度答えられる",
      async (_, extra, bodyOf) => {
        const s = await setup(_, extra);
        const body = bodyOf(s);
        await s.post("open");
        const before = await s.mine();
        expect((await s.answer(body)).status).toBe(200);
        await s.post("confirm");
        expect(await s.points()).toBe(10);

        expect((await s.post("unconfirm")).body.game).toMatchObject({ status: "draft", storedAnswerCount: 0 });
        expect(await t.repo.listGameAnswersByGame(s.game.gameId)).toEqual([]);
        await s.post("open");
        expect(await s.mine()).toEqual({ ...before, openedAt: expect.any(String) });
        await s.post("confirm");
        expect(await s.points()).toBe(0);

        await s.post("unconfirm");
        await s.post("open");
        expect((await s.answer(body)).status).toBe(200);
        await s.post("confirm");
        expect(await s.points()).toBe(10);
      },
    );

    it.each(FORMATS)("%s: 消し漏れた前の答えも、開始し直した後は数えず、上から答えられる", async (_, extra, bodyOf) => {
      const s = await setup(_, extra);
      const body = bodyOf(s);
      await s.post("open");
      const before = await s.mine();
      await s.answer(body);
      // 一覧の遅れなどで 1 件も消せなかったことにする
      const spy = vi.spyOn(t.repo, "clearGameAnswers").mockRejectedValue(new Error("消せない"));
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      try {
        expect((await s.post("stop")).status).toBe(200);
        expect(await t.repo.listGameAnswersByGame(s.game.gameId)).toHaveLength(1);
        expect(await s.dto()).toMatchObject({ status: "draft", storedAnswerCount: 0, answerCount: 0 });
        await s.post("open");
        expect(await s.mine()).toEqual({ ...before, openedAt: expect.any(String) });
        expect(await s.dto()).toMatchObject({ storedAnswerCount: 0, answerCount: 0 });
        expect((await s.admin("GET", `/api/admin/games/${s.game.gameId}/answers`)).body.answers).toEqual([]);
        expect((await s.answer(body)).status).toBe(200);
        expect(await s.dto()).toMatchObject({ storedAnswerCount: 1 });
        await s.post("confirm");
        expect(await s.points()).toBe(10);
        // 答え直さなければ、前の答えにはポイントが入らない
        await s.post("unconfirm");
        await s.post("open");
        await s.post("confirm");
        expect(await s.points()).toBe(0);
      } finally {
        spy.mockRestore();
        log.mockRestore();
      }
    });

    it("代表チャレンジ: 消し漏れた前の参加も、開始し直した後は数えず、前の希望者は承認できない", async () => {
      const s = await setup("challenge", { responderPoints: 10, audiencePoints: 3 });
      await s.post("open");
      await s.answer({ role: "responder" });
      const spy = vi.spyOn(t.repo, "clearGameAnswers").mockResolvedValue();
      try {
        await s.post("stop");
        await s.post("open");
        expect((await s.mine()).myRole).toBeUndefined();
        expect((await s.post("responder", { userId: s.a.userId })).status).toBe(409);
        expect((await s.answer({ role: "responder" })).body.game.myRole).toBe("responder");
        expect((await s.post("responder", { userId: s.a.userId })).status).toBe(200);
      } finally {
        spy.mockRestore();
      }
    });

    it("下書きに戻す前に受け付けて、戻した後に保存された答えは、開始し直した後に数えない", async () => {
      const s = await setup("quiz", { choices });
      await s.post("open");
      tick();
      const late = {
        gameId: s.game.gameId,
        userId: s.a.userId,
        choiceId: s.game.choices[0].choiceId,
        answeredAt: new Date().toISOString(),
      };
      await s.post("stop");
      await t.repo.putGameAnswer(late);
      await s.post("open");
      expect((await s.mine()).myChoiceId).toBeUndefined();
      await s.post("confirm");
      expect(await s.points()).toBe(0);
    });

    it("この記録を付ける前に開始したゲームは、開始の時刻より前の答えも今までどおり数える", async () => {
      const s = await setup("quiz", { choices });
      await t.repo.putGameAnswer({
        gameId: s.game.gameId,
        userId: s.a.userId,
        choiceId: s.game.choices[0].choiceId,
        answeredAt: "2025-12-31T00:00:00.000Z",
      });
      await s.post("open");
      await s.post("confirm");
      expect(await s.points()).toBe(0);
      const list = t.repo.listGames.bind(t.repo);
      const spy = vi
        .spyOn(t.repo, "listGames")
        .mockImplementation(async () => (await list()).map(({ answersFrom: _, ...game }) => game));
      try {
        expect(await s.points()).toBe(10);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
