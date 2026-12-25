import {
  AdminCreateUserCommand,
  AdminSetUserPasswordCommand,
  CognitoIdentityProviderClient,
  InitiateAuthCommand,
  RespondToAuthChallengeCommand,
  RevokeTokenCommand,
} from "@aws-sdk/client-cognito-identity-provider";
import {
  CreateEmailIdentityCommand,
  DeleteEmailIdentityCommand,
  GetAccountCommand,
  GetEmailIdentityCommand,
  SESv2Client,
} from "@aws-sdk/client-sesv2";
import { mockClient } from "aws-sdk-client-mock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CognitoMailLogin } from "./admin-mail-login.js";

const cognito = mockClient(CognitoIdentityProviderClient);
const ses = mockClient(SESv2Client);
const mail = new CognitoMailLogin({
  cognito: new CognitoIdentityProviderClient({}),
  ses: new SESv2Client({}),
  userPoolId: "pool",
  clientId: "client",
});
const EMAIL = "a@example.com";
const awsError = (name: string) => Object.assign(new Error(`${EMAIL} の説明`), { name });

describe("CognitoMailLogin", () => {
  let errors: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    cognito.reset();
    ses.reset();
    errors = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => errors.mockRestore());

  it("登録では招待メールを送らず、登録済みでも成功にする", async () => {
    cognito.on(AdminCreateUserCommand).rejects(awsError("UsernameExistsException"));
    cognito.on(AdminSetUserPasswordCommand).resolves({});
    await mail.addUser(EMAIL);
    expect(cognito.commandCalls(AdminCreateUserCommand)[0]!.args[0].input.MessageAction).toBe("SUPPRESS");
    expect(cognito.commandCalls(AdminSetUserPasswordCommand)[0]!.args[0].input.Permanent).toBe(true);
  });

  describe("SES の確認メール", () => {
    beforeEach(() => {
      ses.on(GetAccountCommand).resolves({ ProductionAccessEnabled: false });
      ses.on(CreateEmailIdentityCommand).resolves({});
      ses.on(DeleteEmailIdentityCommand).resolves({});
    });

    it("まだ無いアドレスには送る", async () => {
      ses.on(GetEmailIdentityCommand).rejects(awsError("NotFoundException"));
      await mail.requestMailVerification(EMAIL);
      expect(ses.commandCalls(CreateEmailIdentityCommand)).toHaveLength(1);
      expect(ses.commandCalls(DeleteEmailIdentityCommand)).toHaveLength(0);
    });

    it("確認が済んでいなければ、登録し直してもう一度送る", async () => {
      ses.on(GetEmailIdentityCommand).resolves({ VerifiedForSendingStatus: false });
      await mail.requestMailVerification(EMAIL);
      expect(ses.commandCalls(DeleteEmailIdentityCommand)).toHaveLength(1);
      expect(ses.commandCalls(CreateEmailIdentityCommand)).toHaveLength(1);
    });

    it("確認済みのアドレス（送信元など）と、サンドボックスの外では何もしない", async () => {
      ses.on(GetEmailIdentityCommand).resolves({ VerifiedForSendingStatus: true });
      await mail.requestMailVerification(EMAIL);
      ses.on(GetAccountCommand).resolves({ ProductionAccessEnabled: true });
      ses.on(GetEmailIdentityCommand).rejects(awsError("NotFoundException"));
      await mail.requestMailVerification(EMAIL);
      expect(ses.commandCalls(DeleteEmailIdentityCommand)).toHaveLength(0);
      expect(ses.commandCalls(CreateEmailIdentityCommand)).toHaveLength(0);
    });
  });

  it("パスコードを送る。方法を選ぶよう求められたら EMAIL_OTP を選ぶ", async () => {
    cognito.on(InitiateAuthCommand).resolves({ ChallengeName: "EMAIL_OTP", Session: "s1" });
    expect(await mail.sendCode(EMAIL)).toBe("s1");
    cognito.on(InitiateAuthCommand).resolves({ ChallengeName: "SELECT_CHALLENGE", Session: "s1" });
    cognito.on(RespondToAuthChallengeCommand).resolves({ ChallengeName: "EMAIL_OTP", Session: "s2" });
    expect(await mail.sendCode(EMAIL)).toBe("s2");
  });

  it("送れなかったら undefined。記録にアドレスを残さない", async () => {
    cognito.on(InitiateAuthCommand).rejects(awsError("CodeDeliveryFailureException"));
    expect(await mail.sendCode(EMAIL)).toBeUndefined();
    expect(JSON.stringify(errors.mock.calls)).toContain("CodeDeliveryFailureException");
    expect(JSON.stringify(errors.mock.calls)).not.toContain(EMAIL);
  });

  it("パスコードが合ったら ok にし、使わないトークンを失効させる。違えば mismatch、期限切れは expired", async () => {
    const input = { email: EMAIL, code: "123456", session: "s" };
    cognito.on(RespondToAuthChallengeCommand).resolves({ AuthenticationResult: { RefreshToken: "r" } });
    cognito.on(RevokeTokenCommand).resolves({});
    expect(await mail.verifyCode(input)).toBe("ok");
    expect(cognito.commandCalls(RevokeTokenCommand)[0]!.args[0].input.Token).toBe("r");
    cognito.on(RespondToAuthChallengeCommand).rejects(awsError("CodeMismatchException"));
    expect(await mail.verifyCode(input)).toBe("mismatch");
    cognito.on(RespondToAuthChallengeCommand).rejects(awsError("NotAuthorizedException"));
    expect(await mail.verifyCode(input)).toBe("expired");
    // もう一度パスコードを求められたときなど、結果が無ければ通さない
    cognito.on(RespondToAuthChallengeCommand).resolves({ ChallengeName: "EMAIL_OTP" });
    expect(await mail.verifyCode(input)).toBe("expired");
  });
});
