import { epithetInEnglish } from "@partally/shared";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  ADMIN_PASSWORD,
  type AdminApi,
  adminApi,
  adminPage,
  issueToken,
  jpeg,
  PHONE,
  participant,
  setQrImage,
  stopOpenGamesAndRounds,
  unique,
  updateSettings,
  useDefaultSettings,
  useNoQrImage,
} from "./helpers";

/**
 * 画面全体にかかわるもの（#271）：言語の切り替え、スマホの幅、以前の URL、QR の印刷、入れた HTML を文字のまま出すこと。
 * 参加者向けの「データの扱い」のページ（#291）。
 * docs/e2e-tests.md の 3 章「公開・設定・移行・言語・景品・スケジュール」と 4 章。
 * 準備のデータは API で作り、確かめたい流れだけを画面から操作する
 */
useDefaultSettings();
useNoQrImage();

let admin: AdminApi;
test.beforeAll(async () => {
  admin = await adminApi();
});
// beforeAll のログインに失敗したときは何もしない（本当の原因のエラーを、ここのエラーで隠さない）
test.afterAll(async () => {
  await admin?.dispose();
});

/** テストのたびに、開いたブラウザを閉じ、開催中のゲームを止める（ほかのテストが開始できるように） */
test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
  if (!admin) return;
  await stopOpenGamesAndRounds(admin);
});

/** 画面が横にはみ出していない（横にスクロールしない） */
const fitsWidth = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);

test("P1 日本語・English の切り替えがその場で効き、再読み込みしても保たれる。入れた内容は訳さず、抽選の二つ名は英語で出る（#465）", async ({
  browser,
}) => {
  const a = await participant(browser, admin, unique("言語 見る"));
  const prizeName = unique("E2E 言語の景品");
  await admin.post("/admin/prizes", { name: prizeName, quantity: 1, positions: [1] });
  await updateSettings(admin, { prizesVisible: true });
  const { page } = a;
  await page.goto("/");
  const tabbar = page.locator("nav.tabbar");
  await expect(tabbar.getByRole("link", { name: "ホーム" })).toBeVisible();

  await page.getByRole("group", { name: "Language / 言語" }).getByRole("button", { name: "English" }).click();
  await expect(tabbar.getByRole("link", { name: "Home" })).toBeVisible();
  await expect(tabbar.getByRole("link", { name: "Everyone" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "en");
  // 名前は入れたまま（訳さない）。抽選の二つ名は英語で出る（#465）
  const english = epithetInEnglish(a.user.epithet);
  expect(english).not.toBe(a.user.epithet);
  await expect(page.locator(".profile .name")).toHaveText(a.user.name);
  await expect(page.locator(".profile .epithet")).toHaveText(`〈${english}〉`);

  // 再読み込みしても英語のまま。幹事が入れた景品の名前は訳さない
  await page.reload();
  await expect(tabbar.getByRole("link", { name: "Home" })).toBeVisible();
  await tabbar.getByRole("link", { name: "Event info" }).click();
  await expect(page.getByRole("heading", { name: "Event info" })).toBeVisible();
  await expect(page.locator(".prize-list-item", { hasText: prizeName })).toBeVisible();

  // 日本語に戻せる
  await tabbar.getByRole("link", { name: "Home" }).click();
  await page.getByRole("group", { name: "Language / 言語" }).getByRole("button", { name: "日本語" }).click();
  await expect(tabbar.getByRole("link", { name: "ホーム" })).toBeVisible();
  await expect(page.locator("html")).toHaveAttribute("lang", "ja");
  await expect(page.locator(".profile .epithet")).toHaveText(`〈${a.user.epithet}〉`);
});

test("P1 English の管理画面のユーザ一覧とランキングでは、抽選の二つ名が英語で出て、幹事が書き換えた二つ名はそのまま出る（#465）", async ({
  browser,
}) => {
  const a = await participant(browser, admin, unique("英語の二つ名 一郎"));
  const b = await participant(browser, admin, unique("英語の二つ名 二郎"));
  const free = unique("E2E 自由な二つ名");
  await admin.patch(`/admin/users/${b.user.userId}`, { epithet: free });
  const { page: adm } = await adminPage(browser);
  await adm.goto("/admin/users");
  const row = (name: string) => adm.locator("tr", { hasText: name });
  await expect(row(a.user.name)).toContainText(`〈${a.user.epithet}〉`);
  await adm.getByRole("group", { name: "Language / 言語" }).getByRole("button", { name: "English" }).click();
  await expect(row(a.user.name)).toContainText(`〈${epithetInEnglish(a.user.epithet)}〉${a.user.name}`);
  await expect(row(b.user.name)).toContainText(`〈${free}〉${b.user.name}`);
  // ランキングでも同じ（言語はブラウザに覚えているので、開き直しても English）
  await adm.goto("/admin/ranking");
  const rankingRow = (name: string) => adm.locator(".ranking-table tr", { hasText: name });
  await expect(rankingRow(a.user.name)).toContainText(`〈${epithetInEnglish(a.user.epithet)}〉${a.user.name}`);
  await expect(rankingRow(b.user.name)).toContainText(`〈${free}〉${b.user.name}`);
  await adm.goto("/admin/users");
  // 日本語に戻すと、日本語の二つ名に戻る
  await adm.getByRole("group", { name: "Language / 言語" }).getByRole("button", { name: "日本語" }).click();
  await expect(row(a.user.name)).toContainText(`〈${a.user.epithet}〉${a.user.name}`);
});

test("P2 管理画面のログイン画面とメニュー、QR の登録の画面でも、日本語・English を切り替えられる", async ({
  browser,
}) => {
  const language = (page: Page) => page.getByRole("group", { name: "Language / 言語" });

  // 管理画面：ログイン画面で English にすると、ログインした後も English のまま。メニューから日本語に戻せる
  const context = await browser.newContext({ viewport: { width: 1200, height: 900 }, locale: "ja-JP" });
  const adm = await context.newPage();
  await adm.goto("/admin/login");
  await expect(adm.getByText("管理者のパスワードを入れてください。")).toBeVisible();
  await language(adm).getByRole("button", { name: "English" }).click();
  await expect(adm.getByText("Enter the admin password.")).toBeVisible();
  await adm.locator("input[type=password]").fill(ADMIN_PASSWORD);
  await adm.getByRole("button", { name: "Log in", exact: true }).click();
  await expect(adm.getByRole("button", { name: "Log out" })).toBeVisible();
  await language(adm).getByRole("button", { name: "日本語" }).click();
  await expect(adm.getByRole("button", { name: "ログアウト" })).toBeVisible();

  // QR の登録の画面
  const guest = await browser.newContext({ viewport: PHONE, locale: "ja-JP" });
  const page = await guest.newPage();
  await page.goto(`/q/${await issueToken(admin)}`);
  await expect(page.getByRole("heading", { name: "ようこそ！" })).toBeVisible();
  await language(page).getByRole("button", { name: "English" }).click();
  await expect(page.getByRole("heading", { name: "Welcome!" })).toBeVisible();
  await expect(page.getByLabel("Your name")).toBeVisible();
  await expect(page.getByRole("button", { name: "Register" })).toBeVisible();
});

test("P1 スマホの幅で、ホーム・みんなの写真・ゲーム・イベント情報が横にはみ出さず、下のタブで移れる", async ({
  browser,
}) => {
  const { page } = await participant(browser, admin, "スマホ 見る");
  await updateSettings(admin, { rankingVisible: true, scheduleVisible: true });
  const tabbar = page.locator("nav.tabbar");
  const check = async (path: RegExp, heading?: string) => {
    await expect(page).toHaveURL(path);
    if (heading) await expect(page.getByRole("heading", { name: heading, exact: true })).toBeVisible();
    expect(await fitsWidth(page), `${page.url()} が横にはみ出している`).toBe(true);
    // 下のタブは画面の中に収まる
    const box = await tabbar.boundingBox();
    expect(box!.y + box!.height).toBeLessThanOrEqual(page.viewportSize()!.height + 1);
    expect(box!.width).toBeLessThanOrEqual(page.viewportSize()!.width);
  };

  await page.goto("/");
  await expect(page.locator(".profile .name")).toHaveText("スマホ 見る");
  await check(/\/$/);
  await tabbar.getByRole("link", { name: "みんなの写真" }).click();
  await check(/\/gallery$/, "みんなの写真");
  await tabbar.getByRole("link", { name: "イベント情報" }).click();
  await check(/\/standings$/, "イベント情報");
  await page.getByRole("tab", { name: "ランキング" }).click();
  await expect(page.locator(".ranking-table")).toBeVisible();
  expect(await fitsWidth(page)).toBe(true);
  // ゲームの画面は、お知らせから開く（開催中でなければ案内が出る）
  await page.goto("/game");
  await check(/\/game$/);
  await tabbar.getByRole("link", { name: "ホーム" }).click();
  await check(/\/$/);
});

test("P2 以前の URL（/quiz・/favorites・/admin/quizzes）を開くと、今の画面に移る", async ({ browser }) => {
  const { page } = await participant(browser, admin, "移転 見る");
  await page.goto("/quiz");
  await expect(page).toHaveURL(/\/game$/);
  await page.goto("/favorites");
  await expect(page).toHaveURL(/\/gallery$/);
  await expect(page.getByRole("heading", { name: "みんなの写真" })).toBeVisible();

  const { page: adm } = await adminPage(browser);
  await adm.goto("/admin/quizzes");
  await expect(adm).toHaveURL(/\/admin\/games$/);
});

/** 要素の位置と大きさ（mm） */
const boxInMm = async (target: Locator) => {
  const box = (await target.boundingBox())!;
  const mm = (px: number) => Math.round(((px * 25.4) / 96) * 10) / 10;
  return { x: mm(box.x), y: mm(box.y), width: mm(box.width), height: mm(box.height) };
};

test("P2 QR の印刷は、名刺サイズ（91×55mm）のカードが A4 に 10 枚ずつ並び、QR・通し番号・日英の案内が欠けない（#413）", async ({
  browser,
}) => {
  // 2 枚目の用紙ができるように発行する
  const { tokens } = await admin.post("/admin/tokens", { count: 11 });
  const label: string = tokens.at(-1).label;
  const { page: adm } = await adminPage(browser);
  // 未使用の分だけを出す（使用済みの多い環境でも軽く）
  await adm.goto("/admin/tokens/print?filter=unbound");
  const card = adm.locator(".qr-card").filter({ has: adm.getByText(`No. ${label}`, { exact: true }) });
  await expect(card.locator("img.qr")).toBeVisible();
  await expect(adm.getByText("倍率を 100%")).toBeVisible();

  await adm.emulateMedia({ media: "print" });
  // 印刷のボタン・案内などは出さない
  await expect(adm.locator(".print-toolbar")).toBeHidden();
  await expect(adm.getByText("倍率を 100%")).toBeHidden();
  const qr = card.locator("img.qr");
  await expect(qr).toBeVisible();
  expect(await qr.evaluate((img: HTMLImageElement) => img.complete && img.naturalWidth > 0)).toBe(true);
  await expect(card.getByText(`No. ${label}`, { exact: true })).toBeVisible();
  await expect(card.getByText("スマホのカメラで読み込んでください")).toBeVisible();
  await expect(card.getByText("Scan with your phone’s camera")).toBeVisible();
  await expect(card).toHaveCSS("break-inside", "avoid");
  // 画像を登録していなければ、画像の場所は空けない
  await expect(adm.locator(".qr-card-image")).toHaveCount(0);

  // 1 枚目の用紙：左上から 14mm・11mm の所に、91×55mm のカードが 2 列×5 段で隙間なく並ぶ
  const first = adm.locator(".qr-sheet").first().locator(".qr-card");
  await expect(first).toHaveCount(10);
  expect(await boxInMm(first.nth(0))).toEqual({ x: 14, y: 11, width: 91, height: 55 });
  expect(await boxInMm(first.nth(1))).toEqual({ x: 105, y: 11, width: 91, height: 55 });
  expect(await boxInMm(first.nth(9))).toEqual({ x: 105, y: 231, width: 91, height: 55 });

  // PDF（Chromium の印刷）は、用紙の枚数と同じページ数になる（余計な白いページが出ない）
  const sheets = await adm.locator(".qr-sheet").count();
  expect(sheets).toBeGreaterThan(1);
  const pdf = (await adm.pdf({ preferCSSPageSize: true })).toString("latin1");
  expect(pdf.match(/\/Type\s*\/Page\b/g)).toHaveLength(sheets);
});

test("P1 設定で登録した画像が QR コードのカードの左半分に入り、差し替え・外すとそのとおりに変わる（#413）", async ({
  browser,
}) => {
  await issueToken(admin);
  const { page: adm } = await adminPage(browser);
  const field = adm.getByRole("group", { name: "カードの画像" });
  const save = adm.getByRole("button", { name: "保存", exact: true });
  const saveAll = async () => {
    await save.click();
    await expect(adm.getByText("保存しました。")).toBeVisible({ timeout: 20_000 });
  };
  /** 印刷ページの最初のカードの画像の、左上の色と中央の色（画像の中の比の位置） */
  const colorsOnCard = async () => {
    await adm.goto("/admin/tokens/print?filter=unbound");
    const image = adm.locator(".qr-card-image img").first();
    await expect(image).toBeVisible();
    return await image.evaluate(async (img: HTMLImageElement) => {
      const bitmap = await createImageBitmap(await (await fetch(img.src)).blob());
      const canvas = document.createElement("canvas");
      canvas.width = bitmap.width;
      canvas.height = bitmap.height;
      const ctx = canvas.getContext("2d")!;
      ctx.drawImage(bitmap, 0, 0);
      // JPEG で少し変わるので、大まかな明るさにする
      const at = (x: number, y: number) =>
        [...ctx.getImageData(x, y, 1, 1).data.slice(0, 3)].map((v) => (v > 170 ? 1 : v < 85 ? 0 : 0.5));
      return [at(5, 5), at(bitmap.width / 2, bitmap.height / 2)];
    });
  };

  // 背景が透明な PNG（中央に青い四角）を登録する
  await adm.goto("/admin/settings");
  const png = Buffer.from(
    await adm.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = 300;
      canvas.height = 150;
      const ctx = canvas.getContext("2d")!;
      ctx.fillStyle = "#0000ff";
      ctx.fillRect(100, 50, 100, 50);
      return canvas.toDataURL("image/png").split(",")[1]!;
    }),
    "base64",
  );
  await expect(save).toBeDisabled();
  await field.locator("input[type=file]").setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: png });
  await expect(field.getByRole("img", { name: "選んだ画像" })).toBeVisible();
  await saveAll();
  await expect(save).toBeDisabled();

  // 透明だった所は白になる（黒くならない）
  expect(await colorsOnCard()).toEqual([
    [1, 1, 1],
    [0, 0, 1],
  ]);
  // カードの左半分に画像、右半分に QR が入り、どちらも切れていない
  await adm.emulateMedia({ media: "print" });
  const card = adm.locator(".qr-card").first();
  const [cardBox, imageBox, qrBox] = [
    await boxInMm(card),
    await boxInMm(card.locator(".qr-card-image img")),
    await boxInMm(card.locator("img.qr")),
  ];
  expect([cardBox.width, cardBox.height]).toEqual([91, 55]);
  const halves = [await boxInMm(card.locator(".qr-card-image")), await boxInMm(card.locator(".qr-card-code"))];
  expect(halves.map((half) => half.width)).toEqual([45.5, 45.5]);
  expect(imageBox.x).toBeGreaterThan(cardBox.x);
  expect(imageBox.x + imageBox.width).toBeLessThanOrEqual(cardBox.x + 45.5);
  expect(qrBox.x).toBeGreaterThanOrEqual(cardBox.x + 45.5);
  expect(qrBox.x + qrBox.width).toBeLessThan(cardBox.x + 91);
  await adm.emulateMedia({ media: null });

  // 開き直しても残り、ほかの設定を保存しても消えない
  await adm.goto("/admin/settings");
  await expect(field.getByRole("img", { name: "選んだ画像" })).toBeVisible();
  await updateSettings(admin, { uploadPoints: 3 });
  expect((await admin.get("/admin/settings/qr-image")).imageId).toBeTruthy();

  // 差し替える（全体が赤い画像）
  await field
    .locator("input[type=file]")
    .setInputFiles({ name: "red.jpg", mimeType: "image/jpeg", buffer: await jpeg(adm, "#ff0000") });
  await saveAll();
  expect((await colorsOnCard())[0]).toEqual([1, 0, 0]);

  // 外す
  await adm.goto("/admin/settings");
  await field.getByRole("button", { name: "カードの画像を外す" }).click();
  await saveAll();
  await adm.goto("/admin/tokens/print?filter=unbound");
  await expect(adm.locator(".qr-card img.qr").first()).toBeVisible();
  await expect(adm.locator(".qr-card-image")).toHaveCount(0);
});

test("P2 QR コードのカードの画像を読み込めないときは、その旨が出て、QR コードだけのカードを印刷できる（#431）", async ({
  browser,
}) => {
  await issueToken(admin);
  const { page: adm } = await adminPage(browser);
  await setQrImage(admin, await jpeg(adm, "#ff0000"));
  const { imageUrl } = await admin.get("/admin/settings/qr-image");
  const { pathname } = new URL(imageUrl, adm.url());
  const notice = adm.getByText("カードの画像を読み込めませんでした。");
  const print = adm.getByRole("button", { name: "印刷", exact: true });

  // 画像だけを読み込めなくする
  await adm.route(
    (url) => url.pathname === pathname,
    (route) => route.abort(),
  );
  await adm.goto("/admin/tokens/print?filter=unbound");
  await expect(notice).toBeVisible();
  await expect(print).toBeEnabled();
  await expect(adm.locator(".qr-card img.qr").first()).toBeVisible();
  await expect(adm.locator(".qr-card-image")).toHaveCount(0);
  // 案内は印刷しない
  await adm.emulateMedia({ media: "print" });
  await expect(notice).toBeHidden();
  await expect(adm.locator(".qr-card img.qr").first()).toBeVisible();
  await adm.emulateMedia({ media: null });

  // 読み込めるようになれば、開き直すと画像入りになり、案内は出ない
  await adm.unrouteAll({ behavior: "wait" });
  await adm.reload();
  await expect(adm.locator(".qr-card-image img").first()).toBeVisible();
  await expect(notice).toHaveCount(0);
});

test("P2 名前・ゲームの説明・景品名に入れた HTML は、文字のまま出て、スクリプトは動かない", async ({ browser }) => {
  const name = unique("<i>斜</i>&amp;");
  const description = `<img src=x onerror="window.__xss=1">説明`;
  const gameName = unique("<b>太字</b>のクイズ");
  const prizeName = unique("<script>window.__xss=1</script>景品");
  const a = await participant(browser, admin, name);
  const { game } = await admin.post("/admin/games", {
    format: "quiz",
    name: gameName,
    description,
    choices: [
      { text: "<u>はい</u>", points: 10 },
      { text: "いいえ", points: 0 },
    ],
  });
  await admin.post(`/admin/games/${game.gameId}/open`);
  await admin.post("/admin/prizes", { name: prizeName, quantity: 1, positions: [1] });
  await updateSettings(admin, { rankingVisible: true, prizesVisible: true });
  const { page } = a;
  const injected = async (p: Page) => {
    expect(await p.evaluate(() => (window as unknown as { __xss?: number }).__xss)).toBeUndefined();
    await expect(p.locator('img[src="x"], main b, main i, main u, main script')).toHaveCount(0);
  };

  await page.goto("/");
  await expect(page.locator(".profile .name")).toHaveText(name);
  await page.goto("/game");
  await expect(page.locator(".quiz-text")).toHaveText(description);
  await expect(page.getByRole("button", { name: "<u>はい</u>" })).toBeVisible();
  await injected(page);
  await page.goto("/standings");
  await expect(page.locator(".ranking-table tbody tr", { hasText: name })).toBeVisible();
  await page.getByRole("tab", { name: "景品" }).click();
  await expect(page.locator(".prize-list-item h3", { hasText: prizeName })).toHaveText(prizeName);
  await injected(page);

  // 幹事の画面でも同じ
  const { page: adm } = await adminPage(browser);
  await adm.goto("/admin/users");
  await expect(adm.locator("tbody tr", { hasText: name })).toBeVisible();
  await adm.goto("/admin/games");
  await expect(adm.getByRole("heading", { name: game.name, exact: true })).toBeVisible();
  await adm.goto("/admin/prizes");
  await expect(adm.getByRole("heading", { name: prizeName, exact: true })).toBeVisible();
  await injected(adm);
});

test("P2 「データの扱い」は、ログインしていなくても案内・QR の登録・ホームから開け、英語にも切り替わる", async ({
  browser,
}) => {
  const heading = (page: Page) => page.getByRole("heading", { level: 1 });

  // ログインしていない（案内の画面）から開き、戻る
  const guest = await browser.newContext({ viewport: PHONE, locale: "ja-JP" });
  const page = await guest.newPage();
  await page.goto("/");
  await expect(page.getByText("配布された QR コードをスマホのカメラで読み込んでください。")).toBeVisible();
  await page.getByRole("link", { name: "データの扱い" }).click();
  await expect(page).toHaveURL(/\/privacy$/);
  await expect(heading(page)).toHaveText("データの扱い");
  await expect(page.getByRole("heading", { level: 2 })).toHaveText([
    "集めるもの",
    "写真",
    "ほかの参加者に見えるもの",
    "幹事に見えるもの",
    "スマホに残すもの",
    "使わないもの",
    "消すとき",
  ]);
  await expect(page.locator("main")).toContainText("位置情報などの撮影情報は消える");
  expect(await fitsWidth(page)).toBe(true);
  // 英語に切り替わる
  await page.getByRole("button", { name: "English" }).click();
  await expect(heading(page)).toHaveText("How we handle your data");
  await page.getByRole("button", { name: "日本語" }).click();
  await page.getByRole("button", { name: "戻る" }).click();
  await expect(page).toHaveURL(/\/$/);

  // QR の登録の画面からは、入れかけた内容が消えないよう別のタブで開く
  await page.goto(`/q/${await issueToken(admin)}`);
  await page.getByLabel("お名前").fill("入れかけ");
  const opened = guest.waitForEvent("page");
  await page.getByRole("link", { name: /データの扱い/ }).click();
  const tab = await opened;
  await expect(heading(tab)).toHaveText("データの扱い");
  await expect(page.getByLabel("お名前")).toHaveValue("入れかけ");

  // ログインした参加者は、ホームから開ける
  const a = await participant(browser, admin, unique("データ 見る"));
  await a.page.goto("/");
  await a.page.getByRole("link", { name: "データの扱い" }).click();
  await expect(heading(a.page)).toHaveText("データの扱い");
});
