import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient, useApiTest } from "./test-support.js";

describe("API", () => {
  const t = useApiTest();

  describe("参加者のログインを止める（#490）", () => {
    afterEach(() => {
      vi.useRealTimers();
      vi.restoreAllMocks();
    });
    const setClosed = async (closed: boolean) => {
      const admin = await t.adminClient();
      const { settings } = (await admin("GET", "/api/admin/settings")).body;
      const res = await admin("PUT", "/api/admin/settings", { ...settings, participantLoginClosed: closed });
      expect(res.status).toBe(200);
      return admin;
    };

    it("既定は受け付ける。止めている間は、ログインしたままの参加者の操作と自分の情報を断り、Cookie は消さない。やめると元どおり使える", async () => {
      const admin = await t.adminClient();
      expect((await admin("GET", "/api/admin/settings")).body.settings.participantLoginClosed).toBe(false);
      const a = await t.register("田中");
      expect((await a.request("GET", "/api/me")).status).toBe(200);

      await setClosed(true);
      for (const [method, path] of [
        ["GET", "/api/me"],
        ["GET", "/api/game/current"],
        ["GET", "/api/photos"],
        ["GET", "/api/game-results"],
        ["GET", "/api/accounts"],
      ] as const) {
        const res = await a.request(method, path);
        expect([path, res.status, res.body.error]).toEqual([path, 403, "login_closed"]);
        expect(res.headers.getSetCookie().join(";")).not.toMatch(/max-age=0/i);
      }
      // 管理画面は使える
      expect((await admin("GET", "/api/admin/users")).status).toBe(200);

      // やめると、ログインし直さずに使える
      await setClosed(false);
      expect((await a.request("GET", "/api/me")).body.user.name).toBe("田中");
      expect((await a.request("GET", "/api/game/current")).status).toBe(200);
    });

    it("止めている間は、QR の読み込み・登録・ほかの参加者への切り替えを断る", async () => {
      const a = await t.register("田中", [0, 0]);
      const token = await t.issueToken();
      await setClosed(true);
      const guest = createClient(t.app);
      expect((await guest("POST", "/api/auth/qr", { token })).body.error).toBe("login_closed");
      expect((await guest("POST", "/api/auth/register", { token, name: "佐藤", pin: "1234" })).status).toBe(403);
      expect((await a.request("POST", "/api/accounts/switch", { userId: a.userId })).body.error).toBe("login_closed");
      // 断った QR は、やめた後に登録できる
      await setClosed(false);
      t.randomInts = [1, 1];
      expect((await guest("POST", "/api/auth/qr", { token })).body).toEqual({ status: "unbound" });
      expect((await guest("POST", "/api/auth/register", { token, name: "佐藤", pin: "1234" })).status).toBe(201);
    });

    it("ほかの Lambda で止めたときは、覚えている結果を使う 10 秒のうちに効く。参加者の数秒ごとの確認では毎回は読まない", async () => {
      vi.useFakeTimers({ toFake: ["Date"] });
      const a = await t.register("田中");
      expect((await a.request("GET", "/api/game/current")).status).toBe(200);
      // 管理画面の API を通さずに止める（別の Lambda で保存したときと同じ）
      await t.repo.putSettings({ ...(await t.repo.getSettings()), participantLoginClosed: true });
      const read = vi.spyOn(t.repo, "getSettings");
      vi.setSystemTime(Date.now() + 9_000);
      expect((await a.request("GET", "/api/game/current")).status).toBe(200);
      expect(read).not.toHaveBeenCalled();
      vi.setSystemTime(Date.now() + 2_000);
      expect((await a.request("GET", "/api/game/current")).body.error).toBe("login_closed");
      expect(read).toHaveBeenCalledTimes(1);
    });
  });
});
