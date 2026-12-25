import { describe, expect, it } from "vitest";
import { createClient, useApiTest } from "./test-support.js";

/** 管理画面から、その参加者として開く（デバッグ用。#438） */
describe("この人で開く", () => {
  describe("使える環境（develop・ローカル）", () => {
    const t = useApiTest({ openAsParticipant: true });

    it("管理者は、暗証番号なしでその人としてログインでき、管理者のログインも続く", async () => {
      const admin = await t.adminClient();
      const a = await t.register("田中", [0, 1]);
      const b = await t.register("鈴木", [0, 2]);
      expect((await admin("GET", "/api/admin/me")).body).toMatchObject({ openAsParticipant: true });

      expect((await admin("POST", `/api/admin/users/${a.userId}/open`)).status).toBe(200);
      expect((await admin("GET", "/api/me")).body.user.userId).toBe(a.userId);
      expect((await admin("GET", "/api/admin/users")).status).toBe(200);

      // 続けて開いた人に切り替わり、前の人にも戻れる（端末で覚えている参加者と同じ）
      expect((await admin("POST", `/api/admin/users/${b.userId}/open`)).status).toBe(200);
      const accounts = (await admin("GET", "/api/accounts")).body;
      expect(accounts.current).toBe(b.userId);
      expect(accounts.accounts.map((x: { userId: string }) => x.userId)).toEqual([b.userId, a.userId]);
    });

    it("管理者でない人は 401、いない人・紐づけを解除した人は 404 で、どれもログインしない", async () => {
      const admin = await t.adminClient();
      const a = await t.register("田中", [0, 1]);
      const anyone = createClient(t.app);
      for (const request of [anyone, a.request]) {
        const res = await request("POST", `/api/admin/users/${a.userId}/open`);
        expect(res.status).toBe(401);
        expect(res.headers.getSetCookie()).toEqual([]);
      }
      expect((await admin("POST", "/api/admin/users/none/open")).status).toBe(404);
      await admin("POST", `/api/admin/users/${a.userId}/unbind`);
      const unbound = await admin("POST", `/api/admin/users/${a.userId}/open`);
      expect(unbound.status).toBe(404);
      expect(unbound.headers.getSetCookie()).toEqual([]);
    });
  });

  describe("使えない環境（本番。指定しないとき）", () => {
    const t = useApiTest();

    it("管理者でも 404 で、ログインしない。管理画面にも使えると知らせない", async () => {
      const admin = await t.adminClient();
      const a = await t.register("田中", [0, 1]);
      expect((await admin("GET", "/api/admin/me")).body).not.toHaveProperty("openAsParticipant");
      const res = await admin("POST", `/api/admin/users/${a.userId}/open`);
      expect(res.status).toBe(404);
      expect(res.headers.getSetCookie()).toEqual([]);
      expect((await admin("GET", "/api/me")).status).toBe(401);
    });
  });
});
