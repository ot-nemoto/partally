import { ordinal, type RankingResponse } from "@partally/shared";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  type AdminApi,
  acceptConfirm,
  adminApi,
  adminPage,
  choosePhoto,
  endEventOnScreen,
  homePoints,
  issueToken,
  jpeg,
  participant,
  postPhoto,
  reopenEventOnScreen,
  stopOpenGamesAndRounds,
  unique,
  updateSettings,
  useDefaultSettings,
} from "./helpers";

/**
 * 参加者への公開・ポイントの設定・景品・ゲームの結果・管理画面の Trend（#271）。
 * docs/e2e-tests.md の 3 章「公開・設定・移行・言語・景品・スケジュール」と 4 章。
 * 準備のデータは API で作り、確かめたい流れだけを画面から操作する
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

/** テストのたびに、開いたブラウザを閉じ、開催中のゲームを止める（ほかのテストが開始できるように） */
test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
  if (!admin) return;
  await stopOpenGamesAndRounds(admin);
});

/** 結果入力のゲームで、その人に点数を入れる（作って開始し、終了する）。保存された名前（NFKC でそろう）を返す */
async function award(userId: string, points: number, name = "E2E の大会"): Promise<string> {
  const { game } = await admin.post("/admin/games", {
    format: "result",
    name: unique(name),
    slots: [{ name: "優勝", points, userIds: [userId] }],
  });
  await admin.post(`/admin/games/${game.gameId}/open`);
  await admin.post(`/admin/games/${game.gameId}/confirm`);
  return game.name;
}

/**
 * ゲームを 1 問だけ入れたラウンドを作り、開始して終了する（参加者のゲームの結果は、終了したラウンドの分しか出ないため。
 * #382）。ゲームの名前を返す
 */
async function awardInRound(userId: string, points: number, name: string): Promise<string> {
  const { game } = await admin.post("/admin/games", {
    format: "result",
    name: unique(name),
    slots: [{ name: "優勝", points, userIds: [userId] }],
  });
  const { round } = await admin.post("/admin/rounds", { name: unique(`${name}のラウンド`), gameIds: [game.gameId] });
  await admin.post(`/admin/rounds/${round.roundId}/open`);
  await admin.post(`/admin/rounds/${round.roundId}/confirm`);
  return game.name;
}

/** ホームから写真を 1 枚送り、公開する（確認待ちなら幹事が承認する） */
async function publishPhoto(page: Page) {
  await page.goto("/");
  await choosePhoto(page);
  const mine = async () => (await (await page.request.get("/api/photos/mine")).json()).photos;
  await expect.poll(async () => (await mine()).length, { timeout: 30_000 }).toBe(1);
  const [photo] = await mine();
  if (photo.status === "pending") await admin.post(`/admin/photos/${photo.photoId}/approve`);
}

/** 参加者のランキングの行（名前で探す） */
const rankingRow = (page: Page, name: string) => page.locator(".ranking-table tbody tr", { hasText: name });
/** 参加者のランキングの、その人の順位 */
async function rankOf(page: Page, name: string): Promise<number> {
  return Number(await rankingRow(page, name).locator("td").first().textContent());
}

/** 同じブラウザ（端末）で、もう 1 人を登録する。登録した人が今の参加者になる */
async function registerOnSameDevice(page: Page, name: string) {
  const token = await issueToken(admin);
  const res = await page.request.post("/api/auth/register", { data: { token, name, pin: "1234" } });
  expect(res.ok()).toBe(true);
  return (await res.json()).user as { userId: string; name: string };
}

/** 画面の上の、参加者を切り替える名前のボタン */
const switchButton = (page: Page, name: string) =>
  page.getByRole("group", { name: "参加者の切り替え" }).getByRole("button").filter({ hasText: name });

/** 管理画面の Setting の、ホームでの発表のスイッチ */
const homeSwitches = (adm: Page) => ({
  rank: adm.getByRole("switch", { name: "参加者のホーム画面に自分の順位を表示する" }),
  prize: adm.getByRole("switch", { name: "参加者のホーム画面に自分の順位の景品" }),
});

/**
 * イベントを終了するテストの前提をそろえる。
 * - その環境のイベントが既に終了していたら流さない（最後の取り消しで、その環境の終了まで消してしまう）
 * - 開催中のゲーム・ラウンドがあると終了できないので、あれば理由を添えて失敗にする（データの入った環境で本物が開催中など）
 */
async function prepareEventEnd() {
  const { endedAt } = await admin.get("/admin/event");
  test.skip(!!endedAt, "イベントが既に終了している環境では、終了の記録を消さないよう流さない");
  const { games } = await admin.get("/admin/games");
  const { rounds } = await admin.get("/admin/rounds");
  const open = [...games, ...rounds].filter((x: { status: string }) => x.status === "open").map((x) => x.name);
  expect(open, "開催中のゲーム・ラウンドがあると、イベントを終了できないので確かめられない").toEqual([]);
}

/**
 * 参加者の API が、ホームでの発表を返さない（404）。画面に「出ない」ことは、取得を待たずに確かめ終わることがあるので、
 * API でも確かめる（今の参加者の分）
 */
async function expectNoStanding(page: Page) {
  expect((await page.request.get("/api/me/standing")).status()).toBe(404);
}

/** ほかのテストのために、終了したままにしない */
async function reopenIfEnded() {
  if ((await admin.get("/admin/event")).endedAt) await admin.post("/admin/event/reopen");
}

/** 管理画面の Setting で、設定を保存する */
async function saveSettings(adm: Page) {
  await adm.getByRole("button", { name: "保存", exact: true }).click();
  await expect(adm.getByRole("status")).toContainText("保存しました。");
}

test.describe("参加者への公開", () => {
  test("P1 ランキング・推移・景品・スケジュール・ゲームの結果の公開を切り替えると、「イベント情報」の出し分けが変わり、見せないものは API からも返らない", async ({
    browser,
  }) => {
    const { page } = await participant(browser, admin, "公開 見る");
    const status = async (path: string) => (await page.request.get(`/api${path}`)).status();
    const gameResults = async () => (await (await page.request.get("/api/game-results")).json()).rounds;

    // 既定値ではどれも見せないので、「イベント情報」のタブも出ない
    await page.goto("/");
    await expect(page.getByRole("link", { name: "みんなの写真" })).toBeVisible();
    await expect(page.getByRole("link", { name: "イベント情報" })).toHaveCount(0);
    for (const path of ["/ranking", "/trend", "/prizes", "/schedule"]) expect(await status(path), path).toBe(404);
    expect(await gameResults()).toEqual([]);

    // 管理画面の Setting で、ランキングと景品を見せる
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/settings");
    await adm.getByRole("switch", { name: /^参加者にランキングを見せる/ }).check();
    await adm.getByRole("switch", { name: /^参加者に景品を見せる/ }).check();
    await saveSettings(adm);
    await page.goto("/");
    await page.getByRole("link", { name: "イベント情報" }).click();
    await expect(page.getByRole("tab")).toHaveText(["ランキング", "景品"]);
    await expect(page.locator(".ranking-table")).toBeVisible();
    await page.getByRole("tab", { name: "景品" }).click();
    await expect(page.getByRole("tab", { name: "景品" })).toHaveAttribute("aria-selected", "true");
    expect([await status("/ranking"), await status("/prizes")]).toEqual([200, 200]);
    expect([await status("/trend"), await status("/schedule")]).toEqual([404, 404]);

    // すべて見せると、スケジュール・ランキング・推移・景品・ゲームの結果の順に並ぶ
    await updateSettings(admin, {
      rankingVisible: true,
      trendVisible: true,
      prizesVisible: true,
      scheduleVisible: true,
      gameResultsVisible: true,
    });
    await page.reload();
    await expect(page.getByRole("tab")).toHaveText([
      "スケジュール",
      "ランキング",
      "ポイントの推移",
      "景品",
      "ゲームの結果",
    ]);
    for (const path of ["/ranking", "/trend", "/prizes", "/schedule"]) expect(await status(path), path).toBe(200);
    await page.getByRole("tab", { name: "ポイントの推移" }).click();
    await expect(page.locator(".ranking-chart svg")).toBeVisible();

    // 1 つだけ見せると、切り替えのタブは出さずにその中身を出す
    await updateSettings(admin, {
      rankingVisible: false,
      trendVisible: false,
      prizesVisible: false,
      scheduleVisible: false,
    });
    await page.reload();
    await expect(page.getByRole("heading", { name: "イベント情報" })).toBeVisible();
    await expect(page.getByRole("tablist")).toHaveCount(0);
    await expect(
      page.locator("ol.round-results").or(page.getByText("まだ終了したラウンドはありません。")),
    ).toBeVisible();
    expect(await status("/ranking")).toBe(404);
  });

  test("P1 名前を伏せると全員が「???」になり、ポイントを伏せると数字を出さずに棒と線の形だけを見せる", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("伏せ 見る"));
    await award(a.user.userId, 30);
    await updateSettings(admin, { rankingVisible: true, trendVisible: true });
    const { page } = a;
    // 縦軸（ポイント）の目盛りの数字。横軸（時刻）の目盛りとは、縦の真ん中にそろえる所で見分ける
    const yTicks = page.locator(".ranking-chart svg text.tick[dominant-baseline=middle]");

    // 伏せないときは、名前とポイント、推移の縦軸の数字が出る
    await page.goto("/standings");
    await expect(rankingRow(page, a.user.name)).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "ポイント" })).toBeVisible();
    await page.getByRole("tab", { name: "ポイントの推移" }).click();
    await expect(yTicks.first()).toBeAttached();

    // 名前を伏せる：ランキングも推移も全員「???」。API も名前と ID を返さない
    await updateSettings(admin, { rankingHideNames: true, trendHideNames: true });
    await page.reload();
    await expect(page.locator(".ranking-table")).toBeVisible();
    expect(new Set(await page.locator(".ranking-table .name-cell").allTextContents())).toEqual(new Set(["???"]));
    const ranking = await (await page.request.get("/api/ranking")).json();
    expect(ranking.hideNames).toBe(true);
    expect(JSON.stringify(ranking)).not.toContain(a.user.userId);
    expect(JSON.stringify(ranking)).not.toContain(a.user.name);
    await page.getByRole("tab", { name: "ポイントの推移" }).click();
    await expect(page.locator(".ranking-chart .end-label").first()).toBeAttached();
    expect(new Set(await page.locator(".ranking-chart .end-label text").allTextContents())).toEqual(new Set(["???"]));

    // ポイントを伏せる（名前は出す）：ランキングはポイントの列が無く棒だけ、推移は縦軸の数字が無い
    await updateSettings(admin, {
      rankingHideNames: false,
      trendHideNames: false,
      rankingHidePoints: true,
      trendHidePoints: true,
    });
    await page.reload();
    const row = rankingRow(page, a.user.name);
    await expect(row).toBeVisible();
    await expect(page.getByRole("columnheader", { name: "ポイント" })).toHaveCount(0);
    await expect(row.locator(".ranking-bar")).toBeVisible();
    // 順位・名前・棒の 3 つだけ（ポイントの欄が無い）
    await expect(row.locator("td")).toHaveCount(3);
    expect((await (await page.request.get("/api/ranking")).json()).hidePoints).toBe(true);
    await page.getByRole("tab", { name: "ポイントの推移" }).click();
    await expect(page.locator(".ranking-chart .series-line").first()).toBeAttached();
    await expect(yTicks).toHaveCount(0);
  });

  test("P2 ゲームの結果を公開すると、終了したラウンドの名前の下に、中のゲームが出した順に、正解・自分の答えと結果・入った人が出て、点数は出ない。ラウンドに入っていないゲームと開催中のラウンドは出ない（#382）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("結果 見る"));
    const b = await participant(browser, admin, unique("結果 二郎"));
    const c = await participant(browser, admin, unique("結果 三郎"));
    // ラウンドに入っていないゲームは、終了しても出ない
    const single = await award(a.user.userId, 30, "E2E の結果の単独");
    const { game: quiz } = await admin.post("/admin/games", {
      format: "quiz",
      name: unique("E2E の結果のクイズ"),
      choices: [
        { text: "北海道", points: 10 },
        { text: "沖縄", points: 0 },
      ],
    });
    const { game: resultGame } = await admin.post("/admin/games", {
      format: "result",
      name: unique("E2E の結果の大会"),
      slots: [{ name: "優勝", points: 30, userIds: [a.user.userId] }],
    });
    const result = resultGame.name as string;
    // ドボン（外れを選んでドボン）・合言葉（正解していない）・抽選（参加していない）
    const { game: dobon } = await admin.post("/admin/games", {
      format: "dobon",
      name: unique("E2E の結果のドボン"),
      choices: [
        { text: "当たり", points: 10 },
        { text: "外れ", points: 0 },
      ],
    });
    const ranks = [{ from: 1, to: 1, points: 10 }];
    const { game: keyword } = await admin.post("/admin/games", {
      format: "keyword",
      name: unique("E2E の結果の合言葉"),
      keyword: "パーティー",
      ranks,
    });
    const { game: lottery } = await admin.post("/admin/games", {
      format: "lottery",
      name: unique("E2E の結果の抽選"),
      ranks,
    });
    // 多数決・数値予想・投票（#431）
    const { game: majority } = await admin.post("/admin/games", {
      format: "majority",
      name: unique("E2E の結果の多数決"),
      choices: [
        { text: "犬派", points: 0 },
        { text: "猫派", points: 0 },
      ],
      majorityPoints: 10,
      minorityPoints: 5,
    });
    const { game: number } = await admin.post("/admin/games", {
      format: "number",
      name: unique("E2E の結果の数値予想"),
      correctNumber: 42,
      ranks,
    });
    const { game: vote } = await admin.post("/admin/games", {
      format: "vote",
      name: unique("E2E の結果の投票"),
      voterPoints: 3,
      ranks,
    });
    const all = [quiz, resultGame, dobon, keyword, lottery, majority, number, vote];
    const allNames = all.map((g) => g.name as string);
    // 全部を 1 つのラウンドに入れて開始し、クイズ・ドボン・多数決・数値予想・投票に答える
    const { round } = await admin.post("/admin/rounds", {
      name: unique("E2E の結果のラウンド"),
      gameIds: all.map((g) => g.gameId),
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    const choiceId = quiz.choices.find((c: { text: string }) => c.text === "北海道").choiceId;
    expect((await a.page.request.put(`/api/game/${quiz.gameId}/answer`, { data: { choiceId } })).ok()).toBe(true);
    const choiceIds = dobon.choices.map((c: { choiceId: string }) => c.choiceId);
    expect((await a.page.request.put(`/api/game/${dobon.gameId}/answer`, { data: { choiceIds } })).ok()).toBe(true);
    const sideOf = (text: string) => majority.choices.find((ch: { text: string }) => ch.text === text).choiceId;
    for (const [p, gameId, data] of [
      [a, majority.gameId, { choiceId: sideOf("犬派") }],
      [b, majority.gameId, { choiceId: sideOf("犬派") }],
      [c, majority.gameId, { choiceId: sideOf("猫派") }],
      // 差は 2 と 8。見る人が 1 位
      [a, number.gameId, { value: 40 }],
      [b, number.gameId, { value: 50 }],
      // 二郎が 2 票で 1 位、見る人は 1 票で 2 位
      [a, vote.gameId, { targetUserId: b.user.userId }],
      [c, vote.gameId, { targetUserId: b.user.userId }],
      [b, vote.gameId, { targetUserId: a.user.userId }],
    ] as const) {
      expect((await p.page.request.put(`/api/game/${gameId}/answer`, { data })).ok()).toBe(true);
    }
    await updateSettings(admin, { gameResultsVisible: true });

    // 開催中のラウンドは出ない
    await a.page.goto("/standings");
    const roundBlock = a.page.locator(".round-result", { hasText: round.name });
    await expect(a.page.getByRole("heading", { name: "イベント情報" })).toBeVisible();
    await expect(
      a.page.locator("ol.round-results").or(a.page.getByText("まだ終了したラウンドはありません。")),
    ).toBeVisible();
    await expect(roundBlock).toHaveCount(0);

    await admin.post(`/admin/rounds/${round.roundId}/confirm`);
    await a.page.reload();
    const card = (name: string) => roundBlock.locator(".game-result", { hasText: name });
    // ラウンドの名前の下に、ラウンドに入れた順に並ぶ
    await expect(roundBlock.locator(".round-result-name")).toHaveText(round.name);
    const names = await roundBlock.locator(".game-result h4").allTextContents();
    expect(names.map((n) => allNames.find((x) => n.startsWith(x)))).toEqual(allNames);
    // ラウンドに入っていないゲームは出ない
    await expect(a.page.locator(".game-result", { hasText: single })).toHaveCount(0);

    await expect(card(quiz.name).locator(".game-result-rows")).toHaveText(/^正解北海道あなた北海道\s*◯ 正解$/);
    await expect(card(result).locator(".game-result-rows")).toHaveText("あなた優勝");
    await expect(card(result).locator(".game-result-awards")).toContainText("優勝");
    await expect(card(result).locator(".game-result-awards")).toContainText(a.user.name);
    // 形式ごとの見出しと、自分の結果（答えていないときの文言は形式で変わる）
    await expect(card(dobon.name).locator(".game-result-rows")).toHaveText(/^当たり当たりあなた当たり・外れ\s*ドボン$/);
    await expect(card(keyword.name).locator(".game-result-rows")).toHaveText(
      "正解パーティーあなた正解できませんでした",
    );
    await expect(card(lottery.name).locator(".game-result-rows")).toHaveText("あなた参加していません");
    // 多数決は多数派・少数派と自分の側（誰がどちらかは出ない）。数値予想は自分の順位、投票は自分の順位と、点数が入った順位の人
    await expect(card(majority.name).locator(".game-result-rows")).toHaveText(
      /^結果多数派: 犬派 \/ 少数派: 猫派あなた犬派\s*多数派（犬派）$/,
    );
    await expect(card(majority.name).locator(".game-result-awards")).toHaveCount(0);
    // 正解・不正解のスタンプは、クイズ（自分の正誤）と合言葉（正解できたか）にだけ出る（#469）
    await expect(card(quiz.name).locator(".result-stamp")).toHaveText("正解");
    await expect(card(quiz.name).locator(".result-stamp")).toHaveClass(/is-correct/);
    await expect(card(keyword.name).locator(".result-stamp")).toHaveText("不正解");
    for (const g of [dobon, majority, number, vote, lottery]) {
      await expect(card(g.name).locator(".result-stamp")).toHaveCount(0);
    }
    // 多数決は選択肢ごとの人数と、自分の選択肢（名前は出ない。#469）
    const counts = card(majority.name).locator(".majority-counts li");
    await expect(counts).toHaveText([/^犬派あなた.*2 人$/, /^猫派.*1 人$/]);
    await expect(counts.nth(0)).toHaveClass(/mine/);
    await expect(card(majority.name).locator(".majority-counts")).not.toContainText(c.user.name);
    // 数値予想は全員の答えの分布（40〜50）と正解の線、自分の答えの棒（#469）
    const dist = card(number.name).locator(".number-distribution");
    await expect(dist.locator("figcaption")).toHaveText("2 人の答え（40〜50）");
    await expect(dist.locator(".number-distribution-bin.mine")).toHaveCount(1);
    await expect(dist.locator(".number-distribution-correct")).toHaveCount(1);
    await expect(dist).toContainText("正解 42");
    await expect(dist).toContainText("あなた 40");
    await expect(card(number.name).locator(".game-result-rows")).toHaveText(/^正解42あなた40\s*1 位（予想 40）$/);
    // 数値予想は、点数が入った順位ごとの人を並べない（#474）
    await expect(card(number.name).locator(".game-result-awards")).toHaveCount(0);
    const voteRows = card(vote.name).locator(".game-result-rows");
    await expect(voteRows).toContainText(b.user.name);
    await expect(voteRows).toContainText("2 位（1 票）");
    await expect(card(vote.name).locator(".game-result-awards li")).toHaveCount(1);
    await expect(card(vote.name).locator(".game-result-awards")).toContainText("1 位（2 票）");
    await expect(card(vote.name).locator(".game-result-awards")).toContainText(b.user.name);
    for (const name of allNames) {
      await expect(card(name)).not.toContainText(/\+\s*\d|\d+\s*点/);
      await expect(card(name)).not.toContainText("ポイントには数えていません");
    }
  });

  test("P2 イベントの終了の後に終了したゲームには、ポイントに数えていないと出る", async ({ browser }) => {
    // 終了済みの環境で流すと、最後の取り消しで、その環境の終了まで消してしまう
    const { endedAt } = await admin.get("/admin/event");
    test.skip(!!endedAt, "イベントが既に終了している環境では、終了の記録を消さないよう流さない");
    const a = await participant(browser, admin, unique("終了後 結果"));
    const before = await awardInRound(a.user.userId, 10, "E2E の終了前");
    await updateSettings(admin, { gameResultsVisible: true });
    await admin.post("/admin/event/end");
    try {
      const after = await awardInRound(a.user.userId, 10, "E2E の終了後");
      await a.page.goto("/standings");
      const card = (name: string) => a.page.locator(".game-result", { hasText: name });
      await expect(card(after)).toContainText("イベントの終了の後に終了したので、ポイントには数えていません。");
      await expect(card(before)).toBeVisible();
      await expect(card(before)).not.toContainText("ポイントには数えていません");
    } finally {
      // ほかのテストのために、終了したままにしない
      await admin.post("/admin/event/reopen");
    }
  });

  test("P1 開催中のゲームがあるとイベントを終了できない。ホームでの順位・景品の発表は終了する前にオフにでき、終了した後も切り替えられる", async ({
    browser,
  }) => {
    await prepareEventEnd();
    const a = await participant(browser, admin, unique("終了後 発表"));
    await award(a.user.userId, 100, "E2E の発表前");
    const { game } = await admin.post("/admin/games", {
      format: "quiz",
      name: unique("E2E の開催中"),
      choices: [
        { text: "A", points: 10 },
        { text: "B", points: 0 },
      ],
    });
    await admin.post(`/admin/games/${game.gameId}/open`);
    const { page: adm } = await adminPage(browser);
    const rankSwitch = adm.getByRole("switch", { name: "参加者のホーム画面に自分の順位を表示する" });
    const prizeSwitch = adm.getByRole("switch", { name: "参加者のホーム画面に自分の順位の景品" });
    const prizeIds: string[] = [];
    try {
      await adm.goto("/admin/settings");
      // 既定はどちらもオン。終了する前でも切り替えて保存でき、オフにしておくと終了しても出ない（#459）
      for (const s of [rankSwitch, prizeSwitch]) {
        await expect(s).toBeChecked();
        await s.uncheck();
      }
      await saveSettings(adm);
      // 終了は結果発表（Result）の画面で行い、確認には、保存した設定のとおりに出ることが書かれている（#470）
      await adm.goto("/admin/result");
      const end = adm.getByRole("button", { name: "イベントを終了する" });
      await end.click();
      const confirm = adm.locator("dialog[open]");
      await expect(confirm).toContainText("順位・景品は出ません");
      await confirm.getByRole("button", { name: "キャンセル" }).click();

      // 開催中のゲームがあると、終了できず理由が出る
      await end.click();
      await acceptConfirm(adm);
      await expect(adm.locator(".results .error")).toContainText("開催中のゲームがあります");
      expect((await admin.get("/admin/event")).endedAt).toBeUndefined();

      // 下書きに戻すと終了できる
      await admin.post(`/admin/games/${game.gameId}/stop`);
      await endEventOnScreen(adm);
      await adm.goto("/admin/settings");
      await expect(rankSwitch).not.toBeChecked();
      await expect(prizeSwitch).not.toBeChecked();

      // 自分の順位（紐づけを解除した人を除いて上から何番目か）に景品を用意する
      const { ranking }: RankingResponse = await admin.get("/admin/ranking");
      const rank =
        ranking.filter((r) => r.status !== "unbound" && !r.excluded).findIndex((r) => r.userId === a.user.userId) + 1;
      expect(rank).toBeGreaterThan(0);
      // 画像のある景品（管理画面の Prize で画像を付ける）と、画像の無い景品を、その順位に割り当てる
      const withImage = unique("E2E ホームの景品 画像あり");
      const noImage = unique("E2E ホームの景品 画像なし");
      for (const name of [withImage, noImage]) {
        prizeIds.push((await admin.post("/admin/prizes", { name, quantity: 1, positions: [rank] })).prize.prizeId);
      }
      await adm.goto("/admin/prizes");
      const dialog = adm.locator("dialog[open]");
      await adm
        .locator("article.prize-card")
        .filter({ has: adm.getByRole("heading", { name: withImage, exact: true }) })
        .getByRole("button", { name: "編集" })
        .click();
      await dialog
        .locator("input[type=file]")
        .setInputFiles({ name: "prize.jpg", mimeType: "image/jpeg", buffer: await jpeg(adm, "#2980b9") });
      await expect(dialog.getByRole("img", { name: "選んだ画像" })).toBeVisible();
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toHaveCount(0, { timeout: 20_000 });
      await adm.goto("/admin/settings");
      await expect(rankSwitch).not.toBeChecked();

      // オフの間はホームに出ない。参加者はこのままホームを開いておく
      await a.page.goto("/");
      await expect(a.page.locator(".event-ended")).toBeVisible();
      await expect(a.page.locator(".home-standing-card")).toHaveCount(0);

      const card = a.page.locator(".home-standing-card");
      const prizeItem = (name: string) => card.locator(".home-prizes li", { hasText: name });
      /** 幹事が 2 つのスイッチを切り替えて保存し、開いていたホームを開き直す（開き直すと最新の設定で出る） */
      const publish = async (showRank: boolean, showPrize: boolean) => {
        await rankSwitch.setChecked(showRank);
        await prizeSwitch.setChecked(showPrize);
        await saveSettings(adm);
        await a.page.reload();
        await expect(a.page.locator(".event-ended")).toBeVisible();
      };

      // 両方オンにすると、順位と、その順位の景品（画像は読み込まれ、画像の無い景品は箱の絵）が出る
      await publish(true, true);
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`);
      await expect(card).toContainText("あなたの順位");
      const image = prizeItem(withImage).locator("img.prize-image");
      await expect(image).toBeVisible();
      // 画像は画面に近づくまで読み込まれない。ほかのテストの景品が同じ順位に残っていると、画面の外になる（#509）
      await image.scrollIntoViewIfNeeded();
      await expect.poll(() => image.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
      await expect(prizeItem(noImage).locator(".prize-image.placeholder")).toHaveText("🎁");

      // English に切り替えると、順位は序数（1st など）で出る。景品の名前は訳さない
      await a.page.getByRole("group", { name: "Language / 言語" }).getByRole("button", { name: "English" }).click();
      await expect(card.locator(".home-rank-value")).toHaveText(ordinal(rank));
      await expect(card).toContainText("Your rank");
      await expect(prizeItem(withImage)).toBeVisible();
      await a.page.getByRole("group", { name: "Language / 言語" }).getByRole("button", { name: "日本語" }).click();
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`);

      // 順位だけ・景品だけも出せる。どちらもオフにすると出ない
      await publish(true, false);
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`);
      await expect(card.locator(".home-prizes")).toHaveCount(0);
      await publish(false, true);
      await expect(prizeItem(withImage)).toBeVisible();
      await expect(card.locator(".home-rank")).toHaveCount(0);
      await publish(false, false);
      await expect(card).toHaveCount(0);
      await publish(true, true);
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`);

      // 終了を取り消すと出なくなる。設定は変わらずに残る（#459）
      await reopenEventOnScreen(adm);
      await adm.goto("/admin/settings");
      await expect(rankSwitch).toBeChecked();
      await expect(prizeSwitch).toBeChecked();
      await expect(adm.getByRole("button", { name: "保存", exact: true })).toBeDisabled();
      await a.page.goto("/");
      await expect(a.page.locator(".event-ended")).toHaveCount(0);
      await expect(a.page.locator(".home-standing-card")).toHaveCount(0);
    } finally {
      // ほかのテストのために、終了したままにせず、作った景品を消す
      if ((await admin.get("/admin/event")).endedAt) await admin.post("/admin/event/reopen");
      for (const id of prizeIds) await admin.del(`/admin/prizes/${id}`);
    }
  });

  test("P1 ホームを開いたままでも、イベントの終了と順位・景品の発表・取り消しが自動で画面に出る。順位を読めなかったときは取り直す（#435）", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await prepareEventEnd();
    // 終了だけが先に伝わり、後から発表する流れを確かめるので、初めはオフにしておく
    await updateSettings(admin, { homeRankVisible: false, homePrizeVisible: false });
    const a = await participant(browser, admin, unique("自動の発表"));
    await award(a.user.userId, 100, "E2E の自動の発表");
    const { page } = a;
    const { page: adm } = await adminPage(browser);
    const { rank: rankSwitch, prize: prizeSwitch } = homeSwitches(adm);
    const card = page.locator(".home-standing-card");
    const notice = page.locator(".event-ended");
    // 5 秒ごとの確認と、最大 5 秒のばらつきがあるので、長めに待つ
    const auto = { timeout: 30_000 };
    const publish = async (showRank: boolean, showPrize: boolean) => {
      await rankSwitch.setChecked(showRank);
      await prizeSwitch.setChecked(showPrize);
      await saveSettings(adm);
    };
    let prizeId: string | undefined;
    try {
      // 参加者はこの後、一度も読み込み直さない（読み込み直すと消える印を付けておく）
      await page.goto("/");
      await expect(page.locator(".points-value")).toBeVisible();
      await expect(notice).toHaveCount(0);
      await page.evaluate(() => document.body.setAttribute("data-e2e-kept", "1"));

      await endEventOnScreen(adm);
      await expect(notice).toBeVisible(auto);
      await adm.goto("/admin/settings");
      await expect(card).toHaveCount(0);

      const { ranking }: RankingResponse = await admin.get("/admin/ranking");
      const rank =
        ranking.filter((r) => r.status !== "unbound" && !r.excluded).findIndex((r) => r.userId === a.user.userId) + 1;
      expect(rank).toBeGreaterThan(0);
      const prizeName = unique("E2E 自動の発表の景品");
      prizeId = (await admin.post("/admin/prizes", { name: prizeName, quantity: 1, positions: [rank] })).prize.prizeId;

      // 最初の 1 回は読めなかったことにする。取り直して出る
      let failed = 0;
      await page.route(
        "**/api/me/standing",
        (route) => {
          failed++;
          return route.fulfill({ status: 503, json: { error: "unavailable" } });
        },
        { times: 1 },
      );
      await publish(true, true);
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`, auto);
      await expect(card.locator(".home-prizes li", { hasText: prizeName })).toBeVisible();
      expect(failed).toBe(1);

      // オフにすると消え、片方だけ出すこともでき、終了を取り消すとお知らせも消える
      await publish(false, false);
      await expect(card).toHaveCount(0, auto);
      await expect(notice).toBeVisible();
      await publish(false, true);
      await expect(card.locator(".home-prizes li", { hasText: prizeName })).toBeVisible(auto);
      await expect(card.locator(".home-rank")).toHaveCount(0);
      await publish(true, true);
      await expect(card.locator(".home-rank")).toBeVisible(auto);
      await reopenEventOnScreen(adm);
      await expect(notice).toHaveCount(0, auto);
      await expect(card).toHaveCount(0);

      // オンのまま終了すると、幹事がほかに何もしなくても、続けて順位と景品が出る（#459）
      await adm.getByRole("button", { name: "イベントを終了する" }).click();
      await expect(adm.locator("dialog[open]")).toContainText("参加者のホームに自分の順位と景品が出ます");
      await acceptConfirm(adm);
      await expect(adm.getByRole("button", { name: "スキップ" })).toBeVisible();
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`, auto);
      await expect(card.locator(".home-prizes li", { hasText: prizeName })).toBeVisible();
      await expect(page.locator("body")).toHaveAttribute("data-e2e-kept", "1");
    } finally {
      await reopenIfEnded();
      if (prizeId) await admin.del(`/admin/prizes/${prizeId}`);
    }
  });

  test("P1 イベントを終了すると、ホームを開いたままの参加者に結果発表が開き、推移の再生の後に自分の順位と紙吹雪が出る。飛ばす・もう一度見る・閉じるができ、読み込み直しても自動では開かない（#460）", async ({
    browser,
  }) => {
    test.setTimeout(240_000);
    await prepareEventEnd();
    const a = await participant(browser, admin, unique("結果発表"));
    await award(a.user.userId, 100, "E2E の結果発表");
    // 名前を伏せたときに、ほかの人の行を確かめるための相手
    const other = await participant(browser, admin, unique("結果発表 相手"));
    await award(other.user.userId, 50, "E2E の結果発表 相手");
    await updateSettings(admin, { homeRaceVisible: true });
    const { page } = a;
    const dialog = page.locator("dialog.announce-dialog[open]");
    const result = dialog.locator(".announce-result");
    const card = page.locator(".home-standing-card");
    const auto = { timeout: 30_000 };
    let prizeId: string | undefined;
    try {
      await page.goto("/");
      await expect(page.locator(".points-value")).toBeVisible();
      const { ranking }: RankingResponse = await admin.get("/admin/ranking");
      const rank =
        ranking.filter((r) => r.status !== "unbound" && !r.excluded).findIndex((r) => r.userId === a.user.userId) + 1;
      expect(rank).toBeGreaterThan(0);
      const prizeName = unique("E2E 結果発表の景品");
      prizeId = (await admin.post("/admin/prizes", { name: prizeName, quantity: 1, positions: [rank] })).prize.prizeId;

      // 終了すると（発表の設定は既定のオン）、読み込み直さなくても発表が開き、推移の再生が始まる
      await admin.post("/admin/event/end");
      await expect(dialog).toBeVisible(auto);
      await expect(dialog.getByRole("heading", { name: "結果発表" })).toBeVisible();
      const myRow = dialog.locator(".race-row.me");
      await expect(myRow.locator(".race-person")).toHaveText(a.user.name);
      await expect(myRow.locator(".race-you")).toHaveText("あなた");
      // 再生の間は、順位はダイアログにもホームにも出ていない
      await expect(result).toHaveCount(0);
      await expect(card).toHaveCount(0);

      // 飛ばすと、自分の順位と景品が紙吹雪と一緒に出る
      await dialog.getByRole("button", { name: "飛ばす" }).click();
      await expect(result.locator(".announce-rank")).toHaveText(`${rank} 位`);
      await expect(result.locator(".home-prize-name", { hasText: prizeName })).toBeVisible();
      await expect(page.locator(".confetti canvas")).toBeAttached();

      // もう一度見ると、再生し直し、終わると自分から順位が出る
      await dialog.getByRole("button", { name: "もう一度見る" }).click();
      await expect(result).toHaveCount(0);
      await expect(myRow).toBeVisible();
      await expect(result.locator(".announce-rank")).toHaveText(`${rank} 位`, auto);

      // 閉じるとホームに順位と景品が残る
      await dialog.getByRole("button", { name: "閉じる" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`);
      await expect(card.locator(".home-prize-name", { hasText: prizeName })).toBeVisible();

      // 読み込み直しても、自動では開かない
      await page.reload();
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`);
      await expect(dialog).toHaveCount(0);

      // 推移の名前を伏せる設定なら、ほかの人は ??? になり、自分の行は「あなた」と出る
      await updateSettings(admin, { trendHideNames: true });
      await card.getByRole("button", { name: "▶ 結果発表をもう一度見る" }).click();
      await expect(dialog).toBeVisible();
      await expect(myRow.locator(".race-you")).toHaveText("あなた");
      await expect(myRow.locator(".race-person")).toHaveText("???");
      await expect(dialog.locator(".race-row:not(.me)").first().locator(".race-person")).toHaveText("???");
      await expect(dialog).not.toContainText(a.user.name);
      await expect(dialog).not.toContainText(other.user.name);
      await dialog.getByRole("button", { name: "飛ばす" }).click();
      await dialog.getByRole("button", { name: "閉じる" }).click();
      await expect(card.locator(".home-rank-value")).toHaveText(`${rank} 位`);
    } finally {
      await reopenIfEnded();
      if (prizeId) await admin.del(`/admin/prizes/${prizeId}`);
    }
  });

  test("P2 結果発表は、視差効果を減らす端末では再生せずに順位だけを出し、推移を読めなければ順位だけを出す。演出をオフにすると、今までどおりホームに順位だけが出る（#460）", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    await prepareEventEnd();
    const a = await participant(browser, admin, unique("結果発表 控えめ"));
    await award(a.user.userId, 100, "E2E の結果発表 控えめ");
    await updateSettings(admin, { homeRaceVisible: true });
    const { page } = a;
    const dialog = page.locator("dialog.announce-dialog[open]");
    const card = page.locator(".home-standing-card");
    try {
      // 視差効果を減らす端末では、開いたときから最後の並びと順位が出て、再生も紙吹雪も無い
      await page.emulateMedia({ reducedMotion: "reduce" });
      await admin.post("/admin/event/end");
      await page.goto("/");
      const rankText = await dialog.locator(".announce-rank").textContent({ timeout: 30_000 });
      expect(rankText).toMatch(/^\d+ 位$/);
      const myRow = dialog.locator(".race-row.me");
      await expect(myRow.locator(".race-person")).toHaveText(a.user.name);
      // 最後の並びの自分の行の順位が、出した順位と同じ
      await expect(myRow.locator(".race-rank")).toHaveText(rankText!.replace(" 位", ""));
      await expect(dialog.getByRole("button", { name: "飛ばす" })).toHaveCount(0);
      await expect(page.locator(".confetti")).toHaveCount(0);
      await expect(dialog.getByRole("button", { name: "もう一度見る" })).toHaveCount(0);
      await dialog.getByRole("button", { name: "閉じる" }).click();
      await expect(card.locator(".home-rank-value")).toBeVisible();

      // 推移を読めなかったときは、再生を省いて順位を出す
      await page.emulateMedia({ reducedMotion: "no-preference" });
      await page.route("**/api/me/standing/race", (route) => route.fulfill({ status: 503, json: { error: "x" } }), {
        times: 1,
      });
      await card.getByRole("button", { name: "▶ 結果発表をもう一度見る" }).click();
      await expect(dialog.locator(".announce-rank")).toHaveText(/^\d+ 位$/);
      await expect(dialog.locator(".race-row")).toHaveCount(0);
      await dialog.getByRole("button", { name: "閉じる" }).click();

      // 演出をオフにして終了し直すと、発表は開かず、ホームに順位だけが出る。もう一度見るボタンも無い
      await admin.post("/admin/event/reopen");
      await updateSettings(admin, { homeRaceVisible: false });
      await admin.post("/admin/event/end");
      await page.reload();
      await expect(card.locator(".home-rank-value")).toBeVisible();
      await expect(dialog).toHaveCount(0);
      await expect(card.getByRole("button", { name: "▶ 結果発表をもう一度見る" })).toHaveCount(0);
      expect((await page.request.get("/api/me/standing/race")).status()).toBe(404);
    } finally {
      await reopenIfEnded();
    }
  });

  test("P1 ラウンドが開始中だと、English の管理画面でもイベントを終了できない理由が出る。ラウンド（ゲーム）を終了すると終了できる", async ({
    browser,
  }) => {
    await prepareEventEnd();
    const { game } = await admin.post("/admin/games", {
      format: "quiz",
      name: unique("E2E のラウンドの問題"),
      choices: [
        { text: "A", points: 10 },
        { text: "B", points: 0 },
      ],
    });
    const { round } = await admin.post("/admin/rounds", {
      name: unique("E2E の開催中のラウンド"),
      gameIds: [game.gameId],
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    try {
      const { page: adm } = await adminPage(browser);
      await adm.goto("/admin/result");
      await adm
        .getByRole("group", { name: "Language / 言語" })
        .first()
        .getByRole("button", { name: "English" })
        .click();
      const end = adm.getByRole("button", { name: "End the event" });

      // ラウンドで開始している間（中のゲームもラウンドと一緒に開始中になる）は終了できず、理由が出る
      await end.click();
      await acceptConfirm(adm);
      await expect(adm.locator(".results .error")).toContainText("This can’t be done right now.");
      await expect(adm.locator(".results .error")).toContainText("開催中のゲームがあります");
      expect((await admin.get("/admin/event")).endedAt).toBeUndefined();

      // ラウンドを終了する（中のゲームも終了する）と、終了できる
      await admin.post(`/admin/rounds/${round.roundId}/confirm`);
      await end.click();
      await acceptConfirm(adm);
      await adm.getByRole("button", { name: "Skip" }).click();
      await expect(adm.getByRole("button", { name: "Undo end" })).toBeVisible();
      await expect(adm.locator(".results .error")).toHaveCount(0);
      expect((await admin.get("/admin/event")).endedAt).toBeTruthy();
    } finally {
      const current = ((await admin.get("/admin/rounds")).rounds as { roundId: string; status: string }[]).find(
        (r) => r.roundId === round.roundId,
      );
      if (current?.status === "open") await admin.post(`/admin/rounds/${round.roundId}/stop`);
      await reopenIfEnded();
    }
  });

  test("P1 ホームの順位は、紐づけを解除した人を除いて数え、「イベント情報」のランキング・景品と一致し、終了した時点で止まる。端末で切り替えると、その人の順位になる", async ({
    browser,
  }) => {
    await prepareEventEnd();
    // 解除する人（いちばん多い）・上の人・下の人（0 点）。上と下は同じ端末で、後から登録した下が今の参加者
    const gone = await participant(browser, admin, unique("発表 解除"));
    const top = await participant(browser, admin, unique("発表 上"));
    const { page } = top;
    const low = await registerOnSameDevice(page, unique("発表 下"));
    await award(gone.user.userId, 100, "E2E の発表 解除 1");
    await award(gone.user.userId, 100, "E2E の発表 解除 2");
    await award(top.user.userId, 100, "E2E の発表 上");
    await admin.post(`/admin/users/${gone.user.userId}/unbind`);
    await updateSettings(admin, { rankingVisible: true, prizesVisible: true });
    await admin.post("/admin/event/end");
    const prizeIds: string[] = [];
    try {
      // 終了した時点の順位（幹事のランキングは解除した人も並ぶ。順位は解除した人を除いて上から数える）
      const { ranking }: RankingResponse = await admin.get("/admin/ranking");
      const indexOf = (userId: string) => ranking.findIndex((r) => r.userId === userId);
      const bound = ranking.filter((r) => r.status !== "unbound" && !r.excluded);
      const rankOfUser = (userId: string) => bound.findIndex((r) => r.userId === userId) + 1;
      const topRank = rankOfUser(top.user.userId);
      const lowRank = rankOfUser(low.userId);
      expect(indexOf(gone.user.userId)).toBeLessThan(indexOf(top.user.userId));
      expect(topRank).toBeGreaterThan(0);
      expect(topRank).toBeLessThan(indexOf(top.user.userId) + 1);
      // 後で下の人の点を上の人より多くして、順位が止まっていることを確かめるので、下の人が上の人より下にいる
      expect(lowRank).toBeGreaterThan(topRank);

      // 上の人の順位に景品を 1 つ足す（その順位には、ほかの景品もあればそれも出る）
      const prizeName = unique("E2E 発表の景品");
      prizeIds.push(
        (await admin.post("/admin/prizes", { name: prizeName, quantity: 1, positions: [topRank] })).prize.prizeId,
      );
      const prizesAt = async (rank: number) =>
        ((await admin.get("/admin/prizes")).prizes as { name: string; positions: number[] }[])
          .filter((p) => p.positions.includes(rank))
          .map((p) => p.name)
          .sort();
      const topPrizes = await prizesAt(topRank);
      // 下の人（0 点で最後に登録した人）の順位には、ふつう景品が無い（データの入った環境では、既存の景品があることもある）
      const lowPrizes = await prizesAt(lowRank);
      await updateSettings(admin, { homeRankVisible: true, homePrizeVisible: true });

      const card = page.locator(".home-standing-card");
      const homePrizeNames = async () => (await card.locator(".home-prize-name").allTextContents()).sort();

      // 今の参加者（下の人）は、景品の無い順位なら、順位だけが出る
      await page.goto("/");
      await expect(page.locator(".profile .name")).toHaveText(low.name);
      await expect(card.locator(".home-rank-value")).toHaveText(`${lowRank} 位`);
      if (lowPrizes.length === 0) await expect(card.locator(".home-prizes")).toHaveCount(0);
      else await expect.poll(homePrizeNames).toEqual(lowPrizes);

      // 上の人に切り替えると、その人の順位と景品になる
      await switchButton(page, top.user.name).click();
      await expect(page.locator(".profile .name")).toHaveText(top.user.name);
      await expect(card.locator(".home-rank-value")).toHaveText(`${topRank} 位`);
      await expect.poll(homePrizeNames).toEqual(topPrizes);

      // 「イベント情報」のランキングの順位・行の景品と一致する（画面が数える順位と、ホームの API が数える順位）。解除した人は並ばない
      await page.getByRole("link", { name: "イベント情報" }).click();
      await page.getByRole("tab", { name: "ランキング" }).click();
      await expect(rankingRow(page, top.user.name).locator("td").first()).toHaveText(String(topRank));
      await expect(rankingRow(page, low.name).locator("td").first()).toHaveText(String(lowRank));
      await expect(rankingRow(page, gone.user.name)).toHaveCount(0);
      expect(
        (
          await rankingRow(page, top.user.name).locator(".prize-chips li > span:not(.prize-image)").allTextContents()
        ).sort(),
      ).toEqual(topPrizes);
      if (lowPrizes.length === 0) await expect(rankingRow(page, low.name).locator(".prize-chips")).toHaveCount(0);
      else
        expect(
          (
            await rankingRow(page, low.name).locator(".prize-chips li > span:not(.prize-image)").allTextContents()
          ).sort(),
        ).toEqual(lowPrizes);

      // 終了した後に確定したゲームで、下の人の点が上の人より多くなっても、ホームの順位は変わらない（終了した後の点は数えない）
      await award(low.userId, 100, "E2E の発表 終了後 1");
      await award(low.userId, 100, "E2E の発表 終了後 2");
      await page.goto("/");
      await expect(card.locator(".home-rank-value")).toHaveText(`${topRank} 位`);
      await switchButton(page, low.name).click();
      await expect(page.locator(".profile .name")).toHaveText(low.name);
      await expect(card.locator(".home-rank-value")).toHaveText(`${lowRank} 位`);

      // ランキング・景品・ポイントを参加者に見せない設定でも、ホームには出る
      await updateSettings(admin, { rankingVisible: false, prizesVisible: false, showPoints: false });
      await switchButton(page, top.user.name).click();
      await expect(page.locator(".profile .name")).toHaveText(top.user.name);
      await expect(page.getByRole("link", { name: "イベント情報" })).toHaveCount(0);
      await expect(page.locator(".points-value")).toHaveCount(0);
      await expect(card.locator(".home-rank-value")).toHaveText(`${topRank} 位`);
      await expect.poll(homePrizeNames).toEqual(topPrizes);

      // 景品だけを出すと、順位は出ず、景品の無い順位の人にはカードそのものが出ない
      await updateSettings(admin, { homeRankVisible: false });
      await page.reload();
      await expect.poll(homePrizeNames).toEqual(topPrizes);
      await expect(card.locator(".home-rank")).toHaveCount(0);
      // 取得の応答を待ってから確かめる（待たないと、取得の前に「出ない」が通ってしまう）
      const loaded = page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/standing");
      await switchButton(page, low.name).click();
      await expect(page.locator(".profile .name")).toHaveText(low.name);
      await expect(page.locator(".event-ended")).toBeVisible();
      expect(await (await loaded).json()).toEqual({ prizes: lowPrizes.length === 0 ? [] : expect.any(Array) });
      if (lowPrizes.length === 0) await expect(card).toHaveCount(0);
      else await expect.poll(homePrizeNames).toEqual(lowPrizes);
    } finally {
      await reopenIfEnded();
      for (const id of prizeIds) await admin.del(`/admin/prizes/${id}`);
    }
  });

  test("P1 ユーザ管理で幹事（ランキング・景品の対象外）にした人は、参加者のランキングに出ず、景品の順位は次の人から数え、その人のホームには順位・景品が出ない。幹事のランキングには「（幹事）」と出る（#397）", async ({
    browser,
  }) => {
    await prepareEventEnd();
    // 幹事（いちばん多い）と、その下の参加者
    const boss = await participant(browser, admin, unique("幹事 対象外"));
    const a = await participant(browser, admin, unique("幹事 下"));
    for (const i of [1, 2, 3]) await award(boss.user.userId, 100, `E2E の幹事 ${i}`);
    for (const i of [1, 2]) await award(a.user.userId, 100, `E2E の幹事の下 ${i}`);
    const prizeIds: string[] = [];
    try {
      // ユーザ管理の「編集」で、幹事を対象外にする
      const { page: adm } = await adminPage(browser);
      await adm.goto("/admin/users");
      const userRow = adm.locator("tbody tr", { hasText: boss.user.name });
      await userRow.getByRole("button", { name: "編集" }).click();
      const dialog = adm.getByRole("dialog", { name: "ユーザの編集" });
      const excludedSwitch = dialog.getByRole("switch", { name: "ランキング・景品の対象外にする（幹事など）" });
      await expect(excludedSwitch).not.toBeChecked();
      await excludedSwitch.check();
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toHaveCount(0);
      await expect(userRow.locator(".user-excluded")).toHaveText("・幹事");

      // 幹事のランキングには、対象外の人も「（幹事）」と薄い表示で並ぶ
      await adm.goto("/admin/ranking");
      const adminRow = adm.locator(".ranking-table tbody tr", { hasText: boss.user.name });
      await expect(adminRow).toContainText("（幹事）");
      await expect(adminRow).toHaveClass(/dimmed/);

      // 景品は、解除した人と幹事を除いて上から数えた a の順位に用意する
      const { ranking }: RankingResponse = await admin.get("/admin/ranking");
      expect(ranking.find((r) => r.userId === boss.user.userId)?.excluded).toBe(true);
      const counted = ranking.filter((r) => r.status !== "unbound" && !r.excluded);
      const rankA = counted.findIndex((r) => r.userId === a.user.userId) + 1;
      expect(rankA).toBeGreaterThan(0);
      const prizeName = unique("E2E 幹事の次の景品");
      prizeIds.push(
        (await admin.post("/admin/prizes", { name: prizeName, quantity: 1, positions: [rankA] })).prize.prizeId,
      );
      await updateSettings(admin, { rankingVisible: true, prizesVisible: true });
      await admin.post("/admin/event/end");
      await updateSettings(admin, { homeRankVisible: true, homePrizeVisible: true });

      // a のホームには、幹事を飛ばした順位と、その順位の景品が出る
      const card = a.page.locator(".home-standing-card");
      await a.page.goto("/");
      await expect(card.locator(".home-rank-value")).toHaveText(`${rankA} 位`);
      await expect(card.locator(".home-prize-name", { hasText: prizeName })).toBeVisible();

      // 参加者のランキングには、幹事が出ない
      await a.page.getByRole("link", { name: "イベント情報" }).click();
      await a.page.getByRole("tab", { name: "ランキング" }).click();
      await expect(rankingRow(a.page, a.user.name).locator("td").first()).toHaveText(String(rankA));
      await expect(rankingRow(a.page, boss.user.name)).toHaveCount(0);

      // 幹事のホームには、順位・景品が出ない（取得の応答を待ってから確かめる）
      const loaded = boss.page.waitForResponse((r) => new URL(r.url()).pathname === "/api/me/standing");
      await boss.page.goto("/");
      expect(await (await loaded).json()).toEqual({ prizes: [] });
      await expect(boss.page.locator(".event-ended")).toBeVisible();
      await expect(boss.page.locator(".home-standing-card")).toHaveCount(0);
    } finally {
      await reopenIfEnded();
      for (const id of prizeIds) await admin.del(`/admin/prizes/${id}`);
      // ほかのテストの順位に影響しないよう、対象外を外す
      await admin.patch(`/admin/users/${boss.user.userId}`, { excluded: false });
    }
  });

  test("P1 結果発表（Result）の画面でイベントを終了すると、順位の推移の再生に続けて 1〜5 位を発表し、もう一度再生と終了の取り消しができる。ランキングに推移の再生は無く、設定には結果発表への案内が出る（#470）", async ({
    browser,
  }) => {
    // 推移の再生（約 20 秒）を 1 回は最後まで待つので、デプロイした環境でも間に合うよう長めにする
    test.setTimeout(180_000);
    await prepareEventEnd();
    // 発表する人が少なくとも 1 人いるようにする（何位になるかは環境で変わるので、順位はランキングから決める）
    const a = await participant(browser, admin, unique("発表 首位"));
    await award(a.user.userId, 100, "E2E の結果発表");
    const { page: adm } = await adminPage(browser);
    let prizeId: string | undefined;
    try {
      // ランキングには推移の再生が無く、設定には終了のボタンの代わりに結果発表への案内が出る
      await adm.goto("/admin/ranking");
      await expect(adm.locator(".ranking-table")).toBeVisible();
      await expect(adm.getByRole("button", { name: "▶ 推移を再生" })).toHaveCount(0);
      await adm.goto("/admin/settings");
      const endCard = adm.locator(".event-end");
      await expect(endCard.getByRole("link", { name: "結果発表（Result）" })).toBeVisible();
      await expect(endCard.getByRole("button", { name: "イベントを終了する" })).toHaveCount(0);

      // メニューの Result から開くと、終了する前は終了のボタンだけが出る
      await adm.getByRole("navigation").first().getByRole("link", { name: "Result" }).click();
      await expect(adm).toHaveURL(/\/admin\/result$/);
      await expect(adm.getByRole("button", { name: "▶ 推移を再生して発表" })).toHaveCount(0);
      await expect(adm.getByRole("button", { name: "終了を取り消す" })).toHaveCount(0);
      const prizeName = unique("E2E 発表の景品");
      prizeId = (await admin.post("/admin/prizes", { name: prizeName, quantity: 1, positions: [1] })).prize.prizeId;

      // 押すと終了し、推移の再生（約 20 秒）が終わると、そのまま 1〜5 位の発表になる
      await adm.getByRole("button", { name: "イベントを終了する" }).click();
      await expect(adm.locator("dialog[open]")).toContainText("1〜5 位を発表します");
      await acceptConfirm(adm);
      await expect(adm.locator(".race")).toBeVisible();
      await expect(adm.getByRole("button", { name: "スキップ" })).toBeVisible();
      expect((await admin.get("/admin/event")).endedAt).toBeTruthy();
      const top = adm.locator(".results-top-row");
      await expect(top.first()).toBeVisible({ timeout: 40_000 });
      await expect(adm.locator(".race")).toHaveCount(0);
      // 1 位が出ると、クラッカーの紙吹雪が出る（#475）
      await expect(adm.locator(".confetti")).toBeVisible();

      // 順位は景品と同じ数え方（解除した人と幹事を除く）で、上から 5 人。1 位には 1 位の景品が添えられる
      const { ranking }: RankingResponse = await admin.get("/admin/ranking");
      const counted = ranking.filter((r) => r.status !== "unbound" && !r.excluded).slice(0, 5);
      await expect(top).toHaveCount(counted.length);
      await expect(top.locator(".results-top-rank")).toHaveText(counted.map((_, i) => `${i + 1} 位`));
      for (const [i, r] of counted.entries()) await expect(top.nth(i)).toContainText(r.name);
      await expect(top.first().locator(".prize-chips")).toContainText(prizeName);

      // もう一度再生でき、途中でスキップすると発表に進む
      await adm.getByRole("button", { name: "▶ もう一度再生" }).click();
      await expect(adm.locator(".race")).toBeVisible();
      await adm.getByRole("button", { name: "スキップ" }).click();
      await expect(top.first()).toContainText(counted[0]!.name);

      // 開き直すと、発表のやり直しと終了の取り消しが出る。取り消すと終了のボタンに戻る
      await adm.reload();
      const replay = adm.getByRole("button", { name: "▶ 推移を再生して発表" });
      await expect(replay).toBeVisible();
      await expect(top).toHaveCount(0);

      // Ranking・Trend の開始時刻を引き継ぐ（#475）。まだ誰にも点が入っていない明日の 0:00 にすると、
      // その時刻からのポイント（全員 0）で出し、景品は全期間の順位で渡すので添えない
      const d = new Date(Date.now() + 24 * 60 * 60_000);
      const pad = (n: number) => String(n).padStart(2, "0");
      await updateSettings(admin, {
        scheduleDate: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`,
        rankingFromTime: "00:00",
      });
      await replay.click();
      const note = adm.locator(".ranking-from-note");
      await expect(note).toContainText(`${d.getMonth() + 1}/${d.getDate()} 0:00 からのポイントで出しています。`);
      // 開始時刻がイベントの終了より後なので、再生する間が無く、すぐ発表になる
      await expect(top.first()).toBeVisible();
      await expect(note).toContainText("景品は全期間の順位で渡すので");
      await expect(top.first().locator(".results-top-points")).toHaveText("0 pt");
      await expect(adm.locator(".results-top .prize-chips")).toHaveCount(0);
      await reopenEventOnScreen(adm);
      expect((await admin.get("/admin/event")).endedAt).toBeUndefined();
    } finally {
      await reopenIfEnded();
      if (prizeId) await admin.del(`/admin/prizes/${prizeId}`);
    }
  });

  test("P2 終了の前にオンになっていてもホームには出ず、オフにできる。スイッチは保存するまで効かず、取り消してもう一度終了すると、保存した設定のとおりに出る", async ({
    browser,
  }) => {
    await prepareEventEnd();
    const a = await participant(browser, admin, unique("発表 保存"));
    await award(a.user.userId, 10, "E2E の発表 保存");
    await updateSettings(admin, { homeRankVisible: true, homePrizeVisible: true });
    const { page: adm } = await adminPage(browser);
    const { rank: rankSwitch, prize: prizeSwitch } = homeSwitches(adm);
    const card = a.page.locator(".home-standing-card");
    try {
      // 終了していないのでホームには出ない
      await a.page.goto("/");
      await expect(a.page.locator(".profile .name")).toHaveText(a.user.name);
      await expect(a.page.locator(".event-ended")).toHaveCount(0);
      await expect(card).toHaveCount(0);
      await expectNoStanding(a.page);

      // 終了する前に、どちらもオフにして保存する
      await adm.goto("/admin/settings");
      await expect(rankSwitch).toBeChecked();
      await expect(prizeSwitch).toBeChecked();
      await rankSwitch.uncheck();
      await prizeSwitch.uncheck();
      await saveSettings(adm);
      expect((await admin.get("/admin/settings")).settings).toMatchObject({
        homeRankVisible: false,
        homePrizeVisible: false,
      });

      // 終了してスイッチをオンにしても、保存するまでは参加者のホームに出ない
      await endEventOnScreen(adm);
      await adm.goto("/admin/settings");
      await rankSwitch.check();
      await a.page.reload();
      await expect(a.page.locator(".event-ended")).toBeVisible();
      await expect(card).toHaveCount(0);
      await expectNoStanding(a.page);
      await saveSettings(adm);
      await a.page.reload();
      await expect(card.locator(".home-rank-value")).toBeVisible();

      // 取り消してから、もう一度終了すると、保存した設定（順位だけオン）のとおりに出る（#459）
      await reopenEventOnScreen(adm);
      await endEventOnScreen(adm);
      await adm.goto("/admin/settings");
      await expect(rankSwitch).toBeChecked();
      await expect(prizeSwitch).not.toBeChecked();
      await a.page.reload();
      await expect(card.locator(".home-rank-value")).toBeVisible();
      await expect(card.locator(".home-prizes")).toHaveCount(0);
    } finally {
      await reopenIfEnded();
    }
  });
});

test.describe("ポイントの設定", () => {
  test("P1 ポイントの点数を変えると、全員のポイントが計算し直され、ホーム・ランキング・幹事のユーザ一覧で一致する", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("再計算 写真"));
    await publishPhoto(a.page);
    await expect.poll(() => homePoints(a.page), { timeout: 20_000 }).toBe(1);

    // 管理画面の Setting で、写真 1 枚のポイントを 1 から 5 に変える（これまでの分も変わる）
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/settings");
    await adm.getByRole("textbox", { name: /^写真 1 枚が公開されたときのポイント/ }).fill("5");
    await saveSettings(adm);

    expect(await homePoints(a.page)).toBe(5);
    await updateSettings(admin, { rankingVisible: true });
    await a.page.goto("/standings");
    await expect(rankingRow(a.page, a.user.name).locator("td.num strong")).toHaveText("5");
    await adm.goto("/admin/users");
    await expect(adm.locator("tbody tr", { hasText: a.user.name }).locator("td.num strong").first()).toHaveText("5");
  });

  test("P1 ポイント・ゲームの点数を伏せると参加者のホームに出なくなり、幹事のユーザ一覧には出る", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("伏せ ホーム"));
    const gameName = await award(a.user.userId, 30);
    const { page } = a;
    const stat = (label: string) => page.locator(".stats div", { has: page.getByText(label, { exact: true }) });
    const me = async () => (await (await page.request.get("/api/me")).json()).user;
    await page.goto("/");
    await expect(page.locator(".points-value")).toHaveText("30");
    await expect(stat("ゲームの点数").locator("dd")).toHaveText("30");
    await expect(page.locator(".game-awards li", { hasText: gameName })).toContainText("+30");

    // ポイントを伏せる（管理画面の Setting で）：合計・お気に入りに選ばれた数が出ない。ゲームの点数は出る
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/settings");
    await adm.getByRole("switch", { name: /^参加者のホーム画面にポイントを表示する/ }).uncheck();
    await saveSettings(adm);
    await page.reload();
    await expect(stat("ゲームの点数").locator("dd")).toHaveText("30");
    await expect(page.locator(".points-value")).toHaveCount(0);
    await expect(stat("お気に入りに選ばれた")).toHaveCount(0);
    expect((await me()).points).toBeUndefined();

    // ゲームの点数も伏せる：ゲームの点数と、点数が入ったものも出ない
    await adm.getByRole("switch", { name: /^参加者のホーム画面にゲームの点数を表示する/ }).uncheck();
    await saveSettings(adm);
    await page.reload();
    await expect(stat("公開中の写真")).toBeVisible();
    await expect(stat("ゲームの点数")).toHaveCount(0);
    await expect(page.locator(".game-awards")).toHaveCount(0);
    expect((await me()).gamePoints).toBeUndefined();

    // 幹事には見える
    await adm.goto("/admin/users");
    await expect(adm.locator("tbody tr", { hasText: a.user.name }).locator("td.num strong").first()).toHaveText("30");
  });

  test("P2 同じポイントのときの順位の優先順を並べ替えると、同点の人の順位が変わる", async ({ browser }) => {
    // 先に登録した人はゲームで 10 点、後から登録した人は写真 1 枚で 10 点（同じポイント）
    const first = await participant(browser, admin, unique("同点 先"));
    const second = await participant(browser, admin, unique("同点 後"));
    await updateSettings(admin, { uploadPoints: 10, rankingVisible: true });
    await award(first.user.userId, 10);
    await publishPhoto(second.page);
    await expect.poll(() => homePoints(second.page), { timeout: 20_000 }).toBe(10);
    const { page } = first;

    // 既定は写真のアップロードを先に比べるので、写真の人が上
    await page.goto("/standings");
    expect(await rankOf(page, second.user.name)).toBeLessThan(await rankOf(page, first.user.name));

    // 管理画面の Setting で、ゲームをいちばん上にする
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/settings");
    const up = adm.getByRole("button", { name: "ゲームを上へ" });
    while (await up.isEnabled()) await up.click();
    await expect(adm.locator(".sortable-label").first()).toHaveText("1. ゲーム");
    await saveSettings(adm);

    await page.reload();
    expect(await rankOf(page, first.user.name)).toBeLessThan(await rankOf(page, second.user.name));
  });

  test("P1 写真の公開方法・お気に入り・ポイント・参加者への公開の設定は、画面で変えて保存すると、その項目だけが変わって残る（#433）", async ({
    browser,
  }) => {
    const before = (await admin.get("/admin/settings")).settings;
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/settings");
    const post = adm.getByRole("radio", { name: /^アップロードと同時に公開/ });
    const numbers = [
      [adm.getByLabel(/^お気に入りに 1 回選ばれたときのポイント/), "4"],
      [adm.getByLabel(/^お気に入りを 1 枚選んだときのポイント/), "3"],
      [adm.getByLabel(/^1 人が選べるお気に入りの数/), "7"],
    ] as const;
    const option = (name: string) =>
      adm.locator("fieldset.publish-option", { has: adm.getByRole("switch", { name: `参加者に${name}を見せる` }) });
    /** オンにするスイッチ（伏せるスイッチは、見せるスイッチをオンにすると押せる） */
    const on = [
      ...["ランキング", "ポイントの推移（トレンド）"].flatMap((name) => [
        option(name).getByRole("switch", { name: /^参加者に/ }),
        option(name).getByRole("switch", { name: /^名前を伏せる/ }),
        option(name).getByRole("switch", { name: /^ポイントを伏せる/ }),
      ]),
      ...["景品", "スケジュール", "ゲームの結果"].map((name) => option(name).getByRole("switch")),
    ];
    const accept = adm.getByRole("switch", { name: /^お気に入りの選択を受け付ける/ });

    await expect(option("ランキング").getByRole("switch", { name: /^名前を伏せる/ })).toBeDisabled();
    await post.check();
    for (const [field, value] of numbers) await field.fill(value);
    for (const s of on) await s.check();
    await accept.uncheck();
    await saveSettings(adm);

    // サーバに残ったのは、変えた項目だけ
    expect((await admin.get("/admin/settings")).settings).toEqual({
      ...before,
      moderation: "post",
      favoritePoints: 4,
      favoriteGivenPoints: 3,
      favoriteLimit: 7,
      favoritesEnabled: false,
      rankingVisible: true,
      rankingHideNames: true,
      rankingHidePoints: true,
      trendVisible: true,
      trendHideNames: true,
      trendHidePoints: true,
      prizesVisible: true,
      scheduleVisible: true,
      gameResultsVisible: true,
    });
    // 開き直しても、変えたとおりに出る
    await adm.reload();
    await expect(post).toBeChecked();
    for (const [field, value] of numbers) await expect(field).toHaveValue(value);
    for (const s of on) await expect(s).toBeChecked();
    await expect(accept).not.toBeChecked();
  });

  test("P2 管理画面の上部に「更新」は無く、ブラウザで読み込み直すと、ログインしたまま、ほかで足されたユーザ・ゲーム・景品が出る（#433・#437）", async ({
    browser,
  }) => {
    const { page: adm } = await adminPage(browser);
    const header = adm.locator(".admin-header");
    /** 開いた画面に無いものを足してから読み込み直すと、同じ画面に出る */
    const appears = async (path: string, name: string, add: () => Promise<unknown>) => {
      await adm.goto(path);
      await adm.waitForLoadState("networkidle");
      await expect(header.getByRole("button", { name: "ログアウト" })).toBeVisible();
      await expect(header.getByRole("button", { name: /更新|Refresh/ })).toHaveCount(0);
      // 足す前に確かめる（Game は開いた少し後にもう一度読むので、足した後では出ることがある）
      const added = adm.locator("main, section").first().getByText(name);
      await expect(added).toHaveCount(0);
      await add();
      await adm.reload();
      await expect(adm).toHaveURL(new RegExp(`${path}$`));
      await expect(added.first()).toBeVisible();
    };
    const user = unique("再読込 一郎").normalize("NFKC");
    await appears("/admin/users", user, () => participant(browser, admin, user));
    const game = unique("再読込で出るゲーム").normalize("NFKC");
    await appears("/admin/games", game, () => admin.post("/admin/games", { format: "quiz", name: game }));
    const prize = unique("再読込で出る景品").normalize("NFKC");
    await appears("/admin/prizes", prize, () =>
      admin.post("/admin/prizes", { name: prize, quantity: 1, positions: [] }),
    );
  });

  test("P2 同じポイントのときの優先順は「⋮⋮」のドラッグでも並べ替えられ、途中で Esc を押すと元のまま（#433）", async ({
    browser,
  }) => {
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/settings");
    const list = adm.locator(".sortable-list li");
    const order = adm.locator(".sortable-label");
    const initial = [
      "1. 写真のアップロード",
      "2. お気に入りを選んだ",
      "3. お気に入りに選ばれた",
      "4. ゲーム",
      "5. 登録順",
    ];
    await expect(order).toHaveText(initial);

    /** i 行目の「⋮⋮」をつかみ、to 行目の真ん中まで動かす（離さない） */
    const grab = async (i: number, to: number) => {
      await list.nth(i).evaluate((el) => el.scrollIntoView({ block: "center" }));
      const from = (await list.nth(i).locator(".drag-handle").boundingBox())!;
      const target = (await list.nth(to).boundingBox())!;
      const x = from.x + from.width / 2;
      await adm.mouse.move(x, from.y + from.height / 2);
      await adm.mouse.down();
      await adm.mouse.move(x, target.y + target.height / 2, { steps: 8 });
      await expect(list.nth(i)).toHaveClass(/dragging/);
    };

    await grab(3, 0);
    await adm.keyboard.press("Escape");
    await expect(list.nth(3)).not.toHaveClass(/dragging/);
    await adm.mouse.up();
    await expect(order).toHaveText(initial);

    // 4 番目の「ゲーム」をいちばん上へ動かし、続けて 2 番目を 1 つ下へ動かす
    await grab(3, 0);
    await adm.mouse.up();
    await expect(order.first()).toHaveText("1. ゲーム");
    await grab(1, 2);
    await adm.mouse.up();
    const moved = [
      "1. ゲーム",
      "2. お気に入りを選んだ",
      "3. 写真のアップロード",
      "4. お気に入りに選ばれた",
      "5. 登録順",
    ];
    await expect(order).toHaveText(moved);
    await saveSettings(adm);
    await adm.reload();
    await expect(order).toHaveText(moved);
  });

  test("P2 ユーザ管理で列を選ぶと、ポイントの内訳（写真・お気に入り・ゲーム）が出て、選んだ列はこのブラウザに残る（#433）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("内訳 一郎"));
    const b = await participant(browser, admin, unique("内訳 二郎"));
    await award(a.user.userId, 30);
    const photoId = await postPhoto(a.page);
    await postPhoto(a.page);
    await admin.post(`/admin/photos/${photoId}/approve`);
    expect((await b.page.request.put(`/api/photos/${photoId}/favorite`, { data: {} })).ok()).toBe(true);

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/users");
    const headers = adm.locator("thead th.num");
    const values = (name: string) => adm.locator("tbody tr", { hasText: name }).locator("td.num");
    await expect(adm.locator("tbody tr", { hasText: a.user.name })).toBeVisible();
    await expect(headers).toHaveText(["ポイント"]);
    const show = adm.getByRole("group", { name: "表示" });
    const columns = ["アップロード", "公開", "選ばれた", "選んだ", "ゲーム点"];
    for (const column of columns) await show.getByRole("button", { name: column, exact: true }).click();
    await expect(headers).toHaveText(["ポイント", ...columns]);
    await expect(values(a.user.name)).toHaveText([/^\d+$/, "2", "1", "1", "0", "30"]);
    await expect(values(b.user.name)).toHaveText([/^\d+$/, "0", "0", "0", "1", "0"]);

    // 押し直すと隠れ、開き直しても選んだ列のまま
    await show.getByRole("button", { name: "公開", exact: true }).click();
    await adm.reload();
    await expect(headers).toHaveText(["ポイント", "アップロード", "選ばれた", "選んだ", "ゲーム点"]);
  });
});

test.describe("景品", () => {
  test("P2 渡す順位の数が数量を超えると、理由が出て保存できず、数量を増やすと保存できる（#433）", async ({
    browser,
  }) => {
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/prizes");
    await adm.getByRole("button", { name: "景品を登録" }).click();
    const dialog = adm.locator("dialog[open]");
    const name = unique("E2E 数量を超える景品");
    await dialog.getByLabel("名前").fill(name);
    await dialog.getByLabel(/^渡す順位/).fill("901-903");
    await expect(dialog.locator(".error")).toHaveText("割り当てた順位（3 個）が数量（1）を超えています。");
    await expect(dialog).toContainText("割り当て 3 / 数量 1");
    await expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled();
    await dialog.getByLabel(/^数量/).fill("3");
    await expect(dialog.locator(".error")).toHaveCount(0);
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    const { prizes } = await admin.get("/admin/prizes");
    const prize = prizes.find((p: { name: string }) => p.name === name.normalize("NFKC"));
    expect([prize?.quantity, prize?.positions]).toEqual([3, [901, 902, 903]]);
    await admin.del(`/admin/prizes/${prize.prizeId}`);
  });

  test("P1 景品の名前・説明・幹事メモ・画像を変え、画像を外し、削除できる。参加者には上位の景品から並び（説明も出るが幹事メモは出ない）、順位の無い景品は出ない", async ({
    browser,
  }) => {
    const firstName = unique("E2E 1 位の景品");
    const renamed = unique("E2E 1 位の特賞");
    const secondName = unique("E2E 2 位の景品");
    const unassigned = unique("E2E 割り当てなし");
    // 作る順は 2 位の景品を先にする（参加者の画面の並びが、作った順でないことを確かめる）
    await admin.post("/admin/prizes", { name: secondName, quantity: 1, positions: [2] });
    const { prize } = await admin.post("/admin/prizes", { name: firstName, quantity: 1, positions: [1] });
    await admin.post("/admin/prizes", { name: unassigned, quantity: 1, positions: [] });
    const imageOf = async () =>
      ((await admin.get("/admin/prizes")).prizes as { prizeId: string; imageId?: string }[]).find(
        (p) => p.prizeId === prize.prizeId,
      )?.imageId;

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/prizes");
    const card = (name: string) =>
      adm.locator("article.prize-card").filter({ has: adm.getByRole("heading", { name, exact: true }) });
    const dialog = adm.locator("dialog[open]");
    const edit = async (name: string) => {
      await card(name).getByRole("button", { name: "編集" }).click();
      await expect(dialog).toBeVisible();
    };
    const save = async () => {
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    };

    // 名前を変え、説明（改行を含む）・幹事メモと画像を付ける
    const description = "55 型のテレビ\n後日配送します";
    const adminNote = "倉庫の棚 B\n当日 10 時に搬入";
    await edit(firstName);
    await expect(dialog.locator(".prize-image.placeholder")).toHaveText("🎁");
    await dialog.getByLabel("名前").fill(renamed);
    await dialog.getByLabel("説明（任意）").fill(description);
    await dialog.getByLabel(/^幹事メモ/).fill(adminNote);
    await dialog
      .locator("input[type=file]")
      .setInputFiles({ name: "first.jpg", mimeType: "image/jpeg", buffer: await jpeg(adm, "#2980b9") });
    await expect(dialog.getByRole("img", { name: "選んだ画像" })).toBeVisible();
    await save();
    await expect(card(renamed).locator("img.prize-image")).toBeVisible();
    await expect(card(renamed).locator(".prize-description")).toHaveText(description);
    await expect(card(secondName).locator(".prize-description")).toHaveCount(0);
    // 幹事メモは、管理画面のカードに見出し付きで出る。メモの無い景品には出ない
    await expect(card(renamed).locator(".prize-admin-note")).toHaveText(`幹事メモ${adminNote}`);
    await expect(card(secondName).locator(".prize-admin-note")).toHaveCount(0);
    await expect(card(firstName)).toHaveCount(0);
    const firstImage = await imageOf();
    expect(firstImage).toBeTruthy();

    // 画像を差し替える
    await edit(renamed);
    await dialog
      .locator("input[type=file]")
      .setInputFiles({ name: "second.jpg", mimeType: "image/jpeg", buffer: await jpeg(adm, "#8e44ad") });
    await save();
    await expect.poll(imageOf).not.toBe(firstImage);
    expect(await imageOf()).toBeTruthy();

    // 画像を外すと、箱の絵になる
    await edit(renamed);
    await dialog.getByRole("button", { name: "画像を外す" }).click();
    await save();
    await expect.poll(imageOf).toBeUndefined();
    await expect(card(renamed).locator(".prize-image.placeholder")).toHaveText("🎁");
    await expect(card(renamed).locator("img")).toHaveCount(0);
    await expect(card(unassigned)).toContainText("順位に割り当てていません");

    // 参加者には上位の景品から並び、順位の無い景品は出ない。画像の無い景品は箱の絵
    await updateSettings(admin, { prizesVisible: true });
    const a = await participant(browser, admin, "景品 見る");
    await a.page.goto("/standings");
    const items = a.page.locator(".prize-list-item");
    await expect(items.filter({ hasText: renamed })).toBeVisible();
    const names = await a.page.locator(".prize-list-item h3").allTextContents();
    expect(names.indexOf(renamed)).toBeGreaterThanOrEqual(0);
    expect(names.indexOf(renamed)).toBeLessThan(names.indexOf(secondName));
    expect(names).not.toContain(unassigned);
    await expect(items.filter({ hasText: renamed }).locator(".prize-image.placeholder")).toHaveText("🎁");
    // 説明は書いたとおりに改行して出る。説明の無い景品には出ない
    await expect(items.filter({ hasText: renamed }).locator(".prize-description")).toHaveText(description);
    await expect(items.filter({ hasText: secondName }).locator(".prize-description")).toHaveCount(0);
    // 幹事メモは参加者の画面にも、参加者の API の応答にも出ない
    await expect(a.page.locator("main")).not.toContainText("倉庫の棚 B");
    const res = await a.page.request.get("/api/prizes");
    expect(await res.text()).not.toContain("倉庫の棚 B");

    // 削除すると、管理画面からも参加者の画面からも消える
    await card(secondName).getByRole("button", { name: "削除" }).click();
    await acceptConfirm(adm);
    await expect(card(secondName)).toHaveCount(0);
    await a.page.reload();
    await expect(items.filter({ hasText: renamed })).toBeVisible();
    await expect(items.filter({ hasText: secondName })).toHaveCount(0);
  });

  test("P2 タイトルの行の「景品を登録」の左に、景品の種類の数・数量の合計・割り当て済みの合計・残りが出て、登録・編集・削除ですぐ変わり、スクロールしても見える（#378・#389）", async ({
    browser,
  }) => {
    const name = unique("合計を見る景品");
    await admin.post("/admin/prizes", { name, quantity: 3, positions: [1] });

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/prizes");
    const line = adm.locator(".title-bar .title-actions .prize-totals");
    // 環境にほかの景品があっても確かめられるよう、期待する合計は API の一覧から数える。develop の一覧（DynamoDB の GSI）は
    // 保存・削除の直後に古い内容を返すことがあるので、一覧の読み直しごと待ち直す。景品が無ければ、合計の代わりに
    // 「まだ景品がありません。」が出る
    const expectTotals = () =>
      expect(async () => {
        const prizes = (await admin.get("/admin/prizes")).prizes as { quantity: number; positions: number[] }[];
        if (prizes.length === 0) {
          await expect(line).toHaveCount(0, { timeout: 1_000 });
          await expect(adm.getByText("まだ景品がありません。")).toBeVisible({ timeout: 1_000 });
          return;
        }
        const quantity = prizes.reduce((sum, p) => sum + p.quantity, 0);
        const assigned = prizes.reduce((sum, p) => sum + p.positions.length, 0);
        const left = quantity - assigned;
        await expect(line).toHaveText(
          `景品 ${prizes.length} 種類・数量 ${quantity} 個のうち ${assigned} 個を割り当て済み${left > 0 ? `（残り ${left}）` : "（残りなし）"}`,
          { timeout: 1_000 },
        );
      }).toPass({ timeout: 15_000 });
    await expectTotals();
    await expect(line.locator(".prize-totals-left")).toBeVisible();
    // 「景品を登録」の左に出る
    const add = adm.getByRole("button", { name: "景品を登録" });
    expect((await line.boundingBox())!.x).toBeLessThan((await add.boundingBox())!.x);
    // 画面を低くして一覧の下までスクロールしても、合計はタイトルの行と一緒に見えている
    // （スクロールする前の合計の下の端より下までスクロールし、そこでも合計がタイトルの行の中に全部見えていること）
    await adm.setViewportSize({ width: 1280, height: 420 });
    const bottomBefore = await line.evaluate((el) => el.getBoundingClientRect().bottom + window.scrollY);
    await adm.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
    await expect.poll(() => adm.evaluate(() => window.scrollY)).toBeGreaterThan(bottomBefore);
    const bar = (await adm.locator(".title-bar").boundingBox())!;
    const box = (await line.boundingBox())!;
    expect(box.y).toBeGreaterThanOrEqual(bar.y);
    expect(box.y + box.height).toBeLessThanOrEqual(bar.y + bar.height);
    await expect(line).toBeInViewport({ ratio: 1 });
    await adm.setViewportSize({ width: 1280, height: 720 });

    // 編集で割り当てを増やすと、合計がすぐ変わる
    const card = adm.locator("article.prize-card").filter({ has: adm.getByRole("heading", { name, exact: true }) });
    const dialog = adm.locator("dialog[open]");
    await card.getByRole("button", { name: "編集" }).click();
    await dialog.getByLabel(/^渡す順位/).fill("1-3");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    await expect(card).toContainText("数量 3・割り当て 3");
    await expectTotals();

    // 削除しても、すぐ変わる
    await card.getByRole("button", { name: "削除" }).click();
    await acceptConfirm(adm);
    await expect(card).toHaveCount(0);
    await expectTotals();
  });

  test("P2 景品の一覧を「未割り当てあり」で絞り込むと、割り当てが残っている景品だけが出て、全部割り当てると消える（#411）", async ({
    browser,
  }) => {
    const none = unique("割り当てなし");
    const some = unique("一部だけ割り当て");
    const full = unique("全部割り当て");
    const added = unique("絞り込み中に登録");
    await admin.post("/admin/prizes", { name: none, quantity: 2, positions: [] });
    await admin.post("/admin/prizes", { name: some, quantity: 3, positions: [1] });
    await admin.post("/admin/prizes", { name: full, quantity: 1, positions: [2] });

    const { page: adm } = await adminPage(browser);
    const card = (name: string) =>
      adm.locator("article.prize-card").filter({ has: adm.getByRole("heading", { name, exact: true }) });
    const filter = adm.getByRole("button", { name: /^未割り当てあり/ });
    const count = async () => Number((await filter.textContent())!.match(/（(\d+)）/)![1]);
    const totals = adm.locator(".prize-totals");
    const rows = adm.locator(".prize-table tbody tr");
    const dialog = adm.locator("dialog[open]");
    const save = async () => {
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    };

    // 初めは全部出る。develop の一覧（DynamoDB の GSI）は作った直後に古い内容を返すことがあるので、そろうまで開き直す
    await expect(async () => {
      await adm.goto("/admin/prizes");
      for (const name of [none, some, full]) await expect(card(name)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await expect(filter).toHaveAttribute("aria-pressed", "false");
    const before = await count();
    const totalsBefore = (await totals.textContent())!;
    const rowsBefore = await rows.allTextContents();

    // 絞り込むと、全部割り当てた景品だけが消える。合計と「順位ごとの景品」の表は変わらない
    await filter.click();
    await expect(filter).toHaveAttribute("aria-pressed", "true");
    await expect(card(full)).toHaveCount(0);
    await expect(card(none)).toBeVisible();
    await expect(card(some)).toBeVisible();
    await expect(adm.locator("article.prize-card")).toHaveCount(before);
    await expect(totals).toHaveText(totalsBefore);
    await expect(rows).toHaveText(rowsBefore);

    // 絞り込んだまま残りを全部割り当てると、一覧から消えて件数が減る
    await card(some).getByRole("button", { name: "編集" }).click();
    await dialog.getByLabel(/^渡す順位/).fill("1-3");
    await save();
    await expect(card(some)).toHaveCount(0);
    await expect(card(none)).toBeVisible();
    await expect.poll(count).toBe(before - 1);

    // もう一度押すと全部に戻る
    await filter.click();
    for (const name of [none, some, full]) await expect(card(name)).toBeVisible();

    // 絞り込み中に、全部割り当てた景品を新しく登録すると、絞り込みが外れて見える
    await filter.click();
    await expect(card(full)).toHaveCount(0);
    await adm.getByRole("button", { name: "景品を登録" }).click();
    await dialog.getByLabel("名前").fill(added);
    await dialog.getByLabel(/^渡す順位/).fill("4");
    await save();
    await expect(filter).toHaveAttribute("aria-pressed", "false");
    await expect(card(added)).toBeVisible();

    // 絞り込みは覚えない。当てはまる景品が無いときは、その旨を出す
    // （環境にあるほかの景品を触らないよう、一覧の応答から、割り当てが残っている景品を除いて確かめる）
    await filter.click();
    await adm.route("**/api/admin/prizes", async (route) => {
      if (route.request().method() !== "GET") return route.fallback();
      const response = await route.fetch();
      const { prizes } = (await response.json()) as { prizes: { quantity: number; positions: number[] }[] };
      await route.fulfill({ response, json: { prizes: prizes.filter((p) => p.positions.length === p.quantity) } });
    });
    await adm.reload();
    await expect(filter).toHaveText("未割り当てあり（0）");
    await expect(filter).toHaveAttribute("aria-pressed", "false");
    await expect(card(full)).toBeVisible();
    await filter.click();
    await expect(adm.getByText("すべて割り当て済みです。")).toBeVisible();
    await expect(adm.locator("article.prize-card")).toHaveCount(0);
  });

  test("P2 「順位ごとの景品」の表に説明と幹事メモが出て、そこから編集すると、その景品のすべての順位と一覧に反映される（#415）", async ({
    browser,
  }) => {
    const shared = unique("E2E 順位の表で編集");
    const other = unique("E2E 同じ順位の別の景品");
    const renamed = unique("E2E 順位の表で変えた");
    const description = "説明の 1 行目\n2 行目";
    const adminNote = "メモの 1 行目\n2 行目";
    // ほかの景品と重ならないよう、下の方の順位を使う。どちらも全部割り当てる
    await admin.post("/admin/prizes", { name: other, quantity: 1, positions: [91] });
    await admin.post("/admin/prizes", { name: shared, description, adminNote, quantity: 2, positions: [91, 92] });

    const { page: adm } = await adminPage(browser);
    const dialog = adm.locator("dialog[open]");
    const card = (name: string) =>
      adm.locator("article.prize-card").filter({ has: adm.getByRole("heading", { name, exact: true }) });
    /** 表の、その順位のその景品 */
    const entry = (position: number, name: string) =>
      adm
        .locator(".prize-table tbody tr")
        .filter({ has: adm.getByRole("cell", { name: String(position), exact: true }) })
        .getByRole("listitem")
        .filter({ hasText: name });

    // develop の一覧（DynamoDB の GSI）は作った直後に古い内容を返すことがあるので、そろうまで開き直す
    await expect(async () => {
      await adm.goto("/admin/prizes");
      for (const name of [shared, other]) await expect(entry(91, name)).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });

    // 割り当てたどの順位にも、書いたとおりの改行で出る。無い景品には出ない
    const shownText = (target: Locator) =>
      // biome-ignore lint/performance/useDomNodeTextContent: 改行は CSS で決まるので、画面に出た文字を見る（toHaveText は改行と空白を区別しない）
      target.innerText();
    for (const position of [91, 92]) {
      expect(await shownText(entry(position, shared).locator(".prize-description"))).toBe(description);
      expect(await shownText(entry(position, shared).locator(".prize-admin-note"))).toBe(`幹事メモ\n${adminNote}`);
    }
    await expect(entry(91, other).locator(".prize-description, .prize-admin-note")).toHaveCount(0);

    // 絞り込みで一覧に出ていない景品も、表から編集できる。同じ順位に複数あっても、押した景品が開く
    const filter = adm.getByRole("button", { name: /^未割り当てあり/ });
    await filter.click();
    await expect(card(shared)).toHaveCount(0);
    await entry(91, shared)
      .getByRole("button", { name: `${shared}を編集` })
      .click();
    await expect(dialog.getByLabel("名前")).toHaveValue(shared);
    await dialog.getByLabel("名前").fill(renamed);
    await dialog.getByLabel(/^幹事メモ/).fill("変えたメモ");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });

    // その景品のすべての順位と、一覧に反映される。ほかの景品は変わらない
    for (const position of [91, 92]) {
      await expect(entry(position, renamed).locator(".prize-admin-note")).toHaveText("幹事メモ変えたメモ");
      await expect(entry(position, shared)).toHaveCount(0);
    }
    await expect(entry(91, other)).toBeVisible();
    await filter.click();
    await expect(card(renamed).locator(".prize-admin-note")).toHaveText("幹事メモ変えたメモ");

    // 渡す順位を減らすと、その順位の行から消える
    await entry(92, renamed)
      .getByRole("button", { name: `${renamed}を編集` })
      .click();
    await dialog.getByLabel(/^渡す順位/).fill("91");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0, { timeout: 20_000 });
    await expect(entry(92, renamed)).toHaveCount(0);
    await expect(entry(91, renamed)).toBeVisible();
  });
});

test("P2 管理画面の Trend は、初めは上位 10 人に色が付き、表で選び替えられ、10 人を超えては選べない。読み込み直しても選んだ人のまま（#437）", async ({
  browser,
}) => {
  // 11 人以上いないと、選べなくなることを確かめられない
  const { ranking } = await admin.get("/admin/ranking");
  for (let i = ranking.length; i < 11; i++) await participant(browser, admin, `推移 ${i + 1}`);

  const { page: adm } = await adminPage(browser);
  await adm.goto("/admin/trend");
  const boxes = adm.getByRole("checkbox", { name: /をグラフで色付きにする$/ });
  const legend = adm.locator(".ranking-legend li");
  await expect(boxes.nth(10)).toBeVisible();
  // 表は順位の順なので、上から 10 人に色が付いている
  for (let i = 0; i < 10; i++) await expect(boxes.nth(i)).toBeChecked();
  await expect(boxes.nth(10)).not.toBeChecked();
  await expect(boxes.nth(10)).toBeDisabled();
  await expect(legend).toHaveCount(10);

  // 1 人外すと、ほかの人を選べる。10 人に戻ると、外した人はもう選べない
  await boxes.nth(0).uncheck();
  await expect(legend).toHaveCount(9);
  await expect(boxes.nth(10)).toBeEnabled();
  await boxes.nth(10).check();
  await expect(legend).toHaveCount(10);
  await expect(boxes.nth(0)).toBeDisabled();

  // 読み込み直しても、上位 10 人には戻らない
  const chosen = await legend.allTextContents();
  await adm.reload();
  await expect(boxes.nth(10)).toBeChecked();
  await expect(boxes.nth(0)).not.toBeChecked();
  expect(await legend.allTextContents()).toEqual(chosen);
});

test("P2 管理画面の Trend のグラフにカーソルを合わせると、その時点の名前と点数が出て、離すと消える（#433）", async ({
  browser,
}) => {
  const a = await participant(browser, admin, unique("グラフ 一郎"));
  await award(a.user.userId, 100, "E2E のグラフ");
  const { page: adm } = await adminPage(browser);
  await adm.goto("/admin/trend");
  // 上位 10 人に入っていなければ、1 人外して色付きにする
  const row = adm.locator("tbody tr", { hasText: a.user.name });
  await expect(row).toBeVisible();
  const box = row.getByRole("checkbox");
  if (!(await box.isChecked())) {
    if (await box.isDisabled()) await adm.locator("tbody").getByRole("checkbox", { checked: true }).last().uncheck();
    await box.check();
  }

  const chart = adm.getByRole("img", { name: "累計ポイントの推移" });
  await chart.scrollIntoViewIfNeeded();
  const size = (await chart.boundingBox())!;
  const tooltip = adm.locator(".chart-tooltip");
  await expect(tooltip).toHaveCount(0);
  // 右の端（今）は今の点数と同じ
  await chart.hover({ position: { x: size.width - 2, y: size.height / 2 } });
  await expect(tooltip.locator(".row", { hasText: a.user.name }).locator("strong")).toHaveText("100");
  await adm.mouse.move(0, 0);
  await expect(tooltip).toHaveCount(0);
});

test("P1 管理画面の Ranking に開始時刻（時刻だけ。日付はイベントの日付）を入れると、その日時から後のポイントで順位が出て景品を添えず、設定に保存されてほかの幹事の Trend でも同じ開始時刻で出て、「全期間に戻す」で戻る（#400・#403）", async ({
  browser,
}) => {
  // 先に登録した人（0 点）と、後に登録した人（点が入る）。開始時刻の後にはどちらも点が無いので、登録順で並ぶ
  const first = await participant(browser, admin, unique("開始 先"));
  const later = await participant(browser, admin, unique("開始 後"));
  await award(later.user.userId, 100, "E2E の開始時刻");
  const { page: adm } = await adminPage(browser);
  const row = (name: string) => adm.locator(".ranking-table tbody tr", { hasText: name });
  const rankAt = async (name: string) => Number(await row(name).locator("td").first().textContent());
  const pointsOf = (name: string) => row(name).locator("td.num strong");

  await adm.goto("/admin/ranking");
  await expect(pointsOf(later.user.name)).toHaveText("100");
  expect(await rankAt(later.user.name)).toBeLessThan(await rankAt(first.user.name));

  // イベントの日付を明日にし、開始時刻を 0:00 にする（まだ誰にも点が入っていない日時。日付は設定のイベントの日付から取る）
  const d = new Date(Date.now() + 24 * 60 * 60_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  await updateSettings(admin, { scheduleDate: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` });
  await adm.reload();
  await expect(pointsOf(later.user.name)).toHaveText("100");
  const input = adm.getByLabel("開始時刻");
  // 入力中は保存しない（打っている途中の値を保存しないため）。Enter か入力欄から離れると確定して保存する
  await input.fill("00:00");
  await adm.waitForTimeout(500);
  expect((await admin.get("/admin/settings")).settings.rankingFromTime).toBe("");
  await input.press("Enter");
  const note = adm.locator(".ranking-from-note");
  await expect(note).toContainText(`${d.getMonth() + 1}/${d.getDate()} 0:00 からのポイントで出しています。`);
  // 設定に時刻だけが保存される
  await expect.poll(async () => (await admin.get("/admin/settings")).settings.rankingFromTime).toBe("00:00");
  await expect(note).toContainText("景品は全期間の順位で渡すので");
  await expect(pointsOf(later.user.name)).toHaveText("0");
  expect(await rankAt(first.user.name)).toBeLessThan(await rankAt(later.user.name));
  await expect(adm.locator(".ranking-table .prize-chips")).toHaveCount(0);

  // ほかの幹事（別のブラウザのコンテキスト）の Trend でも、同じ開始時刻で出る
  const { page: other } = await adminPage(browser);
  await other.goto("/admin/trend");
  await expect(other.getByLabel("開始時刻")).toHaveValue("00:00");
  await expect(other.locator(".ranking-from-note")).toContainText("0:00 からのポイントで出しています。");
  await expect(other.locator("table tbody tr", { hasText: later.user.name }).locator("td.num strong")).toHaveText("0");

  // 同じ幹事が Trend に移っても同じ開始時刻で出る
  await adm.getByRole("link", { name: "Trend", exact: true }).click();
  await expect(adm).toHaveURL(/\/admin\/trend$/);
  await expect(adm.getByLabel("開始時刻")).toHaveValue("00:00");
  await expect(adm.locator(".ranking-from-note")).toContainText("からのポイントで出しています。");
  const trendRow = adm.locator("table tbody tr", { hasText: later.user.name });
  await expect(trendRow.locator("td.num strong")).toHaveText("0");

  // 「全期間に戻す」で戻り、Ranking でも戻っている
  await adm.getByRole("button", { name: "全期間に戻す" }).click();
  await expect(adm.locator(".ranking-from-note")).toHaveCount(0);
  await expect(trendRow.locator("td.num strong")).toHaveText("100");
  await adm.getByRole("link", { name: "Ranking", exact: true }).click();
  await expect(adm.getByLabel("開始時刻")).toHaveValue("");
  await expect(pointsOf(later.user.name)).toHaveText("100");
  expect((await admin.get("/admin/settings")).settings.rankingFromTime).toBe("");
});

test("P1 設定で参加者のログインを止めると、開いたままの参加者の画面が「受付を終了しました」に変わり、QR からも入れず、管理画面は使える。やめると、ログインし直さずに元どおり使える（#490）", async ({
  browser,
}) => {
  const a = await participant(browser, admin, unique("締め 一郎"));
  await a.page.goto("/");
  await expect(a.page.getByRole("link", { name: "ホーム" })).toBeVisible();
  const token = await issueToken(admin);

  // 管理画面で止めて保存する
  const { page: adm } = await adminPage(browser);
  await adm.goto("/admin/settings");
  const closeSwitch = adm.getByRole("switch", { name: /^参加者のログインを止める/ });
  await expect(closeSwitch).not.toBeChecked();
  await closeSwitch.check();
  await adm.getByRole("button", { name: "保存" }).click();
  await expect(adm.getByRole("button", { name: "保存" })).toBeDisabled();
  // 設定は結果整合で読むので、保存した直後は前の値が返ることがある
  await expect.poll(async () => (await admin.get("/admin/settings")).settings.participantLoginClosed).toBe(true);
  // 止めているかは、API の Lambda ごとに 10 秒覚える。保存を受けなかった Lambda にも効くまで待つ
  // （QR の画面は開いたときに 1 回しか確かめないので、まだ受け付ける Lambda に当たると登録の画面のままになる）
  await a.page.waitForTimeout(11_000);

  // 開いたままの参加者の画面は、数秒ごとの確認で案内に変わる（表示していた情報は隠れる）
  const closed = "受付を終了しました。ご参加ありがとうございました。";
  await expect(a.page.getByText(closed)).toBeVisible({ timeout: 20_000 });
  await expect(a.page.getByRole("link", { name: "ホーム" })).toHaveCount(0);
  // 読み込み直しても、ほかのページを開いても同じ
  await a.page.goto("/gallery");
  await expect(a.page.getByText(closed)).toBeVisible();
  // 新しい QR を読み込んでも登録できない
  const guest = await browser.newContext({ locale: "ja-JP" });
  const other = await guest.newPage();
  await other.goto(`/q/${token}`);
  await expect(other.getByText("受付を終了しました。")).toBeVisible();
  await expect(other.getByRole("button", { name: "登録する" })).toHaveCount(0);
  // 管理画面は使える
  await adm.goto("/admin/users");
  await expect(adm.locator("table tbody tr", { hasText: a.user.name })).toBeVisible();

  // やめると、ログインし直さずに元どおり使える
  await updateSettings(admin, { participantLoginClosed: false });
  // 止めているかは、API の Lambda ごとに 10 秒覚える。develop のように Lambda が複数あると、
  // 保存を受けなかった Lambda は止めたままの値を覚えているので、消えるまで待つ（次のテストが断られないように）
  await a.page.waitForTimeout(11_000);
  // 設定の読み込みは結果整合なので、10 秒を少し過ぎても止めたままの値を覚えた Lambda があり得る。開き直して確かめ直す
  await expect(async () => {
    await a.page.reload();
    await expect(a.page.getByRole("link", { name: "ホーム" })).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 30_000 });
  await expect(a.page.getByText(closed)).toHaveCount(0);
});
