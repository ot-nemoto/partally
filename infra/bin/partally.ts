import { App, Tags } from "aws-cdk-lib";
import { allowsOpenAsParticipant, PartallyStack } from "../lib/partally-stack.js";

const app = new App();

new PartallyStack(app, "Partally", {
  env: {
    account: process.env.CDK_DEFAULT_ACCOUNT,
    region: process.env.CDK_DEFAULT_REGION ?? "ap-northeast-1",
  },
  sessionSecretParam: app.node.tryGetContext("sessionSecretParam"),
  adminPasswordParam: app.node.tryGetContext("adminPasswordParam"),
  cloudfrontPrivateKeyParam: app.node.tryGetContext("cloudfrontPrivateKeyParam"),
  originVerifyParam: app.node.tryGetContext("originVerifyParam"),
  // DEPLOY_ENV はデプロイの CI が渡す（.github/workflows/ci.yml）
  openAsParticipant: allowsOpenAsParticipant(process.env.DEPLOY_ENV),
  // メールの送信元（SES で検証したアドレス）。渡さなければ、管理者のメールのログインを作らない
  mailFrom: process.env.PARTALLY_MAIL_FROM || undefined,
  budgetEmail: process.env.PARTALLY_BUDGET_EMAIL,
  budgetLimitUsd: process.env.PARTALLY_BUDGET_USD ? Number(process.env.PARTALLY_BUDGET_USD) : undefined,
});

Tags.of(app).add("Project", "partally");
