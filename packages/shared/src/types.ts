import type {
  ChallengeRole,
  ChallengeVerdict,
  GAME_FORMATS,
  POINT_KEYS,
  RoundMode,
  ScheduleColor,
  TIE_BREAK_KEYS,
} from "./schemas.js";

export type UserStatus = "active" | "unbound";
export type TokenStatus = "unbound" | "bound";

/** 参加者自身・管理画面に返すユーザ情報 */
export interface UserDto {
  userId: string;
  name: string;
  epithet: string;
  displayName: string;
  status: UserStatus;
  uploadCount: number;
  approvedCount: number;
  /** 自分が選んだお気に入りの数 */
  favoritesGiven: number;
  /** 自分の写真が他の人にお気に入りに選ばれた数。ポイントを伏せている間、参加者向けの応答には無い */
  favoritesReceived?: number;
  /** 確定したゲームで入った点数の合計。ゲームの点数を伏せている間、参加者向けの応答には無い */
  gamePoints?: number;
  /** 確定したゲームで点数が入ったもの（確定した順）。参加者本人にだけ返し、ゲームの点数を伏せている間は無い */
  gameAwards?: GameAwardDto[];
  /**
   * 現在の設定で計算したポイント（公開枚数 × 1 枚あたり + 選ばれた数 × 1 件あたり + 選んだ数 × 1 枚あたり + ゲームの点数）。
   * ポイントを伏せている間、参加者向けの応答には無い
   */
  points?: number;
  /** 暗証番号の状態。管理画面だけに返す */
  pin?: PinStatus;
  /** ランキング・景品の対象外（幹事など）。対象外のときだけ true。管理画面だけに返す（#397） */
  excluded?: boolean;
  createdAt: string;
}

export interface TokenDto {
  token: string;
  label: string;
  status: TokenStatus;
  userId?: string;
  displayName?: string;
  createdAt: string;
  boundAt?: string;
}

/**
 * bound: ログインした / unbound: まだ登録していない QR コード /
 * pin_required: 暗証番号が要る（setup が true なら、まだ暗証番号が無いので決めてもらう）
 */
export type QrLoginResponse =
  { status: "bound"; user: UserDto } | { status: "unbound" } | { status: "pin_required"; setup: boolean };

/** 暗証番号の状態（管理画面だけに返す）。none: 決めていない / set: 決めてある / locked: 間違えすぎてロック中 */
export type PinStatus = "none" | "set" | "locked";

export interface RegisterResponse {
  user: UserDto;
}

/** この端末で覚えている参加者（切り替えの一覧） */
export interface DeviceAccountDto {
  userId: string;
  name: string;
  epithet: string;
}

export interface AccountsResponse {
  /** 今の参加者（ログインしていなければ無い） */
  current?: string;
  /** 新しくログインした順 */
  accounts: DeviceAccountDto[];
}

export interface MeResponse {
  user: UserDto;
  rules: Rules;
}

export interface TokensResponse {
  tokens: TokenDto[];
}

/** 管理者としてログインしているか（GET /admin/me） */
export interface AdminMeResponse {
  /** 参加者としてその人の画面を開けるか（デバッグ用。develop とローカルだけ。本番では付かない。#438） */
  openAsParticipant?: true;
  /** メールのパスコードでログインした人（#502）。共有のパスワードで入ったときは無い */
  admin?: { email: string; role: AdminRole };
}

/** primary: デプロイのときに決めるプライマリー管理者（管理者の登録・削除ができる） / admin: 登録された管理者 */
export type AdminRole = "primary" | "admin";

/** pending: 本人がまだ一度もログインしていない / active: パスコードでログインし、アドレスを確認できた */
export type AdminStatus = "pending" | "active";

/** 使えるログインの方法（GET /admin/login） */
export interface AdminLoginMethodsResponse {
  /** メールのパスコードでログインできるか（メールの設定をした環境だけ） */
  mail: boolean;
}

/** パスコードを送ったときの応答。登録の無いアドレスでも同じ形で返す */
export interface AdminCodeResponse {
  challenge: string;
}

export interface AdminDto {
  adminId: string;
  email: string;
  role: AdminRole;
  status: AdminStatus;
  createdAt: string;
  /** 本人が初めてログインした時刻 */
  activatedAt?: string;
}

export interface AdminsResponse {
  admins: AdminDto[];
}

export interface UsersResponse {
  users: UserDto[];
}

export interface UserResponse {
  user: UserDto;
}

export type ApiErrorCode =
  | "bad_request"
  /** 付ける画像が受け口に無い（アップロードしていない・ほかで使った・保存の失敗で片付けた） */
  | "image_not_uploaded"
  | "unauthorized"
  /** 幹事が参加者のログインを止めている（#490） */
  | "login_closed"
  /** CloudFront を通っていないリクエスト（API Gateway に直接送られたもの） */
  | "forbidden"
  | "invalid_token"
  | "token_already_bound"
  /** 暗証番号が違う */
  | "pin_invalid"
  /** 暗証番号を間違えすぎてロック中 */
  | "pin_locked"
  /** 管理者のパスワードを続けて間違えたため、しばらくログインを断っている */
  | "login_locked"
  /** 管理者のログインのパスコードが違う */
  | "login_code_invalid"
  /** パスコードの期限切れ・使えないアドレス。最初からやり直す */
  | "login_code_expired"
  /** 登録済みの管理者 */
  | "admin_exists"
  /** 確認待ちの写真が上限に達しているため、写真を送れない */
  | "too_many_pending"
  /** 短い間にアップロード枠を取りすぎたため、しばらく写真を送れない */
  | "upload_rate_limited"
  | "epithet_taken"
  | "invalid_state"
  | "favorites_disabled"
  | "favorite_limit"
  | "game_closed"
  | "already_answered"
  | "not_found"
  | "internal_error";

export interface ApiErrorResponse {
  error: ApiErrorCode;
  message?: string;
}

export type PhotoStatus = "pending" | "approved" | "rejected";

/** pre: 管理者の承認後に公開 / post: 即時公開（管理者は事後に削除） */
export type ModerationMode = "pre" | "post";

export interface PhotoDto {
  photoId: string;
  uploaderId: string;
  uploaderName?: string;
  status: PhotoStatus;
  /** 一覧用サムネイルの URL（同一オリジンの相対パス）。却下済みには無い */
  thumbUrl?: string;
  /** 本体画像の URL */
  fullUrl?: string;
  /** 他の人にお気に入りに選ばれた数。ポイントを伏せている間、参加者向けの応答には無い */
  favoriteCount?: number;
  /** 自分がお気に入りに選んでいるか（参加者の一覧のみ） */
  favorited?: boolean;
  createdAt: string;
  reviewedAt?: string;
}

export interface PhotosResponse {
  photos: PhotoDto[];
  /** 続きがある場合に次のリクエストへ渡す値 */
  cursor?: string;
}

export interface PhotoResponse {
  photo: PhotoDto;
}

/** S3 への署名付き POST。fields をフォームに入れ、最後に file を付けて url へ送る */
export interface PresignedPost {
  url: string;
  fields: Record<string, string>;
}

export interface UploadUrlResponse {
  photoId: string;
  full: PresignedPost;
  thumb: PresignedPost;
}

export interface Settings {
  moderation: ModerationMode;
  /** 写真 1 枚が公開されたときのポイント */
  uploadPoints: number;
  /** お気に入りの選択（追加・解除）を受け付けるか。無効にしても付いたポイントは残る */
  favoritesEnabled: boolean;
  /** 1 人が選べるお気に入りの数 */
  favoriteLimit: number;
  /** お気に入りに 1 件選ばれたときのポイント（選ばれた人に入る） */
  favoritePoints: number;
  /** お気に入りを 1 枚選んだときのポイント（選んだ人に入る） */
  favoriteGivenPoints: number;
  /** 参加者のホーム画面にポイントを表示するか（発表まで伏せておきたいときに切る） */
  showPoints: boolean;
  /** 参加者のホーム画面にゲームの点数と、入った枠を表示するか */
  showGamePoints: boolean;
  /** 参加者にランキングを見せるか */
  rankingVisible: boolean;
  /** 参加者のランキングで名前を伏せるか */
  rankingHideNames: boolean;
  /** 参加者のランキングでポイントを伏せるか */
  rankingHidePoints: boolean;
  /** 参加者にポイントの推移（トレンド）を見せるか */
  trendVisible: boolean;
  /** 参加者のトレンドで名前を伏せるか */
  trendHideNames: boolean;
  /** 参加者のトレンドでポイントを伏せるか */
  trendHidePoints: boolean;
  /** 参加者に景品（何位で何がもらえるか）を見せるか */
  prizesVisible: boolean;
  /**
   * 合計が同じ人の順位の決め方。先頭の項目から順に比べ、ポイントの項目は多い人、登録順は先に登録した人を上にする。
   * 順位は必ず分ける（同じ順位は作らない）
   */
  tieBreakOrder: TieBreakKey[];
  /** 参加者にスケジュールを見せるか */
  scheduleVisible: boolean;
  /** 参加者に終了したゲームの結果（誰に何点入ったか）を見せるか */
  gameResultsVisible: boolean;
  /** イベントを終了した後、参加者のホーム画面に自分の順位を見せるか（終了していない間は見せない） */
  homeRankVisible: boolean;
  /** イベントを終了した後、参加者のホーム画面に自分の順位の景品（画像・名前）を見せるか（終了していない間は見せない） */
  homePrizeVisible: boolean;
  /**
   * イベントを終了したとき、参加者のホーム画面で、順位の推移の再生とクラッカーの演出で順位を発表するか（#460）。
   * 順位の発表（homeRankVisible）がオンのときだけ効く。名前・ポイントは推移の伏せる設定（trendHideNames・trendHidePoints）に従う
   */
  homeRaceVisible: boolean;
  /**
   * 参加者のログインを止める（#490）。オンの間は、QR の読み込み・登録・ほかの参加者への切り替えと、ログインしたままの参加者の操作を断る。
   * 管理画面は使える。データと参加者の Cookie は消さないので、オフに戻すと元どおり使える
   */
  participantLoginClosed: boolean;
  /** イベントの日付（YYYY-MM-DD）。空なら日付を決めない（参加者の「いま」は毎日の時刻で判定する） */
  scheduleDate: string;
  /**
   * 管理画面の Ranking・Trend の開始時刻（HH:MM）。空なら全期間。日付はイベントの日付（無ければ今日）で、
   * その日時から後に入ったポイントだけで出す。参加者には返さない（#400・#403）
   */
  rankingFromTime: string;
}

/** 同じポイントのときに比べる項目（一覧は TIE_BREAK_KEYS） */
export type TieBreakKey = (typeof TIE_BREAK_KEYS)[number];

/** ポイントの内訳の項目（一覧は POINT_KEYS） */
export type PointKey = (typeof POINT_KEYS)[number];

/** 参加者に見せるポイントのルール（設定のうち公開してよい部分） */
export type Rules = Omit<Settings, "moderation" | "rankingFromTime" | "participantLoginClosed"> & {
  /** イベントを終了した時刻。これより後の出来事はポイントに数えない（受付は続く） */
  eventEndedAt?: string;
};

/** イベントの終了の状態（管理画面） */
export interface EventStateResponse {
  /** 終了した時刻。終了していなければ無い */
  endedAt?: string;
}

export interface FavoriteResponse {
  photo: PhotoDto;
  user: UserDto;
}

export interface SettingsResponse {
  settings: Settings;
}

/** 累計ポイントの推移の 1 点 */
export interface RankingPointDto {
  at: string;
  /** その時点までの累計ポイント */
  points: number;
}

export interface RankingEntryDto {
  /** 順位。同点は同じ順位で、次はその人数分飛ばす（1, 1, 3…） */
  rank: number;
  userId: string;
  /** 称号を付けない名前（グラフの線の終わりなど、狭い所に出す） */
  name: string;
  /** 称号（二つ名） */
  epithet: string;
  displayName: string;
  status: UserStatus;
  /** ランキング・景品の対象外（幹事など）。対象外のときだけ true。参加者に返すランキングには対象外の人が入らない（#397） */
  excluded?: boolean;
  /** ユーザ管理と同じく、現在の設定で計算したポイント */
  points: number;
  /** 登録時の 0 から現在までの累計ポイント。点が増減した時刻ごとに 1 点、最後は現在の時刻 */
  history: RankingPointDto[];
}

export interface RankingResponse {
  ranking: RankingEntryDto[];
  generatedAt: string;
  /** 開始時刻を指定したとき（管理画面だけ）、その時刻。ポイント・順位・推移はこの時刻から後の分（#400） */
  from?: string;
}

/**
 * 参加者に返すランキング・推移。名前を伏せるときは名前・称号を「???」にし、ユーザ ID も返さない。
 * ポイントを伏せるときは、最大値を 100 とした割合だけを返す
 */
export interface ParticipantRankingResponse extends RankingResponse {
  hideNames: boolean;
  hidePoints: boolean;
}

/** 景品。positions は渡す順位（上から何番目の人か。同点は先に登録した人を上にする）を小さい順に並べたもの */
export interface PrizeDto {
  prizeId: string;
  name: string;
  /** 説明。無ければ無い */
  description?: string;
  quantity: number;
  positions: number[];
  /** 画像の ID。更新で同じ画像のままにするときはこれを送る */
  imageId?: string;
  /** 画像の URL（同一オリジンの署名付きパス）。画像が無ければ無い */
  imageUrl?: string;
  createdAt: string;
}

/**
 * イベントを終了した後に、参加者のホーム画面で見せる自分の順位と景品。
 * 設定（homeRankVisible・homePrizeVisible）でオンにした項目だけを返す
 */
export interface StandingResponse {
  /** 自分の順位（景品と同じく、紐づけを解除した人を除いて上から何番目か） */
  rank?: number;
  /** 自分の順位でもらえる景品（登録した順）。無ければ空 */
  prizes?: PrizeDto[];
}

/**
 * ホームでの発表で再生する、イベントを終了した時点までの全員の推移（#460）。generatedAt は終了した時刻。
 * me は一覧の中の自分の userId（名前を伏せるときは置き換えた ID）。順位の付かない人（対象外）には無い
 */
export interface AnnouncementRaceResponse extends ParticipantRankingResponse {
  me?: string;
}

export interface PrizesResponse {
  prizes: PrizeDto[];
}

/** 幹事に返す景品。参加者向けの PrizeDto に、幹事メモを足したもの */
export interface AdminPrizeDto extends PrizeDto {
  /** 幹事メモ（参加者には返さない）。無ければ無い */
  adminNote?: string;
}

/** 幹事の景品の一覧（GET /api/admin/prizes） */
export interface AdminPrizesResponse {
  prizes: AdminPrizeDto[];
}

/** 幹事の景品の作成・更新の応答 */
export interface AdminPrizeResponse {
  prize: AdminPrizeDto;
}

/** 画像（景品・ゲーム）を 1 枚アップロードするための署名付き POST。保存するときに imageId を景品やゲームに付ける */
export interface ImageUploadResponse {
  imageId: string;
  upload: PresignedPost;
}

/** QR コードのカードの片側に入れる画像（#413）。登録していなければどちらも無い */
export interface QrImageResponse {
  imageId?: string;
  /** 画像の URL（署名付き） */
  imageUrl?: string;
}

/** 景品の画像のアップロード（ImageUploadResponse と同じ形） */
export type PrizeImageUploadResponse = ImageUploadResponse;

/** スケジュールの項目。時刻は 0:00 からの分 */
export interface ScheduleItemDto {
  itemId: string;
  title: string;
  detail: string;
  startMinute: number;
  durationMinutes: number;
  /** 管理画面・参加者の画面で並べる列（0 から。左から順に、何もない列は無い） */
  column: number;
  /** 参加者に見せない（列ごとにそろう）。参加者に返す一覧には、見せない項目は入らない */
  hidden: boolean;
  /** 項目の色。標準（テーマの色）なら無い */
  color?: ScheduleColor;
  /** 置いた列の名前（列ごとにそろう）。名前の無い列なら無い */
  columnName?: string;
  /**
   * 紐づけたラウンド（#381。管理画面の一覧だけに付け、参加者には返さない）。ラウンドを消しても残る。
   * 付いている項目は、ラウンドの列の項目（#388）
   */
  roundId?: string;
}

/** スケジュール（開始時刻の早い順）とイベントの日付 */
export interface ScheduleResponse {
  items: ScheduleItemDto[];
  /** YYYY-MM-DD。空なら日付を決めていない */
  date: string;
  /** ロック中か（管理画面の一覧だけに付ける。ロック中は項目・列・日付を変えられない。#379） */
  locked?: boolean;
  /**
   * ラウンドの列の項目（管理画面の一覧だけに付ける。#388）。items（ふつうの列）とは別に持ち、列の番号には数えない。
   * 列は 0、参加者に見せない
   */
  roundItems?: ScheduleItemDto[];
}

/** スケジュールのロックの切り替えの応答 */
export interface ScheduleLockResponse {
  locked: boolean;
}

export interface ScheduleItemResponse {
  item: ScheduleItemDto;
}

/**
 * draft: 下書き（ポイントは入らない） / open: 開催中（参加者に知らせる。同時に 1 つだけ。ポイントはまだ入らない） /
 * confirmed: 確定（確定した時刻でポイントが入る）
 */
export type GameStatus = "draft" | "open" | "confirmed";

/** ゲームの形式（一覧は GAME_FORMATS） */
export type GameFormat = (typeof GAME_FORMATS)[number];

/** 結果入力形式の枠。userIds の人に points が入る */
export interface GameSlotDto {
  slotId: string;
  name: string;
  points: number;
  userIds: string[];
}

/** クイズ・ドボン・多数決の選択肢。クイズは選んだ人に points が入る。ドボンは 0 点の選択肢が外れ。多数決は points を使わない（0） */
export interface GameChoiceDto {
  choiceId: string;
  text: string;
  points: number;
  /** 画像の ID。更新で同じ画像のままにするときはこれを送る */
  imageId?: string;
  /** 画像の URL（署名付き）。画像が無ければ無い */
  imageUrl?: string;
  /** この選択肢を選んだ人数（管理画面のみ） */
  answerCount: number;
}

/** 数値予想の点数の範囲（from 位〜to 位の人に points） */
export interface GameRankDto {
  from: number;
  to: number;
  points: number;
}

/** 管理画面に返すゲーム */
export interface GameDto {
  gameId: string;
  /** 入っているラウンド。無ければ 1 問だけで開始・終了する */
  roundId?: string;
  format: GameFormat;
  name: string;
  /** 説明（ルールなど。クイズなら問題文。改行可、空でもよい） */
  description: string;
  /** 問題（ゲーム本体）の画像の ID。更新で同じ画像のままにするときはこれを送る */
  imageId?: string;
  /** 問題の画像の URL（署名付き）。画像が無ければ無い */
  imageUrl?: string;
  /** 答え（ゲームが終わった後に参加者に出す文章。#481）。無ければ空 */
  answerText: string;
  /** 答えの画像の ID。更新で同じ画像のままにするときはこれを送る */
  answerImageId?: string;
  /** 答えの画像の URL（署名付き）。画像が無ければ無い */
  answerImageUrl?: string;
  status: GameStatus;
  /** 結果入力形式の枠（クイズ形式では空） */
  slots: GameSlotDto[];
  /** クイズ・ドボン・多数決の選択肢（ほかの形式では空） */
  choices: GameChoiceDto[];
  /** 数値予想・投票・合言葉の点数の範囲（ほかの形式では空） */
  ranks: GameRankDto[];
  /** 数値予想の正解の数。まだ決めていなければ無い */
  correctNumber?: number;
  /** 数値予想で、正解を超えた答えをアウト（順位なし・0 点）にするか */
  overIsOut: boolean;
  /** 投票で、投票した人に入る点数（0 なら入らない） */
  voterPoints: number;
  /** 多数決で、票の最も多い選択肢を選んだ人に入る点数（0 なら入らない） */
  majorityPoints: number;
  /** 多数決で、票の最も少ない選択肢を選んだ人に入る点数（0 なら入らない） */
  minorityPoints: number;
  /** 代表チャレンジで、正解のとき回答者に入る点数（0 なら入らない） */
  responderPoints: number;
  /** 代表チャレンジで、不正解のとき観客の全員に入る点数（0 なら入らない） */
  audiencePoints: number;
  /**
   * 代表チャレンジで、何もしなくても全員を観客にするか（#457）。オンなら、判定したときに登録済みの全員（回答者を除く）を観客にする。
   * オフなら「観客として参加」を押した人だけ。ほかの形式では true
   */
  audienceAll: boolean;
  /** 代表チャレンジで、幹事が承認した回答者。承認するまで無い（下書きに戻すと消える） */
  responderId?: string;
  /** 代表チャレンジの判定。終了するまで無い */
  verdict?: ChallengeVerdict;
  /** 合言葉（管理画面だけ） */
  keyword?: string;
  /** 合言葉の別の正解（管理画面だけ。無ければ空） */
  keywordAliases: string[];
  /** 合言葉で、1 人が答えられる回数（正解を送った回も数える）。無ければ何度でも */
  keywordMaxAttempts?: number;
  /** 抽選で、確定したときに決めた順番（userId の並び。確定するまでは無い） */
  drawOrder?: string[];
  /**
   * 答えた人数（ポイントと同じ数え方: 確定したゲームでは確定より後に届いた答えを除き、合言葉は今の合言葉に合う人、
   * 確定した抽選は抽選に入った人だけ）
   */
  answerCount: number;
  /** 保存されている答えの数（数えない答えも含む。回答者の一覧を開けるか、削除で答えも消えるかの判断に使う） */
  storedAnswerCount: number;
  createdAt: string;
  /** 最後に開催した時刻 */
  openedAt?: string;
  /** 最後に変えた時刻（名前・説明・枠・選択肢・人・状態）。更新のときに baseUpdatedAt として送り返す */
  updatedAt: string;
  /** 確定した時刻（推移ではこの時刻にポイントが入る）。下書き・開催中には無い */
  confirmedAt?: string;
}

/**
 * 参加者に返す開催中のゲーム。何をしたら何点か（選択肢・枠・順位の範囲の点数、投票した人の点数）と、
 * 正解（数値予想の正解の数・合言葉）、誰がどの枠に入ったかは返さない
 */
export interface CurrentGameDto {
  gameId: string;
  format: GameFormat;
  name: string;
  description: string;
  /** 問題の画像の URL（署名付き） */
  imageUrl?: string;
  /** クイズ・ドボン・多数決の選択肢（画像があれば、その URL）。点数は返さない */
  choices: { choiceId: string; text: string; imageUrl?: string }[];
  /** 開始した時刻。下書きに戻して開始し直したとき、画面が前の入力を残さないために使う（#452） */
  openedAt?: string;
  /** クイズ・多数決で自分が選んでいる選択肢 */
  myChoiceId?: string;
  /** ドボンで自分が選んでいる選択肢（選択肢の順） */
  myChoiceIds?: string[];
  /** 数値予想で自分が答えている数 */
  myValue?: number;
  /** 投票で自分が選んでいる人（表示名は候補の一覧から引く） */
  myTargetUserId?: string;
  /** 合言葉で、自分が正解したか（合言葉そのものは返さない） */
  myKeywordCorrect?: boolean;
  /**
   * 合言葉で、自分があと何回答えられるか（回数が決まっているときだけ。正解した後も返す）。
   * 0 で正解していなければ、回数を使い切った（はずれ）
   */
  myKeywordAttemptsLeft?: number;
  /** 抽選で、自分が参加したか */
  myEntry?: boolean;
  /**
   * 代表チャレンジで、自分の参加のしかた。参加していなければ無い。
   * 回答者が決まった後は、選ばれなかった希望者も観客（audience）になる。
   * 何もしなくても全員を観客にするゲーム（audienceAll）では、回答者が決まった後は回答者以外の全員が観客になる
   */
  myRole?: Exclude<ChallengeRole, "none">;
  /** 代表チャレンジで、何もしなくても全員を観客にするか（#457）。オンなら「観客として参加」を出さない */
  audienceAll?: boolean;
  /** 代表チャレンジで、承認された回答者。決まるまでは無く、その間は問題文と画像も返さない（#427） */
  responder?: { displayName: string; me: boolean };
}

/** 投票で選べる人 */
export interface GameCandidateDto {
  userId: string;
  displayName: string;
}

/** 投票で選べる人の一覧（自分と、紐づけを解除した人は含めない） */
export interface GameCandidatesResponse {
  candidates: GameCandidateDto[];
}

/**
 * イベントの終了と、ホームでの順位・景品の発表の状態（#435）。参加者の画面が、開いたままでも発表に気づくためのもの。
 * 順位・景品そのものは含めない。終了していなければ空
 */
export interface EventAnnouncement {
  endedAt?: string;
  homeRankVisible?: boolean;
  homePrizeVisible?: boolean;
  /** 結果発表の演出（#460）。終了した後に切り替えても、開いたままの画面が気づけるように入れる */
  homeRaceVisible?: boolean;
}

export interface CurrentGameResponse {
  /** 開催中のゲーム（ラウンドなら 1 問目）。無ければ null */
  game: CurrentGameDto | null;
  /** 開催中のゲームすべて（ラウンドなら出す順。1 問だけのときは 1 つ） */
  games: CurrentGameDto[];
  /** 開催中のラウンド（1 問だけを開始しているときは無い） */
  round?: { roundId: string; name: string };
  /** 開催中のラウンドに制限時間があれば、その時刻（#380。1 問ずつ出すラウンドでは、今の問題が終わる時刻。#421） */
  endsAt?: string;
  /**
   * 1 問ずつ出すラウンドで、時間になって答えを出している間（出している問題が無い間）だけ、次の問題を出す時刻（#482）。
   * 画面はこの時刻まで、終わった問題の答え（/api/game/reveals）と残り時間を出す
   */
  revealEndsAt?: string;
  /** 発表の状態。開催中のゲームがある間は付けない（読み込みを増やさないため） */
  event?: EventAnnouncement;
}

/** ラウンド（複数のゲームをまとめて開始・終了する単位） */
export interface RoundDto {
  roundId: string;
  name: string;
  /** 出し方（まとめて出す／1 問ずつ出す） */
  mode: RoundMode;
  /** 入っているゲーム（参加者に出す順） */
  gameIds: string[];
  status: GameStatus;
  /** 制限時間（秒）。1 問ずつ出すなら 1 問ごと（#421）、まとめて出すなら開始から。無ければ自動では終了しない（#380） */
  timeLimitSeconds?: number;
  /** 開始中で制限時間があれば、制限時間になる時刻（1 問ずつ出すなら、今の問題が終わる時刻） */
  endsAt?: string;
  /** 1 問ずつ出すラウンドで、時間になった後に答えを出す時間（秒。#482）。無ければ、すぐ次の問題へ */
  revealSeconds?: number;
  /** 開始中で答えを出す時間があれば、答えを出し終えて次の問題を出す時刻（endsAt + revealSeconds。最後の問題では使わない） */
  revealEndsAt?: string;
  openedAt?: string;
  confirmedAt?: string;
  createdAt: string;
  updatedAt: string;
}

export interface RoundsResponse {
  rounds: RoundDto[];
}

export interface RoundResponse {
  round: RoundDto;
}

/** 答えたときの応答。合言葉では、送った言葉が正解だったかも返す */
export interface GameAnswerResponse {
  /** 答えたゲーム（自分の答えを入れたもの） */
  game: CurrentGameDto;
  correct?: boolean;
}

export interface GamesResponse {
  games: GameDto[];
}

export interface GameResponse {
  game: GameDto;
}

export interface GameAnswerDto {
  userId: string;
  displayName?: string;
  /** クイズ・多数決で選んだ選択肢 */
  choiceId?: string;
  /** ドボンで選んだ選択肢 */
  choiceIds?: string[];
  /** 数値予想で答えた数 */
  value?: number;
  /** 投票で選んだ人と、その表示名 */
  targetUserId?: string;
  targetDisplayName?: string;
  /** 合言葉で正解した言葉（正解したときだけ保存する） */
  text?: string;
  /** 抽選に参加した */
  entry?: boolean;
  /** 代表チャレンジの参加のしかた（押したもの。none は取り消した人） */
  role?: ChallengeRole;
  answeredAt: string;
}

/** クイズ・数値予想・投票のゲームと、答えた人の一覧（管理画面） */
export interface GameAnswersResponse {
  game: GameDto;
  answers: GameAnswerDto[];
  /**
   * 代表チャレンジで、回答者が決まった後の観客の人数（回答者を除く。ほかの形式と、回答者が決まる前は無い）。
   * 全員を観客にするゲームでは、判定した後は保存した一覧の人数、判定する前は今の登録者の人数（#457）
   */
  audienceCount?: number;
}

/** 参加者に見せる、自分に点数が入ったゲーム（結果入力なら入った枠、クイズなら選んだ答え） */
/** 参加者に見せる、終了したゲームの結果（点数は見せない） */
export interface GameResultDto {
  gameId: string;
  name: string;
  format: GameFormat;
  confirmedAt: string;
  /** イベントを終了した後に終了したゲーム（ポイントには数えていない） */
  uncounted?: boolean;
  /** 正解（クイズは点数がいちばん高い選択肢、ドボンは当たり（点数が 1 以上の選択肢）、多数決は多数派・少数派の選択肢か「引き分け」、数値予想は正解の数、合言葉は合言葉）。正解の無い形式には無い */
  correct?: string;
  /** 自分が答えた（抽選は参加した、合言葉は正解した）か */
  answered: boolean;
  /** 自分の答え（クイズ・ドボン・多数決は選んだ選択肢、数値予想は答えた数、投票は投票した人、合言葉は正解した言葉） */
  myAnswer?: string;
  /** クイズで、自分の答えが正解だったか */
  myCorrect?: boolean;
  /** 代表チャレンジの回答者と、正解したか */
  responder?: { displayName: string; correct: boolean };
  /** 代表チャレンジで、自分が回答者だったか観客だったか（参加していなければ無い） */
  myRole?: Exclude<ChallengeRole, "none">;
  /** 自分の結果（例: 3 位（予想 42）、2 番目に正解、1 等に当選、優勝、当たり 3 個、ドボン）。入らなかったときは無い */
  myResult?: string;
  /** 結果（入った人。結果入力は枠ごと、投票・合言葉・抽選は点数が入った順位ごと。数値予想は無い（#474）。クイズ・代表チャレンジは無い） */
  winners: { label: string; names: string[] }[];
  /** 数値予想で、数えた全員の答えた数（小さい順。誰の答えかは返さない。#469） */
  numberValues?: number[];
  /** 多数決で、選択肢ごとの人数（選択肢の順）と、自分が選んだか（誰が選んだかは返さない。#469） */
  choiceCounts?: { text: string; count: number; mine?: true }[];
  /** 幹事が入れた答えの文章と画像の URL（#481）。入れていなければ無い */
  answerText?: string;
  answerImageUrl?: string;
}

/** 終わったゲームの答え（#481）。幹事が答えの文章か画像を入れたゲームと、多数決（#487） */
export interface GameRevealDto {
  gameId: string;
  name: string;
  answerText?: string;
  answerImageUrl?: string;
  /** 多数決の結果（「多数派: 犬派 / 少数派: 猫派」か「引き分け」。#487） */
  majorityResult?: string;
  /** 多数決で、選択肢ごとの人数（選択肢の順）と、自分が選んだか（誰が選んだかは返さない。#487） */
  choiceCounts?: { text: string; count: number; mine?: true }[];
}

/**
 * 参加者のゲームの画面で、ゲームが終わった後に出す答え（#481）。いちばん最近終わったラウンド（または 1 問だけのゲーム）の、
 * 答えを入れたゲームだけを、出した順に返す。終わっていないゲームの答えは返さない
 */
export interface GameRevealsResponse {
  /** 終わったラウンド（1 問だけのゲームなら無い） */
  round?: { roundId: string; name: string };
  reveals: GameRevealDto[];
}

/** 参加者に見せる、終了したラウンドの結果。中のゲームは、出した順（ラウンドに入れた順） */
export interface RoundResultDto {
  roundId: string;
  name: string;
  confirmedAt: string;
  games: GameResultDto[];
}

/** 参加者に見せるゲームの結果。終了したラウンドだけを、終了した順に返す（ラウンドに入っていないゲームは返さない） */
export interface GameResultsResponse {
  rounds: RoundResultDto[];
}

export interface GameAwardDto {
  gameName: string;
  /** 結果入力なら枠の名前、クイズなら選んだ選択肢、ドボンなら「当たり N 個」か「ドボン」、多数決なら多数派・少数派と選んだ選択肢（例: 多数派（犬派））、数値予想なら順位と答えた数（例: 3 位（予想 42））、投票なら順位と票数（例: 1 位（5 票））か「投票」、合言葉なら正解した順（例: 3 番目に正解）、抽選なら当たった範囲（例: 2〜5 等に当選）、代表チャレンジなら「回答者（正解）」か「観客（回答者が不正解）」 */
  slotName: string;
  points: number;
}
