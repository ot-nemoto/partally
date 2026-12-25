import { TransactionCanceledException } from "@aws-sdk/client-dynamodb";
import {
  BatchGetCommand,
  type BatchGetCommandOutput,
  BatchWriteCommand,
  type BatchWriteCommandInput,
  type BatchWriteCommandOutput,
  DeleteCommand,
  type DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  type QueryCommandInput,
  TransactWriteCommand,
  UpdateCommand,
  type UpdateCommandInput,
} from "@aws-sdk/lib-dynamodb";
import {
  CHALLENGE_ROLES,
  CHALLENGE_VERDICTS,
  type ChallengeVerdict,
  GAME_FORMATS,
  type GameFormat,
  type GameStatus,
  isScheduleColor,
  type PhotoStatus,
  readTimeLimitSeconds,
  type Settings,
  TIE_BREAK_KEYS,
  type TieBreakKey,
} from "@partally/shared";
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
  type PhotoRecordStatus,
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

// キー設計は docs/design.md「3. データモデル」を参照
export const keys = {
  token: (token: string) => ({ PK: `TOKEN#${token}`, SK: "META" }),
  user: (userId: string) => ({ PK: `USER#${userId}`, SK: "PROFILE" }),
  epithet: (epithet: string) => ({ PK: `EPITHET#${epithet}`, SK: "LOCK" }),
  photo: (photoId: string) => ({ PK: `PHOTO#${photoId}`, SK: "META" }),
  favorite: (userId: string, photoId: string) => ({ PK: `USER#${userId}`, SK: `FAV#${photoId}` }),
  gameAnswer: (userId: string, gameId: string) => ({ PK: `USER#${userId}`, SK: `GANSWER#${gameId}` }),
  /** 出題中のクイズ。同時に 1 問だけにするため、このアイテムの有無で排他する */
  openGame: { PK: "GAME_STATE", SK: "OPEN" },
  prize: (prizeId: string) => ({ PK: `PRIZE#${prizeId}`, SK: "META" }),
  scheduleItem: (itemId: string) => ({ PK: `SCHEDULE#${itemId}`, SK: "META" }),
  game: (gameId: string) => ({ PK: `GAME#${gameId}`, SK: "META" }),
  round: (roundId: string) => ({ PK: `ROUND#${roundId}`, SK: "META" }),
  /** 管理者のログインの試行回数。scope は全体（ALL）か接続元（SRC#<IP>） */
  adminLogin: (window: string, scope: string) => ({ PK: ADMIN_LOGIN_PK, SK: `${window}#${scope}` }),
  admin: (email: string) => ({ PK: ADMIN_PK, SK: email }),
  adminSession: (hash: string) => ({ PK: `ADMIN_SESSION#${hash}`, SK: "META" }),
  adminChallenge: (hash: string) => ({ PK: `ADMIN_CHALLENGE#${hash}`, SK: "META" }),
  adminRecovery: { PK: "ADMIN_RECOVERY", SK: "META" },
  /** 写真のアップロード枠の発行数（区切りごと） */
  uploadSlots: (userId: string, window: string) => ({ PK: `USER#${userId}`, SK: `UPLOADS#${window}` }),
  settings: { PK: "SETTINGS", SK: "GLOBAL" },
  eventEnd: { PK: "EVENT", SK: "END" },
  scheduleLock: { PK: "SCHEDULE_LOCK", SK: "GLOBAL" },
  qrImage: { PK: "QR_IMAGE", SK: "GLOBAL" },
  tokenLabelCounter: { PK: "COUNTER", SK: "TOKEN_LABEL" },
};

const GSI1 = "GSI1";
const GSI2 = "GSI2";
const BATCH_WRITE_MAX = 25;
/** 管理者のログインの試行回数の記録をまとめるパーティション（解除のときにまとめて消す） */
const ADMIN_LOGIN_PK = "ADMIN_LOGIN";
/** 管理者をまとめるパーティション。本番データの初期化では消さない（reset.ts） */
export const ADMIN_PK = "ADMIN";
const BATCH_GET_MAX = 100;

/** 下書きに戻したゲームの答えを消すときに、同時に送る数 */
const CLEAR_ANSWERS_PARALLEL = 25;

/** gameStatusUpdate が statusUpdate にそのまま渡す項目 */
type GameStatusUpdateRest = [at: string, drawOrder?: string[], confirmedAt?: string, judgement?: ChallengeJudgement];

export class DynamoRepository implements Repository {
  constructor(
    private readonly client: DynamoDBDocumentClient,
    private readonly tableName: string,
  ) {}

  async getToken(token: string) {
    const { Item } = await this.client.send(new GetCommand({ TableName: this.tableName, Key: keys.token(token) }));
    return Item ? toTokenRecord(Item) : undefined;
  }

  async getUser(userId: string) {
    const { Item } = await this.client.send(new GetCommand({ TableName: this.tableName, Key: keys.user(userId) }));
    return Item ? toUserRecord(Item) : undefined;
  }

  async getUsers(userIds: string[]) {
    const unique = [...new Set(userIds)];
    const users: UserRecord[] = [];
    for (let i = 0; i < unique.length; i += BATCH_GET_MAX) {
      let keysToGet: Record<string, unknown>[] | undefined = unique.slice(i, i + BATCH_GET_MAX).map(keys.user);
      for (let attempt = 0; keysToGet && keysToGet.length > 0; attempt++) {
        if (attempt >= 5) throw new Error("BatchGet が未処理のまま残りました");
        const res: BatchGetCommandOutput = await this.client.send(
          new BatchGetCommand({ RequestItems: { [this.tableName]: { Keys: keysToGet } } }),
        );
        users.push(...(res.Responses?.[this.tableName] ?? []).map(toUserRecord));
        keysToGet = res.UnprocessedKeys?.[this.tableName]?.Keys;
        if (keysToGet?.length) await sleep(50 * 2 ** attempt);
      }
    }
    return users;
  }

  async listTokens() {
    return (await this.queryGsi1("TOKENS")).map(toTokenRecord);
  }

  async listUsers() {
    return (await this.queryGsi1("USERS")).map(toUserRecord);
  }

  async createTokens(tokens: string[], createdAt: string) {
    if (tokens.length === 0) return [];
    const last = await this.allocateLabels(tokens.length);
    const first = last - tokens.length + 1;
    const records: TokenRecord[] = tokens.map((token, i) => ({
      token,
      label: formatLabel(first + i),
      status: "unbound",
      createdAt,
    }));
    await this.batchWrite(records.map((r, i) => ({ PutRequest: { Item: tokenItem(r, first + i) } })));
    return records;
  }

  async registerUser(user: UserRecord & { token: string }) {
    try {
      // 同じ QR（や同じ二つ名）への同時登録は TransactionConflict で取り消されることがある（再実行は transactWithRetry）。
      // 再実行で先の登録が済んでいれば、トークンの条件チェックで TokenNotAvailableError（409）になる。
      // 再実行しても取り消され続けたら例外のまま（500）にする。どちらが登録できたか分からないまま
      // 「登録済み」とは返さず、利用者にもう一度読み込んでもらう
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.tableName,
                Key: keys.token(user.token),
                UpdateExpression: "SET #status = :bound, userId = :userId, boundAt = :now",
                ConditionExpression: "#status = :unbound",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":bound": "bound",
                  ":unbound": "unbound",
                  ":userId": user.userId,
                  ":now": user.createdAt,
                },
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: userItem(user),
                ConditionExpression: "attribute_not_exists(PK)",
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: { ...keys.epithet(user.epithet), userId: user.userId },
                ConditionExpression: "attribute_not_exists(PK)",
              },
            },
          ],
        }),
      );
    } catch (e) {
      const failed = conditionFailures(e);
      if (failed?.[0]) throw new TokenNotAvailableError();
      if (failed?.[2]) throw new EpithetTakenError();
      throw e;
    }
  }

  async updateUser(userId: string, changes: UserChanges, updatedAt: string) {
    const current = await this.getUser(userId);
    if (!current) throw new NotFoundError();

    const sets = ["updatedAt = :updatedAt"];
    const values: Record<string, unknown> = { ":updatedAt": updatedAt };
    if (changes.name !== undefined) {
      sets.push("#name = :name");
      values[":name"] = changes.name;
    }
    const epithetChanged = changes.epithet !== undefined && changes.epithet !== current.epithet;
    if (epithetChanged) {
      sets.push("epithet = :epithet");
      values[":epithet"] = changes.epithet;
    }
    // 対象外のときだけ true を持ち、外したら項目ごと消す（#397）
    if (changes.excluded === true) {
      sets.push("excluded = :excluded");
      values[":excluded"] = true;
    }
    const removes = changes.excluded === false ? " REMOVE excluded" : "";

    const userUpdate = {
      TableName: this.tableName,
      Key: keys.user(userId),
      UpdateExpression: `SET ${sets.join(", ")}${removes}`,
      ConditionExpression: "attribute_exists(PK)",
      ExpressionAttributeNames: changes.name !== undefined ? { "#name": "name" } : undefined,
      ExpressionAttributeValues: values,
    };

    if (!epithetChanged) {
      try {
        const { Attributes } = await this.client.send(new UpdateCommand({ ...userUpdate, ReturnValues: "ALL_NEW" }));
        return toUserRecord(Attributes!);
      } catch (e) {
        if (isConditionalCheckFailed(e)) throw new NotFoundError();
        throw e;
      }
    }

    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                ...userUpdate,
                ConditionExpression: "attribute_exists(PK) AND epithet = :oldEpithet",
                ExpressionAttributeValues: { ...values, ":oldEpithet": current.epithet },
              },
            },
            {
              Delete: {
                TableName: this.tableName,
                Key: keys.epithet(current.epithet),
                ConditionExpression: "userId = :userId",
                ExpressionAttributeValues: { ":userId": userId },
              },
            },
            {
              Put: {
                TableName: this.tableName,
                Item: { ...keys.epithet(changes.epithet!), userId },
                ConditionExpression: "attribute_not_exists(PK)",
              },
            },
          ],
        }),
      );
    } catch (e) {
      const failed = conditionFailures(e);
      if (failed?.[2]) throw new EpithetTakenError();
      if (failed?.[0] || failed?.[1]) throw new NotFoundError();
      throw e;
    }
    // 対象外は true のときだけ持つ（false なら属性ごと消したので、返すユーザにも残さない。#397）
    const { excluded, ...rest } = changes;
    const updated: UserRecord = { ...current, ...definedOnly(rest), updatedAt };
    if (excluded === true) updated.excluded = true;
    else if (excluded === false) delete updated.excluded;
    return updated;
  }

  async setUserPin(userId: string, pinHash: string, onlyIfUnset: boolean) {
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.user(userId),
          UpdateExpression: "SET pinHash = :hash, pinFailures = :zero",
          ConditionExpression: onlyIfUnset
            ? "attribute_exists(PK) AND #status = :active AND attribute_not_exists(pinHash)"
            : "attribute_exists(PK)",
          ...(onlyIfUnset ? { ExpressionAttributeNames: { "#status": "status" } } : {}),
          ExpressionAttributeValues: { ":hash": pinHash, ":zero": 0, ...(onlyIfUnset ? { ":active": "active" } : {}) },
        }),
      );
      return true;
    } catch (e) {
      if (isConditionalCheckFailed(e)) return false;
      throw e;
    }
  }

  async reservePinAttempt(userId: string, max: number) {
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.user(userId),
          UpdateExpression: "ADD pinFailures :one",
          ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(pinFailures) OR pinFailures < :max)",
          ExpressionAttributeValues: { ":one": 1, ":max": max },
        }),
      );
      return true;
    } catch (e) {
      if (isConditionalCheckFailed(e)) return false;
      throw e;
    }
  }

  async resetPinFailures(userId: string) {
    return this.updateUserAttributes(userId, "SET pinFailures = :zero", { ":zero": 0 });
  }

  async clearUserPin(userId: string) {
    return this.updateUserAttributes(userId, "REMOVE pinHash, pinFailures");
  }

  async reserveAdminLoginAttempt({ window, source, maxPerSource, maxTotal, expiresAt }: AdminLoginAttempt) {
    const count = (key: Record<string, string>, max: number) => ({
      Update: {
        TableName: this.tableName,
        Key: key,
        UpdateExpression: "ADD attempts :one SET expiresAt = :expiresAt",
        ConditionExpression: "attribute_not_exists(attempts) OR attempts < :max",
        ExpressionAttributeValues: { ":one": 1, ":max": max, ":expiresAt": expiresAt },
      },
    });
    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            count(keys.adminLogin(window, `SRC#${source}`), maxPerSource),
            count(keys.adminLogin(window, "ALL"), maxTotal),
          ],
        }),
      );
      return true;
    } catch (e) {
      if (conditionFailures(e)) return false;
      throw e;
    }
  }

  async releaseAdminLoginAttempt(window: string, source: string, attempts: number) {
    await this.client.send(
      new DeleteCommand({ TableName: this.tableName, Key: keys.adminLogin(window, `SRC#${source}`) }),
    );
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.adminLogin(window, "ALL"),
          UpdateExpression: "ADD attempts :minus",
          ConditionExpression: "attempts >= :count",
          ExpressionAttributeValues: { ":minus": -attempts, ":count": attempts },
        }),
      );
    } catch (e) {
      // 記録が無い（期限で消えた・解除した）ときは引かない
      if (!isConditionalCheckFailed(e)) throw e;
    }
  }

  async reserveUploadSlot(userId: string, window: string, max: number, expiresAt: number) {
    try {
      await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.uploadSlots(userId, window),
          UpdateExpression: "ADD issued :one SET expiresAt = :expiresAt",
          ConditionExpression: "attribute_not_exists(issued) OR issued < :max",
          ExpressionAttributeValues: { ":one": 1, ":max": max, ":expiresAt": expiresAt },
        }),
      );
      return true;
    } catch (e) {
      if (isConditionalCheckFailed(e)) return false;
      throw e;
    }
  }

  async clearAdminLoginAttempts() {
    const items = await this.queryAll({
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": ADMIN_LOGIN_PK },
      ProjectionExpression: "PK, SK",
    });
    await this.batchWrite(items.map((item) => ({ DeleteRequest: { Key: { PK: item.PK, SK: item.SK } } })));
    return items.length;
  }

  async listAdmins() {
    const items = await this.queryAll({
      KeyConditionExpression: "PK = :pk",
      ExpressionAttributeValues: { ":pk": ADMIN_PK },
      ConsistentRead: true,
    });
    return items.map(toAdminRecord).sort(byAdminOrder);
  }

  async getAdmin(email: string) {
    const item = await this.getConsistent(keys.admin(email));
    return item && toAdminRecord(item);
  }

  async addAdmin(admin: AdminRecord) {
    return this.unlessConditionFails(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...keys.admin(admin.email), ...admin },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  }

  async deleteAdmin(email: string, adminId: string) {
    return this.unlessConditionFails(
      new DeleteCommand({
        TableName: this.tableName,
        Key: keys.admin(email),
        ConditionExpression: "adminId = :adminId AND #role <> :primary",
        ExpressionAttributeNames: { "#role": "role" },
        ExpressionAttributeValues: { ":adminId": adminId, ":primary": "primary" },
      }),
    );
  }

  async activateAdmin(email: string, adminId: string, at: string) {
    return this.unlessConditionFails(
      new UpdateCommand({
        TableName: this.tableName,
        Key: keys.admin(email),
        UpdateExpression: "SET #status = :active, activatedAt = :at",
        ConditionExpression: "adminId = :adminId",
        ExpressionAttributeNames: { "#status": "status" },
        ExpressionAttributeValues: { ":active": "active", ":at": at, ":adminId": adminId },
      }),
    );
  }

  async setPrimaryAdmin(email: string, adminId: string, at: string) {
    const old = (await this.listAdmins()).filter((a) => a.role === "primary" && a.email !== email).map((a) => a.email);
    await this.transactWithRetry(
      new TransactWriteCommand({
        TransactItems: [
          {
            Update: {
              TableName: this.tableName,
              Key: keys.admin(email),
              UpdateExpression:
                "SET #role = :primary, email = :email, adminId = if_not_exists(adminId, :adminId), " +
                "#status = if_not_exists(#status, :pending), createdAt = if_not_exists(createdAt, :at)",
              ExpressionAttributeNames: { "#role": "role", "#status": "status" },
              ExpressionAttributeValues: {
                ":primary": "primary",
                ":email": email,
                ":adminId": adminId,
                ":pending": "pending",
                ":at": at,
              },
            },
          },
          ...old.map((e) => ({ Delete: { TableName: this.tableName, Key: keys.admin(e) } })),
        ],
      }),
    );
    return old;
  }

  async putAdminSession(id: string, session: AdminSessionRecord) {
    await this.client.send(
      new PutCommand({ TableName: this.tableName, Item: { ...keys.adminSession(id), ...session } }),
    );
  }

  async getAdminSession(id: string) {
    const item = await this.getConsistent(keys.adminSession(id));
    return item && { email: String(item.email), adminId: String(item.adminId), expiresAt: Number(item.expiresAt) };
  }

  async deleteAdminSession(id: string) {
    await this.client.send(new DeleteCommand({ TableName: this.tableName, Key: keys.adminSession(id) }));
  }

  async putAdminRecovery(recovery: AdminRecoveryRecord) {
    await this.client.send(new PutCommand({ TableName: this.tableName, Item: { ...keys.adminRecovery, ...recovery } }));
  }

  async getAdminRecovery() {
    const item = await this.getConsistent(keys.adminRecovery);
    return item && { codeHash: String(item.codeHash), expiresAt: Number(item.expiresAt) };
  }

  async takeAdminRecovery(codeHash: string) {
    return this.unlessConditionFails(
      new DeleteCommand({
        TableName: this.tableName,
        Key: keys.adminRecovery,
        ConditionExpression: "codeHash = :codeHash",
        ExpressionAttributeValues: { ":codeHash": codeHash },
      }),
    );
  }

  async putAdminChallenge(id: string, challenge: AdminChallengeRecord) {
    await this.client.send(
      new PutCommand({ TableName: this.tableName, Item: { ...keys.adminChallenge(id), ...challenge } }),
    );
  }

  async getAdminChallenge(id: string) {
    const item = await this.getConsistent(keys.adminChallenge(id));
    return (
      item && {
        email: String(item.email),
        session: item.session as string | undefined,
        expiresAt: Number(item.expiresAt),
      }
    );
  }

  async takeAdminChallenge(id: string) {
    return this.unlessConditionFails(
      new DeleteCommand({
        TableName: this.tableName,
        Key: keys.adminChallenge(id),
        ConditionExpression: "attribute_exists(PK)",
      }),
    );
  }

  private async getConsistent(key: Record<string, string>) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: key, ConsistentRead: true }),
    );
    return Item;
  }

  /** 条件に合わずに書き込まれなかったときは false */
  private async unlessConditionFails(command: PutCommand | UpdateCommand | DeleteCommand) {
    try {
      // 3 種類のコマンドで send の型が分かれているので、1 つにそろえて渡す
      await this.client.send(command as PutCommand);
      return true;
    } catch (e) {
      if (isConditionalCheckFailed(e)) return false;
      throw e;
    }
  }

  /** ユーザの属性を変えて、変えた後のユーザを返す。@throws NotFoundError */
  private async updateUserAttributes(userId: string, expression: string, values?: Record<string, unknown>) {
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.user(userId),
          UpdateExpression: expression,
          ConditionExpression: "attribute_exists(PK)",
          ...(values ? { ExpressionAttributeValues: values } : {}),
          ReturnValues: "ALL_NEW",
        }),
      );
      return toUserRecord(Attributes!);
    } catch (e) {
      if (isConditionalCheckFailed(e)) throw new NotFoundError();
      throw e;
    }
  }

  async unbindUser(userId: string, updatedAt: string) {
    const current = await this.getUser(userId);
    if (current?.status !== "active" || !current.token) throw new NotFoundError();

    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.tableName,
                Key: keys.user(userId),
                UpdateExpression: "SET #status = :unbound, updatedAt = :now REMOVE #token",
                ConditionExpression: "#status = :active AND #token = :token",
                ExpressionAttributeNames: { "#status": "status", "#token": "token" },
                ExpressionAttributeValues: {
                  ":unbound": "unbound",
                  ":active": "active",
                  ":token": current.token,
                  ":now": updatedAt,
                },
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.token(current.token),
                UpdateExpression: "SET #status = :unbound REMOVE userId, boundAt",
                ConditionExpression: "userId = :userId",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: { ":unbound": "unbound", ":userId": userId },
              },
            },
          ],
        }),
      );
    } catch (e) {
      if (conditionFailures(e)) throw new NotFoundError();
      throw e;
    }
    const { token: _removed, ...rest } = current;
    return { ...rest, status: "unbound" as const, updatedAt };
  }

  async getPhoto(photoId: string, options?: { consistent?: boolean }) {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: keys.photo(photoId),
        ...(options?.consistent ? { ConsistentRead: true } : {}),
      }),
    );
    return Item ? toPhotoRecord(Item) : undefined;
  }

  async listPhotosByStatus(status: PhotoStatus, limit: number, cursor?: string): Promise<Page<PhotoRecord>> {
    const page = await this.client.send(
      new QueryCommand({
        TableName: this.tableName,
        IndexName: GSI1,
        KeyConditionExpression: "GSI1PK = :pk",
        ExpressionAttributeValues: { ":pk": `PHOTOS#${status}` },
        ScanIndexForward: false,
        Limit: limit,
        ExclusiveStartKey: decodePhotoCursor(cursor, `PHOTOS#${status}`),
      }),
    );
    return { items: (page.Items ?? []).map(toPhotoRecord), cursor: encodeCursor(page.LastEvaluatedKey) };
  }

  async listPhotosByUploader(uploaderId: string) {
    const items = await this.queryAll({
      IndexName: GSI2,
      KeyConditionExpression: "GSI2PK = :pk",
      ExpressionAttributeValues: { ":pk": `USER#${uploaderId}` },
      ScanIndexForward: false,
    });
    return items.map(toPhotoRecord);
  }

  async createPhoto(photo: PhotoRecord) {
    const approved = photo.status === "approved";
    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: photoItem(photo),
                ConditionExpression: "attribute_not_exists(PK)",
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.user(photo.uploaderId),
                UpdateExpression: approved ? "ADD uploadCount :one, approvedCount :one" : "ADD uploadCount :one",
                ConditionExpression: "attribute_exists(PK)",
                ExpressionAttributeValues: { ":one": 1 },
              },
            },
          ],
        }),
      );
      return true;
    } catch (e) {
      const failed = conditionFailures(e);
      if (failed?.[0]) return false;
      if (failed?.[1]) throw new NotFoundError();
      throw e;
    }
  }

  async approvePhoto(photoId: string, reviewedAt: string) {
    return this.transition(photoId, "pending", "approved", reviewedAt, { approvedCount: 1 });
  }

  async rejectPhoto(photoId: string, reviewedAt: string) {
    return this.transition(photoId, "pending", "rejected", reviewedAt, { uploadCount: -1 });
  }

  async deleteApprovedPhoto(photoId: string, deletedAt: string) {
    return this.transition(photoId, "approved", "deleted", deletedAt, { uploadCount: -1, approvedCount: -1 });
  }

  async addFavorite(userId: string, photo: PhotoRecord, limit: number, createdAt: string) {
    // 自分の写真は選べない（同じユーザのアイテムを 1 トランザクションで 2 回更新することにもなる）
    if (userId === photo.uploaderId) throw new InvalidStateError();
    // 選択数の属性が無い（機能追加前に登録した）ユーザは条件式で上限 0 を判定できないため、先に弾く
    if (limit <= 0) throw new FavoriteLimitError();
    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            {
              Put: {
                TableName: this.tableName,
                Item: {
                  ...keys.favorite(userId, photo.photoId),
                  GSI1PK: `FAVS#${photo.photoId}`,
                  GSI1SK: `${createdAt}#${userId}`,
                  userId,
                  photoId: photo.photoId,
                  createdAt,
                },
                ConditionExpression: "attribute_not_exists(PK)",
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.user(userId),
                UpdateExpression: "ADD favoritesGiven :one",
                ConditionExpression:
                  "attribute_exists(PK) AND (attribute_not_exists(favoritesGiven) OR favoritesGiven < :limit)",
                ExpressionAttributeValues: { ":one": 1, ":limit": limit },
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.photo(photo.photoId),
                UpdateExpression: "ADD favoriteCount :one",
                ConditionExpression: "#status = :approved",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: { ":one": 1, ":approved": "approved" },
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.user(photo.uploaderId),
                UpdateExpression: "ADD favoritesReceived :one",
                ConditionExpression: "attribute_exists(PK)",
                ExpressionAttributeValues: { ":one": 1 },
              },
            },
          ],
        }),
      );
    } catch (e) {
      const failed = conditionFailures(e);
      if (failed?.[0]) return; // 既に選んでいる
      if (failed?.[1]) throw new FavoriteLimitError();
      if (failed?.[2] || failed?.[3]) throw new InvalidStateError();
      throw e;
    }
  }

  async removeFavorite(userId: string, photo: PhotoRecord) {
    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            {
              Delete: {
                TableName: this.tableName,
                Key: keys.favorite(userId, photo.photoId),
                ConditionExpression: "attribute_exists(PK)",
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.user(userId),
                UpdateExpression: "ADD favoritesGiven :minus",
                ExpressionAttributeValues: { ":minus": -1 },
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.photo(photo.photoId),
                UpdateExpression: "ADD favoriteCount :minus",
                ExpressionAttributeValues: { ":minus": -1 },
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.user(photo.uploaderId),
                UpdateExpression: "ADD favoritesReceived :minus",
                ExpressionAttributeValues: { ":minus": -1 },
              },
            },
          ],
        }),
      );
    } catch (e) {
      if (conditionFailures(e)?.[0]) return; // 選んでいない
      throw e;
    }
  }

  async listFavoritePhotoIds(userId: string) {
    const items = await this.queryAll({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :fav)",
      ExpressionAttributeValues: { ":pk": `USER#${userId}`, ":fav": "FAV#" },
    });
    return items.map((item) => item.photoId as string);
  }

  async listFavoritesOfPhoto(photoId: string) {
    const items = await this.queryAll({
      IndexName: GSI1,
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": `FAVS#${photoId}` },
    });
    return items.map((item) => ({
      userId: item.userId as string,
      photoId: item.photoId as string,
      createdAt: item.createdAt as string,
    }));
  }

  async clearFavorites(photoId: string) {
    // GSI は結果整合のため、直前に付いたお気に入りが一覧に出ないことがある。
    // 写真の favoriteCount（強い整合性で読む）が 0 になるまで、少し待って取り直す
    for (let attempt = 0; attempt < 5; attempt++) {
      const { Item } = await this.client.send(
        new GetCommand({ TableName: this.tableName, Key: keys.photo(photoId), ConsistentRead: true }),
      );
      if (!Item) return;
      const photo = toPhotoRecord(Item);
      if (photo.favoriteCount <= 0) return;
      if (attempt > 0) await sleep(200 * attempt);
      for (const { userId } of await this.listFavoritesOfPhoto(photoId)) await this.removeFavorite(userId, photo);
    }
    console.warn(`お気に入りを外しきれませんでした: ${photoId}`);
  }

  /** 25 件ずつに分けて書き込み、未処理分は数回まで再送する */
  private async batchWrite(writes: NonNullable<BatchWriteCommandInput["RequestItems"]>[string]) {
    for (let i = 0; i < writes.length; i += BATCH_WRITE_MAX) {
      let requests: typeof writes | undefined = writes.slice(i, i + BATCH_WRITE_MAX);
      for (let attempt = 0; requests && requests.length > 0; attempt++) {
        if (attempt >= 5) throw new Error("BatchWrite が未処理のまま残りました");
        const { UnprocessedItems }: BatchWriteCommandOutput = await this.client.send(
          new BatchWriteCommand({ RequestItems: { [this.tableName]: requests } }),
        );
        requests = UnprocessedItems?.[this.tableName];
        if (requests?.length) await sleep(50 * 2 ** attempt);
      }
    }
  }

  /**
   * トランザクションはすべてこれで送る。同じアイテムを同時に書き換えるトランザクションは TransactionConflict で
   * 取り消されることがあるため、少し待って再実行する（人気の写真へのお気に入り、同じ QR への同時登録、
   * 同じユーザのカウンタの更新など）。取り消されたトランザクションは何も書き込んでいないので、再実行しても二重にならない。
   * 応答が失われたときの SDK 自身の再送は、SDK が自動で付ける ClientRequestToken で重複しない
   */
  private async transactWithRetry(command: TransactWriteCommand) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.client.send(command);
      } catch (e) {
        if (attempt >= 4 || !isTransactionConflict(e)) throw e;
        await sleep(20 * 2 ** attempt + Math.random() * 20);
      }
    }
  }

  async createPrize(prize: PrizeRecord) {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: prizeItem(prize),
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  }

  async getPrize(prizeId: string) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: keys.prize(prizeId), ConsistentRead: true }),
    );
    return Item ? toPrizeRecord(Item) : undefined;
  }

  async listPrizes() {
    return (await this.queryGsi1("PRIZES")).map(toPrizeRecord);
  }

  async updatePrize(
    prizeId: string,
    changes: Pick<PrizeRecord, "name" | "description" | "adminNote" | "quantity" | "positions" | "imageId">,
    updatedAt: string,
  ) {
    const set = ["#name = :name", "quantity = :quantity", "positions = :positions", "updatedAt = :updatedAt"];
    const values: Record<string, unknown> = {
      ":name": changes.name,
      ":quantity": changes.quantity,
      ":positions": changes.positions,
      ":updatedAt": updatedAt,
    };
    const remove: string[] = [];
    if (changes.imageId !== undefined) {
      set.push("imageId = :imageId");
      values[":imageId"] = changes.imageId;
    } else remove.push("imageId");
    if (changes.description !== undefined) {
      set.push("description = :description");
      values[":description"] = changes.description;
    } else remove.push("description");
    if (changes.adminNote !== undefined) {
      set.push("adminNote = :adminNote");
      values[":adminNote"] = changes.adminNote;
    } else remove.push("adminNote");
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.prize(prizeId),
          UpdateExpression: `SET ${set.join(", ")}${remove.length > 0 ? ` REMOVE ${remove.join(", ")}` : ""}`,
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: { "#name": "name" },
          ExpressionAttributeValues: values,
          ReturnValues: "ALL_NEW",
        }),
      );
      return toPrizeRecord(Attributes!);
    } catch (e) {
      if (isConditionalCheckFailed(e)) throw new NotFoundError();
      throw e;
    }
  }

  async deletePrize(prizeId: string) {
    try {
      await this.client.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: keys.prize(prizeId),
          ConditionExpression: "attribute_exists(PK)",
        }),
      );
    } catch (e) {
      if (isConditionalCheckFailed(e)) throw new NotFoundError();
      throw e;
    }
  }

  async createScheduleItem(item: ScheduleItemRecord) {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...keys.scheduleItem(item.itemId),
          GSI1PK: "SCHEDULE",
          GSI1SK: `${item.createdAt}#${item.itemId}`,
          ...item,
        },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  }

  async listScheduleItems() {
    return (await this.queryGsi1("SCHEDULE")).map(toScheduleItemRecord);
  }

  async getScheduleItem(itemId: string) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: keys.scheduleItem(itemId), ConsistentRead: true }),
    );
    return Item ? toScheduleItemRecord(Item) : undefined;
  }

  async updateScheduleItem(itemId: string, changes: ScheduleItemChanges, updatedAt: string) {
    // 列・見せるかは、省いたら今のまま
    const column = changes.column === undefined ? "" : ", #column = :column";
    const hidden = changes.hidden === undefined ? "" : ", #hidden = :hidden";
    // 色は、省いたら今のまま、"" なら消す（標準に戻す）
    const setColor = changes.color !== undefined && changes.color !== "";
    const color = setColor ? ", #color = :color" : "";
    // 列の名前も、省いたら今のまま、"" なら消す
    const setColumnName = changes.columnName !== undefined && changes.columnName !== "";
    const columnName = setColumnName ? ", #columnName = :columnName" : "";
    // 紐づけたラウンドも、省いたら今のまま、"" なら外す
    const setRoundId = changes.roundId !== undefined && changes.roundId !== "";
    const roundId = setRoundId ? ", roundId = :roundId" : "";
    const removes = [
      ...(changes.color === "" ? ["#color"] : []),
      ...(changes.columnName === "" ? ["#columnName"] : []),
      ...(changes.roundId === "" ? ["roundId"] : []),
    ];
    const remove = removes.length > 0 ? ` REMOVE ${removes.join(", ")}` : "";
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.scheduleItem(itemId),
          UpdateExpression: `SET #title = :title, #detail = :detail, startMinute = :start, durationMinutes = :duration, updatedAt = :updatedAt${column}${hidden}${color}${columnName}${roundId}${remove}`,
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: {
            "#title": "title",
            "#detail": "detail",
            ...(changes.column === undefined ? {} : { "#column": "column" }),
            ...(changes.hidden === undefined ? {} : { "#hidden": "hidden" }),
            ...(changes.color === undefined ? {} : { "#color": "color" }),
            ...(changes.columnName === undefined ? {} : { "#columnName": "columnName" }),
          },
          ExpressionAttributeValues: {
            ":title": changes.title,
            ":detail": changes.detail,
            ":start": changes.startMinute,
            ":duration": changes.durationMinutes,
            ":updatedAt": updatedAt,
            ...(changes.column === undefined ? {} : { ":column": changes.column }),
            ...(changes.hidden === undefined ? {} : { ":hidden": changes.hidden }),
            ...(setColor ? { ":color": changes.color } : {}),
            ...(setColumnName ? { ":columnName": changes.columnName } : {}),
            ...(setRoundId ? { ":roundId": changes.roundId } : {}),
          },
          ReturnValues: "ALL_NEW",
        }),
      );
      return toScheduleItemRecord(Attributes!);
    } catch (e) {
      if (isConditionalCheckFailed(e)) throw new NotFoundError();
      throw e;
    }
  }

  async setScheduleLayout(changes: ScheduleLayoutChange[]) {
    // 列・見せるか・列の名前だけを変える。並行して少しずつ送る（項目は多くても数十）。消された項目は飛ばす
    for (let i = 0; i < changes.length; i += 10) {
      await Promise.all(
        changes.slice(i, i + 10).map(async ({ itemId, column, hidden, columnName }) => {
          const setName = columnName !== undefined && columnName !== "";
          const sets = [
            ...(column === undefined ? [] : ["#column = :column"]),
            ...(hidden === undefined ? [] : ["#hidden = :hidden"]),
            ...(setName ? ["#columnName = :columnName"] : []),
          ];
          const remove = columnName === "" ? " REMOVE #columnName" : "";
          if (sets.length === 0 && !remove) return;
          try {
            await this.client.send(
              new UpdateCommand({
                TableName: this.tableName,
                Key: keys.scheduleItem(itemId),
                UpdateExpression: `${sets.length > 0 ? `SET ${sets.join(", ")}` : ""}${remove}`.trim(),
                ConditionExpression: "attribute_exists(PK)",
                ExpressionAttributeNames: {
                  ...(column === undefined ? {} : { "#column": "column" }),
                  ...(hidden === undefined ? {} : { "#hidden": "hidden" }),
                  ...(columnName === undefined ? {} : { "#columnName": "columnName" }),
                },
                // 値が 1 つも無いときは、空の ExpressionAttributeValues を送らない（DynamoDB が受け付けない）
                ...(column === undefined && hidden === undefined && !setName
                  ? {}
                  : {
                      ExpressionAttributeValues: {
                        ...(column === undefined ? {} : { ":column": column }),
                        ...(hidden === undefined ? {} : { ":hidden": hidden }),
                        ...(setName ? { ":columnName": columnName } : {}),
                      },
                    }),
              }),
            );
          } catch (e) {
            if (!isConditionalCheckFailed(e)) throw e;
          }
        }),
      );
    }
  }

  async deleteScheduleItem(itemId: string) {
    try {
      await this.client.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: keys.scheduleItem(itemId),
          ConditionExpression: "attribute_exists(PK)",
        }),
      );
    } catch (e) {
      if (isConditionalCheckFailed(e)) throw new NotFoundError();
      throw e;
    }
  }

  async createGame(game: GameRecord) {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...keys.game(game.gameId), GSI1PK: "GAMES", GSI1SK: `${game.createdAt}#${game.gameId}`, ...game },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  }

  async getGame(gameId: string) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: keys.game(gameId), ConsistentRead: true }),
    );
    return Item ? toGameRecord(Item) : undefined;
  }

  async listGames() {
    return (await this.queryGsi1("GAMES")).map(toGameRecord);
  }

  async updateGame(gameId: string, changes: GameChanges, updatedAt: string, expectedUpdatedAt?: string) {
    const check = expectedUpdatedAt !== undefined;
    const set = [
      "#name = :name",
      "description = :description",
      "slots = :slots",
      "choices = :choices",
      "ranks = :ranks",
      "voterPoints = :voterPoints",
      "majorityPoints = :majorityPoints",
      "minorityPoints = :minorityPoints",
      "responderPoints = :responderPoints",
      "audiencePoints = :audiencePoints",
      "updatedAt = :updatedAt",
    ];
    const remove: string[] = [];
    // 画像・正解の数・合言葉は、無ければ項目ごと消す
    if (changes.imageId) set.push("imageId = :imageId");
    else remove.push("imageId");
    if (changes.answerText) set.push("answerText = :answerText");
    else remove.push("answerText");
    if (changes.answerImageId) set.push("answerImageId = :answerImageId");
    else remove.push("answerImageId");
    if (changes.correctNumber !== undefined) set.push("correctNumber = :correctNumber");
    else remove.push("correctNumber");
    if (changes.overIsOut) set.push("overIsOut = :overIsOut");
    else remove.push("overIsOut");
    if (changes.audienceAll === false) set.push("audienceAll = :audienceAll");
    else remove.push("audienceAll");
    if (changes.keyword !== undefined) set.push("keyword = :keyword");
    else remove.push("keyword");
    if (changes.keywordAliases?.length) set.push("keywordAliases = :keywordAliases");
    else remove.push("keywordAliases");
    if (changes.keywordMaxAttempts !== undefined) set.push("keywordMaxAttempts = :keywordMaxAttempts");
    else remove.push("keywordMaxAttempts");
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.game(gameId),
          UpdateExpression: `SET ${set.join(", ")}${remove.length ? ` REMOVE ${remove.join(", ")}` : ""}`,
          ConditionExpression: check ? "attribute_exists(PK) AND updatedAt = :expected" : "attribute_exists(PK)",
          ExpressionAttributeNames: { "#name": "name" },
          ExpressionAttributeValues: {
            ":name": changes.name,
            ":description": changes.description,
            ":slots": changes.slots,
            ":choices": changes.choices,
            ":updatedAt": updatedAt,
            ":ranks": changes.ranks,
            ":voterPoints": changes.voterPoints,
            ":majorityPoints": changes.majorityPoints,
            ":minorityPoints": changes.minorityPoints,
            ":responderPoints": changes.responderPoints,
            ":audiencePoints": changes.audiencePoints,
            ...(changes.imageId ? { ":imageId": changes.imageId } : {}),
            ...(changes.answerText ? { ":answerText": changes.answerText } : {}),
            ...(changes.answerImageId ? { ":answerImageId": changes.answerImageId } : {}),
            ...(changes.correctNumber !== undefined ? { ":correctNumber": changes.correctNumber } : {}),
            ...(changes.overIsOut ? { ":overIsOut": true } : {}),
            ...(changes.audienceAll === false ? { ":audienceAll": false } : {}),
            ...(changes.keyword !== undefined ? { ":keyword": changes.keyword } : {}),
            ...(changes.keywordAliases?.length ? { ":keywordAliases": changes.keywordAliases } : {}),
            ...(changes.keywordMaxAttempts !== undefined ? { ":keywordMaxAttempts": changes.keywordMaxAttempts } : {}),
            ...(check ? { ":expected": expectedUpdatedAt } : {}),
          },
          ReturnValues: "ALL_NEW",
        }),
      );
      return toGameRecord(Attributes!);
    } catch (e) {
      if (isConditionalCheckFailed(e)) {
        throw check && (await this.getGame(gameId)) ? new InvalidStateError() : new NotFoundError();
      }
      throw e;
    }
  }

  /** ゲーム・ラウンドの状態を from → to に変える更新（今の状態が from のときだけ） */
  private statusUpdate(
    key: Record<string, string>,
    from: GameStatus,
    to: GameStatus,
    at: string,
    drawOrder?: string[],
    confirmedAt = at,
    judgement?: ChallengeJudgement,
  ) {
    const set = ["#status = :to", "updatedAt = :at"];
    // 確定から戻すときは、確定した時刻・抽選の順番を消す。下書きに戻したら、代表チャレンジの回答者は選び直す（判定と観客の一覧も消す）
    const remove = [
      ...(from === "confirmed" ? ["confirmedAt", "drawOrder"] : []),
      ...(to === "draft" ? ["responderId", "verdict", "audienceIds"] : []),
    ];
    if (to === "open") set.push("openedAt = :at");
    const ownTime = to === "confirmed" && confirmedAt !== at;
    if (to === "confirmed") set.push(ownTime ? "confirmedAt = :confirmedAt" : "confirmedAt = :at");
    const withDraw = to === "confirmed" && drawOrder !== undefined;
    if (withDraw) set.push("drawOrder = :drawOrder");
    if (judgement) set.push("verdict = :verdict");
    // 観客の一覧は最初に判定したときだけ保存する（#457）
    const withAudience = judgement?.audienceIds !== undefined;
    if (withAudience) set.push("audienceIds = if_not_exists(audienceIds, :audienceIds)");
    return {
      TableName: this.tableName,
      Key: key,
      UpdateExpression: `SET ${set.join(", ")}${remove.length ? ` REMOVE ${remove.join(", ")}` : ""}`,
      ConditionExpression: `#status = :from${judgement ? " AND responderId = :responderId" : ""}`,
      ExpressionAttributeNames: { "#status": "status" },
      ExpressionAttributeValues: {
        ":to": to,
        ":from": from,
        ":at": at,
        ...(ownTime ? { ":confirmedAt": confirmedAt } : {}),
        ...(withDraw ? { ":drawOrder": drawOrder } : {}),
        ...(judgement ? { ":verdict": judgement.verdict, ":responderId": judgement.responderId } : {}),
        ...(withAudience ? { ":audienceIds": judgement?.audienceIds } : {}),
      },
    };
  }

  /** ゲームの状態の更新。開始するときは、この時刻からの答えだけを数えるように記録する（#452） */
  private gameStatusUpdate(gameId: string, from: GameStatus, to: GameStatus, ...rest: GameStatusUpdateRest) {
    const update = this.statusUpdate(keys.game(gameId), from, to, ...rest);
    // 開始は下書きからだけなので REMOVE は付かない
    if (to === "open") update.UpdateExpression += ", answersFrom = :at";
    return update;
  }

  async setResponder(gameId: string, from: string | undefined, to: string | undefined, at: string) {
    return this.updateChallenge(gameId, {
      UpdateExpression: `SET updatedAt = :at${to === undefined ? " REMOVE responderId" : ", responderId = :responder"}`,
      ConditionExpression: `#status = :open AND attribute_not_exists(verdict) AND ${from === undefined ? "attribute_not_exists(responderId)" : "responderId = :from"}`,
      ExpressionAttributeValues: {
        ":at": at,
        ":open": "open",
        ...(from === undefined ? {} : { ":from": from }),
        ...(to === undefined ? {} : { ":responder": to }),
      },
    });
  }

  async setVerdict(
    gameId: string,
    from: Pick<ChallengeJudgement, "responderId"> & { verdict: ChallengeVerdict | undefined },
    verdict: ChallengeVerdict,
    at: string,
    audienceIds?: string[],
  ) {
    return this.updateChallenge(gameId, {
      // 観客の一覧は最初に判定したときだけ保存する（#457）
      UpdateExpression: `SET updatedAt = :at, verdict = :verdict${audienceIds ? ", audienceIds = if_not_exists(audienceIds, :audienceIds)" : ""}`,
      ConditionExpression: `#status <> :draft AND responderId = :responderId AND ${from.verdict === undefined ? "attribute_not_exists(verdict)" : "verdict = :from"}`,
      ExpressionAttributeValues: {
        ":at": at,
        ":verdict": verdict,
        ":draft": "draft",
        ":responderId": from.responderId,
        ...(from.verdict === undefined ? {} : { ":from": from.verdict }),
        ...(audienceIds ? { ":audienceIds": audienceIds } : {}),
      },
    });
  }

  /** 代表チャレンジの回答者・判定を、条件に合うときだけ変える */
  private async updateChallenge(
    gameId: string,
    update: Pick<UpdateCommandInput, "UpdateExpression" | "ConditionExpression" | "ExpressionAttributeValues">,
  ) {
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.game(gameId),
          ...update,
          ExpressionAttributeNames: { "#status": "status" },
          ReturnValues: "ALL_NEW",
        }),
      );
      return toGameRecord(Attributes!);
    } catch (e) {
      if (!isConditionalCheckFailed(e)) throw e;
      throw (await this.getGame(gameId)) ? new InvalidStateError() : new NotFoundError();
    }
  }

  async changeGameStatus(
    gameId: string,
    from: GameStatus,
    to: GameStatus,
    at: string,
    drawOrder?: string[],
    judgement?: ChallengeJudgement,
  ) {
    if (from === to) throw new InvalidStateError();
    const update = this.gameStatusUpdate(gameId, from, to, at, drawOrder, at, judgement);
    try {
      if (to === "open") {
        // 開催中の印を「無いこと」を条件に作り、開催中を 1 つに限る（クイズの出題中と同じ）
        await this.transactWithRetry(
          new TransactWriteCommand({
            TransactItems: [
              {
                Put: {
                  TableName: this.tableName,
                  Item: { ...keys.openGame, gameId, gameIds: [gameId] },
                  ConditionExpression: "attribute_not_exists(PK)",
                },
              },
              { Update: update },
            ],
          }),
        );
      } else if (from === "open") {
        await this.transactWithRetry(
          new TransactWriteCommand({
            TransactItems: [
              {
                Delete: {
                  TableName: this.tableName,
                  Key: keys.openGame,
                  ConditionExpression: "gameId = :gameId",
                  ExpressionAttributeValues: { ":gameId": gameId },
                },
              },
              { Update: update },
            ],
          }),
        );
      } else {
        await this.client.send(new UpdateCommand(update));
      }
    } catch (e) {
      const failed = conditionFailures(e);
      if (failed || isConditionalCheckFailed(e)) {
        // 無い・状態が合わないを、別のゲームが開催中より先に判定する（メモリ実装と同じ順）
        const game = await this.getGame(gameId);
        if (!game) throw new NotFoundError();
        if (game.status !== from) throw new InvalidStateError();
        if (to === "open" && failed?.[0]) throw new GameAlreadyOpenError();
        throw new InvalidStateError();
      }
      throw e;
    }
    return (await this.getGame(gameId))!;
  }

  async getOpenState(): Promise<OpenState | undefined> {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: keys.openGame, ConsistentRead: true }),
    );
    if (!Item) return undefined;
    // 1 問だけの開催は gameId も持つ（ラウンドを足す前に作った印は gameId だけ）
    const gameIds = (Item.gameIds as string[] | undefined) ?? (Item.gameId ? [Item.gameId as string] : []);
    return { gameIds, ...(Item.roundId ? { roundId: Item.roundId as string } : {}) };
  }

  async createRound(round: RoundRecord) {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: {
          ...keys.round(round.roundId),
          GSI1PK: "ROUNDS",
          GSI1SK: `${round.createdAt}#${round.roundId}`,
          ...round,
        },
        ConditionExpression: "attribute_not_exists(PK)",
      }),
    );
  }

  async getRound(roundId: string) {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: keys.round(roundId), ConsistentRead: true }),
    );
    return Item ? toRoundRecord(Item) : undefined;
  }

  async listRounds() {
    return (await this.queryGsi1("ROUNDS"))
      .map(toRoundRecord)
      .sort((a, b) => a.position - b.position || a.createdAt.localeCompare(b.createdAt));
  }

  async updateRound(roundId: string, changes: RoundChanges, updatedAt: string, options: { anyStatus?: boolean } = {}) {
    // ゲームの出し入れと出し方の変更は、下書きのときだけ
    const draftOnly = (changes.gameIds !== undefined || changes.mode !== undefined) && !options.anyStatus;
    const set = ["updatedAt = :at"];
    const values: Record<string, unknown> = { ":at": updatedAt };
    if (changes.name !== undefined) {
      set.push("#name = :name");
      values[":name"] = changes.name;
    }
    if (changes.gameIds !== undefined) {
      set.push("gameIds = :gameIds");
      values[":gameIds"] = changes.gameIds;
    }
    if (changes.mode !== undefined) {
      set.push("#mode = :mode");
      values[":mode"] = changes.mode;
    }
    if (draftOnly) values[":draft"] = "draft";
    if (changes.position !== undefined) {
      set.push("#position = :position");
      values[":position"] = changes.position;
    }
    // 制限時間は、null なら項目ごと消す。変えるときは、前の版が「分」で保存した項目も消す（#444）
    if (typeof changes.timeLimitSeconds === "number") {
      set.push("timeLimitSeconds = :limit");
      values[":limit"] = changes.timeLimitSeconds;
    }
    const removed =
      changes.timeLimitSeconds === null
        ? ["timeLimitSeconds", "timeLimitMinutes"]
        : changes.timeLimitSeconds !== undefined
          ? ["timeLimitMinutes"]
          : [];
    // 答えを出す時間（#482）も、null なら項目ごと消す
    if (typeof changes.revealSeconds === "number") {
      set.push("revealSeconds = :reveal");
      values[":reveal"] = changes.revealSeconds;
    } else if (changes.revealSeconds === null) removed.push("revealSeconds");
    const remove = removed.length ? ` REMOVE ${removed.join(", ")}` : "";
    try {
      const { Attributes } = await this.client.send(
        new UpdateCommand({
          TableName: this.tableName,
          Key: keys.round(roundId),
          UpdateExpression: `SET ${set.join(", ")}${remove}`,
          // ゲームの出し入れは下書きのときだけ
          ConditionExpression: draftOnly ? "attribute_exists(PK) AND #status = :draft" : "attribute_exists(PK)",
          ExpressionAttributeNames: {
            ...(changes.name !== undefined ? { "#name": "name" } : {}),
            ...(changes.position !== undefined ? { "#position": "position" } : {}),
            ...(changes.mode !== undefined ? { "#mode": "mode" } : {}),
            ...(draftOnly ? { "#status": "status" } : {}),
          },
          ExpressionAttributeValues: values,
          ReturnValues: "ALL_NEW",
        }),
      );
      return toRoundRecord(Attributes!);
    } catch (e) {
      if (isConditionalCheckFailed(e)) {
        throw (await this.getRound(roundId)) ? new InvalidStateError() : new NotFoundError();
      }
      throw e;
    }
  }

  async deleteRound(roundId: string) {
    try {
      await this.client.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: keys.round(roundId),
          ConditionExpression: "attribute_exists(PK) AND #status <> :open",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":open": "open" },
        }),
      );
    } catch (e) {
      if (isConditionalCheckFailed(e)) {
        throw (await this.getRound(roundId)) ? new InvalidStateError() : new NotFoundError();
      }
      throw e;
    }
  }

  async changeRoundStatus(
    round: RoundRecord,
    from: GameStatus,
    to: GameStatus,
    at: string,
    drawOrders: Record<string, string[]> = {},
  ) {
    if (from === to) throw new InvalidStateError();
    // 開催中の印・ラウンド・中のゲームを 1 回でまとめて変える（ラウンドは 20 問までなので項目数の上限に収まる）
    const marker =
      to === "open"
        ? {
            Put: {
              TableName: this.tableName,
              Item: { ...keys.openGame, roundId: round.roundId, gameIds: round.gameIds },
              ConditionExpression: "attribute_not_exists(PK)",
            },
          }
        : from === "open"
          ? {
              Delete: {
                TableName: this.tableName,
                Key: keys.openGame,
                ConditionExpression: "roundId = :roundId",
                ExpressionAttributeValues: { ":roundId": round.roundId },
              },
            }
          : undefined;
    // ラウンドの中身が読んだときのままであることも条件にする（読んだ後にゲームを出し入れされていないこと）
    const roundUpdate = this.statusUpdate(keys.round(round.roundId), from, to, at);
    roundUpdate.ConditionExpression = "#status = :from AND gameIds = :gameIds";
    (roundUpdate.ExpressionAttributeValues as Record<string, unknown>)[":gameIds"] = round.gameIds;
    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            ...(marker ? [marker] : []),
            { Update: roundUpdate },
            ...round.gameIds.map((gameId) => ({
              Update: this.gameStatusUpdate(gameId, from, to, at, drawOrders[gameId]),
            })),
          ],
        }),
      );
    } catch (e) {
      const failed = conditionFailures(e);
      if (failed || isConditionalCheckFailed(e)) {
        const saved = await this.getRound(round.roundId);
        if (!saved) throw new NotFoundError();
        if (to === "open" && failed?.[0]) throw new GameAlreadyOpenError();
        throw new InvalidStateError();
      }
      throw e;
    }
    return (await this.getRound(round.roundId))!;
  }

  async stepRound(round: RoundRecord, step: RoundStep, at: string) {
    const { marker } = step;
    // 開催中の印: 作るときは無いこと、変える・消すときはこのラウンドの印で、出しているゲームが読んだときのままであること
    const expectMarker = {
      ConditionExpression: "roundId = :roundId AND gameIds = :expect",
      ExpressionAttributeValues: {
        ":roundId": round.roundId,
        ":expect": marker.kind === "put" || marker.kind === "keep" ? [] : marker.expect,
      } as Record<string, unknown>,
    };
    const markerItem =
      marker.kind === "keep"
        ? undefined
        : marker.kind === "put"
          ? {
              Put: {
                TableName: this.tableName,
                Item: { ...keys.openGame, roundId: round.roundId, gameIds: marker.gameIds },
                ConditionExpression: "attribute_not_exists(PK)",
              },
            }
          : marker.kind === "set"
            ? {
                Update: {
                  TableName: this.tableName,
                  Key: keys.openGame,
                  UpdateExpression: "SET gameIds = :gameIds",
                  ConditionExpression: expectMarker.ConditionExpression,
                  ExpressionAttributeValues: { ...expectMarker.ExpressionAttributeValues, ":gameIds": marker.gameIds },
                },
              }
            : { Delete: { TableName: this.tableName, Key: keys.openGame, ...expectMarker } };
    // ラウンドは、状態を変えないときも、中身と状態が読んだときのままであることを条件に更新の時刻を変える
    const roundUpdate = step.round
      ? this.statusUpdate(keys.round(round.roundId), step.round.from, step.round.to, at, undefined, step.confirmedAt)
      : {
          TableName: this.tableName,
          Key: keys.round(round.roundId),
          UpdateExpression: "SET updatedAt = :at",
          ConditionExpression: "#status = :from",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":at": at, ":from": round.status } as Record<string, unknown>,
        };
    const values = roundUpdate.ExpressionAttributeValues as Record<string, unknown>;
    values[":gameIds"] = round.gameIds;
    // 最後に問題を出した時刻も、読んだときのままであること（先に次の問題へ進んでいたら、その問題を終えない）
    const { questionOpenedAt } = round;
    roundUpdate.ConditionExpression = `#status = :from AND gameIds = :gameIds AND ${
      questionOpenedAt ? "questionOpenedAt = :questionOpenedAt" : "attribute_not_exists(questionOpenedAt)"
    }`;
    if (questionOpenedAt) values[":questionOpenedAt"] = questionOpenedAt;
    // 問題を出すとき（REMOVE は付かない）は、その時刻も変える
    if (step.games.some((g) => g.to === "open")) roundUpdate.UpdateExpression += ", questionOpenedAt = :at";
    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            ...(markerItem ? [markerItem] : []),
            { Update: roundUpdate },
            ...step.games.map((g) => ({
              Update: this.gameStatusUpdate(g.gameId, g.from, g.to, at, g.drawOrder, step.confirmedAt),
            })),
          ],
        }),
      );
    } catch (e) {
      const failed = conditionFailures(e);
      if (failed || isConditionalCheckFailed(e)) {
        if (!(await this.getRound(round.roundId))) throw new NotFoundError();
        if (marker.kind === "put" && failed?.[0]) throw new GameAlreadyOpenError();
        throw new InvalidStateError();
      }
      throw e;
    }
    return (await this.getRound(round.roundId))!;
  }

  async deleteGame(gameId: string) {
    try {
      await this.client.send(
        new DeleteCommand({
          TableName: this.tableName,
          Key: keys.game(gameId),
          ConditionExpression: "attribute_exists(PK) AND #status <> :open",
          ExpressionAttributeNames: { "#status": "status" },
          ExpressionAttributeValues: { ":open": "open" },
        }),
      );
    } catch (e) {
      if (isConditionalCheckFailed(e)) {
        throw (await this.getGame(gameId)) ? new InvalidStateError() : new NotFoundError();
      }
      throw e;
    }
    // ゲームを先に消すので、途中で失敗して答えが残っても点数には数えられない
    const answers = await this.listGameAnswersByGame(gameId);
    await this.batchWrite(answers.map((a) => ({ DeleteRequest: { Key: keys.gameAnswer(a.userId, a.gameId) } })));
  }

  async putGameAnswer(answer: GameAnswerRecord, expected?: GameAnswerExpectation) {
    // 全員が一斉に答えるので、ゲームのアイテムを含むトランザクションにはしない（TransactionConflict が多発する）。
    // 呼び出し側の確認と保存の間に確定された答えは、点数の計算で answeredAt > confirmedAt として除く
    // 合言葉の不正解は時刻を変えずに回数だけ足すので、渡されたときは不正解の回数も比べる
    const missCheck =
      expected === undefined || !("missCount" in expected)
        ? undefined
        : expected.missCount === undefined
          ? { expression: " AND attribute_not_exists(missCount)", values: {} }
          : { expression: " AND missCount = :missCount", values: { ":missCount": expected.missCount } };
    const condition =
      expected === undefined
        ? {}
        : expected.answeredAt === undefined
          ? expected.staleBefore === undefined
            ? { ConditionExpression: "attribute_not_exists(PK)" }
            : {
                ConditionExpression: "attribute_not_exists(PK) OR answeredAt < :staleBefore",
                ExpressionAttributeValues: { ":staleBefore": expected.staleBefore },
              }
          : {
              ConditionExpression: `answeredAt = :expected${missCheck?.expression ?? ""}`,
              ExpressionAttributeValues: { ":expected": expected.answeredAt, ...missCheck?.values },
            };
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: {
            ...keys.gameAnswer(answer.userId, answer.gameId),
            GSI1PK: `GANSWERS#${answer.gameId}`,
            GSI1SK: answer.userId,
            ...answer,
          },
          ...condition,
        }),
      );
    } catch (e) {
      if (isConditionalCheckFailed(e)) throw new InvalidStateError();
      throw e;
    }
  }

  async getGameAnswer(userId: string, gameId: string, options?: { consistent?: boolean }) {
    const { Item } = await this.client.send(
      new GetCommand({
        TableName: this.tableName,
        Key: keys.gameAnswer(userId, gameId),
        ...(options?.consistent ? { ConsistentRead: true } : {}),
      }),
    );
    return Item ? toGameAnswerRecord(Item) : undefined;
  }

  async listGameAnswersByUser(userId: string) {
    const items = await this.queryAll({
      KeyConditionExpression: "PK = :pk AND begins_with(SK, :answer)",
      ExpressionAttributeValues: { ":pk": `USER#${userId}`, ":answer": "GANSWER#" },
    });
    return items.map(toGameAnswerRecord);
  }

  async listGameAnswersByGame(gameId: string) {
    return (await this.queryGsi1(`GANSWERS#${gameId}`)).map(toGameAnswerRecord);
  }

  async clearGameAnswers(gameId: string, before: string) {
    const answers = (await this.listGameAnswersByGame(gameId)).filter((a) => a.answeredAt <= before);
    // 一覧を読んだ後に開始し直して付いた新しい答えは消さないよう、1 件ずつ時刻を条件に消す（まとめて消す操作には条件を付けられない）
    for (let i = 0; i < answers.length; i += CLEAR_ANSWERS_PARALLEL) {
      await Promise.all(
        answers.slice(i, i + CLEAR_ANSWERS_PARALLEL).map(async (a) => {
          try {
            await this.client.send(
              new DeleteCommand({
                TableName: this.tableName,
                Key: keys.gameAnswer(a.userId, gameId),
                ConditionExpression: "answeredAt <= :before",
                ExpressionAttributeValues: { ":before": before },
              }),
            );
          } catch (e) {
            if (!isConditionalCheckFailed(e)) throw e;
          }
        }),
      );
    }
  }

  async getSettings(): Promise<Settings> {
    const { Item } = await this.client.send(new GetCommand({ TableName: this.tableName, Key: keys.settings }));
    const stored = Object.fromEntries(
      Object.keys(DEFAULT_SETTINGS)
        .filter((key) => Item?.[key] !== undefined)
        .map((key) => [key, Item![key]]),
    );
    if (Array.isArray(stored.tieBreakOrder)) stored.tieBreakOrder = normalizeTieBreakOrder(stored.tieBreakOrder);
    return { ...DEFAULT_SETTINGS, ...stored };
  }

  async putSettings(settings: Settings) {
    await this.client.send(new PutCommand({ TableName: this.tableName, Item: { ...keys.settings, ...settings } }));
  }

  async getQrImageId(): Promise<string | undefined> {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: keys.qrImage, ConsistentRead: true }),
    );
    return Item?.imageId;
  }

  async setQrImageId(imageId: string | undefined, at: string) {
    await this.client.send(
      new PutCommand({
        TableName: this.tableName,
        Item: { ...keys.qrImage, ...(imageId ? { imageId } : {}), updatedAt: at },
      }),
    );
  }

  async getScheduleLocked(): Promise<boolean> {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: keys.scheduleLock, ConsistentRead: true }),
    );
    return Item?.locked === true;
  }

  async setScheduleLocked(locked: boolean, at: string) {
    await this.client.send(
      new PutCommand({ TableName: this.tableName, Item: { ...keys.scheduleLock, locked, updatedAt: at } }),
    );
  }

  async getEventEnd(): Promise<EventEndRecord | undefined> {
    const { Item } = await this.client.send(
      new GetCommand({ TableName: this.tableName, Key: keys.eventEnd, ConsistentRead: true }),
    );
    return Item ? { endedAt: Item.endedAt, counts: Item.counts ?? {} } : undefined;
  }

  async putEventEnd(record: EventEndRecord) {
    try {
      await this.client.send(
        new PutCommand({
          TableName: this.tableName,
          Item: { ...keys.eventEnd, ...record },
          ConditionExpression: "attribute_not_exists(PK)",
        }),
      );
    } catch (e) {
      if (isConditionalCheckFailed(e)) throw new InvalidStateError();
      throw e;
    }
  }

  async deleteEventEnd() {
    await this.client.send(new DeleteCommand({ TableName: this.tableName, Key: keys.eventEnd }));
  }

  /** 写真の状態を from → to に変え、同じトランザクションでアップロード者のカウンタを更新する */
  private async transition(
    photoId: string,
    from: PhotoRecordStatus,
    to: PhotoRecordStatus,
    reviewedAt: string,
    counters: Partial<Record<"uploadCount" | "approvedCount", number>>,
  ): Promise<PhotoRecord> {
    const photo = await this.getPhoto(photoId);
    if (!photo) throw new NotFoundError();
    if (photo.status !== from) throw new InvalidStateError();
    const entries = Object.entries(counters);
    try {
      await this.transactWithRetry(
        new TransactWriteCommand({
          TransactItems: [
            {
              Update: {
                TableName: this.tableName,
                Key: keys.photo(photoId),
                UpdateExpression: "SET #status = :to, GSI1PK = :gsi1pk, reviewedAt = :reviewedAt",
                ConditionExpression: "#status = :from",
                ExpressionAttributeNames: { "#status": "status" },
                ExpressionAttributeValues: {
                  ":to": to,
                  ":gsi1pk": `PHOTOS#${to}`,
                  ":reviewedAt": reviewedAt,
                  ":from": from,
                },
              },
            },
            {
              Update: {
                TableName: this.tableName,
                Key: keys.user(photo.uploaderId),
                UpdateExpression: `ADD ${entries.map(([attr]) => `${attr} :${attr}`).join(", ")}`,
                ExpressionAttributeValues: Object.fromEntries(entries.map(([attr, delta]) => [`:${attr}`, delta])),
              },
            },
          ],
        }),
      );
    } catch (e) {
      if (conditionFailures(e)?.[0]) throw new InvalidStateError();
      throw e;
    }
    return { ...photo, status: to, reviewedAt };
  }

  /** 通し番号カウンタを count だけ進め、採番後の最大値を返す */
  private async allocateLabels(count: number): Promise<number> {
    const { Attributes } = await this.client.send(
      new UpdateCommand({
        TableName: this.tableName,
        Key: keys.tokenLabelCounter,
        UpdateExpression: "ADD #value :n",
        ExpressionAttributeNames: { "#value": "value" },
        ExpressionAttributeValues: { ":n": count },
        ReturnValues: "UPDATED_NEW",
      }),
    );
    return Number(Attributes?.value);
  }

  private async queryGsi1(pk: string): Promise<Record<string, unknown>[]> {
    return this.queryAll({
      IndexName: GSI1,
      KeyConditionExpression: "GSI1PK = :pk",
      ExpressionAttributeValues: { ":pk": pk },
    });
  }

  /** ページングをたどって条件に合うアイテムをすべて返す */
  private async queryAll(
    input: Omit<QueryCommandInput, "TableName" | "ExclusiveStartKey">,
  ): Promise<Record<string, unknown>[]> {
    const items: Record<string, unknown>[] = [];
    let ExclusiveStartKey: QueryCommandInput["ExclusiveStartKey"];
    do {
      const page = await this.client.send(new QueryCommand({ ...input, TableName: this.tableName, ExclusiveStartKey }));
      items.push(...(page.Items ?? []));
      ExclusiveStartKey = page.LastEvaluatedKey;
    } while (ExclusiveStartKey);
    return items;
  }
}

function tokenItem(r: TokenRecord, labelNumber: number) {
  return {
    ...keys.token(r.token),
    GSI1PK: "TOKENS",
    // 表示用 label は 3 桁だが、1000 件を超えても並ぶよう GSI のソートキーは 6 桁にする
    GSI1SK: String(labelNumber).padStart(6, "0"),
    ...r,
  };
}

function photoItem(photo: PhotoRecord) {
  const sortKey = `${photo.createdAt}#${photo.photoId}`;
  return {
    ...keys.photo(photo.photoId),
    GSI1PK: `PHOTOS#${photo.status}`,
    GSI1SK: sortKey,
    GSI2PK: `USER#${photo.uploaderId}`,
    GSI2SK: sortKey,
    ...photo,
  };
}

function toPhotoRecord(item: Record<string, unknown>): PhotoRecord {
  return {
    photoId: item.photoId as string,
    uploaderId: item.uploaderId as string,
    status: item.status as PhotoRecordStatus,
    favoriteCount: Number(item.favoriteCount ?? 0),
    createdAt: item.createdAt as string,
    reviewedAt: item.reviewedAt as string | undefined,
  };
}

function prizeItem(prize: PrizeRecord) {
  return { ...keys.prize(prize.prizeId), GSI1PK: "PRIZES", GSI1SK: `${prize.createdAt}#${prize.prizeId}`, ...prize };
}

function toPrizeRecord(item: Record<string, unknown>): PrizeRecord {
  return {
    prizeId: item.prizeId as string,
    name: item.name as string,
    description: item.description as string | undefined,
    adminNote: item.adminNote as string | undefined,
    quantity: Number(item.quantity ?? 0),
    positions: ((item.positions ?? []) as unknown[]).map(Number),
    imageId: item.imageId as string | undefined,
    createdAt: item.createdAt as string,
    updatedAt: item.updatedAt as string,
  };
}

function toRoundRecord(item: Record<string, unknown>): RoundRecord {
  const timeLimitSeconds = readTimeLimitSeconds(item);
  return {
    roundId: item.roundId as string,
    name: item.name as string,
    gameIds: (item.gameIds ?? []) as string[],
    status: item.status as GameStatus,
    position: Number(item.position ?? 0),
    createdAt: item.createdAt as string,
    updatedAt: item.updatedAt as string,
    openedAt: item.openedAt as string | undefined,
    confirmedAt: item.confirmedAt as string | undefined,
    ...(item.mode === "sequential" ? { mode: "sequential" as const } : {}),
    ...(timeLimitSeconds !== undefined ? { timeLimitSeconds } : {}),
    ...(typeof item.questionOpenedAt === "string" ? { questionOpenedAt: item.questionOpenedAt } : {}),
    ...(Number(item.revealSeconds) > 0 ? { revealSeconds: Number(item.revealSeconds) } : {}),
  };
}

function toGameRecord(item: Record<string, unknown>): GameRecord {
  return {
    gameId: item.gameId as string,
    // 形式を持つ前に作ったゲームと、この版が知らない形式（新しい版で作った後に戻したとき）は結果入力として読む。
    // 形式ごとの表（GAME_FORMAT_RULES・GAME_SCORING）に無い形式で、点数の計算や一覧が失敗しないように
    format: GAME_FORMATS.includes(item.format as GameFormat) ? (item.format as GameFormat) : "result",
    name: item.name as string,
    description: (item.description as string | undefined) ?? "",
    status: item.status as GameStatus,
    imageId: item.imageId as string | undefined,
    answerText: (item.answerText as string | undefined) || undefined,
    answerImageId: item.answerImageId as string | undefined,
    choices: ((item.choices ?? []) as Record<string, unknown>[]).map((c) => ({
      choiceId: c.choiceId as string,
      text: c.text as string,
      points: Number(c.points ?? 0),
      imageId: c.imageId as string | undefined,
    })),
    ranks: ((item.ranks ?? []) as Record<string, unknown>[]).map((r) => ({
      from: Number(r.from),
      to: Number(r.to),
      points: Number(r.points ?? 0),
    })),
    correctNumber: item.correctNumber === undefined ? undefined : Number(item.correctNumber),
    overIsOut: item.overIsOut === true ? true : undefined,
    voterPoints: Number(item.voterPoints ?? 0),
    majorityPoints: Number(item.majorityPoints ?? 0),
    minorityPoints: Number(item.minorityPoints ?? 0),
    responderPoints: Number(item.responderPoints ?? 0),
    audiencePoints: Number(item.audiencePoints ?? 0),
    audienceAll: item.audienceAll === false ? false : undefined,
    audienceIds: Array.isArray(item.audienceIds) ? (item.audienceIds as unknown[]).map(String) : undefined,
    responderId: item.responderId as string | undefined,
    verdict: CHALLENGE_VERDICTS.find((v) => v === item.verdict),
    keyword: item.keyword as string | undefined,
    keywordAliases: Array.isArray(item.keywordAliases) ? (item.keywordAliases as unknown[]).map(String) : undefined,
    keywordMaxAttempts: item.keywordMaxAttempts === undefined ? undefined : Number(item.keywordMaxAttempts),
    drawOrder: item.drawOrder as string[] | undefined,
    slots: ((item.slots ?? []) as Record<string, unknown>[]).map((s) => ({
      slotId: s.slotId as string,
      name: s.name as string,
      points: Number(s.points ?? 0),
      userIds: ((s.userIds ?? []) as unknown[]).map(String),
    })),
    createdAt: item.createdAt as string,
    updatedAt: item.updatedAt as string,
    openedAt: item.openedAt as string | undefined,
    answersFrom: item.answersFrom as string | undefined,
    confirmedAt: item.confirmedAt as string | undefined,
  };
}

function toGameAnswerRecord(item: Record<string, unknown>): GameAnswerRecord {
  return {
    gameId: item.gameId as string,
    userId: item.userId as string,
    choiceId: item.choiceId as string | undefined,
    choiceIds: Array.isArray(item.choiceIds) ? (item.choiceIds as unknown[]).map(String) : undefined,
    value: item.value === undefined ? undefined : Number(item.value),
    targetUserId: item.targetUserId as string | undefined,
    text: item.text as string | undefined,
    entry: item.entry === true ? true : undefined,
    role: CHALLENGE_ROLES.find((r) => r === item.role),
    missCount: item.missCount === undefined ? undefined : Number(item.missCount),
    answeredAt: item.answeredAt as string,
  };
}

/**
 * 保存済みの優先順を、今の項目に合わせる。知らない項目と重複を除き、足りない項目を既定の順で補う
 * （項目を足しても、保存済みの設定のまま保存できるように）。登録順で必ず差が付くので、
 * 足りないポイントの項目は登録順より前に入れる（後ろに入れると比べられることがない）
 */
export function normalizeTieBreakOrder(stored: unknown[]): TieBreakKey[] {
  const known = stored.filter((k): k is TieBreakKey => (TIE_BREAK_KEYS as readonly unknown[]).includes(k));
  const order = [...new Set(known)];
  const missing = TIE_BREAK_KEYS.filter((k) => k !== "registered" && !order.includes(k));
  const registered = order.indexOf("registered");
  if (registered < 0) return [...order, ...missing, "registered"];
  order.splice(registered, 0, ...missing);
  return order;
}

function toScheduleItemRecord(item: Record<string, unknown>): ScheduleItemRecord {
  return {
    itemId: item.itemId as string,
    title: item.title as string,
    detail: (item.detail as string | undefined) ?? "",
    startMinute: Number(item.startMinute ?? 0),
    durationMinutes: Number(item.durationMinutes ?? 0),
    ...(item.column === undefined || item.column === null ? {} : { column: Number(item.column) }),
    ...(item.hidden === true ? { hidden: true } : {}),
    ...(isScheduleColor(item.color) ? { color: item.color } : {}),
    ...(typeof item.columnName === "string" && item.columnName ? { columnName: item.columnName } : {}),
    ...(typeof item.roundId === "string" && item.roundId ? { roundId: item.roundId } : {}),
    createdAt: item.createdAt as string,
    updatedAt: item.updatedAt as string,
  };
}

function encodeCursor(key: Record<string, unknown> | undefined): string | undefined {
  return key ? Buffer.from(JSON.stringify(key)).toString("base64url") : undefined;
}

/**
 * 写真の一覧の続きを読む位置（cursor）を DynamoDB の開始キーに戻す。cursor は参加者から送られるので、
 * 写真のキー（PK が PHOTO#…、SK が META）で、この一覧（GSI1PK）のもので、PK・SK・GSI1PK・GSI1SK の文字列だけでなければ
 * InvalidCursorError にする
 */
function decodePhotoCursor(cursor: string | undefined, gsi1pk: string): Record<string, unknown> | undefined {
  if (!cursor) return undefined;
  let key: unknown;
  try {
    key = JSON.parse(Buffer.from(cursor, "base64url").toString());
  } catch {
    throw new InvalidCursorError();
  }
  const names = ["PK", "SK", "GSI1PK", "GSI1SK"];
  const valid =
    typeof key === "object" &&
    key !== null &&
    !Array.isArray(key) &&
    Object.keys(key).length === names.length &&
    names.every((n) => typeof (key as Record<string, unknown>)[n] === "string") &&
    String((key as Record<string, unknown>).PK).startsWith("PHOTO#") &&
    (key as Record<string, unknown>).SK === "META" &&
    (key as Record<string, unknown>).GSI1PK === gsi1pk;
  if (!valid) throw new InvalidCursorError();
  return key as Record<string, unknown>;
}

function userItem(user: UserRecord) {
  return { ...keys.user(user.userId), GSI1PK: "USERS", GSI1SK: user.createdAt, ...user };
}

function toTokenRecord(item: Record<string, unknown>): TokenRecord {
  return {
    token: item.token as string,
    label: item.label as string,
    status: item.status as TokenRecord["status"],
    userId: item.userId as string | undefined,
    createdAt: item.createdAt as string,
    boundAt: item.boundAt as string | undefined,
  };
}

function toUserRecord(item: Record<string, unknown>): UserRecord {
  return {
    userId: item.userId as string,
    name: item.name as string,
    epithet: item.epithet as string,
    token: item.token as string | undefined,
    status: item.status as UserRecord["status"],
    uploadCount: Number(item.uploadCount ?? 0),
    approvedCount: Number(item.approvedCount ?? 0),
    favoritesGiven: Number(item.favoritesGiven ?? 0),
    favoritesReceived: Number(item.favoritesReceived ?? 0),
    ...(typeof item.pinHash === "string" ? { pinHash: item.pinHash } : {}),
    ...(item.pinFailures === undefined || item.pinFailures === null ? {} : { pinFailures: Number(item.pinFailures) }),
    ...(item.excluded === true ? { excluded: true } : {}),
    createdAt: item.createdAt as string,
    updatedAt: item.updatedAt as string,
  };
}

/** 他のトランザクションと同じアイテムを同時に更新して取り消されたか */
function isTransactionConflict(e: unknown): boolean {
  return (
    e instanceof TransactionCanceledException &&
    (e.CancellationReasons ?? []).some((r) => r.Code === "TransactionConflict") &&
    !conditionFailures(e)
  );
}

/**
 * トランザクションが条件チェックで失敗した場合、各アイテムが失敗したかどうかの配列を返す。
 * それ以外のエラーなら undefined。
 */
function conditionFailures(e: unknown): boolean[] | undefined {
  if (!(e instanceof TransactionCanceledException)) return undefined;
  const reasons = e.CancellationReasons ?? [];
  if (!reasons.some((r) => r.Code === "ConditionalCheckFailed")) return undefined;
  return reasons.map((r) => r.Code === "ConditionalCheckFailed");
}

function toAdminRecord(item: Record<string, unknown>): AdminRecord {
  return {
    adminId: String(item.adminId),
    email: String(item.email),
    role: item.role === "primary" ? "primary" : "admin",
    status: item.status === "active" ? "active" : "pending",
    createdAt: String(item.createdAt),
    activatedAt: item.activatedAt as string | undefined,
  };
}

function isConditionalCheckFailed(e: unknown): boolean {
  return e instanceof Error && e.name === "ConditionalCheckFailedException";
}

function definedOnly<T extends object>(obj: T): Partial<T> {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as Partial<T>;
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
