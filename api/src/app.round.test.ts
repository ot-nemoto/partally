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
      expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [] });

      // 終了の取り消しもまとめて下書きに戻す（ポイントも消える）
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/unconfirm`)).body.round.status).toBe("draft");
      expect(await statuses(admin)).toMatchObject({ Q1: "draft", Q2: "draft" });
      expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);

      // 開始してから中断すると、全問が下書きに戻り、ほかを開始できる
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

        // 中断するとその問題だけが下書きに戻る（答えは残り、問題の間は何も出ない。次の問題へでもう一度出る）
        await answerFirst(a);
        expect((await step(admin, id, "stop")).body.round.status).toBe("open");
        expect(await statuses(admin)).toMatchObject({ S1: "confirmed", S2: "draft", S3: "draft" });
        expect((await a.request("GET", "/api/game/current")).body).toEqual({ game: null, games: [] });
        expect((await step(admin, id, "confirm")).status).toBe(409);
        await next(admin, id, null);
        const again = (await a.request("GET", "/api/game/current")).body.games[0];
        expect(again.name).toBe("S2");
        expect(again.myChoiceId).toBeDefined();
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

        // 終了の取り消しは、まとめて出すときと同じく全問を下書きに戻し、ポイントも消える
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
        await step(admin, id, "stop");
      });

      it("問題の間の中断で、ラウンドと全問が下書きに戻り、終了した問題のポイントも消える", async () => {
        const admin = await t.adminClient();
        const a = await participant("佐藤");
        const [q1, q2] = [await quiz(admin, "T1"), await quiz(admin, "T2")];
        const id = (
          await admin("POST", "/api/admin/rounds", {
            name: "中断",
            mode: "sequential",
            gameIds: [q1.gameId, q2.gameId],
          })
        ).body.round.roundId;
        await step(admin, id, "open");
        await answerFirst(a);
        await next(admin, id, q1.gameId);
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(10);
        // 2 問目を中断して問題の間にしてから、ラウンドを中断する
        await step(admin, id, "stop");
        expect(await statuses(admin)).toMatchObject({ T1: "confirmed", T2: "draft" });

        expect((await step(admin, id, "stop")).body.round.status).toBe("draft");
        expect(await statuses(admin)).toMatchObject({ T1: "draft", T2: "draft" });
        expect((await a.request("GET", "/api/me")).body.user.gamePoints).toBe(0);
        // 印も消えているので、ほかのゲームを開始できる
        const solo = await quiz(admin, "あとで");
        expect((await admin("POST", `/api/admin/games/${solo.gameId}/open`)).status).toBe(200);
      });

      it("開始中のラウンドのゲームは削除できない。中が空になったラウンドも中断でき、開催中の印が残らない", async () => {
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
        await step(admin, id, "stop");
        // 問題の間の、下書きの問題も終了した問題も、開始中のラウンドにあるうちは消せない
        expect((await admin("DELETE", `/api/admin/games/${q2.gameId}`)).status).toBe(409);
        expect((await admin("DELETE", `/api/admin/games/${q1.gameId}`)).status).toBe(409);
        expect(
          (await admin("GET", `/api/admin/rounds`)).body.rounds.find((r: any) => r.roundId === id).gameIds,
        ).toEqual([q1.gameId, q2.gameId]);

        // 前の版などで中が空になっても、中断で下書きに戻り、印も消える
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
  });
});
