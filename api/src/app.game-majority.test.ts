import { describe, expect, it } from "vitest";
import { type Client, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("ゲーム（多数決）", () => {
    let participantSeq = 0;
    const participant = (name: string) => t.register(name, [2, participantSeq++]);
    const me = async (request: Client) => (await request("GET", "/api/me")).body;

    /** 犬派・猫派・鳥派の多数決（多数派 10 点・少数派 5 点）を作る */
    async function createMajority(
      admin: Client,
      texts = ["犬派", "猫派", "鳥派"],
      points = { majority: 10, minority: 5 },
    ) {
      const res = await admin("POST", "/api/admin/games", {
        format: "majority",
        name: "どっち派？",
        choices: texts.map((text) => ({ text, points: 0 })),
        majorityPoints: points.majority,
        minorityPoints: points.minority,
      });
      expect(res.status).toBe(201);
      return res.body.game;
    }

    it("多数派・少数派の点数を保存し、ほかの形式には付けられない", async () => {
      const admin = await t.adminClient();
      const game = await createMajority(admin);
      expect(game).toMatchObject({ format: "majority", status: "draft", majorityPoints: 10, minorityPoints: 5 });

      const quiz = await admin("POST", "/api/admin/games", {
        format: "quiz",
        name: "クイズ",
        choices: [{ text: "A", points: 1 }],
        majorityPoints: 10,
      });
      expect(quiz.status).toBe(400);
      // 100 点を超える点数は 400
      const over = await admin("POST", "/api/admin/games", {
        format: "majority",
        name: "多すぎ",
        choices: [{ text: "A", points: 0 }],
        majorityPoints: 101,
      });
      expect(over.status).toBe(400);
    });

    it("選択肢が 2 個未満だと開始できない", async () => {
      const admin = await t.adminClient();
      const game = await createMajority(admin, ["犬派"]);
      const res = await admin("POST", `/api/admin/games/${game.gameId}/open`);
      expect(res.status).toBe(409);
    });

    it("1 つ選んで答え、終了すると多数派・少数派に点数が入る（0 票の選択肢も数える）", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      const b = await participant("鈴木");
      const c = await participant("佐藤");
      const d = await participant("高橋");
      const game = await createMajority(admin, ["犬派", "猫派", "鳥派", "魚派"]);
      const [dog, cat, bird] = game.choices.map((ch: any) => ch.choiceId);
      const answer = (who: typeof a, body: unknown) => who.request("PUT", `/api/game/${game.gameId}/answer`, body);

      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      // 参加者には点数も票数も返さない
      const current = (await a.request("GET", "/api/game/current")).body.game;
      expect(current).toEqual({
        gameId: game.gameId,
        openedAt: expect.any(String),
        format: "majority",
        name: game.name,
        description: "",
        choices: game.choices.map((ch: any) => ({ choiceId: ch.choiceId, text: ch.text })),
      });
      // 形が違う答え・無い選択肢は 400
      expect((await answer(a, { choiceIds: [dog] })).status).toBe(400);
      expect((await answer(a, { choiceId: "NOPE" })).status).toBe(400);

      // 犬 2・猫 1・鳥 1・魚 0 → 多数派は犬、少数派は 0 票の魚（だれももらわない）
      expect((await answer(a, { choiceId: dog })).body.game.myChoiceId).toBe(dog);
      expect((await answer(a, { choiceId: cat })).status).toBe(409);
      await answer(b, { choiceId: dog });
      await answer(c, { choiceId: cat });
      await answer(d, { choiceId: bird });
      // 開催中は点数に数えない
      expect((await me(a.request)).user).toMatchObject({ gamePoints: 0, gameAwards: [] });

      const confirmed = await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      expect(confirmed.body.game).toMatchObject({ status: "confirmed", answerCount: 4 });
      expect(confirmed.body.game.choices.map((ch: any) => ch.answerCount)).toEqual([2, 1, 1, 0]);

      expect((await me(a.request)).user).toMatchObject({
        gamePoints: 10,
        gameAwards: [{ gameName: game.name, slotName: "多数派（犬派）", points: 10 }],
      });
      expect((await me(b.request)).user).toMatchObject({ gamePoints: 10 });
      // 真ん中の選択肢は 0 点
      expect((await me(c.request)).user).toMatchObject({ gamePoints: 0, gameAwards: [] });
      expect((await me(d.request)).user).toMatchObject({ gamePoints: 0, gameAwards: [] });

      // 参加者のゲームの結果（見せる設定にする）
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
      await t.roundOf();
      const results = await t.gameResults(a.request);
      expect(results[0]).toMatchObject({
        gameId: game.gameId,
        format: "majority",
        correct: "多数派: 犬派 / 少数派: 魚派",
        myAnswer: "犬派",
        myResult: "多数派（犬派）",
        // 誰がどれを選んだか（各側の人数）は見せない
        winners: [],
      });
      expect(results[0].myCorrect).toBeUndefined();
      const cResults = await t.gameResults(c.request);
      expect(cResults[0]).toMatchObject({ myAnswer: "猫派" });
      expect(cResults[0].myResult).toBeUndefined();

      // 点数を直すと計算し直す
      const edited = await admin("PUT", `/api/admin/games/${game.gameId}`, {
        format: "majority",
        name: game.name,
        choices: game.choices.map((ch: any) => ({ choiceId: ch.choiceId, text: ch.text, points: 0 })),
        majorityPoints: 3,
        minorityPoints: 5,
      });
      expect(edited.status).toBe(200);
      expect(edited.body.game).toMatchObject({ majorityPoints: 3, minorityPoints: 5 });
      expect((await me(a.request)).user).toMatchObject({ gamePoints: 3 });
    });

    it("同じ票数の選択肢はどれも多数派（少数派）になり、少数派にも点数が入る", async () => {
      const admin = await t.adminClient();
      // 二つ名が重ならないよう、1 人ずつ登録する
      const voters: Awaited<ReturnType<typeof participant>>[] = [];
      for (const n of ["A", "B", "C", "D", "E"]) voters.push(await participant(`同票${n}`));
      const game = await createMajority(admin);
      const [dog, cat, bird] = game.choices.map((ch: any) => ch.choiceId);
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      // 犬 2・猫 2・鳥 1 → 多数派は犬と猫、少数派は鳥
      const picks = [dog, dog, cat, cat, bird];
      for (const [i, v] of voters.entries()) {
        await v.request("PUT", `/api/game/${game.gameId}/answer`, { choiceId: picks[i] });
      }
      await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      const points = await Promise.all(voters.map(async (v) => (await me(v.request)).user.gamePoints));
      expect(points).toEqual([10, 10, 10, 10, 5]);
      expect((await me((voters[4] as (typeof voters)[number]).request)).user.gameAwards).toEqual([
        expect.objectContaining({ slotName: "少数派（鳥派）", points: 5 }),
      ]);

      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
      await t.roundOf();
      const results = await t.gameResults((voters[0] as (typeof voters)[number]).request);
      expect(results[0].correct).toBe("多数派: 犬派・猫派 / 少数派: 鳥派");
    });

    it("全部の選択肢が同じ票数なら引き分けで、だれにも点数が入らない", async () => {
      const admin = await t.adminClient();
      const a = await participant("引分A");
      const b = await participant("引分B");
      const game = await createMajority(admin, ["犬派", "猫派"]);
      const [dog, cat] = game.choices.map((ch: any) => ch.choiceId);
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      await a.request("PUT", `/api/game/${game.gameId}/answer`, { choiceId: dog });
      await b.request("PUT", `/api/game/${game.gameId}/answer`, { choiceId: cat });
      await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      expect((await me(a.request)).user).toMatchObject({ gamePoints: 0, gameAwards: [] });
      expect((await me(b.request)).user).toMatchObject({ gamePoints: 0, gameAwards: [] });

      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
      await t.roundOf();
      const results = await t.gameResults(a.request);
      expect(results[0]).toMatchObject({ correct: "引き分け", myAnswer: "犬派" });
    });
  });
});
