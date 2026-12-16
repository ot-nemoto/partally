import { describe, expect, it } from "vitest";
import { gameBannerText } from "./game-banner.js";
import {
  dobonResult,
  dobonResultLabel,
  formatRankRange,
  GAME_FORMAT_RULES,
  gameConfirmProblem,
  gameStartProblem,
  hasGameAnswers,
  hasGameChoices,
  hasGameRanks,
  majorityResultText,
  majoritySideLabel,
  majoritySides,
  matchesKeyword,
  normalizeKeyword,
  rankNumberAnswers,
  rankRangeOf,
  rankUnit,
  shuffle,
  tallyMajority,
  tallyVotes,
} from "./game-rules.js";
import { GAME_FORMATS, gameAnswerRequestSchema } from "./schemas.js";

describe("数値予想の順位", () => {
  const ranks = [
    { from: 1, to: 2, points: 30 },
    { from: 3, to: 5, points: 10 },
  ];

  it("正解に近い順に順位を付け、同じ差は同じ順位（次は人数分飛ばす）にして、範囲の点数を付ける", () => {
    // 正解 50: 差は 0, 2, 2, 5, 10, 40
    const result = rankNumberAnswers([50, 48, 52, 45, 60, 90], 50, ranks);
    expect(result.map((r) => [r.diff, r.rank, r.points])).toEqual([
      [0, 1, 30],
      [2, 2, 30],
      [2, 2, 30],
      [5, 4, 10],
      [10, 5, 10],
      [40, 6, 0],
    ]);
  });

  it("同じ差が範囲をまたぐときも同じ順位（その順位の範囲の点数）", () => {
    const result = rankNumberAnswers([10, 20, 20, 20], 15, ranks);
    // 差 5 が 4 人とも 1 位
    expect(result.map((r) => [r.rank, r.points])).toEqual([
      [1, 30],
      [1, 30],
      [1, 30],
      [1, 30],
    ]);
    expect(rankNumberAnswers([], 15, ranks)).toEqual([]);
  });

  it("正解を超えたらアウトなら、超えた答えは順位なし・0 点にし、正解以下の答えだけで順位を付ける", () => {
    const three = [{ from: 1, to: 3, points: 10 }];
    // 正解 7: 7・6・8・5 → 1 位・2 位・アウト・3 位
    expect(rankNumberAnswers([7, 6, 8, 5], 7, three, true)).toEqual([
      { diff: 0, over: false, rank: 1, points: 10 },
      { diff: 1, over: false, rank: 2, points: 10 },
      { diff: 1, over: true, points: 0 },
      { diff: 2, over: false, rank: 3, points: 10 },
    ]);
    // オフなら今までどおり、8 は 6 と同じ 2 位
    expect(rankNumberAnswers([7, 6, 8, 5], 7, three).map((r) => [r.rank, r.over])).toEqual([
      [1, false],
      [2, false],
      [2, false],
      [4, false],
    ]);
    // 全員が超えたら、誰も順位が付かない
    expect(rankNumberAnswers([9, 10], 7, three, true).map((r) => [r.rank, r.points])).toEqual([
      [undefined, 0],
      [undefined, 0],
    ]);
  });

  it("範囲の書き方", () => {
    expect(formatRankRange({ from: 1, to: 5 })).toBe("1〜5 位");
    expect(formatRankRange({ from: 3, to: 3 })).toBe("3 位");
  });
});

describe("投票の集計", () => {
  it("票の多い順に順位を付け、同じ票数は同じ順位（次は人数分飛ばす）にして、範囲の点数を付ける", () => {
    const ranks = [
      { from: 1, to: 1, points: 30 },
      { from: 2, to: 3, points: 10 },
    ];
    // a 3 票、b・c 2 票、d 1 票
    const result = tallyVotes(["a", "b", "a", "c", "d", "b", "a", "c"], ranks);
    expect(result).toEqual([
      { userId: "a", votes: 3, rank: 1, points: 30 },
      { userId: "b", votes: 2, rank: 2, points: 10 },
      { userId: "c", votes: 2, rank: 2, points: 10 },
      { userId: "d", votes: 1, rank: 4, points: 0 },
    ]);
  });

  it("票が無ければ空", () => {
    expect(tallyVotes([], [{ from: 1, to: 1, points: 1 }])).toEqual([]);
  });
});

describe("合言葉の比べ方", () => {
  it("全角・半角、大文字・小文字、カタカナ・ひらがな、空白の違いをなくす", () => {
    const base = normalizeKeyword("ぱーてぃー 2026");
    for (const s of ["パーティー2026", "ﾊﾟｰﾃｨｰ ２０２６", " ぱーてぃー　2026 "]) expect(normalizeKeyword(s)).toBe(base);
    expect(normalizeKeyword("ABC")).toBe(normalizeKeyword("ａｂｃ"));
    expect(normalizeKeyword("ぱーてぃ")).not.toBe(base);
  });

  it("合言葉か別の正解のどれかに合えば正解。合言葉が無ければ、別の正解があっても正解にしない", () => {
    const game = { keyword: "はなび", keywordAliases: ["花火", "fireworks"] };
    for (const s of ["ハナビ", "花火", "FIREWORKS", " fire works "]) expect(matchesKeyword(game, s)).toBe(true);
    expect(matchesKeyword(game, "たいこ")).toBe(false);
    expect(matchesKeyword(game, undefined)).toBe(false);
    expect(matchesKeyword({ keyword: "はなび" }, "花火")).toBe(false);
    expect(matchesKeyword({ keywordAliases: ["花火"] }, "花火")).toBe(false);
  });
});

describe("抽選の順番", () => {
  it("渡した乱数で並べ替え、元の配列は変えない", () => {
    const items = ["a", "b", "c", "d"];
    // 常に 0 を返すと、後ろから順に先頭と入れ替わる
    expect(shuffle(items, () => 0)).toEqual(["b", "c", "d", "a"]);
    // 常に最大を返すと、そのまま
    expect(shuffle(items, (max) => max - 1)).toEqual(items);
    expect(items).toEqual(["a", "b", "c", "d"]);
    expect(shuffle([], () => 0)).toEqual([]);
  });

  it("すべての並びが同じくらい出る", () => {
    const counts = new Map<string, number>();
    for (let n = 0; n < 6000; n++) {
      const key = shuffle(["a", "b", "c"], (max) => Math.floor(Math.random() * max)).join("");
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
    expect(counts.size).toBe(6);
    for (const c of counts.values()) expect(c).toBeGreaterThan(800);
  });
});

describe("順位が入る範囲", () => {
  const ranks = [
    { from: 1, to: 1, points: 30 },
    { from: 2, to: 5, points: 10 },
  ];

  it("範囲の端も含め、順位が入る範囲を返す。どこにも入らなければ undefined", () => {
    expect(rankRangeOf(ranks, 1)?.points).toBe(30);
    expect(rankRangeOf(ranks, 2)?.points).toBe(10);
    expect(rankRangeOf(ranks, 5)?.points).toBe(10);
    expect(rankRangeOf(ranks, 6)).toBeUndefined();
    expect(rankRangeOf(ranks, 0)).toBeUndefined();
    expect(rankRangeOf([], 1)).toBeUndefined();
  });
});

describe("形式ごとの決まり", () => {
  it("すべての形式に決まりがあり、答えに使う項目は答えの入力の項目", () => {
    expect(Object.keys(GAME_FORMAT_RULES).sort()).toEqual([...GAME_FORMATS].sort());
    const answerKeys = Object.keys(gameAnswerRequestSchema.shape);
    for (const rule of Object.values(GAME_FORMAT_RULES)) {
      if (rule.answerField) expect(answerKeys).toContain(rule.answerField);
    }
    // 形式ごとに別の項目で答える。多数決はクイズと同じく、選んだ選択肢 1 つで答える
    const fields = Object.entries(GAME_FORMAT_RULES).flatMap(([format, r]) =>
      r.answerField && format !== "majority" ? [r.answerField] : [],
    );
    expect(new Set(fields).size).toBe(fields.length);
    expect(GAME_FORMAT_RULES.majority.answerField).toBe(GAME_FORMAT_RULES.quiz.answerField);
  });

  it("答える形式・順位の範囲を使う形式・順位の単位", () => {
    expect(GAME_FORMATS.filter((format) => hasGameAnswers({ format }))).toEqual([
      "quiz",
      "number",
      "vote",
      "keyword",
      "lottery",
      "dobon",
      "majority",
      "challenge",
    ]);
    expect(GAME_FORMATS.filter((format) => hasGameRanks({ format }))).toEqual(["number", "vote", "keyword", "lottery"]);
    expect(GAME_FORMATS.filter((format) => hasGameChoices({ format }))).toEqual(["quiz", "dobon", "majority"]);
    expect(GAME_FORMATS.map(rankUnit)).toEqual(["位", "位", "位", "位", "番目", "等", "位", "位", "位"]);
  });
});

describe("代表チャレンジ（#427）", () => {
  const game = { format: "challenge" as const, slots: [], ranks: [] };
  it("回答者と判定がそろうまで終了できない", () => {
    expect(gameConfirmProblem(game)).toContain("承認");
    expect(gameConfirmProblem({ ...game, responderId: "u1" })).toContain("承認");
    expect(gameConfirmProblem({ ...game, responderId: "u1", verdict: "wrong" })).toBeUndefined();
  });

  it("お知らせは、参加したか・回答者が決まったかで変わる", () => {
    const current = { gameId: "g", format: "challenge" as const, name: "第 1 問", description: "", choices: [] };
    const note = (extra: object, lang?: "ja" | "en") => gameBannerText({ ...current, ...extra }, lang).note;
    expect(note({})).toBe("第 1 問・タップして参加する");
    expect(note({ myRole: "audience" })).toBe("第 1 問・参加済み");
    expect(note({ responder: { displayName: "一郎", me: false } })).toBe("第 1 問・回答者は 一郎 さん");
    expect(note({ responder: { displayName: "一郎", me: true } }, "en")).toBe("第 1 問 · You’re the responder");
  });
});

describe("多数決", () => {
  const choices = [
    { choiceId: "dog", text: "犬派" },
    { choiceId: "cat", text: "猫派" },
    { choiceId: "bird", text: "鳥派" },
  ];
  const sides = (ids: (string | undefined)[]) =>
    Object.fromEntries(tallyMajority(choices, ids).map((t) => [t.choiceId, [t.votes, t.side]]));

  it("票の最も多い選択肢が多数派、最も少ない選択肢が少数派。どちらでもない選択肢は side なし", () => {
    expect(sides(["dog", "dog", "dog", "cat", "cat", "bird"])).toEqual({
      dog: [3, "majority"],
      cat: [2, undefined],
      bird: [1, "minority"],
    });
  });

  it("同じ票数なら全部が多数派（少数派）", () => {
    expect(sides(["dog", "dog", "cat", "cat", "bird"])).toEqual({
      dog: [2, "majority"],
      cat: [2, "majority"],
      bird: [1, "minority"],
    });
    expect(sides(["dog", "dog", "cat", "bird"])).toEqual({
      dog: [2, "majority"],
      cat: [1, "minority"],
      bird: [1, "minority"],
    });
  });

  it("0 票の選択肢も数える（0 票の選択肢が少数派になり、選んだ人はいない）", () => {
    expect(sides(["dog", "dog", "cat"])).toEqual({
      dog: [2, "majority"],
      cat: [1, undefined],
      bird: [0, "minority"],
    });
    // 全員が同じ選択肢を選んだら、ほかの選択肢（0 票）が少数派
    expect(sides(["dog", "dog"])).toEqual({ dog: [2, "majority"], cat: [0, "minority"], bird: [0, "minority"] });
  });

  it("すべての選択肢が同じ票数なら、多数派も少数派も決まらない（引き分け）。答えが無いときも同じ", () => {
    expect(sides(["dog", "cat", "bird"])).toEqual({ dog: [1, undefined], cat: [1, undefined], bird: [1, undefined] });
    expect(sides([])).toEqual({ dog: [0, undefined], cat: [0, undefined], bird: [0, undefined] });
    expect(majoritySides([4])).toEqual([undefined]);
  });

  it("今は無い選択肢への票と、選択肢の無い答えは数えない", () => {
    expect(sides(["dog", "gone", undefined, "cat", "cat"])).toEqual({
      dog: [1, undefined],
      cat: [2, "majority"],
      bird: [0, "minority"],
    });
  });

  it("結果の文と、多数派・少数派の名前", () => {
    const text = (ids: string[], lang?: "ja" | "en") => majorityResultText(choices, tallyMajority(choices, ids), lang);
    expect(text(["dog", "dog", "cat", "cat", "bird"])).toBe("多数派: 犬派・猫派 / 少数派: 鳥派");
    expect(text(["dog", "cat", "bird"])).toBe("引き分け");
    expect(text(["dog", "dog", "cat", "bird"], "en")).toBe("Majority: 犬派 / Minority: 猫派, 鳥派");
    expect(text([], "en")).toBe("Tie");
    expect([majoritySideLabel("majority"), majoritySideLabel("minority", "en")]).toEqual(["多数派", "Minority"]);
  });
});

describe("ドボン", () => {
  const choices = [
    { choiceId: "a", points: 10 },
    { choiceId: "b", points: 5 },
    { choiceId: "c", points: 0 },
    { choiceId: "d", points: 0 },
  ];

  it("外れ（0 点の選択肢）を選んでいなければ、選んだ点数の合計", () => {
    expect(dobonResult(choices, ["a"])).toEqual({ busted: false, hits: 1, points: 10 });
    expect(dobonResult(choices, ["a", "b"])).toEqual({ busted: false, hits: 2, points: 15 });
  });

  it("外れを 1 つでも選んでいれば 0 点", () => {
    expect(dobonResult(choices, ["a", "b", "c"])).toEqual({ busted: true, hits: 0, points: 0 });
    expect(dobonResult(choices, ["d"])).toEqual({ busted: true, hits: 0, points: 0 });
  });

  it("今は無い選択肢・同じ選択肢の重なりは数えない", () => {
    expect(dobonResult(choices, ["a", "a", "gone"])).toEqual({ busted: false, hits: 1, points: 10 });
    expect(dobonResult(choices, [])).toEqual({ busted: false, hits: 0, points: 0 });
  });

  it("結果の名前", () => {
    expect(dobonResultLabel({ busted: false, hits: 2, points: 15 })).toBe("当たり 2 個");
    expect(dobonResultLabel({ busted: true, hits: 0, points: 0 })).toBe("ドボン");
    expect(dobonResultLabel({ busted: false, hits: 1, points: 5 }, "en")).toBe("1 hit");
    expect(dobonResultLabel({ busted: false, hits: 3, points: 5 }, "en")).toBe("3 hits");
    expect(dobonResultLabel({ busted: true, hits: 0, points: 0 }, "en")).toBe("Bust");
  });

  it("答えは選択肢を 1 つ以上、重ねずに送る（ほかの答えと一緒には送れない）", () => {
    expect(gameAnswerRequestSchema.safeParse({ choiceIds: ["a", "b"] }).success).toBe(true);
    expect(gameAnswerRequestSchema.safeParse({ choiceIds: [] }).success).toBe(false);
    expect(gameAnswerRequestSchema.safeParse({ choiceIds: ["a", "a"] }).success).toBe(false);
    expect(gameAnswerRequestSchema.safeParse({ choiceIds: ["a"], choiceId: "a" }).success).toBe(false);
  });

  it("開始の条件: クイズ・ドボンは選択肢 2 個以上、合言葉は合言葉。ほかの形式は条件なし", () => {
    const game = (format: (typeof GAME_FORMATS)[number], choices = 0, keyword?: string) => ({
      format,
      choices: Array.from({ length: choices }, () => ({})),
      keyword,
    });
    expect(gameStartProblem(game("quiz", 1))).toBe("選択肢を 2 個以上入れてから開始してください");
    expect(gameStartProblem(game("dobon", 0), "en")).toBe("Add at least 2 choices before starting");
    expect(gameStartProblem(game("quiz", 2))).toBeUndefined();
    expect(gameStartProblem(game("dobon", 2))).toBeUndefined();
    expect(gameStartProblem(game("keyword"))).toBe("合言葉を入れてから開始してください");
    expect(gameStartProblem(game("keyword", 0, "a"))).toBeUndefined();
    for (const format of ["number", "vote", "lottery", "result"] as const) {
      expect(gameStartProblem(game(format))).toBeUndefined();
    }
  });
});
