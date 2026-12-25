import { type Browser, expect, type Page, test } from "@playwright/test";
import { LOCAL_ADMIN, LOCAL_ONLY, REMOTE_URL } from "./helpers";

async function loginWithMail(browser: Browser, email: string): Promise<Page> {
  const page = await (await browser.newContext()).newPage();
  await page.goto("/admin/login");
  await page.getByLabel("メールアドレス").fill(email);
  await page.getByRole("button", { name: "パスコードを送る" }).click();
  await page.getByLabel("パスコード").fill(LOCAL_ADMIN.code);
  await page.getByRole("button", { name: "ログイン", exact: true }).click();
  await expect(page).toHaveURL(/\/admin\/users$/);
  return page;
}

test.describe("管理者（#502）", () => {
  test.skip(REMOTE_URL !== undefined, LOCAL_ONLY);

  test("プライマリー管理者が登録した人は、ログインすると「有効」になり、削除するとすぐに入れなくなる", async ({
    browser,
  }) => {
    const email = `member-${Date.now()}@example.com`;
    const primary = await loginWithMail(browser, LOCAL_ADMIN.email);
    await primary.getByRole("link", { name: "Admin", exact: true }).filter({ visible: true }).click();
    await primary.getByLabel("メールアドレス").fill(email);
    await primary.getByRole("button", { name: "登録", exact: true }).click();
    const row = primary.getByRole("row", { name: email });
    await expect(row).toContainText("確認待ち");
    await row.getByRole("button", { name: "確認メールを再送" }).click();
    await expect(primary.getByRole("status")).toContainText("もう一度送りました");

    const member = await loginWithMail(browser, email);
    // 管理者には、管理者の管理のメニューを出さない
    await expect(member.getByRole("link", { name: "Setting" }).filter({ visible: true })).toBeVisible();
    await expect(member.getByRole("link", { name: "Admin", exact: true })).toHaveCount(0);

    await primary.reload();
    await expect(row).toContainText("有効");
    await row.getByRole("button", { name: "削除" }).click();
    await primary.getByRole("dialog").getByRole("button", { name: "OK" }).click();
    await expect(row).toHaveCount(0);

    await member.reload();
    await expect(member).toHaveURL(/\/admin\/login$/);
  });

  test("メールが届かないときは、復旧用のコードでプライマリー管理者として入れる（#505）", async ({ page }) => {
    await page.goto("/admin/login");
    await page.getByRole("button", { name: "復旧用のコードでログイン" }).click();
    await page.getByLabel("復旧用のコード").fill(LOCAL_ADMIN.recoveryCode);
    await page.getByRole("button", { name: "ログイン", exact: true }).click();
    await expect(page.getByRole("link", { name: "Admin", exact: true }).filter({ visible: true })).toBeVisible();
  });
});
