import { GAME_FORMAT_LABEL, GAME_FORMATS, type GameFormat } from "@partally/shared";
import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  type AdminApi,
  acceptConfirm,
  adminApi,
  adminPage,
  awardOf,
  gameCard,
  participant,
  stopOpenGamesAndRounds,
  unique,
  useDefaultSettings,
  waitForAnswers,
} from "./helpers";

/**
 * ゲームを作る・直す画面（#433）。ほかの spec は準備のゲームを API で作るので、作成・編集の画面を全形式で確かめるのはここ。
 * docs/e2e-tests.md の 3 章・4 章と「画面の操作との対応」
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
test.afterEach(async ({ browser }) => {
  for (const context of browser.contexts()) await context.close();
  if (!admin) return;
  await stopOpenGamesAndRounds(admin);
});

type Person = Awaited<ReturnType<typeof participant>>;
/** 参加者のゲームの画面か、管理画面のプレビュー */
type Screen = Page | Locator;

const gameDialog = (adm: Page) => adm.locator("dialog.game-dialog[open]");
/** 枠・選択肢・点数の範囲の、i 行目（0 から） */
const row = (form: Locator, i: number) => form.locator(".game-form-slot").nth(i);
const pointsOf = (form: Locator, i: number) => row(form, i).getByLabel("点数");

async function save(form: Locator) {
  await form.getByRole("button", { name: "保存" }).click();
  await expect(form).toHaveCount(0);
}

/** 「ゲームを作る」を開き、形式を選んで名前を入れる */
async function openNewForm(adm: Page, format: GameFormat, name: string): Promise<Locator> {
  await adm.goto("/admin/games");
  await adm.getByRole("button", { name: "ゲームを作る" }).click();
  const form = gameDialog(adm);
  await form
    .locator("label.game-format-panel")
    .filter({ has: adm.locator("strong").getByText(GAME_FORMAT_LABEL[format], { exact: true }) })
    .click();
  await form.getByLabel("名前", { exact: true }).fill(name);
  return form;
}

/** 選択肢を 2 つにして文言を入れる（初めは 3 行） */
async function fillTwoChoices(form: Locator) {
  await form.getByRole("button", { name: "選択肢 3 を削除" }).click();
  await form.getByRole("textbox", { name: /^選択肢 1/ }).fill("北海道");
  await form.getByRole("textbox", { name: /^選択肢 2/ }).fill("沖縄");
}

/** 参加者の画面で選択肢を選んで決定する */
async function choose(screen: Screen, text: string) {
  await screen.getByRole("button", { name: text, exact: true }).click();
  await screen.getByRole("button", { name: "決定" }).click();
}

interface FormatSteps {
  /** 作成画面で、名前のほかに入れるもの（初めの値のままでよいものは入れない） */
  fill: (form: Locator) => Promise<void>;
  /** 編集画面で 12 点に直す欄と、直す前の値 */
  points: { field: (form: Locator) => Locator; before: string };
  /** 編集画面を開き直したときに、作ったときの値が入っていること（点数の欄のほかに） */
  kept?: (form: Locator) => Promise<void>;
  /** 参加者の画面と、管理画面のプレビューで答える（答え方が違う結果入力・代表チャレンジは play に書く） */
  answer?: (screen: Screen, people: { b: Person }) => Promise<void>;
  /** 結果入力は幹事が人を選び、代表チャレンジは参加して承認する */
  play?: (people: { a: Person; card: Locator; adm: Page }) => Promise<void>;
  /** 「終了」の確認に出る文（代表チャレンジは「正解」の確認） */
  endNote: (people: { a: Person }) => string;
  /** 終了のボタンの名前（省くと「終了」） */
  endButton?: string;
  /** ホームの内訳に出る文。12 点が入る人は a（投票だけは、選ばれた b） */
  award: string;
  winner?: "b";
  /** ほかに確かめる点数 */
  others?: (people: { a: Person; b: Person; name: string }) => Promise<void>;
}

/**
 * 形式ごとの手順。Record なので、形式を足して（GAME_FORMATS）ここに手順を書かないと、型の検査（npm run typecheck）で失敗する。
 * 画面から作れることを確かめないまま形式が増えるのを防ぐ（#433）
 */
const STEPS: Record<GameFormat, FormatSteps> = {
  quiz: {
    fill: fillTwoChoices,
    points: { field: (form) => pointsOf(form, 0), before: "10" },
    kept: (form) => expect(form.getByRole("textbox", { name: /^選択肢 2/ })).toHaveValue("沖縄"),
    answer: (screen) => choose(screen, "北海道"),
    endNote: () => "選んだ答えの点数（1 人）がポイントに入ります",
    award: "北海道",
  },
  result: {
    fill: async (form) => {
      await form.getByRole("button", { name: "枠を追加" }).click();
      await form.getByRole("textbox", { name: /^枠 1/ }).fill("優勝");
    },
    points: { field: (form) => pointsOf(form, 0), before: "10" },
    kept: (form) => expect(form.getByRole("textbox", { name: /^枠 1/ })).toHaveValue("優勝"),
    play: async ({ a, card, adm }) => {
      await card.getByRole("button", { name: "優勝の人を選ぶ", exact: true }).click();
      const picker = gameDialog(adm);
      // 二つ名は全員で重ならない（名前は、ほかの形式のテストの参加者と同じ）
      await picker.getByRole("searchbox", { name: "絞り込み" }).fill(a.user.epithet);
      await picker.getByRole("checkbox").check();
      await save(picker);
    },
    endNote: () => "選んだ人にポイントが入ります",
    award: "優勝",
  },
  number: {
    fill: (form) => form.getByRole("textbox", { name: /^正解の数/ }).fill("43"),
    points: { field: (form) => pointsOf(form, 0), before: "10" },
    kept: (form) => expect(form.getByRole("textbox", { name: /^正解の数/ })).toHaveValue("43"),
    answer: async (screen) => {
      await screen.getByRole("textbox", { name: /^予想する数/ }).fill("40");
      await screen.getByRole("button", { name: "決定" }).click();
    },
    endNote: () => "正解 43 に近い順の順位で点数（1 人）がポイントに入ります",
    award: "1 位",
  },
  vote: {
    fill: (form) => form.getByLabel(/^投票した人に入る点数/).fill("3"),
    points: { field: (form) => pointsOf(form, 0), before: "10" },
    kept: (form) => expect(form.getByLabel(/^投票した人に入る点数/)).toHaveValue("3"),
    answer: async (screen, { b }) => {
      await screen.getByRole("searchbox", { name: "名前・二つ名で探す" }).fill(b.user.epithet);
      await screen.locator(".game-vote-list").getByRole("button").click();
      await screen.locator(".game-decide-bar").getByRole("button", { name: "決定" }).click();
    },
    endNote: () => "得票の順位で選ばれた人（投票 1 人）にポイントが入ります",
    award: "1 位（1 票）",
    winner: "b",
    // 投票した a には、画面で入れた「投票した人に入る点数」が入る
    others: async ({ a, name }) => {
      await a.page.goto("/");
      await expect(awardOf(a.page, name)).toContainText("+3");
    },
  },
  keyword: {
    fill: (form) => form.getByRole("textbox", { name: /^合言葉/ }).fill("パーティー"),
    points: { field: (form) => pointsOf(form, 0), before: "10" },
    kept: (form) => expect(form.getByRole("textbox", { name: /^合言葉/ })).toHaveValue("パーティー"),
    answer: async (screen) => {
      await screen.getByRole("textbox", { name: "合言葉" }).fill("ぱーてぃー");
      await screen.getByRole("button", { name: "送る" }).click();
      await expect(screen.getByText("正解です！")).toBeVisible();
    },
    endNote: () => "正解した順で点数（正解 1 人）がポイントに入ります",
    award: "1 番目に正解",
  },
  lottery: {
    fill: async () => {},
    points: { field: (form) => pointsOf(form, 0), before: "10" },
    answer: (screen) => screen.getByRole("button", { name: "参加する" }).click(),
    endNote: () => "参加した 1 人から抽選して、当たった人にポイントが入ります",
    award: "1 等に当選",
  },
  dobon: {
    fill: fillTwoChoices,
    points: { field: (form) => pointsOf(form, 0), before: "10" },
    kept: (form) => expect(pointsOf(form, 1)).toHaveValue("0"),
    answer: (screen) => choose(screen, "北海道"),
    endNote: () => "外れを選んでいない人（1 人のうち）に、選んだ当たりの点数の合計がポイントに入ります",
    award: "当たり 1 個",
  },
  majority: {
    fill: fillTwoChoices,
    points: { field: (form) => form.getByLabel(/^多数派/), before: "10" },
    kept: (form) => expect(form.getByLabel(/^少数派/)).toHaveValue("0"),
    answer: (screen) => choose(screen, "北海道"),
    endNote: () => "票の最も多い選択肢を選んだ人に 12 点",
    award: "多数派（北海道）",
  },
  challenge: {
    fill: (form) => form.getByLabel(/^不正解のとき、観客/).fill("4"),
    points: { field: (form) => form.getByLabel(/^正解のとき、回答者/), before: "10" },
    kept: (form) => expect(form.getByLabel(/^不正解のとき、観客/)).toHaveValue("4"),
    play: async ({ a, card, adm }) => {
      await a.page.getByRole("button", { name: "回答者として参加" }).click();
      await card.getByRole("button", { name: "承認" }).click({ timeout: 15_000 });
      await acceptConfirm(adm);
    },
    endNote: ({ a }) => `${a.user.name.normalize("NFKC")} さんに 12 点が入ります`,
    endButton: "正解",
    award: "回答者（正解）",
  },
};

test.describe("全形式のゲームの作成", () => {
  for (const format of GAME_FORMATS) {
    const label = GAME_FORMAT_LABEL[format];
    test(`P1 ${label}のゲームを、作る・直す・開始・答える・終了まで画面だけで行うと、直した点数が入り、プレビューでも答えられる（#433）`, async ({
      browser,
    }) => {
      const steps = STEPS[format];
      const a = await participant(browser, admin, unique("作成 一郎"));
      const b = await participant(browser, admin, unique("作成 二郎"));
      const { page: adm } = await adminPage(browser);
      const name = unique(`画面で作る${label}`).normalize("NFKC");

      // 作る
      const form = await openNewForm(adm, format, name);
      await steps.fill(form);
      await save(form);
      const card = gameCard(adm, name);
      await expect(card.locator(".status")).toHaveText("下書き");
      await expect(card.locator(".game-format")).toContainText(label);

      // 直す：画面を開き直しても、作ったときの値が編集画面に入っている
      await adm.reload();
      await card.getByRole("button", { name: "編集" }).click();
      await expect(form).toContainText(`形式: ${label}`);
      await expect(form.getByLabel("名前", { exact: true })).toHaveValue(name);
      await expect(steps.points.field(form)).toHaveValue(steps.points.before);
      await steps.kept?.(form);
      await steps.points.field(form).fill("12");
      await save(form);

      // プレビューで答えられる。答えた後の表示はプレビューだけの処理なので、参加者の画面とは別に確かめる
      if (steps.answer) {
        await card.getByRole("button", { name: "プレビュー" }).click();
        const preview = adm.locator("dialog.game-preview-dialog[open]");
        await steps.answer(preview, { b });
        await expect(preview.locator(".game-done-stamp")).toBeVisible();
        await preview.getByRole("button", { name: "閉じる" }).click();
      }

      // 開始して答える（プレビューの答えは残っていない）
      await card.getByRole("button", { name: "開始" }).click();
      await expect(card.locator(".status")).toHaveText("開催中");
      await a.page.goto("/game");
      await steps.play?.({ a, card, adm });
      if (steps.answer) {
        await steps.answer(a.page, { b });
        await expect(a.page.locator(".game-done-stamp")).toBeVisible();
        const game = (await admin.get("/admin/games")).games.find((g: { name: string }) => g.name === name);
        await waitForAnswers(admin, game.gameId, (answers) => answers.length === 1);
      }

      // 終了する。確認の文に、何にポイントが入るかと人数が出る（人数は一覧を読み直した時点のもの）
      await adm.reload();
      await card.getByRole("button", { name: steps.endButton ?? "終了", exact: true }).click();
      await expect(adm.locator("dialog.confirm-dialog[open]")).toContainText(steps.endNote({ a }));
      await acceptConfirm(adm);
      await expect(card.locator(".status")).toHaveText("終了");

      // 編集画面で直した点数が入る
      const winner = steps.winner === "b" ? b : a;
      await winner.page.goto("/");
      await expect(awardOf(winner.page, name)).toContainText(steps.award);
      await expect(awardOf(winner.page, name)).toContainText("+12");
      await steps.others?.({ a, b, name });
    });
  }
});

test.describe("ゲームの編集画面", () => {
  type Saved = {
    ranks: { from: number; to: number; points: number }[];
    choices: { text: string; points: number }[];
    slots: { name: string; userIds: string[] }[];
  };
  const saved = async (name: string): Promise<Saved> => {
    const game = (await admin.get("/admin/games")).games.find((g: { name: string }) => g.name === name);
    expect(game, `ゲーム「${name}」が一覧に無い`).toBeDefined();
    return game;
  };

  test("P1 順位と点数の範囲を追加・削除でき、空欄・逆転・重なりがあると理由が出て保存できない（#433）", async ({
    browser,
  }) => {
    const { page: adm } = await adminPage(browser);
    const name = unique("範囲を足す予想").normalize("NFKC");
    const form = await openNewForm(adm, "number", name);
    const from = (i: number) => row(form, i).getByLabel("何位から");
    const to = (i: number) => row(form, i).getByLabel("何位まで");
    const saveButton = form.getByRole("button", { name: "保存" });

    // 追加した範囲は、前の範囲（2〜3 位 5 点）のすぐ後から、少し低い点数で始まる
    await form.getByRole("button", { name: "範囲を追加" }).click();
    await expect(from(2)).toHaveValue("4");
    await expect(to(2)).toHaveValue("4");
    await expect(pointsOf(form, 2)).toHaveValue("3");

    for (const [change, restore, reason] of [
      [() => to(2).fill(""), () => to(2).fill("6"), "空欄の項目がある範囲があります。"],
      [() => to(2).fill("3"), () => to(2).fill("6"), "「から」が「まで」より大きい範囲があります。"],
      [() => from(2).fill("3"), () => from(2).fill("4"), "重なっている範囲があります。"],
    ] as const) {
      await change();
      await expect(form.locator(".error")).toHaveText(reason);
      await expect(saveButton).toBeDisabled();
      await restore();
      await expect(form.locator(".error")).toHaveCount(0);
    }
    await form.getByRole("button", { name: "範囲 1 を削除" }).click();
    await save(form);
    expect((await saved(name)).ranks).toEqual([
      { from: 2, to: 3, points: 5 },
      { from: 4, to: 6, points: 3 },
    ]);
  });

  test("P2 選択肢と枠を「↑」「↓」で並べ替えられ、結果入力では選んだ人が枠と一緒に動く（#433）", async ({ browser }) => {
    const a = await participant(browser, admin, unique("並べ替え 一郎"));
    const { page: adm } = await adminPage(browser);

    // 選択肢：点数も一緒に動き、参加者にも並べ替えた順に出る
    const quiz = unique("並べ替えるクイズ").normalize("NFKC");
    const form = await openNewForm(adm, "quiz", quiz);
    for (const [i, text] of ["春", "夏", "秋"].entries()) {
      await form.getByRole("textbox", { name: new RegExp(`^選択肢 ${i + 1}`) }).fill(text);
    }
    await expect(form.getByRole("button", { name: "選択肢 1 を上へ" })).toBeDisabled();
    await expect(form.getByRole("button", { name: "選択肢 3 を下へ" })).toBeDisabled();
    await form.getByRole("button", { name: "選択肢 1 を下へ" }).click();
    await form.getByRole("button", { name: "選択肢 3 を上へ" }).click();
    await save(form);
    expect((await saved(quiz)).choices.map((c) => [c.text, c.points])).toEqual([
      ["夏", 0],
      ["秋", 0],
      ["春", 10],
    ]);
    await gameCard(adm, quiz).getByRole("button", { name: "開始" }).click();
    await expect(gameCard(adm, quiz).locator(".status")).toHaveText("開催中");
    await a.page.goto("/game");
    await expect(a.page.locator(".quiz-choices button")).toHaveText([/夏/, /秋/, /春/]);

    // 枠：人を選んだ結果入力を編集すると、選んだ人数が出て、並べ替えても人は枠に付いたまま
    const result = unique("並べ替える大会").normalize("NFKC");
    await admin.post("/admin/games", {
      format: "result",
      name: result,
      slots: [
        { name: "準優勝", points: 20, userIds: [a.user.userId] },
        { name: "優勝", points: 30, userIds: [] },
      ],
    });
    await adm.reload();
    await gameCard(adm, result).getByRole("button", { name: "編集" }).click();
    await expect(row(form, 0)).toContainText("選んだ人: 1 人");
    await expect(row(form, 1)).not.toContainText("選んだ人");
    await form.getByRole("button", { name: "枠 2 を上へ" }).click();
    await save(form);
    expect((await saved(result)).slots.map((s) => [s.name, s.userIds])).toEqual([
      ["優勝", []],
      ["準優勝", [a.user.userId]],
    ]);
  });
});
