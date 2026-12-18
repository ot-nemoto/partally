import { describe, expect, it } from "vitest";
import { prizeImageKey } from "./photo-storage.js";
import { type Client, createClient, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("ゲームの答え（#481）", () => {
    let participantSeq = 0;
    const participant = (name: string) => t.register(name, [1, participantSeq++]);

    /** 管理画面と同じく、アップロード URL をもらって画像を置く */
    async function uploadImage(admin: Client) {
      const res = await admin("POST", "/api/admin/games/image-upload", {});
      expect(res.status).toBe(200);
      t.storage.put(res.body.upload.fields.key, new Uint8Array([1, 2, 3]), "");
      return res.body.imageId as string;
    }
    const served = (imageId: string) => t.storage.get(prizeImageKey(imageId)) !== undefined;
    const quiz = (extra: object = {}) => ({
      format: "quiz",
      name: "誰でしょう",
      choices: [
        { text: "A", points: 10 },
        { text: "B", points: 0 },
      ],
      ...extra,
    });

    it("答えの文章と画像を保存でき、終わるまで参加者には返さず、終わったら答えを返す。差し替え・削除で古い画像を消す", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      const img = await uploadImage(admin);
      const created = await admin("POST", "/api/admin/games", quiz({ answerText: "  正解は A  ", answerImageId: img }));
      expect(created.status).toBe(201);
      const game = created.body.game;
      expect(game).toMatchObject({
        answerText: "正解は A",
        answerImageId: img,
        answerImageUrl: `/prizes/${img}.jpg?signed`,
      });
      expect(served(img)).toBe(true);

      // 開催中は、参加者に答えを返さない
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const current = await a.request("GET", "/api/game/current");
      expect(JSON.stringify(current.body)).not.toContain("正解は A");
      expect(JSON.stringify(current.body)).not.toContain(img);
      expect((await a.request("GET", `/api/game/reveals?ids=${game.gameId}`)).body).toEqual({ reveals: [] });
      expect((await a.request("GET", "/api/game/reveals")).body).toEqual({ reveals: [] });

      // 終わったら返す（ids があってもなくても）
      await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      const reveal = {
        reveals: [
          {
            gameId: game.gameId,
            name: "誰でしょう",
            answerText: "正解は A",
            answerImageUrl: `/prizes/${img}.jpg?signed`,
          },
        ],
      };
      expect((await a.request("GET", `/api/game/reveals?ids=${game.gameId}`)).body).toEqual(reveal);
      expect((await a.request("GET", "/api/game/reveals")).body).toEqual(reveal);
      // ログインしていなければ返さない
      expect((await createClient(t.app)("GET", "/api/game/reveals")).status).toBe(401);

      // 答えの画像を差し替えると、古い画像を消す。文章を空にすると、答えは画像だけになる
      const img2 = await uploadImage(admin);
      const [ch1, ch2] = game.choices;
      const updated = await admin(
        "PUT",
        `/api/admin/games/${game.gameId}`,
        quiz({
          choices: [
            { choiceId: ch1.choiceId, text: "A", points: 10 },
            { choiceId: ch2.choiceId, text: "B", points: 0 },
          ],
          answerText: "",
          answerImageId: img2,
        }),
      );
      expect(updated.status).toBe(200);
      expect(updated.body.game).toMatchObject({ answerText: "", answerImageId: img2 });
      expect([served(img), served(img2)]).toEqual([false, true]);
      expect((await a.request("GET", "/api/game/reveals")).body.reveals).toEqual([
        { gameId: game.gameId, name: "誰でしょう", answerImageUrl: `/prizes/${img2}.jpg?signed` },
      ]);
      // 問題と答えに同じ画像は付けられない
      expect(
        (
          await admin(
            "PUT",
            `/api/admin/games/${game.gameId}`,
            quiz({
              choices: [
                { choiceId: ch1.choiceId, text: "A", points: 10 },
                { choiceId: ch2.choiceId, text: "B", points: 0 },
              ],
              imageId: img2,
              answerImageId: img2,
            }),
          )
        ).status,
      ).toBe(400);

      // 下書きに戻すと、終わっていないので返さない
      await admin("POST", `/api/admin/games/${game.gameId}/unconfirm`);
      expect((await a.request("GET", `/api/game/reveals?ids=${game.gameId}`)).body).toEqual({ reveals: [] });

      // 削除すると、答えの画像も消す
      expect((await admin("DELETE", `/api/admin/games/${game.gameId}`)).status).toBe(200);
      expect(served(img2)).toBe(false);
    });

    it("ラウンドが終わったら、答えを入れたゲームだけを出した順に返す。ids が無ければ、いちばん最近終わったものを返す", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      const create = async (name: string, answerText?: string) =>
        (await admin("POST", "/api/admin/games", quiz({ name, ...(answerText ? { answerText } : {}) }))).body.game
          .gameId as string;
      const g1 = await create("第 1 問", "答えは A です");
      const g2 = await create("第 2 問");
      const g3 = await create("第 3 問", "答えは B です");
      const round = (await admin("POST", "/api/admin/rounds", { name: "第 1 部", gameIds: [g3, g2, g1] })).body.round;
      await admin("POST", `/api/admin/rounds/${round.roundId}/open`);
      expect((await a.request("GET", `/api/game/reveals?ids=${g1},${g2},${g3}`)).body).toEqual({ reveals: [] });

      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/confirm`)).status).toBe(200);
      const expected = {
        round: { roundId: round.roundId, name: "第 1 部" },
        reveals: [
          { gameId: g3, name: "第 3 問", answerText: "答えは B です" },
          { gameId: g1, name: "第 1 問", answerText: "答えは A です" },
        ],
      };
      // 画面が出していたゲームの 1 つからでも、ラウンドの全問の答えを返す。形の正しくない ID は無視する
      expect((await a.request("GET", `/api/game/reveals?ids=${g2},bad-id!`)).body).toEqual(expected);
      expect((await a.request("GET", "/api/game/reveals")).body).toEqual(expected);

      // ゲームの結果にも答えを出す
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
      const results = await t.gameResults(a.request);
      expect(results.map((g) => [g.name, g.answerText])).toEqual([
        ["第 3 問", "答えは B です"],
        ["第 2 問", undefined],
        ["第 1 問", "答えは A です"],
      ]);

      // その後に 1 問だけで終えたゲームがあれば、ids が無いときはそちらを返す
      const single = await create("おまけ", "おまけの答え");
      await admin("POST", `/api/admin/games/${single}/open`);
      await admin("POST", `/api/admin/games/${single}/confirm`);
      expect((await a.request("GET", "/api/game/reveals")).body).toEqual({
        reveals: [{ gameId: single, name: "おまけ", answerText: "おまけの答え" }],
      });
      // 答えを入れたゲームが無ければ、ラウンドの名前も返さない
      const none = await create("答え無し");
      await admin("POST", `/api/admin/games/${none}/open`);
      await admin("POST", `/api/admin/games/${none}/confirm`);
      expect((await a.request("GET", `/api/game/reveals?ids=${none}`)).body).toEqual({ reveals: [] });
    });

    it("多数決は、答え欄が空でも、終わったら選択肢ごとの人数と自分の選択、多数派・少数派を返す。誰が選んだかは返さない（#487）", async () => {
      const admin = await t.adminClient();
      const created = await admin("POST", "/api/admin/games", {
        format: "majority",
        name: "犬か猫か",
        majorityPoints: 10,
        minorityPoints: 0,
        choices: ["犬派", "猫派", "鳥派"].map((text) => ({ text, points: 0 })),
      });
      expect(created.status).toBe(201);
      const game = created.body.game;
      const [dog, cat] = game.choices.map((ch: { choiceId: string }) => ch.choiceId);
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const voters = [await participant("犬一"), await participant("犬二"), await participant("猫一")];
      const picks = [dog, dog, cat];
      for (const [i, v] of voters.entries()) {
        expect((await v.request("PUT", `/api/game/${game.gameId}/answer`, { choiceId: picks[i] })).status).toBe(200);
      }
      // 開催中は返さない
      expect((await voters[0]!.request("GET", `/api/game/reveals?ids=${game.gameId}`)).body).toEqual({ reveals: [] });

      const confirmed = await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      // 確定の直前に受け付けて確定より後に保存された答えは、点数と同じく数えない（猫派が 2 人になって引き分けにならない）
      const other = await participant("見るだけ");
      await t.repo.putGameAnswer({
        gameId: game.gameId,
        userId: other.userId,
        choiceId: cat,
        answeredAt: new Date(Date.parse(confirmed.body.game.confirmedAt) + 1).toISOString(),
      });
      const counts = (mine?: number) =>
        ["犬派", "猫派", "鳥派"].map((text, i) => ({
          text,
          count: [2, 1, 0][i],
          ...(i === mine ? { mine: true } : {}),
        }));
      const reveal = (mine?: number) => ({
        reveals: [
          {
            gameId: game.gameId,
            name: "犬か猫か",
            majorityResult: "多数派: 犬派 / 少数派: 鳥派",
            choiceCounts: counts(mine),
          },
        ],
      });
      const dogReveal = await voters[0]!.request("GET", `/api/game/reveals?ids=${game.gameId}`);
      expect(dogReveal.body).toEqual(reveal(0));
      expect(JSON.stringify(dogReveal.body)).not.toContain("犬二");
      expect((await voters[2]!.request("GET", "/api/game/reveals")).body).toEqual(reveal(1));
      // 数えない答えしか無い人には、自分の印が無い
      expect((await other.request("GET", "/api/game/reveals")).body).toEqual(reveal());
    });
  });
});
