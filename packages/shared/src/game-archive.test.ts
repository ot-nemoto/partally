import { strToU8, unzipSync, zipSync } from "fflate";
import { describe, expect, it } from "vitest";
import { buildGameArchive, type GameArchiveItem, readGameArchive } from "./game-archive.js";
import { buildPrizeArchive } from "./prize-archive.js";

const jpeg = (n: number) => new Uint8Array([0xff, 0xd8, n, 0xff, 0xd9]);
const base = {
  description: "",
  choices: [],
  slots: [],
  ranks: [],
  voterPoints: 0,
  majorityPoints: 0,
  minorityPoints: 0,
  responderPoints: 0,
  audiencePoints: 0,
};
const ranks = [
  { from: 1, to: 1, points: 10 },
  { from: 2, to: 3, points: 5 },
];
const games: GameArchiveItem[] = [
  {
    ...base,
    format: "quiz",
    name: "この人は誰?",
    description: "写真の人を当ててください",
    image: jpeg(1),
    // 答えの文章と画像（#481）
    answerText: "正解は A さん",
    answerImage: jpeg(4),
    choices: [
      { text: "A さん", points: 10, image: jpeg(2) },
      { text: "B さん", points: 0 },
    ],
  },
  { ...base, format: "result", name: "ビンゴ", slots: [{ name: "優勝", points: 30 }] },
  { ...base, format: "number", name: "身長は?", ranks, correctNumber: 72 },
  { ...base, format: "number", name: "間違いはいくつ?", ranks, correctNumber: 7, overIsOut: true },
  { ...base, format: "vote", name: "ベストドレッサー", ranks, voterPoints: 1 },
  { ...base, format: "keyword", name: "宝探し", ranks, keyword: "パーティー" },
  { ...base, format: "keyword", name: "3 回まで", ranks, keyword: "はなび", keywordMaxAttempts: 3 },
  { ...base, format: "keyword", name: "別の正解", ranks, keyword: "はなび", keywordAliases: ["花火", "fireworks"] },
  { ...base, format: "lottery", name: "抽選会", ranks: [{ from: 1, to: 3, points: 5 }] },
  {
    ...base,
    format: "dobon",
    name: "今月誕生日の人は?",
    choices: [
      { text: "A さん", points: 10, image: jpeg(3) },
      { text: "B さん", points: 0 },
      { text: "C さん", points: 5 },
    ],
  },
  {
    ...base,
    format: "majority",
    name: "犬派? 猫派?",
    choices: [
      { text: "犬派", points: 0 },
      { text: "猫派", points: 0 },
    ],
    majorityPoints: 10,
    minorityPoints: 5,
  },
  { ...base, format: "challenge", name: "代表チャレンジ", responderPoints: 10, audiencePoints: 3 },
  // 押した人だけを観客にする（#457）。全員を観客にするとき（既定）は項目を持たない
  {
    ...base,
    format: "challenge",
    name: "押した人だけ観客",
    responderPoints: 10,
    audiencePoints: 3,
    audienceAll: false,
  },
];
const manifest = (list: unknown[], extra: Record<string, unknown> = {}) =>
  strToU8(
    JSON.stringify({
      format: "partally-games",
      version: 1,
      exportedAt: "2026-01-01T00:00:00.000Z",
      games: list,
      ...extra,
    }),
  );
const errorOf = (files: Record<string, Uint8Array>) => {
  const result = readGameArchive(zipSync(files));
  return result.ok ? undefined : result.error;
};

describe("ゲームの ZIP", () => {
  it("8 つの形式を書き出して読むと、同じゲームに戻る（画像は問題・答え・選択肢の順に通し番号で入る）", () => {
    const zip = buildGameArchive(games, "2026-01-01T00:00:00.000Z");
    expect(Object.keys(unzipSync(zip)).sort()).toEqual([
      "games.json",
      "images/01.jpg",
      "images/02.jpg",
      "images/03.jpg",
      "images/04.jpg",
    ]);
    expect(readGameArchive(zip)).toEqual({ ok: true, games });
  });

  it("状態・答え・枠に選んだ人は入れない（取り込むと下書きで、枠は空）", () => {
    const result = readGameArchive(
      zipSync({
        "games.json": manifest([
          {
            format: "result",
            name: "ビンゴ",
            status: "confirmed",
            slots: [{ name: "優勝", points: 30, userIds: ["U1"] }],
          },
        ]),
      }),
    );
    expect(result).toEqual({
      ok: true,
      games: [{ ...base, format: "result", name: "ビンゴ", slots: [{ name: "優勝", points: 30 }] }],
    });
  });

  it("1 つ上のフォルダに入っていても読める。省いた項目は既定の値になる", () => {
    const result = readGameArchive(
      zipSync({
        "ゲーム/games.json": manifest([
          {
            format: "quiz",
            name: "Q",
            image: "images/q.png",
            choices: [
              { text: "あ", points: 1 },
              { text: "い", points: 0 },
            ],
          },
        ]),
        "ゲーム/images/q.png": jpeg(9),
        "__MACOSX/ゲーム/._games.json": strToU8("x"),
      }),
    );
    expect(result).toEqual({
      ok: true,
      games: [
        {
          ...base,
          format: "quiz",
          name: "Q",
          image: jpeg(9),
          choices: [
            { text: "あ", points: 1 },
            { text: "い", points: 0 },
          ],
        },
      ],
    });
  });

  it("入っていたラウンドも書き出して読む。形の合わないラウンドは付けずに読む", () => {
    const withRound: GameArchiveItem[] = [
      { ...games[0]!, round: { name: "第 1 部", position: 0, index: 1 } },
      { ...games[1]!, round: { name: "第 1 部", position: 0, index: 0 } },
      games[2]!,
    ];
    const read = readGameArchive(buildGameArchive(withRound, "2026-01-01T00:00:00.000Z"));
    expect(read.ok && read.games.map((g) => g.round)).toEqual([
      { name: "第 1 部", position: 0, index: 1 },
      { name: "第 1 部", position: 0, index: 0 },
      undefined,
    ]);
    const bad = readGameArchive(
      zipSync({
        "games.json": manifest([
          { ...base, format: "result", name: "A", slots: [], round: { name: "", position: 0, index: 0 } },
          { ...base, format: "result", name: "B", slots: [], round: { name: "R", position: -1, index: 0 } },
        ]),
      }),
    );
    expect(bad.ok && bad.games.map((g) => g.round)).toEqual([undefined, undefined]);
  });

  it("1 問ずつ出すラウンドは、出し方も書き出して読む。知らない出し方は、まとめて出すとして読む", () => {
    const withMode: GameArchiveItem[] = [
      { ...games[0]!, round: { name: "早押し", position: 0, index: 0, mode: "sequential" } },
      { ...games[1]!, round: { name: "まとめ", position: 1, index: 0 } },
    ];
    const read = readGameArchive(buildGameArchive(withMode, "2026-01-01T00:00:00.000Z"));
    expect(read.ok && read.games.map((g) => g.round)).toEqual([
      { name: "早押し", position: 0, index: 0, mode: "sequential" },
      { name: "まとめ", position: 1, index: 0 },
    ]);
    const unknown = readGameArchive(
      zipSync({
        "games.json": manifest([
          { ...base, format: "result", name: "A", slots: [], round: { name: "R", position: 0, index: 0, mode: "x" } },
        ]),
      }),
    );
    expect(unknown.ok && unknown.games.map((g) => g.round)).toEqual([{ name: "R", position: 0, index: 0 }]);
  });

  it("ラウンドの答えを出す時間も書き出して読む。決まりに合わない値は、無しとして読む（#482）", () => {
    const round = { name: "答え", position: 0, index: 0, mode: "sequential" as const, timeLimitSeconds: 60 };
    const read = readGameArchive(
      buildGameArchive([{ ...games[0]!, round: { ...round, revealSeconds: 10 } }], "2026-01-01T00:00:00.000Z"),
    );
    expect(read.ok && read.games.map((g) => g.round)).toEqual([{ ...round, revealSeconds: 10 }]);
    const bad = readGameArchive(
      zipSync({
        "games.json": manifest(
          [0, -1, 301, 1.5, "10"].map((revealSeconds, i) => ({
            ...base,
            format: "result",
            name: `A${i}`,
            slots: [],
            round: { ...round, index: i, revealSeconds },
          })),
        ),
      }),
    );
    expect(bad.ok && bad.games.map((g) => g.round?.revealSeconds)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
  });

  it("ラウンドの制限時間も書き出して読む。作成の決まりに合わない制限時間は、無しとして読む（#380）", () => {
    const withLimit: GameArchiveItem[] = [
      { ...games[0]!, round: { name: "時間", position: 0, index: 0, timeLimitSeconds: 900 } },
    ];
    const read = readGameArchive(buildGameArchive(withLimit, "2026-01-01T00:00:00.000Z"));
    expect(read.ok && read.games.map((g) => g.round)).toEqual([
      { name: "時間", position: 0, index: 0, timeLimitSeconds: 900 },
    ]);
    const bad = readGameArchive(
      zipSync({
        "games.json": manifest(
          [0, 29, 10801, 30.5, "60"].map((timeLimitSeconds, i) => ({
            ...base,
            format: "result",
            name: `A${i}`,
            slots: [],
            round: { name: "R", position: 0, index: i, timeLimitSeconds },
          })),
        ),
      }),
    );
    expect(bad.ok && bad.games.map((g) => g.round?.timeLimitSeconds)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    ]);
    // 前の版のファイルは「分」で入っている（#444）
    const old = readGameArchive(
      zipSync({
        "games.json": manifest([
          {
            ...base,
            format: "result",
            name: "A",
            slots: [],
            round: { name: "R", position: 0, index: 0, timeLimitMinutes: 3 },
          },
        ]),
      }),
    );
    expect(old.ok && old.games[0]!.round).toEqual({ name: "R", position: 0, index: 0, timeLimitSeconds: 180 });
  });

  it("形の違うファイルや、作成の決まりに合わないゲームは、理由を出して何も取り込まない", () => {
    expect(readGameArchive(strToU8("zip ではない"))).toMatchObject({ ok: false });
    expect(errorOf({ "a.txt": strToU8("x") })).toContain("games.json がありません");
    // 景品の ZIP を取り違えた
    expect(readGameArchive(buildPrizeArchive([{ name: "x", quantity: 1, positions: [] }], "t"))).toMatchObject({
      ok: false,
      error: expect.stringContaining("games.json がありません"),
    });
    expect(errorOf({ "games.json": manifest([], { format: "partally-prizes" }) })).toContain(
      "ゲームのエクスポートの形ではありません",
    );
    expect(errorOf({ "games.json": manifest([], { version: 2 }) })).toContain("対応していない版");
    expect(errorOf({ "games.json": manifest([]) })).toContain("1 つも入っていません");
    // 選択肢を付けられない形式に選択肢、知らない形式、合言葉を付けられない形式に合言葉、範囲が重なる
    expect(
      errorOf({ "games.json": manifest([{ format: "result", name: "Q", choices: [{ text: "a", points: 1 }] }]) }),
    ).toContain("1 件目（Q）: choices");
    expect(errorOf({ "games.json": manifest([{ format: "bingo", name: "B" }]) })).toContain("format");
    expect(errorOf({ "games.json": manifest([{ format: "vote", name: "K", keyword: "a" }]) })).toContain("keyword");
    expect(errorOf({ "games.json": manifest([{ format: "vote", name: "K", keywordMaxAttempts: 3 }]) })).toContain(
      "keywordMaxAttempts",
    );
    expect(
      errorOf({ "games.json": manifest([{ format: "keyword", name: "K", keyword: "a", keywordAliases: ["Ａ"] }]) }),
    ).toContain("同じ言葉");
    expect(errorOf({ "games.json": manifest([{ format: "keyword", name: "K", keywordMaxAttempts: 0 }]) })).toContain(
      "keywordMaxAttempts",
    );
    expect(
      errorOf({
        "games.json": manifest([
          {
            format: "number",
            name: "N",
            ranks: [
              { from: 1, to: 3, points: 1 },
              { from: 2, to: 4, points: 1 },
            ],
          },
        ]),
      }),
    ).toContain("重なっています");
    expect(errorOf({ "games.json": manifest([{ format: "result", name: "R" }, "x"]) })).toContain("2 件目: ゲームの形");
    expect(errorOf({ "games.json": manifest([{ format: "result", name: "R", slots: "x" }]) })).toContain("枠の形");
    // 画像が無い・パスが正しくない
    expect(errorOf({ "games.json": manifest([{ format: "result", name: "R", image: "images/x.jpg" }]) })).toContain(
      "問題の画像 images/x.jpg が ZIP の中にありません",
    );
    expect(
      errorOf({ "games.json": manifest([{ format: "result", name: "R", answerImage: "images/y.jpg" }]) }),
    ).toContain("答えの画像 images/y.jpg が ZIP の中にありません");
    expect(
      errorOf({
        "games.json": manifest([
          {
            format: "quiz",
            name: "Q",
            choices: [
              { text: "a", points: 1 },
              { text: "b", points: 0, image: 3 },
            ],
          },
        ]),
      }),
    ).toContain("選択肢 2 の画像のパスが正しくありません");
  });
});
