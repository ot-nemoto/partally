import {
  type AdminRole,
  type AdminStatus,
  type ChallengeRole,
  type ChallengeVerdict,
  type GameFormat,
  type GameStatus,
  type PhotoStatus,
  type RoundMode,
  type ScheduleColor,
  type Settings,
  TIE_BREAK_KEYS,
  type TokenStatus,
  type UserStatus,
} from "@partally/shared";

export interface TokenRecord {
  token: string;
  label: string;
  status: TokenStatus;
  userId?: string;
  createdAt: string;
  boundAt?: string;
}

export interface UserRecord {
  userId: string;
  name: string;
  epithet: string;
  token?: string;
  status: UserStatus;
  uploadCount: number;
  approvedCount: number;
  favoritesGiven: number;
  favoritesReceived: number;
  /** 暗証番号のハッシュ（pin.ts）。決めていなければ無い */
  pinHash?: string;
  /** 暗証番号を続けて間違えた回数（試す前に数え、合えば 0 に戻す）。PIN_MAX_FAILURES 以上ならロック中 */
  pinFailures?: number;
  /** ランキング・景品の対象外（幹事など）。対象外のときだけ true（#397） */
  excluded?: boolean;
  createdAt: string;
  updatedAt: string;
}

/** 印刷・配布管理用の通し番号（001, 002, ...） */
export function formatLabel(n: number): string {
  return String(n).padStart(3, "0");
}

/** deleted は管理者が削除した写真の記録。同じ photoId の再取り込みを防ぐために残す */
export type PhotoRecordStatus = PhotoStatus | "deleted";

export interface PhotoRecord {
  photoId: string;
  uploaderId: string;
  status: PhotoRecordStatus;
  favoriteCount: number;
  createdAt: string;
  reviewedAt?: string;
}

/** お気に入り（userId が photoId を選んだ） */
export interface FavoriteRecord {
  userId: string;
  photoId: string;
  createdAt: string;
}

export interface PrizeRecord {
  prizeId: string;
  name: string;
  /** 説明。無ければ持たない */
  description?: string;
  /** 幹事メモ（参加者には返さない）。無ければ持たない */
  adminNote?: string;
  quantity: number;
  /** 渡す順位（小さい順） */
  positions: number[];
  imageId?: string;
  createdAt: string;
  updatedAt: string;
}

export interface ScheduleItemRecord {
  itemId: string;
  title: string;
  detail: string;
  /** 0:00 からの分 */
  startMinute: number;
  durationMinutes: number;
  /** 置いた列（0 から）。列を持つ前に作った項目には無い（時刻から決めた以前の並べ方の列に置く） */
  column?: number;
  /** 参加者に見せない（列ごとに切り替え、同じ列の項目はそろえる）。無ければ見せる */
  hidden?: boolean;
  /** 項目の色。無ければ標準（テーマの色） */
  color?: ScheduleColor;
  /** 置いた列の名前（列ごとに付け、同じ列の項目はそろえる）。無ければ名前なし */
  columnName?: string;
  /** 紐づけたラウンド（#381）。ラウンドを消しても残る（画面では見つからないと出す） */
  roundId?: string;
  createdAt: string;
  updatedAt: string;
}

/** 項目を直すときの値。列・見せるか・色は、省いたら今のまま。色の "" は標準に戻す（色を消す） */
export type ScheduleItemChanges = Pick<
  ScheduleItemRecord,
  "title" | "detail" | "startMinute" | "durationMinutes" | "column" | "hidden"
> & {
  color?: ScheduleColor | "";
  /** 省いたら今のまま、"" なら消す */
  columnName?: string;
  /** 省いたら今のまま、"" なら外す */
  roundId?: string;
};

export interface ScheduleLayoutChange {
  itemId: string;
  column?: number;
  hidden?: boolean;
  /** 列の名前。"" なら消す */
  columnName?: string;
}

export interface GameSlot {
  slotId: string;
  name: string;
  points: number;
  userIds: string[];
}

/** クイズ・ドボンの選択肢（ドボンは点数が 0 の選択肢が外れ） */
export interface GameChoice {
  choiceId: string;
  text: string;
  points: number;
  /** 画像（景品と同じ置き場の `prizes/<imageId>.jpg`）。無ければ画像なし */
  imageId?: string;
}

/** 数値予想の点数の範囲 */
export interface GameRank {
  from: number;
  to: number;
  points: number;
}

export interface GameRecord {
  gameId: string;
  format: GameFormat;
  name: string;
  description: string;
  /** 問題（ゲーム本体）の画像（景品と同じ置き場の `prizes/<imageId>.jpg`）。無ければ画像なし */
  imageId?: string;
  /** 答え（ゲームが終わった後に参加者に出す文章。#481）。無ければ答えの文章なし */
  answerText?: string;
  /** 答えの画像（問題の画像と同じ置き場）。無ければ画像なし */
  answerImageId?: string;
  status: GameStatus;
  /** 結果入力形式の枠（クイズ形式では空） */
  slots: GameSlot[];
  /** クイズ・ドボン・多数決の選択肢（ほかの形式では空） */
  choices: GameChoice[];
  /** 数値予想・投票の点数の範囲（ほかの形式では空。from の小さい順） */
  ranks: GameRank[];
  /** 数値予想の正解の数。まだ決めていなければ無い */
  correctNumber?: number;
  /** 数値予想で、正解を超えた答えをアウト（順位なし・0 点）にするか。しないなら無い */
  overIsOut?: true;
  /** 投票で、投票した人に入る点数（ほかの形式では 0） */
  voterPoints: number;
  /** 多数決で、多数派・少数派を選んだ人に入る点数（ほかの形式では 0） */
  majorityPoints: number;
  minorityPoints: number;
  /** 代表チャレンジで、正解のとき回答者・不正解のとき観客に入る点数（ほかの形式では 0） */
  responderPoints: number;
  audiencePoints: number;
  /** 代表チャレンジで、全員を観客にしないとき false（#457）。無ければオン */
  audienceAll?: false;
  /**
   * 代表チャレンジで、全員を観客にするゲームを最初に判定したときの登録者（回答者を除く）。不正解ならこの人たちに点数が入る。
   * 判定を直しても変えず、下書きに戻すと消える。無ければ（この機能より前に判定したゲーム・全員を観客にしないゲーム）押した人が観客
   */
  audienceIds?: string[];
  /** 代表チャレンジで、幹事が承認した回答者。下書きに戻すと消える */
  responderId?: string;
  /** 代表チャレンジの判定（終了するときに付ける）。確定を取り消すと消える */
  verdict?: ChallengeVerdict;
  /** 合言葉（ほかの形式では無い） */
  keyword?: string;
  /** 合言葉の別の正解（無ければ無いか空） */
  keywordAliases?: string[];
  /** 合言葉で、1 人が答えられる回数（正解を送った回も数える）。無ければ何度でも */
  keywordMaxAttempts?: number;
  /** 抽選で、確定したときに決めた順番（userId の並び）。確定を取り消すと消える */
  drawOrder?: string[];
  createdAt: string;
  updatedAt: string;
  /** 最後に開催した時刻 */
  openedAt?: string;
  /** この時刻からの答えだけを数える（最後に開始した時刻。#452）。記録する前に開始したゲームには無く、すべて数える */
  answersFrom?: string;
  /** 確定した時刻。確定を取り消すと消える */
  confirmedAt?: string;
}

/** ラウンド（複数のゲームをまとめて開始・終了する単位） */
export interface RoundRecord {
  roundId: string;
  name: string;
  /** 出し方。無ければまとめて出す（1 問ずつ出すようにする前のラウンドには無い） */
  mode?: RoundMode;
  /** 入っているゲーム（参加者に出す順） */
  gameIds: string[];
  status: GameStatus;
  /** 制限時間（秒）。1 問ずつ出すなら 1 問ごと（#421）、まとめて出すなら開始から。無ければ自動では終了しない（#380） */
  timeLimitSeconds?: number;
  /** 1 問ずつ出すラウンドで、最後に問題を出した時刻（1 問ごとの制限時間を数える。#421）。この項目を足す前に開始したラウンドには無い */
  questionOpenedAt?: string;
  /** 1 問ずつ出すラウンドで、時間になった後に答えを出す時間（秒。#482）。無ければ、すぐ次の問題へ */
  revealSeconds?: number;
  /** ラウンドの並び（小さい順） */
  position: number;
  createdAt: string;
  updatedAt: string;
  openedAt?: string;
  confirmedAt?: string;
}

/** 開催中のもの（1 問だけか、1 ラウンド） */
export interface OpenState {
  /** 参加者に出しているゲーム。1 問ずつ出すラウンドの、問題と問題の間は空 */
  gameIds: string[];
  roundId?: string;
}

/**
 * 1 問ずつ出すラウンドを 1 歩進めるときに変えるもの。ラウンド・ゲーム・開催中の印を 1 回でまとめて変える。
 * 印は put（無いことを条件に作る）・set（このラウンドの印で、出しているゲームが expect のときだけ gameIds を変える）・
 * delete（同じ条件で消す）・keep（印に触れない。終了したラウンドを下書きに戻すときに使う）のどれか。
 * 問題を出すと、ラウンドの questionOpenedAt も変える
 */
export interface RoundStep {
  round?: { from: GameStatus; to: GameStatus };
  games: { gameId: string; from: GameStatus; to: GameStatus; drawOrder?: string[] }[];
  /** 終了の時刻（confirmedAt）。制限時間で終えるときの、時間になった時刻（#421）。省くと操作の時刻 */
  confirmedAt?: string;
  marker:
    | { kind: "put"; gameIds: string[] }
    | { kind: "set"; gameIds: string[]; expect: string[] }
    | { kind: "delete"; expect: string[] }
    | { kind: "keep" };
}

/** ラウンドを直すときに変える項目。timeLimitSeconds・revealSeconds は null で無しにする */
export type RoundChanges = Partial<Pick<RoundRecord, "name" | "gameIds" | "position" | "mode">> & {
  timeLimitSeconds?: number | null;
  revealSeconds?: number | null;
};

/** ゲームを直すときに変える項目（形式・状態・時刻は変えない） */
export type GameChanges = Pick<
  GameRecord,
  | "name"
  | "description"
  | "imageId"
  | "answerText"
  | "answerImageId"
  | "slots"
  | "choices"
  | "ranks"
  | "correctNumber"
  | "overIsOut"
  | "voterPoints"
  | "majorityPoints"
  | "minorityPoints"
  | "responderPoints"
  | "audiencePoints"
  | "audienceAll"
  | "keyword"
  | "keywordAliases"
  | "keywordMaxAttempts"
>;

/** クイズ・数値予想・投票・合言葉のゲームへの答え。1 人 1 ゲームにつき 1 件で、答え直すと上書きする */
/** 押した時点の、ユーザごとのポイントの元の数（公開した写真・選ばれた数・選んだ数） */
export interface EventEndCounts {
  approvedCount: number;
  favoritesReceived: number;
  favoritesGiven: number;
}

/**
 * イベントの終了。endedAt より後の出来事はポイントに数えない。写真とお気に入りはユーザのカウンタで数えるので、
 * 押した時点の全員のカウンタを counts に残し、終了した後はその数で計算する（後から登録した人は 0）
 */
export interface EventEndRecord {
  endedAt: string;
  counts: Record<string, EventEndCounts>;
}

export interface GameAnswerRecord {
  gameId: string;
  userId: string;
  /** クイズで選んだ選択肢 */
  choiceId?: string;
  /** ドボンで選んだ選択肢（1 つ以上） */
  choiceIds?: string[];
  /** 数値予想で答えた数 */
  value?: number;
  /** 投票で選んだ人 */
  targetUserId?: string;
  /** 合言葉で正解した言葉（正解したときだけ保存する。不正解の言葉は残さない） */
  text?: string;
  /**
   * 合言葉で、不正解を送った回数（無ければ 0）。答えられる回数を決めていないゲームでも数える。
   * 不正解だけの人は、text の無い答えとして保存する（点数・回答数には入らない）
   */
  missCount?: number;
  /** 抽選に参加した */
  entry?: boolean;
  /** 代表チャレンジの参加のしかた。none は取り消した（点数・参加の人数には入らない） */
  role?: ChallengeRole;
  answeredAt: string;
}

/** 代表チャレンジの判定と、判定した相手 */
export interface ChallengeJudgement {
  verdict: ChallengeVerdict;
  responderId: string;
  /** 全員を観客にするゲームで、観客にする人（まだ一覧が無いときだけ保存する。#457） */
  audienceIds?: string[];
}

/** 答えを保存するとき、保存済みの答えが読んだときのままかを確かめる値（putGameAnswer） */
export interface GameAnswerExpectation {
  answeredAt: string | undefined;
  missCount?: number | undefined;
  /** answeredAt が undefined のとき、この時刻より前の答え（前に開催したときの消し漏れ。#452）は無いものとして上書きする */
  staleBefore?: string | undefined;
}

/** 管理者（#502）。メールアドレスは小文字にそろえたもので、重ならない */
export interface AdminRecord {
  /** 削除して登録し直すと変わる（前の登録のセッションを使えなくするため） */
  adminId: string;
  email: string;
  role: AdminRole;
  status: AdminStatus;
  createdAt: string;
  activatedAt?: string | undefined;
}

/** 一覧の順（プライマリー管理者が先、あとは登録した順） */
export const byAdminOrder = (a: AdminRecord, b: AdminRecord) =>
  Number(b.role === "primary") - Number(a.role === "primary") || a.createdAt.localeCompare(b.createdAt);

/** メールのパスコードでログインした管理者のセッション。キーは Cookie の値のハッシュ */
export interface AdminSessionRecord {
  email: string;
  adminId: string;
  /** 使えなくなる時刻（エポック秒。DynamoDB の TTL） */
  expiresAt: number;
}

/** 送ったパスコードの確認待ち。キーは画面に渡した値のハッシュ */
export interface AdminChallengeRecord {
  email: string;
  /** Cognito の確認に使う値。送れなかったときは無い（応答からは分からないようにする） */
  session?: string | undefined;
  expiresAt: number;
}

/** メールが届かないときに、プライマリー管理者として入るための復旧用のコード（#505） */
export interface AdminRecoveryRecord {
  /** コードのハッシュ。コードそのものは保存しない */
  codeHash: string;
  expiresAt: number;
}

/** 管理者のログインを 1 回試す分を数えるときの値（数え方は api/src/admin-login-limit.ts） */
export interface AdminLoginAttempt {
  /** 数える区切り（区切りの始まりの時刻） */
  window: string;
  /** 接続元（閲覧者の IP） */
  source: string;
  /** 区切りの中で、接続元ごとに試せる回数 */
  maxPerSource: number;
  /** 区切りの中で、全体で試せる回数 */
  maxTotal: number;
  /** 記録を自動で消す時刻（エポック秒。DynamoDB の TTL） */
  expiresAt: number;
}

export interface Page<T> {
  items: T[];
  /** 続きがある場合の位置。次の呼び出しにそのまま渡す */
  cursor?: string;
}

export const DEFAULT_SETTINGS: Settings = {
  moderation: "pre",
  uploadPoints: 1,
  favoritesEnabled: true,
  favoriteLimit: 10,
  favoritePoints: 1,
  favoriteGivenPoints: 10,
  showPoints: true,
  showGamePoints: true,
  // 参加者へのランキング・トレンドは、管理者が見せると決めるまで出さない
  rankingVisible: false,
  rankingHideNames: false,
  rankingHidePoints: false,
  trendVisible: false,
  trendHideNames: false,
  trendHidePoints: false,
  prizesVisible: false,
  tieBreakOrder: [...TIE_BREAK_KEYS],
  scheduleVisible: false,
  gameResultsVisible: false,
  // 自分の順位・景品は、イベントを終了したら続けて発表する（終了するまではオンでも見せない。#459）
  homeRankVisible: true,
  homePrizeVisible: true,
  // 順位の発表を、推移の再生とクラッカーで盛り上げる（#460）
  homeRaceVisible: true,
  // 参加者のログインは、幹事が止めるまで受け付ける（#490）
  participantLoginClosed: false,
  scheduleDate: "",
  // 管理画面の Ranking・Trend は、幹事が開始時刻を入れるまで全期間で出す（#403）
  rankingFromTime: "",
};

export interface UserChanges {
  name?: string;
  epithet?: string;
  excluded?: boolean;
}

/** 未紐づけでないトークンに登録しようとした */
export class TokenNotAvailableError extends Error {
  constructor() {
    super("token is not available");
    this.name = "TokenNotAvailableError";
  }
}

/** 二つ名が既に使われている */
export class EpithetTakenError extends Error {
  constructor() {
    super("epithet is already taken");
    this.name = "EpithetTakenError";
  }
}

/** 写真の状態が操作の前提と合わない（承認済みを承認しようとした等） */
export class InvalidStateError extends Error {
  constructor() {
    super("invalid state");
    this.name = "InvalidStateError";
  }
}

/** お気に入りの上限に達している */
export class FavoriteLimitError extends Error {
  constructor() {
    super("favorite limit reached");
    this.name = "FavoriteLimitError";
  }
}

/** 別のゲームが開催中 */
export class GameAlreadyOpenError extends Error {
  constructor() {
    super("another game is open");
    this.name = "GameAlreadyOpenError";
  }
}

/** 一覧の続きを読む位置（cursor）が、この一覧のものとして読めない（壊れている・別の一覧のもの） */
export class InvalidCursorError extends Error {
  constructor() {
    super("invalid cursor");
    this.name = "InvalidCursorError";
  }
}

export class NotFoundError extends Error {
  constructor() {
    super("not found");
    this.name = "NotFoundError";
  }
}

export interface Repository {
  getToken(token: string): Promise<TokenRecord | undefined>;
  getUser(userId: string): Promise<UserRecord | undefined>;
  /** 指定したユーザをまとめて取得する（存在しない ID は結果に含まれない） */
  getUsers(userIds: string[]): Promise<UserRecord[]>;
  listTokens(): Promise<TokenRecord[]>;
  listUsers(): Promise<UserRecord[]>;

  /** 通し番号を採番してトークンを作成する。tokens は呼び出し側で生成したランダム値 */
  createTokens(tokens: string[], createdAt: string): Promise<TokenRecord[]>;

  /**
   * 未紐づけトークンにユーザを登録する。トークンの紐づけ・ユーザ作成・二つ名の確保は不可分に行う。
   * @throws TokenNotAvailableError トークンが存在しないか紐づけ済み
   * @throws EpithetTakenError 二つ名が使用済み
   */
  registerUser(user: UserRecord & { token: string }): Promise<void>;

  /**
   * @throws NotFoundError ユーザが存在しない
   * @throws EpithetTakenError 変更後の二つ名が使用済み
   */
  updateUser(userId: string, changes: UserChanges, updatedAt: string): Promise<UserRecord>;

  /**
   * ユーザと QR トークンの紐づけを解除する。
   * @throws NotFoundError ユーザが存在しないか、既に解除済み
   */
  unbindUser(userId: string, updatedAt: string): Promise<UserRecord>;

  /**
   * 暗証番号を決める（間違えた回数も 0 に戻す）。onlyIfUnset なら、まだ決めていない参加中の人のときだけ決める
   * （同じ人を 2 つの端末で同時に決めたとき、後の方は決めない）。決めたら true
   */
  setUserPin(userId: string, pinHash: string, onlyIfUnset: boolean): Promise<boolean>;

  /**
   * 暗証番号を 1 回試す分を数える（間違えた回数を 1 つ増やす）。既に max 回に達していれば（ロック中）数えずに false。
   * 試す前に数えるので、同時に何回送っても max 回までしか試せない
   */
  reservePinAttempt(userId: string, max: number): Promise<boolean>;

  /** 暗証番号を間違えた回数を 0 に戻す（合ったとき・幹事がロックを解除したとき）。@throws NotFoundError */
  resetPinFailures(userId: string): Promise<UserRecord>;

  /** 暗証番号を消す（幹事。次にほかの端末で読み込んだときに決め直す）。@throws NotFoundError */
  clearUserPin(userId: string): Promise<UserRecord>;

  // ---- 管理者のログインの試行回数 ----

  /**
   * 管理者のログインを 1 回試す分を、区切りの中の接続元ごとの回数と全体の回数に数える。
   * どちらかが上限に達していれば（断っている間）数えずに false。
   * 試す前に数えるので、同時に何回送っても上限までしか試せない
   */
  reserveAdminLoginAttempt(attempt: AdminLoginAttempt): Promise<boolean>;

  /** ログインできたとき。その接続元の回数を消し、全体の回数から attempts を引く（全体は、ログインできなかった分だけを数える） */
  releaseAdminLoginAttempt(window: string, source: string, attempts: number): Promise<void>;

  /** 管理者のログインの試行回数の記録をすべて消す（解除）。消した記録の数を返す */
  clearAdminLoginAttempts(): Promise<number>;

  // ---- 管理者（#502）----

  /** 管理者の一覧（プライマリー管理者が先、あとは登録した順） */
  listAdmins(): Promise<AdminRecord[]>;

  /** 直前の削除も必ず反映した値を読む */
  getAdmin(email: string): Promise<AdminRecord | undefined>;

  /** 管理者を登録する。同じアドレスが登録済みなら false */
  addAdmin(admin: AdminRecord): Promise<boolean>;

  /** 管理者を削除する。プライマリー管理者と、登録し直された（adminId が違う）人は消さずに false */
  deleteAdmin(email: string, adminId: string): Promise<boolean>;

  /** 本人がログインできたので「有効」にする。削除されていれば（adminId が違うときも）false */
  activateAdmin(email: string, adminId: string, at: string): Promise<boolean>;

  /**
   * プライマリー管理者を決める。登録済みのアドレスなら、状態を残して役割だけを変える（無ければ adminId で登録する）。
   * ほかのプライマリー管理者は消し、消した人のアドレスを返す
   */
  setPrimaryAdmin(email: string, adminId: string, at: string): Promise<string[]>;

  putAdminSession(id: string, session: AdminSessionRecord): Promise<void>;
  getAdminSession(id: string): Promise<AdminSessionRecord | undefined>;
  deleteAdminSession(id: string): Promise<void>;

  /** 復旧用のコード（1 つだけ。置き直すと、前のものは使えなくなる。#505） */
  putAdminRecovery(recovery: AdminRecoveryRecord): Promise<void>;
  getAdminRecovery(): Promise<AdminRecoveryRecord | undefined>;
  /** 復旧用のコードを使えなくする。そのコードの記録を消せたら true（同時に使ったとき、1 回だけ true） */
  takeAdminRecovery(codeHash: string): Promise<boolean>;

  putAdminChallenge(id: string, challenge: AdminChallengeRecord): Promise<void>;
  getAdminChallenge(id: string): Promise<AdminChallengeRecord | undefined>;
  /** 確認待ちを消す。消せたら true（同じパスコードを同時に使ったとき、1 回だけ true） */
  takeAdminChallenge(id: string): Promise<boolean>;

  // ---- 写真 ----

  /**
   * 写真のアップロード枠を 1 回発行する分を、区切りの中の数に数える。上限に達していれば数えずに false。
   * expiresAt（エポック秒）を過ぎた記録は DynamoDB の TTL で消える
   */
  reserveUploadSlot(userId: string, window: string, max: number, expiresAt: number): Promise<boolean>;

  /**
   * 写真を読む。consistent を付けると、直前の更新も必ず反映した値を読む
   * （更新に失敗した直後に、今の状態で後片付けを決めるときに使う）
   */
  getPhoto(photoId: string, options?: { consistent?: boolean }): Promise<PhotoRecord | undefined>;

  /**
   * 状態別に新しい順で返す。
   * @throws InvalidCursorError cursor が、この状態の一覧の続きとして読めないとき
   */
  listPhotosByStatus(status: PhotoStatus, limit: number, cursor?: string): Promise<Page<PhotoRecord>>;

  /** アップロード者別に新しい順で返す（削除済みも含む） */
  listPhotosByUploader(uploaderId: string): Promise<PhotoRecord[]>;

  /**
   * 写真を登録し、アップロード者の uploadCount（approved なら approvedCount も）を加算する。
   * 同じ photoId が既にあれば何もせず false を返す（S3 イベントの重複配信に備える）。
   */
  createPhoto(photo: PhotoRecord): Promise<boolean>;

  /**
   * pending → approved。approvedCount を加算する。
   * @throws NotFoundError / InvalidStateError
   */
  approvePhoto(photoId: string, reviewedAt: string): Promise<PhotoRecord>;

  /**
   * pending → rejected。uploadCount を減算する。
   * @throws NotFoundError / InvalidStateError
   */
  rejectPhoto(photoId: string, reviewedAt: string): Promise<PhotoRecord>;

  /**
   * approved → deleted。uploadCount・approvedCount を減算する。
   * @throws NotFoundError / InvalidStateError
   */
  deleteApprovedPhoto(photoId: string, deletedAt: string): Promise<PhotoRecord>;

  // ---- お気に入り ----

  /**
   * userId が photo をお気に入りに加える。選んだ人の favoritesGiven、写真の favoriteCount、
   * アップロード者の favoritesReceived を同時に加算する。既に選んでいれば何もしない。
   * @throws FavoriteLimitError 選んだ数が limit に達している
   * @throws InvalidStateError 写真が公開中でない
   */
  addFavorite(userId: string, photo: PhotoRecord, limit: number, createdAt: string): Promise<void>;

  /** お気に入りを外し、各カウンタを減算する。選んでいなければ何もしない */
  removeFavorite(userId: string, photo: PhotoRecord): Promise<void>;

  /** userId が選んでいる写真の ID */
  listFavoritePhotoIds(userId: string): Promise<string[]>;

  /** photoId へのお気に入り（選んだ人と時刻） */
  listFavoritesOfPhoto(photoId: string): Promise<FavoriteRecord[]>;

  /** photoId へのお気に入りをすべて外す（写真の削除時） */
  clearFavorites(photoId: string): Promise<void>;

  // ---- 景品 ----

  createPrize(prize: PrizeRecord): Promise<void>;
  getPrize(prizeId: string): Promise<PrizeRecord | undefined>;
  /** 作成順（古い順）で返す */
  listPrizes(): Promise<PrizeRecord[]>;
  /**
   * 名前・説明・幹事メモ・数量・順位・画像を差し替える。
   * @throws NotFoundError
   */
  updatePrize(
    prizeId: string,
    changes: Pick<PrizeRecord, "name" | "description" | "adminNote" | "quantity" | "positions" | "imageId">,
    updatedAt: string,
  ): Promise<PrizeRecord>;
  /** @throws NotFoundError */
  deletePrize(prizeId: string): Promise<void>;

  // ---- スケジュール ----

  createScheduleItem(item: ScheduleItemRecord): Promise<void>;
  /** 作成順（古い順）で返す */
  listScheduleItems(): Promise<ScheduleItemRecord[]>;
  /** 項目を 1 件読む（一覧と違い、作った・直した直後の内容を返す。無ければ undefined） */
  getScheduleItem(itemId: string): Promise<ScheduleItemRecord | undefined>;
  /** @throws NotFoundError */
  updateScheduleItem(itemId: string, changes: ScheduleItemChanges, updatedAt: string): Promise<ScheduleItemRecord>;
  /**
   * 項目の列・見せるかだけを変える（重なりで列を足した・何もない列を詰めた・列を見せない設定にしたとき）。
   * 省いた値は変えない。もう無い項目は飛ばす
   */
  setScheduleLayout(changes: ScheduleLayoutChange[]): Promise<void>;
  /** @throws NotFoundError */
  deleteScheduleItem(itemId: string): Promise<void>;

  // ---- ゲーム ----

  createGame(game: GameRecord): Promise<void>;
  getGame(gameId: string): Promise<GameRecord | undefined>;
  /** 作成順（古い順）で返す */
  listGames(): Promise<GameRecord[]>;
  /**
   * 名前・説明・枠・選択肢を差し替える（開催中・確定済みでも直せる）。expectedUpdatedAt を渡すと、保存済みの updatedAt がそれと同じときだけ差し替える。
   * @throws NotFoundError / InvalidStateError ほかで直されていた
   */
  updateGame(gameId: string, changes: GameChanges, updatedAt: string, expectedUpdatedAt?: string): Promise<GameRecord>;
  /**
   * 状態を from から to に変える。開催中（open）は同時に 1 つだけで、開催中の印を一緒に作る・消す。
   * 確定（confirmed）にすると confirmedAt を付け、確定から戻すと消す。開催すると openedAt を付ける。
   * @throws NotFoundError / InvalidStateError 今の状態が from でない / GameAlreadyOpenError 別のゲームが開催中
   */
  changeGameStatus(
    gameId: string,
    from: GameStatus,
    to: GameStatus,
    at: string,
    /** 確定するときに保存する抽選の順番（確定から戻すと消える） */
    drawOrder?: string[],
    /** 代表チャレンジを確定するときの判定。回答者が responderId のままのときだけ確定する */
    judgement?: ChallengeJudgement,
  ): Promise<GameRecord>;
  /**
   * 開催中の代表チャレンジの回答者を、from から to に変える（undefined は決まっていない）。
   * @throws NotFoundError / InvalidStateError 開催中でない・今の回答者が from でない・もう判定した
   */
  setResponder(gameId: string, from: string | undefined, to: string | undefined, at: string): Promise<GameRecord>;
  /**
   * 代表チャレンジの判定だけを付ける・直す（状態と、終了した時刻はそのまま）。終了した後に直すときと、
   * ラウンドの中で開催中に判定するとき（#441）に使う。from は読んだときの回答者と判定（まだなら undefined）。
   * @throws NotFoundError / InvalidStateError 回答者か判定が from でない
   */
  setVerdict(
    gameId: string,
    from: Pick<ChallengeJudgement, "responderId"> & { verdict: ChallengeVerdict | undefined },
    verdict: ChallengeVerdict,
    at: string,
    /** 全員を観客にするゲームで、観客にする人（まだ一覧が無いときだけ保存する。#457） */
    audienceIds?: string[],
  ): Promise<GameRecord>;
  /** 開催中のゲームの ID */
  /** 開催中のもの。無ければ undefined */
  getOpenState(): Promise<OpenState | undefined>;

  // ---- ラウンド ----

  createRound(round: RoundRecord): Promise<void>;
  getRound(roundId: string): Promise<RoundRecord | undefined>;
  /** 並び（position）の順 */
  listRounds(): Promise<RoundRecord[]>;
  /**
   * 名前・ゲーム・並び・制限時間を変える。gameIds を変えるときは下書きのラウンドだけ（違えば InvalidStateError）。
   * timeLimitSeconds は null で無しにする。anyStatus を付けると状態によらず変える（ゲームを削除したときに、入っていたラウンドから外す）
   * @throws NotFoundError / InvalidStateError
   */
  updateRound(
    roundId: string,
    changes: RoundChanges,
    updatedAt: string,
    options?: { anyStatus?: boolean },
  ): Promise<RoundRecord>;
  /** 開催中でなければ消す。@throws NotFoundError / InvalidStateError 開催中 */
  deleteRound(roundId: string): Promise<void>;
  /**
   * ラウンドと中のゲームすべての状態を from → to にまとめて変える（同じ時刻）。開始では開催中の印を作り、
   * 開催中から変えるときは消す。drawOrders は終了する抽選のゲームごとの順番
   * @throws NotFoundError / InvalidStateError 今の状態が from でない / GameAlreadyOpenError ほかが開催中
   */
  changeRoundStatus(
    round: RoundRecord,
    from: GameStatus,
    to: GameStatus,
    at: string,
    drawOrders?: Record<string, string[]>,
  ): Promise<RoundRecord>;
  /**
   * 1 問ずつ出すラウンドを 1 歩進める（step の変更をまとめて行う）。ラウンドの中身（gameIds）と、最後に問題を出した時刻（questionOpenedAt）が
   * 読んだときのままであることも条件にする（時間になったときに同時に呼ばれても、2 問進めないように）
   * @throws NotFoundError / InvalidStateError 状態か印が違う / GameAlreadyOpenError 印を作るときにほかが開催中
   */
  stepRound(round: RoundRecord, step: RoundStep, at: string): Promise<RoundRecord>;
  /** ゲームと、その答えを削除する。@throws NotFoundError / InvalidStateError 開催中 */
  deleteGame(gameId: string): Promise<void>;

  /**
   * クイズ形式の答えを保存する（選び直しは上書き）。開催中かどうかは呼び出し側が強い整合性で読んで確かめ、
   * その後に answeredAt を付けて呼ぶ（全員が一斉に答えるため、ゲームのアイテムを含むトランザクションにはしない）
   */
  /**
   * 答えを保存する（答え直しは上書き）。expected を渡すと、保存済みの答えが読んだときのまま
   * （answeredAt が同じ。undefined なら答えがまだ無い）のときだけ保存する。expected に missCount の項目を入れると、
   * 不正解の回数も同じとき（undefined なら回数が無いとき）だけ保存する（合言葉の不正解は時刻を変えずに回数だけ足すため）。
   * @throws InvalidStateError expected を渡し、保存済みの答えが変わっていたとき
   */
  putGameAnswer(answer: GameAnswerRecord, expected?: GameAnswerExpectation): Promise<void>;
  /** 自分の答えを読む。consistent を付けると、直前の保存も必ず反映した値を読む */
  getGameAnswer(
    userId: string,
    gameId: string,
    options?: { consistent?: boolean },
  ): Promise<GameAnswerRecord | undefined>;
  listGameAnswersByUser(userId: string): Promise<GameAnswerRecord[]>;
  listGameAnswersByGame(gameId: string): Promise<GameAnswerRecord[]>;
  /**
   * 下書きに戻したゲームの答えを消す（before までに付いた答えだけ。すぐに開始し直した後の新しい答えは消さない。#452）。
   * 一覧の遅れで消し漏れることがあるので、数えるかどうかは currentAnswers で決める
   */
  clearGameAnswers(gameId: string, before: string): Promise<void>;

  // ---- 設定 ----

  getSettings(): Promise<Settings>;
  putSettings(settings: Settings): Promise<void>;

  // ---- QR コードのカードの画像（#413） ----

  /** 登録した画像の ID。登録していなければ undefined */
  getQrImageId(): Promise<string | undefined>;
  /** 画像を登録する・外す（undefined）。ほかの設定の保存と重ならないよう、設定とは別に持つ */
  setQrImageId(imageId: string | undefined, at: string): Promise<void>;

  // ---- スケジュールのロック（#379） ----

  /** ロック中か（記録が無ければロックしていない） */
  getScheduleLocked(): Promise<boolean>;
  setScheduleLocked(locked: boolean, at: string): Promise<void>;

  // ---- イベントの終了 ----

  getEventEnd(): Promise<EventEndRecord | undefined>;
  /** 終了を記録する。既に終了していれば InvalidStateError */
  putEventEnd(record: EventEndRecord): Promise<void>;
  deleteEventEnd(): Promise<void>;
}
