import { randomBytes, randomInt } from "node:crypto";
import {
  type AdminPrizeDto,
  DEVICE_ACCOUNTS_MAX,
  formatDisplayName,
  hasGameAnswers,
  type PhotoDto,
  type PrizeDto,
  prizePositions,
  type RandomInt,
  type RankingResponse,
  type Settings,
} from "@partally/shared";
import type { Context } from "hono";
import { deleteCookie, getCookie, setCookie } from "hono/cookie";
import { ulid } from "ulid";
import type { AdminMailLogin } from "../admin-mail-login.js";
import { currentAnswers } from "../current-answers.js";
import { toParticipantUserDto, toUserDto, type VisiblePhoto } from "../dto.js";
import { type Env, fail } from "../http.js";
import { type PhotoStorage, photoPath, prizeImagePath } from "../photo-storage.js";
import type {
  EventEndRecord,
  FavoriteRecord,
  GameRecord,
  PhotoRecord,
  PrizeRecord,
  Repository,
  RoundRecord,
  UserRecord,
} from "../repository.js";
import { type RoundTimerInput, roundTimerInput } from "../round-timer.js";
import {
  buildRanking,
  GAME_SCORING,
  type GameStats,
  type GameWithAnswers,
  gameStatsByUser,
  NO_GAME_STATS,
  withAnswers,
} from "../scoring.js";
import {
  ADMIN_SESSION_MAX_AGE,
  type AdminSession,
  adminSessionKey,
  type DeviceAccounts,
  hashSecretId,
  isSecretId,
  sign,
  USER_SESSION_MAX_AGE,
  type UserSession,
  verify,
} from "../session.js";
import { waitToSettle } from "../settle.js";
import type { UrlSigner } from "../url-signer.js";

/** 発表する順位の計算の結果。userIds は計算のときに登録されていた人。ranking は推移の再生にも使う（#460） */
interface Standings {
  userIds: Set<string>;
  positions: Map<string, number>;
  ranking: RankingResponse;
}

export interface AppDeps {
  repo: Repository;
  storage: PhotoStorage;
  signer: UrlSigner;
  sessionSecret: string;
  adminPassword: string;
  /** 管理者のメールのパスコードでのログイン（#502）。渡さなければ、パスワードだけで入る */
  mailLogin?: AdminMailLogin | undefined;
  /** ローカル開発（http）では false にする */
  secureCookies: boolean;
  /**
   * CloudFront が API へのリクエストに付ける秘密の値（X-Origin-Verify ヘッダ）。渡すと、合わないリクエストを 403 で断る
   * （API Gateway の元の URL に直接送られたものを受けない）。ローカル開発とテストでは渡さない
   */
  originVerifySecret?: string;
  /**
   * 管理者が、暗証番号なしでその参加者として画面を開けるようにする（デバッグ用。#438）。
   * 参加者本人の操作ができてしまうので、develop とローカルだけで true にする。渡さなければ使えない
   */
  openAsParticipant?: boolean;
  now?: () => Date;
  randomInt?: RandomInt;
  newId?: () => string;
  newToken?: () => string;
  /** 結果整合の読み取りを待つ間（抽選の確定で、参加者を読み直す前に待つ）。テストでは待たない */
  settle?: () => Promise<void>;
  /**
   * 制限時間のあるラウンドの見張りを始める（#443）。渡さなければ見張らず、画面からの確認だけで進む。
   * 失敗しても、ラウンドの操作は成功させる
   */
  startRoundTimer?: (input: RoundTimerInput) => Promise<void>;
}

export const USER_COOKIE = "session";
/** この端末で覚えている参加者（切り替えの一覧。子どもの分を親の端末で操作するときなど） */
export const ACCOUNTS_COOKIE = "accounts";
export const ADMIN_COOKIE = "admin_session";
/** API のパスの先頭（app.ts の basePath）。管理者の Cookie のパスもここから作る */
export const API_BASE_PATH = "/api";
export const ADMIN_COOKIE_PATH = `${API_BASE_PATH}/admin`;
/** ログインの前に呼ぶ管理者の API */
const ADMIN_PUBLIC_PATHS = new Set(
  ["/login", "/login/code", "/login/verify", "/logout"].map((path) => `${ADMIN_COOKIE_PATH}${path}`),
);
const PHOTO_COOKIE_PATH = "/photos/approved/";
/** 公開済み写真を見るための CloudFront 署名付き Cookie の有効期間 */
const PHOTO_COOKIE_TTL_MS = 12 * 60 * 60 * 1000;
/** 検閲待ち写真・管理画面の署名付き URL の有効期間。画面は一覧の取り直しで URL を更新する */
const SIGNED_URL_TTL_MS = 60 * 60 * 1000;
/** ランキングで公開中の写真をまとめて読むときの 1 回の件数 */
const RANKING_PHOTO_PAGE_SIZE = 100;
/** ランキングで写真ごとのお気に入りを同時に読む数 */
const RANKING_FAVORITE_CONCURRENCY = 10;
/** 参加者のログインを止めているかを覚えておく間（#490）。止めてから、ほかの Lambda に効くまで最大この間かかる */
const LOGIN_CLOSED_CACHE_MS = 10_000;
/** ホームの発表の順位を使い回す時間（#435） */
const STANDING_CACHE_MS = 10_000;

/** API の処理の間で共有する依存と部品 */
export function createContext(deps: AppDeps) {
  const {
    repo,
    storage,
    signer,
    sessionSecret,
    adminPassword,
    secureCookies,
    now = () => new Date(),
    randomInt: rand = (max) => randomInt(max),
    newId = () => ulid(),
    newToken = () => randomBytes(16).toString("base64url"),
    settle = waitToSettle,
  } = deps;
  /** 管理者の Cookie はパスワードから作った鍵で署名する（パスワードを変えると無効になる） */
  const adminKey = adminSessionKey(sessionSecret, adminPassword);
  const nowSeconds = () => Math.floor(now().getTime() / 1000);

  /** この端末で覚えている参加者（署名と期限だけを確かめる。ユーザの状態は呼ぶ側で確かめる） */
  const deviceAccountsOf = (c: Context): DeviceAccounts["acc"] => {
    const accounts = verify<DeviceAccounts>(
      getCookie(c, ACCOUNTS_COOKIE),
      sessionSecret,
      USER_SESSION_MAX_AGE,
      nowSeconds(),
    );
    return Array.isArray(accounts?.acc) ? accounts.acc : [];
  };

  const setDeviceAccounts = (c: Context, acc: DeviceAccounts["acc"]) => {
    if (acc.length === 0) {
      deleteCookie(c, ACCOUNTS_COOKIE, { path: "/", secure: secureCookies });
      return;
    }
    const accounts: DeviceAccounts = { acc: acc.slice(0, DEVICE_ACCOUNTS_MAX), iat: nowSeconds() };
    setCookie(c, ACCOUNTS_COOKIE, sign(accounts, sessionSecret), {
      httpOnly: true,
      secure: secureCookies,
      sameSite: "Lax",
      path: "/",
      maxAge: USER_SESSION_MAX_AGE,
    });
  };

  /**
   * この参加者でログインし、端末の参加者の一覧のいちばん前に置く（上限を超えたら古い人から外す）。
   * 一覧を使う前からログインしていた人（今のセッション）も一覧に入れる。
   * base を渡すと、リクエストの Cookie ではなくそれを元の一覧にする（ログアウトで今の人を外したとき）
   */
  const setUserSession = (c: Context, user: UserRecord & { token: string }, base?: DeviceAccounts["acc"]) => {
    const previous = base ? undefined : userSessionOf(c);
    const session: UserSession = { uid: user.userId, tok: user.token, iat: nowSeconds() };
    setCookie(c, USER_COOKIE, sign(session, sessionSecret), {
      httpOnly: true,
      secure: secureCookies,
      sameSite: "Lax",
      path: "/",
      maxAge: USER_SESSION_MAX_AGE,
    });
    const others = base ?? [...(previous ? [{ uid: previous.uid, tok: previous.tok }] : []), ...deviceAccountsOf(c)];
    const acc = [{ uid: user.userId, tok: user.token }];
    for (const a of others) if (!acc.some((x) => x.uid === a.uid)) acc.push(a);
    setDeviceAccounts(c, acc);
    setPhotoCookies(c);
  };

  /** この端末で覚えている参加者のうち、今も参加中（紐づけが変わっていない）の人。覚えていなければ undefined */
  const deviceUser = async (c: Context, userId: string): Promise<(UserRecord & { token: string }) | undefined> => {
    const account = deviceAccountsOf(c).find((a) => a.uid === userId);
    const user = account && (await repo.getUser(userId));
    if (!account || user?.status !== "active" || user.token !== account.tok) return undefined;
    return { ...user, token: user.token };
  };

  const setPhotoCookies = (c: Context) => {
    const cookies = signer.approvedCookies(new Date(now().getTime() + PHOTO_COOKIE_TTL_MS));
    for (const [name, value] of Object.entries(cookies)) {
      setCookie(c, name, value, {
        httpOnly: true,
        secure: secureCookies,
        sameSite: "Lax",
        path: PHOTO_COOKIE_PATH,
        maxAge: PHOTO_COOKIE_TTL_MS / 1000,
      });
    }
  };

  /**
   * 公開済み写真は Cookie で、検閲待ち（と signAll 指定時はすべて）は署名付き URL で見せる。
   * favorites を渡すと、その中にある写真に favorited を付ける（参加者の一覧用）
   */
  const toPhotoDto = (
    photo: VisiblePhoto,
    users: Map<string, UserRecord>,
    options: { signAll?: boolean; favorites?: Set<string>; hideCounts?: boolean } = {},
  ): PhotoDto => {
    const { signAll = false, favorites, hideCounts = false } = options;
    const uploader = users.get(photo.uploaderId);
    const dto: PhotoDto = {
      photoId: photo.photoId,
      uploaderId: photo.uploaderId,
      uploaderName: uploader ? formatDisplayName(uploader.epithet, uploader.name) : undefined,
      status: photo.status,
      favoriteCount: hideCounts ? undefined : photo.favoriteCount,
      favorited: favorites ? favorites.has(photo.photoId) : undefined,
      createdAt: photo.createdAt,
      reviewedAt: photo.reviewedAt,
    };
    if (photo.status === "rejected") return dto;
    const area = photo.status === "approved" ? "approved" : "pending";
    const expiresAt = new Date(now().getTime() + SIGNED_URL_TTL_MS);
    const url = (kind: "thumb" | "full") =>
      area === "approved" && !signAll
        ? photoPath(area, photo.photoId, kind)
        : signer.signPath(photoPath(area, photo.photoId, kind), expiresAt);
    return { ...dto, thumbUrl: url("thumb"), fullUrl: url("full") };
  };

  /**
   * 景品・ゲームの画像は管理画面でも参加者の画面でも署名付き URL で渡す。期限を 1 時間ごとの区切りにそろえ、
   * 同じ時間帯は同じ URL にして、ブラウザが持っている画像を確かめるだけで使えるようにする（期限までは 1〜2 時間残る）
   */
  const imageUrls = new Map<string, string>();
  const imageUrlOf = (imageId: string | undefined): string | undefined => {
    if (!imageId) return undefined;
    const expiresAt = (Math.floor(now().getTime() / SIGNED_URL_TTL_MS) + 2) * SIGNED_URL_TTL_MS;
    // 参加者のゲームの画面は数秒ごとに読み直すので、同じ期限の URL は作り直さない（署名の計算を減らす）
    const key = `${imageId}@${expiresAt}`;
    let url = imageUrls.get(key);
    if (!url) {
      if (imageUrls.size > 1000) imageUrls.clear();
      url = signer.signPath(prizeImagePath(imageId), new Date(expiresAt));
      imageUrls.set(key, url);
    }
    return url;
  };

  const toPrizeDto = (prize: PrizeRecord): PrizeDto => ({
    prizeId: prize.prizeId,
    name: prize.name,
    description: prize.description,
    quantity: prize.quantity,
    positions: prize.positions,
    imageId: prize.imageId,
    imageUrl: imageUrlOf(prize.imageId),
    createdAt: prize.createdAt,
  });
  /** 幹事に返す景品（参加者向けの形に幹事メモを足す）。参加者向けの応答には toPrizeDto を使い、幹事メモを出さない */
  const toAdminPrizeDto = (prize: PrizeRecord): AdminPrizeDto => ({
    ...toPrizeDto(prize),
    ...(prize.adminNote ? { adminNote: prize.adminNote } : {}),
  });

  /** 一覧に出てくるアップロード者だけを取得する */
  const uploadersOf = async (photos: PhotoRecord[]) =>
    new Map((await repo.getUsers(photos.map((p) => p.uploaderId))).map((u) => [u.userId, u]));

  /**
   * 1 人分のゲームの点数。ふだんは自分の答えだけを読み、順位が他の人の答えで決まる形式（GAME_SCORING の
   * readsAllAnswers）の確定済みのものだけ全員の答えを読む
   */
  const scoresOf = async (userId: string, end?: EventEndRecord): Promise<GameStats> => {
    const [games, mine] = await Promise.all([repo.listGames(), repo.listGameAnswersByUser(userId)]);
    const answered = new Set(mine.map((a) => a.gameId));
    const needsAll = (game: GameRecord) => {
      const reads = GAME_SCORING[game.format].readsAllAnswers;
      return game.status === "confirmed" && (reads === "always" || (reads === "answered" && answered.has(game.gameId)));
    };
    const entries = await Promise.all(
      withAnswers(games, mine).map(async (entry) =>
        needsAll(entry.game)
          ? {
              game: entry.game,
              answers: currentAnswers(entry.game, await repo.listGameAnswersByGame(entry.game.gameId)),
            }
          : entry,
      ),
    );
    return gameStatsByUser(entries, end?.endedAt).get(userId) ?? NO_GAME_STATS;
  };

  /** 全ゲームと、クイズ・数値予想・投票の答え（ゲームは数十程度の想定なので、ゲームごとに並行して読む） */
  const gamesWithAnswers = async (): Promise<GameWithAnswers[]> => {
    const games = await repo.listGames();
    const answers = await Promise.all(
      games.map((g) => (hasGameAnswers(g) ? repo.listGameAnswersByGame(g.gameId) : Promise.resolve([]))),
    );
    return games.map((game, i) => ({ game, answers: currentAnswers(game, answers[i]!) }));
  };

  const listAllApprovedPhotos = async () => {
    const photos: PhotoRecord[] = [];
    let cursor: string | undefined;
    do {
      const page = await repo.listPhotosByStatus("approved", RANKING_PHOTO_PAGE_SIZE, cursor);
      photos.push(...page.items);
      cursor = page.cursor;
    } while (cursor);
    return photos;
  };

  /** 全員分のゲームの点数（管理画面のユーザ一覧用） */
  const scoresOfAll = async (end?: EventEndRecord) => {
    const stats = gameStatsByUser(await gamesWithAnswers(), end?.endedAt);
    return (userId: string) => stats.get(userId) ?? NO_GAME_STATS;
  };

  /** ユーザ情報を、設定とゲームの成績を添えて参加者向けに返す（イベントを終了した後は、終了した時点のポイント） */
  const participantUser = async (user: UserRecord, settings?: Settings) => {
    const end = await repo.getEventEnd();
    const [resolved, scores] = await Promise.all([settings ?? repo.getSettings(), scoresOf(user.userId, end)]);
    return toParticipantUserDto(user, resolved, scores, end);
  };

  const adminUser = async (user: UserRecord) => {
    const end = await repo.getEventEnd();
    const [settings, scores] = await Promise.all([repo.getSettings(), scoresOf(user.userId, end)]);
    return toUserDto(user, settings, scores, end);
  };

  /** メールのパスコードでログインした管理者。期限切れと、削除された（登録し直された）人は undefined */
  const mailAdminOf = async (sessionId: string) => {
    const session = await repo.getAdminSession(hashSecretId(sessionId));
    // TTL での削除は遅れることがあるので、期限も確かめる
    if (!session || session.expiresAt <= nowSeconds()) return undefined;
    const admin = await repo.getAdmin(session.email);
    return admin?.adminId === session.adminId ? admin : undefined;
  };

  /** 管理者の API（/admin/*）の認証。ログイン・ログアウトだけは通す */
  const requireAdmin = async (c: Context<Env>, next: () => Promise<void>) => {
    if (ADMIN_PUBLIC_PATHS.has(c.req.path)) return next();
    const cookie = getCookie(c, ADMIN_COOKIE);
    if (isSecretId(cookie)) {
      const admin = await mailAdminOf(cookie);
      if (!admin) return fail(c, 401, "unauthorized");
      c.set("admin", admin);
      return next();
    }
    const session = verify<AdminSession>(cookie, adminKey, ADMIN_SESSION_MAX_AGE, nowSeconds());
    if (!session?.adm) return fail(c, 401, "unauthorized");
    await next();
  };

  /** 参加者のセッション Cookie（署名と期限だけを確かめる。ユーザの状態は呼ぶ側で確かめる） */
  const userSessionOf = (c: Context) =>
    verify<UserSession>(getCookie(c, USER_COOKIE), sessionSecret, USER_SESSION_MAX_AGE, nowSeconds());

  /** 止めているかを読んだ結果と、読んだ時刻（ミリ秒） */
  let loginClosedCache: { value: boolean; at: number } | undefined;
  /**
   * 幹事が参加者のログインを止めているか（#490）。止めている間は、参加者の操作とログインを 403 login_closed で断る
   * （Cookie は消さないので、止めるのをやめると元どおり使える）。参加者の画面が数秒ごとに呼ぶ API でも確かめるので、
   * 読み込みを増やさないよう、読んだ結果を少しの間だけ覚えておく（ほかの Lambda に効くまで、その分だけかかる）
   */
  const loginClosed = async () => {
    const at = now().getTime();
    if (loginClosedCache && at - loginClosedCache.at < LOGIN_CLOSED_CACHE_MS) return loginClosedCache.value;
    const value = (await repo.getSettings()).participantLoginClosed;
    loginClosedCache = { value, at };
    return value;
  };
  /** 設定を保存したら、覚えている結果を捨てる（この Lambda ではすぐに効かせる） */
  const forgetLoginClosed = () => {
    loginClosedCache = undefined;
  };

  const requireUser = async (c: Context<Env>, next: () => Promise<void>) => {
    const session = userSessionOf(c);
    // 設定は参加者と同時に読む（待ち時間を増やさないため。#490）
    const [user, closed] = await Promise.all([session && repo.getUser(session.uid), loginClosed()]);
    if (closed) return fail(c, 403, "login_closed");
    if (!session || user?.status !== "active" || user.token !== session.tok) {
      deleteCookie(c, USER_COOKIE, { path: "/", secure: secureCookies });
      return fail(c, 401, "unauthorized");
    }
    c.set("user", user);
    await next();
  };

  /** ランキングと推移を今のデータから組み立てる（管理画面と参加者の画面で共通）。from は管理画面の開始時刻（#400） */
  async function loadRanking(settings: Settings, from?: string) {
    const [users, photos, games, eventEnd] = await Promise.all([
      repo.listUsers(),
      listAllApprovedPhotos(),
      gamesWithAnswers(),
      repo.getEventEnd(),
    ]);
    // 選ばれていない写真は読まない
    const chosen = photos.filter((p) => p.favoriteCount > 0);
    const favorites: FavoriteRecord[] = [];
    for (let i = 0; i < chosen.length; i += RANKING_FAVORITE_CONCURRENCY) {
      const batch = chosen.slice(i, i + RANKING_FAVORITE_CONCURRENCY);
      for (const list of await Promise.all(batch.map((p) => repo.listFavoritesOfPhoto(p.photoId)))) {
        favorites.push(...list);
      }
    }
    return buildRanking({ users, settings, photos, favorites, games, eventEnd, now: now().toISOString(), from });
  }

  /** 使い回している発表の順位。key は計算に使った設定と終了の時刻 */
  let standings: { key: string; loadedAt: number; value: Promise<Standings> } | undefined;

  /**
   * ホームで発表する順位（userId → 景品の順位。対象外の人は無い）。発表すると参加者の画面が一斉に取りに来るが、
   * ランキングの計算は全員の写真・ゲームの答えを読むので重い（develop で 1 秒以上）。終了した後の順位はほとんど変わらないので、
   * 少しの間だけ使い回す（#435）。設定と終了の時刻が変わったとき・計算の後に登録した人のときは、計算し直す
   */
  async function loadStandings(settings: Settings, endedAt: string, userId: string): Promise<Standings> {
    const key = JSON.stringify([settings, endedAt]);
    const load = () => {
      const value = loadRanking(settings).then((ranking) => ({
        userIds: new Set(ranking.ranking.map((e) => e.userId)),
        positions: prizePositions(ranking.ranking),
        ranking,
      }));
      const entry = { key, loadedAt: now().getTime(), value };
      standings = entry;
      // 失敗は使い回さない（呼び出し元には、そのまま投げる）
      value.catch(() => {
        if (standings === entry) standings = undefined;
      });
      return value;
    };
    if (standings?.key !== key || now().getTime() - standings.loadedAt >= STANDING_CACHE_MS) {
      return await load();
    }
    const cached = await standings.value;
    return cached.userIds.has(userId) ? cached : await load();
  }

  /** 管理画面で何かを変えたら、使い回している順位を捨てる（紐づけの解除・対象外などで順位が変わるため） */
  const dropStandingsOnChange = async (c: Context<Env>, next: () => Promise<void>) => {
    await next();
    if (c.req.method !== "GET") standings = undefined;
  };

  /** 景品・ゲームの画像の受け口（署名付き POST）を作る */
  const createImageUpload = async (c: Context) => {
    const imageId = newId();
    return c.json({ imageId, upload: await storage.createPrizeImageUpload(imageId) });
  };

  /**
   * 景品・ゲームに新しく付ける画像（current に無いもの）を、受け口から配信する領域へ移す。
   * 1 つでも受け口に無ければ、移した分を消して 400 のレスポンスを返す
   */
  const attachImages = async (c: Context, imageIds: string[], current: string[] = []) => {
    const attached: string[] = [];
    for (const imageId of imageIds.filter((id) => !current.includes(id))) {
      if (!(await storage.attachPrizeImage(imageId))) {
        await removeImages(attached);
        return {
          response: fail(c, 400, "image_not_uploaded", "画像がアップロードされていないか、ほかで使われています"),
        };
      }
      attached.push(imageId);
    }
    return { attached };
  };

  /** 使わなくなった画像を消す。景品・ゲームは保存できているので、消せなくても失敗にはしない（残った画像は Reset で消える） */
  const removeImage = async (imageId: string) => {
    try {
      await storage.removePrizeImage(imageId);
    } catch (e) {
      console.error(`画像 ${imageId} の削除か、CloudFront のキャッシュの無効化に失敗しました`, e);
    }
  };

  /** 使わなくなった画像をまとめて消す（S3 の削除と CloudFront の無効化を、画像ごとに待たず並行して行う） */
  const removeImages = async (imageIds: readonly string[]) => {
    await Promise.all(imageIds.map(removeImage));
  };

  /** 開始中で制限時間のあるラウンドの見張りを始める。始められなければログに残す（画面からの確認で進む。#443） */
  const startRoundTimer = async (round: RoundRecord) => {
    const input = roundTimerInput(round);
    if (!input || !deps.startRoundTimer) return;
    try {
      await deps.startRoundTimer(input);
    } catch (e) {
      console.error(`ラウンド ${round.roundId} の制限時間の見張りを始められませんでした`, e);
    }
  };

  return {
    repo,
    storage,
    startRoundTimer,
    openAsParticipant: deps.openAsParticipant === true,
    sessionSecret,
    adminPassword,
    mailLogin: deps.mailLogin,
    adminKey,
    secureCookies,
    now,
    rand,
    newId,
    newToken,
    settle,
    nowSeconds,
    setUserSession,
    deviceAccountsOf,
    setDeviceAccounts,
    deviceUser,
    setPhotoCookies,
    toPhotoDto,
    imageUrlOf,
    toPrizeDto,
    toAdminPrizeDto,
    uploadersOf,
    gamesWithAnswers,
    scoresOfAll,
    participantUser,
    adminUser,
    loadRanking,
    loadStandings,
    dropStandingsOnChange,
    requireUser,
    loginClosed,
    forgetLoginClosed,
    userSessionOf,
    requireAdmin,
    removeImage,
    removeImages,
    createImageUpload,
    attachImages,
  };
}

export type AppContext = ReturnType<typeof createContext>;
