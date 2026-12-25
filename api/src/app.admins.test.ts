import { beforeEach, describe, expect, it, vi } from "vitest";
import { FakeMailLogin, setPrimaryAdmin } from "./admin-mail-login.js";
import { MemoryRepository } from "./memory-repository.js";
import { enableRecovery, RECOVERY_TTL_MS } from "./reset.js";
import { type Client, createClient, useApiTest } from "./test-support.js";

const PRIMARY = "primary@example.com";
const MEMBER = "member@example.com";
const CODE = "123456";

describe("管理者のメールのログインと、管理者の管理（#502）", () => {
  const mail = new FakeMailLogin(CODE);
  const clock = { now: new Date("2026-01-01T00:00:00.000Z") };
  const t = useApiTest({ mailLogin: mail, now: () => clock.now });

  beforeEach(async () => {
    clock.now = new Date("2026-01-01T00:00:00.000Z");
    mail.users.clear();
    mail.verificationRequests.length = 0;
    await setPrimaryAdmin(t.repo, mail, PRIMARY, clock.now);
  });

  const requestCode = (request: Client, email: string) => request("POST", "/api/admin/login/code", { email });
  const login = async (email: string) => {
    const request = createClient(t.app);
    const { body } = await requestCode(request, email);
    const res = await request("POST", "/api/admin/login/verify", { challenge: body.challenge, code: CODE });
    return { request, res };
  };

  it("プライマリー管理者が登録した人は、初めてログインすると「有効」になる", async () => {
    const { request: primary } = await login(PRIMARY);
    expect((await primary("GET", "/api/admin/me")).body.admin).toEqual({ email: PRIMARY, role: "primary" });

    // 大文字・空白はそろえる
    const added = await primary("POST", "/api/admin/admins", { email: ` ${MEMBER.toUpperCase()} ` });
    expect(added.status).toBe(201);
    expect(added.body.admins).toMatchObject([
      { email: PRIMARY, role: "primary", status: "active" },
      { email: MEMBER, role: "admin", status: "pending" },
    ]);
    expect(mail.verificationRequests).toContain(MEMBER);
    expect((await primary("POST", "/api/admin/admins", { email: MEMBER })).body.error).toBe("admin_exists");

    const { request: member } = await login(MEMBER);
    expect((await member("GET", "/api/admin/users")).status).toBe(200);
    expect((await primary("GET", "/api/admin/admins")).body.admins[1]).toMatchObject({
      status: "active",
      activatedAt: clock.now.toISOString(),
    });
  });

  it("プライマリーでない管理者は、管理者を管理できない（403）。ログインしていなければ 401", async () => {
    const { request: primary } = await login(PRIMARY);
    const { admins } = (await primary("POST", "/api/admin/admins", { email: MEMBER })).body;
    const { request: member } = await login(MEMBER);
    const calls = [
      ["GET", "/api/admin/admins"],
      ["POST", "/api/admin/admins"],
      ["POST", `/api/admin/admins/${admins[1].adminId}/resend`],
      ["DELETE", `/api/admin/admins/${admins[1].adminId}`],
    ] as const;
    for (const [method, path] of calls) {
      const body = { email: "x@example.com" };
      expect((await member(method, path, body)).status).toBe(403);
      expect((await createClient(t.app)(method, path, body)).status).toBe(401);
    }
    expect((await primary("GET", "/api/admin/admins")).body.admins).toHaveLength(2);
  });

  it("削除すると、その人のセッションがすぐに使えなくなり、登録し直しても古いセッションは戻らない", async () => {
    const { request: primary } = await login(PRIMARY);
    const { admins } = (await primary("POST", "/api/admin/admins", { email: MEMBER })).body;
    const { request: member } = await login(MEMBER);
    const removed = await primary("DELETE", `/api/admin/admins/${admins[1].adminId}`);
    expect(removed.body.admins).toHaveLength(1);
    expect((await member("GET", "/api/admin/users")).status).toBe(401);
    await primary("POST", "/api/admin/admins", { email: MEMBER });
    expect((await member("GET", "/api/admin/users")).status).toBe(401);
    // プライマリー管理者は消せない
    expect((await primary("DELETE", `/api/admin/admins/${admins[0].adminId}`)).status).toBe(409);
  });

  it("登録の無いアドレスでも、パスコードの送信と、違うパスコードの応答は同じ", async () => {
    const answers = [];
    for (const email of [PRIMARY, "nobody@example.com"]) {
      const request = createClient(t.app);
      const sent = await requestCode(request, email);
      const wrong = await request("POST", "/api/admin/login/verify", {
        challenge: sent.body.challenge,
        code: "000000",
      });
      answers.push([sent.status, Object.keys(sent.body), sent.body.challenge.length, wrong.status, wrong.body]);
    }
    expect(answers[0]).toEqual(answers[1]);
    expect((await login("nobody@example.com")).res.body.error).toBe("login_code_invalid");
  });

  it("何度も間違えて Cognito が受け付けなくなっても、登録の無いアドレスと応答は同じ", async () => {
    const verifyCode = vi.spyOn(mail, "verifyCode").mockResolvedValue("expired");
    try {
      const answers = [];
      for (const email of [PRIMARY, "nobody@example.com"]) {
        const { res } = await login(email);
        answers.push([res.status, res.body]);
      }
      expect(answers[0]).toEqual(answers[1]);
    } finally {
      verifyCode.mockRestore();
    }
  });

  it("パスコードは入れ直せるが、1 回使うか 10 分たつと使えない", async () => {
    const request = createClient(t.app);
    const { challenge } = (await requestCode(request, PRIMARY)).body;
    const verify = (code: string) => request("POST", "/api/admin/login/verify", { challenge, code });
    expect((await verify("999999")).body.error).toBe("login_code_invalid");
    expect((await verify(CODE)).status).toBe(200);
    expect((await verify(CODE)).body.error).toBe("login_code_expired");

    const late = (await requestCode(request, PRIMARY)).body.challenge;
    clock.now = new Date(clock.now.getTime() + 10 * 60 * 1000);
    const res = await request("POST", "/api/admin/login/verify", { challenge: late, code: CODE });
    expect(res.body.error).toBe("login_code_expired");
  });

  it("アドレスを知っている人が 1 つの回線から送り続けても、本人は別の回線から送れる。1 つのアドレスには全体で 20 回まで", async () => {
    const send = async (ip: string) =>
      (
        await t.app.request("/api/admin/login/code", {
          method: "POST",
          headers: { "content-type": "application/json", "cloudfront-viewer-address": `${ip}:1000` },
          body: JSON.stringify({ email: PRIMARY }),
        })
      ).status;
    for (const ip of ["192.0.2.1", "192.0.2.2", "192.0.2.3", "192.0.2.4"]) {
      for (let i = 0; i < 5; i++) expect(await send(ip)).toBe(200);
      expect(await send(ip)).toBe(429);
    }
    expect(await send("192.0.2.5")).toBe(429);
  });

  it("同じ接続元から同じアドレスに送れるのは 15 分に 5 回まで。試せるのは接続元ごとに 10 回まで", async () => {
    const request = createClient(t.app);
    let challenge = "";
    for (let i = 0; i < 5; i++) challenge = (await requestCode(request, PRIMARY)).body.challenge;
    expect((await requestCode(request, PRIMARY)).status).toBe(429);
    // 送信の 6 回と合わせて 10 回まで
    for (let i = 0; i < 4; i++) {
      expect((await request("POST", "/api/admin/login/verify", { challenge, code: "000000" })).status).toBe(401);
    }
    expect((await request("POST", "/api/admin/login/verify", { challenge, code: CODE })).status).toBe(429);
  });

  it("ログインできたら、送信も確認も数え直す（同じ人が何度でもログインできる）", async () => {
    for (let i = 0; i < 101; i++) expect((await login(PRIMARY)).res.status).toBe(200);
  });

  it("ログアウトすると、同じ Cookie は使えない。12 時間たっても使えない", async () => {
    const sessionCookie = async () => {
      const { challenge } = (await requestCode(createClient(t.app), PRIMARY)).body;
      const res = await t.app.request("/api/admin/login/verify", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ challenge, code: CODE }),
      });
      const header = res.headers.getSetCookie()[0]!;
      expect(header).toMatch(/HttpOnly/);
      expect(header).toMatch(/SameSite=Strict/);
      return header.split(";")[0]!;
    };
    const me = async (cookie: string) => (await t.app.request("/api/admin/me", { headers: { cookie } })).status;

    const first = await sessionCookie();
    expect(await me(first)).toBe(200);
    await t.app.request("/api/admin/logout", {
      method: "POST",
      headers: { "content-type": "application/json", cookie: first },
      body: "{}",
    });
    expect(await me(first)).toBe(401);

    const second = await sessionCookie();
    clock.now = new Date(clock.now.getTime() + 12 * 60 * 60 * 1000);
    expect(await me(second)).toBe(401);
  });

  it("プライマリー管理者のアドレスを変えると、前の人は管理者から外れる。登録済みの管理者なら状態を引き継ぐ", async () => {
    const { request: old } = await login(PRIMARY);
    await old("POST", "/api/admin/admins", { email: MEMBER });
    const { request: member } = await login(MEMBER);
    await setPrimaryAdmin(t.repo, mail, MEMBER, clock.now);
    expect((await old("GET", "/api/admin/me")).status).toBe(401);
    expect((await member("GET", "/api/admin/admins")).body.admins).toMatchObject([
      { email: MEMBER, role: "primary", status: "active" },
    ]);
    expect(mail.users.has(PRIMARY)).toBe(false);
  });
});

describe("復旧用のコードでのログイン（#505）", () => {
  const mail = new FakeMailLogin(CODE);
  const clock = { now: new Date("2026-01-01T00:00:00.000Z") };
  const t = useApiTest({ mailLogin: mail, now: () => clock.now });
  const RECOVERY = "recovery-code-for-tests";
  const recover = async (code: string) => {
    const request = createClient(t.app);
    return { request, res: await request("POST", "/api/admin/login/recovery", { code }) };
  };

  beforeEach(async () => {
    clock.now = new Date("2026-01-01T00:00:00.000Z");
    await setPrimaryAdmin(t.repo, mail, PRIMARY, clock.now);
  });

  it("使えるようにした間だけ、プライマリー管理者として入れる。使えないときと違うときの応答は同じ", async () => {
    const disabled = (await recover(RECOVERY)).res;
    expect(disabled.status).toBe(401);
    await enableRecovery(t.repo, ` ${RECOVERY}\n`, clock.now);
    expect((await recover("wrong")).res.body).toEqual(disabled.body);
    const { request, res } = await recover(RECOVERY);
    expect(res.status).toBe(200);
    expect((await request("GET", "/api/admin/me")).body.admin).toEqual({ email: PRIMARY, role: "primary" });

    // 1 回使うと、使えるようにし直すまで入れない
    expect((await recover(RECOVERY)).res.body).toEqual(disabled.body);
    await enableRecovery(t.repo, RECOVERY, clock.now);
    clock.now = new Date(clock.now.getTime() + RECOVERY_TTL_MS);
    expect((await recover(RECOVERY)).res.body).toEqual(disabled.body);
    // 入った後のログインは、コードが切れても続く
    expect((await request("GET", "/api/admin/me")).status).toBe(200);
  });

  it("同時に使っても、入れるのは 1 回だけ", async () => {
    await enableRecovery(t.repo, RECOVERY, clock.now);
    const results = await Promise.all([recover(RECOVERY), recover(RECOVERY)]);
    expect(results.map(({ res }) => res.status).sort()).toEqual([200, 401]);
  });

  it("プライマリー管理者がいなければ、使えるようにしない。確認メールを申し込めなくても、プライマリー管理者は登録する", async () => {
    const repo = new MemoryRepository();
    await expect(enableRecovery(repo, RECOVERY, clock.now)).rejects.toThrow("プライマリー管理者が登録されていません");
    const failing = new FakeMailLogin(CODE);
    failing.requestMailVerification = async () => {
      throw new Error("SES");
    };
    await expect(setPrimaryAdmin(repo, failing, PRIMARY, clock.now)).rejects.toThrow("SES");
    await expect(enableRecovery(repo, RECOVERY, clock.now)).resolves.toBeUndefined();
  });

  it("短いコードは使えるようにしない", async () => {
    for (const code of ["short", undefined, " ".repeat(30)])
      await expect(enableRecovery(t.repo, code, clock.now)).rejects.toThrow("20 文字以上");
    expect(await t.repo.getAdminRecovery()).toBeUndefined();
  });
});
