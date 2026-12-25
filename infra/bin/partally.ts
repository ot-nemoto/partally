import { App, Tags } from "aws-cdk-lib";
import { allowsOpenAsParticipant, PartallyStack } from "../lib/partally-stack.js";

// 管理者のパスコードのメールの送信元（SES で検証したアドレス）。無いと管理画面に入れなくなるので、デプロイしない
const mailFrom = process.env.PARTALLY_MAIL_FROM;
if (!mailFrom)
  throw new Error("環境変数 PARTALLY_MAIL_FROM に、メールの送信元のアドレスを入れてください（docs/setup.md）");

const app = new App();

new PartallyStack(app, "Partally", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "ap-northeast-1",
  },
  sessionSecretParam: app.node.tryGetContext("sessionSecretParam"),
  cloudfrontPrivateKeyParam: app.node.tryGetContext("cloudfrontPrivateKeyParam"),
  originVerifyParam: app.node.tryGetContext("originVerifyParam"),
  // DEPLOY_ENV はデプロイの CI が渡す（.github/workflows/ci.yml）
  openAsParticipant: allowsOpenAsParticipant(process.env.DEPLOY_ENV),
  mailFrom,
  budgetEmail: process.env.PARTALLY_BUDGET_EMAIL,
  budgetLimitUsd: process.env.PARTALLY_BUDGET_USD ? Number(process.env.PARTALLY_BUDGET_USD) : undefined,
});

Tags.of(app).add("Project", "partally");
