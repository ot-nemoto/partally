import { expect, type Page, test } from "@playwright/test";
import {
  type AdminApi,
  acceptConfirm,
  adminApi,
  adminPage,
  awardOf,
  BASE_URL,
  gameCard,
  homePoints,
  jpeg,
  openAnswers,
  participant,
  stopOpenGamesAndRounds,
  unique,
  updateSettings,
  useDefaultSettings,
  waitForAnswers,
} from "./helpers";

/**
 * ゲームの共通の流れ・ラウンド・管理画面の操作（#269）と、形式別（数値予想・投票・合言葉・抽選・ドボン・多数決・代表チャレンジ・画像付きのクイズ・画像の貼り付け・結果入力の人選び。#270・#330・#332・#352・#427）、作りかけのゲーム（#334）。
 * docs/e2e-tests.md の 3 章「ゲーム共通・形式別・ラウンド」と 4 章。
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

/**
 * テストのたびに、開いたブラウザを閉じ（参加者の画面は 5 秒ごとに確かめるので、後のテストの間に送り続けないように）、
 * 開催中のゲーム・ラウンドを止める（ほかのテストが開始できるように）
 */
test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
  if (!admin) return;
  await stopOpenGamesAndRounds(admin);
});

type Game = {
  gameId: string;
  name: string;
  status: string;
  confirmedAt?: string;
  storedAnswerCount: number;
  /** 抽選を終了したときに決めた順番 */
  drawOrder?: string[];
  /** 合言葉の別の正解 */
  keywordAliases?: string[];
  /** 答えの文章と画像（#481） */
  answerText?: string;
  answerImageId?: string;
};

/** クイズを下書きで作る（選択肢は「北海道」10 点・「沖縄」0 点）。名前は保存された名前（NFKC でそろう）を返す */
async function createQuiz(name: string, points = 10): Promise<Game> {
  const { game } = await admin.post("/admin/games", {
    format: "quiz",
    name: unique(name),
    choices: [
      { text: "北海道", points },
      { text: "沖縄", points: 0 },
    ],
  });
  return game;
}

/**
 * サーバの時計が、この PC の時計よりどれだけ進んでいるか（ミリ秒。遅れていれば負）。デプロイした環境では、PC の時計がずれていると、
 * サーバの決めた時刻とそのまま比べられない（#455）。ゲームを作ったときの時刻と、その前後の PC の時刻の真ん中を比べる。
 * 往復が短いほど正しいので、3 回のうち最も短いものを使う
 */
async function serverClockOffset(): Promise<number> {
  const samples: { roundTrip: number; offset: number }[] = [];
  for (let i = 0; i < 3; i++) {
    const before = Date.now();
    const { game } = await admin.post("/admin/games", { format: "quiz", name: unique("時計合わせ"), choices: [] });
    const after = Date.now();
    samples.push({ roundTrip: after - before, offset: Date.parse(game.createdAt) - (before + after) / 2 });
    await admin.del(`/admin/games/${game.gameId}`);
  }
  return samples.sort((x, y) => x.roundTrip - y.roundTrip)[0].offset;
}

/** 結果入力のゲームを下書きで作る（枠「優勝」30 点に userIds の人を入れる） */
async function createResult(name: string, userIds: string[] = []): Promise<Game> {
  const { game } = await admin.post("/admin/games", {
    format: "result",
    name: unique(name),
    slots: [{ name: "優勝", points: 30, userIds }],
  });
  return game;
}

const getGame = async (gameId: string): Promise<Game> =>
  (await admin.get("/admin/games")).games.find((g: Game) => g.gameId === gameId);

/** 管理画面の一覧からゲームを読む（無ければ、TypeError ではなくアサーションで失敗させる） */
async function mustGetGame(gameId: string): Promise<Game> {
  const game = await getGame(gameId);
  expect(game, `ゲーム ${gameId} が一覧に無い`).toBeDefined();
  return game;
}

/** 管理画面のラウンドのカード（名前で探す） */
const roundCard = (page: Page, name: string) =>
  page.locator("article.round-card").filter({ has: page.getByRole("heading", { name, exact: true }) });

/** 管理画面の「ゲーム」「ラウンド」の表示を切り替えるタブ（開催中の印も名前に入る） */
const viewTab = (page: Page, name: "ゲーム" | "ラウンド") =>
  page.getByRole("navigation", { name: "表示の切り替え" }).getByRole("link", { name: new RegExp(`^${name}`) });

/** ゲームの表示で、ラウンドに入っているゲームも出すかの切り替え */
const withRoundsSwitch = (page: Page) => page.getByRole("switch", { name: "ラウンドに入っているゲームも出す" });

/** API が 409 で断ったこと（エラーの文は「POST /admin/... → 409 {...}」。パスや本文の「409」には当てない） */
const CONFLICT = /→ 409 /;

/** 選択肢の文言から、答えの本文（{ choiceId }）を作る */
async function choiceOf(gameId: string, text: string): Promise<{ choiceId: string }> {
  const game = (await admin.get("/admin/games")).games.find((g: Game) => g.gameId === gameId);
  const choice = game.choices.find((ch: { text: string }) => ch.text === text);
  expect(choice, `選択肢 ${text} が無い`).toBeDefined();
  return { choiceId: choice.choiceId };
}

/** 参加者として答える（画面を通さない準備用） */
async function answer(page: Page, gameId: string, body: Record<string, unknown>) {
  const res = await page.request.put(`/api/game/${gameId}/answer`, { data: body });
  expect(res.ok()).toBe(true);
}

test.describe("ゲーム共通", () => {
  test("P1 開催中は、別のゲームやラウンドを開始できない", async ({ browser }) => {
    const live = await createQuiz("開催中の問題");
    const other = await createQuiz("待っている問題");
    const inRound = await createQuiz("ラウンドの問題");
    const { round } = await admin.post("/admin/rounds", {
      name: unique("待っているラウンド"),
      gameIds: [inRound.gameId],
    });
    await admin.post(`/admin/games/${live.gameId}/open`);

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, other.name);
    await expect(card.getByRole("button", { name: "開始" })).toBeDisabled();
    await expect(card).toContainText("開催中のゲームを終了するか下書きに戻すと、開始できます。");
    // 1 問だけの開催中は、「ゲーム」のタブに印が付く
    await expect(viewTab(adm, "ゲーム")).toContainText("開催中");
    await expect(viewTab(adm, "ラウンド")).not.toContainText("開催中");
    await viewTab(adm, "ラウンド").click();
    await expect(adm).toHaveURL(/\/admin\/games\/rounds$/);
    await expect(roundCard(adm, round.name).getByRole("button", { name: "開始" })).toBeDisabled();
    // 画面を通さずに送っても断られる
    await expect(admin.post(`/admin/games/${other.gameId}/open`)).rejects.toThrow(CONFLICT);
    await expect(admin.post(`/admin/rounds/${round.roundId}/open`)).rejects.toThrow(CONFLICT);

    // 開催中のゲームを下書きに戻すと、開始できるようになる
    await viewTab(adm, "ゲーム").click();
    await expect(adm).toHaveURL(/\/admin\/games$/);
    await gameCard(adm, live.name).getByRole("button", { name: "下書きに戻す" }).click();
    await acceptConfirm(adm);
    await expect(card.getByRole("button", { name: "開始" })).toBeEnabled();
    await viewTab(adm, "ラウンド").click();
    await expect(roundCard(adm, round.name).getByRole("button", { name: "開始" })).toBeEnabled();

    // ラウンドが開催中のときも、ほかのゲームは開始できない。「ゲーム」の表示から、開催中のラウンドがどこにあるかが分かる
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    await adm.goto("/admin/games");
    await expect(card.getByRole("button", { name: "開始" })).toBeDisabled();
    await expect(card).toContainText("開催中のゲームを終了するか下書きに戻すと、開始できます。");
    await expect(card).toContainText("（開催中のラウンドは「ラウンド」にあります）");
    await expect(viewTab(adm, "ラウンド")).toContainText("開催中");
    await expect(admin.post(`/admin/games/${other.gameId}/open`)).rejects.toThrow(CONFLICT);
  });

  test("P1 下書きに戻すと答えが消え、開始し直すと、画面を開いたままの参加者も初めから答え直せる（#452）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "戻す 一郎");
    const quiz = await createQuiz("下書きに戻す問題");
    await admin.post(`/admin/games/${quiz.gameId}/open`);
    await a.page.goto("/game");
    await a.page.getByRole("button", { name: "北海道", exact: true }).click();
    await a.page.getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, quiz.name);
    await card.getByRole("button", { name: "下書きに戻す" }).click();
    // 消える人数と、元に戻せないことを知らせる
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    await expect(confirm).toContainText(`「${quiz.name}」の開催をやめて、下書きに戻します。`);
    await expect(confirm).toContainText("1 人の答えが消えます。");
    await expect(confirm).toContainText("元に戻せません。");
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("下書き");
    expect((await getGame(quiz.gameId)).storedAnswerCount).toBe(0);

    // 下書きに戻したクイズは、選択肢を足したり消したりできる
    await card.getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await expect(form.getByRole("button", { name: "選択肢を追加" })).toBeVisible();
    await form.getByRole("button", { name: "キャンセル" }).click();

    // 開始し直すと、前の答えは残っておらず、画面を開いたままでも別の答えを選べる
    await card.getByRole("button", { name: "開始" }).click();
    await expect(card.locator(".status")).toHaveText("開催中");
    const hokkaido = a.page.getByRole("button", { name: "北海道", exact: true });
    await expect(hokkaido).toHaveAttribute("aria-pressed", "false", { timeout: 15_000 });
    await expect(a.page.locator(".game-done-stamp")).toHaveCount(0);
    await a.page.getByRole("button", { name: "沖縄", exact: true }).click();
    await a.page.getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();

    // 幹事の「回答者を見る」に、選択肢ごとの点数・人数と、選んだ人が出る（ボタンは、答えが入った後に一覧を読み直すと出る）
    await adm.reload();
    await card.getByRole("button", { name: "回答者を見る" }).click();
    const answers = adm.locator("dialog.game-dialog[open]");
    const chosen = answers.locator(".quiz-result", { hasText: "沖縄" });
    await expect(chosen).toContainText("0 点・1 人");
    await expect(chosen).toContainText(a.user.name);
    await expect(answers.locator(".quiz-result", { hasText: "北海道" })).toContainText("10 点・0 人");
    await answers.getByRole("button", { name: "閉じる" }).click();

    // 開催した後のクイズは、選択肢を足したり消したりできず、案内が出る
    await card.getByRole("button", { name: "編集" }).click();
    await expect(form).toContainText("開催した後は、選択肢の追加・削除はできません");
    await expect(form.getByRole("button", { name: "選択肢を追加" })).toHaveCount(0);
    await expect(form.getByRole("button", { name: /^選択肢 \d+ を削除$/ })).toHaveCount(0);
  });

  test("P1 終了したゲームを下書きに戻すと、ポイントも答えも消え、開始し直して答えた分だけが、終了し直した時刻で入る（#452）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "取消 二郎");
    const quiz = await createQuiz("取り消す問題");
    await admin.post(`/admin/games/${quiz.gameId}/open`);
    const [hokkaido] = (await (await a.page.request.get("/api/game/current")).json()).games[0].choices;
    await answer(a.page, quiz.gameId, { choiceId: hokkaido.choiceId });
    await admin.post(`/admin/games/${quiz.gameId}/confirm`);
    const firstEnd = (await getGame(quiz.gameId)).confirmedAt!;
    expect(await homePoints(a.page)).toBe(10);

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, quiz.name);
    await card.getByRole("button", { name: "下書きに戻す" }).click();
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    await expect(confirm).toContainText(`「${quiz.name}」の結果を消して、下書きに戻します。`);
    await expect(confirm).toContainText("入ったポイントと、1 人の答えが消えます。");
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("下書き");
    expect(await homePoints(a.page)).toBe(0);
    // 点数が入ったものの一覧（.game-awards）からも消える（ほかに無ければ、一覧ごと出ない）
    await expect(a.page.getByText(quiz.name)).toHaveCount(0);

    // もう一度開始して答え直し、終了すると、その時刻でポイントが入る
    await card.getByRole("button", { name: "開始" }).click();
    await expect(card.locator(".status")).toHaveText("開催中");
    await answer(a.page, quiz.gameId, { choiceId: hokkaido.choiceId });
    await card.getByRole("button", { name: "終了" }).click();
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("終了");
    const secondEnd = (await getGame(quiz.gameId)).confirmedAt!;
    expect(secondEnd > firstEnd).toBe(true);
    expect(await homePoints(a.page)).toBe(10);
  });

  test("P1 参加者が画面を開いたまま、開始でお知らせが出て、終了で消える", async ({ browser }) => {
    const a = await participant(browser, admin, "お知らせ 三郎");
    const game = await createResult("お知らせの大会", [a.user.userId]);
    await a.page.goto("/");
    const banner = a.page.locator(".quiz-banner");
    await expect(banner).toHaveCount(0);

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, game.name);
    await card.getByRole("button", { name: "開始" }).click();
    // 参加者の画面は 5 秒ごとに確かめるので、読み込み直さなくても出て、消える
    await expect(banner).toContainText(game.name, { timeout: 15_000 });
    await card.getByRole("button", { name: "終了" }).click();
    await acceptConfirm(adm);
    await expect(banner).toHaveCount(0, { timeout: 15_000 });
  });
});

test.describe("ラウンド", () => {
  test("P1 ラウンドを開始すると全問が番号順に並び、1 問ずつ答え、まとめて終了すると同じ時刻でポイントが入る", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "ラウンド 四郎");
    const q1 = await createQuiz("第 1 問", 10);
    const q2 = await createQuiz("第 2 問", 5);
    const { round } = await admin.post("/admin/rounds", {
      name: unique("第 1 部"),
      gameIds: [q1.gameId, q2.gameId],
    });

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    // ラウンドに入っているゲームは、1 問だけでは開始できない（ゲームの表示では、切り替えると出る）
    await withRoundsSwitch(adm).check();
    const q1Card = gameCard(adm, q1.name);
    await expect(q1Card.locator(".game-round-chip")).toContainText(round.name);
    await expect(q1Card.getByRole("button", { name: "開始" })).toHaveCount(0);
    await expect(admin.post(`/admin/games/${q1.gameId}/open`)).rejects.toThrow(CONFLICT);

    await a.page.goto("/");
    await adm.goto("/admin/games/rounds");
    const rCard = roundCard(adm, round.name);
    await rCard.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(rCard.locator(".status")).toHaveText("開催中");
    // ラウンドに入っているゲームは、1 問だけでは終了もできない
    await adm.goto("/admin/games");
    await expect(q1Card.locator(".status")).toHaveText("開催中");
    await expect(q1Card.getByRole("button", { name: "終了" })).toHaveCount(0);
    await expect(admin.post(`/admin/games/${q1.gameId}/confirm`)).rejects.toThrow(CONFLICT);
    await adm.goto("/admin/games/rounds");

    const banner = a.page.locator(".quiz-banner");
    await expect(banner).toContainText("問題が出ています", { timeout: 15_000 });
    await expect(banner).toContainText(`${round.name}・2 問中 0 問回答済み`);
    await banner.click();
    await expect(a.page.getByRole("heading", { level: 1 })).toHaveText(round.name);
    const items = a.page.locator("li.round-game");
    await expect(items).toHaveCount(2);
    await expect(items.nth(0).locator(".round-game-title")).toHaveText(`1${q1.name}`);
    await expect(items.nth(1).locator(".round-game-title")).toHaveText(`2${q2.name}`);

    // 1 問ずつ答える
    await items.nth(0).getByRole("button", { name: "北海道", exact: true }).click();
    await items.nth(0).getByRole("button", { name: "決定" }).click();
    await expect(items.nth(0).locator(".game-done-stamp")).toBeVisible();
    await expect(items.nth(1).getByRole("button", { name: "決定" })).toBeVisible();

    // 画面から下書きに戻すと全問が下書きに戻り、答えも消える
    await rCard.getByRole("button", { name: "下書きに戻す" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText("のべ 1 人分の答えが消えます。");
    await acceptConfirm(adm);
    await expect(rCard.locator(".status")).toHaveText("下書き");
    expect([(await getGame(q1.gameId)).status, (await getGame(q2.gameId)).status]).toEqual(["draft", "draft"]);
    expect((await getGame(q1.gameId)).storedAnswerCount).toBe(0);
    await rCard.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(rCard.locator(".status")).toHaveText("開催中");
    await a.page.goto("/");
    await expect(banner).toContainText(`${round.name}・2 問中 0 問回答済み`, { timeout: 15_000 });
    await banner.click();
    for (const i of [0, 1]) {
      await items.nth(i).getByRole("button", { name: "北海道", exact: true }).click();
      await items.nth(i).getByRole("button", { name: "決定" }).click();
      await expect(items.nth(i).locator(".game-done-stamp")).toBeVisible();
    }

    // まとめて終了すると、全問が同じ時刻に終わり、両方の点数が入る
    await rCard.getByRole("button", { name: "終了" }).click();
    await acceptConfirm(adm);
    await expect(rCard.locator(".status")).toHaveText("終了");
    const [g1, g2] = [await getGame(q1.gameId), await getGame(q2.gameId)];
    expect([g1.status, g2.status]).toEqual(["confirmed", "confirmed"]);
    expect(g1.confirmedAt).toBe(g2.confirmedAt);
    expect(await homePoints(a.page)).toBe(15);

    // 終了したラウンドを画面から下書きに戻すと、全問が下書きに戻り、入ったポイントが消える
    await rCard.getByRole("button", { name: "下書きに戻す" }).click();
    await acceptConfirm(adm);
    await expect(rCard.locator(".status")).toHaveText("下書き");
    expect([(await getGame(q1.gameId)).status, (await getGame(q2.gameId)).status]).toEqual(["draft", "draft"]);
    expect(await homePoints(a.page)).toBe(0);
  });

  test("P1 まとめて出すラウンドでは、進み具合と「未決定」の印が出て、決定すると次の決定していない問題へ送る（#407）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "ラウンド 進み具合");
    // 決定のあと送られるのを確かめられるよう、説明を長くして画面より縦に長くする
    const longQuiz = (name: string) =>
      createGame({
        format: "quiz",
        name,
        description: "日本でいちばん北にある都道府県はどこでしょう。".repeat(12),
        choices: [
          { text: "北海道", points: 10 },
          { text: "沖縄", points: 0 },
        ],
      });
    const qs = [await longQuiz("進み 1"), await longQuiz("進み 2"), await longQuiz("進み 3")];
    const { round } = await admin.post("/admin/rounds", { name: unique("進み具合"), gameIds: qs.map((q) => q.gameId) });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    try {
      await a.page.goto("/game");
      const progress = a.page.locator(".round-progress");
      const items = a.page.locator("li.round-game");
      const undecided = (i: number) => items.nth(i).locator(".round-game-undecided");
      /** その問題の見出しが、画面の上の端に来ている（決定のあと送られた。上の端より上に行き過ぎてもいない） */
      const atTop = (i: number) =>
        expect
          .poll(async () => {
            const top = Math.round(await items.nth(i).evaluate((el) => el.getBoundingClientRect().top));
            return top >= 0 && top < 40;
          })
          .toBe(true);
      await expect(progress).toHaveText("3 問中 0 問 決定済み");
      await expect(undecided(0)).toHaveCount(0);

      // 選んだだけでは「未決定」。進み具合にも未決定の数が出る
      await items.nth(0).getByRole("button", { name: "北海道", exact: true }).click();
      await items.nth(2).getByRole("button", { name: "沖縄", exact: true }).click();
      await expect(undecided(0)).toHaveText("未決定");
      await expect(undecided(1)).toHaveCount(0);
      await expect(undecided(2)).toHaveText("未決定");
      await expect(progress).toHaveText("3 問中 0 問 決定済み・未決定 2 問");

      // 決定すると「未決定」が消えて「対応済み」になり、次の決定していない問題（2 問目）へ送る
      await items.nth(0).getByRole("button", { name: "決定" }).click();
      await expect(items.nth(0).locator(".game-done-stamp")).toBeVisible();
      await expect(undecided(0)).toHaveCount(0);
      await expect(progress).toHaveText("3 問中 1 問 決定済み・未決定 1 問");
      await atTop(1);

      // 最後の問題を決定すると、前に残っている決定していない問題（2 問目）へ戻る
      await items.nth(2).getByRole("button", { name: "決定" }).click();
      await expect(items.nth(2).locator(".game-done-stamp")).toBeVisible();
      await expect(progress).toHaveText("3 問中 2 問 決定済み");
      await atTop(1);

      await items.nth(1).getByRole("button", { name: "北海道", exact: true }).click();
      await items.nth(1).getByRole("button", { name: "決定" }).click();
      await expect(items.nth(1).locator(".game-done-stamp")).toBeVisible();
      await expect(progress).toHaveText("3 問中 3 問 決定済み");
    } finally {
      await admin.post(`/admin/rounds/${round.roundId}/stop`);
    }

    // 答える問題が無いラウンド（結果入力だけ）では、進み具合を出さない
    const r = await createResult("進み 結果");
    const { round: only } = await admin.post("/admin/rounds", { name: unique("結果だけ"), gameIds: [r.gameId] });
    await admin.post(`/admin/rounds/${only.roundId}/open`);
    try {
      await a.page.goto("/game");
      await expect(a.page.getByRole("heading", { level: 1 })).toHaveText(only.name);
      await expect(a.page.locator("li.round-game")).toHaveCount(1);
      await expect(a.page.locator(".round-progress")).toHaveCount(0);
    } finally {
      await admin.post(`/admin/rounds/${only.roundId}/stop`);
    }
  });

  test("P1 ラウンドの管理画面で、作る・ゲームの出し入れ・並べ替え・削除ができ、消しても中のゲームは残る", async ({
    browser,
  }) => {
    const g1 = await createQuiz("出し入れ 1");
    const g2 = await createQuiz("出し入れ 2");
    const g3 = await createQuiz("出し入れ 3");
    const name = unique("管理のラウンド");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    await viewTab(adm, "ラウンド").click();
    const dialog = adm.locator("dialog[open]");

    // 作るダイアログを開いたまま「戻る」でゲームの表示へ移ると閉じ、ラウンドの表示に戻っても勝手には開かない
    await adm.getByRole("button", { name: "ラウンドを作る" }).click();
    await expect(dialog).toBeVisible();
    await adm.goBack();
    await expect(adm).toHaveURL(/\/admin\/games$/);
    await expect(dialog).toHaveCount(0);
    await viewTab(adm, "ラウンド").click();
    await expect(adm.getByRole("button", { name: "ラウンドを作る" })).toBeVisible();
    await expect(dialog).toHaveCount(0);

    await adm.getByRole("button", { name: "ラウンドを作る" }).click();
    await dialog.getByLabel("名前").fill(name);
    for (const g of [g1, g2, g3]) {
      await dialog.locator("li", { hasText: g.name }).getByRole("button", { name: "追加" }).click();
    }
    const chosen = dialog.locator("ol.round-dialog-list > li");
    await expect(chosen).toHaveCount(3);
    // 3 問目を 1 つ上へ動かし、2 問目を外す
    await chosen.filter({ hasText: g3.name }).getByRole("button", { name: "上へ" }).click();
    await chosen.filter({ hasText: g2.name }).getByRole("button", { name: "外す" }).click();
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);

    const card = roundCard(adm, name);
    const listed = card.locator("ol.round-card-games > li");
    await expect(listed).toHaveCount(2);
    await expect(listed.nth(0)).toContainText(g1.name);
    await expect(listed.nth(1)).toContainText(g3.name);
    const mine = (await admin.get("/admin/rounds")).rounds.find((r: { name: string }) => r.name === name);
    expect(mine.gameIds).toEqual([g1.gameId, g3.gameId]);

    // 中のゲームは、ラウンドのカードからプレビュー・編集できる。編集した名前はカードにすぐ出る
    await listed.nth(0).getByRole("button", { name: "プレビュー" }).click();
    const preview = adm.locator("dialog.game-preview-dialog[open]");
    await expect(preview).toContainText(g1.name);
    await preview.getByRole("button", { name: "閉じる", exact: true }).click();
    await expect(preview).toHaveCount(0);
    await listed.nth(0).getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    const renamed = `${g1.name} 改`;
    await form.getByLabel("名前", { exact: true }).fill(renamed);
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    await expect(listed.nth(0)).toContainText(renamed);

    // ゲームの表示は、初めはラウンドに入っていないゲームだけを出し、切り替えるとラウンドのゲームも出す（リロードしても表示は同じ）
    await viewTab(adm, "ゲーム").click();
    await expect(gameCard(adm, g2.name)).toBeVisible();
    await expect(gameCard(adm, g2.name).locator(".game-round-chip")).toHaveCount(0);
    await expect(gameCard(adm, renamed)).toHaveCount(0);
    // 件数はほかのテストのラウンドのゲームも数えるので、数は決めずに案内の文で確かめる
    await expect(adm.locator(".admin-games")).toContainText(
      /ラウンドに入っているゲーム \d+ 件は「ラウンド」で見られます/,
    );
    await withRoundsSwitch(adm).check();
    await expect(gameCard(adm, renamed).locator(".game-round-chip")).toContainText(name);
    await adm.reload();
    await expect(withRoundsSwitch(adm)).toBeChecked();
    await expect(gameCard(adm, renamed)).toBeVisible();
    await withRoundsSwitch(adm).uncheck();
    await expect(gameCard(adm, renamed)).toHaveCount(0);

    // ラウンドの並べ替え：後ろに足したラウンドを「上へ」で 1 つ前に出す
    const { round: later } = await admin.post("/admin/rounds", { name: unique("後のラウンド"), gameIds: [] });
    await adm.goto("/admin/games/rounds");
    await roundCard(adm, later.name).getByRole("button", { name: "上へ" }).click();
    await expect
      .poll(async () => {
        const ids = (await admin.get("/admin/rounds")).rounds.map((r: { roundId: string }) => r.roundId);
        return ids.indexOf(later.roundId) < ids.indexOf(mine.roundId);
      })
      .toBe(true);

    // ラウンドを削除しても、中のゲームは残り、1 問ずつ開始できるようになる
    await card.getByRole("button", { name: "削除" }).click();
    await acceptConfirm(adm);
    await expect(card).toHaveCount(0);
    await viewTab(adm, "ゲーム").click();
    for (const g of [{ ...g1, name: renamed }, g3]) {
      expect((await getGame(g.gameId))?.status).toBe("draft");
      await expect(gameCard(adm, g.name).locator(".game-round-chip")).toHaveCount(0);
      await expect(gameCard(adm, g.name).getByRole("button", { name: "開始" })).toBeVisible();
    }
  });

  test("P1 1 問ずつ出すラウンドは、開始で 1 問目だけを出し、「次の問題へ」で今の問題を終了して次を出し、最後の「終了」でラウンドも終わる（#367・#369）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "順番 五郎");
    const q1 = await createQuiz("順番の 1 問目", 10);
    const q2 = await createQuiz("順番の 2 問目", 5);
    const other = await createQuiz("順番を待つ単独");
    const name = unique("1 問ずつのラウンド");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");

    // 作るときに、出し方で「1 問ずつ出す」を選ぶ
    await adm.getByRole("button", { name: "ラウンドを作る" }).click();
    const dialog = adm.locator("dialog[open]");
    await dialog.getByLabel("名前").fill(name);
    await dialog.getByRole("radio", { name: /^1 問ずつ出す/ }).check();
    for (const g of [q1, q2]) {
      await dialog.locator("li", { hasText: g.name }).getByRole("button", { name: "追加" }).click();
    }
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    const rCard = roundCard(adm, name);
    const header = rCard.locator("header");
    const listed = rCard.locator("ol.round-card-games > li");
    await expect(header).toContainText("2 問・1 問ずつ");

    // 開始すると 1 問目だけが出る。参加者には、1 問だけで開始したゲームと同じ画面で出る
    await rCard.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(header).toContainText("2 問中 1 問目を出しています");
    await expect(listed.nth(0)).toContainText("出題中");
    // 最後の問題になるまでは「終了」は出ず、「次の問題へ」で進める
    await expect(rCard.getByRole("button", { name: "終了", exact: true })).toHaveCount(0);
    expect([(await getGame(q1.gameId)).status, (await getGame(q2.gameId)).status]).toEqual(["open", "draft"]);
    await a.page.goto("/game");
    await expect(a.page.locator("li.round-game")).toHaveCount(0);
    await expect(a.page.getByText(q1.name)).toBeVisible();
    await expect(a.page.getByText(q2.name)).toHaveCount(0);
    await a.page.getByRole("button", { name: "北海道", exact: true }).click();
    await a.page.getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();

    // 「次の問題へ」の 1 回で、1 問目が終了してポイントが入り、2 問目が出る。参加者の画面は開いたまま次の問題に変わる
    await rCard.getByRole("button", { name: "次の問題へ" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText(
      `「${q1.name}」を終了してポイントを入れ、次の問題「${q2.name}」を参加者に出します。`,
    );
    await acceptConfirm(adm);
    await expect(header).toContainText("2 問中 2 問目を出しています");
    await expect(listed.nth(0)).toContainText("終了");
    await expect(listed.nth(1)).toContainText("出題中");
    await expect(a.page.getByText(q2.name)).toBeVisible({ timeout: 15_000 });
    await expect(admin.post(`/admin/games/${other.gameId}/open`)).rejects.toThrow(CONFLICT);

    // 最後の問題では「次の問題へ」が無く、「終了」で最後の問題とラウンドが終わる
    await expect(rCard.getByRole("button", { name: "次の問題へ" })).toHaveCount(0);
    await a.page.getByRole("button", { name: "北海道", exact: true }).click();
    await a.page.getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await rCard.getByRole("button", { name: "終了", exact: true }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText(`ラウンド「${name}」を終了します`);
    await acceptConfirm(adm);
    await expect(header.locator(".status")).toHaveText("終了");
    const [g1, g2] = [await getGame(q1.gameId), await getGame(q2.gameId)];
    expect([g1.status, g2.status]).toEqual(["confirmed", "confirmed"]);
    expect(await homePoints(a.page)).toBe(15);
    // 問題ごとに終了したので、問題ごとに別の時刻でポイントが入る
    expect(g1.confirmedAt).not.toBe(g2.confirmedAt);
  });

  test("P1 1 問ずつ出すラウンドを問題の途中で下書きに戻すと、ラウンドと全問が下書きに戻ってポイントも答えも消え、開始し直すと 1 問目から出る（#417・#452）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "順番 六郎");
    const q1 = await createQuiz("戻す 1 問目", 10);
    const q2 = await createQuiz("戻す 2 問目", 5);
    const { round } = await admin.post("/admin/rounds", {
      name: unique("戻す 1 問ずつ"),
      mode: "sequential",
      gameIds: [q1.gameId, q2.gameId],
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    await a.page.goto("/game");
    await a.page.getByRole("button", { name: "北海道", exact: true }).click();
    await a.page.getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");
    const rCard = roundCard(adm, round.name);
    const header = rCard.locator("header");
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    const pause = rCard.getByRole("button", { name: "下書きに戻す" });
    // 1 問目の途中で下書きに戻す: 終了した問題が無いので、ポイントのことは出ない
    await expect(header).toContainText("2 問中 1 問目を出しています");
    await pause.click();
    await expect(confirm).toContainText(`「${round.name}」の開催をやめて、全問を下書きに戻します。`);
    await expect(confirm).toContainText("のべ 1 人分の答えが消えます。");
    await expect(confirm).not.toContainText("ポイント");
    await acceptConfirm(adm);
    await expect(header.locator(".status")).toHaveText("下書き");
    expect((await getGame(q1.gameId)).status).toBe("draft");

    // 開始し直すと 1 問目から出る。前の答えは消えているので、答え直す
    await rCard.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(header).toContainText("2 問中 1 問目を出しています");
    expect((await getGame(q1.gameId)).storedAnswerCount).toBe(0);
    await a.page.goto("/game");
    await a.page.getByRole("button", { name: "北海道", exact: true }).click();
    await a.page.getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await rCard.getByRole("button", { name: "次の問題へ" }).click();
    await acceptConfirm(adm);
    await expect(header).toContainText("2 問中 2 問目を出しています");
    expect(await homePoints(a.page)).toBe(10);

    // 2 問目の途中で下書きに戻す: 1 回でラウンドと全問が下書きに戻り、終了した 1 問目のポイントも消える（確認で知らせる）
    await pause.click();
    await expect(confirm).toContainText("終了した 1 問で入ったポイントと、のべ 1 人分の答えが消えます。");
    await expect(confirm).not.toContainText("引き直し");
    await acceptConfirm(adm);
    await expect(header.locator(".status")).toHaveText("下書き");
    await expect(rCard.getByRole("button", { name: "開始" })).toBeVisible();
    expect([(await getGame(q1.gameId)).status, (await getGame(q2.gameId)).status]).toEqual(["draft", "draft"]);
    expect(await homePoints(a.page)).toBe(0);
  });

  test("P1 ラウンドを途中で「ここで終了」すると、そこまでのポイントが残り、出していない問題は参加者にもゲームの結果にも出ない。下書きに戻すと全問が下書きに戻る（#450）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "切り上げ 一郎");
    const [q1, q2, q3] = [
      await createQuiz("切り上げ 1 問目", 10),
      await createQuiz("切り上げ 2 問目", 5),
      await createQuiz("切り上げ 3 問目", 3),
    ];
    const { round } = await admin.post("/admin/rounds", {
      name: unique("切り上げ"),
      mode: "sequential",
      gameIds: [q1.gameId, q2.gameId, q3.gameId],
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    await a.page.goto("/game");
    const answer = async () => {
      await a.page.getByRole("button", { name: "北海道", exact: true }).click();
      await a.page.getByRole("button", { name: "決定" }).click();
      await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    };
    await answer();
    await admin.post(`/admin/rounds/${round.roundId}/next`, { currentGameId: q1.gameId });
    await expect(a.page.getByText(q2.name)).toBeVisible({ timeout: 15_000 });
    await answer();

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");
    const rCard = roundCard(adm, round.name);
    const header = rCard.locator("header");
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    await expect(header).toContainText("3 問中 2 問目を出しています");
    await rCard.getByRole("button", { name: "ここで終了" }).click();
    await expect(confirm).toContainText(`ラウンド「${round.name}」をここで終了します。`);
    await expect(confirm).toContainText("終わった 1 問: ポイントはそのまま残ります");
    await expect(confirm).toContainText(`出している「${q2.name}」: 今の答えで終了し、ポイントが入ります`);
    await expect(confirm).toContainText("まだ出していない 1 問: 出さずに終わります");
    // ゲームの一覧の読み直しが遅れている間も、終了したラウンドに「出題中」は出ない
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    await adm.route("**/api/admin/games", async (route) => {
      await held;
      await route.continue();
    });
    await acceptConfirm(adm);
    await expect(header.locator(".status")).toHaveText("終了");
    await expect(header).toContainText("3 問中 2 問で終了");
    await expect(rCard.locator("li").nth(0)).toContainText("終了");
    await expect(rCard).not.toContainText("出題中");
    release();
    await expect(rCard.locator("li").nth(1)).toContainText("終了");
    await adm.unroute("**/api/admin/games");
    await expect(rCard.getByRole("button", { name: "ここで終了" })).toHaveCount(0);
    expect([
      (await getGame(q1.gameId)).status,
      (await getGame(q2.gameId)).status,
      (await getGame(q3.gameId)).status,
    ]).toEqual(["confirmed", "confirmed", "draft"]);

    // 参加者の画面は開いたまま終わり、3 問目は出ない
    await expect(a.page.getByText(q2.name)).toHaveCount(0, { timeout: 15_000 });
    await expect(a.page.getByText(q3.name)).toHaveCount(0);
    expect(await homePoints(a.page)).toBe(15);
    const { settings } = await admin.get("/admin/settings");
    await admin.put("/admin/settings", { ...settings, gameResultsVisible: true });
    try {
      const { rounds } = await (await a.page.request.get("/api/game-results")).json();
      const result = rounds.find((r: { roundId: string }) => r.roundId === round.roundId);
      expect(result.games.map((g: { name: string }) => g.name)).toEqual([q1.name, q2.name]);
    } finally {
      await admin.put("/admin/settings", settings);
    }

    await rCard.getByRole("button", { name: "下書きに戻す" }).click();
    await acceptConfirm(adm);
    await expect(header.locator(".status")).toHaveText("下書き");
    expect([(await getGame(q1.gameId)).status, (await getGame(q2.gameId)).status]).toEqual(["draft", "draft"]);
    expect(await homePoints(a.page)).toBe(0);
  });

  test("P2 終了できない問題があるラウンドを「ここで終了」すると、その問題の答えが消えることと、元に戻せないことが確認に出る（#452）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "切り上げ 二郎");
    const quiz = await createQuiz("終われる問題", 10);
    const number = await createGame({ format: "number", name: "正解の数が無い問題" });
    const { round } = await admin.post("/admin/rounds", {
      name: unique("まとめて切り上げ"),
      gameIds: [quiz.gameId, number.gameId],
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");
    const rCard = roundCard(adm, round.name);
    await expect(rCard.locator("header .status")).toHaveText("開催中");
    // 管理画面を開いた後に届いた答えも、確認の数に入る
    await answer(a.page, number.gameId, { value: 50 });
    await waitForAnswers(admin, number.gameId, (answers) => answers.length === 1);
    await rCard.getByRole("button", { name: "ここで終了" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText(
      `出している「${number.name}」: 終了できないので、ポイントは入らず、1 人の答えも消えます（元に戻せません）`,
    );
    await acceptConfirm(adm);
    await expect(rCard.locator("header .status")).toHaveText("終了");
    expect(await getGame(number.gameId)).toMatchObject({ status: "draft", storedAnswerCount: 0 });
  });

  test("P2 古い画面からラウンドを下書きに戻そうとすると断って読み直し、終了した抽選があれば、確認に引き直しになることが出る（#420）", async ({
    browser,
  }) => {
    const lottery = await createGame({ format: "lottery", name: "戻す抽選", ranks: [{ from: 1, to: 1, points: 30 }] });
    const quiz = await createQuiz("抽選の次の問題", 5);
    const { round } = await admin.post("/admin/rounds", {
      name: unique("抽選から 1 問ずつ"),
      mode: "sequential",
      gameIds: [lottery.gameId, quiz.gameId],
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");
    const rCard = roundCard(adm, round.name);
    const header = rCard.locator("header");
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    const pause = rCard.getByRole("button", { name: "下書きに戻す" });
    await expect(header).toContainText("2 問中 1 問目を出しています");

    // ほかの端末で次の問題へ進んだ後、1 問目のままの画面から下書きに戻そうとすると、断って今の問題に読み直す
    await admin.post(`/admin/rounds/${round.roundId}/next`, { currentGameId: lottery.gameId });
    await pause.click();
    await expect(confirm).not.toContainText("ポイント");
    const alerted = adm.waitForEvent("dialog").then(async (d) => {
      const message = d.message();
      await d.accept();
      return message;
    });
    await acceptConfirm(adm);
    expect(await alerted).toContain("ラウンドの状態が変わりました");
    await expect(header).toContainText("2 問中 2 問目を出しています");
    expect([(await getGame(lottery.gameId)).status, (await getGame(quiz.gameId)).status]).toEqual([
      "confirmed",
      "open",
    ]);

    // もう一度押すと、ポイントが消えることと引き直しになることが出る
    await pause.click();
    await expect(confirm).toContainText("終了した 1 問で入ったポイントが消えます。");
    await expect(confirm).toContainText("引き直しになります（発表した後は下書きに戻さないでください）");
    await acceptConfirm(adm);
    await expect(header.locator(".status")).toHaveText("下書き");

    // 最後まで終えたラウンドを下書きに戻すときも、引き直しになることが出る
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    await admin.post(`/admin/rounds/${round.roundId}/next`, { currentGameId: lottery.gameId });
    await admin.post(`/admin/rounds/${round.roundId}/confirm`);
    // 終了した直後はゲームの一覧が古いことがあるので、抽選がまだ開催中に見える状態で確かめる
    await adm.route("**/api/admin/games", async (route) => {
      const response = await route.fetch();
      const body = await response.json();
      for (const g of body.games) if (g.gameId === lottery.gameId) g.status = "open";
      await route.fulfill({ response, json: body });
    });
    await adm.reload();
    await expect(header.locator(".status")).toHaveText("終了");
    await rCard.getByRole("button", { name: "下書きに戻す" }).click();
    await expect(confirm).toContainText("引き直しになります（発表した後は下書きに戻さないでください）");
    // 差し替えの途中でテストが終わって失敗しないよう、終わるのを待ってやめる
    await adm.unrouteAll({ behavior: "wait" });
    await acceptConfirm(adm);
    await expect(header.locator(".status")).toHaveText("下書き");
  });

  test("P1 制限時間を決めたラウンドは、参加者と管理画面に残り時間が出て、時間になると幹事が押さなくても終了の時刻で終わり、参加者に時間切れが出る（#380）", async ({
    browser,
  }) => {
    // 制限時間を 1 分にして待つ
    test.setTimeout(180_000);
    const a = await participant(browser, admin, "時間 七郎");
    const q1 = await createQuiz("時間の 1 問目", 10);
    const q2 = await createQuiz("時間の 2 問目", 5);
    const name = unique("時間のラウンド");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");

    // 作るときに、制限時間（分）を入れる
    await adm.getByRole("button", { name: "ラウンドを作る" }).click();
    const dialog = adm.locator("dialog[open]");
    await dialog.getByLabel("名前").fill(name);
    await dialog.getByLabel("制限時間（分）").fill("1");
    for (const g of [q1, q2]) {
      await dialog.locator("li", { hasText: g.name }).getByRole("button", { name: "追加" }).click();
    }
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    const rCard = roundCard(adm, name);
    await expect(rCard.locator("header")).toContainText("制限時間 1 分");

    // 開始すると、管理画面のカードと参加者の画面に残り時間が出る
    await rCard.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(rCard.getByRole("timer")).toContainText(/残り 0:[0-5]\d/);
    await a.page.goto("/game");
    await expect(a.page.getByRole("timer")).toContainText(/残り 0:[0-5]\d/);
    await a.page.locator("li.round-game").nth(0).getByRole("button", { name: "北海道", exact: true }).click();
    await a.page.locator("li.round-game").nth(0).getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toHaveCount(1);
    // 2 問目は、選ぶだけで「決定」しない（#431）
    await a.page.locator("li.round-game").nth(1).getByRole("button", { name: "北海道", exact: true }).click();
    await expect(a.page.locator("main")).toContainText("未決定 1 問");

    // 時間になると、どちらの画面も開いたまま終わりに変わる（幹事は何も押さない）
    await expect(a.page.getByText("時間になったので終わりました")).toBeVisible({ timeout: 90_000 });
    await expect(rCard.locator("header .status")).toHaveText("終了", { timeout: 30_000 });
    const round = (await admin.get("/admin/rounds")).rounds.find((r: { name: string }) => r.name === name);
    expect(round.status).toBe("confirmed");
    // 終了の時刻は、押した時刻ではなく制限時間になった時刻
    expect(Date.parse(round.confirmedAt) - Date.parse(round.openedAt)).toBe(60_000);
    expect((await getGame(q1.gameId)).confirmedAt).toBe(round.confirmedAt);
    // 決定していない 2 問目の答えは送られず、点も入らない
    expect((await getGame(q1.gameId)).storedAnswerCount).toBe(1);
    expect((await getGame(q2.gameId)).storedAnswerCount).toBe(0);
    expect(await homePoints(a.page)).toBe(10);
  });

  test("P1 ゲームの答え：編集画面で答えの文章と画像を入れると、終わるまでは出ず、制限時間で終わった後に参加者のゲームの画面とゲームの結果に出る（#481）", async ({
    browser,
  }) => {
    test.setTimeout(180_000);
    const a = await participant(browser, admin, "答え 一郎");
    const q1 = await createQuiz("答えのある問題");
    const q2 = await createQuiz("答えの無い問題");
    const { page: adm } = await adminPage(browser);

    // 編集画面で、答えの文章と画像を入れる
    await adm.goto("/admin/games");
    await gameCard(adm, q1.name).getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.getByRole("textbox", { name: "答え（任意）" }).fill("正解は北海道です");
    await form
      .locator(".field", { hasText: "答えの画像" })
      .locator("input[type=file]")
      .setInputFiles({ name: "answer.jpg", mimeType: "image/jpeg", buffer: await jpeg(adm, "#2980b9") });
    const save = form.getByRole("button", { name: "保存" });
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await save.click();
    await expect(form).toHaveCount(0, { timeout: 20_000 });
    const saved = await mustGetGame(q1.gameId);
    expect(saved.answerText).toBe("正解は北海道です");
    expect(saved.answerImageId).toBeTruthy();

    // プレビューで、終わった後の答えの見え方を確かめられる
    await gameCard(adm, q1.name).getByRole("button", { name: "プレビュー" }).click();
    const preview = adm.locator("dialog.game-preview-dialog[open]");
    await preview.getByRole("button", { name: "終わった後の答えを見る" }).click();
    await expect(preview.locator(".game-reveals")).toContainText(`答え: ${q1.name}正解は北海道です`);
    await preview.getByRole("button", { name: "閉じる" }).click();

    const roundName = unique("答えのラウンド");
    const { round } = await admin.post("/admin/rounds", {
      name: roundName,
      gameIds: [q1.gameId, q2.gameId],
      timeLimitSeconds: 30,
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    await a.page.goto("/game");
    await expect(a.page.getByRole("timer")).toBeVisible();
    // 開催中は答えを出さない
    await expect(a.page.locator(".game-reveals")).toHaveCount(0);

    // 時間になると、開いたままの画面に、答えを入れた問題の答えだけが出る
    await expect(a.page.getByText("時間になったので終わりました")).toBeVisible({ timeout: 90_000 });
    const reveals = a.page.locator(".game-reveals");
    const checkReveals = async () => {
      await expect(reveals.locator("h2")).toHaveText(`答え: ${roundName}`);
      await expect(reveals.locator("h3")).toHaveText([q1.name]);
      await expect(reveals).toContainText("正解は北海道です");
      const img = reveals.getByRole("img", { name: "答えの画像" });
      await expect(img).toBeVisible();
      await expect.poll(() => img.evaluate((el: HTMLImageElement) => el.naturalWidth)).toBeGreaterThan(0);
    };
    await checkReveals();
    // 読み込み直しても、次のゲームが始まるまでは出したまま
    await a.page.reload();
    await checkReveals();

    // ゲームの結果にも、答えの文章と画像が出る
    await updateSettings(admin, { gameResultsVisible: true });
    await a.page.goto("/standings");
    const card = a.page.locator(".round-result", { hasText: roundName }).locator(".game-result", { hasText: q1.name });
    await expect(card.locator(".game-result-answer")).toContainText("正解は北海道です");
    await expect(card.getByRole("img", { name: "答えの画像" })).toBeVisible();
    await expect(
      a.page.locator(".round-result", { hasText: roundName }).locator(".game-result", { hasText: q2.name }),
    ).not.toContainText("正解は北海道です");
  });

  test("P2 開始中のラウンドの制限時間を編集すると、管理画面と、開いたままの参加者の画面の残り時間が変わり、外すと消える（#431）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "時間 九郎");
    const q = await createQuiz("時間を直す問題");
    const { round } = await admin.post("/admin/rounds", {
      name: unique("時間を直すラウンド"),
      gameIds: [q.gameId],
      timeLimitSeconds: 300,
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    await a.page.goto("/game");
    await expect(a.page.getByRole("timer")).toContainText(/残り (5:00|4:\d\d)/);
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");
    const rCard = roundCard(adm, round.name);
    await expect(rCard.getByRole("timer")).toContainText(/残り (5:00|4:\d\d)/);

    const dialog = adm.locator("dialog[open]");
    const setLimit = async (minutes: string) => {
      await rCard.getByRole("button", { name: "編集", exact: true }).first().click();
      await dialog.getByLabel("制限時間（分）").fill(minutes);
      await dialog.getByRole("button", { name: "保存" }).click();
      await expect(dialog).toHaveCount(0);
    };
    // 延ばすと、開始した時刻から数え直す（参加者は画面を開いたまま）
    await setLimit("30");
    await expect(rCard.getByRole("timer")).toContainText(/残り (30:00|2[89]:\d\d)/);
    await expect(a.page.getByRole("timer")).toContainText(/残り (30:00|2[89]:\d\d)/, { timeout: 15_000 });
    // 終わる時刻は、編集した時刻ではなく開始した時刻の 30 分後
    const minutesFromOpen = async () => {
      const live = (await admin.get("/admin/rounds")).rounds.find(
        (r: { roundId: string }) => r.roundId === round.roundId,
      );
      return (Date.parse(live.endsAt) - Date.parse(live.openedAt)) / 60_000;
    };
    await expect.poll(minutesFromOpen).toBe(30);
    // 空欄にすると制限時間が無くなり、ラウンドは開催中のまま
    await setLimit("");
    await expect(rCard.getByRole("timer")).toHaveCount(0);
    await expect(a.page.getByRole("timer")).toHaveCount(0, { timeout: 15_000 });
    await expect(a.page.getByRole("heading", { name: q.name })).toBeVisible();
    await expect(rCard.locator("header .status")).toHaveText("開催中");
  });

  test("P1 答えを出す時間：1 問ずつ出すラウンドで時間になると、決めた秒数だけ答え（多数決は人数と多数派・少数派。#487）と次の問題までの残り時間が出てから次の問題に切り替わり、最後の問題はすぐ終わって答えが出る（#482）", async ({
    browser,
  }) => {
    // 1 問ごとに 30 秒 + 答え 10 秒、2 問分待つ
    test.setTimeout(180_000);
    const a = await participant(browser, admin, "答え 二郎");
    const make = async (name: string, answerText: string) => {
      const { game } = await admin.post("/admin/games", {
        format: "quiz",
        name: unique(name),
        answerText,
        choices: [
          { text: "北海道", points: 10 },
          { text: "沖縄", points: 0 },
        ],
      });
      return game as Game;
    };
    // 1 問目は多数決（正解が無いので、人数と多数派・少数派を答えとして出す。#487）
    const { game: q1 } = (await admin.post("/admin/games", {
      format: "majority",
      name: unique("答え順 1"),
      answerText: "1 問目は犬派が多い",
      choices: [
        { text: "犬派", points: 0 },
        { text: "猫派", points: 0 },
      ],
      majorityPoints: 10,
      minorityPoints: 0,
    })) as { game: Game };
    const q2 = await make("答え順 2", "2 問目の答えは北海道");
    const name = unique("答えを出すラウンド");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");

    // 答えを出す時間は、1 問ずつ出すラウンドで制限時間があるときだけ入れられる
    await adm.getByRole("button", { name: "ラウンドを作る" }).click();
    const dialog = adm.locator("dialog[open]");
    await dialog.getByLabel("名前").fill(name);
    await dialog.getByRole("radio", { name: /1 問ずつ出す/ }).check();
    await expect(dialog.getByLabel("答えを出す時間（秒）")).toHaveCount(0);
    await dialog.getByLabel(/^（秒）/).fill("30");
    // 上限（300 秒）より大きい数は、上限になる
    await dialog.getByLabel("答えを出す時間（秒）").fill("301");
    await expect(dialog.getByLabel("答えを出す時間（秒）")).toHaveValue("300");
    await dialog.getByLabel("答えを出す時間（秒）").fill("10");
    for (const g of [q1, q2]) {
      await dialog.locator("li", { hasText: g.name }).getByRole("button", { name: "追加" }).click();
    }
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    const rCard = roundCard(adm, name);
    await expect(rCard.locator("header")).toContainText("1 問ごとの制限時間 30 秒・答えを 10 秒");

    await rCard.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await a.page.goto("/game");
    await expect(a.page.getByRole("heading", { name: q1.name })).toBeVisible();
    await expect(a.page.locator(".game-reveals")).toHaveCount(0);
    await a.page.getByRole("button", { name: "犬派", exact: true }).click();
    await a.page.getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();

    // 時間になると、1 問目の答えと、次の問題までの残り時間が出る（管理画面のカードも同じ）
    const timer = a.page.getByRole("timer");
    await expect(timer).toContainText(/次の問題まで 0:\d\d（\d+:\d\d(:\d\d)? に出ます）/, { timeout: 45_000 });
    await expect(a.page.locator("main")).toContainText(
      "時間になりました。次の問題が出るまで、答えを確かめてください。",
    );
    const reveals = a.page.locator(".game-reveals");
    await expect(reveals.locator("h2")).toHaveText(`答え: ${q1.name}`);
    await expect(reveals).toContainText("1 問目は犬派が多い");
    // 多数決は、多数派・少数派と選択肢ごとの人数（自分の選択に「あなた」。名前は出ない）
    await expect(reveals.locator(".game-reveal-majority")).toHaveText("多数派: 犬派 / 少数派: 猫派");
    const counts = reveals.locator(".majority-counts li");
    await expect(counts).toHaveText([/^犬派あなた.*1 人$/, /^猫派.*0 人$/]);
    await expect(counts.nth(0)).toHaveClass(/mine/);
    await expect(rCard.locator("header")).toContainText("2 問中 1 問目の答えを出しています");
    await expect(rCard.getByRole("timer")).toContainText("次の問題まで");
    const round = (await admin.get("/admin/rounds")).rounds.find((r: { name: string }) => r.name === name);
    expect(Date.parse(round.revealEndsAt) - Date.parse(round.endsAt)).toBe(10_000);
    expect((await getGame(q1.gameId)).status).toBe("confirmed");
    expect((await getGame(q2.gameId)).status).toBe("draft");

    // 10 秒たつと、参加者の画面も管理画面も、開いたまま 2 問目に切り替わる
    await expect(a.page.getByRole("heading", { name: q2.name })).toBeVisible({ timeout: 20_000 });
    await expect(reveals).toHaveCount(0);
    await expect(rCard.locator("header")).toContainText("2 問中 2 問目を出しています", { timeout: 20_000 });

    // 最後の問題は、時間になったら待たずにラウンドが終わり、全問の答えが出る
    await expect(a.page.getByText("時間になったので終わりました")).toBeVisible({ timeout: 45_000 });
    await expect(reveals.locator("h2")).toHaveText(`答え: ${name}`);
    await expect(reveals.locator("h3")).toHaveText([q1.name, q2.name]);
    await expect(rCard.locator("header .status")).toHaveText("終了", { timeout: 30_000 });
  });

  test("P1 1 問ずつ出すラウンドの制限時間は 1 問ごとで、時間になると参加者と管理画面が次の問題に自動で切り替わり、最後の問題で終わる。下書きに戻すと全部戻る。30 秒から決められる（#421・#444）", async ({
    browser,
  }) => {
    // 1 問ごとに 30 秒、2 問分待つ
    test.setTimeout(180_000);
    const a = await participant(browser, admin, "時間 八郎");
    const [q1, q2] = [await createQuiz("時間順 1", 10), await createQuiz("時間順 2", 5)];
    const name = unique("時間 1 問ずつ");
    const offset = await serverClockOffset();
    const serverNow = () => Date.now() + offset;
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");

    // 出し方を「1 問ずつ出す」にすると、制限時間は 1 問ごとになる
    await adm.getByRole("button", { name: "ラウンドを作る" }).click();
    const dialog = adm.locator("dialog[open]");
    await dialog.getByLabel("名前").fill(name);
    await expect(dialog.getByLabel("制限時間（分）")).toBeVisible();
    await expect(dialog.getByLabel("1 問ごとの制限時間（分）")).toHaveCount(0);
    await dialog.getByRole("radio", { name: /1 問ずつ出す/ }).check();
    // 短すぎる時間は、理由が出て保存できない
    await dialog.getByLabel(/^（秒）/).fill("29");
    await expect(dialog.locator(".error")).toContainText("30 秒〜180 分にしてください");
    await expect(dialog.getByRole("button", { name: "保存" })).toBeDisabled();
    // 大きすぎる秒は、黙って小さくせずに理由を出す（#448）
    await dialog.getByLabel(/^（秒）/).fill("10801");
    await expect(dialog.locator(".error")).toContainText("30 秒〜180 分にしてください");
    // 60 以上の秒は、分に直して保存する（#448）
    await dialog.getByLabel(/^（秒）/).fill("90");
    await expect(dialog.locator(".error")).toHaveCount(0);
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    const rCard = roundCard(adm, name);
    await expect(rCard.locator("header")).toContainText("1 問ごとの制限時間 1 分 30 秒");
    await rCard.getByRole("button", { name: "編集", exact: true }).click();
    await expect(dialog.getByLabel("1 問ごとの制限時間（分）")).toHaveValue("1");
    await dialog.getByLabel("1 問ごとの制限時間（分）").fill("");
    await dialog.getByLabel(/^（秒）/).fill("30");
    await expect(dialog.locator(".error")).toHaveCount(0);
    for (const g of [q1, q2]) {
      await dialog.locator("li", { hasText: g.name }).getByRole("button", { name: "追加" }).click();
    }
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);
    await expect(rCard.locator("header")).toContainText("1 問ごとの制限時間 30 秒");
    // 編集で開き直しても、同じ時間が入っている
    await rCard.getByRole("button", { name: "編集", exact: true }).click();
    await expect(dialog.getByLabel("1 問ごとの制限時間（分）")).toHaveValue("");
    await expect(dialog.getByLabel(/^（秒）/)).toHaveValue("30");
    await dialog.getByRole("button", { name: "キャンセル" }).click();

    await rCard.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(rCard.locator("header")).toContainText("2 問中 1 問目を出しています");
    await expect(rCard.getByRole("timer")).toContainText(/残り 0:[0-3]\d（\d+:\d\d に次の問題へ）/);
    await a.page.goto("/game");
    await expect(a.page.getByRole("heading", { name: q1.name })).toBeVisible();
    await a.page.getByRole("button", { name: "北海道", exact: true }).click();
    await a.page.getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-done-stamp")).toHaveCount(1);
    const body = await choiceOf(q1.gameId, "北海道");
    // 端末の時計が（サーバより）1 秒進んだ参加者。最初の読み直しは早すぎて空振りする（#448）
    const fast = await participant(browser, admin, "時間 時計が進む");
    await fast.page.addInitScript((ahead) => {
      const now = Date.now.bind(Date);
      Date.now = () => now() + ahead;
    }, offset + 1_000);
    // 5 秒ごとの確認で変わるのは時間の 3 秒後より後になるように、時間の 2 秒前に開く
    const firstEndsAt = Date.parse(
      (await admin.get("/admin/rounds")).rounds.find((r: { name: string }) => r.name === name).endsAt,
    );
    await fast.page.waitForTimeout(Math.max(0, firstEndsAt - serverNow() - 2_000));
    await fast.page.goto("/game");
    await expect(fast.page.getByRole("heading", { name: q2.name })).toBeVisible({ timeout: 10_000 });
    expect(serverNow() - firstEndsAt).toBeLessThan(3_000);

    // 時間になると、どちらの画面も開いたまま次の問題に変わり、残り時間を数え直す（幹事は何も押さない）
    await expect(a.page.getByRole("heading", { name: q2.name })).toBeVisible({ timeout: 90_000 });
    await expect(a.page.locator(".game-done-stamp")).toHaveCount(0);
    await expect(a.page.getByRole("timer")).toContainText(/残り 0:[0-3]\d/);
    await expect(rCard.locator("header")).toContainText("2 問中 2 問目を出しています", { timeout: 30_000 });
    await expect(rCard.getByRole("timer")).toContainText(/残り 0:[0-3]\d（\d+:\d\d に終了）/);
    const [g1, g2] = [await getGame(q1.gameId), await getGame(q2.gameId)];
    expect([g1.status, g2.status]).toEqual(["confirmed", "open"]);
    const roundOf = async () =>
      (await admin.get("/admin/rounds")).rounds.find((r: { name: string }) => r.name === name);
    const live = await roundOf();
    expect(live.status).toBe("open");
    // 1 問目は制限時間になった時刻で終わっている
    expect(Date.parse(g1.confirmedAt!) - Date.parse(live.openedAt)).toBe(30_000);
    const late = await a.page.request.put(`/api/game/${q1.gameId}/answer`, { data: body });
    expect(late.status()).toBe(409);

    // 最後の問題の時間になると、ラウンドも終わる
    await expect(a.page.getByText("時間になったので終わりました")).toBeVisible({ timeout: 90_000 });
    await expect(rCard.locator("header .status")).toHaveText("終了", { timeout: 30_000 });
    expect((await roundOf()).confirmedAt).toBe(live.endsAt);
    expect(await homePoints(a.page)).toBe(10);
    // ほかのゲームを開始できる（開催中の印が残っていない）
    const other = await createQuiz("時間の後の単独");
    await admin.post(`/admin/games/${other.gameId}/open`);
    await admin.post(`/admin/games/${other.gameId}/stop`);

    // 終了したラウンドを下書きに戻すと、全問が下書きに戻る
    await rCard.getByRole("button", { name: "下書きに戻す" }).click();
    await acceptConfirm(adm);
    await expect(rCard.locator("header .status")).toHaveText("下書き");
    expect([(await getGame(q1.gameId)).status, (await getGame(q2.gameId)).status]).toEqual(["draft", "draft"]);
  });

  test("P2 テストの後片付け（stopOpenGamesAndRounds）は、問題を出している途中の 1 問ずつ出すラウンドも下書きに戻す（#374）", async () => {
    const q1 = await createQuiz("片付け 1 問目");
    const q2 = await createQuiz("片付け 2 問目");
    const { round } = await admin.post("/admin/rounds", {
      name: unique("片付け 1 問ずつ"),
      mode: "sequential",
      gameIds: [q1.gameId, q2.gameId],
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);
    expect((await getGame(q1.gameId)).status).toBe("open");

    await stopOpenGamesAndRounds(admin);
    const after = (await admin.get("/admin/rounds")).rounds.find(
      (r: { roundId: string }) => r.roundId === round.roundId,
    );
    expect(after.status).toBe("draft");
    expect([(await getGame(q1.gameId)).status, (await getGame(q2.gameId)).status]).toEqual(["draft", "draft"]);
  });

  test("P2 終了できない問題を含むラウンドは、終了が押せず、カードに問題ごとの理由が出る", async ({ browser }) => {
    const quiz = await createQuiz("終われるクイズ");
    const { game: number } = await admin.post("/admin/games", {
      format: "number",
      name: unique("正解の無い数値予想"),
      ranks: [{ from: 1, to: 1, points: 10 }],
    });
    const { round } = await admin.post("/admin/rounds", {
      name: unique("終われないラウンド"),
      gameIds: [quiz.gameId, number.gameId],
    });
    await admin.post(`/admin/rounds/${round.roundId}/open`);

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");
    const card = roundCard(adm, round.name);
    const end = card.getByRole("button", { name: "終了", exact: true });
    await expect(end).toBeDisabled();
    // 理由はボタンの説明として結び付き、カードに文字で出る（終了できるゲームは出さない）
    await expect(end).toHaveAccessibleDescription(/正解の数を入れてから終了してください/);
    const problem = card.locator(".game-problem");
    await expect(problem).toContainText("終了できないゲームがあります");
    await expect(problem).toContainText(`「${number.name}」: 正解の数を入れてから終了してください`);
    await expect(problem).not.toContainText(quiz.name);
  });

  test("P2 作りかけのゲーム（選択肢の無いクイズ・合言葉の無い合言葉）は保存できるが、開始が押せず、理由がカードに出る", async ({
    browser,
  }) => {
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    // 選択肢を全部消しても保存できる（開始できないことを案内する）
    const name = unique("作りかけクイズ");
    await adm.getByRole("button", { name: "ゲームを作る" }).click();
    const dialog = adm.locator(".game-dialog");
    await dialog.getByLabel("名前").fill(name);
    while ((await dialog.getByRole("button", { name: /^選択肢 \d+ を削除$/ }).count()) > 0) {
      await dialog
        .getByRole("button", { name: /^選択肢 \d+ を削除$/ })
        .first()
        .click();
    }
    await expect(dialog).toContainText("選択肢が 2 個に満たないままでも保存できますが、開始できません。");
    await dialog.getByRole("button", { name: "保存" }).click();
    await expect(dialog).toHaveCount(0);

    const card = gameCard(adm, name);
    const start = card.getByRole("button", { name: "開始" });
    await expect(start).toBeDisabled();
    await expect(start).toHaveAccessibleDescription(/選択肢を 2 個以上入れてから開始してください/);
    await expect(card.locator(".game-problem")).toContainText("選択肢を 2 個以上入れてから開始してください");

    // 合言葉の無い合言葉も同じ。ラウンドに入れると、ラウンドの開始が押せず、ゲームごとの理由が出る
    const keyword = await createGame({ format: "keyword", name: "合言葉の無い宝探し" });
    await adm.reload();
    await expect(gameCard(adm, keyword.name).locator(".game-problem")).toContainText(
      "合言葉を入れてから開始してください",
    );
    const quiz = (await admin.get("/admin/games")).games.find((g: Game) => g.name === name);
    const { round } = await admin.post("/admin/rounds", {
      name: unique("作りかけのラウンド"),
      gameIds: [quiz.gameId, keyword.gameId],
    });
    await adm.goto("/admin/games/rounds");
    const rc = roundCard(adm, round.name);
    await expect(rc.getByRole("button", { name: "開始" })).toBeDisabled();
    await expect(rc.locator(".game-problem")).toContainText(`「${name}」: 選択肢を 2 個以上入れてから開始してください`);
    await expect(rc.locator(".game-problem")).toContainText(`「${keyword.name}」: 合言葉を入れてから開始してください`);
  });

  test("P2 枠の無い結果入力と、点数の範囲の無い投票は、開始できるが終了が押せず、理由がカードに出る", async ({
    browser,
  }) => {
    const result = await createGame({ format: "result", name: "枠の無い大会" });
    const vote = await createGame({ format: "vote", name: "範囲の無い投票" });
    const { page: adm } = await adminPage(browser);
    for (const [game, reason] of [
      [result, "枠を追加してから終了してください"],
      [vote, "点数の範囲を追加してから終了してください"],
    ] as const) {
      // 枠・範囲が無くても開始は押せる（点数は開始した後に決めてよい）
      await adm.goto("/admin/games");
      const card = gameCard(adm, game.name);
      const start = card.getByRole("button", { name: "開始" });
      await expect(start).toBeEnabled();
      await expect(card.locator(".game-problem")).toHaveCount(0);
      await start.click();
      await expect(card.locator(".status")).toHaveText("開催中");
      const end = card.getByRole("button", { name: "終了" });
      await expect(end).toBeDisabled();
      await expect(end).toHaveAccessibleDescription(new RegExp(reason));
      await expect(card.locator(".game-problem")).toContainText(reason);
      await admin.post(`/admin/games/${game.gameId}/stop`);
    }
  });
});

test.describe("ゲームの編集・プレビュー・一覧", () => {
  test("P2 開催中・終了したゲームを直すと参加者の画面とポイントに出て、プレビューでは答えを試せるが保存されず、点数は出ない", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, "編集 五郎");
    const quiz = await createQuiz("直す問題");
    await admin.post(`/admin/games/${quiz.gameId}/open`);
    const [hokkaido] = (await (await a.page.request.get("/api/game/current")).json()).games[0].choices;
    await answer(a.page, quiz.gameId, { choiceId: hokkaido.choiceId });
    await admin.post(`/admin/games/${quiz.gameId}/confirm`);
    expect(await homePoints(a.page)).toBe(10);

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, quiz.name);
    await card.getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    // 名前はラベルの「点数」と、範囲の案内（0〜100）をつなげたもの
    await form.getByRole("textbox", { name: /^点数/ }).first().fill("25");
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    await expect.poll(() => homePoints(a.page)).toBe(25);

    // プレビュー：参加者の画面と同じ部品で答えを試せるが、保存されず、点数は出ない
    await card.getByRole("button", { name: "プレビュー" }).click();
    const preview = adm.locator("dialog.game-preview-dialog[open]");
    await expect(preview.locator(".quiz-banner")).toContainText("問題が出ています");
    // 中身が出てから、出ないものを確かめる
    await expect(preview.getByRole("button", { name: "北海道", exact: true })).toBeVisible();
    // 点数（「25 点」など）は出さない
    await expect(preview).not.toContainText("点");
    await preview.getByRole("button", { name: "沖縄", exact: true }).click();
    await preview.getByRole("button", { name: "決定" }).click();
    await expect(preview.locator(".game-done-stamp")).toBeVisible();
    await preview.getByRole("button", { name: "閉じる" }).click();
    expect((await getGame(quiz.gameId)).storedAnswerCount).toBe(1);
    expect(await homePoints(a.page)).toBe(25);

    // 開催中のゲームも直せて、参加者の画面（お知らせ）にすぐ出る
    const live = await createQuiz("開催中に直す問題");
    await admin.post(`/admin/games/${live.gameId}/open`);
    await a.page.goto("/");
    await expect(a.page.locator(".quiz-banner")).toContainText(live.name);
    await adm.reload();
    await gameCard(adm, live.name).getByRole("button", { name: "編集" }).click();
    const renamed = unique("開催中に直した問題");
    await form.getByLabel("名前", { exact: true }).fill(renamed);
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    await expect(a.page.locator(".quiz-banner")).toContainText(renamed, { timeout: 15_000 });
    await admin.post(`/admin/games/${live.gameId}/stop`);

    // 合言葉のプレビュー：合言葉は出ないが、試すと正解か分かる。保存はしない
    const keyword = "ひみつのことば";
    const { game: kw } = await admin.post("/admin/games", {
      format: "keyword",
      name: unique("合言葉のプレビュー"),
      keyword,
      ranks: [{ from: 1, to: 3, points: 10 }],
    });
    await adm.reload();
    await gameCard(adm, kw.name).getByRole("button", { name: "プレビュー" }).click();
    const input = preview.getByRole("textbox");
    await expect(input).toBeVisible();
    await expect(preview).not.toContainText(keyword);
    await input.fill("ちがうことば");
    await preview.getByRole("button", { name: "送る" }).click();
    await expect(preview.locator(".game-keyword-result.wrong")).toBeVisible();
    await input.fill(keyword);
    await preview.getByRole("button", { name: "送る" }).click();
    await expect(preview).toContainText("正解です！");
    expect((await getGame(kw.gameId)).storedAnswerCount).toBe(0);
  });

  test("P2 一覧は新しい順に「第 N ゲーム」の番号が付き、状態の絞り込みを覚え、開催中でなければ削除できる", async ({
    browser,
  }) => {
    const older = await createQuiz("先に作った問題");
    const newer = await createQuiz("後に作った問題");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");

    // 新しいゲームが上。番号は作った順（一覧が出てから読む）
    await expect(gameCard(adm, older.name)).toBeVisible();
    await expect(gameCard(adm, newer.name)).toBeVisible();
    const names = await adm.locator("article.game-card h2.game-name").allTextContents();
    expect(names.indexOf(newer.name)).toBeGreaterThanOrEqual(0);
    expect(names.indexOf(newer.name)).toBeLessThan(names.indexOf(older.name));
    const numberOf = async (name: string) =>
      Number((await gameCard(adm, name).locator("header").textContent())?.match(/第 (\d+) ゲーム/)?.[1]);
    expect(await numberOf(newer.name)).toBe((await numberOf(older.name)) + 1);

    // 開催中のゲームは削除できない（同じ所に「下書きに戻す」が出る）
    await admin.post(`/admin/games/${newer.gameId}/open`);
    await adm.reload();
    await expect(gameCard(adm, newer.name).getByRole("button", { name: "削除" })).toHaveCount(0);
    await expect(gameCard(adm, newer.name).getByRole("button", { name: "下書きに戻す" })).toBeVisible();
    await expect(admin.del(`/admin/games/${newer.gameId}`)).rejects.toThrow(CONFLICT);
    await admin.post(`/admin/games/${newer.gameId}/stop`);

    // 下書きは削除できる
    await adm.reload();
    await gameCard(adm, older.name).getByRole("button", { name: "削除" }).click();
    await acceptConfirm(adm);
    await expect(gameCard(adm, older.name)).toHaveCount(0);
    expect(await getGame(older.gameId)).toBeUndefined();

    // 状態の絞り込み：下書きを隠すと出なくなり、読み込み直しても隠したまま
    const draftFilter = adm.getByRole("button", { name: /^下書き（\d+）$/ });
    await draftFilter.click();
    await expect(draftFilter).toHaveAttribute("aria-pressed", "false");
    await expect(gameCard(adm, newer.name)).toHaveCount(0);
    await expect(adm.getByText(/\d+ 件を非表示にしています。/)).toBeVisible();
    await adm.reload();
    await expect(draftFilter).toHaveAttribute("aria-pressed", "false");
    await expect(gameCard(adm, newer.name)).toHaveCount(0);
    await draftFilter.click();
    await expect(gameCard(adm, newer.name)).toBeVisible();
  });

  test("P2 2 つの管理画面で同じゲームを直すと、後から保存した方は上書きせずに知らせる", async ({ browser }) => {
    const quiz = await createQuiz("同時に直す問題");
    const first = await adminPage(browser);
    const second = await adminPage(browser);
    const open = async (page: Page) => {
      await page.goto("/admin/games");
      await gameCard(page, quiz.name).getByRole("button", { name: "編集" }).click();
      return page.locator("dialog.game-dialog[open]");
    };
    const [form1, form2] = [await open(first.page), await open(second.page)];

    const name1 = unique("先に直した名前");
    await form1.getByLabel("名前", { exact: true }).fill(name1);
    await form1.getByRole("button", { name: "保存" }).click();
    await expect(form1).toHaveCount(0);

    await form2.getByLabel("名前", { exact: true }).fill(unique("後から直した名前"));
    await form2.getByRole("button", { name: "保存" }).click();
    await expect(form2.locator(".error")).toContainText("ほかの画面でこのゲームが変更されました");
    expect((await getGame(quiz.gameId)).name).toBe(name1);
  });
});

/** ゲームを下書きで作る（作るときの本文をそのまま送る。名前は unique() で変える） */
async function createGame(body: Record<string, unknown> & { name: string }): Promise<Game> {
  const { game } = await admin.post("/admin/games", { ...body, name: unique(body.name) });
  return game;
}

test.describe("形式別", () => {
  test("P1 数値予想：正解の数を入れないと終了できず、終了後は近い順の順位と点数がホームに出る", async ({ browser }) => {
    const a = await participant(browser, admin, unique("予想 一郎"));
    const b = await participant(browser, admin, unique("予想 二郎"));
    const game = await createGame({
      format: "number",
      name: "飴の数",
      ranks: [
        { from: 1, to: 1, points: 10 },
        { from: 2, to: 3, points: 5 },
      ],
    });
    await admin.post(`/admin/games/${game.gameId}/open`);

    await a.page.goto("/");
    await expect(a.page.locator(".quiz-banner")).toContainText("問題が出ています");
    await a.page.goto("/game");
    await a.page.getByRole("textbox", { name: /^予想する数/ }).fill("40");
    await a.page.getByRole("button", { name: "決定" }).click();
    // 決定した後は答え直せない
    await expect(a.page.locator(".game-number-mine")).toHaveText("40");
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await expect(a.page.getByRole("textbox", { name: /^予想する数/ })).toHaveCount(0);
    await answer(b.page, game.gameId, { value: 42 });

    // 正解の数が無いうちは終了できず、理由が出る
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, game.name);
    const end = card.getByRole("button", { name: "終了" });
    await expect(end).toBeDisabled();
    await expect(end).toHaveAccessibleDescription(/正解の数を入れてから終了してください/);
    await expect(card).toContainText("未設定（「編集」で入れると終了できます）");

    await card.getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.getByRole("textbox", { name: /^正解の数/ }).fill("43");
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    await expect(card).toContainText("正解の数: 43");
    await end.click();
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("終了");

    // 差が 3 の a は 2 位で 5 点、差が 1 の b は 1 位で 10 点
    await a.page.goto("/");
    await expect(awardOf(a.page, game.name)).toContainText("2 位（予想 40）");
    await expect(awardOf(a.page, game.name)).toContainText("+5");
    await b.page.goto("/");
    await expect(awardOf(b.page, game.name)).toContainText("1 位（予想 42）");
    await expect(awardOf(b.page, game.name)).toContainText("+10");

    // 幹事の「回答者を見る」に、近い順の順位・答え・差・点数が出る
    const answers = await openAnswers(adm, game.name);
    await expect(answers).toContainText("正解: 43");
    const rows = answers.locator(".game-number-answers tbody tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator("td")).toHaveText(["1 位", "42", "1", new RegExp(b.user.name), "10 点"]);
    await expect(rows.nth(1).locator("td")).toHaveText(["2 位", "40", "3", new RegExp(a.user.name), "5 点"]);
  });

  test("P1 数値予想：正解を超えたらアウトをオンにすると、超えた人は 0 点で、回答者を見るにオーバーと出る（#372）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("超過 一郎"));
    const b = await participant(browser, admin, unique("超過 二郎"));
    const game = await createGame({
      format: "number",
      name: "間違いはいくつ",
      ranks: [{ from: 1, to: 2, points: 10 }],
      correctNumber: 7,
    });

    // 編集画面のスイッチでオンにする。カードにも出る
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, game.name);
    await card.getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    const over = form.getByRole("switch", { name: /正解を超えたらアウト/ });
    await expect(over).not.toBeChecked();
    await over.check();
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    await expect(card).toContainText("正解の数: 7（超えたらアウト）");

    await admin.post(`/admin/games/${game.gameId}/open`);
    // a は 6（差 1）、b は 8（差 1 だが超えている）
    await answer(a.page, game.gameId, { value: 6 });
    await answer(b.page, game.gameId, { value: 8 });
    await adm.goto("/admin/games");
    await card.getByRole("button", { name: "終了" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText("正解を超えた人はアウト（0 点）です。");
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("終了");

    await a.page.goto("/");
    await expect(awardOf(a.page, game.name)).toContainText("1 位（予想 6）");
    await b.page.goto("/");
    await expect(awardOf(b.page, game.name)).toHaveCount(0);

    // 回答者を見るでは、アウトの人は順位の付いた人の後に「オーバー」と出る
    const answers = await openAnswers(adm, game.name);
    await expect(answers).toContainText("正解: 7（超えたらアウト）");
    const rows = answers.locator(".game-number-answers tbody tr");
    await expect(rows).toHaveCount(2);
    await expect(rows.nth(0).locator("td")).toHaveText(["1 位", "6", "1", new RegExp(a.user.name), "10 点"]);
    await expect(rows.nth(1).locator("td")).toHaveText(["オーバー", "8", "1", new RegExp(b.user.name), "0 点"]);
  });

  test("P1 投票：名前・二つ名で絞り込めて自分は選べず、参加者には票が見えず、幹事には集計が見える", async ({
    browser,
  }) => {
    // 投票の候補は、ランキングの「名前を伏せる」に関係なく名前を出す
    await updateSettings(admin, { rankingVisible: true, rankingHideNames: true });
    const a = await participant(browser, admin, unique("投票 一郎"));
    const b = await participant(browser, admin, unique("投票 二郎"));
    const c = await participant(browser, admin, unique("投票 三郎"));
    const game = await createGame({
      format: "vote",
      name: "ベストドレッサー",
      ranks: [{ from: 1, to: 1, points: 30 }],
      voterPoints: 5,
    });
    await admin.post(`/admin/games/${game.gameId}/open`);

    await a.page.goto("/");
    await expect(a.page.locator(".quiz-banner")).toContainText("投票受付中");
    await a.page.goto("/game");
    const search = a.page.getByRole("searchbox", { name: "名前・二つ名で探す" });
    const list = a.page.locator(".game-vote-list");
    // 自分は候補に出ない
    await search.fill(a.user.name);
    await expect(a.page.getByText("見つかりません。")).toBeVisible();
    // 二つ名で絞り込める（二つ名は全員で重ならない）。名前は伏せずに出る
    await search.fill(b.user.epithet);
    await expect(list.getByRole("button")).toHaveCount(1);
    await expect(list).toContainText(b.user.name);
    await list.getByRole("button").click();
    await a.page.locator(".game-decide-bar").getByRole("button", { name: "決定" }).click();
    await expect(a.page.locator(".game-vote-mine")).toContainText(b.user.name);
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await answer(c.page, game.gameId, { targetUserId: b.user.userId });

    // 参加者には、票数も、ほかの人の投票先も見えない。画面に出ないことに加え、参加者に返る内容にも含まれない
    await a.page.reload();
    await expect(a.page.locator(".game-vote-mine")).toContainText(b.user.name);
    await expect(a.page.locator("main")).not.toContainText(/\d+\s*票/);
    await expect(a.page.locator("main")).not.toContainText(c.user.name);
    await expect(a.page.locator(".game-voters")).toHaveCount(0);
    const [current] = (await (await a.page.request.get("/api/game/current")).json()).games;
    expect(current.myTargetUserId).toBe(b.user.userId);
    expect(JSON.stringify(current)).not.toContain(c.user.userId);
    expect(Object.keys(current)).not.toEqual(expect.arrayContaining(["votes"]));
    expect(Object.keys(current)).not.toEqual(expect.arrayContaining(["answers"]));

    // 幹事には、順位・票数・点数と、投票した人が見える
    const { page: adm } = await adminPage(browser);
    const dialog = await openAnswers(adm, game.name);
    const row = dialog.locator("tr", { hasText: b.user.name });
    await expect(row.locator("td").nth(0)).toHaveText("1 位");
    await expect(row.locator("td").nth(2)).toHaveText("2");
    await expect(row.locator("td").nth(3)).toHaveText("30 点");
    await expect(row.locator(".game-voters")).toContainText(a.user.name);
    await expect(row.locator(".game-voters")).toContainText(c.user.name);

    await admin.post(`/admin/games/${game.gameId}/confirm`);
    await b.page.goto("/");
    await expect(awardOf(b.page, game.name)).toContainText("1 位（2 票）");
    await expect(awardOf(b.page, game.name)).toContainText("+30");
    await a.page.goto("/");
    await expect(awardOf(a.page, game.name)).toContainText("投票");
    await expect(awardOf(a.page, game.name)).toContainText("+5");
  });

  test("P1 合言葉：不正解なら何度でも試せ、表記ゆれでも正解になり、正解した後は送れない", async ({ browser }) => {
    const a = await participant(browser, admin, unique("合言葉 一郎"));
    const b = await participant(browser, admin, unique("合言葉 二郎"));
    const game = await createGame({
      format: "keyword",
      name: "会場の合言葉",
      keyword: "パーティー",
      ranks: [{ from: 1, to: 3, points: 10 }],
    });
    await admin.post(`/admin/games/${game.gameId}/open`);

    await a.page.goto("/");
    await expect(a.page.locator(".quiz-banner")).toContainText("合言葉を受付中");
    await a.page.goto("/game");
    const input = a.page.getByRole("textbox", { name: "合言葉" });
    await input.fill("パーテー");
    await a.page.getByRole("button", { name: "送る" }).click();
    await expect(a.page.getByText("ちがいます。もう一度どうぞ。")).toBeVisible();
    // 半角カナでも正解になる
    await input.fill("ﾊﾟｰﾃｨｰ");
    await a.page.getByRole("button", { name: "送る" }).click();
    await expect(a.page.getByText("正解です！")).toBeVisible();
    await expect(a.page.getByRole("textbox", { name: "合言葉" })).toHaveCount(0);
    await expect(a.page.getByRole("button", { name: "送る" })).toHaveCount(0);
    // ひらがなでも正解になる
    const res = await b.page.request.put(`/api/game/${game.gameId}/answer`, { data: { text: "ぱーてぃー" } });
    expect((await res.json()).correct).toBe(true);

    // 幹事には正解した順に出る。不正解の言葉は残らない
    const { page: adm } = await adminPage(browser);
    const dialog = await openAnswers(adm, game.name);
    await expect(dialog).toContainText("正解 2 人");
    await expect(dialog.locator("tbody tr").nth(0)).toContainText(a.user.name);
    await expect(dialog.locator("tbody tr").nth(1)).toContainText(b.user.name);
    await expect(dialog).not.toContainText("パーテー");

    await admin.post(`/admin/games/${game.gameId}/confirm`);
    await a.page.goto("/");
    await expect(awardOf(a.page, game.name)).toContainText("1 番目に正解");
    await expect(awardOf(a.page, game.name)).toContainText("+10");
  });

  test("P1 合言葉の回数：幹事が回数を決めると、参加者に残りの回数が出て、使い切ると「はずれ」になり送れない。プレビューでも数える", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("回数 一郎"));
    const keyword = "はなび";
    const game = await createGame({
      format: "keyword",
      name: "2 回まで",
      keyword,
      ranks: [{ from: 1, to: 3, points: 10 }],
    });

    // 編集画面で回数を決めると、カードに出る
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, game.name);
    await expect(card).toContainText("答えられる回数: 何度でも");
    await card.getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.getByRole("textbox", { name: /^答えられる回数/ }).fill("2");
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    await expect(card).toContainText("答えられる回数: 2 回");

    // プレビュー：回数を数え、使い切ると「はずれ」。「答える前に戻す」で回数も戻る。保存はしない
    await card.getByRole("button", { name: "プレビュー" }).click();
    const preview = adm.locator("dialog.game-preview-dialog[open]");
    await expect(preview).toContainText("残り 2 回");
    const tryIn = async (word: string) => {
      await preview.getByRole("textbox").fill(word);
      await preview.getByRole("button", { name: "送る" }).click();
    };
    await tryIn("たいこ");
    await expect(preview).toContainText("ちがいます。残り 1 回です。");
    await tryIn("ちょうちん");
    await expect(preview.locator(".game-keyword-result.out")).toHaveText("はずれ");
    await expect(preview.locator(".game-done-stamp")).toBeVisible();
    await expect(preview.locator(".quiz-banner")).toContainText("はずれ");
    await expect(preview.getByRole("textbox")).toHaveCount(0);
    await expect(preview).not.toContainText(keyword);
    await preview.getByRole("button", { name: "答える前に戻す" }).click();
    await expect(preview).toContainText("残り 2 回");
    await preview.getByRole("button", { name: "閉じる" }).click();
    expect((await getGame(game.gameId)).storedAnswerCount).toBe(0);

    // 参加者：残りの回数が出て、不正解で減り、使い切ると入力欄が消えて「はずれ」
    await admin.post(`/admin/games/${game.gameId}/open`);
    await a.page.goto("/game");
    await expect(a.page.getByText("残り 2 回")).toBeVisible();
    const input = a.page.getByRole("textbox", { name: "合言葉" });
    await input.fill("たいこ");
    await a.page.getByRole("button", { name: "送る" }).click();
    await expect(a.page.getByText("ちがいます。残り 1 回です。")).toBeVisible();
    await input.fill("ちょうちん");
    await a.page.getByRole("button", { name: "送る" }).click();
    await expect(a.page.locator(".game-keyword-result.out")).toHaveText("はずれ");
    await expect(a.page.getByText("回数を使い切りました")).toBeVisible();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await expect(a.page.getByRole("textbox", { name: "合言葉" })).toHaveCount(0);
    await expect(a.page.locator("body")).not.toContainText(keyword);
    await a.page.goto("/");
    await expect(a.page.locator(".quiz-banner")).toContainText("はずれ");
    // 画面を通さずに送っても、使い切った後は正しい言葉でも受け付けない
    const res = await a.page.request.put(`/api/game/${game.gameId}/answer`, { data: { text: keyword } });
    expect(res.status()).toBe(409);

    // 不正解だけの人は、正解した人に入らない
    const dialog = await openAnswers(adm, game.name);
    await expect(dialog).toContainText("まだ正解した人がいません。");
    await admin.post(`/admin/games/${game.gameId}/confirm`);
  });

  test("P1 合言葉の別の正解：幹事が編集画面で登録すると、別の正解でも正解になり、プレビューでも試せる。参加者には見せない", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("別解 一郎"));
    const game = await createGame({
      format: "keyword",
      name: "夏祭りの合言葉",
      keyword: "はなび",
      ranks: [{ from: 1, to: 3, points: 10 }],
    });

    // 編集画面で 1 行に 1 つ入れると、カードに出る
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, game.name);
    await card.getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.getByRole("textbox", { name: /^別の正解/ }).fill("花火\n\nfireworks\n");
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    await expect(card).toContainText("別の正解: 花火、fireworks");
    expect((await getGame(game.gameId)).keywordAliases).toEqual(["花火", "fireworks"]);

    // プレビュー：別の正解でも正解になる
    await card.getByRole("button", { name: "プレビュー" }).click();
    const preview = adm.locator("dialog.game-preview-dialog[open]");
    await preview.getByRole("textbox").fill("花火");
    await preview.getByRole("button", { name: "送る" }).click();
    await expect(preview).toContainText("正解です！");
    await preview.getByRole("button", { name: "閉じる" }).click();

    // 参加者：別の正解（大文字でも）で正解になる。合言葉も別の正解も画面には出ない
    await admin.post(`/admin/games/${game.gameId}/open`);
    await a.page.goto("/game");
    await expect(a.page.getByRole("textbox", { name: "合言葉" })).toBeVisible();
    for (const word of ["はなび", "花火", "fireworks"]) await expect(a.page.locator("body")).not.toContainText(word);
    await a.page.getByRole("textbox", { name: "合言葉" }).fill("FIREWORKS");
    await a.page.getByRole("button", { name: "送る" }).click();
    await expect(a.page.getByText("正解です！")).toBeVisible();

    // 幹事の回答者の一覧には、入れた言葉が出る
    const dialog = await openAnswers(adm, game.name);
    await expect(dialog).toContainText("正解 1 人");
    await expect(dialog.locator("tbody tr").nth(0)).toContainText("FIREWORKS");
    await admin.post(`/admin/games/${game.gameId}/confirm`);
  });

  test("P1 抽選：参加は 1 回だけで、終了で当選が決まり、幹事には順番と抽選に入らなかった人が出て、下書きに戻すと引き直しになる", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("抽選 一郎"));
    const b = await participant(browser, admin, unique("抽選 二郎"));
    const c = await participant(browser, admin, unique("抽選 三郎"));
    const game = await createGame({
      format: "lottery",
      name: "お楽しみ抽選",
      ranks: [
        { from: 1, to: 1, points: 30 },
        { from: 2, to: 5, points: 10 },
      ],
    });
    await admin.post(`/admin/games/${game.gameId}/open`);

    await a.page.goto("/");
    await expect(a.page.locator(".quiz-banner")).toContainText("抽選の参加受付中");
    await a.page.goto("/game");
    await a.page.getByRole("button", { name: "参加する" }).click();
    await expect(a.page.getByText("参加しました")).toBeVisible();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await a.page.reload();
    await expect(a.page.getByRole("button", { name: "参加する" })).toHaveCount(0);
    // 2 回目の参加は断られる
    const again = await a.page.request.put(`/api/game/${game.gameId}/answer`, { data: { entry: true } });
    expect(again.status()).toBe(409);
    await answer(b.page, game.gameId, { entry: true });
    await answer(c.page, game.gameId, { entry: true });
    // 参加した後に紐づけを解除された人は、抽選に入らない
    await admin.post(`/admin/users/${c.user.userId}/unbind`);

    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, game.name);
    await card.getByRole("button", { name: "終了" }).click();
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("終了");
    const order = (await mustGetGame(game.gameId)).drawOrder ?? [];
    expect([...order].sort()).toEqual([a.user.userId, b.user.userId].sort());

    // 幹事には、当選した人が順番どおりに出て、抽選に入らなかった人も出る
    const dialog = await openAnswers(adm, game.name);
    const rows = dialog.locator("tbody tr");
    const nameOf = (id: string) => (id === a.user.userId ? a.user.name : b.user.name);
    await expect(rows.nth(0)).toContainText(nameOf(order[0]!));
    await expect(rows.nth(0)).toContainText("1 等");
    await expect(rows.nth(1)).toContainText(nameOf(order[1]!));
    await expect(dialog).toContainText("抽選に入っていない参加者（1 人）");
    await expect(dialog).toContainText(c.user.name);
    await dialog.getByRole("button", { name: "閉じる" }).click();

    // 1 番目に引かれた人のホームに「1 等に当選 +30」が出る
    const first = order[0] === a.user.userId ? a : b;
    await first.page.goto("/");
    await expect(awardOf(first.page, game.name)).toContainText("1 等に当選");
    await expect(awardOf(first.page, game.name)).toContainText("+30");

    // 下書きに戻すときは、引き直しになることを知らせる。戻すと順番も参加も消える
    await card.getByRole("button", { name: "下書きに戻す" }).click();
    await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText("引き直しになります");
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("下書き");
    const reset = await mustGetGame(game.gameId);
    expect(reset.drawOrder).toBeFalsy();
    expect(reset.storedAnswerCount).toBe(0);
  });

  test("P1 ドボン：選択肢をいくつでも選んで決定し、当たりだけなら点数の合計、外れを 1 つでも選ぶと 0 点（ドボン）になる", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("ドボン 一郎"));
    const b = await participant(browser, admin, unique("ドボン 二郎"));
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const name = unique("今月誕生日の人は").normalize("NFKC");

    // 管理画面で、形式「ドボン」を選んで作る（点数 0 の選択肢が外れ）
    await adm.getByRole("button", { name: "ゲームを作る" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.locator("label.game-format-panel", { hasText: "ドボン" }).click();
    await expect(form).toContainText("点数を 0 にした選択肢が外れです");
    await form.getByLabel("名前", { exact: true }).fill(name);
    // 当たり（1 点以上）か外れ（0 点）が 1 つも無いと、知らせが出る（初めは 10・0・0 点）
    const note = form.locator("p", { hasText: "外れを 1 つでも選んだ人は 0 点になります" });
    const pointsOf = (i: number) => form.locator(".game-form-slot").nth(i).getByLabel("点数");
    await expect(note).not.toContainText("がありません");
    await pointsOf(0).fill("0");
    await expect(note).toContainText("当たり（1 点以上の選択肢）がありません。");
    for (const i of [0, 1, 2]) await pointsOf(i).fill("1");
    await expect(note).toContainText("外れ（0 点の選択肢）がありません。");
    const rows = [
      ["田中さん", "10"],
      ["鈴木さん", "0"],
      ["佐藤さん", "5"],
    ];
    for (const [i, [text, points]] of rows.entries()) {
      await form.getByRole("textbox", { name: new RegExp(`^選択肢 ${i + 1}`) }).fill(text!);
      await form.locator(".game-form-slot").nth(i).getByLabel("点数").fill(points!);
    }
    await expect(note).not.toContainText("がありません");
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    const card = gameCard(adm, name);
    await expect(card.locator(".game-format")).toContainText("ドボン");
    await card.getByRole("button", { name: "開始" }).click();
    await expect(card.locator(".status")).toHaveText("開催中");

    // 開催中のお知らせは、クイズと同じ「問題が出ています」
    await a.page.goto("/");
    await expect(a.page.locator(".quiz-banner")).toContainText("問題が出ています");
    // a は当たりを 2 つ選ぶ。選ぶ・外すを切り替えられ、決定した後は選び直せない
    await a.page.goto("/game");
    await expect(a.page.locator(".game-dobon-note")).toContainText("外れを 1 つでも選ぶと 0 点");
    const decide = a.page.getByRole("button", { name: "決定" });
    await expect(decide).toBeDisabled();
    await a.page.getByRole("button", { name: "田中さん" }).click();
    await a.page.getByRole("button", { name: "鈴木さん" }).click();
    await a.page.getByRole("button", { name: "鈴木さん" }).click();
    await a.page.getByRole("button", { name: "佐藤さん" }).click();
    await expect(a.page.locator(".game-dobon-count")).toHaveText("2 個を選んでいます");
    await decide.click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await expect(a.page.getByRole("button", { name: "田中さん" })).toBeDisabled();
    await expect(a.page.getByRole("button", { name: "佐藤さん" })).toHaveAttribute("aria-pressed", "true");

    // b は当たりと外れを選ぶ
    await b.page.goto("/game");
    await b.page.getByRole("button", { name: "田中さん" }).click();
    await b.page.getByRole("button", { name: "鈴木さん" }).click();
    await b.page.getByRole("button", { name: "決定" }).click();
    await expect(b.page.locator(".game-done-stamp")).toBeVisible();

    await card.getByRole("button", { name: "終了" }).click();
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("終了");

    // a は 10 + 5 = 15 点、b はドボンで 0 点
    await a.page.goto("/");
    await expect(awardOf(a.page, name)).toContainText("当たり 2 個");
    await expect(awardOf(a.page, name)).toContainText("+15");
    await b.page.goto("/");
    await expect(awardOf(b.page, name)).toContainText("ドボン");

    // 幹事の回答者の一覧に、人ごとの選んだもの・結果と、選択肢ごとの人数（外れは「外れ」）が出る
    await card.getByRole("button", { name: "回答者を見る" }).click();
    const answers = adm.locator("dialog[open]");
    await expect(answers.locator(".game-dobon-answers tbody tr")).toHaveCount(2);
    await expect(answers.locator(".game-dobon-answers tbody tr").first()).toContainText("田中さん、佐藤さん");
    await expect(answers.locator(".game-dobon-answers tbody tr").first()).toContainText("15");
    await expect(answers.locator(".game-dobon-answers tbody tr").nth(1)).toContainText("ドボン");
    await expect(answers.locator(".quiz-result", { hasText: "鈴木さん" })).toContainText("外れ・1 人");
  });

  test("P1 多数決：1 つ選んで決定し、票の最も多い選択肢に多数派の点数、最も少ない選択肢（同票は全部）に少数派の点数が入り、参加者には票が見えない", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("多数決 一郎"));
    const b = await participant(browser, admin, unique("多数決 二郎"));
    const c = await participant(browser, admin, unique("多数決 三郎"));
    const d = await participant(browser, admin, unique("多数決 四郎"));
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const name = unique("犬派猫派鳥派").normalize("NFKC");

    // 管理画面で、形式「多数決」を選んで作る（選択肢に点数は無く、多数派・少数派の点数を決める）
    await adm.getByRole("button", { name: "ゲームを作る" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.locator("label.game-format-panel", { hasText: "多数決" }).click();
    await expect(form).toContainText("すべての選択肢が同じ票数なら引き分け");
    await form.getByLabel("名前", { exact: true }).fill(name);
    await expect(form.locator(".game-form-slot").first().getByLabel("点数")).toHaveCount(0);
    for (const [i, text] of ["犬派", "猫派", "鳥派"].entries()) {
      await form.getByRole("textbox", { name: new RegExp(`^選択肢 ${i + 1}`) }).fill(text);
    }
    await form.getByLabel(/^多数派/).fill("10");
    await form.getByLabel(/^少数派/).fill("5");
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    const card = gameCard(adm, name);
    await expect(card.locator(".game-format")).toContainText("多数決");
    await expect(card).toContainText("多数派に 10 点・少数派に 5 点");
    await card.getByRole("button", { name: "開始" }).click();
    await expect(card.locator(".status")).toHaveText("開催中");
    const { gameId } = (await admin.get("/admin/games")).games.find((g: Game) => g.name === name);

    // a は画面から犬派を選んで決定する。決定した後は選び直せず、点数・票数は出ない
    await a.page.goto("/game");
    const decide = a.page.getByRole("button", { name: "決定" });
    await expect(decide).toBeDisabled();
    await a.page.getByRole("button", { name: "犬派" }).click();
    await decide.click();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await expect(a.page.getByRole("button", { name: "猫派" })).toBeDisabled();
    await expect(a.page.locator(".quiz-choices")).not.toContainText("点");
    await expect(a.page.locator(".quiz-choices")).not.toContainText("票");
    // 犬派 2・猫派 1・鳥派 1 → 多数派は犬派、少数派は同票の猫派と鳥派
    await answer(b.page, gameId, await choiceOf(gameId, "犬派"));
    await answer(c.page, gameId, await choiceOf(gameId, "猫派"));
    await answer(d.page, gameId, await choiceOf(gameId, "鳥派"));

    await card.getByRole("button", { name: "終了" }).click();
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("終了");

    await a.page.goto("/");
    await expect(awardOf(a.page, name)).toContainText("多数派（犬派）");
    await expect(awardOf(a.page, name)).toContainText("+10");
    await c.page.goto("/");
    await expect(awardOf(c.page, name)).toContainText("少数派（猫派）");
    await expect(awardOf(c.page, name)).toContainText("+5");
    await d.page.goto("/");
    await expect(awardOf(d.page, name)).toContainText("少数派（鳥派）");

    // 幹事の回答者の一覧に、選択肢ごとの多数派・少数派と点数・人数、だれが選んだかが出る
    await card.getByRole("button", { name: "回答者を見る" }).click();
    const answers = adm.locator("dialog[open]");
    await expect(answers.locator(".quiz-result", { hasText: "犬派" })).toContainText("多数派・10 点・2 人");
    await expect(answers.locator(".quiz-result", { hasText: "犬派" })).toContainText(a.user.name.normalize("NFKC"));
    await expect(answers.locator(".quiz-result", { hasText: "猫派" })).toContainText("少数派・5 点・1 人");
    await expect(answers.locator(".quiz-result", { hasText: "鳥派" })).toContainText("少数派・5 点・1 人");
  });

  test("P1 代表チャレンジ：押すとすぐ参加でき、承認するまで問題は見えない。幹事が「正解」「不正解」で判定すると、回答者か観客に点数が入る（#427・#429）", async ({
    browser,
  }) => {
    // 5 人の画面の自動の読み直しを何度も待つので、遅い環境でも足りるようにする
    test.setTimeout(120_000);
    const a = await participant(browser, admin, unique("代表 一郎"));
    const b = await participant(browser, admin, unique("代表 二郎"));
    const c = await participant(browser, admin, unique("代表 三郎"));
    const d = await participant(browser, admin, unique("代表 四郎"));
    const nameA = a.user.name.normalize("NFKC");
    const nameB = b.user.name.normalize("NFKC");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const name = unique("代表チャレンジ").normalize("NFKC");
    const question = "この曲のタイトルは？";

    // 管理画面で形式を選んで作る（選択肢は無く、回答者と観客の点数を決める）
    await adm.getByRole("button", { name: "ゲームを作る" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.locator("label.game-format-panel", { hasText: "代表チャレンジ" }).click();
    await expect(form.locator(".game-form-slot")).toHaveCount(0);
    await form.getByLabel("名前", { exact: true }).fill(name);
    await form.getByLabel(/^問題文/).fill(question);
    await form.getByLabel(/^正解のとき、回答者/).fill("10");
    await form.getByLabel(/^不正解のとき、観客/).fill("3");
    // 全員を観客にするのが既定（#457）。このテストでは、押した人だけを観客にする
    const audienceAll = form.getByRole("switch", { name: /^何もしなくても全員を観客にする/ });
    await expect(audienceAll).toBeChecked();
    await audienceAll.uncheck();
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    const card = gameCard(adm, name);
    await expect(card).toContainText("正解なら回答者に 10 点・不正解なら観客の全員に 3 点（観客は押した人だけ）");

    // プレビューで、参加の前と回答者が決まった後を確かめられる
    await card.getByRole("button", { name: "プレビュー" }).click();
    const preview = adm.locator("dialog[open]");
    await expect(preview.getByRole("button", { name: "回答者として参加" })).toBeVisible();
    await expect(preview).not.toContainText(question);
    await preview.getByRole("button", { name: "回答者が決まった後を見る" }).click();
    await expect(preview).toContainText(question);
    await preview.getByRole("button", { name: "閉じる" }).click();

    // 一郎は、開始の前からホームを開いておく
    await a.page.goto("/");
    await expect(a.page.locator(".profile .name")).toBeVisible();
    await expect(a.page.locator(".quiz-banner")).toHaveCount(0);

    await card.getByRole("button", { name: "開始" }).click();
    await expect(card.locator(".status")).toHaveText("開催中");
    // 終了は、カードの「正解」「不正解」で行う
    await expect(card.getByRole("button", { name: "終了", exact: true })).toHaveCount(0);

    // 押すとすぐ参加になる（「決定」は無い）。問題はまだ見えない
    const join = (page: Page, label: string) => page.getByRole("button", { name: label });
    // ほかの画面を開いたままの人には、お知らせが出て参加を案内する（#431）
    const banner = (page: Page) => page.locator(".quiz-banner");
    await expect(banner(a.page)).toContainText("代表チャレンジ開催中", { timeout: 15_000 });
    await expect(banner(a.page)).toContainText("タップして参加する");
    for (const p of [a, b, c, d]) await p.page.goto("/game");
    await join(a.page, "回答者として参加").click();
    await expect(a.page.getByRole("status")).toContainText("承認を待っています");
    await expect(a.page.getByRole("button", { name: "決定" })).toHaveCount(0);
    await expect(a.page.locator("main")).not.toContainText(question);
    // 取り消しと切り替えができ、押し直した人は後ろに並ぶ
    await a.page.getByRole("button", { name: "参加を取り消す" }).click();
    await expect(join(a.page, "回答者として参加")).toHaveAttribute("aria-pressed", "false");
    await join(b.page, "回答者として参加").click();
    await expect(join(b.page, "回答者として参加")).toHaveAttribute("aria-pressed", "true");
    await join(a.page, "観客として参加").click();
    await expect(join(a.page, "観客として参加")).toHaveAttribute("aria-pressed", "true");
    await join(a.page, "回答者として参加").click();
    await expect(join(a.page, "回答者として参加")).toHaveAttribute("aria-pressed", "true");
    await join(c.page, "観客として参加").click();
    await expect(join(c.page, "観客として参加")).toHaveAttribute("aria-pressed", "true");

    // 幹事の画面には、読み直さなくても希望者が押した順に並ぶ
    const candidates = card.locator(".game-challenge-candidates li");
    await expect(candidates).toHaveCount(2, { timeout: 15_000 });
    await expect(candidates.nth(0)).toContainText(nameB);
    await expect(candidates.nth(1)).toContainText(nameA);
    await expect(card).toContainText("観客 1 人");

    // 承認の前に、押した人の名前を確かめる。キャンセルすると募集のまま（#429）
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    await candidates.nth(1).getByRole("button", { name: "承認" }).click();
    await expect(confirm).toContainText(`${nameA} さんを回答者に承認します`);
    await confirm.getByRole("button", { name: "キャンセル" }).click();
    await expect(confirm).toHaveCount(0);
    await expect(candidates).toHaveCount(2);

    // 一郎を承認すると、全員に回答者の名前と問題が出る
    await candidates.nth(1).getByRole("button", { name: "承認" }).click();
    await acceptConfirm(adm);
    await expect(card).toContainText("観客 2 人");
    for (const [p, text] of [
      [a, "声に出して答えてください"],
      [b, "あなたは観客です"],
      [c, "あなたは観客です"],
      [d, "参加は締め切られました"],
    ] as const) {
      await expect(p.page.locator("main")).toContainText(text, { timeout: 15_000 });
      await expect(p.page.locator("main")).toContainText(question);
      await expect(join(p.page, "観客として参加")).toHaveCount(0);
    }
    await expect(c.page.locator(".game-challenge-responder")).toContainText(nameA);
    // ほかの画面のお知らせにも、回答者の名前が出る
    await d.page.goto("/");
    await expect(banner(d.page)).toContainText("代表チャレンジ開催中");
    await expect(banner(d.page)).toContainText(nameA);

    // 判定の確認を出している間に、ほかの幹事が回答者を替えると、判定は断られて今の回答者が出る（#429）
    const { games } = await admin.get("/admin/games");
    const { gameId } = games.find((g: { name: string }) => g.name === name);
    await card.getByRole("button", { name: "正解", exact: true }).click();
    await expect(confirm).toContainText(`${nameA} さんに 10 点が入ります`);
    await admin.del(`/admin/games/${gameId}/responder`, { userId: a.user.userId });
    await admin.post(`/admin/games/${gameId}/responder`, { userId: b.user.userId });
    const alerted = adm.waitForEvent("dialog").then(async (dialog) => {
      const message = dialog.message();
      await dialog.accept();
      return message;
    });
    await acceptConfirm(adm);
    expect(await alerted).toContain("ゲームの状態が変わりました");
    await expect(card).toContainText(new RegExp(`回答者: .*${nameB}・観客`));
    await expect(card.locator(".status")).toHaveText("開催中");

    // 承認を取り消すと募集に戻り、問題も見えなくなる
    await card.getByRole("button", { name: "承認を取り消す" }).click();
    await expect(candidates).toHaveCount(2);
    await expect(join(b.page, "回答者として参加")).toBeVisible({ timeout: 15_000 });
    await expect(b.page.locator("main")).not.toContainText(question);
    await candidates.nth(1).getByRole("button", { name: "承認" }).click();
    await acceptConfirm(adm);
    await expect(card).toContainText(new RegExp(`回答者: .*${nameA}・観客`));

    // 承認した後に開き直して、参加した人を読めなくても、読めるようになれば自動で読み直して判定できる（#429）
    await adm.route("**/api/admin/games/*/answers", (route) => route.abort());
    await adm.reload();
    await expect(card.locator(".game-challenge .error")).toBeVisible();
    await expect(card.getByRole("button", { name: "正解", exact: true })).toBeDisabled();
    await adm.unrouteAll({ behavior: "wait" });
    await expect(card.getByRole("button", { name: "正解", exact: true })).toBeEnabled({ timeout: 15_000 });
    await expect(card.locator(".game-challenge .error")).toHaveCount(0);

    // 不正解と判定すると終了し、観客（選ばれなかった二郎と三郎）だけに入る
    await card.getByRole("button", { name: "不正解", exact: true }).click();
    await expect(adm.locator("dialog[open]")).toContainText("観客の 2 人に 3 点ずつ入ります");
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("終了");
    for (const p of [a, b, c, d]) await p.page.goto("/");
    for (const p of [b, c]) {
      await expect(awardOf(p.page, name)).toContainText("観客（回答者が不正解）");
      await expect(awardOf(p.page, name)).toContainText("+3");
    }
    for (const p of [a, d]) await expect(awardOf(p.page, name)).toHaveCount(0);

    // 終了した後に正解へ変えると、回答者だけに入り直す
    await card.getByRole("button", { name: "正解に変える" }).click();
    await acceptConfirm(adm);
    await expect(card.locator(".game-challenge-verdict strong")).toHaveText("正解");
    for (const p of [a, b]) await p.page.reload();
    await expect(awardOf(a.page, name)).toContainText("回答者（正解）");
    await expect(awardOf(a.page, name)).toContainText("+10");
    await expect(b.page.locator("main")).toContainText(nameB);
    await expect(awardOf(b.page, name)).toHaveCount(0);
  });

  test("P1 代表チャレンジで「何もしなくても全員を観客にする」がオンなら、「観客として参加」は出ず、不正解なら何も押していない人にも観客の点数が入る（#457）", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const a = await participant(browser, admin, unique("全員観客 一郎"));
    const b = await participant(browser, admin, unique("全員観客 二郎"));
    const nameA = a.user.name.normalize("NFKC");
    const question = "全員観客の問題";
    // 設定を省くとオン
    const game = await createGame({
      format: "challenge",
      name: unique("全員観客の代表"),
      description: question,
      responderPoints: 10,
      audiencePoints: 3,
    });
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, game.name);
    await expect(card).toContainText("正解なら回答者に 10 点・不正解なら観客の全員に 3 点");
    await expect(card).not.toContainText("観客は押した人だけ");
    await card.getByRole("button", { name: "開始" }).click();
    await expect(card.locator(".status")).toHaveText("開催中");
    await expect(card).toContainText("回答者以外の全員が観客です");

    // 参加者の画面には「回答者として参加」だけが出て、何も押さない人は観客になると案内する
    const join = (page: Page, label: string) => page.getByRole("button", { name: label });
    for (const p of [a, b]) {
      await p.page.goto("/game");
      await expect(join(p.page, "回答者として参加")).toBeVisible({ timeout: 15_000 });
      await expect(join(p.page, "観客として参加")).toHaveCount(0);
      await expect(p.page.locator("main")).toContainText("何も押さない人は観客になります");
    }
    await join(a.page, "回答者として参加").click();
    await expect(a.page.getByRole("status")).toContainText("承認を待っています");

    const candidates = card.locator(".game-challenge-candidates li");
    await expect(candidates).toHaveCount(1, { timeout: 15_000 });
    await candidates.nth(0).getByRole("button", { name: "承認" }).click();
    await acceptConfirm(adm);
    await expect(card).toContainText(new RegExp(`回答者: .*${nameA}・観客 \\d+ 人`));
    // 何も押していない二郎も観客になる
    await expect(b.page.locator("main")).toContainText("あなたは観客です", { timeout: 15_000 });
    await expect(b.page.locator("main")).toContainText(question);

    // 不正解なら、押していない二郎にも観客の点数が入り、回答者には入らない
    await card.getByRole("button", { name: "不正解", exact: true }).click();
    await expect(adm.locator("dialog[open]")).toContainText(/観客の \d+ 人に 3 点ずつ入ります/);
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("終了");
    for (const p of [a, b]) await p.page.goto("/");
    await expect(awardOf(b.page, game.name)).toContainText("観客（回答者が不正解）");
    await expect(awardOf(b.page, game.name)).toContainText("+3");
    await expect(awardOf(a.page, game.name)).toHaveCount(0);
  });

  test("P1 代表チャレンジは「1 問ずつ出す」で制限時間の無いラウンドに入れられ、ラウンドの画面で承認・判定し、次へ進むと点数が入って、結果に回答者と正解・不正解が出る（#441）", async ({
    browser,
  }) => {
    test.setTimeout(90_000);
    const a = await participant(browser, admin, unique("代表の順番 一郎"));
    const b = await participant(browser, admin, unique("代表の順番 二郎"));
    // 押した人だけを観客にする（全員を観客にするのは別のテスト。#457）
    const points = { responderPoints: 10, audiencePoints: 3, audienceAll: false };
    const g1 = await createGame({ format: "challenge", name: "代表 1 問目", description: "1 問目の問題", ...points });
    const g2 = await createGame({ format: "challenge", name: "代表 2 問目", description: "2 問目の問題", ...points });
    const roundName = unique("代表のラウンド");
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games/rounds");
    await adm.getByRole("button", { name: "ラウンドを作る" }).click();
    const dialog = adm.locator("dialog.round-dialog[open]");
    await dialog.getByLabel("名前", { exact: true }).fill(roundName);
    const rule = "「1 問ずつ出す」で制限時間の無いラウンドにだけ入れられます";
    const addButton = (name: string) =>
      dialog.getByRole("listitem").filter({ hasText: name }).getByRole("button", { name: "追加" });
    const save = dialog.getByRole("button", { name: "保存" });
    // 「まとめて出す」の間は、理由が出て追加できない
    await expect(dialog).toContainText(rule);
    await expect(addButton(g1.name)).toBeDisabled();
    await dialog.getByRole("radio", { name: /^1 問ずつ出す/ }).check();
    await expect(dialog).not.toContainText(rule);
    await addButton(g1.name).click();
    await addButton(g2.name).click();
    // 入れた後に制限時間を付けるか「まとめて出す」に戻すと、理由が出て保存できない
    const limit = dialog.getByLabel("1 問ごとの制限時間（分）");
    await limit.fill("3");
    await expect(dialog.locator(".error")).toContainText(rule);
    await expect(save).toBeDisabled();
    await limit.fill("");
    await expect(save).toBeEnabled();
    await dialog.getByRole("radio", { name: /^まとめて出す/ }).check();
    await expect(save).toBeDisabled();
    await dialog.getByRole("radio", { name: /^1 問ずつ出す/ }).check();
    await save.click();
    await expect(dialog).toHaveCount(0);

    const rCard = roundCard(adm, roundName);
    const header = rCard.locator("header");
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    const next = rCard.getByRole("button", { name: "次の問題へ" });
    const candidates = rCard.locator(".game-challenge-candidates li");
    await rCard.getByRole("button", { name: "開始" }).click();
    await acceptConfirm(adm);
    await expect(header).toContainText("2 問中 1 問目を出しています");
    // 承認と判定をするまで進めない
    await expect(next).toBeDisabled();
    await expect(rCard).toContainText("判定すると、次の問題へ進めます");
    await answer(b.page, g1.gameId, { role: "audience" });
    await a.page.goto("/game");
    await a.page.getByRole("button", { name: "回答者として参加" }).click();
    await expect(candidates).toHaveCount(1, { timeout: 15_000 });
    await candidates.getByRole("button", { name: "承認" }).click();
    await acceptConfirm(adm);
    await expect(next).toBeDisabled();
    // 判定するまで、並びの印は「出題中」
    const marks = rCard.locator(".round-card-games li .status");
    await expect(marks.nth(0)).toHaveText("出題中");

    // 判定しても問題は終わらず、点数も入らない。次へ進むまで判定を直せ、承認は取り消せない
    await rCard.getByRole("button", { name: "正解", exact: true }).click();
    await expect(confirm).toContainText("次へ進むと");
    await acceptConfirm(adm);
    const verdict = rCard.locator(".game-challenge-verdict strong");
    await expect(verdict).toHaveText("正解");
    // 判定した問題は、並びの印が「回答済」（出題中と別の色）になる（#468）
    await expect(marks.nth(0)).toHaveText("回答済");
    await expect(marks.nth(0)).toHaveClass(/status-answered/);
    await expect(rCard).toContainText("まだポイントは入っていません");
    await expect(rCard.getByRole("button", { name: "承認を取り消す" })).toHaveCount(0);
    expect((await getGame(g1.gameId)).status).toBe("open");
    await rCard.getByRole("button", { name: "不正解に変える" }).click();
    await acceptConfirm(adm);
    await expect(verdict).toHaveText("不正解");
    // 参加者には、回答者と問題が出たまま
    await expect(a.page.locator("main")).toContainText("1 問目の問題", { timeout: 15_000 });
    await expect(a.page.locator("main")).toContainText("声に出して答えてください");
    expect(await homePoints(b.page)).toBe(0);

    await next.click();
    await acceptConfirm(adm);
    await expect(header).toContainText("2 問中 2 問目を出しています");
    await expect(marks.nth(0)).toHaveText("終了");
    await expect(marks.nth(1)).toHaveText("出題中");
    expect(await homePoints(b.page)).toBe(3);
    // 次の問題は、また参加から始まる（同じ人も回答者になれる）。幹事のカードにも前の問題の人は残らない
    await expect(a.page.getByRole("button", { name: "回答者として参加" })).toBeVisible({ timeout: 15_000 });
    await expect(a.page.locator("main")).not.toContainText("2 問目の問題");
    await expect(candidates).toHaveCount(0);
    const end = rCard.getByRole("button", { name: "終了", exact: true });
    await expect(end).toBeDisabled();
    await a.page.getByRole("button", { name: "回答者として参加" }).click();
    await expect(candidates).toHaveCount(1, { timeout: 15_000 });
    await candidates.getByRole("button", { name: "承認" }).click();
    await acceptConfirm(adm);
    await rCard.getByRole("button", { name: "正解", exact: true }).click();
    await acceptConfirm(adm);
    await end.click();
    await acceptConfirm(adm);
    await expect(header.locator(".status")).toHaveText("終了");
    await expect(rCard.locator(".game-challenge")).toHaveCount(0);
    expect(await homePoints(a.page)).toBe(10);

    // イベント情報の結果: 回答者の名前と正解・不正解、自分の立場
    await updateSettings(admin, { gameResultsVisible: true });
    for (const [p, own1, own2] of [
      [a, "回答者", "回答者"],
      [b, "観客", "参加していません"],
    ] as const) {
      await p.page.goto("/standings");
      const card = (name: string) =>
        p.page.locator(".round-result", { hasText: roundName }).locator(".game-result", { hasText: name });
      const rows = (name: string) => card(name).locator(".game-result-rows");
      await expect(rows(g1.name)).toHaveText(new RegExp(`^回答者.*一郎.*× 不正解あなた${own1}$`));
      await expect(rows(g2.name)).toHaveText(new RegExp(`^回答者.*一郎.*◯ 正解あなた${own2}$`));
      // スタンプは回答者の判定（見る人の立場によらない。#469）
      await expect(card(g1.name).locator(".result-stamp")).toHaveText("不正解");
      await expect(card(g2.name).locator(".result-stamp")).toHaveText("正解");
    }

    // 下書きに戻す確認に、回答者と判定も消えることが出る
    await rCard.getByRole("button", { name: "下書きに戻す" }).click();
    await expect(confirm).toContainText("代表チャレンジの回答者と判定も消えます。");
    await confirm.getByRole("button", { name: "キャンセル" }).click();
  });

  test("P1 代表チャレンジの「回答者を見る」には、承認の前は希望者が押した順に、承認した後は回答者と観客が出て、終了して下書きに戻すと、参加も消えて初めから募集する（#433・#452）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("代表を見る 一郎"));
    const b = await participant(browser, admin, unique("代表を見る 二郎"));
    const c = await participant(browser, admin, unique("代表を見る 三郎"));
    const d = await participant(browser, admin, unique("代表を見る 四郎"));
    // 押した人だけを観客にする（観客の名前が並ぶ。#457）
    const game = await createGame({ format: "challenge", name: "回答者を見る代表", audienceAll: false });
    await admin.post(`/admin/games/${game.gameId}/open`);
    await answer(b.page, game.gameId, { role: "responder" });
    await answer(a.page, game.gameId, { role: "responder" });
    await answer(c.page, game.gameId, { role: "audience" });
    // 参加を取り消した人は出ない
    await answer(d.page, game.gameId, { role: "audience" });
    await answer(d.page, game.gameId, { role: "none" });
    await waitForAnswers(
      admin,
      game.gameId,
      (answers) => answers.length === 4 && answers.some((x) => x.userId === d.user.userId && x.role === "none"),
    );

    const { page: adm } = await adminPage(browser);
    const dialog = await openAnswers(adm, game.name);
    const section = (title: string) =>
      dialog.locator(".quiz-result", { has: adm.getByRole("heading", { name: title, exact: true }) });
    await expect(section("回答者の希望者（押した順）")).toContainText(new RegExp(`${b.user.name}.*${a.user.name}`));
    await expect(section("観客")).toContainText(c.user.name);
    await expect(dialog).not.toContainText(d.user.name);

    // 承認すると、選ばれなかった希望者は観客に入る
    await admin.post(`/admin/games/${game.gameId}/responder`, { userId: a.user.userId });
    await openAnswers(adm, game.name);
    await expect(section("回答者")).toContainText(a.user.name);
    await expect(section("回答者")).not.toContainText(b.user.name);
    await expect(section("観客")).toContainText(b.user.name);
    await expect(section("観客")).toContainText(c.user.name);
    await expect(section("回答者の希望者（押した順）")).toHaveCount(0);
    await dialog.getByRole("button", { name: "閉じる" }).click();

    // 正解で終了してから下書きに戻すと、回答者・判定・参加がすべて消える
    const card = gameCard(adm, game.name);
    await admin.post(`/admin/games/${game.gameId}/judge`, {
      verdict: "correct",
      responderId: a.user.userId,
      currentVerdict: null,
    });
    await adm.reload();
    await expect(card.locator(".status")).toHaveText("終了");
    await b.page.goto("/game");
    await card.getByRole("button", { name: "下書きに戻す" }).click();
    const confirm = adm.locator("dialog.confirm-dialog[open]");
    await expect(confirm).toContainText("入ったポイントと、3 人の参加が消えます。");
    await expect(confirm).toContainText("代表チャレンジの回答者と判定も消えます。");
    await acceptConfirm(adm);
    await expect(card.locator(".status")).toHaveText("下書き");

    // 開始し直すと、前の希望者は残っておらず、参加者の画面も参加する前に戻る
    await card.getByRole("button", { name: "開始" }).click();
    await expect(card.locator(".status")).toHaveText("開催中");
    await expect(card.locator(".game-challenge-candidates li")).toHaveCount(0);
    const volunteer = b.page.getByRole("button", { name: /回答者として参加/ });
    await expect(volunteer).toHaveAttribute("aria-pressed", "false", { timeout: 15_000 });
    await volunteer.click();
    await expect(card.locator(".game-challenge-candidates li")).toHaveCount(1, { timeout: 15_000 });
    await expect(card.locator(".game-challenge-candidates li")).toContainText(b.user.name);
  });

  test("P2 「回答者を見る」は、終了の前でも見られる：数値予想は正解の数が無ければ答えの小さい順、抽選は参加した人、合言葉は直した後に合わなくなった人数が出る（#433）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("途中を見る 一郎"));
    const b = await participant(browser, admin, unique("途中を見る 二郎"));
    const { page: adm } = await adminPage(browser);

    const number = await createGame({ format: "number", name: "正解の無い予想" });
    await admin.post(`/admin/games/${number.gameId}/open`);
    await answer(a.page, number.gameId, { value: 50 });
    await answer(b.page, number.gameId, { value: 9 });
    await waitForAnswers(admin, number.gameId, (answers) => answers.length === 2);
    const numberDialog = await openAnswers(adm, number.name);
    await expect(numberDialog).toContainText("正解の数を入れると、順位と点数が出ます。");
    await expect(numberDialog.locator("tbody tr")).toHaveCount(2);
    await expect(numberDialog.locator("tbody tr").nth(0)).toContainText(b.user.name);
    await expect(numberDialog.locator("tbody tr").nth(1)).toContainText(a.user.name);
    await admin.post(`/admin/games/${number.gameId}/stop`);

    const lottery = await createGame({
      format: "lottery",
      name: "終了の前の抽選",
      ranks: [{ from: 1, to: 1, points: 10 }],
    });
    await admin.post(`/admin/games/${lottery.gameId}/open`);
    await answer(a.page, lottery.gameId, { entry: true });
    await waitForAnswers(admin, lottery.gameId, (answers) => answers.length === 1);
    const lotteryDialog = await openAnswers(adm, lottery.name);
    await expect(lotteryDialog).toContainText("参加 1 人（終了したときに抽選します）");
    await expect(lotteryDialog).toContainText(a.user.name);
    await expect(lotteryDialog).not.toContainText(b.user.name);
    await admin.post(`/admin/games/${lottery.gameId}/stop`);

    // 合言葉は、開催中に編集画面で直すと、前の合言葉で正解した人を数えない
    const keyword = await createGame({
      format: "keyword",
      name: "途中で直す合言葉",
      keyword: "はなび",
      ranks: [{ from: 1, to: 1, points: 10 }],
    });
    await admin.post(`/admin/games/${keyword.gameId}/open`);
    await answer(a.page, keyword.gameId, { text: "はなび" });
    await adm.goto("/admin/games");
    await gameCard(adm, keyword.name).getByRole("button", { name: "編集" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.getByRole("textbox", { name: /^合言葉/ }).fill("ゆかた");
    await form.getByRole("button", { name: "保存" }).click();
    await expect(form).toHaveCount(0);
    await answer(b.page, keyword.gameId, { text: "ゆかた" });
    await waitForAnswers(admin, keyword.gameId, (answers) => answers.length === 2);
    const keywordDialog = await openAnswers(adm, keyword.name);
    await expect(keywordDialog).toContainText("正解 1 人（合言葉を直す前に正解した 1 人は数えません）");
    await expect(keywordDialog.locator("tbody tr")).toHaveCount(1);
    await expect(keywordDialog.locator("tbody tr")).toContainText(b.user.name);
  });

  test("P1 開いたままの画面で決定したとき、別の端末で先に答えていれば前の答えが、もう終わっていれば「終わりました」が、エラーの代わりに出る（#433）", async ({
    browser,
  }) => {
    const a = await participant(browser, admin, unique("先に答える 一郎"));
    // 画面の時計を止めて、5 秒ごとの確認が動かないようにする。古い画面のままになり、決定を断られた後に画面が変われば、
    // それは自動の確認ではなく、断られたときの読み直しによるもの
    await a.page.clock.install();
    const freeze = () => a.page.clock.pauseAt(Date.now() + 1_000);
    const decide = async () => {
      const rejected = a.page.waitForResponse((r) => r.url().endsWith("/answer"));
      await a.page.getByRole("button", { name: "沖縄" }).click();
      await a.page.getByRole("button", { name: "決定" }).click();
      expect((await rejected).status()).toBe(409);
    };

    const first = await createQuiz("先に答えていた問題");
    await admin.post(`/admin/games/${first.gameId}/open`);
    await a.page.goto("/game");
    await expect(a.page.getByRole("button", { name: "沖縄" })).toBeVisible();
    await freeze();
    await answer(a.page, first.gameId, await choiceOf(first.gameId, "北海道"));
    await decide();
    await expect(a.page.locator(".game-done-stamp")).toBeVisible();
    await expect(a.page.getByRole("button", { name: "北海道" })).toHaveAttribute("aria-pressed", "true");
    await expect(a.page.getByRole("button", { name: "沖縄" })).toHaveAttribute("aria-pressed", "false");
    await expect(a.page.locator("main .error")).toHaveCount(0);
    await admin.post(`/admin/games/${first.gameId}/confirm`);

    const second = await createQuiz("もう終わっていた問題");
    await admin.post(`/admin/games/${second.gameId}/open`);
    await a.page.clock.resume();
    await a.page.goto("/game");
    await expect(a.page.locator("main")).toContainText(second.name);
    await freeze();
    await admin.post(`/admin/games/${second.gameId}/confirm`);
    await decide();
    await expect(a.page.locator("main")).toContainText("終わりました。結果の発表をお待ちください。");
    await expect(a.page.locator("main .error")).toHaveCount(0);
  });

  test("P2 画像付きのクイズ（問題と選択肢）では、選択肢が画像付きの大きいボタン（2 列）になる", async ({ browser }) => {
    const a = await participant(browser, admin, unique("画像 一郎"));
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const name = unique("この写真はどこ？").normalize("NFKC");

    // 管理画面で、問題と選択肢に画像を付けて作る（選択肢 3 は画像なし）
    await adm.getByRole("button", { name: "ゲームを作る" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.getByLabel("名前", { exact: true }).fill(name);
    await form
      .locator("input[type=file]")
      .first()
      .setInputFiles({
        name: "question.jpg",
        mimeType: "image/jpeg",
        buffer: await jpeg(adm, "#8e44ad"),
      });
    for (const [i, text] of ["海", "山", "川"].entries()) {
      await form.getByRole("textbox", { name: new RegExp(`^選択肢 ${i + 1}`) }).fill(text);
      if (i < 2) {
        await form
          .locator(".field", { hasText: `選択肢 ${i + 1} の画像` })
          .locator("input[type=file]")
          .setInputFiles({ name: `choice${i}.jpg`, mimeType: "image/jpeg", buffer: await jpeg(adm, "#16a085") });
      }
    }
    const save = form.getByRole("button", { name: "保存" });
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await save.click();
    await expect(form).toHaveCount(0, { timeout: 20_000 });

    const game: Game = (await admin.get("/admin/games")).games.find((g: Game) => g.name === name);
    await admin.post(`/admin/games/${game.gameId}/open`);
    await a.page.goto("/game");
    // 問題の画像と、選択肢の画像が読み込まれる
    const question = a.page.getByRole("img", { name: "問題の画像" });
    await expect(question).toBeVisible();
    await expect.poll(() => question.evaluate((e) => (e as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
    const choices = a.page.locator(".quiz-choices.with-images");
    await expect(choices.locator(".quiz-choice-image")).toHaveCount(2);
    await expect
      .poll(() =>
        choices
          .locator(".quiz-choice-image")
          .evaluateAll((els) => els.every((e) => (e as HTMLImageElement).naturalWidth > 0)),
      )
      .toBe(true);
    // スマホの幅で 2 列に並ぶ
    const columns = await choices.evaluate((e) => getComputedStyle(e).gridTemplateColumns.split(" ").length);
    expect(columns).toBe(2);
  });

  test("P2 ゲーム・景品のダイアログで、画像のファイルを選ぶ画面をキャンセルしても、ダイアログは閉じない。Esc では閉じる（#394）", async ({
    browser,
  }) => {
    const { page: adm } = await adminPage(browser);
    // ファイルを選ぶ画面は自動では開けないので、ブラウザがキャンセルのときにファイルの入力欄へ送るのと同じ、泡立つ cancel を送る
    const cancelPicker = (scope: ReturnType<typeof adm.locator>) =>
      scope.locator('input[type="file"]').first().dispatchEvent("cancel", { bubbles: true });

    await adm.goto("/admin/games");
    await adm.getByRole("button", { name: "ゲームを作る" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    const name = unique("キャンセルしても残る");
    await form.getByLabel("名前", { exact: true }).fill(name);
    await cancelPicker(form.getByRole("group", { name: "問題の画像（任意）", exact: true }));
    await expect(form).toBeVisible();
    await expect(form.getByLabel("名前", { exact: true })).toHaveValue(name);
    await form.getByLabel("名前", { exact: true }).press("Escape");
    await expect(form).toHaveCount(0);

    await adm.goto("/admin/prizes");
    await adm.getByRole("button", { name: "景品を登録" }).click();
    const prize = adm.locator("dialog.prize-dialog[open]");
    await prize.getByLabel("名前", { exact: true }).fill(name);
    await cancelPicker(prize);
    await expect(prize).toBeVisible();
    await expect(prize.getByLabel("名前", { exact: true })).toHaveValue(name);
    await prize.getByLabel("名前", { exact: true }).press("Escape");
    await expect(prize).toHaveCount(0);
  });

  test("P2 画像の欄には、欄を押して貼り付け（Ctrl+V）・「貼り付け」ボタン・ドラッグ＆ドロップでも画像を入れられ、ほかの欄には入らない", async ({
    browser,
  }) => {
    const { context, page: adm } = await adminPage(browser);
    await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: BASE_URL });
    await adm.goto("/admin/games");
    const name = unique("貼り付けた画像").normalize("NFKC");
    await adm.getByRole("button", { name: "ゲームを作る" }).click();
    const form = adm.locator("dialog.game-dialog[open]");
    await form.getByLabel("名前", { exact: true }).fill(name);
    for (const [i, text] of ["海", "山", "川"].entries()) {
      await form.getByRole("textbox", { name: new RegExp(`^選択肢 ${i + 1}`) }).fill(text);
    }
    const question = form.getByRole("group", { name: "問題の画像（任意）", exact: true });
    const choice = (n: number) => form.getByRole("group", { name: `選択肢 ${n} の画像（任意）`, exact: true });
    const chosen = (field: ReturnType<typeof choice>) => field.getByRole("img", { name: "選んだ画像" });
    const buffer = await jpeg(adm, "#d35400");

    // 問題の欄を押して貼り付けると、問題の欄にだけ入る（OS のクリップボードの代わりに、画像の入った paste を送る）
    await question.click({ position: { x: 4, y: 4 } });
    await expect(question).toBeFocused();
    await question.evaluate(
      (el, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], "copied.jpg", { type: "image/jpeg" }));
        el.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
      },
      [...buffer],
    );
    await expect(chosen(question)).toBeVisible();
    for (const n of [1, 2, 3]) await expect(chosen(choice(n))).toHaveCount(0);

    // 選択肢 1 の欄へ画像ファイルを落とす
    await choice(1).evaluate(
      (el, bytes) => {
        const data = new DataTransfer();
        data.items.add(new File([new Uint8Array(bytes)], "dropped.jpg", { type: "image/jpeg" }));
        el.dispatchEvent(new DragEvent("dragover", { dataTransfer: data, bubbles: true, cancelable: true }));
        el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
      },
      [...buffer],
    );
    await expect(chosen(choice(1))).toBeVisible();

    // 画像でないファイルを落とすと、理由が出て画像は入らない
    await choice(3).evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(["memo"], "memo.txt", { type: "text/plain" }));
      el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    });
    await expect(choice(3)).toContainText("画像のファイルではありません");
    await expect(chosen(choice(3))).toHaveCount(0);

    // 欄から外れた所（名前の入力欄）に落としても、ブラウザがファイルを開かない（既定の動作を止める）
    const opened = await form.getByLabel("名前", { exact: true }).evaluate((el) => {
      const data = new DataTransfer();
      data.items.add(new File(["x"], "stray.jpg", { type: "image/jpeg" }));
      return el.dispatchEvent(new DragEvent("drop", { dataTransfer: data, bubbles: true, cancelable: true }));
    });
    expect(opened).toBe(false);
    await expect(form).toBeVisible();

    // 選択肢 2 の「貼り付け」ボタンは、クリップボードの画像を読む
    await adm.evaluate(async () => {
      const canvas = document.createElement("canvas");
      canvas.width = 80;
      canvas.height = 60;
      canvas.getContext("2d")!.fillRect(0, 0, 80, 60);
      const png = await new Promise<Blob>((resolve) => canvas.toBlob((b) => resolve(b!), "image/png"));
      await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
    });
    await choice(2).getByRole("button", { name: "選択肢 2 の画像（任意）に貼り付け" }).click();
    await expect(chosen(choice(2))).toBeVisible();
    await expect(chosen(choice(3))).toHaveCount(0);

    // 保存すると、問題と選択肢 1・2 に画像が付く
    const save = form.getByRole("button", { name: "保存" });
    await expect(save).toBeEnabled({ timeout: 20_000 });
    await save.click();
    await expect(form).toHaveCount(0, { timeout: 20_000 });
    const game = (await admin.get("/admin/games")).games.find((g: { name: string }) => g.name === name);
    expect(game.imageId).toBeTruthy();
    expect(game.choices.map((c: { imageId?: string }) => Boolean(c.imageId))).toEqual([true, true, false]);
  });

  test("P2 結果入力の人選びで、絞り込み・全員の選択と解除・複数選択ができ、ほかの枠の人を選ぶと枠が移る（答えは残る。#481）", async ({
    browser,
  }) => {
    const tag = unique("人選び");
    const a = await participant(browser, admin, `${tag} 一`);
    const b = await participant(browser, admin, `${tag} 二`);
    const game = await createGame({
      format: "result",
      name: "人選びの大会",
      slots: [
        { name: "優勝", points: 30, userIds: [] },
        { name: "準優勝", points: 20, userIds: [] },
      ],
      answerText: "優勝は会場で発表します",
    });
    const { page: adm } = await adminPage(browser);
    await adm.goto("/admin/games");
    const card = gameCard(adm, game.name);
    const picker = adm.locator("dialog.game-dialog[open]");
    const count = picker.locator(".member-picker-count");

    // 絞り込みと、表示中の全員の選択・選択の解除
    await card.getByRole("button", { name: "優勝の人を選ぶ", exact: true }).click();
    await picker.getByRole("searchbox", { name: "絞り込み" }).fill(tag);
    await expect(picker.locator(".member-list li")).toHaveCount(2);
    await picker.getByRole("button", { name: "表示中の人を全員選ぶ" }).click();
    await expect(count).toHaveText("2 人を選択中");
    await picker.getByRole("button", { name: "選択を外す" }).click();
    await expect(count).toHaveText("0 人を選択中");
    // チェックで選ぶ（a だけ）
    await picker.locator(".member-list li", { hasText: a.user.name }).getByRole("checkbox").check();
    await picker.getByRole("button", { name: "保存" }).click();
    await expect(picker).toHaveCount(0);
    // 「優勝」が「準優勝」に当たらないよう、枠の名前は完全一致で探す
    const slot = (slotName: string) =>
      card
        .locator(".game-slots > li")
        .filter({ has: adm.locator(".game-slot-head strong").getByText(slotName, { exact: true }) });
    await expect(slot("優勝").locator(".game-slot-members")).toHaveText(new RegExp(a.user.name));

    // 絞り込まずに「全員を選ぶ」と、一覧の全員が選ばれる（保存しない）
    await card.getByRole("button", { name: "準優勝の人を選ぶ", exact: true }).click();
    await picker.getByRole("button", { name: "全員を選ぶ" }).click();
    const all = await picker.locator(".member-list li").count();
    await expect(count).toHaveText(`${all} 人を選択中`);
    await picker.getByRole("button", { name: "選択を外す" }).click();

    // ほかの枠（優勝）の a と、b を選ぶと、a は準優勝に移る
    await picker.getByRole("searchbox", { name: "絞り込み" }).fill(tag);
    const aRow = picker.locator(".member-list li", { hasText: a.user.name });
    await expect(aRow.locator(".member-other")).toHaveText("優勝");
    await aRow.getByRole("checkbox").check();
    await picker.locator(".member-list li", { hasText: b.user.name }).getByRole("checkbox").check();
    await expect(picker).toContainText("ほかの枠に入っている 1 人は、この枠に移ります。");
    await picker.getByRole("button", { name: "保存" }).click();
    await expect(picker).toHaveCount(0);
    await expect(slot("優勝").locator(".game-slot-members")).toHaveText("まだ選んでいません");
    await expect(slot("準優勝").locator(".game-slot-members")).toContainText(a.user.name);
    await expect(slot("準優勝").locator(".game-slot-members")).toContainText(b.user.name);
    // 人を選んで保存しても、ゲームに入れた答えは消えない（#481）
    expect((await mustGetGame(game.gameId)).answerText).toBe("優勝は会場で発表します");
  });
});
