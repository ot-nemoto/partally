import { CognitoIdentityProviderClient } from "@aws-sdk/client-cognito-identity-provider";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { S3Client } from "@aws-sdk/client-s3";
import { SESv2Client } from "@aws-sdk/client-sesv2";
import { SFNClient, StartExecutionCommand } from "@aws-sdk/client-sfn";
import { GetParameterCommand, SSMClient } from "@aws-sdk/client-ssm";
import { DynamoDBDocumentClient } from "@aws-sdk/lib-dynamodb";
import { type AdminMailLogin, CognitoMailLogin } from "./admin-mail-login.js";
import { DynamoRepository } from "./dynamo-repository.js";
import { S3PhotoStorage } from "./photo-storage.js";
import type { RoundTimerInput } from "./round-timer.js";

const ssm = new SSMClient({});

export function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`環境変数 ${name} が設定されていません`);
  return value;
}

export async function getParameter(name: string, withDecryption = false): Promise<string> {
  const { Parameter } = await ssm.send(new GetParameterCommand({ Name: name, WithDecryption: withDecryption }));
  if (!Parameter?.Value) throw new Error(`SSM パラメータ ${name} が空です`);
  return Parameter.Value;
}

export function createRepository(): DynamoRepository {
  const client = DynamoDBDocumentClient.from(new DynamoDBClient({}), {
    marshallOptions: { removeUndefinedValues: true },
  });
  return new DynamoRepository(client, requireEnv("TABLE_NAME"));
}

export function createPhotoStorage(): S3PhotoStorage {
  return new S3PhotoStorage(new S3Client({}), requireEnv("PHOTO_BUCKET"), requireEnv("DISTRIBUTION_ID"));
}

/** 管理者のメールのパスコードでのログイン（#502）。メールの設定をしていない環境では undefined */
export function createMailLogin(): AdminMailLogin | undefined {
  const userPoolId = process.env.USER_POOL_ID;
  const clientId = process.env.USER_POOL_CLIENT_ID;
  if (!userPoolId || !clientId) return undefined;
  return new CognitoMailLogin({
    cognito: new CognitoIdentityProviderClient({}),
    ses: new SESv2Client({}),
    userPoolId,
    clientId,
  });
}

/** 見張りを始める依頼を待つ上限。ラウンドの「開始」の応答を、いつまでも待たせない */
const ROUND_TIMER_START_TIMEOUT_MS = 2_000;

/** 制限時間のあるラウンドの見張り（Step Functions）を始める（#443） */
export function createRoundTimerStarter(stateMachineArn: string) {
  const client = new SFNClient({ maxAttempts: 2 });
  return async (input: RoundTimerInput) => {
    await client.send(new StartExecutionCommand({ stateMachineArn, input: JSON.stringify(input) }), {
      abortSignal: AbortSignal.timeout(ROUND_TIMER_START_TIMEOUT_MS),
    });
  };
}
