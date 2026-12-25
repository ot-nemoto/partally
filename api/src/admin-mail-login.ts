import { randomBytes } from "node:crypto";
import {
  AdminCreateUserCommand,
  AdminDeleteUserCommand,
  AdminSetUserPasswordCommand,
  type CognitoIdentityProviderClient,
  InitiateAuthCommand,
  RespondToAuthChallengeCommand,
  RevokeTokenCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import {
  CreateEmailIdentityCommand,
  DeleteEmailIdentityCommand,
  GetAccountCommand,
  GetEmailIdentityCommand,
  type SESv2Client,
} from "@aws-sdk/client-sesv2";
import { ulid } from "ulid";
import type { Repository } from "./repository.js";

/** パスコードを確かめた結果。mismatch は入力し直せる。expired は送り直しが要る（画面には区別して伝えない。登録の有無が分かるため） */
export type CodeResult = "ok" | "mismatch" | "expired";

/**
 * 管理者のメールのパスコードでのログイン（#502）。パスコードの発行・送信・確認は Cognito に任せる。
 * 誰が管理者かは DynamoDB を正とし、Cognito は「そのアドレスのメールを受け取れる人か」を確かめるためだけに使う
 */
export interface AdminMailLogin {
  /** パスコードを受け取れるようにする。何度呼んでも同じ結果になる */
  addUser(email: string): Promise<void>;
  removeUser(email: string): Promise<void>;
  /** SES がサンドボックスの間、受け取る人のアドレスの確認メールを送る（確認済み・サンドボックスの外なら何もしない） */
  requestMailVerification(email: string): Promise<void>;
  /** パスコードを送り、確認に使う値を返す。送れなかったときは undefined */
  sendCode(email: string): Promise<string | undefined>;
  verifyCode(input: { email: string; code: string; session: string }): Promise<CodeResult>;
}

/** エラーの種類。メールアドレスを含みうるので、説明文は記録に残さない */
const errorName = (e: unknown) => (e instanceof Error ? e.name : "unknown");

export class CognitoMailLogin implements AdminMailLogin {
  constructor(
    private readonly deps: {
      cognito: CognitoIdentityProviderClient;
      ses: SESv2Client;
      userPoolId: string;
      clientId: string;
    },
  ) {}

  async addUser(email: string) {
    const { cognito, userPoolId } = this.deps;
    try {
      await cognito.send(
        new AdminCreateUserCommand({
          UserPoolId: userPoolId,
          Username: email,
          // Cognito の招待メール（仮のパスワード入り）は送らない
          MessageAction: "SUPPRESS",
          // パスコードは確認済みのアドレスにだけ送られる。本人の確認は、初めてのログインで行う（DynamoDB の status）
          UserAttributes: [
            { Name: "email", Value: email },
            { Name: "email_verified", Value: "true" },
          ],
        }),
      );
    } catch (e) {
      if (errorName(e) !== "UsernameExistsException") throw e;
    }
    // パスワードは Cognito の仕様で無くせないので、誰にも知らせない乱数にする（仮のパスワードのままではログインできない）
    await cognito.send(
      new AdminSetUserPasswordCommand({
        UserPoolId: userPoolId,
        Username: email,
        Password: `Aa1!${randomBytes(48).toString("base64url")}`,
        Permanent: true,
      }),
    );
  }

  async removeUser(email: string) {
    try {
      await this.deps.cognito.send(new AdminDeleteUserCommand({ UserPoolId: this.deps.userPoolId, Username: email }));
    } catch (e) {
      if (errorName(e) !== "UserNotFoundException") throw e;
    }
  }

  async requestMailVerification(email: string) {
    const { ses } = this.deps;
    if ((await ses.send(new GetAccountCommand({}))).ProductionAccessEnabled) return;
    try {
      const identity = await ses.send(new GetEmailIdentityCommand({ EmailIdentity: email }));
      if (identity.VerifiedForSendingStatus) return;
      // 確認メールのリンクは 24 時間で切れる。登録し直すと、もう一度送られる
      await ses.send(new DeleteEmailIdentityCommand({ EmailIdentity: email }));
    } catch (e) {
      if (errorName(e) !== "NotFoundException") throw e;
    }
    await ses.send(new CreateEmailIdentityCommand({ EmailIdentity: email }));
  }

  async sendCode(email: string) {
    const { cognito, clientId } = this.deps;
    try {
      const first = await cognito.send(
        new InitiateAuthCommand({
          AuthFlow: "USER_AUTH",
          ClientId: clientId,
          AuthParameters: { USERNAME: email, PREFERRED_CHALLENGE: "EMAIL_OTP" },
        }),
      );
      if (first.ChallengeName === "EMAIL_OTP") return first.Session;
      // 方法を選ぶよう求められたときは、メールのパスコードを選ぶ
      if (first.ChallengeName === "SELECT_CHALLENGE") {
        const selected = await cognito.send(
          new RespondToAuthChallengeCommand({
            ChallengeName: "SELECT_CHALLENGE",
            ClientId: clientId,
            Session: first.Session,
            ChallengeResponses: { USERNAME: email, ANSWER: "EMAIL_OTP" },
          }),
        );
        if (selected.ChallengeName === "EMAIL_OTP") return selected.Session;
      }
      console.error(JSON.stringify({ adminMailLogin: "unexpected_challenge", name: first.ChallengeName }));
    } catch (e) {
      // 応答から登録の有無が分からないよう、失敗は記録だけに残す
      console.error(JSON.stringify({ adminMailLogin: "send_failed", name: errorName(e) }));
    }
    return undefined;
  }

  async verifyCode({ email, code, session }: { email: string; code: string; session: string }): Promise<CodeResult> {
    const { cognito, clientId } = this.deps;
    try {
      const { AuthenticationResult: result } = await cognito.send(
        new RespondToAuthChallengeCommand({
          ChallengeName: "EMAIL_OTP",
          ClientId: clientId,
          Session: session,
          ChallengeResponses: { USERNAME: email, EMAIL_OTP_CODE: code },
        }),
      );
      if (!result) return "expired";
      // Cognito のトークンは使わない（ログインは自前のセッションで続ける）ので、失効させておく
      if (result.RefreshToken) {
        await cognito
          .send(new RevokeTokenCommand({ ClientId: clientId, Token: result.RefreshToken }))
          .catch((e) => console.error(JSON.stringify({ adminMailLogin: "revoke_failed", name: errorName(e) })));
      }
      return "ok";
    } catch (e) {
      switch (errorName(e)) {
        case "CodeMismatchException":
          return "mismatch";
        case "ExpiredCodeException":
        case "NotAuthorizedException":
        case "UserNotFoundException":
        case "TooManyFailedAttemptsException":
        case "TooManyRequestsException":
        case "LimitExceededException":
          return "expired";
        default:
          throw e;
      }
    }
  }
}

/** ローカル開発・テスト用。メールは送らず、決まったパスコードで通す */
export class FakeMailLogin implements AdminMailLogin {
  readonly users = new Set<string>();
  readonly verificationRequests: string[] = [];

  constructor(
    private readonly code: string,
    private readonly onSend: (email: string, code: string) => void = () => {},
  ) {}

  async addUser(email: string) {
    this.users.add(email);
  }

  async removeUser(email: string) {
    this.users.delete(email);
  }

  async requestMailVerification(email: string) {
    this.verificationRequests.push(email);
  }

  async sendCode(email: string) {
    if (!this.users.has(email)) return undefined;
    this.onSend(email, this.code);
    return "fake-session";
  }

  async verifyCode({ email, code }: { email: string; code: string }): Promise<CodeResult> {
    if (!this.users.has(email)) return "expired";
    return code === this.code ? "ok" : "mismatch";
  }
}

/** デプロイのときに決めたアドレスを、プライマリー管理者にする。前のプライマリー管理者は、管理者から外す */
export async function setPrimaryAdmin(repo: Repository, mail: AdminMailLogin, email: string, now: Date) {
  await mail.addUser(email);
  // 確認メールの申し込みより先に登録する（SES の不具合で失敗しても、復旧用のコードで入れるように。#505）
  const removed = await repo.setPrimaryAdmin(email, ulid(), now.toISOString());
  for (const old of removed) await mail.removeUser(old);
  await mail.requestMailVerification(email);
}
