import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Page,
  request,
  test,
} from "@playwright/test";
import { DEFAULT_SETTINGS } from "../../api/src/repository.js";
import { REMOTE_URL } from "./target";

export { REMOTE_URL };
export const BASE_URL = REMOTE_URL ?? "http://localhost:5173";
/**
 * 本番と同じビルドの画面（vite preview、playwright.config.ts）。開発用のサーバ（Vite）の画面は、インラインのスクリプトを
 * 入れ、オフラインにすると開発用のサーバとの接続が切れて画面を開き直すので、それでは確かめられないときに開く。
 * E2E_BASE_URL を付けたときは、その環境の画面（本番と同じビルド）
 */
export const PREVIEW_URL = REMOTE_URL ?? "http://localhost:4173";
/** ローカルでしか確かめられないテストを skip するときの理由 */
export const LOCAL_ONLY = "ローカル開発環境でしか確かめられないため、E2E_BASE_URL を付けたときは流さない";

/**
 * 実行ごとに変わる名前。データの入った環境には、前に流したときのデータや同じ名前のデータが残っているので、
 * 画面で名前を使って探すデータ（ゲーム・景品・スケジュール・参加者）には、これを付けて重ならないようにする
 */
const RUN_ID = Date.now().toString(36).slice(-5);
export function unique(name: string): string {
  return `${name} ${RUN_ID}`;
}
/** ローカルのプライマリー管理者と、メールを送らずに通す決まったパスコード（api/src/dev.ts） */
export const LOCAL_ADMIN = { email: "primary@example.com", code: "123456", recoveryCode: "local-recovery-code-1234" };

/**
 * デプロイした環境の管理者の Cookie。メールは受け取れないので、DynamoDB にプライマリー管理者のセッションを直接作る
 * （その環境の AWS の認証情報と、テーブルの名前 E2E_TABLE_NAME が要る。docs/e2e-tests.md）
 */
async function remoteAdminCookie() {
  const tableName = process.env.E2E_TABLE_NAME;
  if (!tableName) throw new Error("E2E_BASE_URL を付けて流すときは、E2E_TABLE_NAME にその環境のテーブルの名前を入れる");
  const [{ DynamoDBClient }, { DynamoDBDocumentClient }, { DynamoRepository }, session] = await Promise.all([
    import("@aws-sdk/client-dynamodb"),
    import("@aws-sdk/lib-dynamodb"),
    import("../../api/src/dynamo-repository.js"),
    import("../../api/src/session.js"),
  ]);
  const client = new DynamoDBClient({ region: process.env.AWS_REGION ?? "ap-northeast-1" });
  const repo = new DynamoRepository(DynamoDBDocumentClient.from(client), tableName);
  const primary = (await repo.listAdmins()).find((a) => a.role === "primary");
  if (!primary) throw new Error("プライマリー管理者が登録されていない");
  const id = session.newSecretId();
  const expires = Math.floor(Date.now() / 1000) + session.ADMIN_SESSION_MAX_AGE;
  await repo.putAdminSession(session.hashSecretId(id), {
    email: primary.email,
    adminId: primary.adminId,
    expiresAt: expires,
  });
  return {
    name: "admin_session",
    value: id,
    domain: new URL(BASE_URL).hostname,
    path: "/api/admin",
    expires,
    httpOnly: true,
    secure: true,
    sameSite: "Strict" as const,
  };
}

/** 管理画面にログインする。ローカルではログイン画面から、デプロイした環境では Cookie を入れて入る */
export async function loginAdmin(page: Page) {
  if (REMOTE_URL) {
    await page.context().addCookies([await remoteAdminCookie()]);
    await page.goto("/admin/users");
  } else {
    await page.goto("/admin/login");
    await page.locator("input[type=email]").fill(LOCAL_ADMIN.email);
    await page.locator("button[type=submit]").click();
    await page.locator("input[autocomplete=one-time-code]").fill(LOCAL_ADMIN.code);
    await page.locator("button[type=submit]").click();
  }
  await page.waitForURL(/\/admin(\/users)?$/);
}

/** スマホの画面の大きさ（参加者） */
export const PHONE = { width: 390, height: 844 };

/**
 * 幹事の API（準備のデータは画面を通さず API で作る）。ログインした Cookie を持つ。
 * 応答が 2xx でなければ、中身を添えて失敗にする
 */
export async function adminApi() {
  if (REMOTE_URL) {
    const storageState = { cookies: [await remoteAdminCookie()], origins: [] };
    return wrap(await request.newContext({ baseURL: BASE_URL, storageState }));
  }
  const ctx = await request.newContext({ baseURL: BASE_URL });
  const sent = await ctx.post("/api/admin/login/code", { data: { email: LOCAL_ADMIN.email } });
  const { challenge } = await sent.json();
  const login = await ctx.post("/api/admin/login/verify", { data: { challenge, code: LOCAL_ADMIN.code } });
  expect(login.ok()).toBe(true);
  return wrap(ctx);
}

function wrap(ctx: APIRequestContext) {
  const send = async (method: string, path: string, data?: unknown) => {
    const res = await ctx.fetch(`/api${path}`, { method, data: data ?? (method === "GET" ? undefined : {}) });
    const body = await res.json().catch(() => ({}));
    if (!res.ok()) throw new Error(`${method} ${path} → ${res.status()} ${JSON.stringify(body)}`);
    return body;
  };
  return {
    get: (path: string) => send("GET", path),
    post: (path: string, data?: unknown) => send("POST", path, data),
    put: (path: string, data?: unknown) => send("PUT", path, data),
    patch: (path: string, data?: unknown) => send("PATCH", path, data),
    del: (path: string, data?: unknown) => send("DELETE", path, data),
    dispose: () => ctx.dispose(),
  };
}

export type AdminApi = Awaited<ReturnType<typeof adminApi>>;

/** QR コードを 1 件発行し、トークンを返す */
export async function issueToken(admin: AdminApi): Promise<string> {
  const { tokens } = await admin.post("/admin/tokens", { count: 1 });
  return tokens[0].token;
}

/**
 * テストの前提の設定。既定値から、ホームでの結果発表の演出（#460）だけを切る。
 * 演出はイベントを終了したホームでダイアログを開き、ほかの操作をふさぐので、演出を確かめるテストだけでオンにする
 */
const TEST_SETTINGS = { ...DEFAULT_SETTINGS, homeRaceVisible: false };

/** 設定の一部を変える（ほかの項目は今のまま） */
export async function updateSettings(admin: AdminApi, changes: Record<string, unknown>) {
  const { settings } = await admin.get("/admin/settings");
  await admin.put("/admin/settings", { ...settings, ...changes });
}

/**
 * テストの前提の設定（既定値。結果発表の演出だけは切る）にそろえる。spec の初めに 1 回呼ぶ。
 * - 初めに今の設定を取っておき、既定値にそろえる
 * - テストが updateSettings() で変えた設定は、テストのたびに既定値へ戻す（後のテストに持ち越さない）
 * - 終わったら、取っておいた設定に戻す（データの入った環境の設定を変えたままにしない）
 */
export function useDefaultSettings() {
  let api: AdminApi;
  let original: Record<string, unknown> | undefined;
  test.beforeAll(async () => {
    api = await adminApi();
    // スケジュールのロックも外す（検証用の環境で手でロックしたままだと、スケジュールの項目を作るテストと、
    // 既定の設定（イベントの日付を含む）への保存が断られるため。#379）
    await api.put("/admin/schedule/lock", { locked: false });
    original = (await api.get("/admin/settings")).settings;
    await api.put("/admin/settings", TEST_SETTINGS);
  });
  // beforeAll のログインに失敗したときは何もしない（本当の原因のエラーを、ここのエラーで隠さない）
  test.afterEach(async () => {
    if (api) await api.put("/admin/settings", TEST_SETTINGS);
  });
  test.afterAll(async () => {
    if (!api) return;
    if (original) await api.put("/admin/settings", original);
    await api.dispose();
  });
}

/** QR コードのカードの画像（#413）を、画面を通さずに登録する。null なら外す */
export async function setQrImage(admin: AdminApi, image: Buffer | null) {
  if (!image) return void (await admin.put("/admin/settings/qr-image", { imageId: null }));
  const { imageId, upload } = await admin.post("/admin/settings/qr-image/image-upload");
  const ctx = await request.newContext({ baseURL: BASE_URL });
  try {
    const sent = await ctx.post(upload.url, {
      multipart: { ...upload.fields, file: { name: "image.jpg", mimeType: "image/jpeg", buffer: image } },
    });
    expect(sent.ok()).toBe(true);
  } finally {
    await ctx.dispose();
  }
  await admin.put("/admin/settings/qr-image", { imageId });
}

/**
 * QR コードのカードの画像を使うテストの前提。テストのたびに画像なしから始めて画像なしに戻し（テストが失敗しても、
 * テストの画像を環境に残さない）、終わったら、初めに登録してあった画像に戻す（データの入った環境の画像を消したままに
 * しない）。spec の初めに 1 回呼ぶ
 */
export function useNoQrImage() {
  let api: AdminApi;
  let original: Buffer | null = null;
  // 初めの画像を読み終えたか（読めずに止まったときは、登録してある画像に触らない）
  let ready = false;
  test.beforeAll(async () => {
    api = await adminApi();
    const { imageUrl } = await api.get("/admin/settings/qr-image");
    if (imageUrl) {
      const ctx = await request.newContext({ baseURL: BASE_URL });
      const res = await ctx.get(imageUrl);
      // 戻せない画像は消さない（ここで止める）
      expect(res.ok(), "登録してある QR コードのカードの画像を読めない").toBe(true);
      original = await res.body();
      await ctx.dispose();
    }
    ready = true;
  });
  test.beforeEach(() => setQrImage(api, null));
  test.afterEach(async () => {
    if (ready) await setQrImage(api, null);
  });
  test.afterAll(async () => {
    if (!api) return;
    if (original) await setQrImage(api, original);
    await api.dispose();
  });
}

/**
 * 開始中のラウンドを止め、ラウンドに入っていない開催中のゲームも止める（後のテストがゲームを開始できるように）。
 * E2E は 1 つずつ順に流すので、残すと後のテストの開始が「別のゲームが開催中です」になる。前のテストや、検証用の環境で
 * 手で開始したものも止める（#374）
 */
export async function stopOpenGamesAndRounds(admin: AdminApi) {
  for (const r of (await admin.get("/admin/rounds")).rounds) {
    if (r.status === "open") await admin.post(`/admin/rounds/${r.roundId}/stop`);
  }
  for (const g of (await admin.get("/admin/games")).games) {
    if (g.status === "open" && !g.roundId) await admin.post(`/admin/games/${g.gameId}/stop`);
  }
}

/**
 * スケジュールの項目を、タイトルで探して消す（テストが作った項目だけ）。スケジュールは 1 つの時間軸を共有し、
 * 残すと同じ時刻に流すたびに列が増え（上限 50 列）、後のテストの「いま」も変わるので、テストの終わりに片付ける
 */
export async function deleteScheduleItems(admin: AdminApi, titles: string[]) {
  // ラウンドの列の項目（#388）も、タイトル（ラウンドの名前）で消す
  const { items, roundItems = [] } = await admin.get("/admin/schedule");
  for (const item of [...items, ...roundItems] as { itemId: string; title: string }[]) {
    if (titles.includes(item.title)) await admin.del(`/admin/schedule/${item.itemId}`);
  }
}

/** 今日のその時刻（0:00 からの分と秒）。参加者の画面の時計（page.clock）に使う */
export function todayAt(minute: number, second = 0): Date {
  const d = new Date();
  d.setHours(Math.floor(minute / 60), minute % 60, second, 0);
  return d;
}

/**
 * 参加者 1 人分のブラウザ（スマホの大きさ）。登録は API で行い、Cookie はこのブラウザに入る。
 * baseURL を省くと、開発用のサーバの画面を開く
 */
export async function participant(
  browser: Browser,
  admin: AdminApi,
  name: string,
  pin = "1234",
  options: { baseURL?: string } = {},
) {
  const token = await issueToken(admin);
  // baseURL に undefined を渡すと設定の baseURL まで消えるので、指定したときだけ渡す
  const context = await browser.newContext({
    viewport: PHONE,
    locale: "ja-JP",
    ...(options.baseURL ? { baseURL: options.baseURL } : {}),
  });
  const page = await context.newPage();
  const res = await page.request.post("/api/auth/register", { data: { token, name, pin } });
  expect(res.ok()).toBe(true);
  const { user } = await res.json();
  return { context, page, token, user: user as { userId: string; name: string; epithet: string } };
}

/** 幹事のブラウザ */
export async function adminPage(browser: Browser): Promise<{ context: BrowserContext; page: Page }> {
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, locale: "ja-JP" });
  const page = await context.newPage();
  await loginAdmin(page);
  return { context, page };
}

/** 画面内の確認ダイアログで「OK」を押す */
export async function acceptConfirm(page: Page) {
  const dialog = page.locator("dialog.confirm-dialog[open]");
  await dialog.getByRole("button", { name: "OK" }).click();
  await expect(dialog).toHaveCount(0);
}

/**
 * 管理画面の結果発表（Result）で、イベントを終了する（#470）。終了すると順位の推移の再生が始まるので、
 * 「スキップ」で 1〜5 位の発表へ進め、取り消しのボタンが出るまで待つ
 */
export async function endEventOnScreen(page: Page) {
  await page.goto("/admin/result");
  await page.getByRole("button", { name: "イベントを終了する" }).click();
  await acceptConfirm(page);
  await page.getByRole("button", { name: "スキップ" }).click();
  await expect(page.getByRole("button", { name: "終了を取り消す" })).toBeVisible();
}

/** 管理画面の結果発表（Result）で、イベントの終了を取り消す（#470） */
export async function reopenEventOnScreen(page: Page) {
  await page.goto("/admin/result");
  await page.getByRole("button", { name: "終了を取り消す" }).click();
  await acceptConfirm(page);
  await expect(page.getByRole("button", { name: "イベントを終了する" })).toBeVisible();
}

/**
 * テスト用の JPEG（ブラウザの canvas で作る。写真・景品の画像のアップロードに使う）。
 * 大きさを省くと 320×240
 */
export async function jpeg(page: Page, color = "#c0392b", size = { width: 320, height: 240 }): Promise<Buffer> {
  const dataUrl = await page.evaluate(
    ({ fill, width, height }) => {
      const canvas = document.createElement("canvas");
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = fill;
      ctx.fillRect(0, 0, width, height);
      ctx.fillStyle = "#fff";
      ctx.fillRect(width / 8, height / 6, width / 3, height / 3);
      return canvas.toDataURL("image/jpeg", 0.9);
    },
    { fill: color, ...size },
  );
  return Buffer.from(dataUrl.split(",")[1]!, "base64");
}

/** 参加者の写真の一覧（自分の写真。新しい順） */
export async function myPhotos(page: Page): Promise<{ photoId: string; status: string; createdAt: string }[]> {
  const res = await page.request.get("/api/photos/mine");
  const body = await res.json().catch(() => ({}));
  if (!res.ok()) throw new Error(`GET /api/photos/mine → ${res.status()} ${JSON.stringify(body)}`);
  return body.photos;
}

/**
 * 写真を、画面を通さずに API で送る（準備の写真）。送り先の発行から、サムネイル・本体の送信までを画面と同じ順に行い、
 * サーバが取り込むまで待って photoId を返す。送り先の発行は短い間の上限（10 分に 30 回）に数える
 */
export async function postPhoto(page: Page, color = "#27ae60"): Promise<string> {
  const res = await page.request.post("/api/photos/upload-url", { data: {} });
  expect(res.ok()).toBe(true);
  const target = await res.json();
  const body = await jpeg(page, color);
  for (const kind of ["thumb", "full"] as const) {
    const { url, fields } = target[kind] as { url: string; fields: Record<string, string> };
    const sent = await page.request.post(url, {
      multipart: { ...fields, file: { name: "photo.jpg", mimeType: "image/jpeg", buffer: body } },
    });
    expect(sent.ok()).toBe(true);
  }
  await expect
    .poll(async () => (await myPhotos(page)).some((p) => p.photoId === target.photoId), { timeout: 30_000 })
    .toBe(true);
  return target.photoId;
}

/** 参加者のホームに出ているポイント（数字） */
export async function homePoints(page: Page): Promise<number> {
  await page.goto("/");
  return Number(await page.locator(".points-value").textContent());
}

/** ホームの「写真を選ぶ」で写真を選ぶ（file を省くと、テスト用の JPEG を選ぶ） */
export async function choosePhoto(page: Page, file?: { name: string; mimeType: string; buffer: Buffer }) {
  const chosen = file ?? { name: "photo.jpg", mimeType: "image/jpeg", buffer: await jpeg(page) };
  const chooser = page.waitForEvent("filechooser");
  await page.getByRole("button", { name: "写真を選ぶ" }).click();
  await (await chooser).setFiles(chosen);
}

/** 管理画面のゲームのカード（名前で探す） */
export const gameCard = (page: Page, name: string) =>
  page.locator("article.game-card").filter({ has: page.getByRole("heading", { name, exact: true }) });

/** 参加者のホームの、そのゲームで点数が入った行 */
export const awardOf = (page: Page, gameName: string) => page.locator(".game-awards li", { hasText: gameName });

/** 管理画面で、そのゲームの「回答者を見る」を開く */
export async function openAnswers(adm: Page, name: string) {
  await adm.goto("/admin/games");
  await gameCard(adm, name).getByRole("button", { name: "回答者を見る" }).click();
  return adm.locator("dialog.game-dialog[open]");
}

/**
 * 幹事の画面が読む答えがそろうまで待つ。デプロイした環境では、答えた直後の一覧は少し遅れて反映される（DynamoDB の索引）。
 * 「終了」の確認の人数と「回答者を見る」は開いたときに 1 回しか読まないので、開く前に呼ぶ（#433）
 */
export async function waitForAnswers(
  admin: AdminApi,
  gameId: string,
  ready: (answers: { userId: string; role?: string }[]) => boolean,
) {
  await expect
    .poll(async () => ready((await admin.get(`/admin/games/${gameId}/answers`)).answers), { timeout: 15_000 })
    .toBe(true);
}
