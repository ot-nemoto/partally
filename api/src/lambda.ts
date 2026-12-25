import { handle, type LambdaContext, type LambdaEvent } from "@hono/aws-lambda";
import { type AppDeps, createApp } from "./app.js";
import {
  createMailLogin,
  createPhotoStorage,
  createRepository,
  createRoundTimerStarter,
  getParameter,
  requireEnv,
} from "./aws.js";
import { CloudFrontSigner } from "./url-signer.js";

let app: ReturnType<typeof handle> | undefined;

/** コールドスタート時に一度だけ秘密情報を取得して、アプリの部品を組み立てる */
async function init(): Promise<AppDeps> {
  const [sessionSecret, cloudfrontPrivateKey, originVerifySecret] = await Promise.all([
    getParameter(requireEnv("SESSION_SECRET_PARAM"), true),
    getParameter(requireEnv("CLOUDFRONT_PRIVATE_KEY_PARAM"), true),
    getParameter(requireEnv("ORIGIN_VERIFY_PARAM"), true),
  ]);
  return {
    repo: createRepository(),
    storage: createPhotoStorage(),
    signer: new CloudFrontSigner(requireEnv("CLOUDFRONT_KEY_PAIR_ID"), cloudfrontPrivateKey),
    sessionSecret,
    secureCookies: true,
    startRoundTimer: createRoundTimerStarter(requireEnv("ROUND_TIMER_ARN")),
    originVerifySecret,
    mailLogin: createMailLogin(),
    // develop の環境だけで渡る（infra/lib/partally-stack.ts）
    openAsParticipant: process.env.OPEN_AS_PARTICIPANT === "true",
  };
}

export const handler = async (event: LambdaEvent, context: LambdaContext) => {
  app ??= handle(createApp(await init()));
  return app(event, context);
};
