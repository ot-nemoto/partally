import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import {
  aws_apigatewayv2 as apigw,
  aws_budgets as budgets,
  CfnOutput,
  CustomResource,
  aws_cloudfront as cloudfront,
  aws_cognito as cognito,
  custom_resources as cr,
  Duration,
  aws_dynamodb as dynamodb,
  aws_iam as iam,
  aws_apigatewayv2_integrations as integrations,
  aws_lambda as lambda,
  aws_logs as logs,
  aws_lambda_nodejs as nodejs,
  aws_cloudfront_origins as origins,
  RemovalPolicy,
  Stack,
  type StackProps,
  aws_s3 as s3,
  aws_s3_deployment as s3deploy,
  aws_s3_notifications as s3n,
  aws_stepfunctions as sfn,
  aws_ssm as ssm,
  aws_stepfunctions_tasks as tasks,
} from "aws-cdk-lib";
import type { Construct } from "constructs";
import { contentSecurityPolicy } from "./csp.js";

export { contentSecurityPolicy };

export interface PartallyStackProps extends StackProps {
  /** 管理者パスワードを保存した SSM SecureString の名前（デプロイの CI が GitHub の Secret から書き込む） */
  adminPasswordParam: string;
  /** セッション署名鍵を保存した SSM SecureString の名前（デプロイ前に作成しておく） */
  sessionSecretParam: string;
  /** CloudFront 署名用の秘密鍵を保存する SSM SecureString の名前（デプロイ時に自動作成） */
  cloudfrontPrivateKeyParam: string;
  /** CloudFront から API へのリクエストに付ける秘密の値を保存する SSM SecureString の名前（デプロイ時に自動作成） */
  originVerifyParam: string;
  /**
   * 管理者が、暗証番号なしでその参加者として画面を開けるようにする（デバッグ用。#438）。本番では true にしない。
   * 省くと使えない
   */
  openAsParticipant?: boolean;
  /**
   * 管理者のパスコードのメールの送信元（#502）。SES で検証済みのアドレスにする（検証していないとデプロイが失敗する）。
   * 省くと Cognito を作らず、管理者はパスワードだけで入る
   */
  mailFrom?: string | undefined;
  /** 指定すると月額予算アラートをこのアドレスへ送る */
  budgetEmail?: string;
  /** 月額予算アラートの閾値（USD） */
  budgetLimitUsd?: number;
}

const path = (p: string) => fileURLToPath(new URL(p, import.meta.url));
/** CloudFront から API へのリクエストに付けるヘッダの名前（api/src/app.ts と同じ） */
export const ORIGIN_VERIFY_HEADER = "X-Origin-Verify";

/** 「この人で開く」（#438）を使える環境か。develop だけで、指定が無い・知らない名前のときは使えない */
export const allowsOpenAsParticipant = (deployEnv: string | undefined) => deployEnv === "develop";

/** 管理者のログインの API（Hono の basePath "/api" を含む、CloudFront から API Gateway に届くパス） */
const ADMIN_LOGIN_PATHS = ["/api/admin/login", "/api/admin/login/code", "/api/admin/login/verify"];

/** 初期化 Lambda の関数名。GitHub Actions のロールの権限（infra/github-oidc.yaml）と Reset ワークフローで同じ名前を使う */
export const RESET_FUNCTION_NAME = "partally-reset";

export class PartallyStack extends Stack {
  constructor(scope: Construct, id: string, props: PartallyStackProps) {
    super(scope, id, props);

    // ---- DynamoDB（キー設計は docs/design.md「3. データモデル」）----
    const table = new dynamodb.TableV2(this, "Table", {
      partitionKey: { name: "PK", type: dynamodb.AttributeType.STRING },
      sortKey: { name: "SK", type: dynamodb.AttributeType.STRING },
      billing: dynamodb.Billing.onDemand(),
      // 期限のある記録（管理者のログインの試行回数）を自動で消す
      timeToLiveAttribute: "expiresAt",
      globalSecondaryIndexes: [
        {
          indexName: "GSI1",
          partitionKey: { name: "GSI1PK", type: dynamodb.AttributeType.STRING },
          sortKey: { name: "GSI1SK", type: dynamodb.AttributeType.STRING },
        },
        {
          indexName: "GSI2",
          partitionKey: { name: "GSI2PK", type: dynamodb.AttributeType.STRING },
          sortKey: { name: "GSI2SK", type: dynamodb.AttributeType.STRING },
        },
      ],
      removalPolicy: RemovalPolicy.RETAIN,
    });

    // ---- 写真（S3 + CloudFront 署名用の鍵）----
    const photoBucket = new s3.Bucket(this, "PhotoBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      // ブラウザから署名付き POST で直接アップロードする。POST は署名済みポリシーが無いと受け付けられない
      cors: [{ allowedMethods: [s3.HttpMethods.POST], allowedOrigins: ["*"], allowedHeaders: ["*"] }],
      lifecycleRules: [
        { abortIncompleteMultipartUploadAfter: Duration.days(1) },
        // 受け口に残ったもの（片方だけ届いた・取り込みで無視された）は 1 日で消す
        { prefix: "uploads/", expiration: Duration.days(1) },
      ],
      removalPolicy: RemovalPolicy.RETAIN,
    });

    const keyPairFunction = new nodejs.NodejsFunction(this, "CloudFrontKeyPairFunction", {
      entry: path("../lambda/cloudfront-keypair.ts"),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: Duration.seconds(30),
      bundling: { format: nodejs.OutputFormat.ESM, minify: true },
    });
    const privateKeyParamArn = this.formatArn({
      service: "ssm",
      resource: "parameter",
      resourceName: props.cloudfrontPrivateKeyParam.replace(/^\//, ""),
    });
    keyPairFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter", "ssm:PutParameter", "ssm:DeleteParameter"],
        resources: [privateKeyParamArn],
      }),
    );
    const keyPair = new CustomResource(this, "CloudFrontKeyPair", {
      serviceToken: new cr.Provider(this, "CloudFrontKeyPairProvider", { onEventHandler: keyPairFunction })
        .serviceToken,
      properties: { ParameterName: props.cloudfrontPrivateKeyParam },
    });
    const photoPublicKey = new cloudfront.PublicKey(this, "PhotoPublicKey", {
      encodedKey: keyPair.getAttString("PublicKey"),
      comment: "partally: 写真の署名付き Cookie / URL",
    });
    const photoKeyGroup = new cloudfront.KeyGroup(this, "PhotoKeyGroup", { items: [photoPublicKey] });

    // CloudFront から API へのリクエストに付ける秘密の値（X-Origin-Verify）。API Gateway の元の URL に直接送られたものを
    // API が断るために使う（CloudFront を迂回して、応答のヘッダや接続元を偽れないようにする）
    const originSecretFunction = new nodejs.NodejsFunction(this, "OriginSecretFunction", {
      entry: path("../lambda/origin-secret.ts"),
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      timeout: Duration.seconds(30),
      bundling: { format: nodejs.OutputFormat.ESM, minify: true },
    });
    const originVerifyParamArn = this.formatArn({
      service: "ssm",
      resource: "parameter",
      resourceName: props.originVerifyParam.replace(/^\//, ""),
    });
    originSecretFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["ssm:GetParameter", "ssm:PutParameter", "ssm:DeleteParameter"],
        resources: [originVerifyParamArn],
      }),
    );
    const originSecret = new CustomResource(this, "OriginSecret", {
      serviceToken: new cr.Provider(this, "OriginSecretProvider", { onEventHandler: originSecretFunction })
        .serviceToken,
      properties: { ParameterName: props.originVerifyParam },
    });

    // ---- API（Lambda + HTTP API）----
    const sessionSecret = ssm.StringParameter.fromSecureStringParameterAttributes(this, "SessionSecret", {
      parameterName: props.sessionSecretParam,
    });
    // 管理者パスワードは値をテンプレート・環境変数に入れず、Lambda が SSM から読む
    const adminPassword = ssm.StringParameter.fromSecureStringParameterAttributes(this, "AdminPassword", {
      parameterName: props.adminPasswordParam,
    });

    const httpApi = new apigw.HttpApi(this, "HttpApi", { createDefaultStage: false });
    const apiStage = new apigw.HttpStage(this, "DefaultStage", {
      httpApi,
      stageName: "$default",
      autoDeploy: true,
      // 呼び出し回数の上限（超えると 429）。参加者 100 人なら、開催中のゲームの確認（5 秒ごと）だけで毎秒 20 回になり、
      // ゲームで全員がほぼ同時に答えると数秒のうちに 100 回近く重なる。余裕を見て、毎秒 200 回・一度に 400 回までにする。
      // 料金は呼び出し回数で決まるので、上限を上げても料金は変わらない（使いすぎの歯止めのための値）
      throttle: { rateLimit: 200, burstLimit: 400 },
    });

    // ---- 静的サイト（S3 + CloudFront）----
    const webBucket = new s3.Bucket(this, "WebBucket", {
      blockPublicAccess: s3.BlockPublicAccess.BLOCK_ALL,
      enforceSSL: true,
      removalPolicy: RemovalPolicy.DESTROY,
      autoDeleteObjects: true,
    });

    // 拡張子のないパスは SPA の index.html を返す。/api 等の別ビヘイビアには適用しない
    const spaRewrite = new cloudfront.Function(this, "SpaRewrite", {
      runtime: cloudfront.FunctionRuntime.JS_2_0,
      code: cloudfront.FunctionCode.fromInline(`
function handler(event) {
  var request = event.request;
  var last = request.uri.split("/").pop();
  if (last.indexOf(".") === -1) request.uri = "/index.html";
  return request;
}`),
    });

    // 画面・API・写真のすべての応答に付けるセキュリティ用のヘッダ（料金はかからない）。
    // - HSTS: 以後は HTTPS だけで開かせる
    // - nosniff: 写真などを、送った Content-Type 以外（HTML やスクリプト）として扱わせない
    // - X-Frame-Options / frame-ancestors: ほかのサイトの枠（iframe）に入れさせない（クリックジャッキング対策）
    // - Referrer-Policy: ほかのサイトへ URL を送らない（参加リンク /q/<トークン> の URL にトークンが入るため）
    // - CSP: 読み込み元を絞る CSP（csp.ts）。違反は /api/csp-report でログに残る（#227）
    const securityHeaders = new cloudfront.ResponseHeadersPolicy(this, "SecurityHeaders", {
      securityHeadersBehavior: {
        strictTransportSecurity: { accessControlMaxAge: Duration.days(365), includeSubdomains: false, override: true },
        contentTypeOptions: { override: true },
        frameOptions: { frameOption: cloudfront.HeadersFrameOption.DENY, override: true },
        referrerPolicy: { referrerPolicy: cloudfront.HeadersReferrerPolicy.SAME_ORIGIN, override: true },
        contentSecurityPolicy: { contentSecurityPolicy: contentSecurityPolicy(this.region), override: true },
      },
    });

    // S3 のキーは photos/... なので、パスを書き換えずにそのまま写真バケットへ送る
    const photoOrigin = origins.S3BucketOrigin.withOriginAccessControl(photoBucket);
    const photoBehavior: cloudfront.BehaviorOptions = {
      origin: photoOrigin,
      viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
      cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
      trustedKeyGroups: [photoKeyGroup],
      responseHeadersPolicy: securityHeaders,
    };

    const distribution = new cloudfront.Distribution(this, "Distribution", {
      defaultRootObject: "index.html",
      priceClass: cloudfront.PriceClass.PRICE_CLASS_200,
      httpVersion: cloudfront.HttpVersion.HTTP2_AND_3,
      defaultBehavior: {
        origin: origins.S3BucketOrigin.withOriginAccessControl(webBucket),
        viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.REDIRECT_TO_HTTPS,
        cachePolicy: cloudfront.CachePolicy.CACHING_OPTIMIZED,
        functionAssociations: [{ function: spaRewrite, eventType: cloudfront.FunctionEventType.VIEWER_REQUEST }],
        responseHeadersPolicy: securityHeaders,
      },
      additionalBehaviors: {
        "/api/*": {
          origin: new origins.HttpOrigin(`${httpApi.apiId}.execute-api.${this.region}.amazonaws.com`, {
            customHeaders: { [ORIGIN_VERIFY_HEADER]: originSecret.getAttString("Secret") },
          }),
          viewerProtocolPolicy: cloudfront.ViewerProtocolPolicy.HTTPS_ONLY,
          allowedMethods: cloudfront.AllowedMethods.ALLOW_ALL,
          cachePolicy: cloudfront.CachePolicy.CACHING_DISABLED,
          originRequestPolicy: cloudfront.OriginRequestPolicy.ALL_VIEWER_EXCEPT_HOST_HEADER,
          responseHeadersPolicy: securityHeaders,
        },
        // 公開済みは署名付き Cookie、検閲待ちは署名付き URL が無いと 403 になる
        "/photos/approved/*": photoBehavior,
        "/photos/pending/*": photoBehavior,
        // 景品の画像は管理画面と（見せる設定のときの）参加者の画面に署名付き URL で渡す
        "/prizes/*": photoBehavior,
      },
    });

    // ---- Lambda ----
    const commonEnv = {
      TABLE_NAME: table.tableName,
      PHOTO_BUCKET: photoBucket.bucketName,
      DISTRIBUTION_ID: distribution.distributionId,
      NODE_OPTIONS: "--enable-source-maps",
    };
    const bundling: nodejs.BundlingOptions = {
      format: nodejs.OutputFormat.ESM,
      minify: true,
      sourceMap: true,
      // ESM バンドル内で CommonJS 依存が require を使えるようにする
      banner: "import { createRequire } from 'module'; const require = createRequire(import.meta.url);",
    };

    // 制限時間のあるラウンドの見張り（#443）。誰も画面を開いていなくても、時間で次の問題へ進める・終了する。
    // ラウンドを開始したときに API が 1 つ始め、「確認 → 返された時刻まで待つ」を、ラウンドが終わるまで繰り返す
    const roundTimerFunction = new nodejs.NodejsFunction(this, "RoundTimerFunction", {
      entry: path("../../api/src/round-timer-lambda.ts"),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(30),
      environment: { TABLE_NAME: table.tableName, NODE_OPTIONS: "--enable-source-maps" },
      bundling,
      logGroup: new logs.LogGroup(this, "RoundTimerLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    table.grantReadWriteData(roundTimerFunction);
    const checkRound = new tasks.LambdaInvoke(this, "CheckRound", {
      lambdaFunction: roundTimerFunction,
      payloadResponseOnly: true,
      retryOnServiceExceptions: false,
    });
    // 一時的な失敗で見張りが止まらないようにする（それでも失敗したら止まり、画面からの確認で進む）
    checkRound.addRetry({ errors: ["States.ALL"], interval: Duration.seconds(2), backoffRate: 2, maxAttempts: 5 });
    const waitForRound = new sfn.Wait(this, "WaitForRound", {
      time: sfn.WaitTime.timestampPath("$.waitUntil"),
    });
    const roundTimer = new sfn.StateMachine(this, "RoundTimer", {
      definitionBody: sfn.DefinitionBody.fromChainable(
        checkRound.next(
          new sfn.Choice(this, "RoundDone")
            .when(sfn.Condition.booleanEquals("$.done", true), new sfn.Succeed(this, "RoundTimerEnd"))
            .otherwise(waitForRound.next(checkRound)),
        ),
      ),
      // 最も長いラウンド（20 問 × 180 分 = 60 時間）より長くする
      timeout: Duration.days(7),
    });

    const apiFunction = new nodejs.NodejsFunction(this, "ApiFunction", {
      entry: path("../../api/src/lambda.ts"),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 512,
      timeout: Duration.seconds(10),
      environment: {
        ...commonEnv,
        ADMIN_PASSWORD_PARAM: props.adminPasswordParam,
        SESSION_SECRET_PARAM: props.sessionSecretParam,
        CLOUDFRONT_PRIVATE_KEY_PARAM: props.cloudfrontPrivateKeyParam,
        ORIGIN_VERIFY_PARAM: props.originVerifyParam,
        CLOUDFRONT_KEY_PAIR_ID: photoPublicKey.publicKeyId,
        ROUND_TIMER_ARN: roundTimer.stateMachineArn,
        ...(props.openAsParticipant ? { OPEN_AS_PARTICIPANT: "true" } : {}),
      },
      bundling,
      logGroup: new logs.LogGroup(this, "ApiLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    table.grantReadWriteData(apiFunction);
    roundTimer.grantStartExecution(apiFunction);
    sessionSecret.grantRead(apiFunction);
    adminPassword.grantRead(apiFunction);
    // 署名付き POST はこの関数の権限で S3 に書き込まれる
    photoBucket.grantReadWrite(apiFunction);
    photoBucket.grantDelete(apiFunction);
    apiFunction.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["ssm:GetParameter"], resources: [privateKeyParamArn] }),
    );
    apiFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["cloudfront:CreateInvalidation"],
        resources: [`arn:aws:cloudfront::${this.account}:distribution/${distribution.distributionId}`],
      }),
    );
    // API は起動時に秘密鍵を読むので、鍵を作ってから関数を作る
    apiFunction.node.addDependency(keyPair);
    apiFunction.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["ssm:GetParameter"], resources: [originVerifyParamArn] }),
    );

    const mailLogin = props.mailFrom ? this.createMailLogin(props.mailFrom) : undefined;
    mailLogin?.attach(apiFunction);

    // 関数がディストリビューション ID を参照するため、HTTP API とは別にルートを作る
    const apiIntegration = new integrations.HttpLambdaIntegration("ApiIntegration", apiFunction);
    new apigw.HttpRoute(httpApi, "DefaultRoute", {
      httpApi,
      routeKey: apigw.HttpRouteKey.DEFAULT,
      integration: apiIntegration,
    });
    // 管理者のログインだけは別のルートにして、低い上限（毎秒 5 回・一度に 10 回）を付ける。
    // ステージ全体の上限は参加者の一斉の答えに合わせて高くしたので、パスワード・パスコードの総当たりはこちらで抑える
    const adminLoginRoutes = ADMIN_LOGIN_PATHS.map(
      (routePath, i) =>
        new apigw.HttpRoute(httpApi, ["AdminLoginRoute", "AdminLoginCodeRoute", "AdminLoginVerifyRoute"][i]!, {
          httpApi,
          routeKey: apigw.HttpRouteKey.with(routePath, apigw.HttpMethod.POST),
          integration: apiIntegration,
        }),
    );
    const cfnStage = apiStage.node.defaultChild as apigw.CfnStage;
    // RouteSettings はそのまま CloudFormation に渡る JSON なので、項目名は CloudFormation の書き方（先頭が大文字）にする
    cfnStage.routeSettings = Object.fromEntries(
      ADMIN_LOGIN_PATHS.map((p) => [`POST ${p}`, { ThrottlingRateLimit: 5, ThrottlingBurstLimit: 10 }]),
    );
    // ルートの設定は、そのルートができてから付ける（無いルートの設定はデプロイで失敗する）
    apiStage.node.addDependency(...adminLoginRoutes);

    const ingestFunction = new nodejs.NodejsFunction(this, "PhotoIngestFunction", {
      entry: path("../../api/src/ingest-lambda.ts"),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.seconds(30),
      environment: commonEnv,
      bundling,
      logGroup: new logs.LogGroup(this, "PhotoIngestLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    table.grantReadWriteData(ingestFunction);
    photoBucket.grantReadWrite(ingestFunction);
    photoBucket.grantDelete(ingestFunction);
    photoBucket.addEventNotification(s3.EventType.OBJECT_CREATED, new s3n.LambdaDestination(ingestFunction), {
      prefix: "uploads/",
      suffix: "/full.jpg",
    });

    // 本番データの初期化と、管理者のログインの制限の解除。GitHub Actions の Reset・Unlock admin login ワークフローが
    // 関数名で呼ぶ（infra/github-oidc.yaml で呼び出しを許可）
    const resetFunction = new nodejs.NodejsFunction(this, "ResetFunction", {
      functionName: RESET_FUNCTION_NAME,
      entry: path("../../api/src/reset-lambda.ts"),
      handler: "handler",
      runtime: lambda.Runtime.NODEJS_22_X,
      architecture: lambda.Architecture.ARM_64,
      memorySize: 256,
      timeout: Duration.minutes(5),
      environment: commonEnv,
      bundling,
      logGroup: new logs.LogGroup(this, "ResetLogs", {
        retention: logs.RetentionDays.ONE_MONTH,
        removalPolicy: RemovalPolicy.DESTROY,
      }),
    });
    table.grantReadWriteData(resetFunction);
    // デプロイの CI が、プライマリー管理者をこの関数で登録する
    mailLogin?.attach(resetFunction);
    // 写真の中身は読まず、一覧と削除だけを許可する
    resetFunction.addToRolePolicy(
      new iam.PolicyStatement({ actions: ["s3:ListBucket"], resources: [photoBucket.bucketArn] }),
    );
    photoBucket.grantDelete(resetFunction);
    resetFunction.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ["cloudfront:CreateInvalidation"],
        resources: [`arn:aws:cloudfront::${this.account}:distribution/${distribution.distributionId}`],
      }),
    );

    // web/dist が無い場合（npm run build 前の synth やテスト）はアップロードを省く
    const webDist = path("../../web/dist");
    if (existsSync(webDist)) {
      // ハッシュ付きファイルは長期キャッシュ、index.html は毎回確認させる
      new s3deploy.BucketDeployment(this, "DeployAssets", {
        sources: [s3deploy.Source.asset(webDist, { exclude: ["index.html"] })],
        destinationBucket: webBucket,
        cacheControl: [s3deploy.CacheControl.fromString("public, max-age=31536000, immutable")],
        prune: false,
      });
      new s3deploy.BucketDeployment(this, "DeployIndex", {
        sources: [s3deploy.Source.asset(webDist, { exclude: ["*", "!index.html"] })],
        destinationBucket: webBucket,
        cacheControl: [s3deploy.CacheControl.fromString("no-cache")],
        prune: false,
        distribution,
        distributionPaths: ["/index.html"],
      });
    }

    // ---- 予算アラート ----
    if (props.budgetEmail) {
      new budgets.CfnBudget(this, "MonthlyBudget", {
        budget: {
          budgetType: "COST",
          timeUnit: "MONTHLY",
          budgetLimit: { amount: props.budgetLimitUsd ?? 5, unit: "USD" },
          costFilters: { TagKeyValue: ["user:Project$partally"] },
        },
        notificationsWithSubscribers: [
          {
            notification: {
              notificationType: "ACTUAL",
              comparisonOperator: "GREATER_THAN",
              threshold: 80,
              thresholdType: "PERCENTAGE",
            },
            subscribers: [{ subscriptionType: "EMAIL", address: props.budgetEmail }],
          },
        ],
      });
    }

    new CfnOutput(this, "Url", { value: `https://${distribution.distributionDomainName}` });
    new CfnOutput(this, "AdminUrl", { value: `https://${distribution.distributionDomainName}/admin` });
    new CfnOutput(this, "TableName", { value: table.tableName });
    new CfnOutput(this, "PhotoBucketName", { value: photoBucket.bucketName });
  }

  /**
   * 管理者のメールのパスコードでのログイン（#502）。Cognito がパスコードを作って SES で送り、確かめる。
   * 誰が管理者かは DynamoDB が正で、ここには「パスコードを送る相手」だけを置く
   */
  private createMailLogin(mailFrom: string) {
    const userPool = new cognito.UserPool(this, "AdminUserPool", {
      // メールのパスコードには Essentials 以上のプランが要る
      featurePlan: cognito.FeaturePlan.ESSENTIALS,
      selfSignUpEnabled: false,
      signInAliases: { email: true },
      signInCaseSensitive: false,
      standardAttributes: { email: { required: true, mutable: false } },
      // パスワードは Cognito の仕様で外せない。誰にも知らせない乱数を入れておく（api/src/admin-mail-login.ts）
      signInPolicy: { allowedFirstAuthFactors: { password: true, emailOtp: true } },
      accountRecovery: cognito.AccountRecovery.NONE,
      mfa: cognito.Mfa.OFF,
      // メールのパスコードは、SES からの送信でだけ使える
      email: cognito.UserPoolEmail.withSES({ fromEmail: mailFrom, fromName: "partally", sesRegion: this.region }),
      removalPolicy: RemovalPolicy.DESTROY,
    });
    const client = userPool.addClient("AdminWebClient", {
      authFlows: { user: true },
      preventUserExistenceErrors: true,
      // パスコードの期限。api/src/routes/auth.ts の ADMIN_CODE_MAX_AGE と同じ
      authSessionValidity: Duration.minutes(10),
      // OAuth の画面は使わない
      disableOAuth: true,
    });
    return {
      attach: (fn: lambda.Function) => {
        fn.addEnvironment("USER_POOL_ID", userPool.userPoolId);
        fn.addEnvironment("USER_POOL_CLIENT_ID", client.userPoolClientId);
        userPool.grant(
          fn,
          "cognito-idp:AdminCreateUser",
          "cognito-idp:AdminSetUserPassword",
          "cognito-idp:AdminDeleteUser",
        );
        // SES がサンドボックスの間、登録した人に確認メールを送る（確認済みのアドレスは消さない）
        fn.addToRolePolicy(new iam.PolicyStatement({ actions: ["ses:GetAccount"], resources: ["*"] }));
        fn.addToRolePolicy(
          new iam.PolicyStatement({
            actions: ["ses:GetEmailIdentity", "ses:CreateEmailIdentity", "ses:DeleteEmailIdentity"],
            resources: [this.formatArn({ service: "ses", resource: "identity", resourceName: "*" })],
          }),
        );
      },
    };
  }
}
