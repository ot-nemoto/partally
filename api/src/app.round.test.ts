import { describe, expect, it, vi } from "vitest";
import { type Client, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("ラウンド", () => {
    let participantSeq = 0;
    const participant = (name: string) => t.register(name, [4, participantSeq++]);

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
    const statuses = async (admin: Client) =>
      Object.fromEntries((await admin("GET", "/api/admin/games")).body.games.map((g: any) => [g.name, g.status]));

    it("作って、開始で全問を出し、参加者は全問に答えられ、終了でまとめて同じ時刻に終了する", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      const [q1, q2, q3] = [await quiz(admin, "Q1"), await quiz(admin, "Q2"), await quiz(admin, "Q3")];

      const created = await admin("POST", "/api/admin/rounds", { name: " 第 1 部 ", gameIds: [q2.gameId, q1.gameId] });
      expect(created.status).toBe(201);
      const round = created.body.round;
      expect(round).toMatchObject({ name: "第 1 部", gameIds: [q2.gameId, q1.gameId], status: "draft" });
      // ゲームの一覧に、入っているラウンドが付く
      const games = (await admin("GET", "/api/admin/games")).body.games;
      expect(games.find((g: any) => g.name === "Q1").roundId).toBe(round.roundId);
      expect(games.find((g: any) => g.name === "Q3")).not.toHaveProperty("roundId");

      // ラウンドのゲームは 1 問だけでは開始できない
      expect((await admin("POST", `/api/admin/games/${q1.gameId}/open`)).status).toBe(409);

      // 開始すると、ラウンドの順に全問が出る
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/open`)).body.round.status).toBe("open");
      expect(await statuses(admin)).toEqual({ Q1: "open", Q2: "open", Q3: "draft" });
      const current = (await a.request("GET", "/api/game/current")).body;
      expect(current.round).toEqual({ roundId: round.roundId, name: "第 1 部" });
      expect(current.games.map((g: any) => g.name)).toEqual(["Q2", "Q1"]);
      expect(current.game.name).toBe("Q2");

      // 開催中は、ほかのゲームもラウンドも開始できない。開始中はゲームを出し入れできない（名前は直せる）
      expect((await admin("POST", `/api/admin/games/${q3.gameId}/open`)).status).toBe(409);
      const other = (await admin("POST", "/api/admin/rounds", { name: "第 2 部", gameIds: [q3.gameId] })).body.round;
      expect((await admin("POST", `/api/admin/rounds/${other.roundId}/open`)).status).toBe(409);
      expect(
        (await admin("PUT", `/api/admin/rounds/${round.roundId}`, { name: "第 1 部", gameIds: [q1.gameId] })).status,
      ).toBe(409);
      const renamed = await admin("PUT", `/api/admin/rounds/${round.roundId}`, {
        name: "前半",
        gameIds: [q2.gameId, q1.gameId],
      });
      expect(renamed.body.round.name).toBe("前半");

      // 参加者は全問に答えられる
      for (const g of current.games) {
        const res = await a.request("PUT", `/api/game/${g.gameId}/answer`, { choiceId: g.choices[0].choiceId });
        expect(res.status).toBe(200);
      }
      expect((await a.request("GET", "/api/game/current")).body.games.every((g: any) => g.myChoiceId)).toBe(true);

      // 終了でまとめて終了し、同じ時刻にポイントが入る
      const confirmed = await admin("POST", `/api/admin/rounds/${round.roundId}/confirm`);
      expect(confirmed.body.round.status).toBe("confirmed");
      expect(await statuses(admin)).toMatchObject({ Q1: "confirmed", Q2: "confirmed" });
      const times = (await admin("GET", "/api/admin/games")).body.games
        .filter((g: any) => g.status === "confirmed")
        .map((g: any) => g.confirmedAt);
      expect(new Set(times).size).toBe(1);
      expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(20);
      expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [], event: {} });

      // 終了した後も、まとめて下書きに戻す（ポイントも消える）
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/unconfirm`)).body.round.status).toBe("draft");
      expect(await statuses(admin)).toMatchObject({ Q1: "draft", Q2: "draft" });
      expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);

      // 開始してから下書きに戻すと、全問が下書きに戻り、ほかを開始できる
      await admin("POST", `/api/admin/rounds/${round.roundId}/open`);
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/stop`)).body.round.status).toBe("draft");
      expect(await statuses(admin)).toMatchObject({ Q1: "draft", Q2: "draft" });
      expect((await admin("POST", `/api/admin/rounds/${other.roundId}/open`)).status).toBe(200);
    });

    it("入れられるゲームの決まり: あるもの・下書き・ほかのラウンドに入っていない・重複なし。空では開始できない", async () => {
      const admin = await t.adminClient();
      const [q1, q2] = [await quiz(admin, "Q1"), await quiz(admin, "Q2")];
      const post = (body: object) => admin("POST", "/api/admin/rounds", body).then((r) => r.status);
      expect(await post({ name: "", gameIds: [] })).toBe(400);
      expect(await post({ name: "R", gameIds: [q1.gameId, q1.gameId] })).toBe(400);
      expect(await post({ name: "R", gameIds: ["NOPE"] })).toBe(400);
      const r1 = (await admin("POST", "/api/admin/rounds", { name: "R1", gameIds: [q1.gameId] })).body.round;
      expect(await post({ name: "R2", gameIds: [q1.gameId] })).toBe(409);
      // 開始中の 1 問は入れられない
      await admin("POST", `/api/admin/games/${q2.gameId}/open`);
      expect(await post({ name: "R2", gameIds: [q2.gameId] })).toBe(409);
      await admin("POST", `/api/admin/games/${q2.gameId}/stop`);

      const empty = (await admin("POST", "/api/admin/rounds", { name: "空", gameIds: [] })).body.round;
      expect((await admin("POST", `/api/admin/rounds/${empty.roundId}/open`)).status).toBe(409);

      // 開始できないゲーム（選択肢の無いクイズ・合言葉の無い合言葉）があれば、まとめて理由を添えて 409（下書きのまま）
      const blank = (await admin("POST", "/api/admin/games", { format: "quiz", name: "作りかけ" })).body.game;
      const noKeyword = (await admin("POST", "/api/admin/games", { format: "keyword", name: "宝探し" })).body.game;
      const r3 = (await admin("POST", "/api/admin/rounds", { name: "R3", gameIds: [blank.gameId, noKeyword.gameId] }))
        .body.round;
      const blocked = await admin("POST", `/api/admin/rounds/${r3.roundId}/open`);
      expect(blocked.status).toBe(409);
      expect(blocked.body.message).toBe(
        "「作りかけ」: 選択肢を 2 個以上入れてから開始してください\n「宝探し」: 合言葉を入れてから開始してください",
      );
      expect(await statuses(admin)).toMatchObject({ 作りかけ: "draft", 宝探し: "draft" });
      await admin("DELETE", `/api/admin/rounds/${r3.roundId}`);

      // 終了できない問題があれば、理由を添えて 409（ゲームは開始中のまま）
      const number = (await admin("POST", "/api/admin/games", { format: "number", name: "数" })).body.game;
      await admin("PUT", `/api/admin/rounds/${r1.roundId}`, { name: "R1", gameIds: [q1.gameId, number.gameId] });
      await admin("POST", `/api/admin/rounds/${r1.roundId}/open`);
      const res = await admin("POST", `/api/admin/rounds/${r1.roundId}/confirm`);
      expect(res.status).toBe(409);
      expect(res.body.message).toContain("「数」");
      expect(await statuses(admin)).toMatchObject({ Q1: "open", 数: "open" });
    });

    it("並べ替え・削除。ラウンドを消してもゲームは残り、ゲームを消すとラウンドから外れる", async () => {
      const admin = await t.adminClient();
      const [q1, q2] = [await quiz(admin, "Q1"), await quiz(admin, "Q2")];
      const r1 = (await admin("POST", "/api/admin/rounds", { name: "R1", gameIds: [q1.gameId, q2.gameId] })).body.round;
      const r2 = (await admin("POST", "/api/admin/rounds", { name: "R2", gameIds: [] })).body.round;
      const names = async () => (await admin("GET", "/api/admin/rounds")).body.rounds.map((r: any) => r.name);
      expect(await names()).toEqual(["R1", "R2"]);
      expect((await admin("PUT", "/api/admin/rounds/order", { roundIds: [r2.roundId] })).status).toBe(400);
      expect((await admin("PUT", "/api/admin/rounds/order", { roundIds: [r2.roundId, r1.roundId] })).status).toBe(200);
      expect(await names()).toEqual(["R2", "R1"]);

      await admin("DELETE", `/api/admin/games/${q1.gameId}`);
      expect((await admin("GET", "/api/admin/rounds")).body.rounds[1].gameIds).toEqual([q2.gameId]);

      // 開始中は消せない
      await admin("POST", `/api/admin/rounds/${r1.roundId}/open`);
      expect((await admin("DELETE", `/api/admin/rounds/${r1.roundId}`)).status).toBe(409);
      await admin("POST", `/api/admin/rounds/${r1.roundId}/stop`);
      expect((await admin("DELETE", `/api/admin/rounds/${r1.roundId}`)).status).toBe(200);
      expect(await names()).toEqual(["R2"]);
      // ラウンドから外れたゲームは 1 問で開始できる
      expect((await admin("POST", `/api/admin/games/${q2.gameId}/open`)).status).toBe(200);
    });

    it("まとめて出すラウンドは、終了できない問題があっても「ここで終了」でき、終了できる問題だけにポイントが入る。下書きに戻すと全問が下書きに戻る（#450）", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      const q1 = await quiz(admin, "E1");
      const number = (
        await admin("POST", "/api/admin/games", {
          format: "number",
          name: "正解待ち",
          ranks: [{ from: 1, to: 1, points: 10 }],
        })
      ).body.game;
      const create = async (name: string, gameIds: string[]) =>
        (await admin("POST", "/api/admin/rounds", { name, gameIds })).body.round.roundId;
      const id = await create("途中まで", [q1.gameId, number.gameId]);
      const step = (action: string, body?: object) => admin("POST", `/api/admin/rounds/${id}/${action}`, body);
      const finish = () => step("finish", { currentGameId: null });
      expect((await finish()).status).toBe(409);
      await step("open");
      expect((await step("finish", {})).status).toBe(400);
      await a.request("PUT", `/api/game/${q1.gameId}/answer`, { choiceId: q1.choices[0].choiceId });
      await a.request("PUT", `/api/game/${number.gameId}/answer`, { value: 5 });
      expect((await step("confirm")).status).toBe(409);

      expect((await finish()).body.round.status).toBe("confirmed");
      expect(await statuses(admin)).toMatchObject({ E1: "confirmed", 正解待ち: "draft" });
      // 終了できずに下書きに戻った問題の答えだけが、保存したものから消えている（#452）
      const stored = async () => [
        (await t.repo.listGameAnswersByGame(q1.gameId)).length,
        (await t.repo.listGameAnswersByGame(number.gameId)).length,
      ];
      expect(await stored()).toEqual([1, 0]);
      expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);
      expect(await t.repo.getOpenState()).toBeUndefined();
      expect((await finish()).status).toBe(409);

      expect((await step("unconfirm")).body.round.status).toBe("draft");
      expect(await statuses(admin)).toMatchObject({ E1: "draft", 正解待ち: "draft" });
      expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);
      // 全問の答えが消えている（#452）
      expect(await stored()).toEqual([0, 0]);
      await step("open");
      const { games } = (await a.request("GET", "/api/game/current")).body;
      expect(games.map((g: any) => g.myChoiceId ?? g.myValue)).toEqual([undefined, undefined]);
      // 開始中から下書きに戻しても、全問の答えが消える
      await a.request("PUT", `/api/game/${q1.gameId}/answer`, { choiceId: q1.choices[0].choiceId });
      await a.request("PUT", `/api/game/${number.gameId}/answer`, { value: 5 });
      expect(await stored()).toEqual([1, 1]);
      await step("stop");
      expect(await stored()).toEqual([0, 0]);

      // 終了できる問題が 1 つも無ければ、終えられない
      await admin("PUT", `/api/admin/rounds/${id}`, { name: "途中まで", gameIds: [number.gameId] });
      await step("open");
      const none = await finish();
      expect([none.status, none.body.message]).toEqual([409, expect.stringContaining("下書きに戻す")]);
      expect(await statuses(admin)).toMatchObject({ 正解待ち: "open" });
    });

    describe("1 問ずつ出す（#367）", () => {
      const answerFirst = async (a: Awaited<ReturnType<typeof participant>>) => {
        const [g] = (await a.request("GET", "/api/game/current")).body.games;
        expect(
          (await a.request("PUT", `/api/game/${g.gameId}/answer`, { choiceId: g.choices[0].choiceId })).status,
        ).toBe(200);
        return g;
      };
      const step = async (admin: Client, roundId: string, action: string) =>
        admin("POST", `/api/admin/rounds/${roundId}/${action}`);
      // 次の問題へは、画面が終えるつもりの問題（問題の間なら null）を送る
      const next = async (admin: Client, roundId: string, currentGameId: string | null) =>
        admin("POST", `/api/admin/rounds/${roundId}/next`, { currentGameId });

      /** 問題と問題の間にする（前の版で、出している問題だけを下書きに戻した状態。今は新しくはできない。#417） */
      const toBetween = async (roundId: string, currentGameId: string) =>
        t.repo.stepRound(
          (await t.repo.getRound(roundId))!,
          {
            games: [{ gameId: currentGameId, from: "open", to: "draft" }],
            marker: { kind: "set", gameIds: [], expect: [currentGameId] },
          },
          new Date().toISOString(),
        );

      it("開始で 1 問目だけを出し、次の問題への 1 回で今の問題の終了と次の開始を行い、最後の終了でラウンドも終了する", async () => {
        const admin = await t.adminClient();
        const a = await participant("鈴木");
        const [q1, q2, q3] = [await quiz(admin, "S1"), await quiz(admin, "S2"), await quiz(admin, "S3")];
        const other = await quiz(admin, "単独");
        const created = await admin("POST", "/api/admin/rounds", {
          name: "早押し",
          mode: "sequential",
          gameIds: [q1.gameId, q2.gameId, q3.gameId],
        });
        const round = created.body.round;
        expect(round.mode).toBe("sequential");
        const id = round.roundId;

        // 開始すると 1 問目だけが出る。参加者には 1 問だけのときと同じに見える（ラウンドの名前は付かない）
        expect((await step(admin, id, "open")).body.round.status).toBe("open");
        expect(await statuses(admin)).toMatchObject({ S1: "open", S2: "draft", S3: "draft" });
        const current = (await a.request("GET", "/api/game/current")).body;
        expect(current.games.map((g: any) => g.name)).toEqual(["S1"]);
        expect(current).not.toHaveProperty("round");
        await answerFirst(a);
        // 最後の問題になるまでは、終了（ラウンドを終える）は受け付けない
        expect((await step(admin, id, "confirm")).status).toBe(409);

        // 次の問題へ: 今の問題が終了してポイントが入り、同じ時刻に次の問題が出る。ほかのゲームは開始できない
        expect((await next(admin, id, q1.gameId)).body.round.status).toBe("open");
        expect(await statuses(admin)).toMatchObject({ S1: "confirmed", S2: "open", S3: "draft" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);
        expect((await a.request("GET", "/api/game/current")).body.games.map((g: any) => g.name)).toEqual(["S2"]);
        expect((await t.repo.getGame(q1.gameId))?.confirmedAt).toBe((await t.repo.getGame(q2.gameId))?.openedAt);
        expect((await admin("POST", `/api/admin/games/${other.gameId}/open`)).status).toBe(409);
        // 古い画面からもう一度押されても（終えるつもりの問題が今の問題と違う）、出したばかりの問題は終えない
        const stale = await next(admin, id, q1.gameId);
        expect(stale.status).toBe(409);
        expect(stale.body.message).toContain("状態が変わりました");
        expect(await statuses(admin)).toMatchObject({ S1: "confirmed", S2: "open", S3: "draft" });
        expect((await admin("POST", `/api/admin/rounds/${id}/next`, {})).status).toBe(400);

        // 前の版で問題だけを下書きに戻した状態（問題と問題の間）からも、次の問題へで続けられる（前の答えは数えず、答え直せる。#452）
        await answerFirst(a);
        await toBetween(id, q2.gameId);
        expect(await statuses(admin)).toMatchObject({ S1: "confirmed", S2: "draft", S3: "draft" });
        expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [], event: {} });
        expect((await step(admin, id, "confirm")).status).toBe(409);
        await next(admin, id, null);
        const again = (await a.request("GET", "/api/game/current")).body.games[0];
        expect(again.name).toBe("S2");
        expect(again.myChoiceId).toBeUndefined();
        await answerFirst(a);
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);
        await next(admin, id, q2.gameId);
        expect(await statuses(admin)).toMatchObject({ S1: "confirmed", S2: "confirmed", S3: "open" });

        // 最後の問題では次へは進めず、終了で最後の問題とラウンドが終了し、開催中の印が消える
        await answerFirst(a);
        expect((await next(admin, id, q3.gameId)).status).toBe(409);
        expect((await step(admin, id, "confirm")).body.round.status).toBe("confirmed");
        expect(await statuses(admin)).toMatchObject({ S1: "confirmed", S2: "confirmed", S3: "confirmed" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(30);
        expect((await admin("POST", `/api/admin/games/${other.gameId}/open`)).status).toBe(200);
        await admin("POST", `/api/admin/games/${other.gameId}/stop`);

        // 下書きに戻すのは、まとめて出すときと同じく全問を下書きに戻し、ポイントも消える
        expect((await step(admin, id, "unconfirm")).body.round.status).toBe("draft");
        expect(await statuses(admin)).toMatchObject({ S1: "draft", S2: "draft", S3: "draft" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);
      });

      it("今の問題が抽選なら、次の問題へで終了するときに順番を決める", async () => {
        const admin = await t.adminClient();
        const a = await participant("高橋");
        const lottery = (
          await admin("POST", "/api/admin/games", {
            format: "lottery",
            name: "W1",
            ranks: [{ from: 1, to: 1, points: 30 }],
          })
        ).body.game;
        const q2 = await quiz(admin, "W2");
        const id = (
          await admin("POST", "/api/admin/rounds", {
            name: "抽選から",
            mode: "sequential",
            gameIds: [lottery.gameId, q2.gameId],
          })
        ).body.round.roundId;
        await step(admin, id, "open");
        expect((await a.request("PUT", `/api/game/${lottery.gameId}/answer`, { entry: true })).status).toBe(200);
        await next(admin, id, lottery.gameId);
        expect((await t.repo.getGame(lottery.gameId))?.drawOrder).toEqual([a.userId]);
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(30);
        await step(admin, id, "stop");
      });

      it("途中の「ここで終了」で、終わった問題と出している問題のポイントが残り、出していない問題は結果に出ない。古い画面からは断る（#450）", async () => {
        const admin = await t.adminClient();
        const { settings } = (await admin("GET", "/api/admin/settings")).body;
        await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
        const a = await participant("田中");
        const games = [await quiz(admin, "F1"), await quiz(admin, "F2"), await quiz(admin, "F3")];
        const [q1, q2] = games as [any, any, any];
        const id = (
          await admin("POST", "/api/admin/rounds", {
            name: "切り上げ",
            mode: "sequential",
            gameIds: games.map((g) => g.gameId),
          })
        ).body.round.roundId;
        const finish = (currentGameId: string | null) =>
          admin("POST", `/api/admin/rounds/${id}/finish`, { currentGameId });
        await step(admin, id, "open");
        await answerFirst(a);
        await next(admin, id, q1.gameId);
        await answerFirst(a);

        // ほかの端末で先に進められた古い画面からは、出したばかりの問題を終えない
        for (const stale of [q1.gameId, null]) {
          const res = await finish(stale);
          expect([res.status, res.body.message]).toEqual([409, expect.stringContaining("状態が変わりました")]);
        }
        expect(await statuses(admin)).toMatchObject({ F1: "confirmed", F2: "open", F3: "draft" });

        expect((await finish(q2.gameId)).body.round).toMatchObject({ status: "confirmed" });
        expect(await statuses(admin)).toMatchObject({ F1: "confirmed", F2: "confirmed", F3: "draft" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(20);
        expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [], event: {} });
        const [result] = (await a.request("GET", "/api/game-results")).body.rounds;
        expect(result.games.map((g: any) => g.name)).toEqual(["F1", "F2"]);
        const solo = await quiz(admin, "切り上げの後");
        expect((await admin("POST", `/api/admin/games/${solo.gameId}/open`)).status).toBe(200);
        await admin("POST", `/api/admin/games/${solo.gameId}/stop`);

        // 下書きに戻すと全問が下書きに戻る
        expect((await step(admin, id, "unconfirm")).body.round.status).toBe("draft");
        expect(await statuses(admin)).toMatchObject({ F1: "draft", F2: "draft", F3: "draft" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);

        // 問題と問題の間（今の問題が無い）からも、null を送って終えられる
        await step(admin, id, "open");
        await next(admin, id, q1.gameId);
        await toBetween(id, q2.gameId);
        expect((await finish(null)).body.round.status).toBe("confirmed");
        expect(await statuses(admin)).toMatchObject({ F1: "confirmed", F2: "draft", F3: "draft" });
        expect(await t.repo.getOpenState()).toBeUndefined();
      });

      it("抽選を出しているときの「ここで終了」でも、順番が決まってポイントが入る（#450）", async () => {
        const admin = await t.adminClient();
        const a = await participant("鈴木");
        const lottery = (
          await admin("POST", "/api/admin/games", {
            format: "lottery",
            name: "途中の抽選",
            ranks: [{ from: 1, to: 1, points: 30 }],
          })
        ).body.game;
        const q = await quiz(admin, "抽選の後");
        const id = (
          await admin("POST", "/api/admin/rounds", {
            name: "抽選で切り上げ",
            mode: "sequential",
            gameIds: [lottery.gameId, q.gameId],
          })
        ).body.round.roundId;
        await step(admin, id, "open");
        await a.request("PUT", `/api/game/${lottery.gameId}/answer`, { entry: true });
        await admin("POST", `/api/admin/rounds/${id}/finish`, { currentGameId: lottery.gameId });
        expect((await t.repo.getGame(lottery.gameId))?.drawOrder).toEqual([a.userId]);
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(30);
      });

      it("問題を出している間に下書きに戻すと、ラウンドと全問が下書きに戻り、終了した問題のポイントも答えも消える（#452）。1 問目から開始し直せる（#417）", async () => {
        const admin = await t.adminClient();
        const a = await participant("田中");
        const games = [await quiz(admin, "R1"), await quiz(admin, "R2"), await quiz(admin, "R3")];
        const [q1, q2] = games as [any, any, any];
        const id = (
          await admin("POST", "/api/admin/rounds", {
            name: "途中で戻す",
            mode: "sequential",
            gameIds: games.map((g) => g.gameId),
          })
        ).body.round.roundId;
        await step(admin, id, "open");
        await answerFirst(a);
        await next(admin, id, q1.gameId);
        await answerFirst(a);
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);

        expect((await step(admin, id, "stop")).body.round.status).toBe("draft");
        expect(await statuses(admin)).toMatchObject({ R1: "draft", R2: "draft", R3: "draft" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);
        expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [], event: {} });
        expect((await step(admin, id, "stop")).status).toBe(409);
        // ほかのゲームを開始できる
        const solo = await quiz(admin, "戻した後");
        expect((await admin("POST", `/api/admin/games/${solo.gameId}/open`)).status).toBe(200);
        await admin("POST", `/api/admin/games/${solo.gameId}/stop`);

        // 開始し直すと 1 問目から出る。前の答えは無く、答え直せる
        await step(admin, id, "open");
        expect(await statuses(admin)).toMatchObject({ R1: "open", R2: "draft", R3: "draft" });
        expect((await a.request("GET", "/api/game/current")).body.games[0].myChoiceId).toBeUndefined();
        await answerFirst(a);
        await next(admin, id, q1.gameId);
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);
        expect((await a.request("GET", "/api/game/current")).body.games[0]).toMatchObject({ gameId: q2.gameId });
        expect((await a.request("GET", "/api/game/current")).body.games[0].myChoiceId).toBeUndefined();
        // 1 問目だけを出している間に下書きに戻す
        await step(admin, id, "stop");
        await step(admin, id, "open");
        expect((await step(admin, id, "stop")).body.round.status).toBe("draft");
        expect(await t.repo.getOpenState()).toBeUndefined();
      });

      it("画面が見ていた問題と今の問題が違えば、下書きに戻すのを断り、状態もポイントも変えない。問題を送らなければ確かめない（#420）", async () => {
        const admin = await t.adminClient();
        const a = await participant("伊藤");
        const [q1, q2] = [await quiz(admin, "P1"), await quiz(admin, "P2")];
        const id = (
          await admin("POST", "/api/admin/rounds", {
            name: "古い画面",
            mode: "sequential",
            gameIds: [q1.gameId, q2.gameId],
          })
        ).body.round.roundId;
        const stop = (currentGameId: unknown) => admin("POST", `/api/admin/rounds/${id}/stop`, { currentGameId });
        await step(admin, id, "open");
        await answerFirst(a);
        await next(admin, id, q1.gameId);
        for (const stale of [q1.gameId, null]) {
          const res = await stop(stale);
          expect([res.status, res.body.message]).toEqual([409, expect.stringContaining("状態が変わりました")]);
        }
        expect((await stop(1)).status).toBe(400);
        expect(await statuses(admin)).toMatchObject({ P1: "confirmed", P2: "open" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);
        expect((await stop(q2.gameId)).body.round.status).toBe("draft");
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);
        // 問題と問題の間（今の問題が無い）なら null が合う
        await step(admin, id, "open");
        await toBetween(id, q1.gameId);
        expect((await stop(q1.gameId)).status).toBe(409);
        expect((await stop(null)).body.round.status).toBe("draft");
      });

      it("問題と問題の間（前の版で問題だけを下書きに戻した状態）から下書きに戻しても、ラウンドと全問が下書きに戻り、終了した問題のポイントも消える", async () => {
        const admin = await t.adminClient();
        const a = await participant("佐藤");
        const [q1, q2] = [await quiz(admin, "T1"), await quiz(admin, "T2")];
        const id = (
          await admin("POST", "/api/admin/rounds", {
            name: "戻す",
            mode: "sequential",
            gameIds: [q1.gameId, q2.gameId],
          })
        ).body.round.roundId;
        await step(admin, id, "open");
        await answerFirst(a);
        await next(admin, id, q1.gameId);
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);
        await toBetween(id, q2.gameId);
        expect(await statuses(admin)).toMatchObject({ T1: "confirmed", T2: "draft" });

        expect((await step(admin, id, "stop")).body.round.status).toBe("draft");
        expect(await statuses(admin)).toMatchObject({ T1: "draft", T2: "draft" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);
        // 印も消えているので、ほかのゲームを開始できる
        const solo = await quiz(admin, "あとで");
        expect((await admin("POST", `/api/admin/games/${solo.gameId}/open`)).status).toBe(200);
      });

      it("開始中のラウンドのゲームは削除できない。中が空になったラウンドも下書きに戻せ、開催中の印が残らない", async () => {
        const admin = await t.adminClient();
        const [q1, q2] = [await quiz(admin, "V1"), await quiz(admin, "V2")];
        const id = (
          await admin("POST", "/api/admin/rounds", {
            name: "消す",
            mode: "sequential",
            gameIds: [q1.gameId, q2.gameId],
          })
        ).body.round.roundId;
        await step(admin, id, "open");
        await next(admin, id, q1.gameId);
        await toBetween(id, q2.gameId);
        // 問題の間の、下書きの問題も終了した問題も、開始中のラウンドにあるうちは消せない
        expect((await admin("DELETE", `/api/admin/games/${q2.gameId}`)).status).toBe(409);
        expect((await admin("DELETE", `/api/admin/games/${q1.gameId}`)).status).toBe(409);
        expect(
          (await admin("GET", `/api/admin/rounds`)).body.rounds.find((r: any) => r.roundId === id).gameIds,
        ).toEqual([q1.gameId, q2.gameId]);

        // 前の版などで中が空になっても、下書きに戻す操作で下書きに戻り、印も消える
        const round = await t.repo.getRound(id);
        await t.repo.updateRound(id, { gameIds: [] }, "2026-01-01T00:00:00.000Z", { anyStatus: true });
        expect(round?.status).toBe("open");
        expect((await step(admin, id, "stop")).body.round.status).toBe("draft");
        expect(await t.repo.getOpenState()).toBeUndefined();
      });

      it("出し方は下書きのときだけ変えられる。開始できない問題は、出すときに理由を返す。まとめて出すラウンドに次は無い", async () => {
        const admin = await t.adminClient();
        const q1 = await quiz(admin, "U1");
        const half = (await admin("POST", "/api/admin/games", { format: "quiz", name: "作りかけ", choices: [] })).body
          .game;
        const created = (
          await admin("POST", "/api/admin/rounds", { name: "切り替え", gameIds: [q1.gameId, half.gameId] })
        ).body.round;
        expect(created.mode).toBe("all");
        const id = created.roundId;
        expect((await next(admin, id, null)).status).toBe(409);
        // まとめて出すなら、作りかけの問題があると開始できない。1 問ずつ出すなら、1 問目だけを見て開始できる
        expect((await step(admin, id, "open")).status).toBe(409);
        const body = { name: "切り替え", gameIds: [q1.gameId, half.gameId] };
        expect((await admin("PUT", `/api/admin/rounds/${id}`, { ...body, mode: "sequential" })).body.round.mode).toBe(
          "sequential",
        );
        // 出し方を省くと今のまま
        expect((await admin("PUT", `/api/admin/rounds/${id}`, body)).body.round.mode).toBe("sequential");
        expect((await step(admin, id, "open")).status).toBe(200);
        expect((await admin("PUT", `/api/admin/rounds/${id}`, { ...body, mode: "all" })).status).toBe(409);
        // 次の問題が開始できなければ、次の問題へは断り、今の問題も終了しない
        const res = await next(admin, id, q1.gameId);
        expect(res.status).toBe(409);
        expect(res.body.message).toContain("「作りかけ」");
        expect(await statuses(admin)).toMatchObject({ U1: "open", 作りかけ: "draft" });
        await step(admin, id, "stop");
      });
    });

    it("参加者のゲームの結果は、終了したラウンドだけを終了した順に返し、中のゲームは出した順。ラウンドに入っていないゲームと開催中のラウンドは返さない（#382）", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      try {
        let now = Date.now();
        const tick = () => {
          now += 1000;
          vi.setSystemTime(now);
        };
        const admin = await t.adminClient();
        const a = await participant("結果 見る");
        const { settings } = (await admin("GET", "/api/admin/settings")).body;
        await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
        const results = async () =>
          (await a.request("GET", "/api/game-results")).body.rounds.map((r: any) => [
            r.name,
            r.games.map((g: any) => g.name),
          ]);

        // ラウンドに入っていないゲームは、終了しても返さない
        const single = await quiz(admin, "単独");
        await admin("POST", `/api/admin/games/${single.gameId}/open`);
        tick();
        await admin("POST", `/api/admin/games/${single.gameId}/confirm`);
        expect(await results()).toEqual([]);

        // 1 問ずつ出すラウンドは、問題を終えても、ラウンドが終了するまで返さない
        const [s1, s2] = [await quiz(admin, "S1"), await quiz(admin, "S2")];
        const seq = (
          await admin("POST", "/api/admin/rounds", {
            name: "1 問ずつ",
            mode: "sequential",
            gameIds: [s1.gameId, s2.gameId],
          })
        ).body.round;
        tick();
        await admin("POST", `/api/admin/rounds/${seq.roundId}/open`);
        tick();
        await admin("POST", `/api/admin/rounds/${seq.roundId}/next`, { currentGameId: s1.gameId });
        expect((await t.repo.getGame(s1.gameId))?.status).toBe("confirmed");
        expect(await results()).toEqual([]);
        // 最後の問題の終了でラウンドが終了すると、出した順に返す
        tick();
        expect((await admin("POST", `/api/admin/rounds/${seq.roundId}/confirm`)).status).toBe(200);
        expect(await results()).toEqual([["1 問ずつ", ["S1", "S2"]]]);

        // まとめて出すラウンドは、開催中は返さず、終了すると後に並ぶ。中のゲームはラウンドに入れた順
        const [b1, b2] = [await quiz(admin, "B1"), await quiz(admin, "B2")];
        const batch = (await admin("POST", "/api/admin/rounds", { name: "まとめて", gameIds: [b2.gameId, b1.gameId] }))
          .body.round;
        tick();
        await admin("POST", `/api/admin/rounds/${batch.roundId}/open`);
        expect(await results()).toEqual([["1 問ずつ", ["S1", "S2"]]]);
        tick();
        await admin("POST", `/api/admin/rounds/${batch.roundId}/confirm`);
        expect(await results()).toEqual([
          ["1 問ずつ", ["S1", "S2"]],
          ["まとめて", ["B2", "B1"]],
        ]);

        // 終了を取り消すと、また返さない
        tick();
        await admin("POST", `/api/admin/rounds/${seq.roundId}/unconfirm`);
        expect(await results()).toEqual([["まとめて", ["B2", "B1"]]]);

        // 中のゲームを削除すると、そのゲームだけ消える
        expect((await admin("DELETE", `/api/admin/games/${b1.gameId}`)).status).toBe(200);
        expect(await results()).toEqual([["まとめて", ["B2"]]]);
        // 終了したラウンドを削除すると、中のゲームは終了したまま残るが、結果は返さない
        expect((await admin("DELETE", `/api/admin/rounds/${batch.roundId}`)).status).toBe(200);
        expect((await t.repo.getGame(b2.gameId))?.status).toBe("confirmed");
        expect(await results()).toEqual([]);
      } finally {
        vi.useRealTimers();
      }
    });

    describe("制限時間（#380）", () => {
      const MIN = 60_000;
      /** 時刻を止めて動かせるようにする */
      const withClock = async (fn: (advance: (ms: number) => void) => Promise<void>) => {
        vi.useFakeTimers({ toFake: ["Date"] });
        let now = Date.now();
        try {
          await fn((ms) => {
            now += ms;
            vi.setSystemTime(now);
          });
        } finally {
          vi.useRealTimers();
        }
      };
      const roundOf = async (admin: Client, roundId: string) =>
        (await admin("GET", "/api/admin/rounds")).body.rounds.find((r: any) => r.roundId === roundId);

      it("制限時間は 30 秒〜180 分の整数の秒で、省くと無し・更新で省くと今のまま・null で無しにする", async () => {
        const admin = await t.adminClient();
        const q = await quiz(admin, "時間 Q");
        const body = { name: "時間", gameIds: [q.gameId] };
        for (const bad of [0, 29, 10801, 30.5, "60"]) {
          expect((await admin("POST", "/api/admin/rounds", { ...body, timeLimitSeconds: bad })).status).toBe(400);
        }
        const plain = (await admin("POST", "/api/admin/rounds", { name: "無し", gameIds: [] })).body.round;
        expect(plain).not.toHaveProperty("timeLimitSeconds");
        const round = (await admin("POST", "/api/admin/rounds", { ...body, timeLimitSeconds: 300 })).body.round;
        expect(round).toMatchObject({ timeLimitSeconds: 300 });
        // 開始していなければ、終了の時刻は無い
        expect(round).not.toHaveProperty("endsAt");
        const id = round.roundId;
        expect((await admin("PUT", `/api/admin/rounds/${id}`, body)).body.round.timeLimitSeconds).toBe(300);
        expect(
          (await admin("PUT", `/api/admin/rounds/${id}`, { ...body, timeLimitSeconds: 10800 })).body.round
            .timeLimitSeconds,
        ).toBe(10800);
        expect(
          (await admin("PUT", `/api/admin/rounds/${id}`, { ...body, timeLimitSeconds: 30 })).body.round
            .timeLimitSeconds,
        ).toBe(30);
        const cleared = (await admin("PUT", `/api/admin/rounds/${id}`, { ...body, timeLimitSeconds: null })).body.round;
        expect(cleared).not.toHaveProperty("timeLimitSeconds");
        expect((await t.repo.getRound(id))?.timeLimitSeconds).toBeUndefined();
      });

      it("まとめて出すラウンドは、時間になると全問とラウンドが終了の時刻で終了し、時間を過ぎた答えは断る", async () => {
        await withClock(async (advance) => {
          const admin = await t.adminClient();
          const a = await participant("時間 内");
          const b = await participant("時間 外");
          const [q1, q2] = [await quiz(admin, "T1"), await quiz(admin, "T2")];
          const round = (
            await admin("POST", "/api/admin/rounds", {
              name: "時間あり",
              gameIds: [q1.gameId, q2.gameId],
              timeLimitSeconds: 180,
            })
          ).body.round;
          const opened = (await admin("POST", `/api/admin/rounds/${round.roundId}/open`)).body.round;
          const endsAt = new Date(Date.parse(opened.openedAt) + 3 * MIN).toISOString();
          expect(opened.endsAt).toBe(endsAt);
          const current = (await a.request("GET", "/api/game/current")).body;
          expect(current.endsAt).toBe(endsAt);

          // 時間の前は答えられる
          advance(3 * MIN - 1000);
          const first = current.games[0];
          expect(
            (await a.request("PUT", `/api/game/${first.gameId}/answer`, { choiceId: first.choices[0].choiceId }))
              .status,
          ).toBe(200);

          // 時間を過ぎた答えは断り、ラウンドは終了の時刻で終了する（幹事が押さなくても）
          advance(2000);
          const late = await b.request("PUT", `/api/game/${first.gameId}/answer`, {
            choiceId: first.choices[0].choiceId,
          });
          expect(late.status).toBe(409);
          expect(late.body.error).toBe("game_closed");
          expect(late.body.message).toContain("制限時間");
          const ended = await t.repo.getRound(round.roundId);
          expect(ended).toMatchObject({ status: "confirmed", confirmedAt: endsAt });
          expect(await statuses(admin)).toMatchObject({ T1: "confirmed", T2: "confirmed" });
          expect((await t.repo.getGame(q1.gameId))?.confirmedAt).toBe(endsAt);
          expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);
          expect((await b.request("GET", "/api/me")).body.user.gamePoints).toBe(0);
          expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [], event: {} });
          // 終了した後は、終了の時刻を返さない
          expect(await roundOf(admin, round.roundId)).not.toHaveProperty("endsAt");
        });
      });

      it("制限時間を確かめた後、保存するまでに時間を過ぎても、受け付けた答えは締め切りの前の時刻で数える（合言葉・投票。クイズも変わらず数える。#458）", async () => {
        await withClock(async (advance) => {
          const admin = await t.adminClient();
          const a = await participant("間際 甲");
          const b = await participant("間際 乙");
          const q = await quiz(admin, "間際 Q");
          const kw = (
            await admin("POST", "/api/admin/games", {
              format: "keyword",
              name: "間際 合言葉",
              keyword: "花火",
              ranks: [{ from: 1, to: 3, points: 20 }],
            })
          ).body.game;
          const vote = (
            await admin("POST", "/api/admin/games", {
              format: "vote",
              name: "間際 投票",
              ranks: [{ from: 1, to: 1, points: 30 }],
              voterPoints: 2,
            })
          ).body.game;
          const round = (
            await admin("POST", "/api/admin/rounds", {
              name: "間際",
              gameIds: [q.gameId, kw.gameId, vote.gameId],
              timeLimitSeconds: 60,
            })
          ).body.round;
          await admin("POST", `/api/admin/rounds/${round.roundId}/open`);
          const choiceId = (await a.request("GET", "/api/game/current")).body.games[0].choices[0].choiceId;
          // 直す前に数えられなかったのは、確かめた後に読み取りのある合言葉と投票。クイズは読み取りが無いが、
          // 保存が遅れても数えることを一緒に確かめる
          // 締め切りの 1 ミリ秒前に受け付け、確かめた後の読み取り（合言葉の前の答え・投票の相手）と保存に時間がかかって、
          // 保存するときには締め切りを過ぎている。3 つの答えをどれも締め切りの前に受け付けるよう、1 つ送るたびに時刻を戻す
          advance(MIN - 1);
          let drift = 0;
          const slow = () => {
            advance(5);
            drift += 5;
          };
          const getAnswer = t.repo.getGameAnswer.bind(t.repo);
          const getUser = t.repo.getUser.bind(t.repo);
          const save = t.repo.putGameAnswer.bind(t.repo);
          const spies = [
            vi.spyOn(t.repo, "getGameAnswer").mockImplementation(async (...args) => {
              slow();
              return getAnswer(...args);
            }),
            // ログインの確かめ（答えた本人）では進めない。投票の相手を読むときだけ
            vi.spyOn(t.repo, "getUser").mockImplementation(async (id) => {
              if (id === b.userId) slow();
              return getUser(id);
            }),
            vi.spyOn(t.repo, "putGameAnswer").mockImplementation(async (...args) => {
              slow();
              return save(...args);
            }),
          ];
          const send = async (gameId: string, body: object) => {
            const res = await a.request("PUT", `/api/game/${gameId}/answer`, body);
            advance(-drift);
            drift = 0;
            return res;
          };
          const answers = [
            await send(q.gameId, { choiceId }),
            await send(kw.gameId, { text: "花火" }),
            await send(vote.gameId, { targetUserId: b.userId }),
          ];
          for (const spy of spies) spy.mockRestore();
          expect(answers.map((r) => r.status)).toEqual([200, 200, 200]);
          expect(answers[1]!.body.correct).toBe(true);
          advance(5);

          // 締め切りを過ぎてから届いた答えは断る
          const late = await b.request("PUT", `/api/game/${q.gameId}/answer`, { choiceId });
          expect(late.status).toBe(409);
          const ended = await t.repo.getRound(round.roundId);
          expect(ended?.status).toBe("confirmed");
          // 答えの時刻は締め切りの前で、受け付けた 3 つとも数える（クイズ 10・合言葉 20・投票した点 2。投票された乙に 30）
          for (const id of [q.gameId, kw.gameId, vote.gameId]) {
            const saved = await t.repo.getGameAnswer(a.userId, id);
            expect(saved!.answeredAt < ended!.confirmedAt!).toBe(true);
          }
          expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(32);
          expect((await b.request("GET", "/api/me")).body.user.gamePoints).toBe(30);
        });
      });

      it("参加者の画面を読むだけでも、時間を過ぎていれば終了する。同時に読んでも 1 回だけ終了する", async () => {
        await withClock(async (advance) => {
          const admin = await t.adminClient();
          const a = await participant("読む 人");
          const q = await quiz(admin, "読む Q");
          const round = (
            await admin("POST", "/api/admin/rounds", { name: "読む", gameIds: [q.gameId], timeLimitSeconds: 60 })
          ).body.round;
          await admin("POST", `/api/admin/rounds/${round.roundId}/open`);
          advance(MIN);
          const spy = vi.spyOn(t.repo, "changeRoundStatus");
          const reads = await Promise.all([1, 2, 3].map(() => a.request("GET", "/api/game/current")));
          expect(reads.every((r) => r.status === 200 && r.body.games.length === 0)).toBe(true);
          expect((await t.repo.getRound(round.roundId))?.status).toBe("confirmed");
          // 書き込みが成功したのは 1 回だけ（ほかは状態が変わっていて断られる）
          const results = await Promise.allSettled(spy.mock.results.map((r) => r.value));
          expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
          spy.mockRestore();
        });
      });

      describe("1 問ずつ出すラウンドは、1 問ごとの制限時間（#421）", () => {
        const sequentialRound = async (admin: Client, games: { gameId: string }[], timeLimitSeconds = 60) => {
          const created = await admin("POST", "/api/admin/rounds", {
            name: "1 問ずつ時間",
            mode: "sequential",
            gameIds: games.map((g) => g.gameId),
            timeLimitSeconds,
          });
          const id = created.body.round.roundId;
          const opened = await admin("POST", `/api/admin/rounds/${id}/open`);
          expect(opened.status).toBe(200);
          return { id, opened: opened.body.round };
        };
        const iso = (ms = 0) => new Date(Date.now() + ms).toISOString();
        const answerFirst = async (p: { request: Client }) => {
          const game = (await p.request("GET", "/api/game/current")).body.games[0];
          return p.request("PUT", `/api/game/${game.gameId}/answer`, { choiceId: game.choices[0].choiceId });
        };

        it("時間になると、出している問題を時間になった時刻で終了してポイントを入れ、次の問題を今の時刻で出す。最後の問題ならラウンドも終わる", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const a = await participant("切替 内");
            const [s1, s2, s3] = [await quiz(admin, "U1"), await quiz(admin, "U2"), await quiz(admin, "U3")];
            const { id, opened } = await sequentialRound(admin, [s1, s2, s3], 600);
            expect(opened.endsAt).toBe(iso(10 * MIN));
            expect((await answerFirst(a)).status).toBe(200);

            // 時間の前は、今までどおり次の問題へ進められる。時間は次の問題を出した時刻から数え直す
            advance(4 * MIN);
            const moved = await admin("POST", `/api/admin/rounds/${id}/next`, { currentGameId: s1.gameId });
            expect(moved.status).toBe(200);
            const deadline = iso(10 * MIN);
            expect(moved.body.round.endsAt).toBe(deadline);

            // 時間を過ぎると、参加者が画面を読むだけで 3 問目に切り替わり、その応答で 3 問目が返る
            advance(10 * MIN + 2_000);
            const current = (await a.request("GET", "/api/game/current")).body;
            expect(current.games.map((g: any) => g.name)).toEqual(["U3"]);
            expect(current.endsAt).toBe(iso(10 * MIN));
            expect(await t.repo.getGame(s2.gameId)).toMatchObject({ status: "confirmed", confirmedAt: deadline });
            expect(await t.repo.getGame(s3.gameId)).toMatchObject({ status: "open", openedAt: iso() });
            expect((await t.repo.getOpenState())?.gameIds).toEqual([s3.gameId]);
            expect((await roundOf(admin, id)).status).toBe("open");
            expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);

            // 最後の問題の時間になると、ラウンドも時間になった時刻で終わる
            const last = iso(10 * MIN);
            advance(11 * MIN);
            const ended = await roundOf(admin, id);
            expect(ended).toMatchObject({ status: "confirmed", confirmedAt: last });
            expect(ended).not.toHaveProperty("endsAt");
            expect(await statuses(admin)).toMatchObject({ U1: "confirmed", U2: "confirmed", U3: "confirmed" });
            expect(await t.repo.getOpenState()).toBeUndefined();

            // 下書きに戻すと、全問とラウンドが下書きに戻る
            expect((await admin("POST", `/api/admin/rounds/${id}/unconfirm`)).body.round.status).toBe("draft");
            expect(await statuses(admin)).toMatchObject({ U1: "draft", U2: "draft", U3: "draft" });
          });
        });

        it("何問分の時間が過ぎた後に確かめても、1 回で進むのは 1 問だけ（次の問題の時間は、そこから数える）", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const games = [await quiz(admin, "V1"), await quiz(admin, "V2"), await quiz(admin, "V3")];
            const { id } = await sequentialRound(admin, games);
            advance(30 * MIN);
            expect((await roundOf(admin, id)).endsAt).toBe(iso(MIN));
            expect(await statuses(admin)).toMatchObject({ V1: "confirmed", V2: "open", V3: "draft" });
          });
        });

        it("時間になった瞬間に同時に読んでも 1 問だけ進み、全員に次の問題が返る", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const a = await participant("同時 人");
            const games = [await quiz(admin, "W1"), await quiz(admin, "W2"), await quiz(admin, "W3")];
            await sequentialRound(admin, games);
            advance(MIN);
            const reads = await Promise.all([1, 2, 3, 4].map(() => a.request("GET", "/api/game/current")));
            expect(reads.map((r) => r.body.games.map((g: any) => g.name))).toEqual([["W2"], ["W2"], ["W2"], ["W2"]]);
            expect(await statuses(admin)).toMatchObject({ W1: "confirmed", W2: "open", W3: "draft" });
          });
        });

        it("ラウンドを読んだ後にほかの人が先に切り替えていたら、出たばかりの次の問題は終えない", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const a = await participant("遅れた 人");
            const games = [await quiz(admin, "X1"), await quiz(admin, "X2"), await quiz(admin, "X3")];
            const { id } = await sequentialRound(admin, games);
            const stale = (await t.repo.getRound(id))!;
            advance(MIN);
            await a.request("GET", "/api/game/current");
            // 切り替わる前に読んだラウンドを返し、その後のゲームの読み取りでは 2 問目が開催中になっている
            const spy = vi.spyOn(t.repo, "getRound").mockResolvedValueOnce(stale);
            expect((await roundOf(admin, id)).endsAt).toBe(iso(MIN));
            spy.mockRestore();
            expect(await statuses(admin)).toMatchObject({ X1: "confirmed", X2: "open", X3: "draft" });
          });
        });

        it("読む間に次の問題へ進んでいたら読み直し、終わったとは返さない", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const a = await participant("混ざる 人");
            const games = [await quiz(admin, "M1"), await quiz(admin, "M2")];
            const { id } = await sequentialRound(admin, games);
            const stale = (await t.repo.getOpenState())!;
            advance(1000);
            await admin("POST", `/api/admin/rounds/${id}/next`, { currentGameId: games[0].gameId });
            const spy = vi.spyOn(t.repo, "getOpenState").mockResolvedValueOnce(stale);
            const read = await a.request("GET", "/api/game/current");
            spy.mockRestore();
            expect(read.body.games.map((g: any) => g.name)).toEqual(["M2"]);
          });
        });

        it("答えを受け付ける途中で次の問題へ進んでいたら、前の問題への答えは断って保存しない", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const a = await participant("途中 人");
            const games = [await quiz(admin, "N1"), await quiz(admin, "N2")];
            await sequentialRound(admin, games);
            const [staleGame, staleState] = [await t.repo.getGame(games[0].gameId), await t.repo.getOpenState()];
            advance(MIN);
            await a.request("GET", "/api/game/current");
            // ゲームと印は切り替わる前、ラウンドは切り替わった後のものを読む
            const spies = [
              vi.spyOn(t.repo, "getGame").mockResolvedValueOnce(staleGame),
              vi.spyOn(t.repo, "getOpenState").mockResolvedValueOnce(staleState),
            ];
            const late = await a.request("PUT", `/api/game/${games[0].gameId}/answer`, {
              choiceId: games[0].choices[0].choiceId,
            });
            for (const spy of spies) spy.mockRestore();
            expect(late.status).toBe(409);
            expect(late.body.error).toBe("game_closed");
            expect(await t.repo.getGameAnswer(a.userId, games[0].gameId)).toBeUndefined();
          });
        });

        it.each([
          ["sequential", "印を読む前"],
          ["sequential", "印を読んだ後"],
          ["all", "印を読む前"],
          ["all", "印を読んだ後"],
        ] as const)(
          "答えを受け付ける途中（%s・%s）でラウンドが終わっていたら、答えは断って保存しない",
          async (mode, when) => {
            await withClock(async (advance) => {
              const admin = await t.adminClient();
              const a = await participant("終わり 人");
              const q = await quiz(admin, "E1");
              const body = { name: "終わる", mode, gameIds: [q.gameId], timeLimitSeconds: 60 };
              const { roundId } = (await admin("POST", "/api/admin/rounds", body)).body.round;
              await admin("POST", `/api/admin/rounds/${roundId}/open`);
              const [staleGame, staleState] = [await t.repo.getGame(q.gameId), await t.repo.getOpenState()];
              advance(MIN);
              await a.request("GET", "/api/game/current");
              expect((await t.repo.getRound(roundId))?.status).toBe("confirmed");
              vi.spyOn(t.repo, "getGame").mockResolvedValueOnce(staleGame);
              if (when === "印を読んだ後") vi.spyOn(t.repo, "getOpenState").mockResolvedValueOnce(staleState);
              const late = await a.request("PUT", `/api/game/${q.gameId}/answer`, { choiceId: q.choices[0].choiceId });
              vi.restoreAllMocks();
              expect(late.status).toBe(409);
              expect(late.body.error).toBe("game_closed");
              expect(await t.repo.getGameAnswer(a.userId, q.gameId)).toBeUndefined();
            });
          },
        );

        it("問題を出した時刻を持たない、前の版で開始したラウンドの問題にも答えられる", async () => {
          const admin = await t.adminClient();
          const a = await participant("前の版 人");
          const games = [await quiz(admin, "O1"), await quiz(admin, "O2")];
          const { id } = await sequentialRound(admin, games);
          const { questionOpenedAt: _, ...old } = (await t.repo.getRound(id))!;
          const spy = vi.spyOn(t.repo, "getRound").mockResolvedValue(old);
          expect((await answerFirst(a)).status).toBe(200);
          spy.mockRestore();
        });

        it("時間を過ぎた答えは断って次の問題に切り替える。時間を過ぎてから「次の問題へ」「ここで終了」「下書きに戻す」を押しても、自動の 1 問分だけ進んで知らせる", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const a = await participant("遅い 人");
            const games = [
              await quiz(admin, "Y1"),
              await quiz(admin, "Y2"),
              await quiz(admin, "Y3"),
              await quiz(admin, "Y4"),
              await quiz(admin, "Y5"),
            ];
            const { id } = await sequentialRound(admin, games);
            advance(MIN);
            const late = await a.request("PUT", `/api/game/${games[0].gameId}/answer`, {
              choiceId: games[0].choices[0].choiceId,
            });
            expect(late.status).toBe(409);
            expect(late.body.error).toBe("game_closed");
            expect(await statuses(admin)).toMatchObject({ Y1: "confirmed", Y2: "open" });

            advance(MIN);
            const next = await admin("POST", `/api/admin/rounds/${id}/next`, { currentGameId: games[1].gameId });
            expect(next.status).toBe(409);
            expect(next.body.message).toContain("次の問題に切り替わりました");
            expect(await statuses(admin)).toMatchObject({ Y2: "confirmed", Y3: "open", Y4: "draft" });

            advance(MIN);
            const finish = await admin("POST", `/api/admin/rounds/${id}/finish`, { currentGameId: games[2].gameId });
            expect(finish.status).toBe(409);
            expect(finish.body.message).toContain("次の問題に切り替わりました");
            expect(await statuses(admin)).toMatchObject({ Y3: "confirmed", Y4: "open", Y5: "draft" });

            advance(MIN);
            const stop = await admin("POST", `/api/admin/rounds/${id}/stop`, { currentGameId: games[3].gameId });
            expect(stop.status).toBe(409);
            expect(stop.body.message).toContain("次の問題に切り替わりました");
            expect(await statuses(admin)).toMatchObject({ Y4: "confirmed", Y5: "open" });
            // 時間の前の下書きに戻す・開始し直しは今までどおりで、開始し直すと 1 問目から数え直す
            expect(
              (await admin("POST", `/api/admin/rounds/${id}/stop`, { currentGameId: games[4].gameId })).status,
            ).toBe(200);
            advance(5 * MIN);
            expect((await admin("POST", `/api/admin/rounds/${id}/open`)).body.round.endsAt).toBe(iso(MIN));
            expect(await statuses(admin)).toMatchObject({ Y1: "open", Y2: "draft" });
          });
        });

        it("開始中に直した制限時間は、今の問題を出した時刻から数える", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const games = [await quiz(admin, "Z1"), await quiz(admin, "Z2")];
            const { id } = await sequentialRound(admin, games, 300);
            advance(4 * MIN);
            await admin("POST", `/api/admin/rounds/${id}/next`, { currentGameId: games[0].gameId });
            advance(2 * MIN);
            const body = { name: "直す", gameIds: games.map((g) => g.gameId) };
            const short = await admin("PUT", `/api/admin/rounds/${id}`, { ...body, timeLimitSeconds: 120 });
            expect(short.status).toBe(409);
            expect(short.body.message).toContain("今の問題を出してから");
            const longer = await admin("PUT", `/api/admin/rounds/${id}`, { ...body, timeLimitSeconds: 180 });
            expect(longer.body.round.endsAt).toBe(iso(MIN));
          });
        });

        it("終了できない問題・出せない次の問題があれば進めず、答えは断る。直すと次に確かめたときに進む", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const a = await participant("止まる 人");
            const q = await quiz(admin, "止まる 1");
            const half = (
              await admin("POST", "/api/admin/games", {
                format: "quiz",
                name: "止まる 2",
                choices: [],
              })
            ).body.game;
            const result = (await admin("POST", "/api/admin/games", { format: "result", name: "止まる 3" })).body.game;
            const { id } = await sequentialRound(admin, [q, half, result]);
            advance(2 * MIN);
            expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [], event: {} });
            expect(await statuses(admin)).toMatchObject({ "止まる 1": "open", "止まる 2": "draft" });
            const late = await a.request("PUT", `/api/game/${q.gameId}/answer`, { choiceId: q.choices[0].choiceId });
            expect(late.status).toBe(409);
            const next = await admin("POST", `/api/admin/rounds/${id}/next`, { currentGameId: q.gameId });
            expect(next.status).toBe(409);
            expect(next.body.message).toContain("止まる 2");

            // 次の問題を直すと切り替わり、1 問目は時間になった時刻で終わっている
            const opened = (await t.repo.getGame(q.gameId))!.openedAt!;
            const fixed = await admin("PUT", `/api/admin/games/${half.gameId}`, {
              format: "quiz",
              name: "止まる 2",
              choices: [
                { text: "A", points: 1 },
                { text: "B", points: 0 },
              ],
            });
            expect(fixed.status).toBe(200);
            expect((await a.request("GET", "/api/game/current")).body.games[0].name).toBe("止まる 2");
            expect((await t.repo.getGame(q.gameId))?.confirmedAt).toBe(
              new Date(Date.parse(opened) + MIN).toISOString(),
            );

            // 枠の無い結果入力は、出せるが終了できないので、時間になっても終わらない
            advance(MIN);
            expect((await roundOf(admin, id)).status).toBe("open");
            advance(MIN);
            expect((await roundOf(admin, id)).status).toBe("open");
            expect(await statuses(admin)).toMatchObject({ "止まる 2": "confirmed", "止まる 3": "open" });
          });
        });

        it("管理画面の一覧は、一覧（結果整合）が切り替わる前の内容を返しても、今の問題とラウンドを返す", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const games = [await quiz(admin, "L1"), await quiz(admin, "L2")];
            const { id } = await sequentialRound(admin, games);
            const [staleGames, staleRounds] = [await t.repo.listGames(), await t.repo.listRounds()];
            advance(MIN);
            const spies = [
              vi.spyOn(t.repo, "listGames").mockResolvedValue(staleGames),
              vi.spyOn(t.repo, "listRounds").mockResolvedValue(staleRounds),
            ];
            expect((await roundOf(admin, id)).endsAt).toBe(iso(MIN));
            expect(await statuses(admin)).toEqual({ L1: "confirmed", L2: "open" });
            for (const spy of spies) spy.mockRestore();
          });
        });

        it("抽選の問題は、時間になった時刻までに参加した人で順番を決めて、次の問題を出す", async () => {
          await withClock(async (advance) => {
            const admin = await t.adminClient();
            const a = await participant("抽選 切替");
            const lottery = (
              await admin("POST", "/api/admin/games", {
                format: "lottery",
                name: "切替の抽選",
                ranks: [{ from: 1, to: 1, points: 30 }],
              })
            ).body.game;
            const q = await quiz(admin, "抽選の次");
            await sequentialRound(admin, [lottery, q]);
            expect((await a.request("PUT", `/api/game/${lottery.gameId}/answer`, { entry: true })).status).toBe(200);
            advance(MIN);
            expect((await a.request("GET", "/api/game/current")).body.games[0].name).toBe("抽選の次");
            expect((await t.repo.getGame(lottery.gameId))?.drawOrder).toEqual([a.userId]);
          });
        });
      });

      it("時間の前は下書きに戻す・終了ができ、開始中にも制限時間を直せる（過ぎている時間にはできない）。時間を過ぎてから押すと、押した操作の前に終了する", async () => {
        await withClock(async (advance) => {
          const admin = await t.adminClient();
          const q = await quiz(admin, "前 Q");
          const body = { name: "前", gameIds: [q.gameId] };
          const id = (await admin("POST", "/api/admin/rounds", { ...body, timeLimitSeconds: 300 })).body.round.roundId;
          // 下書きに戻して開始し直すと、開始の時刻から数え直す
          await admin("POST", `/api/admin/rounds/${id}/open`);
          advance(4 * MIN);
          expect((await admin("POST", `/api/admin/rounds/${id}/stop`)).body.round.status).toBe("draft");
          const reopened = (await admin("POST", `/api/admin/rounds/${id}/open`)).body.round;
          expect(reopened.endsAt).toBe(new Date(Date.parse(reopened.openedAt) + 5 * MIN).toISOString());
          advance(2 * MIN);
          // 開始からもう過ぎている時間にはできない。長くはできる
          const short = await admin("PUT", `/api/admin/rounds/${id}`, { ...body, timeLimitSeconds: 120 });
          expect(short.status).toBe(409);
          const longer = (await admin("PUT", `/api/admin/rounds/${id}`, { ...body, timeLimitSeconds: 480 })).body.round;
          expect(longer.endsAt).toBe(new Date(Date.parse(reopened.openedAt) + 8 * MIN).toISOString());
          // 時間の前の終了は、今までどおり押した時刻
          const confirmed = (await admin("POST", `/api/admin/rounds/${id}/confirm`)).body.round;
          expect(confirmed.status).toBe("confirmed");
          expect(confirmed.confirmedAt).toBe(new Date(Date.now()).toISOString());

          // 時間を過ぎてから下書きに戻す操作を押すと、終了の時刻で終了したと知らせる
          await admin("POST", `/api/admin/rounds/${id}/unconfirm`);
          const again = (await admin("POST", `/api/admin/rounds/${id}/open`)).body.round;
          advance(9 * MIN);
          const stop = await admin("POST", `/api/admin/rounds/${id}/stop`);
          expect(stop.status).toBe(409);
          expect(stop.body.message).toContain("制限時間");
          expect(await t.repo.getRound(id)).toMatchObject({ status: "confirmed", confirmedAt: again.endsAt });
        });
      });

      it("抽選は、終了の時刻までに参加した人で順番を決める。待つ間に開始し直されたら、古い終了の時刻では終えない", async () => {
        await withClock(async (advance) => {
          const admin = await t.adminClient();
          const a = await participant("抽選 前");
          const b = await participant("抽選 待ち");
          const lottery = (
            await admin("POST", "/api/admin/games", {
              format: "lottery",
              name: "時間の抽選",
              ranks: [{ from: 1, to: 1, points: 30 }],
            })
          ).body.game;
          const id = (
            await admin("POST", "/api/admin/rounds", { name: "抽選", gameIds: [lottery.gameId], timeLimitSeconds: 60 })
          ).body.round.roundId;
          await admin("POST", `/api/admin/rounds/${id}/open`);
          expect((await a.request("PUT", `/api/game/${lottery.gameId}/answer`, { entry: true })).status).toBe(200);

          // 待つ間に、幹事が下書きに戻して開始し直す（開始の時刻が変わる）
          advance(MIN);
          let restarted = false;
          t.settle = async () => {
            if (restarted) return;
            restarted = true;
            const round = (await t.repo.getRound(id))!;
            const at = new Date(Date.now()).toISOString();
            await t.repo.changeRoundStatus(round, "open", "draft", at);
            await t.repo.changeRoundStatus((await t.repo.getRound(id))!, "draft", "open", at);
          };
          expect((await b.request("GET", "/api/game/current")).body.games).toEqual([]);
          const reopened = (await t.repo.getRound(id))!;
          expect(reopened.status).toBe("open");
          expect(reopened.openedAt).toBe(new Date(Date.now()).toISOString());

          // 開始し直したラウンドが時間になると、開始し直してから終了の時刻までに参加した人で順番を決める
          // （開始し直す前の参加は数えず、もう一度参加できる。#452）。時間を過ぎた参加は断る
          expect((await a.request("PUT", `/api/game/${lottery.gameId}/answer`, { entry: true })).status).toBe(200);
          advance(MIN);
          expect((await b.request("PUT", `/api/game/${lottery.gameId}/answer`, { entry: true })).status).toBe(409);
          const ended = (await t.repo.getRound(id))!;
          expect(ended.status).toBe("confirmed");
          expect((await t.repo.getGame(lottery.gameId))?.drawOrder).toEqual([a.userId]);
        });
      });

      it("時間を過ぎてまだ終わっていないラウンドがあっても、ほかのゲームを開始すると、先にそのラウンドを終えてから開始する", async () => {
        await withClock(async (advance) => {
          const admin = await t.adminClient();
          const [q1, q2] = [await quiz(admin, "残り Q"), await quiz(admin, "次の Q")];
          const id = (
            await admin("POST", "/api/admin/rounds", { name: "残る", gameIds: [q1.gameId], timeLimitSeconds: 60 })
          ).body.round.roundId;
          await admin("POST", `/api/admin/rounds/${id}/open`);
          advance(MIN);
          expect((await admin("POST", `/api/admin/games/${q2.gameId}/open`)).status).toBe(200);
          expect((await t.repo.getRound(id))?.status).toBe("confirmed");
          await admin("POST", `/api/admin/games/${q2.gameId}/stop`);
        });
      });

      it("終了できない問題があれば、時間を過ぎても自動では終了しない（答えは断る。幹事は下書きに戻せる）", async () => {
        await withClock(async (advance) => {
          const admin = await t.adminClient();
          const a = await participant("枠 無し");
          const q = await quiz(admin, "枠 Q");
          const result = (await admin("POST", "/api/admin/games", { format: "result", name: "枠なし" })).body.game;
          const id = (
            await admin("POST", "/api/admin/rounds", {
              name: "終われない",
              gameIds: [q.gameId, result.gameId],
              timeLimitSeconds: 60,
            })
          ).body.round.roundId;
          expect((await admin("POST", `/api/admin/rounds/${id}/open`)).status).toBe(200);
          advance(2 * MIN);
          expect((await roundOf(admin, id)).status).toBe("open");
          // 参加者には、時間になって終わったように見せる（答えは受け付けない）
          expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [], event: {} });
          const late = await a.request("PUT", `/api/game/${q.gameId}/answer`, { choiceId: q.choices[0].choiceId });
          expect(late.status).toBe(409);
          expect((await admin("POST", `/api/admin/rounds/${id}/stop`)).body.round.status).toBe("draft");
        });
      });
    });
  });
});
