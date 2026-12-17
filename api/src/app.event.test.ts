import { afterEach, describe, expect, it, vi } from "vitest";
import { ingestUpload } from "./ingest.js";
import { type Client, createClient, jpegBytes, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("イベントの終了", () => {
    let participantSeq = 0;
    const participant = (name: string) => t.register(name, [3, participantSeq++]);

    // 押した時刻の前後を分けるため、1 秒ずつ進める
    let now = Date.now();
    const tick = () => {
      now += 1000;
      vi.setSystemTime(now);
    };
    afterEach(() => vi.useRealTimers());

    /** 写真を上げて承認する（公開した時刻にポイントが入る） */
    async function publishPhoto(request: Client, admin: Client) {
      const res = await request("POST", "/api/photos/upload-url");
      for (const kind of ["thumb", "full"] as const) {
        const { fields } = res.body[kind];
        t.storage.put(fields.key, jpegBytes(), fields["x-amz-meta-uploader"]);
      }
      await ingestUpload(t, res.body.full.fields.key);
      expect((await admin("POST", `/api/admin/photos/${res.body.photoId}/approve`)).status).toBe(200);
      return res.body.photoId as string;
    }

    /** 結果入力のゲームを作って開始し、終了する（枠の人に points が入る） */
    async function finishGame(admin: Client, userId: string, points: number) {
      const game = (
        await admin("POST", "/api/admin/games", {
          format: "result",
          name: `大会${points}`,
          slots: [{ name: "優勝", points, userIds: [userId] }],
        })
      ).body.game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      expect((await admin("POST", `/api/admin/games/${game.gameId}/confirm`)).status).toBe(200);
    }

    const pointsOf = async (admin: Client) =>
      Object.fromEntries(
        (await admin("GET", "/api/admin/users")).body.users.map((u: any) => [
          u.name,
          [u.points, u.approvedCount, u.favoritesReceived, u.favoritesGiven, u.gamePoints],
        ]),
      );

    it("押した後の写真・お気に入り・ゲームは数えず、受付は続く。取り消すと戻る", async () => {
      now = Date.now();
      vi.useFakeTimers({ toFake: ["Date"] });
      const admin = await t.adminClient();
      const a = await participant("田中");
      const b = await participant("鈴木");

      // 終了の前（既定の点数）: A が写真 1 枚（1 点）、B がそれを選ぶ（A に 1 点、B に 10 点）、A がゲームで 30 点
      tick();
      const photo1 = await publishPhoto(a.request, admin);
      tick();
      expect((await b.request("PUT", `/api/photos/${photo1}/favorite`)).status).toBe(200);
      tick();
      await finishGame(admin, a.userId, 30);
      const before = await pointsOf(admin);
      expect(before.田中).toEqual([32, 1, 1, 0, 30]);
      expect(before.鈴木).toEqual([10, 0, 0, 1, 0]);

      tick();
      expect((await admin("GET", "/api/admin/event")).body.endedAt).toBeUndefined();
      const ended = await admin("POST", "/api/admin/event/end");
      expect(ended.status).toBe(200);
      expect((await admin("GET", "/api/admin/event")).body.endedAt).toBe(ended.body.endedAt);
      expect((await admin("POST", "/api/admin/event/end")).status).toBe(409);
      // 参加者には終了した時刻を知らせる
      expect((await a.request("GET", "/api/me")).body.rules.eventEndedAt).toBe(ended.body.endedAt);

      // 終了の後: 受付は続くが、ポイントは増えない（写真・お気に入り・ゲーム・後から登録した人）
      tick();
      const photo2 = await publishPhoto(b.request, admin);
      tick();
      expect((await a.request("PUT", `/api/photos/${photo2}/favorite`)).status).toBe(200);
      tick();
      await finishGame(admin, b.userId, 50);
      const c = await participant("佐藤");
      tick();
      await publishPhoto(c.request, admin);
      expect(await pointsOf(admin)).toEqual({ ...before, 佐藤: [0, 0, 0, 0, 0] });
      expect((await b.request("GET", "/api/me")).body.user.points).toBe(10);

      // ランキング・推移も終了した時点で止まる
      const ranking = (await admin("GET", "/api/admin/ranking")).body.ranking;
      expect(ranking.map((r: any) => [r.name, r.points])).toEqual([
        ["田中", 32],
        ["鈴木", 10],
        ["佐藤", 0],
      ]);
      const bHistory = ranking.find((r: any) => r.name === "鈴木").history;
      expect(Math.max(...bHistory.map((p: any) => p.points))).toBe(10);

      // ゲームの結果では、終了の後に終了したゲームに印を付ける
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, gameResultsVisible: true });
      await t.roundOf();
      const results = await t.gameResults(a.request);
      expect(results.map((g: any) => [g.name, g.uncounted ?? false])).toEqual([
        ["大会30", false],
        ["大会50", true],
      ]);

      // 取り消すと、終了の後の分も数える
      expect((await admin("POST", "/api/admin/event/reopen")).status).toBe(200);
      expect((await a.request("GET", "/api/me")).body.rules).not.toHaveProperty("eventEndedAt");
      const after = await pointsOf(admin);
      expect(after.田中).toEqual([42, 1, 1, 1, 30]);
      expect(after.鈴木).toEqual([62, 1, 1, 1, 50]);
      expect(after.佐藤).toEqual([1, 1, 0, 0, 0]);
    });

    it("開催中のゲームやラウンドがあると終了できない（終了するか下書きに戻せば終了できる）", async () => {
      const admin = await t.adminClient();
      const game = (
        await admin("POST", "/api/admin/games", {
          format: "quiz",
          name: "Q",
          choices: [
            { text: "A", points: 10 },
            { text: "B", points: 0 },
          ],
        })
      ).body.game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const blocked = await admin("POST", "/api/admin/event/end");
      expect(blocked.status).toBe(409);
      expect(blocked.body.error).toBe("invalid_state");
      expect((await admin("GET", "/api/admin/event")).body.endedAt).toBeUndefined();

      // 下書きに戻して、ラウンドで開始しても終了できない
      await admin("POST", `/api/admin/games/${game.gameId}/stop`);
      const round = (await admin("POST", "/api/admin/rounds", { name: "第 1 部", gameIds: [game.gameId] })).body.round;
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/open`)).status).toBe(200);
      expect((await admin("POST", "/api/admin/event/end")).status).toBe(409);

      // ラウンドを終了すれば終了できる
      expect((await admin("POST", `/api/admin/rounds/${round.roundId}/confirm`)).status).toBe(200);
      expect((await admin("POST", "/api/admin/event/end")).status).toBe(200);
    });

    it("終了した後、設定でオンにした項目だけ、ホーム画面に自分の順位と景品を返す", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      const b = await participant("鈴木");
      await finishGame(admin, a.userId, 30);
      await finishGame(admin, b.userId, 10);
      // 幹事メモはホームの景品にも出さない
      const first = (
        await admin("POST", "/api/admin/prizes", { name: "TV", adminNote: "倉庫の棚 B", quantity: 1, positions: [1] })
      ).body.prize;
      const second = (await admin("POST", "/api/admin/prizes", { name: "お菓子", quantity: 2, positions: [1, 2] })).body
        .prize;
      const settings = (await admin("GET", "/api/admin/settings")).body.settings;
      // 設定を保存していなければ、どちらもオン（#459）
      expect(settings).toMatchObject({ homeRankVisible: true, homePrizeVisible: true });
      const set = (changes: object) => admin("PUT", "/api/admin/settings", { ...settings, ...changes });
      const standing = async (request: Client) => {
        const res = await request("GET", "/api/me/standing");
        return res.status === 200 ? res.body : res.status;
      };

      // 終了する前は、オンにしていても返さない
      await set({ homeRankVisible: true, homePrizeVisible: true });
      expect((await a.request("GET", "/api/me")).body.rules).toMatchObject({
        homeRankVisible: true,
        homePrizeVisible: true,
      });
      expect(await standing(a.request)).toBe(404);

      expect((await admin("POST", "/api/admin/event/end")).status).toBe(200);
      const mine = await standing(a.request);
      expect(mine.rank).toBe(1);
      expect(mine.prizes.map((p: any) => p.prizeId)).toEqual([first.prizeId, second.prizeId]);
      expect(mine.prizes[0]).not.toHaveProperty("adminNote");
      const theirs = await standing(b.request);
      expect(theirs.rank).toBe(2);
      expect(theirs.prizes.map((p: any) => p.name)).toEqual(["お菓子"]);

      // 景品の無い順位は、空の一覧
      const c = await participant("佐藤");
      expect(await standing(c.request)).toEqual({ rank: 3, prizes: [] });

      // オンにした項目だけを返し、両方オフなら無いものとして扱う
      await set({ homeRankVisible: true, homePrizeVisible: false });
      expect(await standing(a.request)).toEqual({ rank: 1 });
      await set({ homeRankVisible: false, homePrizeVisible: true });
      expect(await standing(a.request)).not.toHaveProperty("rank");
      await set({ homeRankVisible: false, homePrizeVisible: false });
      expect(await standing(a.request)).toBe(404);

      // 終了を取り消すと返さない。設定は変わらず、もう一度終了すると続けて返す（#459）
      await set({ homeRankVisible: true, homePrizeVisible: true });
      await admin("POST", "/api/admin/event/reopen");
      expect((await admin("GET", "/api/admin/settings")).body.settings).toMatchObject({
        homeRankVisible: true,
        homePrizeVisible: true,
      });
      expect(await standing(a.request)).toBe(404);
      await admin("POST", "/api/admin/event/end");
      expect(await standing(a.request)).toMatchObject({ rank: 1 });
      // 終了する前にオフにしておけば、終了しても返さない
      await admin("POST", "/api/admin/event/reopen");
      await set({ homeRankVisible: false, homePrizeVisible: false });
      await admin("POST", "/api/admin/event/end");
      expect(await standing(a.request)).toBe(404);
      // ログインしていなければ 401
      expect((await createClient(t.app)("GET", "/api/me/standing")).status).toBe(401);
    });

    it("ホーム画面の順位は、紐づけを解除した人を除き、同点の順に数え、終了した後の点は数えない", async () => {
      // 終了と、終了した後のゲームの確定を、別の時刻にする（同じミリ秒だと終了の前として数える）
      now = Date.now();
      vi.useFakeTimers({ toFake: ["Date"] });
      const admin = await t.adminClient();
      const gone = await participant("解除");
      const a = await participant("甲");
      const b = await participant("乙");
      // 解除する人がいちばん上。a と b は同点（優先順で上下が決まる）
      await finishGame(admin, gone.userId, 50);
      await finishGame(admin, a.userId, 20);
      await finishGame(admin, b.userId, 20);
      expect((await admin("POST", `/api/admin/users/${gone.userId}/unbind`)).status).toBe(200);
      const prize = (await admin("POST", "/api/admin/prizes", { name: "TV", quantity: 1, positions: [1] })).body.prize;
      const settings = (await admin("GET", "/api/admin/settings")).body.settings;
      await admin("PUT", "/api/admin/settings", {
        ...settings,
        rankingVisible: true,
        homeRankVisible: true,
        homePrizeVisible: true,
      });
      tick();
      expect((await admin("POST", "/api/admin/event/end")).status).toBe(200);
      tick();

      // 参加者のランキング（解除した人は出ない）と同じ順位になる
      const ranking = (await a.request("GET", "/api/ranking")).body.ranking as { userId: string; rank: number }[];
      expect(ranking.map((r) => r.rank)).toEqual([1, 2]);
      expect(ranking.map((r) => r.userId).sort()).toEqual([a.userId, b.userId].sort());
      const [top, next] = ranking[0]!.userId === a.userId ? [a, b] : [b, a];
      expect((await top.request("GET", "/api/me/standing")).body).toEqual({
        rank: 1,
        prizes: [expect.objectContaining({ prizeId: prize.prizeId })],
      });
      expect((await next.request("GET", "/api/me/standing")).body).toEqual({ rank: 2, prizes: [] });

      // 終了した後に確定したゲームで 2 位の人の点が増えても、順位は変わらない
      await finishGame(admin, next.userId, 100);
      expect((await top.request("GET", "/api/me/standing")).body.rank).toBe(1);
      expect((await next.request("GET", "/api/me/standing")).body.rank).toBe(2);
    });

    it("発表の推移は、終了した後に順位の発表と再生がどちらもオンのときだけ返し、終了した時刻で終わり、名前・ポイントは推移の設定で伏せる（#460）", async () => {
      now = Date.now();
      vi.useFakeTimers({ toFake: ["Date"] });
      const admin = await t.adminClient();
      const boss = await participant("幹事");
      const a = await participant("甲");
      const b = await participant("乙");
      await finishGame(admin, boss.userId, 50);
      await finishGame(admin, a.userId, 30);
      await finishGame(admin, b.userId, 20);
      await admin("PATCH", `/api/admin/users/${boss.userId}`, { excluded: true });
      const settings = (await admin("GET", "/api/admin/settings")).body.settings;
      // 設定を保存していなければ、再生もオン
      expect(settings.homeRaceVisible).toBe(true);
      const set = (changes: object) => admin("PUT", "/api/admin/settings", { ...settings, ...changes });
      const race = async (request: Client) => {
        const res = await request("GET", "/api/me/standing/race");
        return res.status === 200 ? res.body : res.status;
      };

      // 終了する前は返さない
      expect(await race(a.request)).toBe(404);
      tick();
      const { endedAt } = (await admin("POST", "/api/admin/event/end")).body;
      tick();
      // 終了した後のゲームは推移に入らない
      await finishGame(admin, b.userId, 100);
      tick();

      const body = await race(b.request);
      expect(body.generatedAt).toBe(endedAt);
      expect(body.hideNames).toBe(false);
      // 対象外の人は並ばず、順位は景品と同じ数え方
      expect(body.ranking.map((r: any) => [r.userId, r.rank, r.points])).toEqual([
        [a.userId, 1, 30],
        [b.userId, 2, 20],
      ]);
      expect(body.me).toBe(b.userId);
      for (const r of body.ranking) for (const h of r.history) expect(h.at <= endedAt).toBe(true);
      // 対象外の人には、自分の位置が無い
      expect((await race(boss.request)).me).toBeUndefined();

      // 名前・ポイントは推移の設定で伏せ、自分の位置は置き換えた ID で返す
      await set({ trendHideNames: true, trendHidePoints: true });
      const hidden = await race(b.request);
      expect(hidden.ranking.map((r: any) => [r.userId, r.name, r.points])).toEqual([
        ["r1", "???", 100],
        ["r2", "???", 66.7],
      ]);
      expect(hidden.me).toBe("r2");

      // 再生か順位の発表がオフなら返さない（景品だけの発表では再生しない）
      await set({ homeRaceVisible: false });
      expect(await race(a.request)).toBe(404);
      await set({ homeRankVisible: false });
      expect(await race(a.request)).toBe(404);
      expect((await createClient(t.app)("GET", "/api/me/standing/race")).status).toBe(401);
    });

    it("開催中のゲームの確認で、終了と発表の状態だけを知らせる。開催中のゲームがある間は読まない（#435）", async () => {
      const admin = await t.adminClient();
      const a = await participant("田中");
      await finishGame(admin, a.userId, 30);
      await admin("POST", "/api/admin/prizes", { name: "TV", quantity: 1, positions: [1] });
      const settings = (await admin("GET", "/api/admin/settings")).body.settings;
      const set = (changes: object) =>
        admin("PUT", "/api/admin/settings", {
          ...settings,
          homeRankVisible: false,
          homePrizeVisible: false,
          ...changes,
        });
      const current = async () => (await a.request("GET", "/api/game/current")).body;

      // 終了していなければ、発表がオンでも状態は空
      await set({ homeRankVisible: true, homePrizeVisible: true });
      expect((await current()).event).toEqual({});
      await set({});

      const { endedAt } = (await admin("POST", "/api/admin/event/end")).body;
      expect((await current()).event).toEqual({
        endedAt,
        homeRankVisible: false,
        homePrizeVisible: false,
        homeRaceVisible: true,
      });
      // 順位・景品そのものは入らない
      await set({ homeRankVisible: true });
      expect((await current()).event).toEqual({
        endedAt,
        homeRankVisible: true,
        homePrizeVisible: false,
        homeRaceVisible: true,
      });
      await set({ homePrizeVisible: true });
      expect((await current()).event).toEqual({
        endedAt,
        homeRankVisible: false,
        homePrizeVisible: true,
        homeRaceVisible: true,
      });
      // 演出だけを切り替えても知らせる（#460）
      await set({ homePrizeVisible: true, homeRaceVisible: false });
      expect((await current()).event).toMatchObject({ homeRaceVisible: false });

      await admin("POST", "/api/admin/event/reopen");
      expect((await current()).event).toEqual({});

      // 開催中のゲームがある間は付けず、読み込みも増やさない
      const game = (
        await admin("POST", "/api/admin/games", {
          format: "quiz",
          name: "Q",
          choices: [
            { text: "A", points: 10 },
            { text: "B", points: 0 },
          ],
        })
      ).body.game;
      await admin("POST", `/api/admin/games/${game.gameId}/open`);
      const readEnd = vi.spyOn(t.repo, "getEventEnd");
      const readSettings = vi.spyOn(t.repo, "getSettings");
      const open = await current();
      expect(open.games).toHaveLength(1);
      expect(open).not.toHaveProperty("event");
      expect(readEnd).not.toHaveBeenCalled();
      expect(readSettings).not.toHaveBeenCalled();
    });

    it("ホームの順位の計算は 10 秒だけ使い回し、設定・登録・管理画面の変更の後と失敗の後は計算し直す（#435）", async () => {
      now = Date.now();
      vi.useFakeTimers({ toFake: ["Date"] });
      const admin = await t.adminClient();
      const a = await participant("甲");
      const b = await participant("乙");
      await finishGame(admin, a.userId, 30);
      await finishGame(admin, b.userId, 20);
      const settings = (await admin("GET", "/api/admin/settings")).body.settings;
      await admin("PUT", "/api/admin/settings", { ...settings, homeRankVisible: true });
      tick();
      await admin("POST", "/api/admin/event/end");
      const rank = async (request: Client) => {
        const res = await request("GET", "/api/me/standing");
        return res.status === 200 ? res.body.rank : res.status;
      };
      // ゲームの一覧は、順位の計算のたびに 1 回だけ読む
      const computed = vi.spyOn(t.repo, "listGames");

      // 同時に来ても、続けて来ても、計算は 1 回
      expect(await Promise.all([rank(a.request), rank(b.request), rank(a.request)])).toEqual([1, 2, 1]);
      for (let i = 0; i < 9; i++) tick();
      expect(await rank(b.request)).toBe(2);
      expect(computed).toHaveBeenCalledTimes(1);
      // 10 秒たつと計算し直す
      tick();
      expect(await rank(b.request)).toBe(2);
      expect(computed).toHaveBeenCalledTimes(2);

      // 計算の後に登録した人も、自分の順位が出る
      const c = await participant("丙");
      computed.mockClear();
      expect(await rank(c.request)).toBe(3);
      expect(await rank(a.request)).toBe(1);
      expect(computed).toHaveBeenCalledTimes(1);

      // 対象外にすると、すぐ次の人が繰り上がる
      expect((await admin("PATCH", `/api/admin/users/${a.userId}`, { excluded: true })).status).toBe(200);
      expect(await rank(b.request)).toBe(1);
      expect(await rank(a.request)).toBeUndefined();

      // ほかのサーバで設定が変わったとき（この API を通らない変更）も、前の設定の順位は使わない
      computed.mockClear();
      const stored = await t.repo.getSettings();
      await t.repo.putSettings({ ...stored, uploadPoints: stored.uploadPoints + 1 });
      expect(await rank(b.request)).toBe(1);
      expect(computed).toHaveBeenCalledTimes(1);

      // 計算に失敗したら、その失敗は使い回さない
      for (let i = 0; i < 10; i++) tick();
      computed.mockRejectedValueOnce(new Error("読めない"));
      expect(await rank(b.request)).toBe(500);
      expect(await rank(b.request)).toBe(1);
    });

    it("管理画面のランキングは、開始時刻（from）から後に入ったポイントだけで出せ、参加者のランキングは変わらない（#400）", async () => {
      now = Date.now();
      vi.useFakeTimers({ toFake: ["Date"] });
      const admin = await t.adminClient();
      const a = await participant("先");
      const b = await participant("後");
      await finishGame(admin, a.userId, 30);
      tick();
      const from = new Date(now).toISOString();
      tick();
      await finishGame(admin, b.userId, 20);

      const ranked = async (query: string) =>
        ((await admin("GET", `/api/admin/ranking${query}`)).body.ranking as { userId: string; points: number }[]).map(
          (r) => [r.userId, r.points],
        );
      expect(await ranked("")).toEqual([
        [a.userId, 30],
        [b.userId, 20],
      ]);
      const res = await admin("GET", `/api/admin/ranking?from=${encodeURIComponent(from)}`);
      expect(res.body.from).toBe(from);
      expect(await ranked(`?from=${encodeURIComponent(from)}`)).toEqual([
        [b.userId, 20],
        [a.userId, 0],
      ]);
      // 空の from は全期間、形の正しくない from は 400
      expect(await ranked("?from=")).toEqual([
        [a.userId, 30],
        [b.userId, 20],
      ]);
      expect((await admin("GET", "/api/admin/ranking?from=yesterday")).status).toBe(400);
      // Date.parse が日時として読んでしまう形や、タイムゾーンの無い日時も 400
      for (const bad of ["1", "foo 2026", "2026-12-14T10:00"]) {
        expect((await admin("GET", `/api/admin/ranking?from=${encodeURIComponent(bad)}`)).status).toBe(400);
      }
      expect(
        (await admin("GET", `/api/admin/ranking?from=${encodeURIComponent("2026-12-14T19:00+09:00")}`)).body.from,
      ).toBe("2026-12-14T10:00:00.000Z");

      // 参加者のランキングは全期間のまま
      const settings = (await admin("GET", "/api/admin/settings")).body.settings;
      await admin("PUT", "/api/admin/settings", { ...settings, rankingVisible: true });
      const participantRanking = (await a.request("GET", `/api/ranking?from=${encodeURIComponent(from)}`)).body;
      expect(participantRanking.ranking.map((r: { userId: string }) => r.userId)).toEqual([a.userId, b.userId]);
    });

    it("ランキング・景品の対象外にした人（幹事）は、参加者のランキング・推移に出ず、景品の順位は次の人から数える（#397）", async () => {
      const admin = await t.adminClient();
      const boss = await participant("幹事");
      const a = await participant("甲");
      const b = await participant("乙");
      // 幹事がいちばん上
      await finishGame(admin, boss.userId, 50);
      await finishGame(admin, a.userId, 30);
      await finishGame(admin, b.userId, 20);
      const patched = await admin("PATCH", `/api/admin/users/${boss.userId}`, { excluded: true });
      expect(patched.status).toBe(200);
      expect(patched.body.user.excluded).toBe(true);
      // 本人に返すユーザ情報には出さない
      expect((await boss.request("GET", "/api/me")).body.user.excluded).toBeUndefined();

      const tv = (await admin("POST", "/api/admin/prizes", { name: "TV", quantity: 1, positions: [1] })).body.prize;
      const settings = (await admin("GET", "/api/admin/settings")).body.settings;
      await admin("PUT", "/api/admin/settings", {
        ...settings,
        rankingVisible: true,
        trendVisible: true,
        homeRankVisible: true,
        homePrizeVisible: true,
      });
      expect((await admin("POST", "/api/admin/event/end")).status).toBe(200);

      const ids = (body: { ranking: { userId: string; rank: number }[] }) =>
        body.ranking.map((r) => [r.userId, r.rank]);
      expect(ids((await a.request("GET", "/api/ranking")).body)).toEqual([
        [a.userId, 1],
        [b.userId, 2],
      ]);
      expect(ids((await a.request("GET", "/api/trend")).body)).toEqual([
        [a.userId, 1],
        [b.userId, 2],
      ]);
      // 管理画面のランキングには、対象外の印を付けて出す（ポイントも見える）
      const adminRanking = (await admin("GET", "/api/admin/ranking")).body.ranking;
      expect(adminRanking[0]).toMatchObject({ userId: boss.userId, excluded: true, points: 50 });
      expect(adminRanking[1].excluded).toBeUndefined();

      // 景品は繰り上がり、幹事のホーム画面には順位・景品を出さない
      expect((await a.request("GET", "/api/me/standing")).body).toEqual({
        rank: 1,
        prizes: [expect.objectContaining({ prizeId: tv.prizeId })],
      });
      expect((await b.request("GET", "/api/me/standing")).body).toEqual({ rank: 2, prizes: [] });
      expect((await boss.request("GET", "/api/me/standing")).body).toEqual({ prizes: [] });

      // 対象外を外すと元に戻る
      const back = await admin("PATCH", `/api/admin/users/${boss.userId}`, { excluded: false });
      expect(back.body.user.excluded).toBeUndefined();
      expect((await boss.request("GET", "/api/me/standing")).body.rank).toBe(1);
    });
  });
});
