import {
  ConditionalCheckFailedException,
  DynamoDBClient,
  TransactionCanceledException,
} from "@aws-sdk/client-dynamodb";
import {
  BatchWriteCommand,
  DeleteCommand,
  DynamoDBDocumentClient,
  GetCommand,
  PutCommand,
  QueryCommand,
  TransactWriteCommand,
  UpdateCommand,
} from "@aws-sdk/lib-dynamodb";
import { mockClient } from "aws-sdk-client-mock";
import { beforeEach, describe, expect, it } from "vitest";
import { DynamoRepository } from "./dynamo-repository.js";
import {
  DEFAULT_SETTINGS,
  EpithetTakenError,
  FavoriteLimitError,
  GameAlreadyOpenError,
  InvalidCursorError,
  InvalidStateError,
  NotFoundError,
  type PhotoRecord,
  type PrizeRecord,
  TokenNotAvailableError,
  type UserRecord,
} from "./repository.js";

const ddb = mockClient(DynamoDBDocumentClient);
const repo = new DynamoRepository(DynamoDBDocumentClient.from(new DynamoDBClient({})), "table");

const user: UserRecord & { token: string } = {
  userId: "u1",
  name: "田中",
  epithet: "疾風の魔術師",
  token: "t".repeat(22),
  status: "active",
  uploadCount: 0,
  approvedCount: 0,
  favoritesGiven: 0,
  favoritesReceived: 0,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
};

function canceled(codes: string[]) {
  return new TransactionCanceledException({
    message: "canceled",
    $metadata: {},
    CancellationReasons: codes.map((Code) => ({ Code })),
  });
}

describe("DynamoRepository", () => {
  beforeEach(() => ddb.reset());

  describe("設定", () => {
    it("保存済みの優先順は、知らない項目（以前あった quiz など）・重複を除き、足りない項目を既定の順で補う（登録順は最後）", async () => {
      ddb.on(GetCommand).resolves({ Item: { tieBreakOrder: ["favoriteReceived", "quiz", "x", "upload", "upload"] } });
      expect((await repo.getSettings()).tieBreakOrder).toEqual([
        "favoriteReceived",
        "upload",
        "favoriteGiven",
        "game",
        "registered",
      ]);
    });

    it("登録順を保存済みなら、足りないポイントの項目（後から加えたゲームなど）は登録順の前に入れる", async () => {
      ddb.on(GetCommand).resolves({
        Item: { tieBreakOrder: ["favoriteGiven", "registered", "upload", "favoriteReceived"] },
      });
      expect((await repo.getSettings()).tieBreakOrder).toEqual([
        "favoriteGiven",
        "game",
        "registered",
        "upload",
        "favoriteReceived",
      ]);
    });

    it("保存されていない項目は既定値で補う", async () => {
      ddb.on(GetCommand).resolves({ Item: { moderation: "post", uploadPoints: 3 } });
      expect(await repo.getSettings()).toEqual({ ...DEFAULT_SETTINGS, moderation: "post", uploadPoints: 3 });
    });
  });

  describe("QR コードのカードの画像（#413）", () => {
    it("設定とは別の 1 つの項目に保存し、外すと ID を持たない", async () => {
      ddb.on(PutCommand).resolves({});
      await repo.setQrImageId("img1", "2026-01-01T18:00:00.000Z");
      await repo.setQrImageId(undefined, "2026-01-01T19:00:00.000Z");
      expect(ddb.commandCalls(PutCommand).map((call) => call.args[0].input.Item)).toEqual([
        { PK: "QR_IMAGE", SK: "GLOBAL", imageId: "img1", updatedAt: "2026-01-01T18:00:00.000Z" },
        { PK: "QR_IMAGE", SK: "GLOBAL", updatedAt: "2026-01-01T19:00:00.000Z" },
      ]);
      ddb.on(GetCommand).resolves({ Item: { PK: "QR_IMAGE", SK: "GLOBAL", imageId: "img1" } });
      expect(await repo.getQrImageId()).toBe("img1");
      ddb.on(GetCommand).resolves({});
      expect(await repo.getQrImageId()).toBeUndefined();
    });
  });

  describe("スケジュールのロック（#379）", () => {
    it("ロックの状態を 1 つの項目に保存し、読むときは記録が無ければロックしていない", async () => {
      ddb.on(PutCommand).resolves({});
      await repo.setScheduleLocked(true, "2026-01-01T18:00:00.000Z");
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input).toMatchObject({
        Item: { PK: "SCHEDULE_LOCK", SK: "GLOBAL", locked: true, updatedAt: "2026-01-01T18:00:00.000Z" },
      });
      ddb.on(GetCommand).resolves({ Item: { PK: "SCHEDULE_LOCK", SK: "GLOBAL", locked: true } });
      expect(await repo.getScheduleLocked()).toBe(true);
      expect(ddb.commandCalls(GetCommand)[0]!.args[0].input).toMatchObject({
        Key: { PK: "SCHEDULE_LOCK", SK: "GLOBAL" },
        ConsistentRead: true,
      });
      ddb.on(GetCommand).resolves({});
      expect(await repo.getScheduleLocked()).toBe(false);
    });
  });

  describe("イベントの終了", () => {
    const record = {
      endedAt: "2026-01-01T21:00:00.000Z",
      counts: { u1: { approvedCount: 2, favoritesReceived: 1, favoritesGiven: 3 } },
    };

    it("無いときだけ作る（既に終了していれば InvalidStateError）。読むと時刻と数が入る", async () => {
      ddb.on(PutCommand).resolves({});
      await repo.putEventEnd(record);
      const put = ddb.commandCalls(PutCommand)[0]!.args[0].input;
      expect(put).toMatchObject({
        Item: { PK: "EVENT", SK: "END", ...record },
        ConditionExpression: "attribute_not_exists(PK)",
      });

      ddb.on(PutCommand).rejects(new ConditionalCheckFailedException({ message: "x", $metadata: {} }));
      await expect(repo.putEventEnd(record)).rejects.toBeInstanceOf(InvalidStateError);

      ddb.on(GetCommand).resolves({ Item: { PK: "EVENT", SK: "END", ...record } });
      expect(await repo.getEventEnd()).toEqual(record);
      ddb.on(GetCommand).resolves({});
      expect(await repo.getEventEnd()).toBeUndefined();
    });

    it("取り消すと消す", async () => {
      ddb.on(DeleteCommand).resolves({});
      await repo.deleteEventEnd();
      expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.Key).toEqual({ PK: "EVENT", SK: "END" });
    });
  });

  describe("registerUser", () => {
    it("トークン紐づけ・ユーザ作成・二つ名ロックを 1 トランザクションで書く", async () => {
      ddb.on(TransactWriteCommand).resolves({});
      await repo.registerUser(user);

      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Update).toMatchObject({
        Key: { PK: `TOKEN#${user.token}`, SK: "META" },
        ConditionExpression: "#status = :unbound",
      });
      expect(items[1]!.Put).toMatchObject({
        Item: { PK: "USER#u1", SK: "PROFILE", GSI1PK: "USERS", name: "田中" },
        ConditionExpression: "attribute_not_exists(PK)",
      });
      expect(items[2]!.Put).toMatchObject({
        Item: { PK: "EPITHET#疾風の魔術師", SK: "LOCK", userId: "u1" },
      });
    });

    it("同時登録で TransactionConflict により取り消されたら再実行し、成功すれば登録できる", async () => {
      ddb
        .on(TransactWriteCommand)
        .rejectsOnce(canceled(["TransactionConflict", "None", "None"]))
        .resolves({});
      await repo.registerUser(user);
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    });

    it("再実行で先の登録が済んでいれば、トークンの条件チェックに失敗して TokenNotAvailableError", async () => {
      ddb
        .on(TransactWriteCommand)
        .rejectsOnce(canceled(["TransactionConflict", "None", "None"]))
        .rejects(canceled(["ConditionalCheckFailed", "None", "None"]));
      await expect(repo.registerUser(user)).rejects.toBeInstanceOf(TokenNotAvailableError);
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    });

    it("同じ二つ名の取り合いで取り消された後、再実行で二つ名の条件チェックに失敗すると EpithetTakenError", async () => {
      ddb
        .on(TransactWriteCommand)
        .rejectsOnce(canceled(["None", "None", "TransactionConflict"]))
        .rejects(canceled(["None", "None", "ConditionalCheckFailed"]));
      await expect(repo.registerUser(user)).rejects.toBeInstanceOf(EpithetTakenError);
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    });

    it("取り消され続けたら回数を限って諦め、例外のまま投げる", async () => {
      ddb.on(TransactWriteCommand).rejects(canceled(["TransactionConflict", "None", "None"]));
      await expect(repo.registerUser(user)).rejects.toBeInstanceOf(TransactionCanceledException);
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(5);
    });

    it("トークンの条件チェック失敗は TokenNotAvailableError", async () => {
      ddb.on(TransactWriteCommand).rejects(canceled(["ConditionalCheckFailed", "None", "None"]));
      await expect(repo.registerUser(user)).rejects.toBeInstanceOf(TokenNotAvailableError);
    });

    it("二つ名ロックの条件チェック失敗は EpithetTakenError", async () => {
      ddb.on(TransactWriteCommand).rejects(canceled(["None", "None", "ConditionalCheckFailed"]));
      await expect(repo.registerUser(user)).rejects.toBeInstanceOf(EpithetTakenError);
    });

    it("ランキング・景品の対象外は、true なら保存し、false なら項目ごと消し、省けば変えない（#397）", async () => {
      ddb.on(GetCommand).resolves({ Item: user });
      ddb.on(UpdateCommand).resolves({ Attributes: { ...user, excluded: true } });
      expect((await repo.updateUser("u1", { excluded: true }, "t")).excluded).toBe(true);
      await repo.updateUser("u1", { excluded: false }, "t");
      await repo.updateUser("u1", { name: "鈴木" }, "t");
      const [set, removed, kept] = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
      expect(set).toMatchObject({
        UpdateExpression: "SET updatedAt = :updatedAt, excluded = :excluded",
        ExpressionAttributeValues: { ":excluded": true },
      });
      expect(removed!.UpdateExpression).toBe("SET updatedAt = :updatedAt REMOVE excluded");
      expect(kept!.UpdateExpression).not.toContain("excluded");

      // 対象外でなければ、読み出したユーザに excluded を付けない
      ddb.reset();
      ddb.on(UpdateCommand).resolves({ Attributes: { ...user } });
      ddb.on(GetCommand).resolves({ Item: user });
      expect(await repo.updateUser("u1", { excluded: false }, "t")).not.toHaveProperty("excluded");

      // 二つ名も変える（トランザクションの）経路でも同じ
      ddb.reset();
      ddb.on(GetCommand).resolves({ Item: { ...user, excluded: true } });
      ddb.on(TransactWriteCommand).resolves({});
      const renamed = await repo.updateUser("u1", { epithet: "宴の幹事", excluded: false }, "t");
      expect(renamed).toMatchObject({ epithet: "宴の幹事" });
      expect(renamed).not.toHaveProperty("excluded");
      const [update] = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(update!.Update!.UpdateExpression).toBe("SET updatedAt = :updatedAt, epithet = :epithet REMOVE excluded");
    });
  });

  describe("暗証番号", () => {
    const failed = () => new ConditionalCheckFailedException({ message: "failed", $metadata: {} });

    it("試す前に、ロック中でないときだけ回数を 1 つ増やす。ロック中なら false", async () => {
      ddb.on(UpdateCommand).resolves({});
      await expect(repo.reservePinAttempt("U1", 5)).resolves.toBe(true);
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        Key: { PK: "USER#U1", SK: "PROFILE" },
        UpdateExpression: "ADD pinFailures :one",
        ConditionExpression: "attribute_exists(PK) AND (attribute_not_exists(pinFailures) OR pinFailures < :max)",
        ExpressionAttributeValues: { ":one": 1, ":max": 5 },
      });
      ddb.reset();
      ddb.on(UpdateCommand).rejects(failed());
      await expect(repo.reservePinAttempt("U1", 5)).resolves.toBe(false);
    });

    it("決めるときは回数も 0 に戻す。まだ決めていない人だけに決めるときは条件を付け、決まっていれば false", async () => {
      ddb.on(UpdateCommand).resolves({});
      await expect(repo.setUserPin("U1", "scrypt$a$b", true)).resolves.toBe(true);
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        UpdateExpression: "SET pinHash = :hash, pinFailures = :zero",
        ConditionExpression: "attribute_exists(PK) AND #status = :active AND attribute_not_exists(pinHash)",
        ExpressionAttributeValues: { ":hash": "scrypt$a$b", ":zero": 0, ":active": "active" },
      });
      ddb.reset();
      ddb.on(UpdateCommand).rejects(failed());
      await expect(repo.setUserPin("U1", "scrypt$a$b", true)).resolves.toBe(false);
    });

    it("回数を戻す・消すと、変えた後のユーザを返す。無いユーザは NotFoundError。読むと番号と回数が入る", async () => {
      const attrs = {
        userId: "U1",
        name: "田中",
        epithet: "e",
        status: "active",
        pinHash: "scrypt$a$b",
        pinFailures: 0,
      };
      ddb.on(UpdateCommand).resolves({ Attributes: attrs });
      expect(await repo.resetPinFailures("U1")).toMatchObject({ pinHash: "scrypt$a$b", pinFailures: 0 });
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        UpdateExpression: "SET pinFailures = :zero",
        ConditionExpression: "attribute_exists(PK)",
      });
      ddb.reset();
      ddb.on(UpdateCommand).resolves({ Attributes: { userId: "U1", name: "田中", epithet: "e", status: "active" } });
      const cleared = await repo.clearUserPin("U1");
      expect(cleared).not.toHaveProperty("pinHash");
      expect(cleared).not.toHaveProperty("pinFailures");
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.UpdateExpression).toBe("REMOVE pinHash, pinFailures");
      ddb.reset();
      ddb.on(UpdateCommand).rejects(failed());
      await expect(repo.clearUserPin("U1")).rejects.toBeInstanceOf(NotFoundError);
      await expect(repo.resetPinFailures("U1")).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe("createTokens", () => {
    it("カウンタから通し番号を採番し、25 件ずつ書き込む", async () => {
      ddb.on(UpdateCommand).resolves({ Attributes: { value: 40 } });
      ddb.on(BatchWriteCommand).resolves({});

      const tokens = Array.from({ length: 30 }, (_, i) => `token-${i}`);
      const records = await repo.createTokens(tokens, "2026-01-01T00:00:00.000Z");

      expect(records[0]!.label).toBe("011");
      expect(records[29]!.label).toBe("040");
      const batches = ddb.commandCalls(BatchWriteCommand).map((c) => c.args[0].input.RequestItems!.table!);
      expect(batches.map((b) => b.length)).toEqual([25, 5]);
      expect(batches[0]![0]!.PutRequest!.Item).toMatchObject({ GSI1PK: "TOKENS", GSI1SK: "000011" });
    });

    it("未処理分を再送する", async () => {
      ddb.on(UpdateCommand).resolves({ Attributes: { value: 1 } });
      const unprocessed = [{ PutRequest: { Item: { PK: "TOKEN#x" } } }];
      ddb
        .on(BatchWriteCommand)
        .resolvesOnce({ UnprocessedItems: { table: unprocessed } })
        .resolves({});

      await repo.createTokens(["x"], "2026-01-01T00:00:00.000Z");
      const calls = ddb.commandCalls(BatchWriteCommand);
      expect(calls).toHaveLength(2);
      expect(calls[1]!.args[0].input.RequestItems!.table).toEqual(unprocessed);
    });
  });

  describe("管理者のログインの試行回数", () => {
    const attempt = {
      window: "2026-11-24T10:00:00.000Z",
      source: "203.0.113.1",
      maxPerSource: 10,
      maxTotal: 50,
      expiresAt: 1_800_000_000,
    };

    it("接続元ごとと全体の回数を、上限に達していないときだけ 1 つのトランザクションで増やす", async () => {
      ddb.on(TransactWriteCommand).resolves({});
      await expect(repo.reserveAdminLoginAttempt(attempt)).resolves.toBe(true);
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items.map((i) => i.Update)).toMatchObject([
        {
          Key: { PK: "ADMIN_LOGIN", SK: "2026-11-24T10:00:00.000Z#SRC#203.0.113.1" },
          UpdateExpression: "ADD attempts :one SET expiresAt = :expiresAt",
          ConditionExpression: "attribute_not_exists(attempts) OR attempts < :max",
          ExpressionAttributeValues: { ":one": 1, ":max": 10, ":expiresAt": 1_800_000_000 },
        },
        {
          Key: { PK: "ADMIN_LOGIN", SK: "2026-11-24T10:00:00.000Z#ALL" },
          ExpressionAttributeValues: { ":one": 1, ":max": 50, ":expiresAt": 1_800_000_000 },
        },
      ]);
    });

    it("どちらかが上限に達していれば（条件チェックの失敗）、数えずに false", async () => {
      ddb.on(TransactWriteCommand).rejects(canceled(["None", "ConditionalCheckFailed"]));
      await expect(repo.reserveAdminLoginAttempt(attempt)).resolves.toBe(false);
    });

    it("合っていたら、接続元の記録を消し、全体からその分を引く（記録が無ければ引かない）", async () => {
      ddb.on(DeleteCommand).resolves({});
      ddb.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: "failed", $metadata: {} }));
      await expect(repo.releaseAdminLoginAttempt(attempt.window, attempt.source, 2)).resolves.toBeUndefined();
      expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input.Key).toEqual({
        PK: "ADMIN_LOGIN",
        SK: "2026-11-24T10:00:00.000Z#SRC#203.0.113.1",
      });
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        Key: { PK: "ADMIN_LOGIN", SK: "2026-11-24T10:00:00.000Z#ALL" },
        UpdateExpression: "ADD attempts :minus",
        ConditionExpression: "attempts >= :count",
        ExpressionAttributeValues: { ":minus": -2, ":count": 2 },
      });
    });

    it("解除では、管理者のログインの記録だけをすべて消す", async () => {
      const items = [
        { PK: "ADMIN_LOGIN", SK: "2026-11-24T10:00:00.000Z#ALL" },
        { PK: "ADMIN_LOGIN", SK: "2026-11-24T10:00:00.000Z#SRC#203.0.113.1" },
      ];
      ddb.on(QueryCommand).resolves({ Items: items });
      ddb.on(BatchWriteCommand).resolves({});
      await expect(repo.clearAdminLoginAttempts()).resolves.toBe(2);
      expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({
        KeyConditionExpression: "PK = :pk",
        ExpressionAttributeValues: { ":pk": "ADMIN_LOGIN" },
      });
      expect(ddb.commandCalls(BatchWriteCommand)[0]!.args[0].input.RequestItems!.table).toEqual(
        items.map((Key) => ({ DeleteRequest: { Key } })),
      );
    });
  });

  describe("管理者（#502）", () => {
    const failed = new ConditionalCheckFailedException({ message: "failed", $metadata: {} });

    it("登録は同じアドレスが無いときだけ。あれば false", async () => {
      const admin = {
        adminId: "A1",
        email: "a@example.com",
        role: "admin",
        status: "pending",
        createdAt: "2026-01-01T00:00:00.000Z",
      } as const;
      ddb.on(PutCommand).resolves({});
      await expect(repo.addAdmin(admin)).resolves.toBe(true);
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input).toMatchObject({
        Item: { PK: "ADMIN", SK: "a@example.com", ...admin },
        ConditionExpression: "attribute_not_exists(PK)",
      });
      ddb.on(PutCommand).rejects(failed);
      await expect(repo.addAdmin(admin)).resolves.toBe(false);
    });

    it("削除は、登録し直されていない、プライマリーでない人だけ", async () => {
      ddb.on(DeleteCommand).rejects(failed);
      await expect(repo.deleteAdmin("a@example.com", "A1")).resolves.toBe(false);
      expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input).toMatchObject({
        Key: { PK: "ADMIN", SK: "a@example.com" },
        ConditionExpression: "adminId = :adminId AND #role <> :primary",
        ExpressionAttributeValues: { ":adminId": "A1", ":primary": "primary" },
      });
    });

    it("プライマリー管理者を決めると、前のプライマリー管理者だけを同時に消す", async () => {
      ddb.on(QueryCommand).resolves({
        Items: [
          { adminId: "A1", email: "old@example.com", role: "primary", status: "active", createdAt: "1" },
          { adminId: "A2", email: "a@example.com", role: "admin", status: "active", createdAt: "2" },
        ],
      });
      ddb.on(TransactWriteCommand).resolves({});
      await expect(repo.setPrimaryAdmin("new@example.com", "A3", "3")).resolves.toEqual(["old@example.com"]);
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items).toHaveLength(2);
      expect(items[0]!.Update!.Key).toEqual({ PK: "ADMIN", SK: "new@example.com" });
      expect(items[1]!.Delete!.Key).toEqual({ PK: "ADMIN", SK: "old@example.com" });
    });
  });

  it("復旧用のコードは、同じコードの記録を消せたときだけ使える（#505）", async () => {
    ddb
      .on(DeleteCommand)
      .resolvesOnce({})
      .rejects(new ConditionalCheckFailedException({ $metadata: {}, message: "" }));
    await expect(repo.takeAdminRecovery("hash")).resolves.toBe(true);
    await expect(repo.takeAdminRecovery("hash")).resolves.toBe(false);
    expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input).toMatchObject({
      Key: { PK: "ADMIN_RECOVERY", SK: "META" },
      ConditionExpression: "codeHash = :codeHash",
      ExpressionAttributeValues: { ":codeHash": "hash" },
    });
  });

  describe("写真のアップロード枠の発行数", () => {
    it("上限に達していないときだけ、区切りの記録を 1 つ増やす。達していれば false", async () => {
      ddb.on(UpdateCommand).resolves({});
      await expect(repo.reserveUploadSlot("U1", "2026-11-24T10:00:00.000Z", 30, 1_800_000_000)).resolves.toBe(true);
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        Key: { PK: "USER#U1", SK: "UPLOADS#2026-11-24T10:00:00.000Z" },
        UpdateExpression: "ADD issued :one SET expiresAt = :expiresAt",
        ConditionExpression: "attribute_not_exists(issued) OR issued < :max",
        ExpressionAttributeValues: { ":one": 1, ":max": 30, ":expiresAt": 1_800_000_000 },
      });
      ddb.reset();
      ddb.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: "failed", $metadata: {} }));
      await expect(repo.reserveUploadSlot("U1", "2026-11-24T10:00:00.000Z", 30, 1_800_000_000)).resolves.toBe(false);
    });
  });

  describe("写真", () => {
    const photo: PhotoRecord = {
      photoId: "P1",
      uploaderId: "u1",
      status: "pending",
      favoriteCount: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    it("createPhoto は写真の作成とアップロード数の加算を 1 トランザクションで行い、重複は false", async () => {
      ddb
        .on(TransactWriteCommand)
        .resolvesOnce({})
        .rejectsOnce(canceled(["ConditionalCheckFailed", "None"]));
      expect(await repo.createPhoto(photo)).toBe(true);
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Put!.Item).toMatchObject({
        PK: "PHOTO#P1",
        GSI1PK: "PHOTOS#pending",
        GSI1SK: "2026-01-01T00:00:00.000Z#P1",
        GSI2PK: "USER#u1",
      });
      expect(items[1]!.Update!.UpdateExpression).toBe("ADD uploadCount :one");

      expect(await repo.createPhoto(photo)).toBe(false);
    });

    it("同じユーザのカウンタへの同時更新で取り消されても再実行する（どのトランザクションも同じ）", async () => {
      ddb
        .on(TransactWriteCommand)
        .rejectsOnce(canceled(["None", "TransactionConflict"]))
        .resolves({});
      expect(await repo.createPhoto(photo)).toBe(true);
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(2);
    });

    it("即時公開の写真は approvedCount も加算する", async () => {
      ddb.on(TransactWriteCommand).resolves({});
      await repo.createPhoto({ ...photo, status: "approved" });
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[1]!.Update!.UpdateExpression).toBe("ADD uploadCount :one, approvedCount :one");
    });

    it("写真は、consistent を付けたときだけ強い整合性で読む", async () => {
      ddb.on(GetCommand).resolves({ Item: { ...photo } });
      await repo.getPhoto("P1");
      await repo.getPhoto("P1", { consistent: true });
      expect(ddb.commandCalls(GetCommand)[0]!.args[0].input.ConsistentRead).toBeUndefined();
      expect(ddb.commandCalls(GetCommand)[1]!.args[0].input.ConsistentRead).toBe(true);
    });

    it("承認は状態と GSI を更新し approvedCount を加算する。pending 以外は InvalidStateError", async () => {
      ddb.on(GetCommand).resolves({ Item: { ...photo } });
      ddb.on(TransactWriteCommand).resolves({});
      const approved = await repo.approvePhoto("P1", "2026-01-02T00:00:00.000Z");
      expect(approved.status).toBe("approved");
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Update!.ExpressionAttributeValues).toMatchObject({ ":gsi1pk": "PHOTOS#approved" });
      expect(items[1]!.Update).toMatchObject({
        UpdateExpression: "ADD approvedCount :approvedCount",
        ExpressionAttributeValues: { ":approvedCount": 1 },
      });

      ddb.on(GetCommand).resolves({ Item: { ...photo, status: "approved" } });
      await expect(repo.approvePhoto("P1", "x")).rejects.toBeInstanceOf(InvalidStateError);
    });

    it("一覧は新しい順で、続きはカーソルで受け渡す", async () => {
      const lastKey = { PK: "PHOTO#P1", SK: "META", GSI1PK: "PHOTOS#approved", GSI1SK: "x" };
      ddb
        .on(QueryCommand)
        .resolvesOnce({ Items: [{ ...photo, status: "approved" }], LastEvaluatedKey: lastKey })
        .resolvesOnce({ Items: [] });
      const page = await repo.listPhotosByStatus("approved", 30);
      expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({
        IndexName: "GSI1",
        ScanIndexForward: false,
        Limit: 30,
      });

      await repo.listPhotosByStatus("approved", 30, page.cursor);
      expect(ddb.commandCalls(QueryCommand)[1]!.args[0].input.ExclusiveStartKey).toEqual(lastKey);
    });

    it("続きを読む位置（cursor）が、この一覧のキーとして読めなければ InvalidCursorError（DynamoDB には送らない）", async () => {
      ddb.on(QueryCommand).resolves({ Items: [] });
      const encode = (v: unknown) => Buffer.from(JSON.stringify(v)).toString("base64url");
      const key = { PK: "PHOTO#P1", SK: "META", GSI1PK: "PHOTOS#approved", GSI1SK: "2026-01-01T00:00:00.000Z#P1" };
      const bad = [
        "!!!",
        Buffer.from("not json").toString("base64url"),
        encode([key]),
        encode({ ...key, GSI1PK: "PHOTOS#pending" }),
        encode({ ...key, GSI1PK: "USERS" }),
        encode({ PK: "PHOTO#P1", SK: "META", GSI1PK: "PHOTOS#approved" }),
        encode({ ...key, extra: "x" }),
        encode({ ...key, GSI1SK: 1 }),
        encode({ ...key, PK: "USER#u1" }),
        encode({ ...key, SK: "X" }),
      ];
      for (const cursor of bad) {
        await expect(repo.listPhotosByStatus("approved", 30, cursor)).rejects.toBeInstanceOf(InvalidCursorError);
      }
      expect(ddb.commandCalls(QueryCommand)).toHaveLength(0);
      await repo.listPhotosByStatus("approved", 30, encode(key));
      expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input.ExclusiveStartKey).toEqual(key);
    });
  });

  describe("削除", () => {
    it("公開済みの写真は記録を残したまま deleted にし、両方のカウンタを減らす", async () => {
      ddb.on(GetCommand).resolves({
        Item: { photoId: "P1", uploaderId: "u1", status: "approved", createdAt: "2026-01-01T00:00:00.000Z" },
      });
      ddb.on(TransactWriteCommand).resolves({});
      const deleted = await repo.deleteApprovedPhoto("P1", "2026-01-02T00:00:00.000Z");
      expect(deleted.status).toBe("deleted");
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Update!.ExpressionAttributeValues).toMatchObject({ ":to": "deleted", ":from": "approved" });
      expect(items[1]!.Update).toMatchObject({
        UpdateExpression: "ADD uploadCount :uploadCount, approvedCount :approvedCount",
        ExpressionAttributeValues: { ":uploadCount": -1, ":approvedCount": -1 },
      });
    });
  });

  describe("お気に入り", () => {
    const photo: PhotoRecord = {
      photoId: "P1",
      uploaderId: "u2",
      status: "approved",
      favoriteCount: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
    };

    it("お気に入りの作成と 3 つのカウンタの加算を 1 トランザクションで行い、上限は条件で守る", async () => {
      ddb.on(TransactWriteCommand).resolves({});
      await repo.addFavorite("u1", photo, 10, "2026-01-02T00:00:00.000Z");
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Put!.Item).toMatchObject({ PK: "USER#u1", SK: "FAV#P1", GSI1PK: "FAVS#P1" });
      expect(items[1]!.Update).toMatchObject({
        Key: { PK: "USER#u1", SK: "PROFILE" },
        UpdateExpression: "ADD favoritesGiven :one",
        ExpressionAttributeValues: { ":one": 1, ":limit": 10 },
      });
      expect(items[2]!.Update).toMatchObject({ Key: { PK: "PHOTO#P1" }, UpdateExpression: "ADD favoriteCount :one" });
      expect(items[3]!.Update).toMatchObject({
        Key: { PK: "USER#u2", SK: "PROFILE" },
        UpdateExpression: "ADD favoritesReceived :one",
      });
    });

    it("条件チェックの失敗箇所で、選択済み・上限・公開中でないを分ける", async () => {
      ddb
        .on(TransactWriteCommand)
        .rejectsOnce(canceled(["ConditionalCheckFailed", "None", "None", "None"]))
        .rejectsOnce(canceled(["None", "ConditionalCheckFailed", "None", "None"]))
        .rejectsOnce(canceled(["None", "None", "ConditionalCheckFailed", "None"]));
      await expect(repo.addFavorite("u1", photo, 10, "x")).resolves.toBeUndefined();
      await expect(repo.addFavorite("u1", photo, 10, "x")).rejects.toBeInstanceOf(FavoriteLimitError);
      await expect(repo.addFavorite("u1", photo, 10, "x")).rejects.toBeInstanceOf(InvalidStateError);
    });

    it("上限 0 なら（選択数の属性が無いユーザでも）選べない", async () => {
      await expect(repo.addFavorite("u1", photo, 0, "x")).rejects.toBeInstanceOf(FavoriteLimitError);
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    });

    it("アップロード者のユーザが無ければ選べない（ユーザのアイテムを作らない）", async () => {
      ddb.on(TransactWriteCommand).rejects(canceled(["None", "None", "None", "ConditionalCheckFailed"]));
      await expect(repo.addFavorite("u1", photo, 10, "x")).rejects.toBeInstanceOf(InvalidStateError);
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[3]!.Update!.ConditionExpression).toBe("attribute_exists(PK)");
    });

    it("同時更新で取り消されたら再実行する", async () => {
      ddb
        .on(TransactWriteCommand)
        .rejectsOnce(canceled(["None", "None", "TransactionConflict", "None"]))
        .rejectsOnce(canceled(["None", "None", "None", "TransactionConflict"]))
        .resolves({});
      await repo.addFavorite("u1", photo, 10, "x");
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(3);
    });

    it("写真のお気に入りをすべて外す。一覧に出ていない分があれば取り直す", async () => {
      ddb
        .on(GetCommand)
        .resolvesOnce({ Item: { PK: "PHOTO#P1", SK: "META", ...photo, status: "deleted", favoriteCount: 2 } })
        .resolvesOnce({ Item: { PK: "PHOTO#P1", SK: "META", ...photo, status: "deleted", favoriteCount: 1 } })
        .resolves({ Item: { PK: "PHOTO#P1", SK: "META", ...photo, status: "deleted", favoriteCount: 0 } });
      ddb
        .on(QueryCommand)
        .resolvesOnce({ Items: [{ userId: "u1" }] })
        .resolves({ Items: [{ userId: "u3" }] });
      ddb.on(TransactWriteCommand).resolves({});
      await repo.clearFavorites("P1");
      expect(ddb.commandCalls(GetCommand).every((c) => c.args[0].input.ConsistentRead)).toBe(true);
      expect(ddb.commandCalls(TransactWriteCommand).map((c) => c.args[0].input.TransactItems![0]!.Delete!.Key)).toEqual(
        [
          { PK: "USER#u1", SK: "FAV#P1" },
          { PK: "USER#u3", SK: "FAV#P1" },
        ],
      );
    });

    it("写真ごとのお気に入りを、選んだ人と時刻つきで返す", async () => {
      ddb.on(QueryCommand).resolves({
        Items: [{ userId: "u1", photoId: "P1", createdAt: "2026-01-02T00:00:00.000Z" }],
      });
      expect(await repo.listFavoritesOfPhoto("P1")).toEqual([
        { userId: "u1", photoId: "P1", createdAt: "2026-01-02T00:00:00.000Z" },
      ]);
      expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({
        IndexName: "GSI1",
        ExpressionAttributeValues: { ":pk": "FAVS#P1" },
      });
    });

    it("自分の写真は選べない", async () => {
      await expect(repo.addFavorite("u2", photo, 10, "x")).rejects.toBeInstanceOf(InvalidStateError);
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    });

    it("外すときは 3 つのカウンタを減らし、選んでいなければ何もしない", async () => {
      ddb
        .on(TransactWriteCommand)
        .resolvesOnce({})
        .rejectsOnce(canceled(["ConditionalCheckFailed", "None", "None", "None"]));
      await repo.removeFavorite("u1", photo);
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Delete).toMatchObject({ Key: { PK: "USER#u1", SK: "FAV#P1" } });
      expect(items.slice(1).map((i) => i.Update!.UpdateExpression)).toEqual([
        "ADD favoritesGiven :minus",
        "ADD favoriteCount :minus",
        "ADD favoritesReceived :minus",
      ]);
      await expect(repo.removeFavorite("u1", photo)).resolves.toBeUndefined();
    });
  });

  describe("スケジュール", () => {
    it("作成順に並べるため GSI1 に入れ、無い項目の更新・削除は NotFoundError", async () => {
      ddb.on(PutCommand).resolves({});
      const item = {
        itemId: "S1",
        title: "乾杯",
        detail: "",
        startMinute: 1095,
        durationMinutes: 10,
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      };
      await repo.createScheduleItem(item);
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input).toMatchObject({
        Item: { PK: "SCHEDULE#S1", SK: "META", GSI1PK: "SCHEDULE", GSI1SK: "2026-01-01T00:00:00.000Z#S1" },
        ConditionExpression: "attribute_not_exists(PK)",
      });
      ddb.on(QueryCommand).resolves({ Items: [{ PK: "SCHEDULE#S1", SK: "META", ...item }] });
      expect(await repo.listScheduleItems()).toEqual([item]);

      const failed = new ConditionalCheckFailedException({ message: "failed", $metadata: {} });
      ddb.on(UpdateCommand).rejects(failed);
      await expect(
        repo.updateScheduleItem("S1", { title: "x", detail: "", startMinute: 0, durationMinutes: 5 }, "t"),
      ).rejects.toBeInstanceOf(NotFoundError);
      ddb.on(DeleteCommand).rejects(failed);
      await expect(repo.deleteScheduleItem("S1")).rejects.toBeInstanceOf(NotFoundError);
    });

    it("列・見せるかは、直すときに送れば保存し、列・見せるかだけを変えるときは消された項目を飛ばす。読んだ値を返す", async () => {
      ddb
        .on(UpdateCommand)
        .resolves({ Attributes: { itemId: "S1", title: "x", startMinute: 0, durationMinutes: 5, column: 2 } });
      const updated = await repo.updateScheduleItem(
        "S1",
        { title: "x", detail: "", startMinute: 0, durationMinutes: 5, column: 2 },
        "t",
      );
      expect(updated.column).toBe(2);
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        UpdateExpression: expect.stringContaining(", #column = :column"),
        ExpressionAttributeNames: { "#column": "column" },
        ExpressionAttributeValues: { ":column": 2 },
      });
      // 列を送らなければ、列は変えない
      await repo.updateScheduleItem("S1", { title: "x", detail: "", startMinute: 0, durationMinutes: 5 }, "t");
      const second = ddb.commandCalls(UpdateCommand)[1]!.args[0].input;
      expect(second.UpdateExpression).not.toContain("#column");
      expect(second.ExpressionAttributeNames).not.toHaveProperty("#column");
      expect(second.UpdateExpression).not.toContain("#hidden");
      await repo.updateScheduleItem(
        "S1",
        { title: "x", detail: "", startMinute: 0, durationMinutes: 5, hidden: true },
        "t",
      );
      expect(ddb.commandCalls(UpdateCommand)[2]!.args[0].input).toMatchObject({
        UpdateExpression: expect.stringContaining(", #hidden = :hidden"),
        ExpressionAttributeNames: { "#hidden": "hidden" },
        ExpressionAttributeValues: { ":hidden": true },
      });

      ddb.reset();
      const failed = new ConditionalCheckFailedException({ message: "failed", $metadata: {} });
      ddb.on(UpdateCommand, { Key: { PK: "SCHEDULE#GONE", SK: "META" } }).rejects(failed);
      ddb.on(UpdateCommand, { Key: { PK: "SCHEDULE#S2", SK: "META" } }).resolves({});
      await expect(
        repo.setScheduleLayout([
          { itemId: "GONE", column: 0 },
          { itemId: "S2", column: 1 },
        ]),
      ).resolves.toBeUndefined();
      expect(ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input)).toContainEqual(
        expect.objectContaining({
          Key: { PK: "SCHEDULE#S2", SK: "META" },
          UpdateExpression: "SET #column = :column",
          ConditionExpression: "attribute_exists(PK)",
          ExpressionAttributeNames: { "#column": "column" },
          ExpressionAttributeValues: { ":column": 1 },
        }),
      );
      // 見せるかだけ・両方を変える。何も変えない項目は送らない
      ddb.reset();
      ddb.on(UpdateCommand).resolves({});
      await repo.setScheduleLayout([
        { itemId: "S1", hidden: true },
        { itemId: "S2", column: 2, hidden: false },
        { itemId: "S3" },
      ]);
      const inputs = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
      expect(inputs).toHaveLength(2);
      expect(inputs).toContainEqual(
        expect.objectContaining({
          Key: { PK: "SCHEDULE#S1", SK: "META" },
          UpdateExpression: "SET #hidden = :hidden",
          ExpressionAttributeNames: { "#hidden": "hidden" },
          ExpressionAttributeValues: { ":hidden": true },
        }),
      );
      expect(inputs).toContainEqual(
        expect.objectContaining({
          Key: { PK: "SCHEDULE#S2", SK: "META" },
          UpdateExpression: "SET #column = :column, #hidden = :hidden",
          ExpressionAttributeValues: { ":column": 2, ":hidden": false },
        }),
      );
      // 列を持たない項目は列なしで読む
      ddb.on(QueryCommand).resolves({
        Items: [{ PK: "SCHEDULE#S3", SK: "META", itemId: "S3", title: "古い", createdAt: "t", updatedAt: "t" }],
      });
      expect((await repo.listScheduleItems())[0]).not.toHaveProperty("column");
      expect((await repo.listScheduleItems())[0]).not.toHaveProperty("hidden");
      ddb.on(QueryCommand).resolves({
        Items: [
          { PK: "SCHEDULE#S4", SK: "META", itemId: "S4", title: "裏", hidden: true, createdAt: "t", updatedAt: "t" },
        ],
      });
      expect((await repo.listScheduleItems())[0]).toHaveProperty("hidden", true);
    });

    it('色は、送れば保存し、"" なら消し、省けば変えない。決まっていない色は読まない', async () => {
      ddb.on(UpdateCommand).resolves({ Attributes: { itemId: "S1", title: "x", color: "blue" } });
      const base = { title: "x", detail: "", startMinute: 0, durationMinutes: 5 };
      expect((await repo.updateScheduleItem("S1", { ...base, color: "blue" }, "t")).color).toBe("blue");
      await repo.updateScheduleItem("S1", { ...base, color: "" }, "t");
      await repo.updateScheduleItem("S1", base, "t");
      const [set, removed, kept] = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
      expect(set).toMatchObject({
        UpdateExpression: expect.stringMatching(/, #color = :color$/),
        ExpressionAttributeNames: { "#color": "color" },
        ExpressionAttributeValues: { ":color": "blue" },
      });
      expect(removed!.UpdateExpression).toMatch(/ REMOVE #color$/);
      expect(removed!.ExpressionAttributeNames).toHaveProperty("#color", "color");
      expect(removed!.ExpressionAttributeValues).not.toHaveProperty(":color");
      expect(kept!.UpdateExpression).not.toContain("#color");
      expect(kept!.ExpressionAttributeNames).not.toHaveProperty("#color");

      ddb.on(QueryCommand).resolves({
        Items: [
          { PK: "SCHEDULE#S1", SK: "META", itemId: "S1", title: "a", color: "green", createdAt: "t", updatedAt: "t" },
          { PK: "SCHEDULE#S2", SK: "META", itemId: "S2", title: "b", color: "pink", createdAt: "t", updatedAt: "t" },
        ],
      });
      const [green, unknown] = await repo.listScheduleItems();
      expect(green).toHaveProperty("color", "green");
      expect(unknown).not.toHaveProperty("color");
    });

    it('紐づけたラウンドは、送れば保存し、"" なら外し、省けば変えない。読むときは文字列のときだけ持つ（#381）', async () => {
      ddb.on(UpdateCommand).resolves({ Attributes: { itemId: "S1", title: "x", roundId: "R1" } });
      const base = { title: "x", detail: "", startMinute: 0, durationMinutes: 5 };
      expect((await repo.updateScheduleItem("S1", { ...base, roundId: "R1" }, "t")).roundId).toBe("R1");
      ddb.on(UpdateCommand).resolves({ Attributes: { itemId: "S1", title: "x", roundId: "" } });
      expect(await repo.updateScheduleItem("S1", { ...base, roundId: "" }, "t")).not.toHaveProperty("roundId");
      await repo.updateScheduleItem("S1", base, "t");
      const [set, removed, kept] = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
      expect(set).toMatchObject({
        UpdateExpression: expect.stringMatching(/, roundId = :roundId$/),
        ExpressionAttributeValues: { ":roundId": "R1" },
      });
      expect(removed!.UpdateExpression).toMatch(/ REMOVE roundId$/);
      expect(removed!.ExpressionAttributeValues).not.toHaveProperty(":roundId");
      expect(kept!.UpdateExpression).not.toContain("roundId");
    });

    it("項目を 1 件読むときは、強い整合性で読む（作った直後の項目も読める。#388）", async () => {
      ddb
        .on(GetCommand)
        .resolvesOnce({ Item: { itemId: "S1", title: "x", roundId: "R1" } })
        .resolvesOnce({});
      expect((await repo.getScheduleItem("S1"))?.roundId).toBe("R1");
      expect(await repo.getScheduleItem("S2")).toBeUndefined();
      const [first] = ddb.commandCalls(GetCommand).map((c) => c.args[0].input);
      expect(first).toMatchObject({ Key: { PK: "SCHEDULE#S1", SK: "META" }, ConsistentRead: true });
    });

    it('列の名前は、送れば保存し、"" なら消し、省けば変えない（項目の更新と、列のまとめての変更）', async () => {
      ddb.on(UpdateCommand).resolves({ Attributes: { itemId: "S1", title: "x", columnName: "メイン" } });
      const base = { title: "x", detail: "", startMinute: 0, durationMinutes: 5 };
      expect((await repo.updateScheduleItem("S1", { ...base, columnName: "メイン" }, "t")).columnName).toBe("メイン");
      await repo.updateScheduleItem("S1", { ...base, color: "", columnName: "" }, "t");
      await repo.updateScheduleItem("S1", base, "t");
      const [set, removed, kept] = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
      expect(set).toMatchObject({
        UpdateExpression: expect.stringMatching(/, #columnName = :columnName$/),
        ExpressionAttributeValues: { ":columnName": "メイン" },
      });
      expect(removed!.UpdateExpression).toMatch(/ REMOVE #color, #columnName$/);
      expect(removed!.ExpressionAttributeValues).not.toHaveProperty(":columnName");
      expect(kept!.UpdateExpression).not.toContain("#columnName");

      ddb.reset();
      ddb.on(UpdateCommand).resolves({});
      await repo.setScheduleLayout([
        { itemId: "S1", columnName: "メイン" },
        { itemId: "S2", columnName: "" },
        { itemId: "S3", hidden: true, columnName: "" },
      ]);
      const inputs = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
      expect(inputs).toContainEqual(
        expect.objectContaining({
          Key: { PK: "SCHEDULE#S1", SK: "META" },
          UpdateExpression: "SET #columnName = :columnName",
          ExpressionAttributeValues: { ":columnName": "メイン" },
        }),
      );
      const s2 = inputs.find((i) => i.Key?.PK === "SCHEDULE#S2")!;
      expect(s2.UpdateExpression).toBe("REMOVE #columnName");
      expect(s2).not.toHaveProperty("ExpressionAttributeValues");
      expect(inputs).toContainEqual(
        expect.objectContaining({
          Key: { PK: "SCHEDULE#S3", SK: "META" },
          UpdateExpression: "SET #hidden = :hidden REMOVE #columnName",
          ExpressionAttributeValues: { ":hidden": true },
        }),
      );

      ddb.on(QueryCommand).resolves({
        Items: [
          {
            PK: "SCHEDULE#S1",
            SK: "META",
            itemId: "S1",
            title: "a",
            columnName: "メイン",
            createdAt: "t",
            updatedAt: "t",
          },
          { PK: "SCHEDULE#S2", SK: "META", itemId: "S2", title: "b", columnName: "", createdAt: "t", updatedAt: "t" },
        ],
      });
      const [named, unnamed] = await repo.listScheduleItems();
      expect(named).toHaveProperty("columnName", "メイン");
      expect(unnamed).not.toHaveProperty("columnName");
    });
  });

  describe("ゲーム", () => {
    const game = {
      gameId: "G1",
      format: "result" as const,
      name: "大会",
      description: "",
      status: "draft" as const,
      slots: [{ slotId: "S1", name: "優勝", points: 30, userIds: ["U1"] }],
      choices: [],
      ranks: [],
      voterPoints: 0,
      majorityPoints: 0,
      minorityPoints: 0,
      responderPoints: 0,
      audiencePoints: 0,
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:01:00.000Z",
    };
    const gameItem = (status: string) => ({ PK: "GAME#G1", SK: "META", ...game, status });
    const changes = {
      name: "大会",
      description: "",
      slots: game.slots,
      choices: [],
      ranks: [],
      voterPoints: 0,
      majorityPoints: 0,
      minorityPoints: 0,
      responderPoints: 0,
      audiencePoints: 0,
    };

    it("版を渡すと、保存済みの updatedAt が同じときだけ更新する。違えば InvalidStateError、無ければ NotFoundError", async () => {
      ddb.on(UpdateCommand).resolves({ Attributes: { ...gameItem("draft"), updatedAt: "t2" } });
      await repo.updateGame("G1", changes, "t2", game.updatedAt);
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        ConditionExpression: "attribute_exists(PK) AND updatedAt = :expected",
        ExpressionAttributeValues: { ":expected": game.updatedAt },
      });
      await repo.updateGame("G1", changes, "t3");
      expect(ddb.commandCalls(UpdateCommand)[1]!.args[0].input.ConditionExpression).toBe("attribute_exists(PK)");
      // 画像・正解の数・合言葉・別の正解・答えられる回数が無ければ消し、あれば付ける（0 も正解の数として付ける）
      expect(ddb.commandCalls(UpdateCommand)[1]!.args[0].input.UpdateExpression).toMatch(
        / REMOVE imageId, answerText, answerImageId, correctNumber, overIsOut, audienceAll, keyword, keywordAliases, keywordMaxAttempts$/,
      );
      await repo.updateGame(
        "G1",
        {
          ...changes,
          imageId: "IMG1",
          answerText: "正解は A",
          answerImageId: "IMG2",
          correctNumber: 0,
          overIsOut: true,
          majorityPoints: 10,
          minorityPoints: 5,
        },
        "t3",
      );
      expect(ddb.commandCalls(UpdateCommand)[2]!.args[0].input).toMatchObject({
        UpdateExpression: expect.stringMatching(
          /, imageId = :imageId, answerText = :answerText, answerImageId = :answerImageId, correctNumber = :correctNumber, overIsOut = :overIsOut REMOVE audienceAll, keyword, keywordAliases, keywordMaxAttempts$/,
        ),
        ExpressionAttributeValues: {
          ":imageId": "IMG1",
          ":answerText": "正解は A",
          ":answerImageId": "IMG2",
          ":correctNumber": 0,
          ":overIsOut": true,
          ":ranks": [],
          ":voterPoints": 0,
          ":majorityPoints": 10,
          ":minorityPoints": 5,
        },
      });

      const failed = new ConditionalCheckFailedException({ message: "failed", $metadata: {} });
      ddb.on(UpdateCommand).rejects(failed);
      ddb.on(GetCommand).resolves({ Item: gameItem("draft") });
      await expect(repo.updateGame("G1", changes, "t4", "old")).rejects.toBeInstanceOf(InvalidStateError);
      ddb.on(GetCommand).resolves({});
      await expect(repo.updateGame("G1", changes, "t4", "old")).rejects.toBeInstanceOf(NotFoundError);
    });

    it("合言葉・別の正解・答えられる回数を付けて更新し、読み戻す（別の正解が空なら項目ごと消す）", async () => {
      const stored = { keyword: "かぎ", keywordAliases: ["鍵", "key"], keywordMaxAttempts: 3 };
      ddb.on(UpdateCommand).resolves({ Attributes: { ...gameItem("open"), format: "keyword", ...stored } });
      const updated = await repo.updateGame("G1", { ...changes, ...stored }, "t2");
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        UpdateExpression: expect.stringMatching(
          /, keyword = :keyword, keywordAliases = :keywordAliases, keywordMaxAttempts = :keywordMaxAttempts REMOVE imageId, answerText, answerImageId, correctNumber, overIsOut, audienceAll$/,
        ),
        ExpressionAttributeValues: { ":keyword": "かぎ", ":keywordAliases": ["鍵", "key"], ":keywordMaxAttempts": 3 },
      });
      expect(updated).toMatchObject(stored);
      await repo.updateGame("G1", { ...changes, keyword: "かぎ", keywordAliases: [] }, "t3");
      expect(ddb.commandCalls(UpdateCommand)[1]!.args[0].input.UpdateExpression).toMatch(
        / REMOVE imageId, answerText, answerImageId, correctNumber, overIsOut, audienceAll, keywordAliases, keywordMaxAttempts$/,
      );
    });

    it("正解を超えたらアウトは、true のときだけ読み戻す", async () => {
      ddb.on(GetCommand).resolves({ Item: { ...gameItem("draft"), format: "number", overIsOut: true } });
      expect((await repo.getGame("G1"))?.overIsOut).toBe(true);
      ddb.on(GetCommand).resolves({ Item: { ...gameItem("draft"), format: "number" } });
      expect((await repo.getGame("G1"))?.overIsOut).toBeUndefined();
    });

    it("形式を持つ前に作ったゲームは、結果入力として読む", async () => {
      const { format: _f, description: _d, choices: _c, ...old } = game;
      ddb.on(GetCommand).resolves({ Item: { PK: "GAME#G1", SK: "META", ...old } });
      expect(await repo.getGame("G1")).toMatchObject({ format: "result", description: "", choices: [] });
    });

    it("この版が知らない形式のゲームも、結果入力として読む", async () => {
      ddb.on(GetCommand).resolves({ Item: { PK: "GAME#G1", SK: "META", ...game, format: "bingo" } });
      expect(await repo.getGame("G1")).toMatchObject({ format: "result" });
    });

    it("開催は「開催中」の印と状態の変更を 1 トランザクションで行い、別のゲームが開催中なら断る", async () => {
      ddb
        .on(TransactWriteCommand)
        .resolvesOnce({})
        .rejectsOnce(canceled(["ConditionalCheckFailed", "None"]))
        .rejectsOnce(canceled(["None", "ConditionalCheckFailed"]))
        .rejectsOnce(canceled(["ConditionalCheckFailed", "ConditionalCheckFailed"]));
      ddb
        .on(GetCommand)
        .resolvesOnce({ Item: gameItem("open") })
        .resolvesOnce({ Item: gameItem("draft") })
        .resolvesOnce({ Item: gameItem("confirmed") })
        .resolvesOnce({});

      expect((await repo.changeGameStatus("G1", "draft", "open", "2026-01-01T00:01:00.000Z")).status).toBe("open");
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Put).toMatchObject({
        Item: { PK: "GAME_STATE", SK: "OPEN", gameId: "G1" },
        ConditionExpression: "attribute_not_exists(PK)",
      });
      expect(items[1]!.Update).toMatchObject({
        Key: { PK: "GAME#G1", SK: "META" },
        UpdateExpression: "SET #status = :to, updatedAt = :at, openedAt = :at, answersFrom = :at",
        ConditionExpression: "#status = :from",
        ExpressionAttributeValues: { ":to": "open", ":from": "draft" },
      });

      await expect(repo.changeGameStatus("G1", "draft", "open", "x")).rejects.toBeInstanceOf(GameAlreadyOpenError);
      await expect(repo.changeGameStatus("G1", "draft", "open", "x")).rejects.toBeInstanceOf(InvalidStateError);
      await expect(repo.changeGameStatus("G1", "draft", "open", "x")).rejects.toBeInstanceOf(NotFoundError);
    });

    it("開催中から変えるときは、そのゲームの印を消す。確定は confirmedAt（抽選は順番も）を付け、確定から戻すと消す", async () => {
      ddb.on(TransactWriteCommand).resolves({});
      ddb.on(UpdateCommand).resolves({});
      ddb.on(GetCommand).resolves({ Item: gameItem("confirmed") });
      await repo.changeGameStatus("G1", "open", "confirmed", "t1");
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Delete).toMatchObject({
        Key: { PK: "GAME_STATE", SK: "OPEN" },
        ConditionExpression: "gameId = :gameId",
        ExpressionAttributeValues: { ":gameId": "G1" },
      });
      expect(items[1]!.Update!.UpdateExpression).toBe("SET #status = :to, updatedAt = :at, confirmedAt = :at");

      // 開催中を通らない変更は、ゲームのアイテムだけ
      await repo.changeGameStatus("G1", "confirmed", "draft", "t2");
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input).toMatchObject({
        UpdateExpression:
          "SET #status = :to, updatedAt = :at REMOVE confirmedAt, drawOrder, responderId, verdict, audienceIds",
        ExpressionAttributeValues: { ":to": "draft", ":from": "confirmed" },
      });
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(1);

      // 抽選は、確定するときに順番も保存する
      await repo.changeGameStatus("G1", "draft", "confirmed", "t3", ["u2", "u1"]);
      expect(ddb.commandCalls(UpdateCommand)[1]!.args[0].input).toMatchObject({
        UpdateExpression: "SET #status = :to, updatedAt = :at, confirmedAt = :at, drawOrder = :drawOrder",
        ExpressionAttributeValues: { ":drawOrder": ["u2", "u1"] },
      });
    });

    it("代表チャレンジは、回答者が読んだときのままなら判定を付けて確定する。承認・取り消し・判定の修正も条件付き（#427）", async () => {
      ddb.on(TransactWriteCommand).resolves({});
      const item = { ...gameItem("open"), format: "challenge", responderId: "u1", verdict: "wrong" };
      ddb.on(UpdateCommand).resolves({ Attributes: item });
      ddb.on(GetCommand).resolves({ Item: item });
      await repo.changeGameStatus("G1", "open", "confirmed", "t1", undefined, { verdict: "wrong", responderId: "u1" });
      const [, change] = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(change!.Update).toMatchObject({
        UpdateExpression: "SET #status = :to, updatedAt = :at, confirmedAt = :at, verdict = :verdict",
        ConditionExpression: "#status = :from AND responderId = :responderId",
        ExpressionAttributeValues: { ":verdict": "wrong", ":responderId": "u1" },
      });

      const updated = await repo.setResponder("G1", undefined, "u1", "t2");
      expect(updated).toMatchObject({ format: "challenge", responderId: "u1", verdict: "wrong" });
      await repo.setResponder("G1", "u1", undefined, "t3");
      await repo.setVerdict("G1", { responderId: "u1", verdict: "wrong" }, "correct", "t4");
      const inputs = ddb.commandCalls(UpdateCommand).map((c) => c.args[0].input);
      expect(inputs).toMatchObject([
        {
          UpdateExpression: "SET updatedAt = :at, responderId = :responder",
          ConditionExpression:
            "#status = :open AND attribute_not_exists(verdict) AND attribute_not_exists(responderId)",
          ExpressionAttributeValues: { ":at": "t2", ":open": "open", ":responder": "u1" },
        },
        {
          UpdateExpression: "SET updatedAt = :at REMOVE responderId",
          ConditionExpression: "#status = :open AND attribute_not_exists(verdict) AND responderId = :from",
          ExpressionAttributeValues: { ":at": "t3", ":open": "open", ":from": "u1" },
        },
        {
          UpdateExpression: "SET updatedAt = :at, verdict = :verdict",
          ConditionExpression: "#status <> :draft AND responderId = :responderId AND verdict = :from",
          ExpressionAttributeValues: {
            ":at": "t4",
            ":verdict": "correct",
            ":draft": "draft",
            ":responderId": "u1",
            ":from": "wrong",
          },
        },
      ]);
      // まだ判定していない（ラウンドの中で開催中に判定する。#441）
      await repo.setVerdict("G1", { responderId: "u1", verdict: undefined }, "correct", "t5");
      expect(ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input).toMatchObject({
        ConditionExpression: "#status <> :draft AND responderId = :responderId AND attribute_not_exists(verdict)",
        ExpressionAttributeValues: { ":at": "t5", ":verdict": "correct", ":draft": "draft", ":responderId": "u1" },
      });

      ddb.on(UpdateCommand).rejects(new ConditionalCheckFailedException({ message: "failed", $metadata: {} }));
      await expect(repo.setResponder("G1", undefined, "u2", "t5")).rejects.toBeInstanceOf(InvalidStateError);
      ddb.on(GetCommand).resolves({});
      await expect(
        repo.setVerdict("G1", { responderId: "u1", verdict: "correct" }, "wrong", "t6"),
      ).rejects.toBeInstanceOf(NotFoundError);
    });

    it("代表チャレンジの観客の一覧は、最初に判定したときだけ保存し（if_not_exists）、読み戻せる（#457）", async () => {
      ddb.on(TransactWriteCommand).resolves({});
      const item = {
        ...gameItem("confirmed"),
        format: "challenge",
        responderId: "u1",
        verdict: "wrong",
        audienceAll: false,
        audienceIds: ["u2", "u3"],
      };
      ddb.on(UpdateCommand).resolves({ Attributes: item });
      ddb.on(GetCommand).resolves({ Item: item });
      await repo.changeGameStatus("G1", "open", "confirmed", "t1", undefined, {
        verdict: "wrong",
        responderId: "u1",
        audienceIds: ["u2", "u3"],
      });
      const [, change] = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(change!.Update).toMatchObject({
        UpdateExpression:
          "SET #status = :to, updatedAt = :at, confirmedAt = :at, verdict = :verdict, audienceIds = if_not_exists(audienceIds, :audienceIds)",
        ExpressionAttributeValues: { ":audienceIds": ["u2", "u3"] },
      });
      const updated = await repo.setVerdict("G1", { responderId: "u1", verdict: undefined }, "wrong", "t2", ["u2"]);
      expect(ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input).toMatchObject({
        UpdateExpression:
          "SET updatedAt = :at, verdict = :verdict, audienceIds = if_not_exists(audienceIds, :audienceIds)",
        ExpressionAttributeValues: { ":audienceIds": ["u2"] },
      });
      expect(updated).toMatchObject({ audienceAll: false, audienceIds: ["u2", "u3"] });
      // 全員を観客にするか（しないときだけ false を持つ）
      await repo.updateGame("G1", { ...changes, audienceAll: false }, "t3");
      expect(ddb.commandCalls(UpdateCommand).at(-1)!.args[0].input).toMatchObject({
        UpdateExpression: expect.stringContaining("audienceAll = :audienceAll"),
        ExpressionAttributeValues: { ":audienceAll": false },
      });
    });

    it("開催中の印は、ラウンドならラウンドと全問、1 問なら gameId だけ（前の版の印）でも読める", async () => {
      ddb
        .on(GetCommand)
        .resolvesOnce({ Item: { roundId: "R1", gameIds: ["G2", "G1"] } })
        .resolvesOnce({
          Item: { gameId: "G1" },
        });
      expect(await repo.getOpenState()).toEqual({ roundId: "R1", gameIds: ["G2", "G1"] });
      expect(await repo.getOpenState()).toEqual({ gameIds: ["G1"] });
    });

    it("ラウンドの開始は、印・ラウンド・全問を 1 トランザクションで変え、ほかが開催中なら断る", async () => {
      const round = {
        roundId: "R1",
        name: "第 1 部",
        gameIds: ["G2", "G1"],
        status: "draft" as const,
        position: 0,
        createdAt: "t0",
        updatedAt: "t0",
      };
      ddb
        .on(TransactWriteCommand)
        .resolvesOnce({})
        .rejectsOnce(canceled(["ConditionalCheckFailed", "None", "None", "None"]));
      ddb.on(GetCommand).resolves({ Item: { PK: "ROUND#R1", SK: "META", ...round, status: "open" } });
      expect((await repo.changeRoundStatus(round, "draft", "open", "t1")).status).toBe("open");
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items).toHaveLength(4);
      expect(items[0]!.Put).toMatchObject({
        Item: { PK: "GAME_STATE", SK: "OPEN", roundId: "R1", gameIds: ["G2", "G1"] },
        ConditionExpression: "attribute_not_exists(PK)",
      });
      expect(items[1]!.Update).toMatchObject({
        Key: { PK: "ROUND#R1", SK: "META" },
        ConditionExpression: "#status = :from AND gameIds = :gameIds",
      });
      expect(items.slice(2).map((i) => i.Update!.Key)).toEqual([
        { PK: "GAME#G2", SK: "META" },
        { PK: "GAME#G1", SK: "META" },
      ]);
      await expect(repo.changeRoundStatus(round, "draft", "open", "t2")).rejects.toBeInstanceOf(GameAlreadyOpenError);
    });

    it("ラウンドの終了は、印を消し、抽選のゲームには順番を付ける", async () => {
      const round = {
        roundId: "R1",
        name: "R",
        gameIds: ["G1", "G2"],
        status: "open" as const,
        position: 0,
        createdAt: "t0",
        updatedAt: "t0",
      };
      ddb.on(TransactWriteCommand).resolves({});
      ddb.on(GetCommand).resolves({ Item: { PK: "ROUND#R1", SK: "META", ...round, status: "confirmed" } });
      await repo.changeRoundStatus(round, "open", "confirmed", "t1", { G2: ["u1"] });
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[0]!.Delete).toMatchObject({ ConditionExpression: "roundId = :roundId" });
      expect(items[2]!.Update!.UpdateExpression).toBe("SET #status = :to, updatedAt = :at, confirmedAt = :at");
      expect(items[3]!.Update!.ExpressionAttributeValues).toMatchObject({ ":drawOrder": ["u1"] });
    });

    it("1 問ずつ出すラウンドは、印・ラウンド・動かすゲームを 1 トランザクションで変える（#367）", async () => {
      const round = {
        roundId: "R1",
        name: "R",
        mode: "sequential" as const,
        gameIds: ["G1", "G2"],
        status: "open" as const,
        position: 0,
        createdAt: "t0",
        updatedAt: "t0",
      };
      ddb
        .on(TransactWriteCommand)
        .resolvesOnce({})
        .resolvesOnce({})
        .rejectsOnce(canceled(["ConditionalCheckFailed", "None", "None"]))
        .rejectsOnce(canceled(["ConditionalCheckFailed", "None", "None"]));
      ddb.on(GetCommand).resolves({ Item: { PK: "ROUND#R1", SK: "META", ...round } });

      // 次の問題を開始: 印の出している問題を変え（このラウンドで、何も出していないこと）、ラウンドは状態を変えずに条件だけ見る
      expect(
        (
          await repo.stepRound(
            round,
            {
              games: [{ gameId: "G2", from: "draft", to: "open" }],
              marker: { kind: "set", gameIds: ["G2"], expect: [] },
            },
            "t1",
          )
        ).mode,
      ).toBe("sequential");
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items).toHaveLength(3);
      expect(items[0]!.Update).toMatchObject({
        Key: { PK: "GAME_STATE", SK: "OPEN" },
        UpdateExpression: "SET gameIds = :gameIds",
        ConditionExpression: "roundId = :roundId AND gameIds = :expect",
        ExpressionAttributeValues: { ":roundId": "R1", ":expect": [], ":gameIds": ["G2"] },
      });
      expect(items[1]!.Update).toMatchObject({
        Key: { PK: "ROUND#R1", SK: "META" },
        // 問題を出した時刻も変える。読んだときに無ければ、今も無いことを条件にする（#421）
        UpdateExpression: "SET updatedAt = :at, questionOpenedAt = :at",
        ConditionExpression: "#status = :from AND gameIds = :gameIds AND attribute_not_exists(questionOpenedAt)",
        ExpressionAttributeValues: { ":from": "open", ":gameIds": ["G1", "G2"] },
      });
      expect(items[2]!.Update).toMatchObject({ Key: { PK: "GAME#G2", SK: "META" } });

      // 最後の問題の終了: 印を消し、ラウンドも終了にする
      await repo.stepRound(
        round,
        {
          round: { from: "open", to: "confirmed" },
          games: [{ gameId: "G2", from: "open", to: "confirmed", drawOrder: ["u1"] }],
          marker: { kind: "delete", expect: ["G2"] },
        },
        "t2",
      );
      const last = ddb.commandCalls(TransactWriteCommand)[1]!.args[0].input.TransactItems!;
      expect(last[0]!.Delete).toMatchObject({
        ConditionExpression: "roundId = :roundId AND gameIds = :expect",
        ExpressionAttributeValues: { ":expect": ["G2"] },
      });
      expect(last[1]!.Update!.UpdateExpression).toBe("SET #status = :to, updatedAt = :at, confirmedAt = :at");
      expect(last[2]!.Update!.ExpressionAttributeValues).toMatchObject({ ":drawOrder": ["u1"] });

      // 印の条件に合わなければ InvalidStateError、印を作るときにほかが開催中なら GameAlreadyOpenError
      await expect(
        repo.stepRound(round, { games: [], marker: { kind: "set", gameIds: [], expect: ["G1"] } }, "t3"),
      ).rejects.toBeInstanceOf(InvalidStateError);
      await expect(
        repo.stepRound(
          { ...round, status: "draft" },
          {
            round: { from: "draft", to: "open" },
            games: [{ gameId: "G1", from: "draft", to: "open" }],
            marker: { kind: "put", gameIds: ["G1"] },
          },
          "t4",
        ),
      ).rejects.toBeInstanceOf(GameAlreadyOpenError);
    });

    it("時間になったときの切り替えは、最後に問題を出した時刻が読んだときのままであることを条件に、終了は時間になった時刻・開始は今の時刻にする（#421）", async () => {
      const round = {
        roundId: "R1",
        name: "R",
        mode: "sequential" as const,
        gameIds: ["G1", "G2"],
        status: "open" as const,
        position: 0,
        createdAt: "t0",
        updatedAt: "t0",
        questionOpenedAt: "t1",
      };
      ddb.on(TransactWriteCommand).resolves({});
      ddb.on(GetCommand).resolves({ Item: { PK: "ROUND#R1", SK: "META", ...round, questionOpenedAt: "t3" } });
      const updated = await repo.stepRound(
        round,
        {
          games: [
            { gameId: "G1", from: "open", to: "confirmed" },
            { gameId: "G2", from: "draft", to: "open" },
          ],
          confirmedAt: "t2",
          marker: { kind: "set", gameIds: ["G2"], expect: ["G1"] },
        },
        "t3",
      );
      expect(updated.questionOpenedAt).toBe("t3");
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items[1]!.Update).toMatchObject({
        UpdateExpression: "SET updatedAt = :at, questionOpenedAt = :at",
        ConditionExpression: "#status = :from AND gameIds = :gameIds AND questionOpenedAt = :questionOpenedAt",
        ExpressionAttributeValues: { ":at": "t3", ":questionOpenedAt": "t1" },
      });
      expect(items[2]!.Update).toMatchObject({
        UpdateExpression: "SET #status = :to, updatedAt = :at, confirmedAt = :confirmedAt",
        ExpressionAttributeValues: { ":at": "t3", ":confirmedAt": "t2" },
      });
      // 使わない値を渡すと DynamoDB が断るので、開始するゲームには終了の時刻を渡さない
      expect(items[3]!.Update!.UpdateExpression).toBe(
        "SET #status = :to, updatedAt = :at, openedAt = :at, answersFrom = :at",
      );
      expect(items[3]!.Update!.ExpressionAttributeValues).not.toHaveProperty(":confirmedAt");
    });

    it("ラウンドの制限時間は SET で入れ、null なら REMOVE で消す。読むときは数のときだけ持つ（#380）", async () => {
      const item = { PK: "ROUND#R1", SK: "META", roundId: "R1", name: "R", gameIds: [], status: "open", position: 0 };
      ddb.on(UpdateCommand).resolves({ Attributes: { ...item, timeLimitSeconds: 300 } });
      expect((await repo.updateRound("R1", { timeLimitSeconds: 300 }, "t1")).timeLimitSeconds).toBe(300);
      const set = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
      expect(set.UpdateExpression).toBe("SET updatedAt = :at, timeLimitSeconds = :limit REMOVE timeLimitMinutes");
      // 制限時間は開始中でも直せる（下書きの条件を付けない）
      expect(set.ConditionExpression).toBe("attribute_exists(PK)");
      expect(set.ExpressionAttributeValues).toMatchObject({ ":limit": 300 });

      ddb.on(UpdateCommand).resolves({ Attributes: item });
      expect(await repo.updateRound("R1", { name: "R", timeLimitSeconds: null }, "t2")).not.toHaveProperty(
        "timeLimitSeconds",
      );
      expect(ddb.commandCalls(UpdateCommand)[1]!.args[0].input.UpdateExpression).toBe(
        "SET updatedAt = :at, #name = :name REMOVE timeLimitSeconds, timeLimitMinutes",
      );
      // 前の版が「分」で保存したラウンドは、秒にして読む（#444）
      ddb.on(GetCommand).resolves({ Item: { ...item, timeLimitMinutes: 3 } });
      expect((await repo.getRound("R1"))?.timeLimitSeconds).toBe(180);
    });

    it("答えを出す時間は SET で入れ、null なら REMOVE で消す。読むときは 1 以上の数のときだけ持つ（#482）", async () => {
      const item = { PK: "ROUND#R1", SK: "META", roundId: "R1", name: "R", gameIds: [], status: "open", position: 0 };
      ddb.on(UpdateCommand).resolves({ Attributes: { ...item, revealSeconds: 10 } });
      expect((await repo.updateRound("R1", { revealSeconds: 10 }, "t1")).revealSeconds).toBe(10);
      const set = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
      expect(set.UpdateExpression).toBe("SET updatedAt = :at, revealSeconds = :reveal");
      expect(set.ExpressionAttributeValues).toMatchObject({ ":reveal": 10 });
      ddb.on(UpdateCommand).resolves({ Attributes: item });
      expect(await repo.updateRound("R1", { timeLimitSeconds: 60, revealSeconds: null }, "t2")).not.toHaveProperty(
        "revealSeconds",
      );
      expect(ddb.commandCalls(UpdateCommand)[1]!.args[0].input.UpdateExpression).toBe(
        "SET updatedAt = :at, timeLimitSeconds = :limit REMOVE timeLimitMinutes, revealSeconds",
      );
      ddb.on(GetCommand).resolves({ Item: { ...item, revealSeconds: 0 } });
      expect(await repo.getRound("R1")).not.toHaveProperty("revealSeconds");
    });

    it("終了した 1 問ずつのラウンドの取り消しは、開催中の印に触れない（#380）", async () => {
      const round = {
        roundId: "R1",
        name: "R",
        mode: "sequential" as const,
        gameIds: ["G1", "G2"],
        status: "confirmed" as const,
        position: 0,
        createdAt: "t0",
        updatedAt: "t0",
      };
      ddb.on(TransactWriteCommand).resolves({});
      ddb.on(GetCommand).resolves({ Item: { PK: "ROUND#R1", SK: "META", ...round, status: "draft" } });
      await repo.stepRound(
        round,
        {
          round: { from: "confirmed", to: "draft" },
          games: [{ gameId: "G1", from: "confirmed", to: "draft" }],
          marker: { kind: "keep" },
        },
        "t1",
      );
      const items = ddb.commandCalls(TransactWriteCommand)[0]!.args[0].input.TransactItems!;
      expect(items).toHaveLength(2);
      expect(items.every((i) => i.Update)).toBe(true);
      expect(items[0]!.Update).toMatchObject({ Key: { PK: "ROUND#R1", SK: "META" } });
      expect(items[1]!.Update).toMatchObject({ Key: { PK: "GAME#G1", SK: "META" } });
    });

    it("答えはユーザの下に保存する（ゲームを含むトランザクションにはしない）", async () => {
      ddb.on(PutCommand).resolves({});
      await repo.putGameAnswer({ gameId: "G1", userId: "u1", choiceId: "A", answeredAt: "2026-01-01T00:01:30.000Z" });
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({
        PK: "USER#u1",
        SK: "GANSWER#G1",
        GSI1PK: "GANSWERS#G1",
        choiceId: "A",
      });
      expect(ddb.commandCalls(TransactWriteCommand)).toHaveLength(0);
    });

    it("前に開催したときの答えの消し漏れは、無いものとして上書きできる（#452）", async () => {
      ddb.on(PutCommand).resolves({});
      const answer = { gameId: "G1", userId: "u1", choiceId: "A", answeredAt: "t3" };
      await repo.putGameAnswer(answer, { answeredAt: undefined, staleBefore: "t2" });
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input).toMatchObject({
        ConditionExpression: "attribute_not_exists(PK) OR answeredAt < :staleBefore",
        ExpressionAttributeValues: { ":staleBefore": "t2" },
      });
    });

    it("下書きに戻したゲームの答えは、戻した時刻までのものだけを、時刻を条件に消す。先に付け直されていたら残す（#452）", async () => {
      const item = (userId: string, answeredAt: string) => ({
        PK: `USER#${userId}`,
        SK: "GANSWER#G1",
        gameId: "G1",
        userId,
        answeredAt,
      });
      ddb.on(QueryCommand).resolves({ Items: [item("u1", "t1"), item("u2", "t2"), item("u3", "t4")] });
      ddb
        .on(DeleteCommand)
        .resolvesOnce({})
        .rejectsOnce(new ConditionalCheckFailedException({ message: "", $metadata: {} }));
      await repo.clearGameAnswers("G1", "t3");
      const inputs = ddb.commandCalls(DeleteCommand).map((call) => call.args[0].input);
      expect(inputs.map((i) => i.Key)).toEqual([
        { PK: "USER#u1", SK: "GANSWER#G1" },
        { PK: "USER#u2", SK: "GANSWER#G1" },
      ]);
      expect(inputs[0]).toMatchObject({
        ConditionExpression: "answeredAt <= :before",
        ExpressionAttributeValues: { ":before": "t3" },
      });
    });

    it("ドボンの答えは、選んだ選択肢の一覧のまま保存し、読み戻す", async () => {
      ddb.on(PutCommand).resolves({});
      await repo.putGameAnswer({ gameId: "G1", userId: "u1", choiceIds: ["A", "C"], answeredAt: "t1" });
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({ choiceIds: ["A", "C"] });
      ddb.on(GetCommand).resolves({
        Item: { PK: "USER#u1", SK: "GANSWER#G1", gameId: "G1", userId: "u1", choiceIds: ["A", "C"], answeredAt: "t1" },
      });
      expect(await repo.getGameAnswer("u1", "G1")).toMatchObject({ choiceIds: ["A", "C"], choiceId: undefined });
    });

    it("合言葉の不正解の回数は、言葉の無い答えとして保存し、読み戻す", async () => {
      ddb.on(PutCommand).resolves({});
      await repo.putGameAnswer({ gameId: "G1", userId: "u1", missCount: 2, answeredAt: "t1" });
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.Item).toMatchObject({ missCount: 2 });
      ddb.on(GetCommand).resolves({
        Item: { PK: "USER#u1", SK: "GANSWER#G1", gameId: "G1", userId: "u1", missCount: 2, answeredAt: "t1" },
      });
      expect(await repo.getGameAnswer("u1", "G1")).toMatchObject({ missCount: 2, text: undefined });
    });

    it("読んだときの答えを渡すと、変わっていないときだけ保存する（変わっていたら InvalidStateError）", async () => {
      ddb.on(PutCommand).resolves({});
      const answer = { gameId: "G1", userId: "u1", text: "かぎ", answeredAt: "2026-01-01T00:02:00.000Z" };
      await repo.putGameAnswer(answer, { answeredAt: undefined });
      await repo.putGameAnswer(answer, { answeredAt: "2026-01-01T00:01:00.000Z" });
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input.ConditionExpression).toBe("attribute_not_exists(PK)");
      expect(ddb.commandCalls(PutCommand)[1]!.args[0].input).toMatchObject({
        ConditionExpression: "answeredAt = :expected",
        ExpressionAttributeValues: { ":expected": "2026-01-01T00:01:00.000Z" },
      });
      // 不正解の回数も渡すと、回数も比べる（回数が無いときは、回数の項目が無いこと）
      await repo.putGameAnswer(answer, { answeredAt: "t1", missCount: 2 });
      await repo.putGameAnswer(answer, { answeredAt: "t1", missCount: undefined });
      expect(ddb.commandCalls(PutCommand)[2]!.args[0].input).toMatchObject({
        ConditionExpression: "answeredAt = :expected AND missCount = :missCount",
        ExpressionAttributeValues: { ":expected": "t1", ":missCount": 2 },
      });
      expect(ddb.commandCalls(PutCommand)[3]!.args[0].input.ConditionExpression).toBe(
        "answeredAt = :expected AND attribute_not_exists(missCount)",
      );
      ddb.on(PutCommand).rejects(new ConditionalCheckFailedException({ message: "failed", $metadata: {} }));
      await expect(repo.putGameAnswer(answer, { answeredAt: undefined })).rejects.toBeInstanceOf(InvalidStateError);
    });

    it("削除は開催中でなければゲームを消し、その答えもまとめて消す", async () => {
      ddb.on(DeleteCommand).resolves({});
      ddb.on(QueryCommand).resolves({
        Items: [
          { gameId: "G1", userId: "u1", choiceId: "A", answeredAt: "x" },
          { gameId: "G1", userId: "u2", choiceId: "B", answeredAt: "x" },
        ],
      });
      ddb.on(BatchWriteCommand).resolves({});
      await repo.deleteGame("G1");
      expect(ddb.commandCalls(DeleteCommand)[0]!.args[0].input).toMatchObject({
        Key: { PK: "GAME#G1", SK: "META" },
        ConditionExpression: "attribute_exists(PK) AND #status <> :open",
      });
      expect(ddb.commandCalls(QueryCommand)[0]!.args[0].input).toMatchObject({
        IndexName: "GSI1",
        ExpressionAttributeValues: { ":pk": "GANSWERS#G1" },
      });
      const deletes = ddb.commandCalls(BatchWriteCommand)[0]!.args[0].input.RequestItems!.table!;
      expect(deletes.map((d) => d.DeleteRequest!.Key)).toEqual([
        { PK: "USER#u1", SK: "GANSWER#G1" },
        { PK: "USER#u2", SK: "GANSWER#G1" },
      ]);

      const failed = new ConditionalCheckFailedException({ message: "failed", $metadata: {} });
      ddb.on(DeleteCommand).rejects(failed);
      ddb.on(GetCommand).resolves({ Item: gameItem("open") });
      await expect(repo.deleteGame("G1")).rejects.toBeInstanceOf(InvalidStateError);
    });
  });

  describe("景品", () => {
    const prize: PrizeRecord = {
      prizeId: "P1",
      name: "TV",
      quantity: 2,
      positions: [1, 3],
      imageId: "I1",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };

    it("作成順に並べるため GSI1 に入れ、一覧は GSI1 から読む", async () => {
      ddb.on(PutCommand).resolves({});
      await repo.createPrize(prize);
      expect(ddb.commandCalls(PutCommand)[0]!.args[0].input).toMatchObject({
        Item: {
          PK: "PRIZE#P1",
          SK: "META",
          GSI1PK: "PRIZES",
          GSI1SK: "2026-01-01T00:00:00.000Z#P1",
          positions: [1, 3],
        },
        ConditionExpression: "attribute_not_exists(PK)",
      });
      ddb.on(QueryCommand).resolves({ Items: [{ PK: "PRIZE#P1", SK: "META", ...prize }] });
      expect(await repo.listPrizes()).toEqual([prize]);
    });

    it("説明・幹事メモのある更新はそれらを保存し、画像は消す", async () => {
      ddb.on(UpdateCommand).resolves({ Attributes: { ...prize, description: "メモ", adminNote: "棚 B" } });
      const updated = await repo.updatePrize(
        "P1",
        { name: "テレビ", description: "メモ", adminNote: "棚 B", quantity: 2, positions: [1] },
        "t",
      );
      expect(updated.description).toBe("メモ");
      expect(updated.adminNote).toBe("棚 B");
      const input = ddb.commandCalls(UpdateCommand)[0]!.args[0].input;
      expect(input.UpdateExpression).toMatch(/description = :description/);
      expect(input.UpdateExpression).toMatch(/adminNote = :adminNote/);
      expect(input.UpdateExpression).toMatch(/ REMOVE imageId$/);
      expect(input.ExpressionAttributeValues).toMatchObject({ ":description": "メモ", ":adminNote": "棚 B" });
    });

    it("画像を外す更新は imageId を消し、無い景品の更新・削除は NotFoundError", async () => {
      ddb.on(UpdateCommand).resolves({ Attributes: { ...prize, imageId: undefined, name: "テレビ" } });
      const updated = await repo.updatePrize("P1", { name: "テレビ", quantity: 2, positions: [1] }, "t");
      expect(updated.imageId).toBeUndefined();
      expect(ddb.commandCalls(UpdateCommand)[0]!.args[0].input.UpdateExpression).toMatch(
        / REMOVE imageId, description, adminNote$/,
      );

      const failed = new ConditionalCheckFailedException({ message: "failed", $metadata: {} });
      ddb.on(UpdateCommand).rejects(failed);
      await expect(repo.updatePrize("P1", { name: "x", quantity: 1, positions: [] }, "t")).rejects.toBeInstanceOf(
        NotFoundError,
      );
      ddb.on(DeleteCommand).rejects(failed);
      await expect(repo.deletePrize("P1")).rejects.toBeInstanceOf(NotFoundError);
    });
  });

  describe("設定", () => {
    it("保存されていない項目は既定値で補う", async () => {
      ddb.on(GetCommand).resolves({ Item: { PK: "SETTINGS", SK: "GLOBAL", moderation: "post" } });
      expect(await repo.getSettings()).toEqual({ ...DEFAULT_SETTINGS, moderation: "post" });
    });
  });
});
