import { CloudFrontClient } from "@aws-sdk/client-cloudfront";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { emailSchema } from "@partally/shared";
import { setPrimaryAdmin } from "./admin-mail-login.js";
import { createMailLogin, createRepository, requireEnv } from "./aws.js";
import {
  ENABLE_RECOVERY_ACTION,
  enableRecovery,
  resetAll,
  SET_PRIMARY_ADMIN_ACTION,
  UNLOCK_ADMIN_LOGIN_ACTION,
} from "./reset.js";

/**
 * GitHub Actions から呼ばれる。
 * - Reset ワークフロー：`{"confirm": "..."}` で本番データをすべて消す
 * - Unlock admin login ワークフロー：`{"action": "unlock-admin-login"}` で管理者のログインの制限を解除する
 * - デプロイの CI：`{"action": "set-primary-admin", "email": "..."}` でプライマリー管理者を登録する
 * - Recover admin login ワークフロー：`{"action": "enable-admin-recovery", "code": "..."}` で復旧用のコードを 1 時間、1 回だけ使えるようにする
 */
export const handler = async (event: { confirm?: unknown; action?: unknown; email?: unknown; code?: unknown }) => {
  if (event?.action === SET_PRIMARY_ADMIN_ACTION) {
    await setPrimaryAdmin(createRepository(), createMailLogin(), emailSchema.parse(event.email), new Date());
    return {};
  }
  if (event?.action === ENABLE_RECOVERY_ACTION) {
    await enableRecovery(createRepository(), event.code, new Date());
    console.log(JSON.stringify({ enableAdminRecovery: true }));
    return {};
  }
  if (event?.action === UNLOCK_ADMIN_LOGIN_ACTION) {
    const cleared = await createRepository().clearAdminLoginAttempts();
    console.log(JSON.stringify({ unlockAdminLogin: { cleared } }));
    return { cleared };
  }
  const result = await resetAll(
    {
      ddb: DynamoDBDocumentClient.from(new DynamoDBClient({})),
      tableName: requireEnv("TABLE_NAME"),
      s3: new S3Client({}),
      bucket: requireEnv("PHOTO_BUCKET"),
      cloudfront: new CloudFrontClient({}),
      distributionId: requireEnv("DISTRIBUTION_ID"),
    },
    event?.confirm,
  );
  console.log(JSON.stringify({ reset: result }));
  return result;
};
