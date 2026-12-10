import { describe, expect, it, vi } from "vitest";
import { type Client, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("ゲーム（合言葉）", () => {
    let participantSeq = 0;
    const participant = (name: string) => t.register(name, [4, participantSeq++]);

    const me = async (request: Client) => (await request("GET", "/api/me")).body.user;
    const ranks = [
      { from: 1, to: 1, points: 20 },
      { from: 2, to: 3, points: 5 },
    ];

    it("開催 → 合言葉を入れる（不正解は何度でも、正解は先着順）→ 確定で、正解した順の点数が入る", async () => {
      const admin = await t.adminClient();
      const created = await admin("POST", "/api/admin/games", {
        format: "keyword",
        name: "宝探し",
        keyword: " パーティー ",
        ranks,
      });
      expect(created.status).toBe(201);
      const game = created.body.game;
      expect(game).toMatchObject({ format: "keyword", keyword: "パーティー", ranks });

      const people: Awaited<ReturnType<typeof participant>>[] = [];
      for (const n of ["A", "B", "C", "D", "E"]) people.push(await participant(n));
      const send = (who: (typeof people)[number], text: string) =>
        who.request("PUT", `/api/game/${game.gameId}/answer`, { text });
      expect((await send(people[0]!, "パーティー")).body.error).toBe("game_closed");

      expect((await admin("POST", `/api/admin/games/${game.gameId}/open`)).status).toBe(200);
      const current = (await people[0]!.request("GET", "/api/game/current")).body.game;
      expect(current).toMatchObject({ format: "keyword", myKeywordCorrect: false });
      expect(current).not.toHaveProperty("ranks");
      // 合言葉は参加者に返さない
      expect(JSON.stringify(current)).not.toContain("パーティー");

      // 不正解は言葉を保存せず、何度でも試せる（回数を決めていないので、残りの回数は返さない）
      const wrong = await send(people[0]!, "ぱーちー");
      expect(wrong.status).toBe(200);
      expect(wrong.body).toMatchObject({ correct: false, game: { myKeywordCorrect: false } });
      expect(wrong.body.game).not.toHaveProperty("myKeywordAttemptsLeft");
      expect((await people[0]!.request("PUT", `/api/game/${game.gameId}/answer`, { value: 1 })).status).toBe(400);
      expect((await people[0]!.request("PUT", `/api/game/${game.gameId}/answer`, { text: "  " })).status).toBe(400);

      // 正解した順は時刻で決まるので、1 秒ずつ進める
      let now = Date.now();
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const tick = () => {
          now += 1000;
          vi.setSystemTime(now);
        };
        // 表記の揺れは同じ言葉として扱う。正解の順: B, A, D, C（E は不正解のまま）
        tick();
        expect((await send(people[1]!, "ﾊﾟｰﾃｨｰ")).body).toMatchObject({
          correct: true,
          game: { myKeywordCorrect: true },
        });
        tick();
        await send(people[0]!, "ぱーてぃー");
        tick();
        await send(people[3]!, "パー ティー");
        tick();
        await send(people[2]!, "パーティー");
        await send(people[4]!, "違う");
        // 正解した後に送っても、最初に正解した時刻のまま
        tick();
        expect((await send(people[1]!, "パーティー")).body.correct).toBe(true);
        expect((await send(people[1]!, "違う")).body).toMatchObject({
          correct: false,
          game: { myKeywordCorrect: true },
        });
        expect((await people[1]!.request("GET", "/api/game/current")).body.game.myKeywordCorrect).toBe(true);
        expect((await me(people[1]!.request)).gamePoints).toBe(0);

        // 不正解だけの E は、言葉の無い答えとして残る（不正解の回数を数えるため）
        const answers = (await admin("GET", `/api/admin/games/${game.gameId}/answers`)).body.answers;
        expect(answers).toHaveLength(5);
        expect(answers[0]).toMatchObject({ userId: people[1]!.userId, text: "ﾊﾟｰﾃｨｰ" });
        expect(answers.find((a: any) => a.userId === people[4]!.userId).text).toBeUndefined();

        tick();
        expect((await admin("POST", `/api/admin/games/${game.gameId}/confirm`)).status).toBe(200);
      } finally {
        vi.useRealTimers();
      }
      const pts = await Promise.all(people.map(async (p) => (await me(p.request)).gamePoints));
      expect(pts).toEqual([5, 20, 0, 5, 0]);
      expect((await me(people[1]!.request)).gameAwards).toEqual([
        expect.objectContaining({ gameName: "宝探し", slotName: "1 番目に正解", points: 20 }),
      ]);
      expect((await me(people[2]!.request)).gameAwards).toEqual([
        expect.objectContaining({ slotName: "4 番目に正解", points: 0 }),
      ]);

      // 確定後に合言葉を直すと、今の合言葉に合う答えだけで数え直す（B の「ﾊﾟｰﾃｨｰ」は全員同じ言葉なので変わらない）
      const latest = (await admin("GET", "/api/admin/games")).body.games.find((g: any) => g.gameId === game.gameId);
      const base = { format: "keyword", name: "宝探し", baseUpdatedAt: latest.updatedAt };
      expect((await admin("PUT", `/api/admin/games/${game.gameId}`, { ...base, keyword: "違う" })).status).toBe(409);
      const changed = await admin("PUT", `/api/admin/games/${game.gameId}`, { ...base, keyword: "違う", ranks });
      expect(changed.status).toBe(200);
      expect(await Promise.all(people.map(async (p) => (await me(p.request)).gamePoints))).toEqual([0, 0, 0, 0, 0]);
      // 回答数（正解した人数）も、今の合言葉に合う人だけを数える。保存された答えは残っている（回答者の一覧は開ける）
      expect(changed.body.game).toMatchObject({ answerCount: 0, storedAnswerCount: 5 });
    });

    it("別の正解を登録すると、合言葉か別の正解のどれかで正解になり、直すと数え直す。結果の正解は合言葉だけ", async () => {
      const admin = await t.adminClient();
      const base = { format: "keyword", name: "夏祭り", keyword: "はなび", ranks };
      const created = await admin("POST", "/api/admin/games", { ...base, keywordAliases: [" 花火 ", "fireworks"] });
      expect(created.status).toBe(201);
      const game = created.body.game;
      expect(game).toMatchObject({ keyword: "はなび", keywordAliases: ["花火", "fireworks"] });
      // 別の正解が無ければ、保存する項目を持たない（画面には空の一覧で返す）
      const plain = (await admin("POST", "/api/admin/games", { ...base, name: "別の正解なし", keywordAliases: [] }))
        .body.game;
      expect(plain.keywordAliases).toEqual([]);
      expect((await t.repo.getGame(plain.gameId))?.keywordAliases).toBeUndefined();
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const [a, b, c] = [await participant("漢字の人"), await participant("英語の人"), await participant("ほかの人")];
      const send = (who: typeof a, text: string) => who.request("PUT", `/api/game/${game.gameId}/answer`, { text });
      // 参加者には合言葉も別の正解も返さない
      const current = JSON.stringify((await a.request("GET", "/api/game/current")).body);
      for (const word of ["はなび", "花火", "fireworks"]) expect(current).not.toContain(word);

      let now = Date.now();
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        const tick = () => {
          now += 1000;
          vi.setSystemTime(now);
        };
        tick();
        expect((await send(a, "花火")).body).toMatchObject({ correct: true, game: { myKeywordCorrect: true } });
        tick();
        expect((await send(b, "Fire Works")).body.correct).toBe(true);
        tick();
        expect((await send(c, "たいこ")).body.correct).toBe(false);
        tick();
        await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      } finally {
        vi.useRealTimers();
      }
      // 正解した順に点数が入る（どの言葉で正解したかは問わない）
      expect((await me(a.request)).gamePoints).toBe(20);
      expect((await me(b.request)).gamePoints).toBe(5);

      // 結果の正解は合言葉だけ
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
      const result = (await a.request("GET", "/api/game-results")).body.games.find(
        (g: any) => g.gameId === game.gameId,
      );
      expect(result).toMatchObject({ correct: "はなび", myAnswer: "花火" });

      // 終了した後に別の正解を直すと、今の合言葉・別の正解に合う答えだけで数え直す
      const latest = (await admin("GET", "/api/admin/games")).body.games.find((g: any) => g.gameId === game.gameId);
      const changed = await admin("PUT", `/api/admin/games/${game.gameId}`, {
        ...base,
        keywordAliases: ["fireworks"],
        baseUpdatedAt: latest.updatedAt,
      });
      expect(changed.status).toBe(200);
      expect(changed.body.game).toMatchObject({ keywordAliases: ["fireworks"], answerCount: 1 });
      expect((await me(a.request)).gamePoints).toBe(0);
      expect((await me(b.request)).gamePoints).toBe(20);
    });

    it("答えられる回数を決めると、残りの回数を返し、使い切ると正解でも受け付けない。回数は後から直せる", async () => {
      const admin = await t.adminClient();
      const base = { format: "keyword", name: "3 回まで", keyword: "はなび", ranks };
      const created = await admin("POST", "/api/admin/games", { ...base, keywordMaxAttempts: 3 });
      expect(created.status).toBe(201);
      const game = created.body.game;
      expect(game.keywordMaxAttempts).toBe(3);
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const [a, b] = [await participant("当てる人"), await participant("外す人")];
      const send = (who: typeof a, text: string) => who.request("PUT", `/api/game/${game.gameId}/answer`, { text });
      const current = async (who: typeof a) => (await who.request("GET", "/api/game/current")).body.game;
      expect(await current(a)).toMatchObject({ myKeywordCorrect: false, myKeywordAttemptsLeft: 3 });

      // 2 回はずしても、3 回目で当てられる（正解した後も、残りの回数はそのまま）
      expect((await send(a, "たいこ")).body).toMatchObject({ correct: false, game: { myKeywordAttemptsLeft: 2 } });
      expect((await send(a, "ちょうちん")).body).toMatchObject({ correct: false, game: { myKeywordAttemptsLeft: 1 } });
      expect((await send(a, "ハナビ")).body).toMatchObject({
        correct: true,
        game: { myKeywordCorrect: true, myKeywordAttemptsLeft: 1 },
      });
      expect((await send(a, "ちがう")).body).toMatchObject({ correct: false, game: { myKeywordCorrect: true } });

      // 3 回はずすと使い切り。その後は正しい言葉でも 409 で、言葉は保存しない
      for (const word of ["1", "2", "3"]) expect((await send(b, word)).status).toBe(200);
      expect(await current(b)).toMatchObject({ myKeywordCorrect: false, myKeywordAttemptsLeft: 0 });
      const late = await send(b, "はなび");
      expect(late.status).toBe(409);
      expect(late.body.error).toBe("already_answered");
      expect((await t.repo.getGameAnswer(b.userId, game.gameId))?.text).toBeUndefined();

      // 回数を増やすと、また送れる（開催中でも直せる）。外すと何度でも
      const put = async (body: Record<string, unknown>) => {
        const latest = (await admin("GET", "/api/admin/games")).body.games.find((g: any) => g.gameId === game.gameId);
        return admin("PUT", `/api/admin/games/${game.gameId}`, { ...base, ...body, baseUpdatedAt: latest.updatedAt });
      };
      expect((await put({ keywordMaxAttempts: 4 })).body.game.keywordMaxAttempts).toBe(4);
      expect((await current(b)).myKeywordAttemptsLeft).toBe(1);
      const removed = await put({});
      expect(removed.status).toBe(200);
      expect(removed.body.game).not.toHaveProperty("keywordMaxAttempts");
      expect(await current(b)).not.toHaveProperty("myKeywordAttemptsLeft");
      // 回数を減らすと、それまでの不正解で使い切った扱いになる
      expect((await put({ keywordMaxAttempts: 2 })).status).toBe(200);
      expect((await send(b, "はなび")).status).toBe(409);

      // 不正解だけの人は、回答数（正解した人数）にも点数にも入らない
      await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      const games = (await admin("GET", "/api/admin/games")).body.games;
      expect(games.find((g: any) => g.gameId === game.gameId)).toMatchObject({ answerCount: 1, storedAnswerCount: 2 });
      expect((await me(a.request)).gamePoints).toBe(20);
      expect((await me(b.request)).gamePoints).toBe(0);
    });

    it("回数を決めていなくても不正解の回数は数え、開催中に回数を決めると、それまでの不正解も入る", async () => {
      const admin = await t.adminClient();
      const base = { format: "keyword", name: "後から決める", keyword: "かぎ", ranks };
      const game = (await admin("POST", "/api/admin/games", base)).body.game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const a = await participant("先に外した人");
      for (const word of ["1", "2"]) await a.request("PUT", `/api/game/${game.gameId}/answer`, { text: word });
      expect((await t.repo.getGameAnswer(a.userId, game.gameId))?.missCount).toBe(2);
      const latest = (await admin("GET", "/api/admin/games")).body.games.find((g: any) => g.gameId === game.gameId);
      await admin("PUT", `/api/admin/games/${game.gameId}`, {
        ...base,
        keywordMaxAttempts: 3,
        baseUpdatedAt: latest.updatedAt,
      });
      expect((await a.request("GET", "/api/game/current")).body.game.myKeywordAttemptsLeft).toBe(1);
      // 中断しても、不正解の回数は残る
      expect((await admin("POST", `/api/admin/games/${game.gameId}/stop`)).status).toBe(200);
      expect((await admin("POST", `/api/admin/games/${game.gameId}/open`)).status).toBe(200);
      expect((await a.request("GET", "/api/game/current")).body.game.myKeywordAttemptsLeft).toBe(1);
    });

    it("合言葉を直した後に不正解を送っても、直す前の正解は残り、合言葉を戻すとまた数える", async () => {
      const admin = await t.adminClient();
      const base = { format: "keyword", name: "直して戻す", ranks };
      const game = (await admin("POST", "/api/admin/games", { ...base, keyword: "あ" })).body.game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const a = await participant("先に当てた人");
      const send = (text: string) => a.request("PUT", `/api/game/${game.gameId}/answer`, { text });
      expect((await send("あ")).body.correct).toBe(true);
      const first = await t.repo.getGameAnswer(a.userId, game.gameId);
      const edit = async (keyword: string) => {
        const latest = (await admin("GET", "/api/admin/games")).body.games.find((g: any) => g.gameId === game.gameId);
        return admin("PUT", `/api/admin/games/${game.gameId}`, { ...base, keyword, baseUpdatedAt: latest.updatedAt });
      };
      await edit("い");
      expect((await send("う")).body).toMatchObject({ correct: false, game: { myKeywordCorrect: false } });
      // 不正解の回数だけ足し、直す前の正解（言葉と時刻）は残す
      expect(await t.repo.getGameAnswer(a.userId, game.gameId)).toMatchObject({
        text: "あ",
        answeredAt: first!.answeredAt,
        missCount: 1,
      });
      expect((await edit("あ")).body.game.answerCount).toBe(1);
    });

    it("不正解だけの人が不正解を同時に送っても、回数を取りこぼさない（時刻が同じでも回数で比べる）", async () => {
      const admin = await t.adminClient();
      const game = (
        await admin("POST", "/api/admin/games", { format: "keyword", name: "回数で比べる", keyword: "かぎ", ranks })
      ).body.game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const a = await participant("続けて外す人");
      await a.request("PUT", `/api/game/${game.gameId}/answer`, { text: "1" });
      const saved = await t.repo.getGameAnswer(a.userId, game.gameId);
      // この送信を保存する直前に、別の端末から送った不正解が先に保存された（時刻はそのまま、回数だけ増える）
      const put = t.repo.putGameAnswer.bind(t.repo);
      const spy = vi.spyOn(t.repo, "putGameAnswer").mockImplementationOnce(async (answer, expected) => {
        await put({ ...saved!, missCount: 2 });
        return put(answer, expected);
      });
      try {
        expect((await a.request("PUT", `/api/game/${game.gameId}/answer`, { text: "2" })).status).toBe(200);
      } finally {
        spy.mockRestore();
      }
      expect((await t.repo.getGameAnswer(a.userId, game.gameId))?.missCount).toBe(3);
    });

    it("不正解を同時に送っても、回数を取りこぼさず、決めた回数を超えて試せない", async () => {
      const admin = await t.adminClient();
      const game = (
        await admin("POST", "/api/admin/games", {
          format: "keyword",
          name: "同時に送る",
          keyword: "かぎ",
          ranks,
          keywordMaxAttempts: 2,
        })
      ).body.game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const a = await participant("二台で送る人");
      expect((await a.request("PUT", `/api/game/${game.gameId}/answer`, { text: "1" })).status).toBe(200);
      // この送信を保存する直前に、別の端末から送った不正解が先に保存された（2 回目で使い切り）
      const put = t.repo.putGameAnswer.bind(t.repo);
      const spy = vi.spyOn(t.repo, "putGameAnswer").mockImplementationOnce(async (answer, expected) => {
        await put({ gameId: game.gameId, userId: a.userId, missCount: 2, answeredAt: "2999-01-01T00:00:00.000Z" });
        return put(answer, expected);
      });
      try {
        // 読み直すと使い切っているので、正しい言葉でも受け付けない
        const res = await a.request("PUT", `/api/game/${game.gameId}/answer`, { text: "かぎ" });
        expect(res.status).toBe(409);
        expect(res.body.error).toBe("already_answered");
      } finally {
        spy.mockRestore();
      }
      expect(await t.repo.getGameAnswer(a.userId, game.gameId)).toMatchObject({ missCount: 2 });
      expect((await a.request("GET", "/api/game/current")).body.game).toMatchObject({
        myKeywordCorrect: false,
        myKeywordAttemptsLeft: 0,
      });
    });

    it("正解を続けて送っても、後から保存された方が先の正解の時刻を上書きしない", async () => {
      const admin = await t.adminClient();
      const game = (
        await admin("POST", "/api/admin/games", { format: "keyword", name: "二重送信", keyword: "かぎ", ranks })
      ).body.game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const a = await participant("二度押す人");
      // 1 回目の保存の直前に、別の送信の正解が先に保存された
      const put = t.repo.putGameAnswer.bind(t.repo);
      const spy = vi.spyOn(t.repo, "putGameAnswer").mockImplementationOnce(async (answer, expected) => {
        await put({ ...answer, answeredAt: "2000-01-01T00:00:00.000Z" });
        return put(answer, expected);
      });
      try {
        const res = await a.request("PUT", `/api/game/${game.gameId}/answer`, { text: "カギ" });
        expect(res.status).toBe(200);
        expect(res.body).toMatchObject({ correct: true, game: { myKeywordCorrect: true } });
      } finally {
        spy.mockRestore();
      }
      // 先に保存された正解の時刻のまま
      expect((await t.repo.getGameAnswer(a.userId, game.gameId))?.answeredAt).toBe("2000-01-01T00:00:00.000Z");
    });

    it("入力の検証と、範囲が無いと確定できないこと", async () => {
      const admin = await t.adminClient();
      const bad = (body: Record<string, unknown>) =>
        admin("POST", "/api/admin/games", { format: "keyword", name: "合言葉", ...body }).then((r) => r.status);
      expect(await bad({ keyword: " " })).toBe(400);
      expect(await bad({ keyword: "x".repeat(51) })).toBe(400);
      expect(await bad({ keyword: "a", correctNumber: 1 })).toBe(400);
      // 別の正解: 合言葉と同じ言葉（揺れをなくすと同じものも）・重なり・空白だけ・11 個以上・合言葉が無いときは 400
      expect(await bad({ keyword: "はなび", keywordAliases: ["ハナビ"] })).toBe(400);
      expect(await bad({ keyword: "はなび", keywordAliases: ["花火", "花 火"] })).toBe(400);
      expect(await bad({ keyword: "はなび", keywordAliases: [" "] })).toBe(400);
      expect(await bad({ keyword: "a", keywordAliases: Array.from({ length: 11 }, (_, i) => `w${i}`) })).toBe(400);
      expect(await bad({ keyword: "a", keywordAliases: Array.from({ length: 10 }, (_, i) => `w${i}`) })).toBe(201);
      expect(await bad({ keywordAliases: ["花火"] })).toBe(400);
      expect(
        (await admin("POST", "/api/admin/games", { format: "vote", name: "投票", keywordAliases: ["a"] })).status,
      ).toBe(400);
      expect(await bad({ keyword: "a", keywordMaxAttempts: 0 })).toBe(400);
      expect(await bad({ keyword: "a", keywordMaxAttempts: 101 })).toBe(400);
      expect(await bad({ keyword: "a", keywordMaxAttempts: 1.5 })).toBe(400);
      expect(await bad({ keyword: "a", keywordMaxAttempts: 100 })).toBe(201);
      expect(
        (await admin("POST", "/api/admin/games", { format: "vote", name: "投票", keywordMaxAttempts: 3 })).status,
      ).toBe(400);
      expect(
        await admin("POST", "/api/admin/games", { format: "number", name: "n", keyword: "a" }).then((r) => r.status),
      ).toBe(400);
      const game = (await admin("POST", "/api/admin/games", { format: "keyword", name: "合言葉", keyword: "a" })).body
        .game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const res = await admin("POST", `/api/admin/games/${game.gameId}/confirm`);
      expect(res.status).toBe(409);
      expect(res.body.message).toBe("点数の範囲を追加してから終了してください");
    });

    it("合言葉は省いて保存できるが、無いと開始できず、開始した後は外せない（変えるのはよい）", async () => {
      const admin = await t.adminClient();
      const game = (await admin("POST", "/api/admin/games", { format: "keyword", name: "宝探し" })).body.game;
      expect(game.keyword).toBeUndefined();
      const open = await admin("POST", `/api/admin/games/${game.gameId}/open`);
      expect(open.status).toBe(409);
      expect(open.body.message).toBe("合言葉を入れてから開始してください");

      const put = (body: Record<string, unknown>) =>
        admin("PUT", `/api/admin/games/${game.gameId}`, { format: "keyword", name: "宝探し", ...body });
      expect((await put({ keyword: "パーティー" })).status).toBe(200);
      // 下書きの間は外せる
      expect((await put({})).status).toBe(200);
      expect((await put({ keyword: "パーティー" })).status).toBe(200);
      expect((await admin("POST", `/api/admin/games/${game.gameId}/open`)).status).toBe(200);
      const removed = await put({});
      expect(removed.status).toBe(409);
      expect(removed.body.message).toContain("合言葉は外せません");
      expect((await put({ keyword: "ケーキ" })).body.game.keyword).toBe("ケーキ");
      // 終了した後も外せない
      const ranks = [{ from: 1, to: 1, points: 10 }];
      expect((await put({ keyword: "ケーキ", ranks })).status).toBe(200);
      expect((await admin("POST", `/api/admin/games/${game.gameId}/confirm`)).status).toBe(200);
      expect((await put({ ranks })).status).toBe(409);
    });
  });
});
