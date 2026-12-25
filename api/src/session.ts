import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** 参加者セッション。tok を持たせ、紐づけ解除・再紐づけ後の古い Cookie を無効にする */
export interface UserSession {
  uid: string;
  tok: string;
  iat: number;
}

/** この端末で覚えている参加者（新しくログインした順）。紐づけ解除・再紐づけを見分けるため tok も持つ */
export interface DeviceAccounts {
  acc: { uid: string; tok: string }[];
  iat: number;
}

export interface AdminSession {
  adm: true;
  iat: number;
}

export const USER_SESSION_MAX_AGE = 30 * 24 * 60 * 60;
export const ADMIN_SESSION_MAX_AGE = 12 * 60 * 60;

/**
 * 管理者の Cookie の署名鍵。セッションの鍵と管理者パスワードから作る。
 * パスワードを変えると鍵も変わり、それまでに発行した管理者の Cookie は署名が合わずに無効になる
 * （盗まれた Cookie も、パスワードを変えれば使えなくなる）。参加者の Cookie には影響しない
 */
export function adminSessionKey(sessionSecret: string, adminPassword: string): string {
  return createHmac("sha256", sessionSecret).update(`admin-session:${adminPassword}`).digest("base64url");
}

/** 当てられない値（32 バイトの乱数。base64url で 43 文字）。管理者のセッション ID とパスコードの確認に使う（#502） */
export const newSecretId = () => randomBytes(32).toString("base64url");

/** 保存先のキー。値そのものは保存せず、保存先を読まれても Cookie を作れないようにする */
export const hashSecretId = (id: string) => createHash("sha256").update(id).digest("base64url");

/** newSecretId の形か。署名付きの Cookie（"." を含む）と見分ける */
export const isSecretId = (value: string | undefined): value is string =>
  value !== undefined && /^[A-Za-z0-9_-]{43}$/.test(value);

/** `<base64url(JSON)>.<base64url(HMAC-SHA256)>` 形式に署名する */
export function sign(payload: object, secret: string): string {
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${mac(body, secret)}`;
}

/** 署名を検証し、maxAge 秒以内に発行されたものならペイロードを返す */
export function verify<T extends { iat: number }>(
  value: string | undefined,
  secret: string,
  maxAge: number,
  nowSeconds: number,
): T | undefined {
  if (!value) return undefined;
  const [body, signature] = value.split(".");
  if (!body || !signature || !safeEqual(signature, mac(body, secret))) return undefined;
  try {
    const payload = JSON.parse(Buffer.from(body, "base64url").toString()) as T;
    if (typeof payload.iat !== "number" || nowSeconds - payload.iat > maxAge) return undefined;
    return payload;
  } catch {
    return undefined;
  }
}

/** 長さの違いも漏らさないよう、ハッシュ同士を定数時間で比較する */
export function safeEqual(a: string, b: string): boolean {
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

function mac(body: string, secret: string): string {
  return createHmac("sha256", secret).update(body).digest("base64url");
}
