import { ordinalRange } from "./ordinal.js";
/**
 * ゲームの決まり（形式によらない部分と、形式ごとの集計）。API と画面の両方で使う。
 * 数値予想の順位付け・投票の集計・合言葉の比べ方・抽選の並べ替え・確定の条件など
 */
import type { GameAnswerRequest } from "./schemas.js";
import type { GameFormat } from "./types.js";

/** クイズ・ドボンの選択肢の数。保存は 0〜MAX 個、開始するには MIN 個以上（gameStartProblem） */
export const GAME_CHOICES_MIN = 2;
export const GAME_CHOICES_MAX = 10;

/** 形式ごとの決まり。形式を足すときは、ここと API の点数の数え方（api/src/scoring.ts の GAME_SCORING）を足す */
export interface GameFormatRule {
  /** 参加者の答えに使う項目（PUT /api/game/:gameId/answer）。結果入力は参加者が答えない */
  answerField?: keyof GameAnswerRequest;
  /** 順位の範囲で点数を決める形式の、順位の単位 */
  rankUnit?: string;
}

export const GAME_FORMAT_RULES: Record<GameFormat, GameFormatRule> = {
  quiz: { answerField: "choiceId" },
  result: {},
  number: { answerField: "value", rankUnit: "位" },
  vote: { answerField: "targetUserId", rankUnit: "位" },
  keyword: { answerField: "text", rankUnit: "番目" },
  lottery: { answerField: "entry", rankUnit: "等" },
  dobon: { answerField: "choiceIds" },
  majority: { answerField: "choiceId" },
  challenge: { answerField: "role" },
};

/** 順位（位・番目・等）の範囲と点数（from〜to に points）。数値予想・投票・合言葉・抽選で使う */
export interface RankRange {
  from: number;
  to: number;
  points: number;
}

export interface NumberResult {
  /** 正解との差 */
  diff: number;
  /** 正解を超えたらアウトのゲームで、正解を超えた答え（順位なし・0 点） */
  over: boolean;
  /** 順位。差が小さい順で、同じ差は同じ順位（1, 1, 3…）。アウトの答えには無い */
  rank?: number;
  /** その順位が入る範囲の点数（どの範囲にも入らなければ 0） */
  points: number;
}

/** 順位（番目・等）が入る範囲。どの範囲にも入らなければ undefined */
export function rankRangeOf<T extends Pick<RankRange, "from" | "to">>(
  ranks: readonly T[],
  rank: number,
): T | undefined {
  return ranks.find((r) => r.from <= rank && rank <= r.to);
}

/**
 * 数値予想の答えを順位付けする。答えの順はそのままで、それぞれの差・順位・点数を返す。
 * 順位は「自分より差の小さい人の数 + 1」（同じ差の人は同じ順位で、次はその人数分飛ばす）。
 * overIsOut なら、正解を超えた答えはアウト（順位なし・0 点）にし、残りの答えだけで順位を付ける
 */
export function rankNumberAnswers(
  values: number[],
  correct: number,
  ranks: RankRange[],
  overIsOut = false,
): NumberResult[] {
  const answers = values.map((v) => ({ diff: Math.abs(v - correct), over: overIsOut && v > correct }));
  // 差ごとの順位（アウトでない答えを並べたときに、その差が最初に出る位置）
  const rankOf = new Map<number, number>();
  answers
    .filter((a) => !a.over)
    .map((a) => a.diff)
    .sort((a, b) => a - b)
    .forEach((diff, i) => {
      if (!rankOf.has(diff)) rankOf.set(diff, i + 1);
    });
  return answers.map(({ diff, over }) => {
    if (over) return { diff, over, points: 0 };
    const rank = rankOf.get(diff)!;
    return { diff, over, rank, points: rankRangeOf(ranks, rank)?.points ?? 0 };
  });
}

/** 投票で選ばれた人ごとの票数・順位・点数 */
export interface VoteResult {
  userId: string;
  votes: number;
  /** 順位。票の多い順で、同じ票数は同じ順位（1, 1, 3…） */
  rank: number;
  /** その順位が入る範囲の点数（どの範囲にも入らなければ 0） */
  points: number;
}

/**
 * 投票を数える。票を集めた人（0 票の人は含めない）を票の多い順に、順位と点数を付けて返す。
 * 順位は「自分より票の多い人の数 + 1」。同じ票数の人は userId の順に並べる
 */
export function tallyVotes(targetUserIds: string[], ranks: RankRange[]): VoteResult[] {
  const counts = new Map<string, number>();
  for (const id of targetUserIds) counts.set(id, (counts.get(id) ?? 0) + 1);
  const sorted = [...counts].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
  let rank = 0;
  return sorted.map(([userId, votes], i) => {
    if (i === 0 || sorted[i - 1]![1] !== votes) rank = i + 1;
    return { userId, votes, rank, points: rankRangeOf(ranks, rank)?.points ?? 0 };
  });
}

/** 順位の単位（合言葉は正解した順なので「番目」、抽選は「等」）。順位の範囲を使わない形式は「位」 */
export function rankUnit(format: GameFormat): string {
  return GAME_FORMAT_RULES[format].rankUnit ?? "位";
}

/** 「1〜5 位」「3 位」のように書く */
export function formatRankRange(range: Pick<RankRange, "from" | "to">, unit = "位", lang: "ja" | "en" = "ja"): string {
  if (lang === "en") return ordinalRange(range.from, range.to);
  return range.from === range.to ? `${range.from} ${unit}` : `${range.from}〜${range.to} ${unit}`;
}

/** 参加者が答える形式か（結果入力のほか全部） */
export function hasGameAnswers(game: { format: GameFormat }): boolean {
  return GAME_FORMAT_RULES[game.format].answerField !== undefined;
}

/** 幹事が作る選択肢から選ぶ形式か（クイズ・ドボン・多数決） */
export function hasGameChoices(game: { format: GameFormat }): boolean {
  return game.format === "quiz" || game.format === "dobon" || game.format === "majority";
}

/** 多数決で、選択肢が多数派・少数派のどちらか */
export type MajoritySide = "majority" | "minority";

/** 多数決の選択肢ごとの票数と、多数派・少数派のどちらか（どちらでもなければ side は無い） */
export interface MajorityTally {
  choiceId: string;
  votes: number;
  side?: MajoritySide;
}

/**
 * 多数決を数える。選択肢ごとに票数を数え（0 票の選択肢も含む。今は無い選択肢への票は数えない）、
 * 票の最も多い選択肢を多数派、最も少ない選択肢を少数派にする（同じ票数なら全部）。
 * すべての選択肢が同じ票数（選択肢が 1 つ以下も）なら、多数派も少数派も決まらない（引き分け）。選択肢の順に返す
 */
export function tallyMajority(
  choices: readonly { choiceId: string }[],
  choiceIds: readonly (string | undefined)[],
): MajorityTally[] {
  const counts = new Map(choices.map((ch) => [ch.choiceId, 0]));
  for (const id of choiceIds) {
    if (id !== undefined && counts.has(id)) counts.set(id, counts.get(id)! + 1);
  }
  const votes = choices.map((ch) => counts.get(ch.choiceId)!);
  const sides = majoritySides(votes);
  return choices.map((ch, i) => ({ choiceId: ch.choiceId, votes: votes[i]!, ...(sides[i] ? { side: sides[i] } : {}) }));
}

/**
 * 選択肢ごとの票数から、多数派・少数派を決める（tallyMajority の決まり。管理画面では選択肢の回答数から決める）。
 * 票数の順に、多数派・少数派・どちらでもない（undefined）を返す。すべて同じ票数なら全部 undefined（引き分け）
 */
export function majoritySides(votes: readonly number[]): (MajoritySide | undefined)[] {
  const most = Math.max(...votes);
  const least = Math.min(...votes);
  return votes.map((v) =>
    most === least ? undefined : v === most ? "majority" : v === least ? "minority" : undefined,
  );
}

/**
 * 多数決の結果の文（参加者のゲームの結果に出す）。例: 「多数派: 犬派 / 少数派: 猫派・鳥派」。
 * 多数派も少数派も決まらない（すべて同じ票数）なら「引き分け」
 */
export function majorityResultText(
  choices: readonly { choiceId: string; text: string }[],
  tally: readonly MajorityTally[],
  lang: "ja" | "en" = "ja",
): string {
  const texts = new Map(choices.map((ch) => [ch.choiceId, ch.text]));
  const sideText = (side: MajoritySide) =>
    tally
      .filter((t) => t.side === side)
      .map((t) => texts.get(t.choiceId))
      .join(lang === "en" ? ", " : "・");
  const parts = (["majority", "minority"] as const)
    .map((side) => [side, sideText(side)] as const)
    .filter(([, text]) => text !== "")
    .map(([side, text]) => `${majoritySideLabel(side, lang)}: ${text}`);
  if (parts.length === 0) return lang === "en" ? "Tie" : "引き分け";
  return parts.join(" / ");
}

/** 多数派・少数派の名前（管理画面の票数、参加者の結果、点数の内訳に出す） */
export function majoritySideLabel(side: MajoritySide, lang: "ja" | "en" = "ja"): string {
  if (lang === "en") return side === "majority" ? "Majority" : "Minority";
  return side === "majority" ? "多数派" : "少数派";
}

/** ドボンの結果。busted は外れ（0 点の選択肢）を 1 つでも選んだか、hits は選んだ当たりの数、points は入る点数 */
export interface DobonResult {
  busted: boolean;
  hits: number;
  points: number;
}

/**
 * ドボンの点数を決める。外れ（点数が 0 の選択肢）を 1 つも選んでいなければ、選んだ選択肢の点数の合計。
 * 1 つでも選んでいれば 0 点。今は無い選択肢の ID は数えない
 */
export function dobonResult(
  choices: readonly { choiceId: string; points: number }[],
  choiceIds: readonly string[],
): DobonResult {
  const byId = new Map(choices.map((ch) => [ch.choiceId, ch]));
  const picked = [...new Set(choiceIds)].flatMap((id) => {
    const choice = byId.get(id);
    return choice ? [choice] : [];
  });
  const busted = picked.some((ch) => ch.points === 0);
  return {
    busted,
    hits: busted ? 0 : picked.length,
    points: busted ? 0 : picked.reduce((sum, ch) => sum + ch.points, 0),
  };
}

/** ドボンの結果の名前（ホームの点数の内訳・参加者のゲームの結果に出す） */
export function dobonResultLabel(result: DobonResult, lang: "ja" | "en" = "ja"): string {
  if (lang === "en") return result.busted ? "Bust" : `${result.hits} hit${result.hits === 1 ? "" : "s"}`;
  return result.busted ? "ドボン" : `当たり ${result.hits} 個`;
}

/** 順位の範囲で点数を決める形式か（数値予想・投票・合言葉・抽選） */
export function hasGameRanks(game: { format: GameFormat }): boolean {
  return GAME_FORMAT_RULES[game.format].rankUnit !== undefined;
}

/**
 * 合言葉を比べる形にする。全角・半角、大文字・小文字、カタカナ・ひらがな、空白の違いをなくす
 * （「パーティー」「ぱーてぃー」「ﾊﾟｰﾃｨｰ」は同じ）
 */
export function normalizeKeyword(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[\u30a1-\u30f6]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0x60));
}

/**
 * 送った言葉が、合言葉か別の正解のどれかに合うか（表記の揺れは normalizeKeyword でなくす）。
 * 合言葉が無ければ合わない（別の正解だけでは正解にしない）
 */
export function matchesKeyword(
  game: { keyword?: string; keywordAliases?: readonly string[] },
  text: string | undefined,
): boolean {
  if (game.keyword === undefined || text === undefined) return false;
  const sent = normalizeKeyword(text);
  return [game.keyword, ...(game.keywordAliases ?? [])].some((word) => normalizeKeyword(word) === sent);
}

/**
 * ゲームを開始できない理由（参加者が答えられない）。開始できるなら undefined。
 * 選択肢が 2 個に満たないクイズ・ドボン、合言葉の無い合言葉の形式は開始できない。
 * 点数・枠・正解の数は開始した後に決めてよいので、ここでは見ない（確定のとき gameConfirmProblem で見る）
 */
export function gameStartProblem(
  game: {
    format: GameFormat;
    choices: unknown[];
    keyword?: string;
  },
  lang: "ja" | "en" = "ja",
): string | undefined {
  const en = lang === "en";
  if (hasGameChoices(game) && game.choices.length < GAME_CHOICES_MIN) {
    return en
      ? `Add at least ${GAME_CHOICES_MIN} choices before starting`
      : `選択肢を ${GAME_CHOICES_MIN} 個以上入れてから開始してください`;
  }
  if (game.format === "keyword" && game.keyword === undefined) {
    return en ? "Enter the keyword before starting" : "合言葉を入れてから開始してください";
  }
  return undefined;
}

/**
 * ゲームを確定できない理由（入るポイントが決まらない）。確定できるなら undefined。
 * 枠の無い結果入力、正解の数か点数の範囲が無い数値予想、点数の範囲が無い投票・合言葉・抽選、
 * 回答者か判定の無い代表チャレンジは確定できない
 */
export function gameConfirmProblem(
  game: {
    format: GameFormat;
    slots: unknown[];
    ranks: unknown[];
    correctNumber?: number;
    responderId?: string;
    verdict?: unknown;
  },
  lang: "ja" | "en" = "ja",
): string | undefined {
  const en = lang === "en";
  if (game.format === "result" && game.slots.length === 0) {
    return en ? "Add a slot before ending" : "枠を追加してから終了してください";
  }
  if (game.format === "number" && game.correctNumber === undefined) {
    return en ? "Enter the correct number before ending" : "正解の数を入れてから終了してください";
  }
  if (hasGameRanks(game) && game.ranks.length === 0) {
    return en ? "Add a points range before ending" : "点数の範囲を追加してから終了してください";
  }
  if (game.format === "challenge" && (game.responderId === undefined || game.verdict === undefined)) {
    return en
      ? "Approve a responder, then press “Correct” or “Wrong”"
      : "回答者を承認してから、「正解」か「不正解」を押してください";
  }
  return undefined;
}

/**
 * 代表チャレンジを入れられるラウンドか（#441）。承認と判定を待つので、全問をまとめて終了する「まとめて出す」と、
 * 時間になると自動で次へ進む制限時間のあるラウンドには入れられない
 */
export function allowsChallengeInRound(round: {
  mode?: "all" | "sequential";
  timeLimitSeconds?: number | null;
}): boolean {
  return round.mode === "sequential" && !round.timeLimitSeconds;
}

/**
 * 抽選の順番を決める（Fisher–Yates）。randomInt(n) は 0 以上 n 未満の整数を返す。
 * 渡した配列は変えない
 */
export function shuffle<T>(items: readonly T[], randomInt: (max: number) => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [result[i], result[j]] = [result[j]!, result[i]!];
  }
  return result;
}
