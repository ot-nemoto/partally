import { z } from "zod";
import { EPITHET_MAX_LENGTH } from "./epithet.js";
import { GAME_CHOICES_MAX, hasGameChoices, hasGameRanks, normalizeKeyword } from "./game-rules.js";
import type { TieBreakKey } from "./types.js";

export const NAME_MAX_LENGTH = 20;
export const TOKEN_ISSUE_MAX = 200;

/** 全角英数を半角に揃え、前後の空白を除き、連続する空白を 1 つにする */
export function normalizeText(input: string): string {
  return input.normalize("NFKC").trim().replace(/\s+/g, " ");
}

const normalized = (max: number) => z.string().transform(normalizeText).pipe(z.string().min(1).max(max));

export const nameSchema = normalized(NAME_MAX_LENGTH);
export const epithetSchema = normalized(EPITHET_MAX_LENGTH);

/** 128bit 乱数の base64url 表現（22 文字） */
export const tokenSchema = z.string().regex(/^[A-Za-z0-9_-]{22}$/);

/** 暗証番号の桁数（数字だけ） */
export const PIN_LENGTH = 4;
/** 暗証番号を続けて間違えられる回数。これだけ間違えるとロックし、幹事が解除するまでほかの端末でログインできない */
export const PIN_MAX_FAILURES = 5;

/** 暗証番号を間違えすぎてロック中か（間違えた回数から） */
export function isPinLocked(failures: number | undefined): boolean {
  return (failures ?? 0) >= PIN_MAX_FAILURES;
}

/** 暗証番号。全角の数字は半角にそろえる */
export const pinSchema = z
  .string()
  .transform((s) => s.normalize("NFKC").trim())
  .pipe(z.string().regex(new RegExp(`^\\d{${PIN_LENGTH}}$`), `暗証番号は ${PIN_LENGTH} 桁の数字にしてください`));

/** サーバが発行する ID（ULID）。画像の ID など、クライアントから受け取るときに形だけ確かめる */
export const idSchema = z.string().regex(/^[0-9A-Za-z]{1,40}$/);

/** 1 台の端末に覚えておける参加者の数（子どもの分を親の端末で操作するときなど） */
export const DEVICE_ACCOUNTS_MAX = 5;

/** この端末で覚えている参加者に切り替える */
export const switchAccountRequestSchema = z.object({ userId: idSchema });

/** 写真のアップロード枠。userId を付けると、この端末で覚えている別の参加者の写真として送る（送信待ちの写真を撮った人で送るため） */
export const uploadUrlRequestSchema = z.object({ userId: idSchema.optional() });

/**
 * QR コードでのログイン。その人としてログインしたままの端末でなければ、暗証番号（pin）を求める。
 * 暗証番号の無い人は、送った pin を暗証番号として決める
 */
export const qrLoginRequestSchema = z.object({ token: tokenSchema, pin: pinSchema.optional() });

export const registerRequestSchema = z.object({
  token: tokenSchema,
  name: nameSchema,
  pin: pinSchema,
});

/** メールアドレス。前後の空白を除き、小文字にそろえる */
export const emailSchema = z
  .string()
  .transform((s) => s.normalize("NFKC").trim().toLowerCase())
  .pipe(z.email("メールアドレスの形が正しくありません").max(254));

/** 管理者のログインのパスコードをメールで送る（#502） */
export const adminCodeRequestSchema = z.object({ email: emailSchema });

/** メールで届いたパスコードでログインする。challenge はパスコードを送ったときの応答の値 */
export const adminCodeLoginRequestSchema = z.object({
  challenge: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
  code: z
    .string()
    .transform((s) => s.normalize("NFKC").replace(/\s/g, ""))
    .pipe(z.string().regex(/^\d{6,8}$/, "パスコードは 6〜8 桁の数字です")),
});

/** 復旧用のコードの最も短い長さ。当てられないよう、ランダムな長い値だけを受ける */
export const RECOVERY_CODE_MIN_LENGTH = 20;

/** 復旧用のコードでログインする（メールが届かないとき。#505） */
export const adminRecoveryLoginRequestSchema = z.object({ code: z.string().trim().min(1).max(256) });

/** 管理者を登録する（プライマリー管理者だけ） */
export const addAdminRequestSchema = z.object({ email: emailSchema });

export const issueTokensRequestSchema = z.object({
  count: z.number().int().min(1).max(TOKEN_ISSUE_MAX),
});

export const updateUserRequestSchema = z
  .object({
    name: nameSchema.optional(),
    epithet: epithetSchema.optional(),
    /** ランキング・景品の対象外にするか（幹事など。#397） */
    excluded: z.boolean().optional(),
  })
  .refine((v) => v.name !== undefined || v.epithet !== undefined || v.excluded !== undefined, {
    message: "name・epithet・excluded のどれかを指定してください",
  });

export type QrLoginRequest = z.infer<typeof qrLoginRequestSchema>;
export type RegisterRequest = z.infer<typeof registerRequestSchema>;
export type IssueTokensRequest = z.infer<typeof issueTokensRequestSchema>;
export type UpdateUserRequest = z.infer<typeof updateUserRequestSchema>;

export const PHOTO_FULL_MAX_BYTES = 5 * 1024 * 1024;
export const PHOTO_THUMB_MAX_BYTES = 500 * 1024;
/** 1 人あたりの確認待ちの写真の上限。超えると、幹事が確認するまで新しく送れない */
export const PHOTO_PENDING_MAX = 30;
/** アップロード枠の発行を数える区切り（ミリ秒）と、区切りの中で 1 人が取れる数 */
export const PHOTO_UPLOAD_WINDOW_MS = 10 * 60 * 1000;
export const PHOTO_UPLOAD_MAX_PER_WINDOW = 30;
export const PHOTO_FULL_MAX_EDGE = 1600;
export const PHOTO_THUMB_MAX_EDGE = 400;

export const photoStatusSchema = z.enum(["pending", "approved", "rejected"]);

export const POINTS_MAX = 100;

/** ポイントの内訳の項目 */
export const POINT_KEYS = ["upload", "favoriteGiven", "favoriteReceived", "game"] as const;

/**
 * 同じポイントのときに比べる項目（既定の優先順に並べている）。ポイントの内訳の項目と、登録順（先に登録した人が上）。
 * 登録順が入っているので、順位は必ず分かれる
 */
export const TIE_BREAK_KEYS = [...POINT_KEYS, "registered"] as const;

/** 優先順の項目の名前（管理画面・参加者の画面の案内に出す） */
export const TIE_BREAK_LABEL: Record<TieBreakKey, string> = {
  upload: "写真のアップロード",
  favoriteGiven: "お気に入りを選んだ",
  favoriteReceived: "お気に入りに選ばれた",
  game: "ゲーム",
  registered: "登録順",
};
/** TIE_BREAK_LABEL の英語（参加者の画面を英語にしたとき） */
export const TIE_BREAK_LABEL_EN: Record<TieBreakKey, string> = {
  upload: "photo uploads",
  favoriteGiven: "favorites given",
  favoriteReceived: "favorites received",
  game: "games",
  registered: "registration order",
};
export const FAVORITE_LIMIT_MAX = 100;

const points = z.number().int().min(0).max(POINTS_MAX);

export const updateSettingsRequestSchema = z.object({
  moderation: z.enum(["pre", "post"]),
  uploadPoints: points,
  favoritesEnabled: z.boolean(),
  favoriteLimit: z.number().int().min(0).max(FAVORITE_LIMIT_MAX),
  favoritePoints: points,
  // 以下は後から追加した項目。古い画面から保存されても 400 にせず、今の値を残す
  favoriteGivenPoints: points.optional(),
  showPoints: z.boolean().optional(),
  showGamePoints: z.boolean().optional(),
  rankingVisible: z.boolean().optional(),
  rankingHideNames: z.boolean().optional(),
  rankingHidePoints: z.boolean().optional(),
  trendVisible: z.boolean().optional(),
  trendHideNames: z.boolean().optional(),
  trendHidePoints: z.boolean().optional(),
  prizesVisible: z.boolean().optional(),
  tieBreakOrder: z
    .array(z.enum(TIE_BREAK_KEYS))
    .refine((v) => v.length === TIE_BREAK_KEYS.length && new Set(v).size === v.length, {
      message: `優先順は ${TIE_BREAK_KEYS.length} つの項目をすべて 1 回ずつ並べてください`,
    })
    .optional(),
  scheduleVisible: z.boolean().optional(),
  gameResultsVisible: z.boolean().optional(),
  homeRankVisible: z.boolean().optional(),
  homePrizeVisible: z.boolean().optional(),
  homeRaceVisible: z.boolean().optional(),
  participantLoginClosed: z.boolean().optional(),
  /** イベントの日付（YYYY-MM-DD）。空なら日付を決めない */
  scheduleDate: z
    .union([z.literal(""), z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "日付は YYYY-MM-DD で入れてください")])
    .optional(),
  /** 管理画面の Ranking・Trend の開始時刻（HH:MM）。空なら全期間（#403） */
  rankingFromTime: z
    .union([z.literal(""), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "時刻は HH:MM で入れてください")])
    .optional(),
});

export type UpdateSettingsRequest = z.infer<typeof updateSettingsRequestSchema>;

/** QR コードのカードの画像（#413）。画像のアップロード URL を発行したときの ID。null なら画像を外す */
export const qrImageRequestSchema = z.object({ imageId: idSchema.nullable() });

export type QrImageRequest = z.infer<typeof qrImageRequestSchema>;

export const PRIZE_NAME_MAX_LENGTH = 50;
/** 景品の説明（任意）の長さ */
export const PRIZE_DESCRIPTION_MAX_LENGTH = 200;
/** 景品の幹事メモ（任意。参加者には見せない）の長さ */
export const PRIZE_ADMIN_NOTE_MAX_LENGTH = 500;
export const PRIZE_QUANTITY_MAX = 100;
/** 割り当てられる順位の上限（参加者は 80 名程度の想定） */
export const PRIZE_POSITION_MAX = 1000;
export const PRIZE_IMAGE_MAX_BYTES = 2 * 1024 * 1024;
export const PRIZE_IMAGE_MAX_EDGE = 1200;
/** クイズの選択肢の画像の長辺（参加者の画面では小さく並べるので、問題の画像より小さくする） */
export const GAME_CHOICE_IMAGE_MAX_EDGE = 600;

/**
 * 景品。positions は渡す順位（上から何番目の人か）で、1 つにつき 1 個を使うので数量まで。
 * 同じ順位に同じ景品を重ねては割り当てない（別の景品なら同じ順位にいくつでも割り当てられる）
 */
export const prizeRequestSchema = z
  .object({
    name: normalized(PRIZE_NAME_MAX_LENGTH),
    /** 説明。書いたとおり（前後の空白だけ除く）。省くか空なら説明なし */
    description: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().max(PRIZE_DESCRIPTION_MAX_LENGTH))
      .optional(),
    /** 幹事メモ。参加者には見せない。書いたとおり（前後の空白だけ除く）。省くか空ならメモなし */
    adminNote: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().max(PRIZE_ADMIN_NOTE_MAX_LENGTH))
      .optional(),
    quantity: z.number().int().min(1).max(PRIZE_QUANTITY_MAX),
    positions: z.array(z.number().int().min(1).max(PRIZE_POSITION_MAX)).max(PRIZE_QUANTITY_MAX),
    /** 画像のアップロード URL を発行したときの ID。省くと画像なし */
    imageId: idSchema.optional(),
  })
  .refine((v) => new Set(v.positions).size === v.positions.length, {
    message: "同じ順位が重複しています",
    path: ["positions"],
  })
  .refine((v) => v.positions.length <= v.quantity, {
    message: "割り当てる順位の数が数量を超えています",
    path: ["positions"],
  });

export type PrizeRequest = z.infer<typeof prizeRequestSchema>;

export const SCHEDULE_TITLE_MAX_LENGTH = 50;
export const SCHEDULE_DETAIL_MAX_LENGTH = 500;
/** 1 日の分（スケジュールの時刻は 0:00 からの分で持ち、24:00 を越えない） */
export const DAY_MINUTES = 24 * 60;
/** スケジュールの列の数の上限 */
export const SCHEDULE_COLUMNS_MAX = 50;
/** スケジュールの列の名前の長さ */
export const SCHEDULE_COLUMN_NAME_MAX_LENGTH = 20;
/** 列の名前。名前・二つ名と同じくそろえ（normalizeText）、"" は名前なし */
const scheduleColumnNameSchema = z
  .string()
  .transform(normalizeText)
  .pipe(z.string().max(SCHEDULE_COLUMN_NAME_MAX_LENGTH));
/** 所要時間の最小（タイムラインの刻みと同じ 5 分） */
export const SCHEDULE_MIN_DURATION = 5;
/**
 * スケジュールの項目に選べる色（名前で持ち、実際の色は画面の CSS で決める）。
 * 標準（テーマの色）はここに入れず、値を持たない
 */
export const SCHEDULE_COLORS = ["orange", "yellow", "green", "cyan", "blue", "purple", "gray"] as const;
export type ScheduleColor = (typeof SCHEDULE_COLORS)[number];
export function isScheduleColor(value: unknown): value is ScheduleColor {
  return (SCHEDULE_COLORS as readonly unknown[]).includes(value);
}

/**
 * スケジュールの項目。タイトルは 1 行、詳細は書いたとおり（前後の空白だけ除く）。
 * 開始時刻と所要時間は分で持ち、終わりは 24:00 まで
 */
export const scheduleItemRequestSchema = z
  .object({
    title: normalized(SCHEDULE_TITLE_MAX_LENGTH),
    detail: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().max(SCHEDULE_DETAIL_MAX_LENGTH)),
    startMinute: z
      .number()
      .int()
      .min(0)
      .max(DAY_MINUTES - SCHEDULE_MIN_DURATION),
    durationMinutes: z.number().int().min(SCHEDULE_MIN_DURATION).max(DAY_MINUTES),
    /**
     * 置く列（0 から）。省くと、作るときは左端の列、直すときは今の列のまま。
     * 同じ列のほかの項目と時間が重なれば、サーバがすぐ右に列を足して移す
     */
    column: z
      .number()
      .int()
      .min(0)
      .max(SCHEDULE_COLUMNS_MAX - 1)
      .optional(),
    /**
     * 参加者に見せないか。省くと、作るときは見せる、直すときは今のまま。
     * 置いた列にほかの項目があれば、サーバがその列に合わせる（列ごとにそろえる）
     */
    hidden: z.boolean().optional(),
    /** 項目の色。省くと、作るときは標準、直すときは今のまま。"" は標準に戻す */
    color: z.union([z.literal(""), z.enum(SCHEDULE_COLORS)]).optional(),
    /**
     * 置いた列の名前。省くと、作るときは名前なし、直すときは今のまま。"" は名前なし。
     * 置いた列にほかの項目があれば、サーバがその列に合わせる（列ごとにそろえる）
     */
    columnName: scheduleColumnNameSchema.optional(),
    /**
     * 紐づけるラウンド（#381・#388。幹事の画面だけで使う）。付けて作ると、ラウンドの列の項目になる（列・見せるか・列の名前は使わない）。
     * 直すときは、ラウンドの列の項目なら別のラウンドに付け替え、省くと今のまま。ふつうの列の項目には付けられない
     */
    roundId: idSchema.optional(),
  })
  .refine((v) => v.startMinute + v.durationMinutes <= DAY_MINUTES, {
    message: "終わりの時刻が 24:00 を越えています",
    path: ["durationMinutes"],
  });

export type ScheduleItemRequest = z.infer<typeof scheduleItemRequestSchema>;

/**
 * スケジュールの列を参加者に見せるか（hidden）と、列の名前（name。"" は名前なし）。列の項目をまとめて切り替える。
 * 省いたものは今のまま（どちらか 1 つは要る）
 */
export const scheduleColumnRequestSchema = z
  .object({ hidden: z.boolean().optional(), name: scheduleColumnNameSchema.optional() })
  .refine((v) => v.hidden !== undefined || v.name !== undefined, { message: "変えるものがありません" });

export type ScheduleColumnRequest = z.infer<typeof scheduleColumnRequestSchema>;

/** 一度に消せるスケジュールの項目の数（列の削除で送る項目の数の上限） */
export const SCHEDULE_COLUMN_DELETE_MAX = 1000;

/**
 * スケジュールの列の項目をまとめて削除する。消すのは、画面が確認で見せた項目（itemIds）だけ。
 * サーバの一覧は保存の直後に遅れることがあり、列を決め直すと確認した項目とずれるため
 */
export const scheduleColumnDeleteRequestSchema = z.object({
  itemIds: z.array(z.string().min(1).max(100)).min(1).max(SCHEDULE_COLUMN_DELETE_MAX),
});

export type ScheduleColumnDeleteRequest = z.infer<typeof scheduleColumnDeleteRequestSchema>;

/** スケジュールのロックの切り替え（PUT /api/admin/schedule/lock）。ロック中はスケジュールを変えられない（#379） */
export const scheduleLockRequestSchema = z.object({ locked: z.boolean() });

export type ScheduleLockRequest = z.infer<typeof scheduleLockRequestSchema>;

export const GAME_NAME_MAX_LENGTH = 50;
export const GAME_DESCRIPTION_MAX_LENGTH = 500;
/** 答え（ゲームが終わった後に参加者に出す文章。#481）の長さの上限 */
export const GAME_ANSWER_TEXT_MAX_LENGTH = 500;
export const GAME_SLOT_NAME_MAX_LENGTH = 30;
export const GAME_SLOTS_MAX = 20;
export const GAME_CHOICE_TEXT_MAX_LENGTH = 100;
/** 1 つのゲームで選べる人数の上限（参加者は 80 名程度の想定） */
export const GAME_MEMBERS_MAX = 1000;
/** 数値予想で答えられる数の範囲（整数） */
export const GAME_NUMBER_MIN = 0;
export const GAME_NUMBER_MAX = 100;
/** 数値予想の点数の範囲の数と、順位の上限 */
export const GAME_RANKS_MAX = 20;
export const GAME_RANK_MAX = 1000;

/**
 * ゲームの形式。quiz: 参加者が選択肢から選ぶ / result: 幹事が枠（優勝など）ごとに人を選ぶ /
 * number: 参加者が数を答え、正解に近い順の順位で点数が入る（数値予想・ニアピン） /
 * vote: 参加者が参加者全員から 1 人に投票し、得票の順位で選ばれた人に点数が入る /
 * keyword: 参加者が合言葉を入れ、正解した順（先着順）の順位で点数が入る /
 * lottery: 参加者が「参加する」を押し、確定したときに無作為に決めた順番で点数が入る /
 * dobon: 参加者が選択肢をいくつでも選び、外れ（0 点の選択肢）を 1 つも選んでいなければ選んだ点数の合計、1 つでも選べば 0 点（ドボン） /
 * majority: 参加者が選択肢から 1 つ選び、票の最も多い選択肢を選んだ人に多数派の点数、最も少ない選択肢を選んだ人に少数派の点数が入る（多数決） /
 * challenge: 参加者が回答者か観客として参加し、幹事が回答者を 1 人選ぶ。口頭の答えを幹事が判定し、正解なら回答者、不正解なら観客に点数が入る（代表チャレンジ。#427）
 */
export const GAME_FORMATS = [
  "quiz",
  "result",
  "number",
  "vote",
  "keyword",
  "lottery",
  "dobon",
  "majority",
  "challenge",
] as const;

/** 代表チャレンジの参加のしかた（回答者の希望者・観客）。none は参加の取り消し */
export const CHALLENGE_ROLES = ["responder", "audience", "none"] as const;
export type ChallengeRole = (typeof CHALLENGE_ROLES)[number];
/** 代表チャレンジの判定（正解・不正解） */
export const CHALLENGE_VERDICTS = ["correct", "wrong"] as const;
export type ChallengeVerdict = (typeof CHALLENGE_VERDICTS)[number];

/** 形式の名前（管理画面に出す） */
export const GAME_FORMAT_LABEL: Record<(typeof GAME_FORMATS)[number], string> = {
  quiz: "クイズ",
  result: "結果入力",
  number: "数値予想",
  vote: "投票",
  keyword: "合言葉",
  lottery: "抽選",
  dobon: "ドボン",
  majority: "多数決",
  challenge: "代表チャレンジ",
};
/** 形式の名前を言語に合わせて選ぶ */
export function gameFormatLabel(format: (typeof GAME_FORMATS)[number], lang: "ja" | "en"): string {
  return (lang === "en" ? GAME_FORMAT_LABEL_EN : GAME_FORMAT_LABEL)[format];
}

/** GAME_FORMAT_LABEL の英語（管理画面を英語にしたとき） */
export const GAME_FORMAT_LABEL_EN: Record<(typeof GAME_FORMATS)[number], string> = {
  quiz: "Quiz",
  result: "Result entry",
  number: "Number guess",
  vote: "Vote",
  keyword: "Keyword",
  lottery: "Lottery",
  dobon: "Bust",
  majority: "Majority",
  challenge: "Challenge",
};

/** 合言葉の長さの上限 */
export const GAME_KEYWORD_MAX_LENGTH = 50;
/** 合言葉の別の正解の数の上限 */
export const GAME_KEYWORD_ALIASES_MAX = 10;
/** 合言葉で答えられる回数の上限（決めるときの範囲は 1〜この数） */
export const GAME_KEYWORD_ATTEMPTS_MAX = 100;

/**
 * 合言葉で、あと何回答えられるか。回数を決めていなければ undefined（何度でも）。
 * 正解を送った回も 1 回に数えるので、不正解の回数を引いた残り
 */
export function keywordAttemptsLeft(
  maxAttempts: number | undefined,
  missCount: number | undefined,
): number | undefined {
  return maxAttempts === undefined ? undefined : Math.max(0, maxAttempts - (missCount ?? 0));
}
const keywordText = z
  .string()
  .transform((s) => s.trim())
  .pipe(z.string().min(1).max(GAME_KEYWORD_MAX_LENGTH));

const gameNumber = z.number().int().min(GAME_NUMBER_MIN).max(GAME_NUMBER_MAX);

/** 選択肢・枠の名前は 1 行なので、連続する空白も 1 つにする */
const oneLine = (max: number) =>
  z
    .string()
    .transform((s) => s.trim().replace(/\s+/g, " "))
    .pipe(z.string().min(1).max(max));

/**
 * ゲーム。形式は作るときに決め、後から変えない（更新で違う形式を送ると 400）。
 * - quiz: 選択肢（0〜10 個。開始するには 2 個以上）ごとに点数を決める。slots は送らない
 * - dobon: quiz と同じ形の選択肢を決める（点数が 0 の選択肢が外れ）。slots は送らない
 * - majority: quiz と同じ形の選択肢（点数は使わないので 0 を送る）と、多数派・少数派の点数を決める。slots は送らない
 * - result: 枠（0〜20 個。名前だけで作り、枠は後から足せる）ごとに点数と人を決める。1 人は 1 つの枠にだけ入る。choices は送らない
 * - number: 点数の範囲（順位の始まりと終わり・点数。0〜20 個、重ねない）と、正解の数（確定までに入れる）を決める。choices・slots は送らない
 * - vote: 得票の順位の範囲ごとの点数（number と同じ形）と、投票した人の点数を決める。choices・slots は送らない
 * - keyword: 合言葉と、別の正解（省くと無し）と、正解した順の範囲ごとの点数（number と同じ形）と、答えられる回数（省くと何度でも）を決める。
 *   choices・slots は送らない
 * - lottery: 引いた順番の範囲ごとの点数（number と同じ形）を決める。choices・slots は送らない
 * - challenge: 回答者の点数（正解のとき）と観客の点数（不正解のとき）を決める。choices・slots は送らない
 * choiceId・slotId は既存の選択肢・枠を直すときに指定する。新しいものには付けない
 */
export const gameRequestSchema = z
  .object({
    format: z.enum(GAME_FORMATS),
    name: normalized(GAME_NAME_MAX_LENGTH),
    /** 説明（クイズなら問題文）。書いたとおりに残す（前後の空白だけ除く）。省くと空 */
    description: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().max(GAME_DESCRIPTION_MAX_LENGTH))
      .optional(),
    /** 問題（ゲーム本体）の画像。画像のアップロード URL を発行したときの ID。省くと画像なし */
    imageId: idSchema.optional(),
    /** 答え（ゲームが終わった後に参加者に出す文章。#481）。説明と同じく前後の空白だけ除く。省くと無し */
    answerText: z
      .string()
      .transform((s) => s.trim())
      .pipe(z.string().max(GAME_ANSWER_TEXT_MAX_LENGTH))
      .optional(),
    /** 答えの画像（#481）。省くと画像なし */
    answerImageId: idSchema.optional(),
    choices: z
      .array(
        z.object({
          choiceId: idSchema.optional(),
          text: oneLine(GAME_CHOICE_TEXT_MAX_LENGTH),
          points,
          /** 選択肢の画像。省くと画像なし */
          imageId: idSchema.optional(),
        }),
      )
      .max(GAME_CHOICES_MAX)
      .optional(),
    slots: z
      .array(
        z.object({
          slotId: idSchema.optional(),
          name: oneLine(GAME_SLOT_NAME_MAX_LENGTH),
          points,
          userIds: z.array(idSchema).max(GAME_MEMBERS_MAX),
        }),
      )
      .max(GAME_SLOTS_MAX)
      .optional(),
    /** 数値予想の点数の範囲。from 位〜to 位の人に points を付ける */
    ranks: z
      .array(
        z.object({
          from: z.number().int().min(1).max(GAME_RANK_MAX),
          to: z.number().int().min(1).max(GAME_RANK_MAX),
          points,
        }),
      )
      .max(GAME_RANKS_MAX)
      .optional(),
    /** 数値予想の正解の数。省くとまだ決めていない（確定できない） */
    correctNumber: gameNumber.optional(),
    /** 数値予想で、正解を超えた答えをアウト（順位なし・0 点）にするか。省くとしない */
    overIsOut: z.boolean().optional(),
    /** 投票で、投票した人に入る点数。省くと 0（入らない） */
    voterPoints: points.optional(),
    /** 多数決で、票の最も多い選択肢を選んだ人に入る点数。省くと 0（入らない） */
    majorityPoints: points.optional(),
    /** 多数決で、票の最も少ない選択肢を選んだ人に入る点数。省くと 0（入らない） */
    minorityPoints: points.optional(),
    /** 代表チャレンジで、正解のとき回答者に入る点数。省くと 0（入らない） */
    responderPoints: points.optional(),
    /** 代表チャレンジで、不正解のとき観客の全員に入る点数。省くと 0（入らない） */
    audiencePoints: points.optional(),
    /** 代表チャレンジで、何もしなくても全員を観客にするか。省くとオン（#457） */
    audienceAll: z.boolean().optional(),
    /** 合言葉（参加者には見せない）。合言葉の形式だけ。省くとまだ決めていない（開始できない） */
    keyword: keywordText.optional(),
    /** 合言葉の別の正解（表記の揺れでは吸収できない言い方。例: 花火・fireworks）。合言葉の形式だけ。省くと無し */
    keywordAliases: z.array(keywordText).max(GAME_KEYWORD_ALIASES_MAX).optional(),
    /** 合言葉で、1 人が答えられる回数（正解を送った回も数える）。合言葉の形式だけ。省くと何度でも */
    keywordMaxAttempts: z.number().int().min(1).max(GAME_KEYWORD_ATTEMPTS_MAX).optional(),
    /**
     * 更新のとき、画面が持っているゲームの updatedAt。保存済みのものと違えば（ほかで直されていれば）上書きせず 409 にする。
     * 省くと確かめない
     */
    baseUpdatedAt: z.string().max(40).optional(),
  })
  .refine((v) => hasGameChoices(v) || !v.choices?.length, {
    message: "選択肢を付けられるのはクイズ・ドボン・多数決だけです",
    path: ["choices"],
  })
  .refine((v) => v.format === "result" || !v.slots?.length, {
    message: "枠を付けられるのは結果入力だけです",
    path: ["slots"],
  })
  .refine((v) => hasGameRanks(v) || !v.ranks?.length, {
    message: "点数の範囲を付けられるのは数値予想・投票・合言葉・抽選だけです",
    path: ["ranks"],
  })
  .refine((v) => v.format === "number" || v.correctNumber === undefined, {
    message: "正解の数を付けられるのは数値予想だけです",
    path: ["correctNumber"],
  })
  .refine((v) => v.format === "number" || !v.overIsOut, {
    message: "正解を超えたらアウトにできるのは数値予想だけです",
    path: ["overIsOut"],
  })
  // 合言葉は省ける（作りかけを保存できる）。無いと開始できない（gameStartProblem）
  .refine((v) => v.format === "keyword" || v.keyword === undefined, {
    message: "合言葉を付けられるのは合言葉の形式だけです",
    path: ["keyword"],
  })
  .refine((v) => v.format === "keyword" || !v.keywordAliases?.length, {
    message: "別の正解を付けられるのは合言葉の形式だけです",
    path: ["keywordAliases"],
  })
  .refine((v) => v.keyword !== undefined || !v.keywordAliases?.length, {
    message: "別の正解は、合言葉を入れてから付けてください",
    path: ["keywordAliases"],
  })
  .refine((v) => (v.keywordAliases ?? []).every((w) => normalizeKeyword(w) !== ""), {
    message: "別の正解に文字を入れてください",
    path: ["keywordAliases"],
  })
  // 表記の揺れをなくすと同じになる言葉も、同じ言葉として数える
  .refine(
    (v) => {
      const words = [v.keyword, ...(v.keywordAliases ?? [])]
        .filter((w) => w !== undefined)
        .map(normalizeKeyword)
        .filter((w) => w !== "");
      return new Set(words).size === words.length;
    },
    { message: "合言葉と別の正解に、同じ言葉が入っています", path: ["keywordAliases"] },
  )
  .refine((v) => v.format === "keyword" || v.keywordMaxAttempts === undefined, {
    message: "答えられる回数を付けられるのは合言葉の形式だけです",
    path: ["keywordMaxAttempts"],
  })
  .refine((v) => v.keyword === undefined || normalizeKeyword(v.keyword) !== "", {
    message: "合言葉に文字を入れてください",
    path: ["keyword"],
  })
  .refine((v) => v.format === "vote" || !v.voterPoints, {
    message: "投票した人の点数を付けられるのは投票だけです",
    path: ["voterPoints"],
  })
  .refine((v) => v.format === "majority" || (!v.majorityPoints && !v.minorityPoints), {
    message: "多数派・少数派の点数を付けられるのは多数決だけです",
    path: ["majorityPoints"],
  })
  .refine((v) => v.format === "challenge" || (!v.responderPoints && !v.audiencePoints), {
    message: "回答者・観客の点数を付けられるのは代表チャレンジだけです",
    path: ["responderPoints"],
  })
  .refine((v) => v.format === "challenge" || v.audienceAll === undefined, {
    message: "全員を観客にするかを決められるのは代表チャレンジだけです",
    path: ["audienceAll"],
  })
  .refine((v) => (v.ranks ?? []).every((r) => r.from <= r.to), {
    message: "点数の範囲は、始まりの順位を終わりの順位以下にしてください",
    path: ["ranks"],
  })
  .refine(
    (v) => {
      const sorted = [...(v.ranks ?? [])].sort((a, b) => a.from - b.from);
      return sorted.every((r, i) => i === 0 || sorted[i - 1]!.to < r.from);
    },
    { message: "点数の範囲が重なっています（例: 1〜5 位と 6〜10 位のように分けてください）", path: ["ranks"] },
  )
  .refine(
    (v) => {
      const ids = (v.slots ?? []).flatMap((s) => s.userIds);
      return new Set(ids).size === ids.length;
    },
    { message: "同じ人が複数の枠に入っています", path: ["slots"] },
  )
  .refine(
    (v) => {
      const ids = [v.imageId, v.answerImageId, ...(v.choices ?? []).map((c) => c.imageId)].filter(
        (id) => id !== undefined,
      );
      return new Set(ids).size === ids.length;
    },
    { message: "同じ画像が複数の所で使われています", path: ["choices"] },
  )
  .refine(
    (v) => {
      const ids = [...(v.slots ?? []).map((s) => s.slotId), ...(v.choices ?? []).map((c) => c.choiceId)].filter(
        (id) => id !== undefined,
      );
      return new Set(ids).size === ids.length;
    },
    { message: "同じ枠・選択肢が重複しています", path: ["slots"] },
  );

export type GameRequest = z.infer<typeof gameRequestSchema>;

/**
 * ゲームへの答え。クイズは選んだ選択肢、ドボンは選んだ選択肢（1 つ以上、重ねない）、数値予想は数（0〜100 の整数）、
 * 投票は選んだ人、合言葉は言葉、抽選は参加、代表チャレンジは参加のしかた。どれか 1 つ
 */
export const gameAnswerRequestSchema = z
  .object({
    choiceId: idSchema.optional(),
    choiceIds: z
      .array(idSchema)
      .min(1)
      .max(GAME_CHOICES_MAX)
      .refine((ids) => new Set(ids).size === ids.length, { message: "同じ選択肢が 2 回入っています" })
      .optional(),
    value: gameNumber.optional(),
    targetUserId: idSchema.optional(),
    text: keywordText.optional(),
    /** 抽選に参加する */
    entry: z.literal(true).optional(),
    /** 代表チャレンジに、回答者か観客として参加する（none は取り消し） */
    role: z.enum(CHALLENGE_ROLES).optional(),
  })
  .refine(
    (v) =>
      [v.choiceId, v.choiceIds, v.value, v.targetUserId, v.text, v.entry, v.role].filter((x) => x !== undefined)
        .length === 1,
    {
      message: "選択肢・数・選んだ人・言葉・参加のどれか 1 つを送ってください",
    },
  );
export type GameAnswerRequest = z.infer<typeof gameAnswerRequestSchema>;

/** 代表チャレンジで、回答者に選ぶ人。承認を取り消すときは、画面が見ている今の回答者（#429） */
export const approveResponderRequestSchema = z.object({ userId: idSchema });
/**
 * 代表チャレンジの判定。開催中なら判定して終了し、終了した後なら判定を直す。
 * 古い画面から別の人や判定済みのゲームを判定しないよう、画面が見ている回答者と今の判定（まだなら null）も送る（#429）
 */
export const judgeChallengeRequestSchema = z.object({
  verdict: z.enum(CHALLENGE_VERDICTS),
  responderId: idSchema,
  currentVerdict: z.enum(CHALLENGE_VERDICTS).nullable(),
});

export const ROUND_NAME_MAX_LENGTH = 50;
/** 1 ラウンドに入れられるゲームの数 */
export const ROUND_GAMES_MAX = 20;
/** ラウンドの制限時間（秒）の下限（#444）と上限（180 分。#380） */
export const ROUND_TIME_LIMIT_MIN_SECONDS = 30;
export const ROUND_TIME_LIMIT_MAX_SECONDS = 180 * 60;
/** 1 問ずつ出すラウンドで、時間になった後に答えを出す時間（秒）の上限（#482） */
export const ROUND_REVEAL_MAX_SECONDS = 300;

/** ラウンドの出し方。all: 全問をまとめて出す。sequential: 1 問ずつ順に出す（#367） */
export const ROUND_MODES = ["all", "sequential"] as const;
export type RoundMode = (typeof ROUND_MODES)[number];

/**
 * ラウンドの作成・更新。gameIds は参加者に出す順。1 つのゲームが入れるラウンドは 1 つまで。
 * 開始中・終了済みのラウンドのゲームと出し方は変えられない（名前は直せる）。mode を省くと、作成ではまとめて出す、更新では今のまま
 */
export const roundRequestSchema = z.object({
  name: normalized(ROUND_NAME_MAX_LENGTH),
  mode: z.enum(ROUND_MODES).optional(),
  /**
   * 制限時間（秒。#444 より前は分の timeLimitMinutes で、保存済みのものと ZIP は読むときに直す）。まとめて出すなら開始からの時間で、時間になるとラウンドを自動で終了する（#380）。
   * 1 問ずつ出すなら 1 問ごとの時間で、時間になると次の問題に自動で切り替える（最後の問題なら終了。#421）。
   * 省くと作成では無し、更新では今のまま。null で無しにする。開始中でも直せる（同じ時刻から数え直す）
   */
  timeLimitSeconds: z
    .number()
    .int("制限時間は秒（整数）で入れてください")
    .min(ROUND_TIME_LIMIT_MIN_SECONDS, `制限時間は ${ROUND_TIME_LIMIT_MIN_SECONDS} 秒以上にしてください`)
    .max(ROUND_TIME_LIMIT_MAX_SECONDS, `制限時間は ${ROUND_TIME_LIMIT_MAX_SECONDS / 60} 分までです`)
    .nullable()
    .optional(),
  /**
   * 答えを出す時間（秒。#482）。1 問ずつ出すラウンドで制限時間があるときだけ使う。時間になったら今の問題を終了し、この間は答えを出して、
   * それから次の問題を出す（最後の問題なら、すぐにラウンドを終了する）。省くと作成では無し、更新では今のまま。null か 0 で無しにする
   */
  revealSeconds: z
    .number()
    .int("答えを出す時間は秒（整数）で入れてください")
    .min(0, "答えを出す時間は 0 秒以上にしてください")
    .max(ROUND_REVEAL_MAX_SECONDS, `答えを出す時間は ${ROUND_REVEAL_MAX_SECONDS} 秒までです`)
    .nullable()
    .optional(),
  gameIds: z
    .array(idSchema)
    .max(ROUND_GAMES_MAX, `1 つのラウンドに入れられるゲームは ${ROUND_GAMES_MAX} 個までです`)
    .refine((ids) => new Set(ids).size === ids.length, { message: "同じゲームが 2 回入っています" }),
});
export type RoundRequest = z.infer<typeof roundRequestSchema>;

/** ラウンドの並び順（全ラウンドの ID を、並べたい順に 1 回ずつ） */
export const roundOrderRequestSchema = z.object({ roundIds: z.array(idSchema) });

/**
 * 1 問ずつ出すラウンドの「次の問題へ」。currentGameId は画面が終えるつもりの問題（問題と問題の間なら null）。
 * 画面が古いまま押されたとき（ほかの端末で先に進めたときなど）に、まだ出したばかりの問題を終えてしまわないよう、今の問題と違えば断る
 */
export const nextQuestionRequestSchema = z.object({ currentGameId: idSchema.nullable() });
export type NextQuestionRequest = z.infer<typeof nextQuestionRequestSchema>;

/**
 * ラウンドを下書きに戻す。1 問ずつ出すラウンドでは、currentGameId（画面が見ている問題。問題と問題の間なら null）が今の問題と違えば断る
 * （古い画面から、終了した問題のポイントを知らないまま消さないように。#420）。本文や currentGameId を省くと確かめない
 */
export const stopRoundRequestSchema = z.object({ currentGameId: idSchema.nullable().optional() }).optional();
export type StopRoundRequest = NonNullable<z.infer<typeof stopRoundRequestSchema>>;

/**
 * ラウンドを途中で終える（「ここで終了」。#450）。1 問ずつ出すラウンドでは、currentGameId（画面が見ている問題。問題と問題の間なら null）が
 * 今の問題と違えば断る（ほかの端末で出したばかりの問題を終えないため）。まとめて出すラウンドでは見ない
 */
export const finishRoundRequestSchema = z.object({ currentGameId: idSchema.nullable() });
export type FinishRoundRequest = z.infer<typeof finishRoundRequestSchema>;
