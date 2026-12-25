import type { ChallengeVerdict, GameStatus, PhotoStatus, Settings } from "@partally/shared";
import {
  type AdminChallengeRecord,
  type AdminLoginAttempt,
  type AdminRecord,
  type AdminRecoveryRecord,
  type AdminSessionRecord,
  byAdminOrder,
  type ChallengeJudgement,
  DEFAULT_SETTINGS,
  EpithetTakenError,
  type EventEndRecord,
  FavoriteLimitError,
  formatLabel,
  GameAlreadyOpenError,
  type GameAnswerExpectation,
  type GameAnswerRecord,
  type GameChanges,
  type GameRecord,
  InvalidCursorError,
  InvalidStateError,
  NotFoundError,
  type OpenState,
  type Page,
  type PhotoRecord,
  type PrizeRecord,
  type Repository,
  type RoundChanges,
  type RoundRecord,
  type RoundStep,
  type ScheduleItemChanges,
  type ScheduleItemRecord,
  type ScheduleLayoutChange,
  TokenNotAvailableError,
  type TokenRecord,
  type UserChanges,
  type UserRecord,
} from "./repository.js";

/** ローカル開発・テスト用。DynamoDB 実装と同じ条件チェックを再現する */
export class MemoryRepository implements Repository {
  private tokens = new Map<string, TokenRecord>();
  private users = new Map<string, UserRecord>();
  private epithets = new Map<string, string>();
  private photos = new Map<string, PhotoRecord>();
  /** 「選んだ人 → 写真」の組と選んだ時刻。キーは `${userId}#${photoId}` */
  private favorites = new Map<string, string>();
  private prizes = new Map<string, PrizeRecord>();
  private scheduleItems = new Map<string, ScheduleItemRecord>();
  private games = new Map<string, GameRecord>();
  private openState: OpenState | undefined;
  private rounds = new Map<string, RoundRecord>();
  /** キーは `${userId}#${gameId}` */
  private gameAnswers = new Map<string, GameAnswerRecord>();
  private settings: Settings = { ...DEFAULT_SETTINGS };
  /** 管理者のログインの試行回数。キーは `${window}#ALL` と `${window}#SRC#${source}` */
  private adminLoginAttempts = new Map<string, number>();
  private admins = new Map<string, AdminRecord>();
  private adminSessions = new Map<string, AdminSessionRecord>();
  private adminRecovery: AdminRecoveryRecord | undefined;
  private adminChallenges = new Map<string, AdminChallengeRecord>();
  /** 写真のアップロード枠の発行数。キーは `${userId}#${window}` */
  private uploadSlots = new Map<string, number>();
  private labelCounter = 0;

  async getToken(token: string) {
    return clone(this.tokens.get(token));
  }

  async getUser(userId: string) {
    return clone(this.users.get(userId));
  }

  async listTokens() {
    return [...this.tokens.values()].sort((a, b) => a.label.localeCompare(b.label)).map(clone);
  }

  async listUsers() {
    return [...this.users.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt)).map(clone);
  }

  async createTokens(tokens: string[], createdAt: string) {
    return tokens.map((token) => {
      const record: TokenRecord = {
        token,
        label: formatLabel(++this.labelCounter),
        status: "unbound",
        createdAt,
      };
      this.tokens.set(token, record);
      return clone(record);
    });
  }

  async registerUser(user: UserRecord & { token: string }) {
    const token = this.tokens.get(user.token);
    if (token?.status !== "unbound") throw new TokenNotAvailableError();
    if (this.epithets.has(user.epithet)) throw new EpithetTakenError();

    this.tokens.set(user.token, {
      ...token,
      status: "bound",
      userId: user.userId,
      boundAt: user.createdAt,
    });
    this.users.set(user.userId, { ...user });
    this.epithets.set(user.epithet, user.userId);
  }

  async updateUser(userId: string, changes: UserChanges, updatedAt: string) {
    const user = this.users.get(userId);
    if (!user) throw new NotFoundError();

    if (changes.epithet !== undefined && changes.epithet !== user.epithet) {
      if (this.epithets.has(changes.epithet)) throw new EpithetTakenError();
      this.epithets.delete(user.epithet);
      this.epithets.set(changes.epithet, userId);
    }
    const { excluded, ...rest } = changes;
    const updated: UserRecord = { ...user, ...definedOnly(rest), updatedAt };
    // 対象外でなくなったら項目ごと消す（DynamoDB と同じく、対象外のときだけ true を持つ）
    if (excluded === true) updated.excluded = true;
    else if (excluded === false) delete updated.excluded;
    this.users.set(userId, updated);
    return clone(updated);
  }

  async setUserPin(userId: string, pinHash: string, onlyIfUnset: boolean) {
    const user = this.users.get(userId);
    if (!user || (onlyIfUnset && (user.status !== "active" || user.pinHash))) return false;
    user.pinHash = pinHash;
    user.pinFailures = 0;
    return true;
  }

  async reservePinAttempt(userId: string, max: number) {
    const user = this.users.get(userId);
    if (!user || (user.pinFailures ?? 0) >= max) return false;
    user.pinFailures = (user.pinFailures ?? 0) + 1;
    return true;
  }

  async resetPinFailures(userId: string) {
    const user = this.users.get(userId);
    if (!user) throw new NotFoundError();
    user.pinFailures = 0;
    return clone(user);
  }

  async clearUserPin(userId: string) {
    const user = this.users.get(userId);
    if (!user) throw new NotFoundError();
    delete user.pinHash;
    delete user.pinFailures;
    return clone(user);
  }

  async reserveAdminLoginAttempt({ window, source, maxPerSource, maxTotal }: AdminLoginAttempt) {
    const total = `${window}#ALL`;
    const own = `${window}#SRC#${source}`;
    const count = (key: string) => this.adminLoginAttempts.get(key) ?? 0;
    if (count(own) >= maxPerSource || count(total) >= maxTotal) return false;
    this.adminLoginAttempts.set(own, count(own) + 1);
    this.adminLoginAttempts.set(total, count(total) + 1);
    return true;
  }

  async releaseAdminLoginAttempt(window: string, source: string, attempts: number) {
    this.adminLoginAttempts.delete(`${window}#SRC#${source}`);
    const total = this.adminLoginAttempts.get(`${window}#ALL`) ?? 0;
    if (total >= attempts) this.adminLoginAttempts.set(`${window}#ALL`, total - attempts);
  }

  async reserveUploadSlot(userId: string, window: string, max: number) {
    const key = `${userId}#${window}`;
    const count = this.uploadSlots.get(key) ?? 0;
    if (count >= max) return false;
    this.uploadSlots.set(key, count + 1);
    return true;
  }

  async clearAdminLoginAttempts() {
    const cleared = this.adminLoginAttempts.size;
    this.adminLoginAttempts.clear();
    return cleared;
  }

  async listAdmins() {
    return [...this.admins.values()].sort(byAdminOrder).map(clone);
  }

  async getAdmin(email: string) {
    return clone(this.admins.get(email));
  }

  async addAdmin(admin: AdminRecord) {
    if (this.admins.has(admin.email)) return false;
    this.admins.set(admin.email, clone(admin));
    return true;
  }

  async deleteAdmin(email: string, adminId: string) {
    const admin = this.admins.get(email);
    if (admin?.adminId !== adminId || admin.role === "primary") return false;
    return this.admins.delete(email);
  }

  async activateAdmin(email: string, adminId: string, at: string) {
    const admin = this.admins.get(email);
    if (admin?.adminId !== adminId) return false;
    this.admins.set(email, { ...admin, status: "active", activatedAt: at });
    return true;
  }

  async setPrimaryAdmin(email: string, adminId: string, at: string) {
    const current: AdminRecord = this.admins.get(email) ?? {
      adminId,
      email,
      role: "primary",
      status: "pending",
      createdAt: at,
    };
    const old = [...this.admins.values()].filter((a) => a.role === "primary" && a.email !== email).map((a) => a.email);
    this.admins.set(email, { ...current, role: "primary" });
    for (const e of old) this.admins.delete(e);
    return old;
  }

  async putAdminSession(id: string, session: AdminSessionRecord) {
    this.adminSessions.set(id, clone(session));
  }

  async getAdminSession(id: string) {
    return clone(this.adminSessions.get(id));
  }

  async deleteAdminSession(id: string) {
    this.adminSessions.delete(id);
  }

  async putAdminRecovery(recovery: AdminRecoveryRecord) {
    this.adminRecovery = clone(recovery);
  }

  async getAdminRecovery() {
    return clone(this.adminRecovery);
  }

  async takeAdminRecovery(codeHash: string) {
    if (this.adminRecovery?.codeHash !== codeHash) return false;
    this.adminRecovery = undefined;
    return true;
  }

  async putAdminChallenge(id: string, challenge: AdminChallengeRecord) {
    this.adminChallenges.set(id, clone(challenge));
  }

  async getAdminChallenge(id: string) {
    return clone(this.adminChallenges.get(id));
  }

  async takeAdminChallenge(id: string) {
    return this.adminChallenges.delete(id);
  }

  async unbindUser(userId: string, updatedAt: string) {
    const user = this.users.get(userId);
    if (user?.status !== "active" || !user.token) throw new NotFoundError();
    const token = this.tokens.get(user.token);
    if (!token || token.userId !== userId) throw new NotFoundError();

    this.tokens.set(token.token, {
      token: token.token,
      label: token.label,
      status: "unbound",
      createdAt: token.createdAt,
    });
    const { token: _removed, ...rest } = user;
    const updated: UserRecord = { ...rest, status: "unbound", updatedAt };
    this.users.set(userId, updated);
    return clone(updated);
  }

  async getUsers(userIds: string[]) {
    return [...new Set(userIds)].flatMap((id) => {
      const user = this.users.get(id);
      return user ? [clone(user)] : [];
    });
  }

  async getPhoto(photoId: string, _options?: { consistent?: boolean }) {
    return clone(this.photos.get(photoId));
  }

  async listPhotosByStatus(status: PhotoStatus, limit: number, cursor?: string): Promise<Page<PhotoRecord>> {
    const all = this.sortedPhotos().filter((p) => p.status === status);
    const start = cursor ? Number(cursor) : 0;
    if (!Number.isSafeInteger(start) || start < 0) throw new InvalidCursorError();
    const items = all.slice(start, start + limit);
    const next = start + limit;
    return { items: items.map(clone), cursor: next < all.length ? String(next) : undefined };
  }

  async listPhotosByUploader(uploaderId: string) {
    return this.sortedPhotos()
      .filter((p) => p.uploaderId === uploaderId)
      .map(clone);
  }

  async createPhoto(photo: PhotoRecord) {
    if (this.photos.has(photo.photoId)) return false;
    const user = this.users.get(photo.uploaderId);
    if (!user) throw new NotFoundError();
    this.photos.set(photo.photoId, { ...photo });
    user.uploadCount++;
    if (photo.status === "approved") user.approvedCount++;
    return true;
  }

  async approvePhoto(photoId: string, reviewedAt: string) {
    const photo = this.pendingPhoto(photoId);
    photo.status = "approved";
    photo.reviewedAt = reviewedAt;
    this.userOf(photo).approvedCount++;
    return clone(photo);
  }

  async rejectPhoto(photoId: string, reviewedAt: string) {
    const photo = this.pendingPhoto(photoId);
    photo.status = "rejected";
    photo.reviewedAt = reviewedAt;
    this.userOf(photo).uploadCount--;
    return clone(photo);
  }

  async deleteApprovedPhoto(photoId: string, deletedAt: string) {
    const photo = this.photos.get(photoId);
    if (!photo) throw new NotFoundError();
    if (photo.status !== "approved") throw new InvalidStateError();
    photo.status = "deleted";
    photo.reviewedAt = deletedAt;
    const user = this.userOf(photo);
    user.uploadCount--;
    user.approvedCount--;
    return clone(photo);
  }

  async addFavorite(userId: string, photo: PhotoRecord, limit: number, createdAt: string) {
    const key = `${userId}#${photo.photoId}`;
    if (this.favorites.has(key)) return;
    const chooser = this.users.get(userId);
    if (!chooser) throw new NotFoundError();
    if (chooser.favoritesGiven >= limit) throw new FavoriteLimitError();
    const stored = this.photos.get(photo.photoId);
    if (stored?.status !== "approved") throw new InvalidStateError();
    this.favorites.set(key, createdAt);
    chooser.favoritesGiven++;
    stored.favoriteCount++;
    this.userOf(stored).favoritesReceived++;
  }

  async removeFavorite(userId: string, photo: PhotoRecord) {
    const key = `${userId}#${photo.photoId}`;
    if (!this.favorites.delete(key)) return;
    const chooser = this.users.get(userId);
    if (chooser) chooser.favoritesGiven--;
    const stored = this.photos.get(photo.photoId);
    if (stored) {
      stored.favoriteCount--;
      this.userOf(stored).favoritesReceived--;
    }
  }

  async listFavoritePhotoIds(userId: string) {
    return [...this.favorites.keys()].filter((k) => k.startsWith(`${userId}#`)).map((k) => k.split("#")[1]!);
  }

  async listFavoritesOfPhoto(photoId: string) {
    return [...this.favorites]
      .filter(([k]) => k.endsWith(`#${photoId}`))
      .map(([k, createdAt]) => ({ userId: k.split("#")[0]!, photoId, createdAt }));
  }

  async clearFavorites(photoId: string) {
    const photo = this.photos.get(photoId);
    if (!photo) return;
    for (const { userId } of await this.listFavoritesOfPhoto(photoId)) await this.removeFavorite(userId, photo);
  }

  async createPrize(prize: PrizeRecord) {
    this.prizes.set(prize.prizeId, clone(prize));
  }

  async getPrize(prizeId: string) {
    return clone(this.prizes.get(prizeId));
  }

  async listPrizes() {
    return [...this.prizes.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.prizeId.localeCompare(b.prizeId))
      .map(clone);
  }

  async updatePrize(
    prizeId: string,
    changes: Pick<PrizeRecord, "name" | "description" | "adminNote" | "quantity" | "positions" | "imageId">,
    updatedAt: string,
  ) {
    const prize = this.prizes.get(prizeId);
    if (!prize) throw new NotFoundError();
    const updated: PrizeRecord = { ...prize, ...clone(changes), updatedAt };
    if (changes.imageId === undefined) delete updated.imageId;
    if (changes.description === undefined) delete updated.description;
    if (changes.adminNote === undefined) delete updated.adminNote;
    this.prizes.set(prizeId, updated);
    return clone(updated);
  }

  async deletePrize(prizeId: string) {
    if (!this.prizes.delete(prizeId)) throw new NotFoundError();
  }

  async createScheduleItem(item: ScheduleItemRecord) {
    this.scheduleItems.set(item.itemId, clone(item));
  }

  async getScheduleItem(itemId: string) {
    const item = this.scheduleItems.get(itemId);
    return item ? clone(item) : undefined;
  }

  async listScheduleItems() {
    return [...this.scheduleItems.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.itemId.localeCompare(b.itemId))
      .map(clone);
  }

  async updateScheduleItem(itemId: string, changes: ScheduleItemChanges, updatedAt: string) {
    const item = this.scheduleItems.get(itemId);
    if (!item) throw new NotFoundError();
    const { color, columnName, roundId, ...rest } = changes;
    Object.assign(item, clone(rest), { updatedAt });
    // 紐づけたラウンドも、省いたら今のまま、"" なら外す
    if (roundId === "") delete item.roundId;
    else if (roundId !== undefined) item.roundId = roundId;
    // 色は、省いたら今のまま、"" なら消す（標準に戻す）
    if (color === "") delete item.color;
    else if (color !== undefined) item.color = color;
    // 列の名前も、省いたら今のまま、"" なら消す
    if (columnName === "") delete item.columnName;
    else if (columnName !== undefined) item.columnName = columnName;
    return clone(item);
  }

  async setScheduleLayout(changes: ScheduleLayoutChange[]) {
    for (const { itemId, column, hidden, columnName } of changes) {
      const item = this.scheduleItems.get(itemId);
      if (!item) continue;
      if (column !== undefined) item.column = column;
      if (hidden !== undefined) item.hidden = hidden;
      if (columnName === "") delete item.columnName;
      else if (columnName !== undefined) item.columnName = columnName;
    }
  }

  async deleteScheduleItem(itemId: string) {
    if (!this.scheduleItems.delete(itemId)) throw new NotFoundError();
  }

  async createGame(game: GameRecord) {
    this.games.set(game.gameId, clone(game));
  }

  async getGame(gameId: string) {
    return clone(this.games.get(gameId));
  }

  async listGames() {
    return [...this.games.values()]
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.gameId.localeCompare(b.gameId))
      .map(clone);
  }

  async updateGame(gameId: string, changes: GameChanges, updatedAt: string, expectedUpdatedAt?: string) {
    const game = this.games.get(gameId);
    if (!game) throw new NotFoundError();
    if (expectedUpdatedAt !== undefined && game.updatedAt !== expectedUpdatedAt) throw new InvalidStateError();
    Object.assign(game, clone(changes), { updatedAt });
    return clone(game);
  }

  async changeGameStatus(
    gameId: string,
    from: GameStatus,
    to: GameStatus,
    at: string,
    drawOrder?: string[],
    judgement?: ChallengeJudgement,
  ) {
    const game = this.games.get(gameId);
    if (!game) throw new NotFoundError();
    if (game.status !== from || from === to) throw new InvalidStateError();
    if (judgement && game.responderId !== judgement.responderId) throw new InvalidStateError();
    if (to === "open" && this.openState !== undefined) throw new GameAlreadyOpenError();
    if (to === "open") this.openState = { gameIds: [gameId] };
    if (from === "open") this.openState = undefined;
    applyGameStatus(game, from, to, at, drawOrder);
    if (judgement) game.verdict = judgement.verdict;
    if (judgement?.audienceIds && game.audienceIds === undefined) game.audienceIds = [...judgement.audienceIds];
    return clone(game);
  }

  async setResponder(gameId: string, from: string | undefined, to: string | undefined, at: string) {
    const game = this.games.get(gameId);
    if (!game) throw new NotFoundError();
    if (game.status !== "open" || game.responderId !== from || game.verdict !== undefined)
      throw new InvalidStateError();
    if (to === undefined) delete game.responderId;
    else game.responderId = to;
    game.updatedAt = at;
    return clone(game);
  }

  async setVerdict(
    gameId: string,
    from: Pick<ChallengeJudgement, "responderId"> & { verdict: ChallengeVerdict | undefined },
    verdict: ChallengeVerdict,
    at: string,
    audienceIds?: string[],
  ) {
    const game = this.games.get(gameId);
    if (!game) throw new NotFoundError();
    const same = game.responderId === from.responderId && game.verdict === from.verdict;
    if (game.status === "draft" || !same) throw new InvalidStateError();
    Object.assign(game, { verdict, updatedAt: at });
    if (audienceIds && game.audienceIds === undefined) game.audienceIds = [...audienceIds];
    return clone(game);
  }

  async getOpenState() {
    return clone(this.openState);
  }

  async createRound(round: RoundRecord) {
    this.rounds.set(round.roundId, clone(round));
  }

  async getRound(roundId: string) {
    return clone(this.rounds.get(roundId));
  }

  async listRounds() {
    return [...this.rounds.values()]
      .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt))
      .map(clone);
  }

  async updateRound(roundId: string, changes: RoundChanges, updatedAt: string, options: { anyStatus?: boolean } = {}) {
    const round = this.rounds.get(roundId);
    if (!round) throw new NotFoundError();
    const draftOnly = (changes.gameIds !== undefined || changes.mode !== undefined) && !options.anyStatus;
    if (draftOnly && round.status !== "draft") throw new InvalidStateError();
    const { timeLimitSeconds, revealSeconds, ...rest } = changes;
    Object.assign(round, clone(rest), { updatedAt });
    if (timeLimitSeconds === null) delete round.timeLimitSeconds;
    else if (timeLimitSeconds !== undefined) round.timeLimitSeconds = timeLimitSeconds;
    if (revealSeconds === null) delete round.revealSeconds;
    else if (revealSeconds !== undefined) round.revealSeconds = revealSeconds;
    return clone(round);
  }

  async deleteRound(roundId: string) {
    const round = this.rounds.get(roundId);
    if (!round) throw new NotFoundError();
    if (round.status === "open") throw new InvalidStateError();
    this.rounds.delete(roundId);
  }

  async changeRoundStatus(
    round: RoundRecord,
    from: GameStatus,
    to: GameStatus,
    at: string,
    drawOrders: Record<string, string[]> = {},
  ) {
    const saved = this.rounds.get(round.roundId);
    if (!saved) throw new NotFoundError();
    const games = saved.gameIds.map((id) => this.games.get(id));
    if (saved.status !== from || from === to || games.some((g) => g?.status !== from)) throw new InvalidStateError();
    if (to === "open" && this.openState !== undefined) throw new GameAlreadyOpenError();
    if (to === "open") this.openState = { gameIds: [...saved.gameIds], roundId: saved.roundId };
    if (from === "open") this.openState = undefined;
    for (const game of games) applyGameStatus(game!, from, to, at, drawOrders[game!.gameId]);
    applyStatus(saved, from, to, at);
    return clone(saved);
  }

  async stepRound(round: RoundRecord, step: RoundStep, at: string) {
    const saved = this.rounds.get(round.roundId);
    if (!saved) throw new NotFoundError();
    if (JSON.stringify(saved.gameIds) !== JSON.stringify(round.gameIds)) throw new InvalidStateError();
    if (saved.questionOpenedAt !== round.questionOpenedAt) throw new InvalidStateError();
    if (step.round && (saved.status !== step.round.from || step.round.from === step.round.to)) {
      throw new InvalidStateError();
    }
    const games = step.games.map((s) => ({ s, game: this.games.get(s.gameId) }));
    if (games.some(({ s, game }) => game?.status !== s.from || s.from === s.to)) throw new InvalidStateError();
    const { marker } = step;
    if (marker.kind === "put") {
      if (this.openState !== undefined) throw new GameAlreadyOpenError();
    } else if (marker.kind === "keep") {
      // 印に触れない
    } else if (
      this.openState?.roundId !== round.roundId ||
      JSON.stringify(this.openState.gameIds) !== JSON.stringify(marker.expect)
    ) {
      throw new InvalidStateError();
    }
    if (marker.kind === "delete") this.openState = undefined;
    else if (marker.kind !== "keep") this.openState = { gameIds: [...marker.gameIds], roundId: round.roundId };
    for (const { s, game } of games) applyGameStatus(game!, s.from, s.to, at, s.drawOrder, step.confirmedAt);
    if (step.round) applyStatus(saved, step.round.from, step.round.to, at, undefined, step.confirmedAt);
    else saved.updatedAt = at;
    if (step.games.some((s) => s.to === "open")) saved.questionOpenedAt = at;
    return clone(saved);
  }

  async deleteGame(gameId: string) {
    const game = this.games.get(gameId);
    if (!game) throw new NotFoundError();
    if (game.status === "open") throw new InvalidStateError();
    this.games.delete(gameId);
    for (const [key, answer] of this.gameAnswers) if (answer.gameId === gameId) this.gameAnswers.delete(key);
  }

  async putGameAnswer(answer: GameAnswerRecord, expected?: GameAnswerExpectation) {
    const key = `${answer.userId}#${answer.gameId}`;
    const saved = this.gameAnswers.get(key);
    // 前に開催したときの答えの消し漏れは、無いものとして上書きする（#452）
    const stale =
      saved !== undefined &&
      expected?.answeredAt === undefined &&
      expected?.staleBefore !== undefined &&
      saved.answeredAt < expected.staleBefore;
    if (expected && !stale && saved?.answeredAt !== expected.answeredAt) throw new InvalidStateError();
    if (expected && saved && !stale && "missCount" in expected && saved.missCount !== expected.missCount) {
      throw new InvalidStateError();
    }
    this.gameAnswers.set(key, clone(answer));
  }

  async getGameAnswer(userId: string, gameId: string, _options?: { consistent?: boolean }) {
    return clone(this.gameAnswers.get(`${userId}#${gameId}`));
  }

  async listGameAnswersByUser(userId: string) {
    return [...this.gameAnswers.values()].filter((a) => a.userId === userId).map(clone);
  }

  async listGameAnswersByGame(gameId: string) {
    return [...this.gameAnswers.values()].filter((a) => a.gameId === gameId).map(clone);
  }

  async clearGameAnswers(gameId: string, before: string) {
    for (const [key, a] of this.gameAnswers) {
      if (a.gameId === gameId && a.answeredAt <= before) this.gameAnswers.delete(key);
    }
  }

  async getSettings() {
    return { ...this.settings };
  }

  async putSettings(settings: Settings) {
    this.settings = { ...settings };
  }

  private qrImageId: string | undefined;

  async getQrImageId() {
    return this.qrImageId;
  }

  async setQrImageId(imageId: string | undefined, _at: string) {
    this.qrImageId = imageId;
  }

  private scheduleLocked = false;

  async getScheduleLocked() {
    return this.scheduleLocked;
  }

  async setScheduleLocked(locked: boolean, _at: string) {
    this.scheduleLocked = locked;
  }

  private eventEnd: EventEndRecord | undefined;

  async getEventEnd() {
    return clone(this.eventEnd);
  }

  async putEventEnd(record: EventEndRecord) {
    if (this.eventEnd) throw new InvalidStateError();
    this.eventEnd = clone(record);
  }

  async deleteEventEnd() {
    this.eventEnd = undefined;
  }

  private sortedPhotos() {
    return [...this.photos.values()].sort(
      (a, b) => b.createdAt.localeCompare(a.createdAt) || b.photoId.localeCompare(a.photoId),
    );
  }

  private pendingPhoto(photoId: string) {
    const photo = this.photos.get(photoId);
    if (!photo) throw new NotFoundError();
    if (photo.status !== "pending") throw new InvalidStateError();
    return photo;
  }

  private userOf(photo: PhotoRecord) {
    const user = this.users.get(photo.uploaderId);
    if (!user) throw new NotFoundError();
    return user;
  }
}

function definedOnly<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function clone<T>(value: T): T {
  return value === undefined ? value : structuredClone(value);
}

/** 状態を変え、開始・終了の時刻を付ける（終了から戻すときは終了の時刻と抽選の順番を消す） */
/** ゲームの状態を変える。開始するときは、この時刻からの答えだけを数えるように記録する（#452） */
function applyGameStatus(game: GameRecord, ...args: ApplyStatusArgs) {
  applyStatus(game, ...args);
  if (args[1] === "open") game.answersFrom = args[2];
}

type ApplyStatusArgs = [from: GameStatus, to: GameStatus, at: string, drawOrder?: string[], confirmedAt?: string];

function applyStatus(
  target: {
    status: GameStatus;
    updatedAt: string;
    openedAt?: string;
    confirmedAt?: string;
    drawOrder?: string[];
    responderId?: string;
    verdict?: ChallengeVerdict;
    audienceIds?: string[];
  },
  from: GameStatus,
  to: GameStatus,
  at: string,
  drawOrder?: string[],
  confirmedAt = at,
) {
  if (to === "open") target.openedAt = at;
  if (to === "confirmed") {
    target.confirmedAt = confirmedAt;
    if (drawOrder) target.drawOrder = [...drawOrder];
  }
  if (from === "confirmed") {
    delete target.confirmedAt;
    delete target.drawOrder;
  }
  // 下書きに戻したら、代表チャレンジの回答者は選び直す（判定と観客の一覧も消す）
  if (to === "draft") {
    delete target.responderId;
    delete target.verdict;
    delete target.audienceIds;
  }
  target.status = to;
  target.updatedAt = at;
}
