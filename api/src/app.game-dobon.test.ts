import { describe, expect, it } from "vitest";
import { type Client, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("ゲーム（ドボン）", () => {
    let participantSeq = 0;
    const participant = (name: string) => t.register(name, [1, participantSeq++]);
    const me = async (request: Client) => (await request("GET", "/api/me")).body;

    /** 当たり 10 点・5 点、外れ 2 つのドボンを作る */
    async function createDobon(admin: Client, points = [10, 5, 0, 0]) {
      const res = await admin("POST", "/api/admin/games", {
        format: "dobon",
        name: "今月誕生日の人は？",
        choices: points.map((p, i) => ({ text: `選択肢${i + 1}`, points: p })),
      });
      expect(res.status).toBe(201);
      return res.body.game;
    }

    it("いくつでも選んで答え（答え直せない）、終了すると当たりだけなら合計、外れを 1 つでも選ぶと 0 点", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      const b = await participant("鈴木");
      const c = await participant("佐藤");
      const game = await createDobon(admin);
      expect(game).toMatchObject({ format: "dobon", status: "draft", slots: [] });
      const [h10, h5, m1, m2] = game.choices.map((ch: any) => ch.choiceId);
      const answer = (who: typeof a, body: unknown) => who.request("PUT", `/api/game/${game.gameId}/answer`, body);

      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const current = (await a.request("GET", "/api/game/current")).body.game;
      // どれが外れか・点数は返さない
      expect(current).toEqual({
        gameId: game.gameId,
        openedAt: expect.any(String),
        format: "dobon",
        name: game.name,
        description: "",
        choices: game.choices.map((ch: any) => ({ choiceId: ch.choiceId, text: ch.text })),
      });

      // 形が違う答え・無い選択肢・空・重なりは 400
      expect((await answer(a, { choiceId: h10 })).status).toBe(400);
      expect((await answer(a, { choiceIds: [h10, "NOPE"] })).status).toBe(400);
      expect((await answer(a, { choiceIds: [] })).status).toBe(400);
      expect((await answer(a, { choiceIds: [h10, h10] })).status).toBe(400);

      // 選んだ順にかかわらず、選択肢の順で保存する
      expect((await answer(a, { choiceIds: [h5, h10] })).body.game.myChoiceIds).toEqual([h10, h5]);
      const again = await answer(a, { choiceIds: [h10] });
      expect(again.status).toBe(409);
      expect(again.body.error).toBe("already_answered");
      await answer(b, { choiceIds: [h10, m1] });
      await answer(c, { choiceIds: [h5] });
      expect((await a.request("GET", "/api/game/current")).body.game.myChoiceIds).toEqual([h10, h5]);
      // 開催中は点数に数えない
      expect((await me(a.request)).user).toMatchObject({ gamePoints: 0, gameAwards: [] });

      const confirmed = await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      expect(confirmed.body.game).toMatchObject({ status: "confirmed", answerCount: 3 });
      // 選択肢ごとの人数は、選んだ選択肢ごとに数える
      expect(confirmed.body.game.choices.map((ch: any) => ch.answerCount)).toEqual([2, 2, 1, 0]);

      expect((await me(a.request)).user).toMatchObject({
        gamePoints: 15,
        gameAwards: [{ gameName: game.name, slotName: "当たり 2 個", points: 15 }],
      });
      expect((await me(b.request)).user).toMatchObject({
        gamePoints: 0,
        gameAwards: [{ gameName: game.name, slotName: "ドボン", points: 0 }],
      });
      expect((await me(c.request)).user).toMatchObject({ gamePoints: 5 });
      // 終了より後に届いた答えは、点数にも回答数にも数えない
      const late = await participant("遅刻");
      await t.repo.putGameAnswer({
        gameId: game.gameId,
        userId: late.userId,
        choiceIds: [h10, h5],
        answeredAt: new Date(Date.parse(confirmed.body.game.confirmedAt) + 1).toISOString(),
      });
      expect((await me(late.request)).user).toMatchObject({ gamePoints: 0, gameAwards: [] });
      const listed = (await admin("GET", "/api/admin/games")).body.games.find((g: any) => g.gameId === game.gameId);
      expect(listed.answerCount).toBe(3);
      expect(listed.choices.map((ch: any) => ch.answerCount)).toEqual([2, 2, 1, 0]);

      // 幹事の回答の一覧に、選んだ選択肢が出る
      const answers = (await admin("GET", `/api/admin/games/${game.gameId}/answers`)).body.answers;
      expect(answers.map((x: any) => x.choiceIds)).toEqual([[h10, h5], [h10, m1], [h5], [h10, h5]]);

      // 参加者のゲームの結果：当たり・自分の選んだもの・結果（見せる設定にする）
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
      await t.roundOf();
      const results = await t.gameResults(a.request);
      expect(results).toEqual([
        expect.objectContaining({
          gameId: game.gameId,
          format: "dobon",
          correct: "選択肢1・選択肢2",
          myAnswer: "選択肢1・選択肢2",
          myResult: "当たり 2 個",
          winners: [],
        }),
      ]);
      const bResults = await t.gameResults(b.request);
      expect(bResults[0]).toMatchObject({ myAnswer: "選択肢1・選択肢3", myResult: "ドボン" });

      // 点数を直すと計算し直す（外れだった選択肢を当たりにすると、b はドボンでなくなる）
      const choices = game.choices.map((ch: any) => ({
        choiceId: ch.choiceId,
        text: ch.text,
        points: ch.choiceId === m1 ? 3 : ch.points,
      }));
      const edited = await admin("PUT", `/api/admin/games/${game.gameId}`, {
        format: "dobon",
        name: game.name,
        choices,
      });
      expect(edited.status).toBe(200);
      expect((await me(b.request)).user).toMatchObject({
        gamePoints: 13,
        gameAwards: [{ slotName: "当たり 2 個", points: 13 }],
      });
      void m2;
    });

    it("選択肢が 2 個に満たないと開始できず、ドボン以外の形式に複数の選択肢では答えられない", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      const tooFew = await admin("POST", "/api/admin/games", {
        format: "dobon",
        name: "少ない",
        choices: [{ text: "1 つ", points: 10 }],
      });
      expect(tooFew.status).toBe(201);
      const res0 = await admin("POST", `/api/admin/games/${tooFew.body.game.gameId}/open`);
      expect(res0.status).toBe(409);
      expect(res0.body.message).toBe("選択肢を 2 個以上入れてから開始してください");
      const quiz = (
        await admin("POST", "/api/admin/games", {
          format: "quiz",
          name: "クイズ",
          choices: [
            { text: "A", points: 10 },
            { text: "B", points: 0 },
          ],
        })
      ).body.game;
      await admin("POST", `/api/admin/games/${quiz.gameId}/open`);
      const res = await a.request("PUT", `/api/game/${quiz.gameId}/answer`, {
        choiceIds: [quiz.choices[0].choiceId],
      });
      expect(res.status).toBe(400);
    });
  });
});
