import { formatMinute, localDate } from "@partally/shared";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  type AdminApi,
  acceptConfirm,
  adminApi,
  adminPage,
  deleteScheduleItems,
  participant,
  stopOpenGamesAndRounds,
  todayAt,
  unique,
  updateSettings,
  useDefaultSettings,
} from "./helpers";

/**
 * スケジュール（機能仕様書 9 章。#271）：管理画面のタイムラインの操作（作る・追加・削除・ドラッグ・列の表示）、プレビュー、
 * イベントの日付、参加者のスケジュールの表示（docs/e2e-tests.md の 3 章「公開・設定・移行・言語・景品・スケジュール」と 4 章）。
 * 準備の項目は API で作り、確かめたい流れだけを画面から操作する。
 *
 * - 参加者の画面の時刻は page.clock で決める（「いま」が流した時刻で変わらないように）
 * - スケジュールは 1 つの時間軸を共有するので、項目は列 49（いちばん右。作ると右端の新しい列になる）に置いて、
 *   ほかの項目と同じ列にしない。作った項目は、テストのたびに消す（deleteScheduleItems）
 */
useDefaultSettings();

let admin: AdminApi;
test.beforeAll(async () => {
  admin = await adminApi();
});
// beforeAll のログインに失敗したときは何もしない（本当の原因のエラーを、ここのエラーで隠さない）
test.afterAll(async () => {
  await admin?.dispose();
});

/** このテストで作った項目のタイトル（テストの終わりに消す） */
let titles: string[] = [];
test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
  // ロックのテストが途中で失敗しても、ロックを残さない（後のテストと、項目の片付けが断られないように。#379）
  if (admin) await admin.put("/admin/schedule/lock", { locked: false });
  if (admin) await deleteScheduleItems(admin, titles);
  // スケジュールの画面から開始したラウンドを止める（後のテストがゲームを開始できるように。#381）
  if (admin) await stopOpenGamesAndRounds(admin);
  titles = [];
});

type Item = {
  itemId: string;
  title: string;
  detail: string;
  startMinute: number;
  durationMinutes: number;
  column: number;
  hidden: boolean;
  color?: string;
  columnName?: string;
  roundId?: string;
};

/** 消す項目として覚えた、実行ごとに変わるタイトル */
function title(name: string): string {
  const t = unique(name);
  titles.push(t);
  return t;
}

/** 項目を作る（列を省くと列 49 = 右端の新しい列。長さを省くと 30 分） */
async function createItem(body: Partial<Item> & { title: string; startMinute: number }): Promise<Item> {
  const { item } = await admin.post("/admin/schedule", { detail: "", durationMinutes: 30, column: 49, ...body });
  return item;
}

/** ふつうの列の項目（ラウンドの列の項目は roundItems に入り、ここでは探さない。#388） */
const getItem = async (itemTitle: string): Promise<Item | undefined> =>
  ((await admin.get("/admin/schedule")).items as Item[]).find((i) => i.title === itemTitle);

async function mustGetItem(itemTitle: string): Promise<Item> {
  const item = await getItem(itemTitle);
  expect(item, `項目「${itemTitle}」が無い`).toBeDefined();
  return item!;
}

/** スケジュールの項目（参加者の画面・プレビュー・管理画面のタイムラインで共通の見た目） */
const block = (scope: Page | Locator, itemTitle: string) => scope.locator(".schedule-block", { hasText: itemTitle });
/** 管理画面のタイムラインの項目 */
const adminBlock = (page: Page, itemTitle: string) => block(page.locator(".schedule-grid"), itemTitle);
/** 管理画面のタイムラインの、ふつうの列を並べる枠（左のラウンドの列を除く。#388） */
const mainGrid = (page: Page) => page.locator(".schedule-grid:not(.schedule-round-lane)");
/** 項目に付いた「いま」 */
const badge = (b: Locator) => b.locator(".schedule-badge");

/**
 * タイムラインの 1 分の高さ（px）。縮尺は画面の高さで変わる（3 時間分が入る大きさ）ので、時間軸の目盛り（1 時間ごと）の間隔から読む
 */
async function pxPerMinute(page: Page): Promise<number> {
  return page
    .locator(".schedule-hour")
    .evaluateAll((els) => (els[1]!.getBoundingClientRect().top - els[0]!.getBoundingClientRect().top) / 60);
}

/**
 * ラウンドの列で、ほかのラウンドの項目と時間が重ならない開始時刻（from から 5 分刻みで探す）。ラウンドの項目は重ねられないので、
 * 環境に残ったラウンドの項目があっても作れる時刻を選ぶ（#388）
 */
async function freeRoundStart(from: number, length: number): Promise<number> {
  const roundItems = (await admin.get("/admin/schedule")).roundItems as Item[];
  for (let m = from; m + length <= 24 * 60; m += 5) {
    if (!roundItems.some((i) => i.startMinute < m + length && m < i.startMinute + i.durationMinutes)) return m;
  }
  throw new Error("ラウンドの列に空いた時間がありません");
}

/** 枠（grid）の左端の、項目の無い所（押すと枠そのものに当たる所）を探して押す */
async function clickEmpty(page: Page, grid: Locator) {
  await grid.evaluate((el) => el.scrollIntoView({ block: "start" }));
  const box = await grid.boundingBox();
  const dy = await grid.evaluate((el) => {
    const rect = el.getBoundingClientRect();
    for (let y = 10; rect.top + y < window.innerHeight && y < rect.height; y += 10) {
      if (document.elementFromPoint(rect.left + 5, rect.top + y) === el) return y;
    }
    return undefined;
  });
  expect(dy, "枠の、画面に見えている所に空きが無い").toBeDefined();
  await page.mouse.click(box!.x + 5, box!.y + dy!);
}

/** <input type="time"> の値（HH:MM） */
const timeValue = (minute: number) =>
  `${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;

/**
 * 管理画面のタイムラインで、target の真ん中（handle を渡すとその真ん中）をつかんで動かす。
 * x を渡すとその横の位置へ、dy を渡すとその分だけ縦に動かす
 */
async function drag(page: Page, target: Locator, to: { x?: number; dy?: number }) {
  await target.evaluate((el) => el.scrollIntoView({ block: "center" }));
  const box = await target.boundingBox();
  expect(box).not.toBeNull();
  const x = box!.x + box!.width / 2;
  const y = box!.y + box!.height / 2;
  const toX = to.x ?? x;
  const toY = y + (to.dy ?? 0);
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move((x + toX) / 2, (y + toY) / 2, { steps: 5 });
  await page.mouse.move(toX, toY, { steps: 5 });
  await page.mouse.up();
}

test.describe("管理画面のタイムライン", () => {
  test("P1 空いている所を押すと作れ、「項目を追加」で最後の項目の後ろに作れ、押して削除できる", async ({ browser }) => {
    const first = title("E2E 押して作る");
    const added = title("E2E 追加で作る");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const grid = mainGrid(adm);
    await expect(grid).toBeVisible();

    // 押した所の時刻・列に作る。時間軸は、ふつうはいちばん早い項目の 1 時間以上前から始まるが、0:00 より前には
    // 広がらないので、左端の列の上から、項目の無い所（押すと時間軸そのものに当たる所）を探して押す
    const startOf = async () => {
      const [h, m] = ((await adm.locator(".schedule-hour").first().textContent()) ?? "").split(":").map(Number);
      return h! * 60 + m!;
    };
    const rangeStart = await startOf();
    await grid.evaluate((el) => el.scrollIntoView({ block: "start" }));
    const box = await grid.boundingBox();
    const dy = await grid.evaluate((el) => {
      const rect = el.getBoundingClientRect();
      for (let y = 10; rect.top + y < window.innerHeight && y < rect.height; y += 10) {
        if (document.elementFromPoint(rect.left + 5, rect.top + y) === el) return y;
      }
      return undefined;
    });
    expect(dy, "左端の列の、画面に見えている所に空きが無い").toBeDefined();
    // 押した時刻を 5 分刻みに切り捨てた時刻に作る。縮尺は 1px の端数を持つので、5 分の境目の近くを押すと
    // ブラウザによっては隣の時刻になる。見つけた所を含む 5 分の枠の真ん中を押す（項目は 5 分刻みに置くので、
    // 空いた所を含む枠は真ん中も空いている）
    const px = await pxPerMinute(adm);
    const minute = Math.floor((rangeStart + dy! / px) / 5) * 5;
    await adm.mouse.click(box!.x + 5, box!.y + (minute - rangeStart + 2.5) * px);
    const dialog = adm.locator("dialog[open]");
    await expect(dialog.getByRole("heading", { name: "項目を追加" })).toBeVisible();
    await expect(dialog.getByLabel("開始", { exact: true })).toHaveValue(timeValue(minute));
    await dialog.getByLabel("タイトル", { exact: true }).fill(first);
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(adminBlock(adm, first)).toBeVisible();
    const created = await mustGetItem(first);
    expect([created.startMinute, created.durationMinutes]).toEqual([minute, 30]);

    // 「項目を追加」は、いちばん遅く終わる項目の後ろ（24:00 を越えるなら 23:30）に作る
    const items = (await admin.get("/admin/schedule")).items as Item[];
    const lastEnd = Math.max(...items.map((i) => i.startMinute + i.durationMinutes));
    const expected = Math.min(lastEnd, 24 * 60 - 30);
    await adm.getByRole("button", { name: "項目を追加", exact: true }).click();
    await expect(dialog.getByLabel("開始", { exact: true })).toHaveValue(timeValue(expected));
    await dialog.getByLabel("タイトル", { exact: true }).fill(added);
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(adminBlock(adm, added)).toBeVisible();
    expect((await mustGetItem(added)).startMinute).toBe(expected);

    // 項目を押すと編集が開き、削除できる
    await adminBlock(adm, first).click();
    await expect(dialog.getByRole("heading", { name: "項目の編集" })).toBeVisible();
    await dialog.getByRole("button", { name: "削除" }).click();
    await acceptConfirm(adm);
    await expect(dialog).toHaveCount(0);
    await expect(adminBlock(adm, first)).toHaveCount(0);
    expect(await getItem(first)).toBeUndefined();
  });

  test("P2 項目の長さが 5 分に満たないと、理由が出て保存できず、5 分にすると保存できる（#433）", async ({
    browser,
  }) => {
    const name = title("E2E 短い項目");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    await adm.getByRole("button", { name: "項目を追加", exact: true }).click();
    const dialog = adm.locator("dialog[open]");
    await dialog.getByLabel("タイトル", { exact: true }).fill(name);
    const length = dialog.getByLabel("長さ（分）");
    await length.fill("4");
    await expect(dialog.locator(".error")).toHaveText("長さは 5 分以上にしてください。");
    await expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled();
    await length.fill("5");
    await expect(dialog.locator(".error")).toHaveCount(0);
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    expect((await mustGetItem(name)).durationMinutes).toBe(5);
  });

  test("P2 「前に／後ろに 1 時間広げる」で、時間軸が 1 時間ずつ広がる", async ({ browser }) => {
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const hours = adm.locator(".schedule-hour");
    await expect(hours.first()).toBeVisible();
    const before = await hours.allTextContents();

    // 時間軸が既に 0:00・24:00 まであれば、広げるボタンは押せない
    const earlier = adm.getByRole("button", { name: "↑ 前に 1 時間広げる" });
    const later = adm.getByRole("button", { name: "↓ 後ろに 1 時間広げる" });
    const first = before[0]!;
    const last = before.at(-1)!;
    if (first === formatMinute(0)) await expect(earlier).toBeDisabled();
    else {
      await earlier.click();
      const [h, m] = first.split(":").map(Number);
      await expect(hours.first()).toHaveText(formatMinute(h! * 60 + m! - 60));
    }
    if (last === formatMinute(24 * 60)) await expect(later).toBeDisabled();
    else {
      await later.click();
      const [h, m] = last.split(":").map(Number);
      await expect(hours.last()).toHaveText(formatMinute(h! * 60 + m! + 60));
    }
  });

  test("P1 上下のドラッグで開始時刻、下の端で長さ、左右で列が変わる", async ({ browser }) => {
    // 動かす項目と、左右で移す先の列の項目（どちらも右端の、ほかの項目の無い列に置く）。時刻は早朝にする
    const moving = title("E2E ドラッグ");
    const anchor = title("E2E 移す先");
    await createItem({ title: anchor, startMinute: 5 * 60 + 30 });
    await createItem({ title: moving, startMinute: 3 * 60, durationMinutes: 60 });
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const b = adminBlock(adm, moving);
    await expect(b).toBeVisible();

    // 上下：30 分の高さだけ下へ動かすと 30 分遅くなる
    const px = await pxPerMinute(adm);
    await drag(adm, b, { dy: 30 * px });
    await expect.poll(async () => (await mustGetItem(moving)).startMinute).toBe(3 * 60 + 30);
    expect((await mustGetItem(moving)).durationMinutes).toBe(60);

    // 下の端：20 分の高さだけ下へで 20 分長くなる
    await expect(b).toHaveAccessibleName(/^3:30〜4:30 /);
    await drag(adm, b.locator(".schedule-resize"), { dy: 20 * px });
    await expect.poll(async () => (await mustGetItem(moving)).durationMinutes).toBe(80);
    expect((await mustGetItem(moving)).startMinute).toBe(3 * 60 + 30);

    // 左右：移す先の項目の列の上で離すと、その列に入る（時間が重ならないので右へ移されない）。
    // ドラッグ中は右に空いた列を 1 つ足して見せるので、列の幅は時間軸の幅を（列の数 + 1）で割ったもの
    await expect(b).toHaveAccessibleName(/^3:30〜4:50 /);
    const items = (await admin.get("/admin/schedule")).items as Item[];
    const columns = Math.max(...items.map((i) => i.column)) + 1;
    const anchorColumn = (await mustGetItem(anchor)).column;
    const grid = await mainGrid(adm).boundingBox();
    await drag(adm, b, { x: grid!.x + ((anchorColumn + 0.5) * grid!.width) / (columns + 1) });
    await expect.poll(async () => (await mustGetItem(moving)).column).toBe((await mustGetItem(anchor)).column);
    const moved = await mustGetItem(moving);
    expect([moved.startMinute, moved.durationMinutes]).toEqual([3 * 60 + 30, 80]);

    // 10 分以下の短い項目には、長さを変える下の端が無い（編集画面で変える）。キーボードの Enter で編集画面が開く
    const short = title("E2E 短い項目");
    await createItem({ title: short, startMinute: 2 * 60, durationMinutes: 10 });
    await adm.reload();
    const sb = adminBlock(adm, short);
    await expect(sb).toBeVisible();
    await expect(sb.locator(".schedule-resize")).toHaveCount(0);
    await expect(b.locator(".schedule-resize")).toHaveCount(1);
    await sb.focus();
    await adm.keyboard.press("Enter");
    const dialog = adm.locator("dialog[open]");
    await expect(dialog.getByLabel("タイトル")).toHaveValue(short);
    await adm.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  });

  test("P1 編集で色を選ぶと、管理画面と参加者の画面でその色になり、ドラッグしても変わらず、標準に戻せる", async ({
    browser,
  }) => {
    const colored = title("E2E 色");
    await createItem({ title: colored, startMinute: 4 * 60, durationMinutes: 30 });
    await updateSettings(admin, { scheduleVisible: true });
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const b = adminBlock(adm, colored);
    await expect(b).not.toHaveClass(/schedule-color-/);

    // 編集で「緑」を選んで保存する（今の色は「標準」）
    await b.click();
    const dialog = adm.locator("dialog[open]");
    await expect(dialog.getByRole("button", { name: "標準", exact: true })).toHaveAttribute("aria-pressed", "true");
    await dialog.getByRole("button", { name: "緑", exact: true }).click();
    await expect(dialog.getByRole("button", { name: "緑", exact: true })).toHaveAttribute("aria-pressed", "true");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toBeHidden();
    await expect(b).toHaveClass(/schedule-color-green/);
    await expect.poll(async () => (await mustGetItem(colored)).color).toBe("green");

    // ドラッグで動かしても色は変わらない
    await drag(adm, b, { dy: 30 * (await pxPerMinute(adm)) });
    await expect.poll(async () => (await mustGetItem(colored)).startMinute).toBe(4 * 60 + 30);
    expect((await mustGetItem(colored)).color).toBe("green");
    await expect(b).toHaveClass(/schedule-color-green/);

    // 参加者の画面でも同じ色
    const a = await participant(browser, admin, "色 見る");
    await a.page.goto("/standings");
    await expect(block(a.page, colored)).toHaveClass(/schedule-color-green/);

    // 標準に戻す
    await b.click();
    await dialog.getByRole("button", { name: "標準", exact: true }).click();
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toBeHidden();
    await expect(b).not.toHaveClass(/schedule-color-/);
    await expect.poll(async () => (await mustGetItem(colored)).color).toBeUndefined();
  });

  test("P1 列の「×」で、確かめてからその列の項目をまとめて削除でき、右の列が詰まる", async ({ browser }) => {
    // 消す列に 2 件（取り込んだ列のつもり）、その右の列に 1 件を置く
    const first = title("E2E 消す列の 1");
    const second = title("E2E 消す列の 2");
    const right = title("E2E 右の列");
    const a = await createItem({ title: first, startMinute: 5 * 60 });
    await createItem({ title: second, startMinute: 6 * 60, column: a.column });
    const r = await createItem({ title: right, startMinute: 5 * 60 });
    expect(r.column).toBe(a.column + 1);
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    await expect(adminBlock(adm, first)).toBeVisible();
    const remove = adm.getByRole("button", { name: `列 ${a.column + 1} の項目をすべて削除`, exact: true });

    // キャンセルすると消えない
    await remove.click();
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    await expect(confirm).toContainText(`列 ${a.column + 1} の項目（2 件）をすべて削除します。`);
    await confirm.getByRole("button", { name: "キャンセル" }).click();
    await expect(confirm).toHaveCount(0);
    expect(await getItem(first)).toBeDefined();

    // OK で、その列の項目だけが消え、右の列が 1 つ左へ詰まる
    await remove.click();
    await acceptConfirm(adm);
    await expect(adminBlock(adm, first)).toHaveCount(0);
    await expect(adminBlock(adm, second)).toHaveCount(0);
    await expect(adminBlock(adm, right)).toBeVisible();
    expect([await getItem(first), await getItem(second)]).toEqual([undefined, undefined]);
    expect((await mustGetItem(right)).column).toBe(a.column);
  });

  test("P1 「ロック」をオンにすると、項目のドラッグ・編集・追加、列の操作、日付の変更ができず、ほかの幹事の画面と API でも変えられない。オフに戻すと変えられる（#379）", async ({
    browser,
  }) => {
    const name = title("E2E ロックする項目");
    const item = await createItem({ title: name, startMinute: 7 * 60 });
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const target = adminBlock(adm, name);
    await expect(target).toBeVisible();
    const lock = adm.getByRole("switch", { name: "ロック" });
    await expect(lock).not.toBeChecked();

    await lock.click();
    await expect(lock).toBeChecked();
    await expect(adm.locator(".schedule-locked")).toContainText("ロック中です");
    await expect(adm.getByRole("button", { name: "項目を追加" })).toBeDisabled();
    await expect(adm.locator(".schedule-date input")).toBeDisabled();
    await expect(
      adm.getByRole("button", { name: `列 ${item.column + 1} の項目をすべて削除`, exact: true }),
    ).toBeDisabled();
    await expect(target).toHaveAccessibleName(/（ロック中）$/);
    await expect(target.locator(".schedule-resize")).toHaveCount(0);

    // 押しても編集は開かず、ドラッグしても動かない
    await target.click();
    await expect(adm.locator("dialog[open]")).toHaveCount(0);
    const px = await pxPerMinute(adm);
    await drag(adm, target, { dy: 60 * px });
    await expect(adm.locator("dialog[open]")).toHaveCount(0);
    expect((await mustGetItem(name)).startMinute).toBe(7 * 60);

    // ほかの幹事の画面も、開くとロックされている
    const { page: other } = await adminPage(browser);
    await other.goto("/admin/schedule");
    await expect(other.getByRole("switch", { name: "ロック" })).toBeChecked();
    await expect(other.getByRole("button", { name: "項目を追加" })).toBeDisabled();
    // API からも変えられない
    await expect(admin.put(`/admin/schedule/${item.itemId}`, { ...item, startMinute: 8 * 60 })).rejects.toThrow(/409/);

    // ロックしていない画面で、ほかの画面からロックされた後に日付を変えると、断られて保存された日付とロックの状態に戻る
    await lock.click();
    await expect(lock).not.toBeChecked();
    const dateInput = adm.locator(".schedule-date input");
    const savedDate = await dateInput.inputValue();
    await admin.put("/admin/schedule/lock", { locked: true });
    await dateInput.fill("2030-01-02");
    await expect(adm.locator(".error")).toContainText("ロック中");
    await expect(lock).toBeChecked();
    await expect(dateInput).toHaveValue(savedDate);
    await expect(dateInput).toBeDisabled();

    // オフに戻すと、ドラッグで動かせる
    await lock.click();
    await expect(lock).not.toBeChecked();
    await expect(adm.locator(".schedule-locked")).toHaveCount(0);
    await expect(adm.getByRole("button", { name: "項目を追加" })).toBeEnabled();
    await drag(adm, target, { dy: 60 * px });
    await expect.poll(async () => (await mustGetItem(name)).startMinute).toBe(8 * 60);
  });

  test("P1 ラウンドの列を押してラウンドを選ぶと、ラウンドの項目ができ、ブロックにラウンドの状態が出て、ロック中でもブロックから開始・次の問題へ・下書きに戻す・終了（終了した後も下書きに戻す）ができる。参加者には出ない（#381・#388）", async ({
    browser,
  }) => {
    const quiz = async (name: string) =>
      (
        await admin.post("/admin/games", {
          format: "quiz",
          name: unique(name),
          choices: [
            { text: "北海道", points: 10 },
            { text: "沖縄", points: 0 },
          ],
        })
      ).game;
    const [q1, q2] = [await quiz("紐づけ 1 問目"), await quiz("紐づけ 2 問目")];
    // ラウンドの項目のタイトルはラウンドの名前になるので、片付けるタイトルとして覚える
    const roundName = title("紐づけるラウンド");
    const { round } = await admin.post("/admin/rounds", {
      name: roundName,
      mode: "sequential",
      gameIds: [q1.gameId, q2.gameId],
    });
    // 参加者にも見せる、ふつうの列の項目（ラウンドの項目は参加者に出ないことを比べる）
    const name = title("E2E ふつうの枠");
    await createItem({ title: name, startMinute: 9 * 60 });
    await updateSettings(admin, { scheduleVisible: true });
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    await expect(adm.locator(".schedule-round-head")).toHaveText("🎯 ラウンド（管理者用）");

    // ふつうの列の項目の編集には、ラウンドの欄が無い
    await adminBlock(adm, name).click();
    const dialog = adm.locator("dialog[open]");
    await expect(dialog.getByLabel("タイトル")).toHaveValue(name);
    await expect(dialog.getByRole("group", { name: "ラウンド" })).toHaveCount(0);
    await expect(dialog.locator("select")).toHaveCount(0);
    await dialog.getByRole("button", { name: "キャンセル" }).click();
    await expect(dialog).toHaveCount(0);

    // ラウンドの列の空いている所を押すと、ラウンドを選んで作るダイアログが開く（タイトルの欄は無く、ラウンドを
    // 「長さ」「色」と同じボタンで選ぶ）
    const lane = adm.locator(".schedule-round-lane");
    await clickEmpty(adm, lane);
    // 押した所のすぐ後ろに環境に残ったラウンドの項目があると重なるので、空いた時刻に直す
    await dialog.getByLabel("開始", { exact: true }).fill(timeValue(await freeRoundStart(9 * 60, 30)));
    await expect(dialog.getByLabel("タイトル")).toHaveCount(0);
    const choices = dialog.getByRole("group", { name: "ラウンド" });
    await expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled();
    // ボタンには、ラウンドの名前と状態が出る
    await expect(choices.getByRole("button", { name: roundName })).toHaveText(`${roundName}（下書き）`);
    await choices.getByRole("button", { name: roundName }).click();
    await expect(choices.getByRole("button", { name: roundName })).toHaveAttribute("aria-pressed", "true");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    const roundItem = async () =>
      ((await admin.get("/admin/schedule")).roundItems as Item[]).find((i) => i.roundId === round.roundId);
    await expect.poll(async () => (await roundItem())?.title).toBe(roundName);
    expect((await mustGetItem(name)).roundId).toBeUndefined();
    const target = lane.locator(".schedule-block", { hasText: roundName });
    const status = target.locator(".schedule-block-round");
    await expect(status).toContainText(`${roundName}（下書き）`);
    await expect(target).toHaveAccessibleName(/（押すとラウンドの操作）$/);

    // ロックしても、ブロックを押すとラウンドの操作が開く（項目の編集はできない）
    const lock = adm.getByRole("switch", { name: "ロック" });
    await lock.click();
    await expect(lock).toBeChecked();
    await target.click();
    const ops = adm.locator("dialog.schedule-round-dialog[open]");
    await expect(ops).toContainText(roundName);
    await expect(ops.getByRole("button", { name: "項目を編集" })).toBeDisabled();

    // 開始（確認の文言はラウンドの画面と同じ）
    await ops.getByRole("button", { name: "開始" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText(
      `「${roundName}」を開始し、1 問目を参加者に出します。`,
    );
    await acceptConfirm(adm);
    await expect(ops.locator("header")).toContainText("2 問中 1 問目を出しています");
    await expect(status).toContainText("開催中・2 問中 1 問目を出しています");
    const statusOf = async (gameId: string) =>
      ((await admin.get("/admin/games")).games as { gameId: string; status: string }[]).find((g) => g.gameId === gameId)
        ?.status;
    expect(await statusOf(q1.gameId)).toBe("open");

    // 次の問題へ → 下書きに戻す（ラウンドと全問が下書きに戻る。#417）→ 開始し直して最後まで → 終了
    await ops.getByRole("button", { name: "次の問題へ" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText(
      `次の問題「${q2.name}」を参加者に出します。`,
    );
    await acceptConfirm(adm);
    await expect(ops.locator("header")).toContainText("2 問中 2 問目を出しています");
    await ops.getByRole("button", { name: "下書きに戻す" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText(
      /開催をやめて、全問を下書きに戻します。\s*終了した 1 問で入ったポイントが消えます。/,
    );
    await acceptConfirm(adm);
    await expect(ops.locator("header .status")).toHaveText("下書き");
    expect([await statusOf(q1.gameId), await statusOf(q2.gameId)]).toEqual(["draft", "draft"]);
    await ops.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(ops.locator("header")).toContainText("2 問中 1 問目を出しています");
    await ops.getByRole("button", { name: "次の問題へ" }).click();
    await acceptConfirm(adm);
    await expect(ops.locator("header")).toContainText("2 問中 2 問目を出しています");
    await ops.getByRole("button", { name: "終了" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText(`ラウンド「${roundName}」を終了します`);
    await acceptConfirm(adm);
    await expect(ops.locator("header .status")).toHaveText("終了");
    await expect(status).toContainText(`${roundName}（終了）`);
    expect([await statusOf(q1.gameId), await statusOf(q2.gameId)]).toEqual(["confirmed", "confirmed"]);

    // 終了したラウンドを下書きに戻す
    await ops.getByRole("button", { name: "下書きに戻す" }).click();
    await acceptConfirm(adm);
    await expect(ops.locator("header .status")).toHaveText("下書き");
    expect([await statusOf(q1.gameId), await statusOf(q2.gameId)]).toEqual(["draft", "draft"]);
    await ops.getByRole("button", { name: "閉じる" }).click();
    await expect(ops).toHaveCount(0);

    // 参加者のスケジュールには、ラウンドの名前も操作も出ない
    const a = await participant(browser, admin, "紐づけ 見る");
    await a.page.goto("/standings");
    await expect(block(a.page, name)).toBeVisible();
    await expect(a.page.getByText(roundName)).toHaveCount(0);
    await expect(a.page.locator(".schedule-block-round, .schedule-round-lane")).toHaveCount(0);
  });

  test("P1 代表チャレンジを 2 つとクイズを入れたラウンドを、スケジュールの画面の操作だけで、承認・判定して最後まで終えられる（#441）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "予定の代表 一郎");
    const challenge = async (name: string) =>
      (await admin.post("/admin/games", { format: "challenge", name: unique(name), responderPoints: 10 })).game;
    const c1 = await challenge("予定の代表 1");
    const { game: quiz } = await admin.post("/admin/games", {
      format: "quiz",
      name: unique("予定のクイズ"),
      choices: [
        { text: "北海道", points: 10 },
        { text: "沖縄", points: 0 },
      ],
    });
    const c2 = await challenge("予定の代表 2");
    const roundName = title("代表の入ったラウンド");
    const { round } = await admin.post("/admin/rounds", {
      name: roundName,
      mode: "sequential",
      gameIds: [c1.gameId, quiz.gameId, c2.gameId],
    });
    await createItem({ title: roundName, startMinute: await freeRoundStart(9 * 60, 30), roundId: round.roundId });
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    await adm.locator(".schedule-round-lane .schedule-block", { hasText: roundName }).click();
    const ops = adm.locator("dialog.schedule-round-dialog[open]");
    const next = ops.getByRole("button", { name: "次の問題へ" });

    /** 一郎が回答者を希望し、ダイアログの中で承認して「正解」と判定する */
    const judge = async (gameId: string, name: string) => {
      const res = await a.page.request.put(`/api/game/${gameId}/answer`, { data: { role: "responder" } });
      expect(res.ok()).toBe(true);
      const candidates = ops.locator(".game-challenge-candidates li");
      await expect(candidates).toContainText(a.user.name, { timeout: 15_000 });
      await candidates.getByRole("button", { name: "承認" }).click();
      await acceptConfirm(adm);
      await ops.getByRole("button", { name: "正解", exact: true }).click();
      await acceptConfirm(adm);
      await expect(ops.locator(".game-challenge-verdict strong")).toHaveText("正解");
      // 判定した問題は、並びの印が「回答済」になる（#468）
      await expect(ops.locator(".round-card-games li", { hasText: name }).locator(".status")).toHaveText("回答済");
    };

    await ops.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(ops.locator("header")).toContainText("3 問中 1 問目を出しています");
    await expect(next).toBeDisabled();
    await judge(c1.gameId, c1.name);
    await next.click();
    await acceptConfirm(adm);
    // クイズの間は、承認・判定の欄が出ない
    await expect(ops.locator("header")).toContainText("3 問中 2 問目を出しています");
    await expect(ops.locator(".game-challenge")).toHaveCount(0);
    await next.click();
    await acceptConfirm(adm);
    await expect(ops.locator("header")).toContainText("3 問中 3 問目を出しています");
    const end = ops.getByRole("button", { name: "終了", exact: true });
    await expect(end).toBeDisabled();
    await judge(c2.gameId, c2.name);
    await end.click();
    await acceptConfirm(adm);
    await expect(ops.locator("header .status")).toHaveText("終了");
    const me = await (await a.page.request.get("/api/me")).json();
    expect(me.user.gamePoints).toBe(20);
  });

  test("P2 紐づけたラウンドを消すと、ブロックに「ラウンドが見つかりません」と出て、操作はできないが、上下にドラッグで動かせ、編集で別のラウンドを選び直せる（#381・#388）", async ({
    browser,
  }) => {
    const gone = title("消すラウンド");
    const { round } = await admin.post("/admin/rounds", { name: gone, gameIds: [] });
    const nextName = title("選び直すラウンド");
    const { round: next } = await admin.post("/admin/rounds", { name: nextName, gameIds: [] });
    // ラウンドの項目のタイトルはラウンドの名前（作るときの名前）
    // 下へ 30 分動かすので、その分も空いた時刻に置く
    const start = await freeRoundStart(10 * 60, 60);
    await createItem({ title: gone, startMinute: start, roundId: round.roundId });
    await admin.del(`/admin/rounds/${round.roundId}`);
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const lane = adm.locator(".schedule-round-lane");
    const target = lane.locator(".schedule-block", { hasText: gone });
    await expect(target.locator(".schedule-block-round")).toHaveText("ラウンドが見つかりません");
    await target.click();
    const ops = adm.locator("dialog.schedule-round-dialog[open]");
    await expect(ops).toContainText("紐づけたラウンドが見つかりません");
    await expect(ops.getByRole("button", { name: "開始" })).toHaveCount(0);
    await ops.getByRole("button", { name: "閉じる" }).click();

    // 紐づけたまま、上下のドラッグで動かせる（紐づけは送らず、今のまま残る）。横に動かしても、ふつうの列には移らない
    const grid = await adm.locator(".schedule-grid:not(.schedule-round-lane)").boundingBox();
    await drag(adm, target, { dy: 30 * (await pxPerMinute(adm)), x: grid!.x + grid!.width / 2 });
    const roundItem = async () =>
      ((await admin.get("/admin/schedule")).roundItems as Item[]).find((i) => i.title === gone);
    await expect.poll(async () => (await roundItem())?.startMinute).toBe(start + 30);
    expect((await roundItem())?.roundId).toBe(round.roundId);
    expect(await getItem(gone)).toBeUndefined();
    await expect(lane.locator(".schedule-block", { hasText: gone })).toBeVisible();
    await expect(adm.locator(".error")).toHaveCount(0);
    // ドラッグは押したことにならず、操作の画面は開かない
    await expect(ops).toHaveCount(0);

    // 編集では、見つからないと出て、別のラウンドを選び直せる（タイトルも選んだラウンドの名前になる）
    await target.click();
    await ops.getByRole("button", { name: "項目を編集" }).click();
    const dialog = adm.locator("dialog[open]");
    await expect(dialog).toContainText("紐づけたラウンドが見つかりません");
    await dialog.getByRole("group", { name: "ラウンド" }).getByRole("button", { name: nextName }).click();
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(async () => {
        const item = ((await admin.get("/admin/schedule")).roundItems as Item[]).find(
          (i) => i.roundId === next.roundId,
        );
        return item?.title;
      })
      .toBe(nextName);
    await expect(lane.locator(".schedule-block-round", { hasText: `${nextName}（下書き）` })).toBeVisible();
  });

  test("P1 列を見せない設定にすると、その列の項目は参加者に出ない", async ({ browser }) => {
    // 参加者の時刻は 2:17。見せない列にする項目が 2:12、見せる項目が 2:14 に始まる（どちらも「いま」）
    const now = 2 * 60 + 17;
    const hiding = title("E2E 見せない列");
    const showing = title("E2E 見せる列");
    const hidden = await createItem({ title: hiding, startMinute: now - 5 });
    await createItem({ title: showing, startMinute: now - 3 });
    await updateSettings(admin, { scheduleVisible: true });
    const a = await participant(browser, admin, "列 見る");
    await a.page.clock.setFixedTime(todayAt(now));
    await a.page.goto("/standings");
    await expect(badge(block(a.page, hiding))).toHaveText("いま");
    await expect(badge(block(a.page, showing))).toHaveText("いま");

    // 管理画面で、列の上のボタンで見せないようにする
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const toggle = adm.getByRole("button", { name: `列 ${hidden.column + 1} を参加者に見せる`, exact: true });
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await toggle.click();
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(toggle).toHaveText("見せない");
    await expect(adminBlock(adm, hiding)).toHaveAccessibleName(/（参加者に見せない）/);
    await expect.poll(async () => (await mustGetItem(hiding)).hidden).toBe(true);

    // 参加者には出ない（API からも返らない）。見せる項目はそのまま
    const res = await a.page.request.get("/api/schedule");
    expect(((await res.json()).items as Item[]).map((i) => i.title)).not.toContain(hiding);
    await a.page.reload();
    await expect(block(a.page, showing)).toBeVisible();
    await expect(block(a.page, hiding)).toHaveCount(0);
    await expect(badge(block(a.page, showing))).toHaveText("いま");
  });

  test("P1 列の名前を付けると、管理画面の列の上と参加者のスケジュールの見出しに出て、空にすると消える", async ({
    browser,
  }) => {
    const itemTitle = title("E2E 名前の列");
    const item = await createItem({ title: itemTitle, startMinute: 3 * 60 });
    const name = unique("E2E 会場").slice(0, 20);
    await updateSettings(admin, { scheduleVisible: true });

    // 管理画面で、項目を編集して保存した直後に（保存した項目を画面が少しの間覚えている間に）、
    // 列の上の「列 N」を押して名前を付ける
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const dialog = adm.locator("dialog[open]");
    await adminBlock(adm, itemTitle).click();
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    await adm.getByRole("button", { name: `列 ${item.column + 1}（押すと列の名前を変える）`, exact: true }).click();
    await dialog.getByLabel("名前（任意）").fill(name);
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    const head = adm.getByRole("button", { name: `${name}（押すと列の名前を変える）`, exact: true });
    await expect(head).toHaveText(name);
    // 読み直しても（保存した項目の古い内容に戻らず）名前のまま
    await adm.waitForTimeout(1_500);
    await expect(head).toHaveText(name);
    // 見せるか・削除のボタンも、列の名前で呼ぶ
    await expect(adm.getByRole("button", { name: `${name} を参加者に見せる`, exact: true })).toBeVisible();
    await expect.poll(async () => (await mustGetItem(itemTitle)).columnName).toBe(name);

    // 同じ列に足した項目は、列の名前に合わせる
    const added = title("E2E 名前の列に足す");
    await admin.post("/admin/schedule", {
      title: added,
      detail: "",
      startMinute: 4 * 60,
      durationMinutes: 30,
      column: (await mustGetItem(itemTitle)).column,
    });
    await expect.poll(async () => (await mustGetItem(added)).columnName).toBe(name);

    // 参加者のスケジュールでは、時間軸の上に列の名前が出る
    const a = await participant(browser, admin, "列の名前 見る");
    await a.page.goto("/standings");
    await expect(block(a.page, itemTitle)).toBeVisible();
    await expect(a.page.locator(".schedule-board-head", { hasText: name })).toBeVisible();

    // 名前を空にすると「列 N」に戻り、参加者の見出しからも消える
    await head.click();
    await dialog.getByLabel("名前（任意）").fill("");
    await dialog.getByRole("button", { name: "保存" }).click();
    const column = (await mustGetItem(itemTitle)).column;
    await expect(
      adm.getByRole("button", { name: `列 ${column + 1}（押すと列の名前を変える）`, exact: true }),
    ).toHaveText(`列 ${column + 1}`);
    await expect.poll(async () => (await mustGetItem(itemTitle)).columnName).toBeUndefined();
    await a.page.reload();
    await expect(block(a.page, itemTitle)).toBeVisible();
    await expect(a.page.locator(".schedule-board-head", { hasText: name })).toHaveCount(0);
  });

  test("P2 プレビューで時刻を選ぶと、その時刻の「いま」が出て（「つぎ」は出ない）、見せない列の件数が出る", async ({
    browser,
  }) => {
    const current = title("E2E プレビューの今");
    const next = title("E2E プレビューの次");
    const hiding = title("E2E プレビューの見せない");
    await createItem({ title: current, startMinute: 90 });
    await createItem({ title: next, startMinute: 120 });
    // 見せない項目はプレビューに出ない
    await createItem({ title: hiding, startMinute: 100, hidden: true });
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    await expect(adminBlock(adm, current)).toBeVisible();
    await adm.getByRole("button", { name: "プレビュー", exact: true }).click();
    const dialog = adm.locator("dialog[open]");
    await dialog.getByLabel("この時刻で見る").fill("01:35");
    await expect(badge(block(dialog, current))).toHaveText("いま");
    await expect(badge(block(dialog, next))).toHaveCount(0);
    await expect(block(dialog, hiding)).toHaveCount(0);
    await expect(dialog).toContainText(/参加者に見せない列の項目（\d+ 件）は出ません。/);
    // Setting で参加者に見せていない（既定値）ことも添える
    await expect(dialog).toContainText("今は Setting で参加者に見せない設定なので、参加者には見えません。");

    // 時刻を変えると付け直す
    await dialog.getByLabel("この時刻で見る").fill("02:05");
    await expect(badge(block(dialog, current))).toHaveCount(0);
    await expect(badge(block(dialog, next))).toHaveText("いま");
  });

  test("P1 イベントの日付を決めると、その日だけ「いま」が付く", async ({ browser }) => {
    const current = title("E2E 日付の今");
    await createItem({ title: current, startMinute: 40, durationMinutes: 40 });
    await updateSettings(admin, { scheduleVisible: true });
    const a = await participant(browser, admin, "日付 見る");
    const now = todayAt(60);
    await a.page.clock.setFixedTime(now);
    const tomorrow = new Date(now);
    tomorrow.setDate(tomorrow.getDate() + 1);

    // 管理画面で日付を明日にすると、今日は付かない（日付を出し、終わったとも扱わない）
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/schedule");
    const date = adm.getByLabel("日付", { exact: true });
    await date.fill(localDate(tomorrow));
    await expect.poll(async () => (await admin.get("/admin/settings")).settings.scheduleDate).toBe(localDate(tomorrow));
    await a.page.goto("/standings");
    await expect(a.page.locator(".schedule-day")).toHaveText(
      new RegExp(`^${tomorrow.getMonth() + 1}月${tomorrow.getDate()}日（`),
    );
    await expect(block(a.page, current)).toBeVisible();
    await expect(badge(block(a.page, current))).toHaveCount(0);
    await expect(block(a.page, current)).not.toHaveClass(/\b(now|past)\b/);

    // 今日にすると付く
    await date.fill(localDate(now));
    await expect.poll(async () => (await admin.get("/admin/settings")).settings.scheduleDate).toBe(localDate(now));
    await a.page.reload();
    await expect(badge(block(a.page, current))).toHaveText("いま");
  });
});

test("P2 参加者のスケジュールは、横にスクロールでき、今の線までスクロールし、30 秒ごとに付け直し、終わった項目を薄くし、項目に時刻を出さずタイトルを折り返し、入らない詳細は「詳細あり」と出す", async ({
  browser,
}) => {
  // 参加者の時刻は 20:30:45。項目は列 49 に置くので、どれも別の列になる（4 列以上はスマホの幅に収まらない）
  const now = 20 * 60 + 30;
  const past = title("E2E 終わった");
  const current = title("E2E 今の");
  const soon = title("E2E 1 分後");
  // 15 分の項目（下限の縮尺で 60px）でタイトルが 3 行に折り返すよう、長いタイトルにする
  const short = title("E2E 短い項目で、タイトルが長くて何行にも折り返してしまうもの");
  await createItem({ title: past, startMinute: 8 * 60 });
  await createItem({ title: current, startMinute: 20 * 60, durationMinutes: 60 });
  await createItem({ title: soon, startMinute: now + 1 });
  // タイトルで 15 分（下限の縮尺で 60px）がいっぱいになり、詳細の 1 行が入らないので、詳細があることだけを出す
  await createItem({ title: short, startMinute: 21 * 60, durationMinutes: 15, detail: "持ち物はスマホだけです。" });
  await updateSettings(admin, { scheduleVisible: true });
  const a = await participant(browser, admin, "予定 見る");
  await a.page.clock.install({ time: todayAt(now, 45) });
  // 縮尺は画面の高さで変わる（3 時間分が入る大きさ）。画面を低くして下限（1 分 = 4px）にそろえ、項目の高さを決まった値にする
  await a.page.setViewportSize({ width: 390, height: 600 });
  await a.page.goto("/standings");
  await expect(block(a.page, current)).toBeVisible();
  expect(await pxPerMinute(a.page)).toBe(4);

  // 列が収まらないので、横にスクロールできる（画面全体は横にはみ出さない）
  const board = a.page.locator(".schedule-board");
  expect(await board.evaluate((el) => el.scrollWidth > el.clientWidth)).toBe(true);
  expect(await a.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);

  // 今の時刻に線を引き、開いたときにそこまでスクロールする（8:00 からの時間軸なので、上からは見えない位置）
  const line = a.page.locator(".schedule-now-line");
  await expect(line).toHaveCount(1);
  expect(await a.page.evaluate(() => window.scrollY)).toBeGreaterThan(0);
  const top = await line.evaluate((el) => el.getBoundingClientRect().top);
  expect(top).toBeGreaterThan(0);
  expect(top).toBeLessThan(a.page.viewportSize()!.height);

  // 終わった項目は薄くする
  await expect(block(a.page, past)).toHaveClass(/\bpast\b/);
  await expect(block(a.page, past)).toHaveCSS("opacity", "0.5");
  // 項目の中には時刻を出さない（押すと出る）。読み上げには時刻を入れる
  await expect(a.page.locator(".schedule-board .schedule-block-time")).toHaveCount(0);
  await expect(block(a.page, current)).toHaveAccessibleName(/^20:00〜21:00 /);
  // 予定の上を指でなぞってもスクロールできる（管理画面のドラッグ用の touch-action: none を戻している）
  await expect(block(a.page, current)).toHaveCSS("touch-action", "auto");
  // タイトルは折り返し、項目の高さに入る 3 行で切る
  const shortTitle = block(a.page, short).locator(".schedule-block-title");
  await expect(shortTitle).toHaveCSS("white-space", "normal");
  await expect(shortTitle).toHaveCSS("-webkit-line-clamp", "3");
  // タイトルで埋まった項目は、詳細の代わりに「詳細あり」と出す（押すと全文が出る）
  await expect(block(a.page, short)).toContainText("詳細あり");
  await block(a.page, short).click();
  await expect(a.page.locator("dialog[open]")).toContainText("持ち物はスマホだけです。");
  await a.page.locator("dialog[open]").getByRole("button", { name: "閉じる" }).click();

  // 30 秒たつと付け直す（20:31 を過ぎたので、まだ始まっていなかった項目が「いま」になる）
  await expect(badge(block(a.page, soon))).toHaveCount(0);
  await a.page.clock.fastForward(30_000);
  await expect(badge(block(a.page, soon))).toHaveText("いま");
});

test("P2 参加者のスケジュールの項目は、下のメニューの後ろを通り、メニューの上に重ならない", async ({ browser }) => {
  // 一日じゅうの項目にして、どこまでスクロールしても下のメニューの後ろに項目がある状態にする
  const allDay = title("E2E 一日じゅう");
  await createItem({ title: allDay, startMinute: 0, durationMinutes: 24 * 60 });
  await updateSettings(admin, { scheduleVisible: true });
  const a = await participant(browser, admin, "重なり 見る");
  await a.page.goto("/standings");
  const item = block(a.page, allDay);
  await expect(item).toBeVisible();
  await item.scrollIntoViewIfNeeded();

  // 項目の横の位置で、下のメニューの高さのところに描かれているのはメニュー（項目ではない）
  const nav = (await a.page.locator(".tabbar").boundingBox())!;
  const box = (await item.boundingBox())!;
  const x = Math.min(Math.max(box.x + box.width / 2, nav.x + 1), nav.x + nav.width - 1);
  const y = nav.y + nav.height / 2;
  // 測る点が、項目の中（メニューの後ろに項目がある所）であることを先に確かめる（項目が無い所で測っても確かめにならない）
  expect(x).toBeGreaterThan(box.x);
  expect(x).toBeLessThan(box.x + box.width);
  expect(y).toBeGreaterThan(box.y);
  expect(y).toBeLessThan(box.y + box.height);
  const onTop = await a.page.evaluate(
    ([px, py]) => document.elementFromPoint(px!, py!)?.closest(".tabbar") !== null,
    [x, y],
  );
  expect(onTop).toBe(true);
});
