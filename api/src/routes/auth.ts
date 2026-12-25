import {
  type AdminCodeResponse,
  type AdminMeResponse,
  adminCodeLoginRequestSchema,
  adminCodeRequestSchema,
  adminRecoveryLoginRequestSchema,
  isPinLocked,
  PIN_MAX_FAILURES,
  qrLoginRequestSchema,
  randomEpithet,
  registerRequestSchema,
  switchAccountRequestSchema,
  tokenSchema,
} from "@partally/shared";
import type { Context, Hono } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { adminCodeAttempt, adminLoginAttempt, adminLoginWindow, viewerAddress } from "../admin-login-limit.js";
import { toRules } from "../dto.js";
import { type Env, fail, parseBody } from "../http.js";
import { hashPin, verifyPin } from "../pin.js";
import {
  type AdminLoginAttempt,
  type AdminRecord,
  EpithetTakenError,
  TokenNotAvailableError,
  type UserRecord,
} from "../repository.js";
import { ADMIN_SESSION_MAX_AGE, hashSecretId, isSecretId, newSecretId, safeEqual } from "../session.js";
import { ADMIN_COOKIE, ADMIN_COOKIE_PATH, type AppContext, USER_COOKIE } from "./context.js";

const EPITHET_ATTEMPTS = 10;
/** パスコードの期限（秒）。Cognito 側の期限（infra の authSessionValidity）と同じ */
const ADMIN_CODE_MAX_AGE = 10 * 60;

/**
 * 送られたトークンが、文字列だが形の違うものか（読み取りが途中で切れた QR や、打ち間違えた URL）。
 * 参加者には入力の誤りではなく、発行していないトークンと同じく「無効な QR コード」として返す。
 * 本文はこの後の parseBody() でも読む（Hono が読んだ本文を取っておく）
 */
async function isMalformedToken(c: Context): Promise<boolean> {
  const json: unknown = await c.req.json().catch(() => undefined);
  const token = typeof json === "object" && json !== null ? (json as { token?: unknown }).token : undefined;
  return typeof token === "string" && !tokenSchema.safeParse(token).success;
}

export function registerAuthRoutes(app: Hono<Env>, ctx: AppContext) {
  const {
    openAsParticipant,
    repo,
    mailLogin,
    secureCookies,
    now,
    rand,
    newId,
    nowSeconds,
    setUserSession,
    setPhotoCookies,
    participantUser,
    userSessionOf,
    deviceAccountsOf,
    setDeviceAccounts,
    deviceUser,
    loginClosed,
  } = ctx;
  /** 幹事が参加者のログインを止めている間の答え（#490） */
  const closed = (c: Context<Env>) => fail(c, 403, "login_closed");

  app.post("/auth/qr", async (c) => {
    if (await isMalformedToken(c)) return fail(c, 404, "invalid_token");
    if (await loginClosed()) return closed(c);
    const body = await parseBody(c, qrLoginRequestSchema);
    if (!body.ok) return body.response;

    const token = await repo.getToken(body.data.token);
    if (!token) return fail(c, 404, "invalid_token");
    if (token.status === "unbound" || !token.userId) return c.json({ status: "unbound" as const });

    const user = await repo.getUser(token.userId);
    if (user?.status !== "active" || user.token !== token.token) {
      // トークンとユーザの状態が食い違っている。管理者に紐づけ解除してもらう必要がある
      return fail(c, 404, "invalid_token");
    }
    const login = async () => {
      setUserSession(c, { ...user, token: token.token });
      return c.json({ status: "bound" as const, user: await participantUser(user) });
    };

    // その人としてログインしたままの端末か、この端末で覚えている人（子どもの分を親の端末で操作するときなど）なら、暗証番号は聞かない
    const session = userSessionOf(c);
    if (session?.uid === user.userId && session.tok === token.token) return login();
    if (deviceAccountsOf(c).some((a) => a.uid === user.userId && a.tok === token.token)) return login();

    const { pin } = body.data;
    if (!user.pinHash) {
      // 暗証番号をまだ決めていない（登録が暗証番号より前・幹事が消した）。送られた番号を暗証番号にする。
      // 同時に別の端末で決められていたら、決めずに、もう一度番号を聞く
      if (pin === undefined) return c.json({ status: "pin_required" as const, setup: true });
      if (!(await repo.setUserPin(user.userId, await hashPin(pin), true))) {
        return c.json({ status: "pin_required" as const, setup: false });
      }
      return login();
    }

    if (isPinLocked(user.pinFailures)) return fail(c, 423, "pin_locked");
    if (pin === undefined) return c.json({ status: "pin_required" as const, setup: false });
    // 試す前に回数を数える（同時に何回送っても、決めた回数までしか試せない）
    if (!(await repo.reservePinAttempt(user.userId, PIN_MAX_FAILURES))) return fail(c, 423, "pin_locked");
    if (!(await verifyPin(pin, user.pinHash))) {
      const left = PIN_MAX_FAILURES - (user.pinFailures ?? 0) - 1;
      return left > 0 ? fail(c, 401, "pin_invalid", `あと ${left} 回`) : fail(c, 423, "pin_locked");
    }
    await repo.resetPinFailures(user.userId);
    return login();
  });

  app.post("/auth/register", async (c) => {
    if (await isMalformedToken(c)) return fail(c, 404, "invalid_token");
    if (await loginClosed()) return closed(c);
    const body = await parseBody(c, registerRequestSchema);
    if (!body.ok) return body.response;
    const { token, name, pin } = body.data;

    const existing = await repo.getToken(token);
    if (!existing) return fail(c, 404, "invalid_token");
    if (existing.status !== "unbound") return fail(c, 409, "token_already_bound");

    const timestamp = now().toISOString();
    const userId = newId();
    const pinHash = await hashPin(pin);
    for (let attempt = 0; attempt < EPITHET_ATTEMPTS; attempt++) {
      const user: UserRecord & { token: string } = {
        userId,
        name,
        epithet: randomEpithet(rand),
        token,
        status: "active",
        uploadCount: 0,
        approvedCount: 0,
        favoritesGiven: 0,
        favoritesReceived: 0,
        pinHash,
        pinFailures: 0,
        createdAt: timestamp,
        updatedAt: timestamp,
      };
      try {
        await repo.registerUser(user);
      } catch (e) {
        if (e instanceof EpithetTakenError) continue;
        if (e instanceof TokenNotAvailableError) return fail(c, 409, "token_already_bound");
        throw e;
      }
      setUserSession(c, user);
      return c.json({ user: await participantUser(user) }, 201);
    }
    throw new Error(`二つ名を ${EPITHET_ATTEMPTS} 回抽選しても空きが見つかりませんでした`);
  });

  // 今の参加者だけを端末から外す。ほかに覚えている参加者がいれば、その人に切り替える
  app.post("/auth/logout", async (c) => {
    const current = userSessionOf(c)?.uid;
    const rest = deviceAccountsOf(c).filter((a) => a.uid !== current);
    for (const account of rest) {
      const next = await deviceUser(c, account.uid);
      if (!next) continue;
      setUserSession(c, next, rest);
      return c.json({ user: await participantUser(next) });
    }
    setDeviceAccounts(c, []);
    deleteCookie(c, USER_COOKIE, { path: "/", secure: secureCookies });
    return c.json({});
  });

  // この端末で覚えている参加者の一覧。紐づけを解除された人などは外して覚え直す
  app.get("/accounts", async (c) => {
    if (await loginClosed()) return closed(c);
    const saved = deviceAccountsOf(c);
    const users = await Promise.all(saved.map((a) => deviceUser(c, a.uid)));
    const valid = users.filter((u) => u !== undefined);
    if (valid.length !== saved.length)
      setDeviceAccounts(
        c,
        valid.map((u) => ({ uid: u.userId, tok: u.token })),
      );
    const current = userSessionOf(c)?.uid;
    return c.json({
      current: valid.some((u) => u.userId === current) ? current : undefined,
      accounts: valid.map((u) => ({ userId: u.userId, name: u.name, epithet: u.epithet })),
    });
  });

  // この端末で覚えている参加者に切り替える（暗証番号は聞かない）
  app.post("/accounts/switch", async (c) => {
    if (await loginClosed()) return closed(c);
    const body = await parseBody(c, switchAccountRequestSchema);
    if (!body.ok) return body.response;
    const user = await deviceUser(c, body.data.userId);
    if (!user) return fail(c, 404, "not_found");
    setUserSession(c, user);
    return c.json({ user: await participantUser(user) });
  });

  app.get("/me", async (c) => {
    const session = userSessionOf(c);
    // 止めている間は断る（#490。Cookie は消さない）。ほかの参加者の API と同じ、覚えた値で決める
    // （ここだけ設定の今の値で決めると、やめた直後に、ここは通りほかの API は断られて、画面が行き来する）
    const [found, settings, isClosed] = await Promise.all([
      session && repo.getUser(session.uid),
      repo.getSettings(),
      loginClosed(),
    ]);
    if (isClosed) return closed(c);
    let user = found;
    if (!session || user?.status !== "active" || user.token !== session.tok) {
      // 今の参加者が使えなくなった（紐づけ解除など）ときは、この端末で覚えているほかの参加者に切り替える。
      // 画面が自分の情報を読み直すこの API だけで行う（ほかの操作を、別の参加者として行ってしまわないように）
      user = undefined;
      const rest = deviceAccountsOf(c).filter((a) => a.uid !== session?.uid);
      for (const account of rest) {
        const next = await deviceUser(c, account.uid);
        if (!next) continue;
        setUserSession(c, next, rest);
        user = next;
        break;
      }
      if (!user) {
        setDeviceAccounts(c, []);
        deleteCookie(c, USER_COOKIE, { path: "/", secure: secureCookies });
        return fail(c, 401, "unauthorized");
      }
    }
    // 写真用の署名付き Cookie は有効期間が短いので、アプリを開くたびに更新する
    setPhotoCookies(c);
    const end = await repo.getEventEnd();
    return c.json({ user: await participantUser(user, settings), rules: toRules(settings, end) });
  });

  /** 試す前に数える。上限に達していたら、断る応答を返す（区切りが終わるまで。合っていても断る） */
  const lockedOut = async (c: Context<Env>, attemptOf: (window: string) => AdminLoginAttempt) => {
    const { window, endsAt } = adminLoginWindow(now());
    if (await repo.reserveAdminLoginAttempt(attemptOf(window))) return undefined;
    const seconds = Math.max(1, Math.ceil((endsAt.getTime() - now().getTime()) / 1000));
    c.header("Retry-After", String(seconds));
    return fail(c, 429, "login_locked", `あと ${Math.ceil(seconds / 60)} 分`);
  };

  /** 管理者としてログインさせる。attempts は、このログインで数えた回数（全体の回数から引く） */
  const startAdminSession = async (c: Context<Env>, admin: AdminRecord, source: string, attempts: number) => {
    await repo.releaseAdminLoginAttempt(adminLoginWindow(now()).window, source, attempts);
    await dropAdminSession(c);
    const id = newSecretId();
    await repo.putAdminSession(hashSecretId(id), {
      email: admin.email,
      adminId: admin.adminId,
      expiresAt: nowSeconds() + ADMIN_SESSION_MAX_AGE,
    });
    setCookie(c, ADMIN_COOKIE, id, {
      httpOnly: true,
      secure: secureCookies,
      sameSite: "Strict",
      path: ADMIN_COOKIE_PATH,
      maxAge: ADMIN_SESSION_MAX_AGE,
    });
  };

  /** 管理者のセッションを、保存先からも消す */
  const dropAdminSession = async (c: Context) => {
    const cookie = getCookie(c, ADMIN_COOKIE);
    if (isSecretId(cookie)) await repo.deleteAdminSession(hashSecretId(cookie));
  };

  // パスコードをメールで送る（#502）。登録の無いアドレスでも、送れなくても、同じ応答を返す
  app.post("/admin/login/code", async (c) => {
    const body = await parseBody(c, adminCodeRequestSchema);
    if (!body.ok) return body.response;
    const { email } = body.data;
    const source = viewerAddress(c);
    const locked =
      (await lockedOut(c, (window) => adminLoginAttempt(window, source))) ??
      (await lockedOut(c, (window) => adminCodeAttempt(window, email, source)));
    if (locked) return locked;

    // 応答の時間からも分からないよう、登録の有無を確かめずに、いつも送る処理を呼ぶ（無ければ Cognito は送らない）
    const session = await mailLogin.sendCode(email);
    const challenge = newSecretId();
    await repo.putAdminChallenge(hashSecretId(challenge), {
      email,
      session,
      expiresAt: nowSeconds() + ADMIN_CODE_MAX_AGE,
    });
    return c.json({ challenge } satisfies AdminCodeResponse);
  });

  app.post("/admin/login/verify", async (c) => {
    const body = await parseBody(c, adminCodeLoginRequestSchema);
    if (!body.ok) return body.response;
    const source = viewerAddress(c);
    const locked = await lockedOut(c, (window) => adminLoginAttempt(window, source));
    if (locked) return locked;

    const key = hashSecretId(body.data.challenge);
    const challenge = await repo.getAdminChallenge(key);
    if (!challenge || challenge.expiresAt <= nowSeconds()) return fail(c, 401, "login_code_expired");
    const { email, session } = challenge;
    const result = session ? await mailLogin.verifyCode({ email, code: body.data.code, session }) : "mismatch";
    const admin = await repo.getAdmin(email);
    // 登録の無いアドレスと、送れなかったときも「違う」と答える（登録の有無が分からないように）
    // 何度も間違えて Cognito が受け付けなくなったとき（expired）も、登録の無いアドレスと応答を変えない
    if (!admin || result !== "ok") return fail(c, 401, "login_code_invalid");
    // パスコードは 1 回だけ使える
    if (!(await repo.takeAdminChallenge(key))) return fail(c, 401, "login_code_expired");

    // 届いたパスコードを入れられたので、本人がこのアドレスのメールを受け取れると確かめられた
    if (admin.status === "pending" && !(await repo.activateAdmin(email, admin.adminId, now().toISOString())))
      return fail(c, 401, "login_code_expired");

    // 本人が入れたので、このアドレスへの送信の回数も数え直す
    const { window } = adminLoginWindow(now());
    const sent = adminCodeAttempt(window, email, source);
    await repo.releaseAdminLoginAttempt(sent.window, sent.source, 1);
    // 送信と確認の 2 回分
    await startAdminSession(c, admin, source, 2);
    return c.json({});
  });

  // メールが届かないときの復旧（#505）。GitHub Actions で使えるようにした間だけ、プライマリー管理者として入れる
  app.post("/admin/login/recovery", async (c) => {
    const body = await parseBody(c, adminRecoveryLoginRequestSchema);
    if (!body.ok) return body.response;
    const source = viewerAddress(c);
    const locked = await lockedOut(c, (window) => adminLoginAttempt(window, source));
    if (locked) return locked;

    const recovery = await repo.getAdminRecovery();
    const valid =
      recovery !== undefined &&
      recovery.expiresAt > nowSeconds() &&
      safeEqual(hashSecretId(body.data.code), recovery.codeHash);
    const admin = valid ? (await repo.listAdmins()).find((a) => a.role === "primary") : undefined;
    // 使えるようにしていないのか、コードが違うのかは答えない
    if (!recovery || !admin) return fail(c, 401, "recovery_code_invalid");
    // 1 回だけ使える（人に見られたコードで、後から入られないように）
    if (!(await repo.takeAdminRecovery(recovery.codeHash))) return fail(c, 401, "recovery_code_invalid");
    // 使われたことに気づけるよう、記録に残す（アドレスとコードは残さない）
    console.log(JSON.stringify({ adminRecoveryLogin: true }));
    await startAdminSession(c, admin, source, 1);
    return c.json({});
  });

  app.post("/admin/logout", async (c) => {
    await dropAdminSession(c);
    deleteCookie(c, ADMIN_COOKIE, { path: ADMIN_COOKIE_PATH, secure: secureCookies });
    return c.json({});
  });

  app.get("/admin/me", (c) => {
    const { email, role } = c.get("admin");
    return c.json({
      ...(openAsParticipant ? { openAsParticipant: true } : {}),
      admin: { email, role },
    } satisfies AdminMeResponse);
  });

  // この端末で、その参加者としてログインする（デバッグ用。#438）。暗証番号を聞かないので、使える環境でだけ受ける
  app.post("/admin/users/:userId/open", async (c) => {
    if (!openAsParticipant) return fail(c, 404, "not_found");
    const user = await repo.getUser(c.req.param("userId"));
    if (user?.status !== "active" || !user.token) return fail(c, 404, "not_found");
    setUserSession(c, { ...user, token: user.token });
    return c.json({});
  });
}
