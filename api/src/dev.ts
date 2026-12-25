// ローカル開発用サーバ。DynamoDB・S3 の代わりにメモリ上のリポジトリ・ストレージを使う（再起動でデータは消える）
import { randomInt } from "node:crypto";
import { serve } from "@hono/node-server";
import { PHOTO_FULL_MAX_BYTES, PHOTO_THUMB_MAX_BYTES, PRIZE_IMAGE_MAX_BYTES } from "@partally/shared";
import { Hono } from "hono";
import { FakeMailLogin, setPrimaryAdmin } from "./admin-mail-login.js";
import { createApp } from "./app.js";
import { ingestUpload } from "./ingest.js";
import { MemoryRepository } from "./memory-repository.js";
import { MemoryPhotoStorage } from "./memory-storage.js";
import { createRoundExpiry } from "./round-expiry.js";
import { checkRoundTimer, type RoundTimerInput } from "./round-timer.js";
import { hashSecretId } from "./session.js";
import { waitToSettle } from "./settle.js";
import { NoopSigner } from "./url-signer.js";

const port = Number(process.env.PORT ?? 8787);
const webOrigin = process.env.WEB_ORIGIN ?? "http://localhost:5173";

/** ローカルのプライマリー管理者と、メールの代わりに使う決まったパスコード（#502） */
const primaryAdminEmail = process.env.PRIMARY_ADMIN_EMAIL ?? "primary@example.com";
const adminLoginCode = "123456";
/** 復旧用のコード（#505）。ローカルでは、いつでも使えるようにしておく */
const recoveryCode = "local-recovery-code-1234";

const repo = new MemoryRepository();
const mailLogin = new FakeMailLogin(adminLoginCode, (email, code) =>
  console.log(`メールの代わり: ${email} のパスコードは ${code}`),
);
await setPrimaryAdmin(repo, mailLogin, primaryAdminEmail, new Date());
await repo.putAdminRecovery({ codeHash: hashSecretId(recoveryCode), expiresAt: Number.MAX_SAFE_INTEGER });
// ローカルでは、同じコードで何度でも入れるようにする（本番では 1 回だけ）
repo.takeAdminRecovery = async () => true;
const storage = new MemoryPhotoStorage();
const tokens = await repo.createTokens(
  Array.from({ length: 5 }, () => crypto.getRandomValues(new Uint8Array(16))).map((b) =>
    Buffer.from(b).toString("base64url"),
  ),
  new Date().toISOString(),
);

// Step Functions の代わりに、このプロセスの中で待って、制限時間のあるラウンドを見張る（#443）
const now = () => new Date();
const { expireRound } = createRoundExpiry({ repo, now, rand: (max) => randomInt(max), settle: waitToSettle });
async function watchRound(input: RoundTimerInput) {
  for (;;) {
    const result = await checkRoundTimer({ repo, now, expireRound }, input);
    if (result.done) return;
    await new Promise((resolve) => setTimeout(resolve, Date.parse(result.waitUntil) - Date.now()));
  }
}

const api = createApp({
  repo,
  storage,
  signer: new NoopSigner(),
  sessionSecret: "local-dev-secret",
  mailLogin,
  secureCookies: false,
  openAsParticipant: true,
  startRoundTimer: async (input) => {
    watchRound(input).catch((e) => console.error("ラウンドの見張りが止まりました", e));
  },
});

const root = new Hono();

// S3 の署名付き POST の代わり。本体が届いたら S3 イベントの代わりに取り込み処理を呼ぶ
root.post("/__dev/upload", async (c) => {
  const form = await c.req.formData();
  const key = String(form.get("key"));
  const file = form.get("file");
  if (!(file instanceof File)) return c.text("file がありません", 400);
  // S3 の署名付き POST の content-length-range と同じく、空のファイルと上限を超えるファイルは断る（#405）
  const max = key.endsWith("/thumb.jpg")
    ? PHOTO_THUMB_MAX_BYTES
    : key.endsWith("/full.jpg")
      ? PHOTO_FULL_MAX_BYTES
      : PRIZE_IMAGE_MAX_BYTES;
  if (file.size < 1 || file.size > max) return c.text(`ファイルの大きさが範囲外です（${file.size} バイト）`, 400);
  storage.put(key, new Uint8Array(await file.arrayBuffer()), String(form.get("x-amz-meta-uploader")));
  if (key.endsWith("/full.jpg")) console.log(`取り込み: ${key} → ${await ingestUpload({ repo, storage }, key)}`);
  return c.body(null, 204);
});

// CloudFront の代わりに写真を配信する（ローカルでは署名を確認しない）
const serveImage = (path: string) => {
  const data = storage.get(path.slice(1));
  return data
    ? new Response(data, { headers: { "content-type": "image/jpeg" } })
    : new Response("not found", { status: 404 });
};
root.get("/photos/*", (c) => serveImage(c.req.path));
root.get("/prizes/*", (c) => serveImage(c.req.path));

root.route("/", api);

serve({ fetch: root.fetch, port }, () => {
  console.log(`API: http://localhost:${port}/api`);
  console.log(`管理画面: ${webOrigin}/admin `);
  console.log(
    `プライマリー管理者: ${primaryAdminEmail} （パスコード: ${adminLoginCode}、復旧用のコード: ${recoveryCode}）`,
  );
  console.log("お試し用 QR URL:");
  for (const t of tokens) console.log(`  ${t.label}: ${webOrigin}/q/${t.token}`);
});
