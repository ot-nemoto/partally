import { beforeEach, describe, expect, it } from "vitest";
import { type Client, jpegBytes, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("ゲーム（代表チャレンジ。#427）", () => {
    let participantSeq = 0;
    // 二つ名の抽選に使う値。テストごとに保存先が新しくなるので、最初から使い直す（使い切ると二つ名が重なる）
    beforeEach(() => {
      participantSeq = 0;
    });
    const participant = (name: string) => t.register(name, [3, participantSeq++]);
    type Participant = Awaited<ReturnType<typeof participant>>;
    const gamePoints = async (who: Participant) => (await who.request("GET", "/api/me")).body.user.gamePoints ?? 0;
    const awards = async (who: Participant) => (await who.request("GET", "/api/me")).body.user.gameAwards ?? [];
    const current = async (who: Participant) => (await who.request("GET", "/api/game/current")).body.game;

    /** 代表チャレンジを作る。押した人だけを観客にする（全員を観客にするのは extra で audienceAll: true。#457） */
    async function createChallenge(admin: Client, extra: Record<string, unknown> = {}) {
      const res = await admin("POST", "/api/admin/games", {
        format: "challenge",
        name: "第 1 問",
        description: "この曲のタイトルは？",
        responderPoints: 10,
        audiencePoints: 3,
        audienceAll: false,
        ...extra,
      });
      expect(res.status).toBe(201);
      return res.body.game as { gameId: string; updatedAt: string };
    }
    const join = (who: Participant, gameId: string, role: string) =>
      who.request("PUT", `/api/game/${gameId}/answer`, { role });
    const approve = (admin: Client, gameId: string, userId: string) =>
      admin("POST", `/api/admin/games/${gameId}/responder`, { userId });
    /** 画面が見ている回答者を決めて、承認を取り消す */
    const revoke = (admin: Client, gameId: string, userId: string) =>
      admin("DELETE", `/api/admin/games/${gameId}/responder`, { userId });
    /** 今の回答者と判定を見ている画面から判定する */
    const judge = async (admin: Client, gameId: string, verdict: string) => {
      const game = await t.repo.getGame(gameId);
      return judgeAs(admin, gameId, verdict, game?.responderId ?? "none", game?.verdict ?? null);
    };
    /** 画面が見ている回答者と判定（まだなら null）を決めて判定する */
    const judgeAs = (
      admin: Client,
      gameId: string,
      verdict: string,
      responderId: string,
      currentVerdict: string | null,
    ) => admin("POST", `/api/admin/games/${gameId}/judge`, { verdict, responderId, currentVerdict });

    /** 一郎・二郎が回答者を希望し、三郎が観客、四郎は参加しない開催中のゲーム */
    async function recruiting(extra: Record<string, unknown> = {}) {
      const admin = await t.adminClient();
      const [a, b, c, d] = [
        await participant("一郎"),
        await participant("二郎"),
        await participant("三郎"),
        await participant("四郎"),
      ];
      const { gameId } = await createChallenge(admin, extra);
      expect((await admin("POST", `/api/admin/games/${gameId}/open`)).status).toBe(200);
      expect((await join(a, gameId, "responder")).status).toBe(200);
      expect((await join(b, gameId, "responder")).status).toBe(200);
      expect((await join(c, gameId, "audience")).status).toBe(200);
      return { admin, gameId, a, b, c, d };
    }

    it("回答者・観客の点数を保存し、ほかの形式には付けられない", async () => {
      const admin = await t.adminClient();
      const game = await createChallenge(admin);
      expect(game).toMatchObject({ format: "challenge", status: "draft", responderPoints: 10, audiencePoints: 3 });
      for (const points of [{ responderPoints: 1 }, { audiencePoints: 1 }, { audienceAll: false }]) {
        const quiz = await admin("POST", "/api/admin/games", { format: "quiz", name: "クイズ", ...points });
        expect(quiz.status).toBe(400);
      }
      expect(
        (await admin("POST", "/api/admin/games", { format: "challenge", name: "多い", audiencePoints: 101 })).status,
      ).toBe(400);
    });

    it("正解なら回答者だけ、不正解なら選ばれなかった希望者を含む観客だけに点数が入り、参加していない人には入らない", async () => {
      const { admin, gameId, a, b, c, d } = await recruiting();
      expect((await approve(admin, gameId, a.userId)).body.game).toMatchObject({ responderId: a.userId });
      // 判定するまでは入らない
      expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([0, 0, 0, 0]);
      const judged = await judge(admin, gameId, "correct");
      expect(judged.body.game).toMatchObject({ status: "confirmed", verdict: "correct" });
      expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([10, 0, 0, 0]);
      expect(await awards(a)).toEqual([{ gameName: "第 1 問", slotName: "回答者（正解）", points: 10 }]);

      // 判定を直すと数え直し、終了した時刻は変わらない
      const changed = await judge(admin, gameId, "wrong");
      expect(changed.body.game).toMatchObject({ verdict: "wrong", confirmedAt: judged.body.game.confirmedAt });
      expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([0, 3, 3, 0]);
      expect(await awards(b)).toEqual([{ gameName: "第 1 問", slotName: "観客（回答者が不正解）", points: 3 }]);
      // 全員分をまとめて数えるランキングでも同じ
      const ranking = (await admin("GET", "/api/admin/ranking")).body.ranking;
      const total = (who: Participant) => ranking.find((e: { userId: string }) => e.userId === who.userId).points;
      expect([a, b, c, d].map(total)).toEqual([0, 3, 3, 0]);

      // 終了した後に点数を直しても数え直す
      const edited = await admin("PUT", `/api/admin/games/${gameId}`, {
        format: "challenge",
        name: "第 1 問",
        responderPoints: 10,
        audiencePoints: 5,
        audienceAll: false,
      });
      expect(edited.status).toBe(200);
      expect(await gamePoints(c)).toBe(5);
    });

    it("回答者が決まるまで、問題文と画像を参加者に返さない。点数は返さない", async () => {
      const upload = (await (await t.adminClient())("POST", "/api/admin/games/image-upload", {})).body;
      t.storage.put(upload.upload.fields.key, jpegBytes(1), "");
      const { imageId } = upload;
      const { admin, gameId, a, b, d } = await recruiting({ imageId });
      const before = (await a.request("GET", "/api/game/current")).body;
      expect(before.game).toMatchObject({ name: "第 1 問", description: "", myRole: "responder" });
      expect(before.game.responder).toBeUndefined();
      expect(before.game.imageUrl).toBeUndefined();
      expect(JSON.stringify(before)).not.toContain("この曲");
      // 参加の応答にも含めない
      expect(JSON.stringify((await join(d, gameId, "audience")).body)).not.toContain("この曲");
      expect(JSON.stringify((await join(d, gameId, "none")).body)).not.toContain("この曲");

      await approve(admin, gameId, a.userId);
      const mine = await current(a);
      expect(mine).toMatchObject({ description: "この曲のタイトルは？", myRole: "responder" });
      expect(mine.imageUrl).toBeTruthy();
      expect(mine.responder.me).toBe(true);
      expect(mine.responder.displayName).toContain("一郎");
      // 選ばれなかった希望者は観客になる。参加していない人には立場が無い
      expect(await current(b)).toMatchObject({ myRole: "audience", responder: { me: false } });
      expect((await current(d)).myRole).toBeUndefined();
      expect(JSON.stringify(mine)).not.toMatch(/responderPoints|audiencePoints|responderId/);
    });

    it("承認までは切り替えと取り消しができ、押し直すと順番が後ろになる。同じものを押しても順番は変わらない", async () => {
      const { admin, gameId, a, b, c } = await recruiting();
      const order = async () =>
        (await admin("GET", `/api/admin/games/${gameId}/answers`)).body.answers
          .filter((x: { role: string }) => x.role === "responder")
          .map((x: { userId: string }) => x.userId);
      const tick = () => new Promise((resolve) => setTimeout(resolve, 3));
      await tick();
      await join(a, gameId, "responder");
      expect(await order()).toEqual([a.userId, b.userId]);
      await tick();
      expect((await join(a, gameId, "none")).body.game.myRole).toBeUndefined();
      expect(await order()).toEqual([b.userId]);
      const count = async () =>
        (await admin("GET", "/api/admin/games")).body.games.find((g: { gameId: string }) => g.gameId === gameId)
          .answerCount;
      expect(await count()).toBe(2);
      // 取り消した人は承認できない
      expect((await approve(admin, gameId, a.userId)).status).toBe(409);
      await tick();
      await join(a, gameId, "responder");
      await tick();
      await join(c, gameId, "responder");
      expect(await order()).toEqual([b.userId, a.userId, c.userId]);
    });

    it("承認した後は、参加・切り替え・取り消しと、2 人目の承認を断る", async () => {
      const { admin, gameId, a, b, c, d } = await recruiting();
      // 観客や参加していない人は承認できない
      expect((await approve(admin, gameId, c.userId)).status).toBe(409);
      expect((await approve(admin, gameId, d.userId)).status).toBe(409);
      expect((await approve(admin, gameId, b.userId)).status).toBe(200);
      for (const res of [
        await join(d, gameId, "audience"),
        await join(c, gameId, "none"),
        await join(b, gameId, "audience"),
      ]) {
        expect(res).toMatchObject({ status: 409, body: { error: "game_closed" } });
      }
      expect((await approve(admin, gameId, a.userId)).status).toBe(409);
      await judge(admin, gameId, "wrong");
      expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([3, 0, 3, 0]);
    });

    it("参加を保存する間に承認されたら、元に戻して断る（新しい参加は残さず、希望者・観客はそのまま）", async () => {
      const { admin, gameId, a, b, c, d } = await recruiting();
      /** 次の保存の直前に、幹事が二郎を承認する */
      const put = t.repo.putGameAnswer.bind(t.repo);
      let approved = false;
      t.repo.putGameAnswer = async (...args) => {
        if (!approved) {
          approved = true;
          expect((await approve(admin, gameId, b.userId)).status).toBe(200);
        }
        return put(...args);
      };
      const reopen = async () => {
        approved = false;
        expect((await revoke(admin, gameId, b.userId)).status).toBe(200);
      };
      expect((await join(d, gameId, "audience")).status).toBe(409);
      expect((await t.repo.getGameAnswer(d.userId, gameId))?.role).toBe("none");
      await reopen();
      expect((await join(c, gameId, "none")).status).toBe(409);
      expect((await t.repo.getGameAnswer(c.userId, gameId))?.role).toBe("audience");
      await reopen();
      // 承認された本人が、同時に取り消した
      expect((await join(b, gameId, "none")).status).toBe(409);
      expect(await current(b)).toMatchObject({ myRole: "responder", responder: { me: true } });

      await judge(admin, gameId, "wrong");
      expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([3, 0, 3, 0]);
    });

    it("古い画面からの判定・承認の取り消しは断り、ポイントを変えない（回答者が替わった・もう判定されていた。#429）", async () => {
      const { admin, gameId, a, b, c } = await recruiting();
      await approve(admin, gameId, a.userId);
      // 一郎を見ている間に、ほかの幹事が二郎に替えた
      await revoke(admin, gameId, a.userId);
      await approve(admin, gameId, b.userId);
      expect((await judgeAs(admin, gameId, "correct", a.userId, null)).status).toBe(409);
      // 承認の取り消しも、見ている人が今の回答者でなければ断る（二郎の承認は残る）
      expect((await revoke(admin, gameId, a.userId)).status).toBe(409);
      expect(await t.repo.getGame(gameId)).toMatchObject({ status: "open", responderId: b.userId });
      // ほかの幹事が先に「正解」で終了した後、開催中のつもりで「不正解」を押した
      expect((await judgeAs(admin, gameId, "correct", b.userId, null)).status).toBe(200);
      expect((await judgeAs(admin, gameId, "wrong", b.userId, null)).status).toBe(409);
      expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([0, 10, 0]);
      // 今の判定を見ていれば直せる。直した後に、直す前の画面から押すと断る
      expect((await judgeAs(admin, gameId, "wrong", b.userId, "correct")).status).toBe(200);
      expect((await judgeAs(admin, gameId, "wrong", b.userId, "correct")).status).toBe(409);
      expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([3, 0, 3]);
      // 終了を取り消した後に、終了済みのつもりで押しても断る
      await admin("POST", `/api/admin/games/${gameId}/unconfirm`);
      expect((await judgeAs(admin, gameId, "correct", b.userId, "wrong")).status).toBe(409);
      // 見ているものを送らない判定は受け付けない
      expect((await admin("POST", `/api/admin/games/${gameId}/judge`, { verdict: "correct" })).status).toBe(400);
    });

    it("同じ人の 2 つの操作が承認と重なっても、締め切った後の参加を残さない（#429）", async () => {
      const { admin, gameId, a, d } = await recruiting();
      const put = t.repo.putGameAnswer.bind(t.repo);
      const signal = () => {
        let done = () => {};
        const wait = new Promise<void>((resolve) => {
          done = resolve;
        });
        return { wait, done };
      };
      const secondSaved = signal();
      const firstReverted = signal();
      let second: ReturnType<typeof join> | undefined;
      let count = 0;
      t.repo.putGameAnswer = async (...args) => {
        if (++count === 1) {
          // 1 つ目の操作が保存する直前に承認され、保存した後（元に戻す前）に 2 つ目の操作が来る
          await approve(admin, gameId, a.userId);
          await put(...args);
          // 2 つ目が読むゲームは、承認の前に読んだもの（同時に処理されている）
          const getGame = t.repo.getGame.bind(t.repo);
          let stale = true;
          t.repo.getGame = async (id) => {
            const game = await getGame(id);
            if (!stale || !game) return game;
            stale = false;
            return { ...game, responderId: undefined };
          };
          second = join(d, gameId, "responder");
          await Promise.race([secondSaved.wait, second]);
          return;
        }
        // 2 つ目の操作の保存（保存の前に断られれば来ない）。1 つ目が元に戻すのを待つ
        if (args[0].role === "responder") {
          await put(...args);
          secondSaved.done();
          await firstReverted.wait;
          return;
        }
        try {
          await put(...args);
        } finally {
          firstReverted.done();
        }
      };
      expect((await join(d, gameId, "audience")).status).toBe(409);
      expect((await second!).status).toBe(409);
      expect((await t.repo.getGameAnswer(d.userId, gameId))?.role).toBe("none");
      await judge(admin, gameId, "wrong");
      expect(await gamePoints(d)).toBe(0);
    });

    it("承認を取り消すと募集に戻り、別の人を承認できる。紐づけを解除した人は承認できない", async () => {
      const { admin, gameId, a, b, d } = await recruiting();
      expect((await revoke(admin, gameId, a.userId)).status).toBe(409);
      await approve(admin, gameId, a.userId);
      const revoked = await revoke(admin, gameId, a.userId);
      expect(revoked.body.game).toMatchObject({ status: "open", answerCount: 3 });
      expect(revoked.body.game.responderId).toBeUndefined();
      expect(await current(b)).toMatchObject({ description: "", myRole: "responder" });
      expect((await join(d, gameId, "responder")).status).toBe(200);
      await admin("POST", `/api/admin/users/${a.userId}/unbind`);
      expect((await approve(admin, gameId, a.userId)).status).toBe(409);
      expect((await approve(admin, gameId, d.userId)).status).toBe(200);
    });

    it("承認と判定をしないと終了できない。下書きに戻す（開催中・終了のどちらからも）と、参加も回答者も判定も消える（#452）", async () => {
      const { admin, gameId, a, c } = await recruiting();
      const post = (action: string) => admin("POST", `/api/admin/games/${gameId}/${action}`);
      expect((await judge(admin, gameId, "correct")).status).toBe(409);
      await approve(admin, gameId, a.userId);
      // 判定の無い「終了」は受け付けない
      expect((await post("confirm")).status).toBe(409);
      expect((await judge(admin, gameId, "maybe")).status).toBe(400);

      const stopped = (await post("stop")).body.game;
      expect(stopped).toMatchObject({ status: "draft", answerCount: 0, storedAnswerCount: 0 });
      expect(stopped.responderId).toBeUndefined();
      expect((await judge(admin, gameId, "correct")).status).toBe(409);

      // 開始し直すと、希望者も観客もいない状態から募集する。前の希望者は承認できない
      await post("open");
      expect((await current(a)).myRole).toBeUndefined();
      expect((await approve(admin, gameId, a.userId)).status).toBe(409);
      await join(a, gameId, "responder");
      await join(c, gameId, "audience");
      await approve(admin, gameId, a.userId);
      await judge(admin, gameId, "wrong");
      expect(await gamePoints(c)).toBe(3);
      const undone = (await post("unconfirm")).body.game;
      expect(undone).toMatchObject({ status: "draft", answerCount: 0, storedAnswerCount: 0 });
      expect(undone.responderId).toBeUndefined();
      expect(undone.verdict).toBeUndefined();
      expect(await gamePoints(c)).toBe(0);
    });

    it("ほかの形式では承認・判定ができず、管理者でなければどちらもできない", async () => {
      const admin = await t.adminClient();
      const a = await participant("一郎");
      const { gameId } = await createChallenge(admin);
      const lottery = (await admin("POST", "/api/admin/games", { format: "lottery", name: "抽選" })).body.game;
      await admin("POST", `/api/admin/games/${lottery.gameId}/open`);
      expect((await join(a, lottery.gameId, "responder")).status).toBe(400);
      expect((await approve(admin, lottery.gameId, a.userId)).status).toBe(400);
      expect((await judge(admin, lottery.gameId, "correct")).status).toBe(400);
      // 管理者でなければ、承認も判定もできない
      expect((await approve(a.request, gameId, a.userId)).status).toBe(401);
      expect((await judge(a.request, gameId, "correct")).status).toBe(401);
    });

    describe("ラウンドの中（#441）", () => {
      const rounds = (admin: Client, path: string, body?: unknown) =>
        admin("POST", `/api/admin/rounds/${path}`, body as never);
      const createRound = (admin: Client, gameIds: string[], extra: Record<string, unknown> = {}) =>
        admin("POST", "/api/admin/rounds", { name: "第 1 部", gameIds, mode: "sequential", ...extra });
      const quizOf = async (admin: Client) =>
        (
          await admin("POST", "/api/admin/games", {
            format: "quiz",
            name: "クイズ",
            choices: [
              { text: "A", points: 5 },
              { text: "B", points: 0 },
            ],
          })
        ).body.game as { gameId: string; choices: { choiceId: string }[] };

      it("「1 問ずつ出す」で制限時間の無いラウンドにだけ入れられる。入れた後に出し方・制限時間を変えるのも断る", async () => {
        const admin = await t.adminClient();
        const { gameId } = await createChallenge(admin);
        for (const extra of [{ mode: "all" }, { mode: undefined }, { timeLimitSeconds: 180 }]) {
          const res = await createRound(admin, [gameId], extra);
          expect(res.status).toBe(409);
          expect(res.body.message).toContain("「第 1 問」は代表チャレンジなので");
        }
        // 空のラウンドに後から入れるとき
        const all = (await createRound(admin, [], { mode: "all" })).body.round;
        const put = (roundId: string, body: Record<string, unknown>) =>
          admin("PUT", `/api/admin/rounds/${roundId}`, { name: "第 1 部", gameIds: [gameId], ...body });
        expect((await put(all.roundId, {})).status).toBe(409);
        expect((await put(all.roundId, { mode: "sequential", timeLimitSeconds: 180 })).status).toBe(409);
        // 出し方を一緒に変えれば入れられる
        expect((await put(all.roundId, { mode: "sequential" })).status).toBe(200);
        expect((await put(all.roundId, { mode: "all" })).status).toBe(409);
        expect((await put(all.roundId, { timeLimitSeconds: 180 })).status).toBe(409);
        // 開催中に制限時間を付けるのも断り、名前だけなら直せる
        expect((await rounds(admin, `${all.roundId}/open`)).status).toBe(200);
        expect((await put(all.roundId, { timeLimitSeconds: 180 })).status).toBe(409);
        expect((await put(all.roundId, { name: "前半" })).status).toBe(200);
        expect((await t.repo.getRound(all.roundId))?.timeLimitSeconds).toBeUndefined();
      });

      it("同時の編集で、入れられないラウンドに入っていれば、開始を断る", async () => {
        const admin = await t.adminClient();
        const { gameId } = await createChallenge(admin);
        const { roundId } = (await createRound(admin, [gameId])).body.round;
        const at = new Date().toISOString();
        // 確認を通った後の保存が重なった状態
        await t.repo.updateRound(roundId, { mode: "all" }, at);
        expect((await rounds(admin, `${roundId}/open`)).status).toBe(409);
        await t.repo.updateRound(roundId, { mode: "sequential", timeLimitSeconds: 180 }, at);
        expect((await rounds(admin, `${roundId}/open`)).status).toBe(409);
        expect((await t.repo.getGame(gameId))?.status).toBe("draft");
      });

      it("判定だけではゲームを終了せず、次へ進んだとき・ラウンドを終了したときに点数が入る。それまで判定を直せ、参加者には見せない", async () => {
        const admin = await t.adminClient();
        const [a, b, c] = [await participant("一郎"), await participant("二郎"), await participant("三郎")];
        const first = (await createChallenge(admin)).gameId;
        const quiz = await quizOf(admin);
        const last = (await createChallenge(admin, { name: "第 3 問" })).gameId;
        const { roundId } = (await createRound(admin, [first, quiz.gameId, last])).body.round;
        await rounds(admin, `${roundId}/open`);
        const next = (currentGameId: string) => rounds(admin, `${roundId}/next`, { currentGameId });

        await join(a, first, "responder");
        await join(b, first, "audience");
        // 承認と判定の前は進めない
        expect((await next(first)).status).toBe(409);
        expect((await approve(admin, first, a.userId)).body.game.roundId).toBe(roundId);
        expect((await next(first)).status).toBe(409);

        const judged = await judge(admin, first, "correct");
        expect(judged.body.game).toMatchObject({ status: "open", verdict: "correct", roundId });
        expect(await gamePoints(a)).toBe(0);
        // 判定した後は、承認を取り消せない。判定は直せる
        expect((await revoke(admin, first, a.userId)).status).toBe(409);
        const seen = (await a.request("GET", "/api/game/current")).body;
        expect(seen.game).toMatchObject({ gameId: first, responder: { me: true } });
        expect(JSON.stringify(seen)).not.toContain("verdict");
        // 判定する前の画面からの判定は断る
        expect((await judgeAs(admin, first, "correct", a.userId, null)).status).toBe(409);
        expect((await judge(admin, first, "wrong")).body.game).toMatchObject({ status: "open", verdict: "wrong" });
        expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([0, 0, 0]);

        expect((await next(first)).status).toBe(200);
        expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([0, 3, 0]);

        await a.request("PUT", `/api/game/${quiz.gameId}/answer`, { choiceId: quiz.choices[0]!.choiceId });
        expect((await next(quiz.gameId)).status).toBe(200);

        // 最後の問題。同じ人がまた回答者になれ、判定するまでラウンドを終了できない
        await join(a, last, "responder");
        await join(c, last, "audience");
        await approve(admin, last, a.userId);
        expect((await rounds(admin, `${roundId}/confirm`)).status).toBe(409);
        await judge(admin, last, "correct");
        expect(await gamePoints(a)).toBe(5);
        expect((await rounds(admin, `${roundId}/confirm`)).body.round.status).toBe("confirmed");
        expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([15, 3, 0]);

        // 終了した後も、判定を直すと数え直す
        expect((await judge(admin, last, "wrong")).body.game).toMatchObject({ status: "confirmed", verdict: "wrong" });
        expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([5, 3, 3]);

        // 下書きに戻すと、全問の回答者と判定と参加が消える
        expect((await rounds(admin, `${roundId}/unconfirm`)).status).toBe(200);
        for (const id of [first, last]) {
          const game = await t.repo.getGame(id);
          expect(game).toMatchObject({ status: "draft" });
          expect(game?.responderId).toBeUndefined();
          expect(game?.verdict).toBeUndefined();
        }
        expect(await t.repo.getGameAnswer(a.userId, first)).toBeUndefined();
        expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([0, 0, 0]);
      });

      it("判定していない代表チャレンジを出しているときの「ここで終了」で、その問題はポイント無しで下書きに戻り、前の問題のポイントは残る（#450）", async () => {
        const admin = await t.adminClient();
        const [a, b] = [await participant("一郎"), await participant("二郎")];
        const first = (await createChallenge(admin)).gameId;
        const second = (await createChallenge(admin, { name: "第 2 問" })).gameId;
        const { roundId } = (await createRound(admin, [first, second])).body.round;
        const finish = (currentGameId: string) => rounds(admin, `${roundId}/finish`, { currentGameId });
        await rounds(admin, `${roundId}/open`);
        await join(a, first, "responder");
        await join(b, first, "audience");
        // 残せる結果がまだ無いので終えられない
        expect((await finish(first)).status).toBe(409);
        await approve(admin, first, a.userId);
        await judge(admin, first, "wrong");
        await rounds(admin, `${roundId}/next`, { currentGameId: first });
        await join(a, second, "responder");
        await approve(admin, second, a.userId);

        expect((await finish(second)).body.round.status).toBe("confirmed");
        expect(await gamePoints(b)).toBe(3);
        const game = await t.repo.getGame(second);
        expect([game?.status, game?.responderId]).toEqual(["draft", undefined]);
        expect(await t.repo.getOpenState()).toBeUndefined();
      });

      it("下書きに戻すと、終了した問題と判定しただけの問題の回答者・判定が消え、開始し直すと選び直しになる", async () => {
        const admin = await t.adminClient();
        const [a, b] = [await participant("一郎"), await participant("二郎")];
        const first = (await createChallenge(admin)).gameId;
        const second = (await createChallenge(admin, { name: "第 2 問" })).gameId;
        const { roundId } = (await createRound(admin, [first, second])).body.round;
        await rounds(admin, `${roundId}/open`);
        for (const id of [first, second]) {
          await join(a, id, "responder");
          await join(b, id, "audience");
          await approve(admin, id, a.userId);
          await judge(admin, id, "wrong");
          if (id === first) expect((await rounds(admin, `${roundId}/next`, { currentGameId: id })).status).toBe(200);
        }
        expect(await gamePoints(b)).toBe(3);
        expect((await rounds(admin, `${roundId}/stop`)).body.round.status).toBe("draft");
        expect(await gamePoints(b)).toBe(0);
        for (const id of [first, second]) {
          const game = await t.repo.getGame(id);
          expect([game?.status, game?.responderId, game?.verdict]).toEqual(["draft", undefined, undefined]);
        }
        await rounds(admin, `${roundId}/open`);
        const again = await current(a);
        expect(again).toMatchObject({ gameId: first, description: "" });
        expect(again.myRole).toBeUndefined();
        expect((await approve(admin, first, a.userId)).status).toBe(409);
      });
    });

    it("ゲームの結果には、回答者の名前と正解・不正解、自分の立場だけを返し、観客の名前は並べない（#441）", async () => {
      const admin = await t.adminClient();
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
      const [a, b, d] = [await participant("一郎"), await participant("二郎"), await participant("四郎")];
      const { gameId } = await createChallenge(admin);
      const { roundId } = (
        await admin("POST", "/api/admin/rounds", { name: "第 1 部", gameIds: [gameId], mode: "sequential" })
      ).body.round;
      const round = (action: string) => admin("POST", `/api/admin/rounds/${roundId}/${action}`);
      const run = async (audience: string, verdict: string) => {
        await round("open");
        await join(a, gameId, "responder");
        await join(b, gameId, audience);
        await approve(admin, gameId, a.userId);
        await judge(admin, gameId, verdict);
        expect((await round("confirm")).status).toBe(200);
      };
      const result = async (who: Participant) =>
        (await who.request("GET", "/api/game-results")).body.rounds[0].games[0];

      await run("audience", "wrong");
      const mine = await result(a);
      expect(mine).toMatchObject({ format: "challenge", answered: true, myRole: "responder", winners: [] });
      expect(mine.responder.displayName).toContain("一郎");
      expect(mine.responder.correct).toBe(false);
      const audience = await result(b);
      expect(audience.myRole).toBe("audience");
      expect(JSON.stringify(audience)).not.toContain("二郎");
      const outside = await result(d);
      expect(outside.answered).toBe(false);
      expect(outside.myRole).toBeUndefined();

      // 参加を取り消した人も、参加していない扱いになる
      await round("unconfirm");
      await run("none", "correct");
      const canceled = await result(b);
      expect(canceled).toMatchObject({ answered: false, responder: { correct: true } });
      expect(canceled.myRole).toBeUndefined();
    });

    describe("何もしなくても全員を観客にする（#457）", () => {
      const answersOf = async (admin: Client, gameId: string) =>
        (await admin("GET", `/api/admin/games/${gameId}/answers`)).body;
      const sorted = (ids: string[] | undefined) => [...(ids ?? [])].sort();

      it("既定はオンで、不正解なら押していない人も含めて、判定したときの登録者（回答者を除く）の全員に入る", async () => {
        const admin = await t.adminClient();
        const [a, b, c, d] = [
          await participant("一郎"),
          await participant("二郎"),
          await participant("三郎"),
          await participant("四郎"),
        ];
        const created = await createChallenge(admin, { audienceAll: undefined });
        expect(created).toMatchObject({ audienceAll: true });
        const { gameId } = created;
        await admin("POST", `/api/admin/games/${gameId}/open`);
        await join(a, gameId, "responder");
        await join(b, gameId, "responder");
        // 押していない人は、回答者が決まるまでは参加していない扱い。画面には全員が観客になることを返す
        expect(await current(c)).toMatchObject({ audienceAll: true });
        expect((await current(c)).myRole).toBeUndefined();
        await approve(admin, gameId, a.userId);
        expect(await current(c)).toMatchObject({ myRole: "audience", audienceAll: true });
        expect(await current(a)).toMatchObject({ myRole: "responder" });
        // 判定の確認に出す観客の人数は、押していない人も数える
        expect((await answersOf(admin, gameId)).audienceCount).toBe(3);

        await judge(admin, gameId, "wrong");
        expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([0, 3, 3, 3]);
        expect(await awards(d)).toEqual([{ gameName: "第 1 問", slotName: "観客（回答者が不正解）", points: 3 }]);
        expect(sorted((await t.repo.getGame(gameId))?.audienceIds)).toEqual(sorted([b, c, d].map((p) => p.userId)));
        const ranking = (await admin("GET", "/api/admin/ranking")).body.ranking;
        const total = (who: Participant) => ranking.find((e: { userId: string }) => e.userId === who.userId).points;
        expect([a, b, c, d].map(total)).toEqual([0, 3, 3, 3]);

        // 判定した後に登録した人は観客にならない。判定を直しても一覧は変えない
        const e = await participant("五郎");
        expect(await gamePoints(e)).toBe(0);
        await judge(admin, gameId, "correct");
        expect(await Promise.all([a, b, c, d, e].map(gamePoints))).toEqual([10, 0, 0, 0, 0]);
        await judge(admin, gameId, "wrong");
        expect(await Promise.all([a, b, c, d, e].map(gamePoints))).toEqual([0, 3, 3, 3, 0]);
        expect((await answersOf(admin, gameId)).audienceCount).toBe(3);

        // 開始した後は、全員を観客にするかを変えられない（点数などは直せる）
        const edit = (extra: Record<string, unknown>) =>
          admin("PUT", `/api/admin/games/${gameId}`, {
            format: "challenge",
            name: "第 1 問",
            responderPoints: 10,
            audiencePoints: 5,
            ...extra,
          });
        expect((await edit({ audienceAll: false })).status).toBe(409);
        expect((await edit({ audienceAll: true })).status).toBe(200);
        expect(await gamePoints(d)).toBe(5);

        // 下書きに戻すと一覧も消え、判定し直すと、そのときの登録者で取り直す
        expect((await admin("POST", `/api/admin/games/${gameId}/unconfirm`)).status).toBe(200);
        expect((await t.repo.getGame(gameId))?.audienceIds).toBeUndefined();
        await admin("POST", `/api/admin/games/${gameId}/open`);
        await join(a, gameId, "responder");
        await approve(admin, gameId, a.userId);
        await judge(admin, gameId, "wrong");
        expect(await Promise.all([a, b, c, d, e].map(gamePoints))).toEqual([0, 5, 5, 5, 5]);
      });

      it("オフなら、これまでどおり押した人だけが観客で、画面には全員が観客になると返さない", async () => {
        const { admin, gameId, a, b, c, d } = await recruiting({ audienceAll: false });
        expect(await current(d)).toMatchObject({ audienceAll: false });
        await approve(admin, gameId, a.userId);
        expect((await current(d)).myRole).toBeUndefined();
        expect((await answersOf(admin, gameId)).audienceCount).toBe(2);
        await judge(admin, gameId, "wrong");
        expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([0, 3, 3, 0]);
        expect((await t.repo.getGame(gameId))?.audienceIds).toBeUndefined();
      });

      it("ラウンドの中では判定したときの登録者を観客にし、次へ進んだとき・「ここで終了」で点数が入る。結果では押していない人も観客", async () => {
        const admin = await t.adminClient();
        const { settings } = (await admin("GET", "/api/admin/settings")).body;
        await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
        const [a, b] = [await participant("一郎"), await participant("二郎")];
        const first = (await createChallenge(admin, { audienceAll: true })).gameId;
        const second = (await createChallenge(admin, { name: "第 2 問", audienceAll: true })).gameId;
        const { roundId } = (
          await admin("POST", "/api/admin/rounds", { name: "第 1 部", gameIds: [first, second], mode: "sequential" })
        ).body.round;
        const rounds = (path: string, body?: unknown) =>
          admin("POST", `/api/admin/rounds/${roundId}/${path}`, body as never);
        await rounds("open");
        await join(a, first, "responder");
        await approve(admin, first, a.userId);
        await judge(admin, first, "wrong");
        // 判定した後、次へ進む前に登録した人は、この問題の観客にならない
        const c = await participant("三郎");
        expect(await gamePoints(b)).toBe(0);
        expect((await rounds("next", { currentGameId: first })).status).toBe(200);
        expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([0, 3, 0]);

        await join(a, second, "responder");
        await approve(admin, second, a.userId);
        await judge(admin, second, "wrong");
        expect((await rounds("finish", { currentGameId: second })).body.round.status).toBe("confirmed");
        expect(await Promise.all([a, b, c].map(gamePoints))).toEqual([0, 6, 3]);

        const results = (await b.request("GET", "/api/game-results")).body.rounds[0].games;
        expect(results.map((g: { answered: boolean; myRole?: string }) => [g.answered, g.myRole])).toEqual([
          [true, "audience"],
          [true, "audience"],
        ]);
        const late = (await c.request("GET", "/api/game-results")).body.rounds[0].games;
        expect(late.map((g: { myRole?: string }) => g.myRole)).toEqual([undefined, "audience"]);
      });

      it("この変更より前に判定したゲーム（観客の一覧が無い）は、押した人だけを観客として数え、点数が変わらない", async () => {
        const { admin, gameId, a, b, c, d } = await recruiting({ audienceAll: undefined });
        await approve(admin, gameId, a.userId);
        // 前の版の判定（観客の一覧を保存しない）
        await t.repo.changeGameStatus(gameId, "open", "confirmed", new Date().toISOString(), undefined, {
          verdict: "wrong",
          responderId: a.userId,
        });
        expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([0, 3, 3, 0]);
        // 判定を直しても、一覧は作らず、押した人だけを観客のまま数える
        await judge(admin, gameId, "correct");
        await judge(admin, gameId, "wrong");
        expect((await t.repo.getGame(gameId))?.audienceIds).toBeUndefined();
        expect(await Promise.all([a, b, c, d].map(gamePoints))).toEqual([0, 3, 3, 0]);
        // 画面にも、押した人だけが観客のゲームとして返す。そのまま保存し直せ、保存済みの設定は書き換えない
        const { game, audienceCount } = await answersOf(admin, gameId);
        expect(game.audienceAll).toBe(false);
        expect(audienceCount).toBe(2);
        const edited = await admin("PUT", `/api/admin/games/${gameId}`, {
          format: "challenge",
          name: "第 1 問（直した）",
          responderPoints: 10,
          audiencePoints: 3,
          audienceAll: game.audienceAll,
        });
        expect(edited.status).toBe(200);
        expect((await t.repo.getGame(gameId))?.audienceAll).toBeUndefined();
      });
    });
  });
});
