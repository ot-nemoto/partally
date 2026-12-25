import { describe, expect, it } from "vitest";
import { prizeImageKey } from "./photo-storage.js";
import { ADMIN_PASSWORD, createClient, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("管理者", () => {
    async function adminClient() {
      const request = createClient(t.app);
      const login = await request("POST", "/api/admin/login", { password: ADMIN_PASSWORD });
      expect(login.status).toBe(200);
      expect(login.headers.getSetCookie()[0]).toMatch(/Path=\/api\/admin/);
      return request;
    }

    it("パスワードが違えばログインできず、管理 API は 401", async () => {
      const request = createClient(t.app);
      expect((await request("POST", "/api/admin/login", { password: "wrong" })).status).toBe(401);
      expect((await request("GET", "/api/admin/users")).status).toBe(401);
      expect((await request("GET", "/api/admin/me")).status).toBe(401);
    });

    it("ログインしていなければ、ログイン・ログアウト以外のすべての管理 API が 401（処理を何も行わない）", async () => {
      const adminRoutes = t.app.routes.filter(
        (r) =>
          r.method !== "ALL" &&
          r.path.startsWith("/api/admin/") &&
          !/\/(login|login\/code|login\/verify|logout)$/.test(r.path),
      );
      expect(adminRoutes.length).toBeGreaterThan(30);
      const request = createClient(t.app);
      for (const route of adminRoutes) {
        const res = await request(route.method, route.path.replace(/:\w+/g, "x"), {});
        expect([route.method, route.path, res.status]).toEqual([route.method, route.path, 401]);
      }
      // 何も作られていない
      expect(await t.repo.listTokens()).toEqual([]);
      expect(await t.repo.listGames()).toEqual([]);
    });

    it("参加者のセッションでは管理 API を使えない", async () => {
      const token = await t.issueToken();
      const request = createClient(t.app);
      await request("POST", "/api/auth/register", { token, name: "田中", pin: "1234" });
      expect((await request("GET", "/api/admin/users")).status).toBe(401);
    });

    it("トークンを発行すると通し番号付きで一覧に並び、紐づけ先が表示される", async () => {
      const admin = await adminClient();
      const issued = await admin("POST", "/api/admin/tokens", { count: 3 });
      expect(issued.status).toBe(201);
      expect(issued.body.tokens.map((t: any) => t.label)).toEqual(["001", "002", "003"]);
      expect(issued.body.tokens[0].token).toMatch(/^[A-Za-z0-9_-]{22}$/);

      const token = issued.body.tokens[1].token;
      await createClient(t.app)("POST", "/api/auth/register", { token, name: "田中", pin: "1234" });

      const list = await admin("GET", "/api/admin/tokens");
      expect(list.body.tokens).toHaveLength(3);
      expect(list.body.tokens[1]).toMatchObject({ status: "bound", displayName: "〈疾風の魔術師〉田中" });
      expect(list.body.tokens[0].status).toBe("unbound");
    });

    it("発行数は 1〜200 に制限する", async () => {
      const admin = await adminClient();
      expect((await admin("POST", "/api/admin/tokens", { count: 0 })).status).toBe(400);
      expect((await admin("POST", "/api/admin/tokens", { count: 201 })).status).toBe(400);
    });

    it("名前・二つ名を変更でき、使用中の二つ名には変更できない", async () => {
      const t1 = await t.issueToken();
      const t2 = await t.issueToken();
      t.randomInts = [0, 0];
      const a = await createClient(t.app)("POST", "/api/auth/register", { token: t1, name: "田中", pin: "1234" });
      t.randomInts = [0, 1];
      const b = await createClient(t.app)("POST", "/api/auth/register", { token: t2, name: "鈴木", pin: "1234" });
      const admin = await adminClient();

      const renamed = await admin("PATCH", `/api/admin/users/${a.body.user.userId}`, {
        name: "田中 一郎",
        epithet: "宴の幹事",
      });
      expect(renamed.status).toBe(200);
      expect(renamed.body.user.displayName).toBe("〈宴の幹事〉田中 一郎");

      // 田中さんが手放した二つ名は再利用できる
      const reuse = await admin("PATCH", `/api/admin/users/${b.body.user.userId}`, { epithet: "疾風の魔術師" });
      expect(reuse.status).toBe(200);

      const taken = await admin("PATCH", `/api/admin/users/${b.body.user.userId}`, { epithet: "宴の幹事" });
      expect(taken.status).toBe(409);
      expect(taken.body.error).toBe("epithet_taken");

      expect((await admin("PATCH", "/api/admin/users/nobody", { name: "x" })).status).toBe(404);
      // 何も変えない・型の違う指定は 400（#397）
      expect((await admin("PATCH", `/api/admin/users/${b.body.user.userId}`, {})).status).toBe(400);
      expect((await admin("PATCH", `/api/admin/users/${b.body.user.userId}`, { excluded: "yes" })).status).toBe(400);
      // 対象外だけを変えても、名前・二つ名はそのまま
      const excluded = await admin("PATCH", `/api/admin/users/${a.body.user.userId}`, { excluded: true });
      expect(excluded.body.user).toMatchObject({ displayName: "〈宴の幹事〉田中 一郎", excluded: true });
      const listed = (await admin("GET", "/api/admin/users")).body.users as { userId: string; excluded?: boolean }[];
      expect(listed.find((u) => u.userId === a.body.user.userId)?.excluded).toBe(true);
    });

    it("紐づけ解除すると旧セッションは無効になり、トークンは再登録できる", async () => {
      const token = await t.issueToken();
      const participant = createClient(t.app);
      const reg = await participant("POST", "/api/auth/register", { token, name: "田中", pin: "1234" });
      const admin = await adminClient();

      const unbind = await admin("POST", `/api/admin/users/${reg.body.user.userId}/unbind`);
      expect(unbind.status).toBe(200);
      expect(unbind.body.user.status).toBe("unbound");
      expect((await admin("POST", `/api/admin/users/${reg.body.user.userId}/unbind`)).status).toBe(404);

      expect((await participant("GET", "/api/me")).status).toBe(401);
      expect((await participant("POST", "/api/auth/qr", { token })).body).toEqual({ status: "unbound" });

      // 解除済みユーザの二つ名は確保されたままなので、別の二つ名になる
      t.randomInts = [0, 0, 0, 1];
      const again = await participant("POST", "/api/auth/register", { token, name: "鈴木", pin: "1234" });
      expect(again.status).toBe(201);
      expect(again.body.user.userId).not.toBe(reg.body.user.userId);
      expect(again.body.user.epithet).toBe("疾風の剣士");

      const users = await admin("GET", "/api/admin/users");
      expect(users.body.users.map((u: any) => [u.name, u.status])).toEqual([
        ["田中", "unbound"],
        ["鈴木", "active"],
      ]);
    });

    it("暗証番号の状態を見られ、ロックの解除と、暗証番号の消去ができる（参加者には状態を返さない）", async () => {
      const token = await t.issueToken();
      const participant = createClient(t.app);
      const reg = await participant("POST", "/api/auth/register", { token, name: "田中", pin: "1234" });
      expect(reg.body.user).not.toHaveProperty("pin");
      expect((await participant("GET", "/api/me")).body.user).not.toHaveProperty("pin");
      const admin = await adminClient();
      const userId = reg.body.user.userId;
      const pinOf = async () =>
        (await admin("GET", "/api/admin/users")).body.users.find((u: any) => u.userId === userId).pin;
      expect(await pinOf()).toBe("set");

      const other = createClient(t.app);
      for (let i = 0; i < 5; i++) await other("POST", "/api/auth/qr", { token, pin: "0000" });
      expect(await pinOf()).toBe("locked");

      const unlocked = await admin("POST", `/api/admin/users/${userId}/pin/unlock`);
      expect(unlocked.body.user.pin).toBe("set");
      expect((await other("POST", "/api/auth/qr", { token, pin: "1234" })).body).toMatchObject({ status: "bound" });

      const cleared = await admin("DELETE", `/api/admin/users/${userId}/pin`);
      expect(cleared.body.user.pin).toBe("none");
      expect((await createClient(t.app)("POST", "/api/auth/qr", { token })).body).toEqual({
        status: "pin_required",
        setup: true,
      });
      // ログインしたままの端末はそのまま
      expect((await participant("GET", "/api/me")).status).toBe(200);

      expect((await admin("POST", "/api/admin/users/nobody/pin/unlock")).status).toBe(404);
      expect((await admin("DELETE", "/api/admin/users/nobody/pin")).status).toBe(404);
      expect((await participant("DELETE", `/api/admin/users/${userId}/pin`)).status).toBe(401);
    });

    it("ランキングの開始時刻（HH:MM）を設定に保存でき、空で消せ、ほかの形は 400。ほかの設定を保存しても、送らなければ変わらない（#403）", async () => {
      const admin = await adminClient();
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      expect(settings.rankingFromTime).toBe("");

      const saved = await admin("PUT", "/api/admin/settings", { ...settings, rankingFromTime: "19:00" });
      expect(saved.status).toBe(200);
      expect(saved.body.settings.rankingFromTime).toBe("19:00");
      for (const bad of ["7:00", "24:00", "19:60", "19:00:00", "夜"]) {
        expect((await admin("PUT", "/api/admin/settings", { ...settings, rankingFromTime: bad })).status).toBe(400);
      }
      // Setting 画面の保存のように開始時刻を送らなければ、今のまま
      const { rankingFromTime: _omit, ...rest } = settings;
      expect((await admin("PUT", "/api/admin/settings", { ...rest, uploadPoints: 3 })).body.settings).toMatchObject({
        uploadPoints: 3,
        rankingFromTime: "19:00",
      });
      const cleared = await admin("PUT", "/api/admin/settings", { ...settings, rankingFromTime: "" });
      expect(cleared.body.settings.rankingFromTime).toBe("");
    });

    it("QR コードのカードの画像を登録・差し替え・外すことができ、ほかの設定の保存では消えず、参加者には返さない（#413）", async () => {
      const admin = await adminClient();
      const upload = async () => {
        const res = await admin("POST", "/api/admin/settings/qr-image/image-upload", {});
        expect(res.status).toBe(200);
        t.storage.put(res.body.upload.fields.key, new Uint8Array([1, 2, 3]), "");
        return res.body.imageId as string;
      };
      const served = (imageId: string) => t.storage.get(prizeImageKey(imageId)) !== undefined;
      const get = async () => (await admin("GET", "/api/admin/settings/qr-image")).body;
      expect(await get()).toEqual({});

      const first = await upload();
      const saved = await admin("PUT", "/api/admin/settings/qr-image", { imageId: first });
      expect(saved.body).toEqual({ imageId: first, imageUrl: `/prizes/${first}.jpg?signed` });
      expect(served(first)).toBe(true);

      // ほかの設定を保存しても残る。同じ画像で保存し直しても消えない
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      await admin("PUT", "/api/admin/settings", { ...settings, uploadPoints: 9 });
      expect((await admin("PUT", "/api/admin/settings/qr-image", { imageId: first })).status).toBe(200);
      expect((await get()).imageId).toBe(first);
      expect(served(first)).toBe(true);

      // 設定にも、参加者への応答にも入らない
      expect(JSON.stringify((await admin("GET", "/api/admin/settings")).body)).not.toContain(first);
      const participant = createClient(t.app);
      const token = await t.issueToken();
      await participant("POST", "/api/auth/register", { token, name: "参加者", pin: "1234" });
      expect(JSON.stringify((await participant("GET", "/api/me")).body)).not.toContain(first);

      // アップロードしていない画像は断り、今の画像は残る
      const missing = await admin("PUT", "/api/admin/settings/qr-image", { imageId: "nothing" });
      expect([missing.status, missing.body.error]).toEqual([400, "image_not_uploaded"]);
      expect((await get()).imageId).toBe(first);

      // 差し替えると前の画像を消し、外すと無くなる
      const second = await upload();
      await admin("PUT", "/api/admin/settings/qr-image", { imageId: second });
      expect([served(first), served(second)]).toEqual([false, true]);
      expect((await admin("PUT", "/api/admin/settings/qr-image", { imageId: null })).body).toEqual({});
      expect(await get()).toEqual({});
      expect(served(second)).toBe(false);
    });
  });
});
