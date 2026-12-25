import { expect, test } from "@playwright/test";
import { ADMIN_LOGIN_WINDOW_MS } from "../../api/src/admin-login-limit.js";
import { type AdminApi, adminApi, LOCAL_ADMIN, LOCAL_ONLY, REMOTE_URL } from "./helpers";

/**
 * P2: あると安心（docs/e2e-tests.md の 4 章）。
 * 準備のデータは API で作り、確かめたい流れだけを画面から操作する
 */

test("P2 管理者ログインを続けて間違えると、正しい復旧用のコードでも断られ、待つ時間と解除の方法が出る", async ({
  browser,
}) => {
  // 接続元のヘッダ（cloudfront-viewer-address）を偽って、このテストだけの接続元にする。CloudFront を通すとヘッダは閲覧者の
  // IP で付け直されるので、流した回線の管理者ログインが 15 分断られる
  test.skip(!!REMOTE_URL, LOCAL_ONLY);

  // 区切りが途中で変わると数え直しになるので、区切りの終わりが近ければ次の区切りまで待つ
  const left = ADMIN_LOGIN_WINDOW_MS - (Date.now() % ADMIN_LOGIN_WINDOW_MS);
  if (left < 30_000) {
    test.setTimeout(60_000 + left);
    await new Promise((resolve) => setTimeout(resolve, left + 1_000));
  }

  // 接続元ごとに数えるので、このテストだけの接続元にする（本番では CloudFront が付けるヘッダ。ローカルの API はそのまま使う）。
  // API はポートを外して IP で数えるので、IP を毎回変える（IPv6 の文書用の範囲に、時刻と乱数を入れる）。
  // ほかのテストの管理者ログイン（ヘッダなし）は、この接続元の記録では断られない
  const id = `${Date.now().toString(16)}${Math.floor(Math.random() * 0xffff).toString(16)}`;
  const source = `2001:db8::${id.slice(-12, -8) || "0"}:${id.slice(-8, -4)}:${id.slice(-4)}:443`;
  const context = await browser.newContext({
    viewport: { width: 1200, height: 900 },
    locale: "ja-JP",
    extraHTTPHeaders: { "cloudfront-viewer-address": source },
  });
  let other: AdminApi | undefined;
  try {
    const page = await context.newPage();
    await page.goto("/admin/login");
    await page.getByRole("button", { name: "復旧用のコードでログイン" }).click();
    const login = async (code: string) => {
      await page.getByLabel("復旧用のコード").fill(code);
      const response = page.waitForResponse("**/api/admin/login/recovery");
      await page.locator("button[type=submit]").click();
      return (await response).status();
    };

    // 接続元ごとの上限（10 回）まで間違える（1 回ずつ、応答が返ってから次を送る）
    for (let i = 0; i < 10; i++) {
      expect(await login(`wrong-${i}`)).toBe(401);
      await expect(page.locator(".error")).toHaveText("復旧用のコードが違うか、使える時間を過ぎています。");
    }

    // 正しいコードでも断られ、あと何分かと解除の方法が出る
    expect(await login(LOCAL_ADMIN.recoveryCode)).toBe(429);
    await expect(page.locator(".error")).toHaveText(
      /ログインを続けて試したため、しばらくログインできません（あと \d+ 分）。時間をおくか、別の回線から試すか、GitHub Actions の「Unlock admin login」で解除してください。/,
    );
    await expect(page).toHaveURL(/\/admin\/login$/);

    // ほかの接続元からは、そのままログインできる
    other = await adminApi();
  } finally {
    await context.close();
    await other?.dispose();
  }
});
