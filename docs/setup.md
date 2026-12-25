# 初期設定・デプロイ手順

partally を AWS にデプロイするまでの手順。デプロイ方法は 2 通りある。

| 方法 | 向いている場面 |
|---|---|
| [A. GitHub Actions からデプロイ](#a-github-actions-からデプロイ推奨) | 推奨。AWS のアクセスキーを手元にも GitHub にも置かない |
| [B. 手元の PC からデプロイ](#b-手元の-pc-からデプロイ) | AWS CLI の認証情報を手元に持っている場合 |

どちらも **AWS 側の共通準備（1〜3）** は同じ。

### 環境は 2 つ（アカウントも別）

develop と master は、別々の AWS アカウントへデプロイする（#304）。開発中の変更は develop の環境で確かめ、リリース（master へのマージ）で本番に出す。

| 環境 | ブランチ | GitHub の Environment | AWS のアカウント | デプロイするとき |
|---|---|---|---|---|
| develop | `develop` | `develop` | develop 用 | develop へ PR をマージしたとき |
| 本番 | `master` | `production` | 本番用 | develop → master のリリースの PR をマージしたとき |

- 共通準備（1〜3）と A-1・A-2 は、**アカウントごと・Environment ごとに 1 回ずつ**行う。手順の中の `<Environment>` は、`develop` か `production` に読み替える。
- 本番へのデプロイに承認は挟まない（リリースの PR のマージで、そのままデプロイする）。
- データの入った環境へ向けて E2E を流すときは、develop の環境に向ける（[E2E テスト一覧](e2e-tests.md#データの入った環境へ向けて流す)）。本番には流さない。
- 公開リポジトリなので、どちらの環境も、Actions のログにアカウント ID・URL・ロール ARN を出さない（A-2 の最後）。

---

## 全体像

```mermaid
flowchart LR
  subgraph GitHub
    WF[CI ワークフローの deploy ジョブ<br/>environment: develop / production]
  end
  subgraph AWS[AWS アカウント（ap-northeast-1。環境ごとに 1 つ）]
    OIDC[OIDC プロバイダ<br/>token.actions.githubusercontent.com]
    Role[partally-github-deploy<br/>ロール]
    CDKRoles[CDK ブートストラップロール<br/>cdk-hnb659fds-*]
    CFN[CloudFormation]
    App[partally のリソース一式]
    SSM[(SSM<br/>/partally/session-secret)]
  end
  WF -- "OIDC トークン" --> OIDC
  OIDC --> Role
  Role -- "AssumeRole" --> CDKRoles
  CDKRoles --> CFN --> App
  App -. "起動時に読む" .-> SSM
```

| AWS 側のもの | 作り方 | 役割 |
|---|---|---|
| セッション署名鍵（SSM） | 手順 2 で手動作成 | ログイン Cookie の改ざん検知（[後述](#セッション署名鍵とは)） |
| CDK ブートストラップ（`CDKToolkit` スタック） | 手順 3 | CDK がデプロイに使う S3 バケット・IAM ロール |
| OIDC プロバイダ | 手順 A-1（既存なら流用） | GitHub Actions が発行するトークンを AWS が信頼するための設定 |
| デプロイ用ロール（`partally-github-oidc` スタック） | 手順 A-1 | GitHub Actions が引き受けるロール |
| アプリ本体（`Partally` スタック） | デプロイ時に CDK が作成 | DynamoDB / Lambda / API Gateway / S3 / CloudFront など |
| CloudFront 署名用の秘密鍵（SSM `/partally/cloudfront-private-key`） | デプロイ時にカスタムリソースが自動作成 | 写真を見る権限（署名付き Cookie / URL）の発行。手動での作成は不要 |

---

## AWS 側の共通準備

以下はすべて AWS コンソールの **東京リージョン（ap-northeast-1）で CloudShell** を開いて実行できる（コンソール右上のターミナルアイコン）。手元に AWS CLI がある場合はそちらでもよい。

### 1. アカウントの確認

```sh
aws sts get-caller-identity --query Account --output text
```

デプロイしたいアカウント ID が表示されることを確認する。以降の例では `<ACCOUNT_ID>` と書く。

あわせて、Lambda の同時実行数の上限を確認する。作ったばかりのアカウントでは上限が低く（10 など）、ゲームで参加者がほぼ同時に答えると、上限を超えた呼び出しがエラーになることがある。

```sh
aws lambda get-account-settings --query AccountLimit.ConcurrentExecutions
```

参加者が 100 人程度なら 100 以上あると安心。少ないときは、Service Quotas の「Concurrent executions」で引き上げを申請する（反映まで数日かかることがある）。

### 2. セッション署名鍵の作成

```sh
aws ssm put-parameter --name /partally/session-secret --type SecureString \
  --value "$(openssl rand -base64 48)"
```

- `{"Version": 1, "Tier": "Standard"}` が返れば成功。
- `ParameterAlreadyExists` は作成済みという意味なので、そのままでよい。
- パラメータ名を変えたい場合は `infra/cdk.json` の `context.sessionSecretParam` も合わせて変える。

### 3. CDK のブートストラップ

まず、既にブートストラップ済みかを確認する。

```sh
aws cloudformation describe-stacks --stack-name CDKToolkit \
  --query "Stacks[0].[StackStatus, Outputs[?OutputKey=='BootstrapVersion'].OutputValue | [0]]" --output text 2>&1
```

| 結果 | 対応 |
|---|---|
| `Stack with id CDKToolkit does not exist` | 未実施。下のコマンドでブートストラップする |
| `CREATE_COMPLETE 30` / `UPDATE_COMPLETE 32` など | 実施済み。下の「既存のブートストラップの確認」へ |

```sh
npx -y aws-cdk@2 bootstrap aws://<ACCOUNT_ID>/ap-northeast-1
```

#### 既存のブートストラップの確認

他のチームが既にブートストラップしている場合、設定が今回の構成と合うかを確認する。

```sh
aws cloudformation describe-stacks --stack-name CDKToolkit \
  --query "Stacks[0].Parameters[?ParameterKey=='Qualifier' || ParameterKey=='CloudFormationExecutionPolicies'].[ParameterKey,ParameterValue]" --output text
```

| 項目 | 期待値 | 違う場合 |
|---|---|---|
| `Qualifier` | `hnb659fds`（既定値） | `infra/github-oidc.yaml` のロール権限（`cdk-hnb659fds-*`）と CDK 側の設定を合わせる必要がある |
| `CloudFormationExecutionPolicies` | 空欄、または `AdministratorAccess` | 権限が絞られていると、リソース作成で失敗することがある |

空欄の場合は既定で `AdministratorAccess` が付く。実際に付いている権限は次で確認できる。

```sh
aws iam list-attached-role-policies \
  --role-name cdk-hnb659fds-cfn-exec-role-<ACCOUNT_ID>-ap-northeast-1 \
  --query "AttachedPolicies[].PolicyArn" --output text
```

---

## A. GitHub Actions からデプロイ（推奨）

### A-1. デプロイ用 IAM ロールの作成（AWS 側）

GitHub Actions の OIDC プロバイダはアカウントに 1 つしか作れない。既にあるかを確認する。

```sh
aws iam list-open-id-connect-providers --query "OpenIDConnectProviderList[].Arn" --output text \
  | tr '\t' '\n' | grep token.actions.githubusercontent.com
```

- **何も表示されない** → 未作成。下のコマンドで `CreateOidcProvider=true` のまま作成する。
- **ARN が表示される** → 既存のものを流用する（`CreateOidcProvider=false`）。その場合、Audience に `sts.amazonaws.com` が含まれることを確認する。

  ```sh
  aws iam get-open-id-connect-provider \
    --open-id-connect-provider-arn arn:aws:iam::<ACCOUNT_ID>:oidc-provider/token.actions.githubusercontent.com \
    --query ClientIDList
  ```

  既存のプロバイダを流用しても、プロバイダ自体は変更しないので他のシステムに影響はない。

ロールを作成する（OIDC プロバイダの有無と GitHub の数値 ID を自動で取得する版）。

```sh
# このアカウントで使う Environment（develop 用のアカウントでは develop、本番用のアカウントでは production）
GH_ENV=develop

curl -fsSLO https://raw.githubusercontent.com/ot-nemoto/partally/develop/infra/github-oidc.yaml

if aws iam list-open-id-connect-providers --output text | grep -q token.actions.githubusercontent.com; then
  CREATE=false
else
  CREATE=true
fi

# GitHub の owner とリポジトリの数値 ID（公開情報）
read OWNER_ID REPO_ID < <(curl -fsSL https://api.github.com/repos/ot-nemoto/partally \
  | python3 -c 'import json,sys; r=json.load(sys.stdin); print(r["owner"]["id"], r["id"])')
echo "CreateOidcProvider=$CREATE OwnerId=$OWNER_ID RepoId=$REPO_ID"

aws cloudformation deploy --stack-name partally-github-oidc \
  --template-file github-oidc.yaml --capabilities CAPABILITY_NAMED_IAM \
  --parameter-overrides CreateOidcProvider=$CREATE GitHubOwnerId=$OWNER_ID GitHubRepoId=$REPO_ID \
    GitHubEnvironment=$GH_ENV

aws cloudformation describe-stacks --stack-name partally-github-oidc \
  --query "Stacks[0].Outputs[?OutputKey=='DeployRoleArn'].OutputValue" --output text
```

最後に表示される `arn:aws:iam::<ACCOUNT_ID>:role/partally-github-deploy` を控える（A-2 で、その Environment の Secret に登録する）。

- 本番用のアカウントのロールは、#304 より前に `production` で作ってある（`GitHubEnvironment` の既定値）。作り直さなくてよい。

#### このロールの権限

- 引き受けられるのは **`ot-nemoto/partally` リポジトリの、`GitHubEnvironment` で指定した Environment で動くジョブだけ**（`sub` クレームで制限）。develop 用のアカウントのロールは `develop` からだけ、本番用は `production` からだけ引き受けられるので、develop のジョブが本番のアカウントに入ることはない。
- GitHub の OIDC トークンの `sub` は、ユーザ名・リポジトリ名に数値 ID が付いた形式（`repo:ot-nemoto@<owner ID>/partally@<repo ID>:environment:<Environment>`）で発行される。ID を条件に含めることで、リポジトリやアカウントが削除され同じ名前で作り直された場合のなりすましも防ぐ。
- `GitHubOwnerId` / `GitHubRepoId` を省略すると、ID なしの形式（`repo:ot-nemoto/partally:environment:<Environment>`）で照合する。ロールの引き受けに失敗してトークンの形式を確かめたいときは、一時的に CI ワークフローの deploy ジョブへトークンのクレーム（`sub` など）を表示するステップを足す（以前の `deploy.yml` の「Show OIDC claims」ステップを git の履歴から戻せる）。
- ロール自体の権限は、CDK のブートストラップロール（`cdk-hnb659fds-*`）を引き受けること、データの初期化・管理者の登録などを行う Lambda（`partally-reset`）を呼ぶことだけ。実際のリソース作成は、ブートストラップで作られた CloudFormation 実行ロールが行う。

#### 既にロールを作ってある場合（権限の更新）

テンプレートの権限を変えたときは、最新のテンプレートでスタックを更新する。パラメータは前回の値が引き継がれる。

```sh
curl -fsSLO https://raw.githubusercontent.com/ot-nemoto/partally/develop/infra/github-oidc.yaml
aws cloudformation deploy --stack-name partally-github-oidc \
  --template-file github-oidc.yaml --capabilities CAPABILITY_NAMED_IAM
```


### A-2. GitHub の Environment 設定

https://github.com/ot-nemoto/partally/settings/environments → **New environment** で、`develop` と `production` の 2 つを作り、それぞれに以下を登録する。値は Environment ごとに別にする（`AWS_ROLE_ARN` は、その環境のアカウントで A-1 で控えたもの。復旧用のコードも環境ごとに別の値にする）。

| 種類 | 名前 | 値 |
|---|---|---|
| Environment secrets | `AWS_ROLE_ARN` | A-1 で控えたロール ARN（必ず Secret にする。Variables だとステップの見出しに ARN がそのまま出て、公開リポジトリの Actions ログにアカウント ID が残る。未登録ならワークフローは最初に止まる） |
| Environment secrets | `PARTALLY_BUDGET_EMAIL` | 任意: 予算アラートの通知先（公開リポジトリの Actions ログに出ないよう Secret にする） |
| Environment variables | `PARTALLY_BUDGET_USD` | 任意: 予算（USD、既定 5） |
| Environment secrets | `PARTALLY_MAIL_FROM` | 管理者のパスコードのメールの送信元。SES で検証したアドレス（[管理者のメールのログインの設定](#管理者のメールのログインの設定)）。未登録ならデプロイは最初に止まる |
| Environment secrets | `PARTALLY_PRIMARY_ADMIN_EMAIL` | プライマリー管理者のメールアドレス。未登録ならデプロイは最初に止まる |
| Environment secrets | `PARTALLY_RECOVERY_CODE` | メールが届かないときの復旧用のコード（[メールが届かないときの復旧](#メールが届かないときの復旧)）。20 文字以上のランダムな値（例: `openssl rand -base64 24`） |

- Repository secrets（Settings → Secrets and variables → Actions）に登録しても動くが、Environment に登録すると **デプロイジョブ以外から参照できなくなる** ので、こちらを推奨する。
- **Deployment branches and tags** を「Selected branches and tags」にして、`develop` Environment は `develop` だけ、`production` Environment は `master` だけを許可する。ほかのブランチに置いたワークフローからはその Environment に入れず、ロールも引き受けられなくなる（反映には PR のマージが必要になる）。
- #304 より前は `production` で `develop` を許可していた。#304 をマージするときに `master` に変える（変えないと、master へのマージのデプロイが Environment の制限で止まる）。
- #304 をマージしたら、すぐにリリースする（`auto-pr-to-master.yml` を手動実行して develop → master の PR を作り、マージする）。master のワークフローは、リリースするまで #304 より前の版のままで、本番の初期化（Reset）は確認欄の `初期化` だけで動いてしまう（`本番を初期化` を求めるのは、リリースした後）。リリースするまでは Reset を実行しない。
- 「Required reviewers」は付けない（本番へのデプロイに承認は挟まない）。付けると、デプロイの前に承認が必要になる。
- 公開リポジトリの Actions のログには、どちらの環境も、アカウント ID や URL・リソース名を出さない。
  - ロール ARN は Secret にする（Variables だとステップの見出しにそのまま出る）。
  - AWS の認証は、自前の action（`.github/actions/aws-oidc`）で行う。`aws-actions/configure-aws-credentials` は使わない。このアクションは、アカウント ID を割り出せるロールの一意な ID（`AROA…`）をログに出すため。自前の action は、OIDC でロールを引き受けたあと、認証情報・ロールの ID・ARN・アカウント ID を `***` に伏せてから環境変数に入れる。
  - deploy ジョブは、デプロイの前に今のスタックの Outputs（URL・バケット名・テーブル名）とスタック ID を伏せる。CDK が最後に出す Outputs と Stack ARN も表示しない。

### A-3. デプロイの実行

CI ワークフロー（`.github/workflows/ci.yml`）が、lint・型チェック・テスト・ビルドの後に、deploy ジョブでブランチの環境へデプロイする。テストが失敗したらデプロイしない。

- develop へ PR をマージする（develop へ push される）と、develop の環境（Environment `develop`）へデプロイする。
- develop → master のリリースの PR をマージする（master へ push される）と、本番（Environment `production`）へデプロイする。
- 管理画面の「この人で開く」（デバッグ用。#438）は、develop の環境だけで使える。手元からデプロイするときは、`DEPLOY_ENV=develop` を付けなければ使えない（本番に向けるときは付けない）。

初回や、コードを変えずにデプロイし直したいときは、https://github.com/ot-nemoto/partally/actions/workflows/ci.yml → **Run workflow** で手動実行する。ブランチに `develop` を選ぶと develop の環境へ、`master` を選ぶと本番へデプロイする。

deploy ジョブは「インストール → 画面ビルド → CDK デプロイ → プライマリー管理者の登録」を行う。デプロイは環境ごとに 1 つずつ行い、続けて push されたときは最新のコミットだけをデプロイする（そのブランチの先頭でなくなったコミットは省略する。新しいコミットが古い変更も含むため）。develop と本番はアカウントが別なので、同時に動いてもよい。初回は CloudFront の作成があるため 10 分前後かかる。URL はログに出さない。確かめ方は次のどちらか。

- CI の実行結果のページの「デプロイ先」（ジョブのまとめ）にあるリンクから、CloudFormation コンソールのスタック `Partally` の Outputs を開く。その環境のアカウントにログインしている必要がある。リンクに入るのはリージョンとスタック名だけ（どちらの環境も同じスタック名）。
- 手元で、その環境のアカウントの認証情報を使って次を実行する。

```bash
aws cloudformation describe-stacks --stack-name Partally --region ap-northeast-1 \
  --query "Stacks[0].Outputs[].[OutputKey, OutputValue]" --output table
```

Outputs のうち、`Url` が参加者の画面の URL、`AdminUrl` が管理画面の URL。

### A-4. リリース（develop → master）の設定

master にはリリースした版を置く。次のワークフローで自動化している。

| ワークフロー | 動くとき | すること |
|---|---|---|
| `auto-pr-to-master.yml` | 毎朝 6 時（JST）と手動実行 | develop に master にないコミットがあれば develop → master の PR を作る（あれば本文を更新）。含まれる Issue に `enhancement` ラベルがあれば `bump:minor`、なければ `bump:patch` のラベルを付ける |
| `bump-version.yml` | master 宛ての PR に `bump:*` ラベルが付いたとき | ルートの `package.json` のバージョンを上げて、PR のブランチ（develop）に push する（`GITHUB_TOKEN` での push のため CI・デプロイは動かない） |
| `release.yml` | master への push（PR のマージ） | `package.json` のバージョンで `v<バージョン>` のタグと GitHub Release を作る（同じタグがあれば何もしない） |

master へのマージ（リリースの PR のマージ）で、CI が本番へデプロイする（[A-3](#a-3-デプロイの実行)）。develop へのマージは develop の環境にだけ反映される。

タグと GitHub Release（`release.yml`）と、本番へのデプロイ（`ci.yml`）は、master への push で別々に動く。master の CI が失敗すると、Release は作られたのに本番は前の版のまま、ということが起きる。マージした後は master の CI の結果を確かめ、失敗していたら原因を直すか、一時的な失敗なら CI を `master` で再実行する（Run workflow、または失敗した実行の Re-run）。

develop → master の PR は **「Create a merge commit」でマージする**。Squash や Rebase でマージすると develop のコミットが master に入らず、翌日以降も同じコミットが差分として残り、毎回過去の変更を含む PR が作られる。

使うには、PR を作るための個人アクセストークンを登録する（`GITHUB_TOKEN` で作った PR やラベルではほかのワークフローが動かず、`bump-version.yml` が動かないため）。

1. https://github.com/settings/personal-access-tokens/new で Fine-grained token を作る。
   - **Repository access**: Only select repositories → `ot-nemoto/partally`
   - **Permissions**: Pull requests（Read and write）、Issues（Read and write）、Contents（Read-only）
   - 有効期限が切れたら作り直して登録し直す
2. https://github.com/ot-nemoto/partally/settings/secrets/actions → **New repository secret** で `AUTO_PR_TOKEN` に登録する（Environment ではなく Repository secrets。`develop` や `production` の Environment に入れると、Environment を使わないこのワークフローから読めない）。

`bump-version.yml` は `GITHUB_TOKEN` で develop に push する。そのため、develop は PR を必須にしていない（下の「ブランチの保護」）。

#### ブランチの保護（ルールセット）

develop と master は、リポジトリのルールセット（https://github.com/ot-nemoto/partally/rules ）で守っている（#307）。バイパスできる人は置いていない。

| ルールセット | 対象 | ルール |
|---|---|---|
| `develop` | `develop` | 削除の禁止・強制 push の禁止 |
| `master` | `master` | 削除の禁止・強制 push の禁止・PR の必須（承認の数は 0。マージの方法は merge commit だけ） |

- master は、master への push が本番へのデプロイになるので（[A-3](#a-3-デプロイの実行)）、リリースの PR からしか入れないようにしている。マージの方法を merge commit だけにしているので、Squash や Rebase は画面で選べない（上の「Create a merge commit」の決まりを、設定で守る）。
- develop は PR を必須にしない。`bump-version.yml` が `github-actions[bot]` として develop に直接 push するため（必須にすると、バージョンを上げられない）。
- 承認の数を 0 にしているのは、リリースの PR を自分でマージするため（自分の PR は自分で承認できない）。PR の「作った人の分からない変更に追加の承認を求める」項目（`require_extra_approval_for_unattributed_changes`）も、リリースの PR に入る bot のコミットで止まらないよう、オフにしている。
- デフォルトブランチは develop のままにする。master にすると、次のようになるため。
  - PR の `Closes #N` で Issue が閉じるのは、デフォルトブランチへのマージだけなので、リリースまで閉じない。
  - 新しい PR の宛先の既定が master になり、本番に直接出る事故につながる。
  - 手動実行のブランチの既定と、cron で動くワークフローの版が master になる。

依存パッケージ（npm）と Actions の更新は、Dependabot（`.github/dependabot.yml`）が毎週月曜に develop 宛ての PR を作る。CI が通ったものをマージすると、ほかの PR と同じく develop の環境へデプロイされ、次のリリースで本番に出る。

---

## B. 手元の PC からデプロイ

AWS 側の共通準備（1〜3）を済ませた上で、Node.js 22・npm 11 以上・AWS CLI の認証情報がある環境で実行する。

```sh
git clone https://github.com/ot-nemoto/partally.git
cd partally
npx npm@11 install

export AWS_REGION=ap-northeast-1
# 管理者のパスコードのメールの送信元（先に SES で検証しておく。「管理者のメールのログインの設定」の 1）
export PARTALLY_MAIL_FROM='sender@example.com'
export PARTALLY_BUDGET_EMAIL='alert@example.com'   # 任意
export PARTALLY_BUDGET_USD=5                        # 任意
npm run deploy

# プライマリー管理者を登録する（初回と、変えるときだけ）
aws lambda invoke --function-name partally-reset --cli-binary-format raw-in-base64-out \
  --payload '{"action":"set-primary-admin","email":"primary@example.com"}' /dev/stdout
```

AWS CLI のプロファイルに別リージョンが設定されていると、そちらにデプロイされる。`AWS_REGION` を必ず指定する。デプロイ先のアカウントは認証情報で決まるので、develop 用と本番用のどちらのアカウントの認証情報かを確かめてから実行する。

---

## デプロイ後

### 動作確認

1. `AdminUrl` を開き、プライマリー管理者のアドレスに届くパスコードでログインする。
2. 「QR」で数件発行し、「未使用分を印刷」を開く。
3. 画面上の QR をスマホのカメラで読み込み、名前を登録する。
4. 管理画面の「User」に二つ名付きで表示されることを確認する。

QR にはそのページを開いたドメインの URL が入る。**本番の管理画面から印刷すること**（ローカル開発環境で印刷した QR は使えない）。イベントの準備から当日の進め方は [幹事向けガイド](organizer-guide.md) を参照。

### 予算アラートを有効にする

予算（`PARTALLY_BUDGET_EMAIL` を指定した場合に作成）は `Project=partally` タグで費用を絞り込んでいる。タグで集計するには、`Project` を **コスト配分タグ** として有効化する必要がある。**有効化するまでは費用 0 として集計されるため、アラートは届かない。**

- 有効化は無料。
- 有効化できるのは、請求データにタグが出てきてから。タグ付きのリソースに費用が発生してから最大 24 時間かかり、費用がほぼゼロのリソースばかりだと数日かかることもある。**デプロイの翌日以降に行う。**
- AWS Organizations 配下のアカウントでは、有効化できるのは **管理（支払い）アカウント** だけ。管理アカウントの担当者に依頼する。
- 有効化するのは `Project` だけでよい。一覧に出る `aws:cloudformation:*` や `aws-cdk:*`、他のシステムのタグは触らなくてよい。

#### CLI（CloudShell）で行う場合

Cost Explorer の API は `us-east-1` で提供されているため、`--region us-east-1` を付ける。

```sh
# 請求データにタグが出ているか確認する
aws ce list-cost-allocation-tags --region us-east-1 --tag-keys Project \
  --query "CostAllocationTags[].[TagKey,Status]" --output text
```

| 結果 | 意味 |
|---|---|
| 何も表示されない | まだ反映待ち。翌日以降にもう一度確認する |
| `Project  Inactive` | 有効化できる |
| `Project  Active` | 有効化済み |

```sh
# 有効化する
aws ce update-cost-allocation-tags-status --region us-east-1 \
  --cost-allocation-tags-status TagKey=Project,Status=Active
```

成功すると `{"Errors": []}` が返る。タグがまだ反映されていない場合は `Errors` にエラーが入るので、翌日以降に再実行する。

#### コンソールで行う場合

請求とコスト管理 → **コスト配分タグ** → 検索欄に `Project` と入力 → チェックを入れて **有効化**。ステータスが「アクティブ」になれば完了。一覧に無い場合はまだ反映待ち。画面上部の「タグのバックフィル」（過去の費用への遡り）は不要。

#### 予算アラートについての注意

- `PARTALLY_BUDGET_USD` は **上限ではなく通知の目安**。実績がその 80% を超えるとメールが届くが、リソースの停止や課金の制限はしない。
- この手順を CDK で自動化していないのは、請求データにタグが出る前は有効化できず、初回のデプロイでは必ず失敗するため（成功するのは後日の再デプロイになり、手作業で 1 回行うのと手間が変わらない）。また Organizations 配下では管理アカウントでしか実行できない。

---

## 環境変数

### デプロイ時（`npm run deploy` を実行するシェルで設定）

| 変数 | 必須 | 既定値 | 説明 |
|---|---|---|---|
| `PARTALLY_BUDGET_EMAIL` | – | – | 設定すると AWS Budgets の月額予算を作成し、このアドレスにアラートメールを送る。未設定なら予算は作らない |
| `PARTALLY_BUDGET_USD` | – | `5` | 月額予算の金額（USD）。実績がこの 80% を超えると通知する。`PARTALLY_BUDGET_EMAIL` 未設定時は無視される |
| `PARTALLY_MAIL_FROM` | ○ | – | 管理者のパスコードのメールの送信元（SES で検証したアドレス）。未設定なら、デプロイせずに止まる |
| `DEPLOY_ENV` | – | – | `develop` にすると、管理画面の「この人で開く」（デバッグ用。#438）を使えるようにする。GitHub Actions からのデプロイでは CI が渡す。**本番に向けるときは設定しない** |
| `AWS_PROFILE` / `AWS_REGION` など | – | – | 通常の AWS CLI の認証・リージョン設定。CDK はここからデプロイ先アカウント・リージョンを決める（`CDK_DEFAULT_ACCOUNT` / `CDK_DEFAULT_REGION` として CDK CLI が自動で設定する）。リージョンが取れない場合は `ap-northeast-1` |

予算アラートは通知するだけで、リソースを止めたり課金を制限したりはしない。

SSM パラメータ名は環境変数ではなく `infra/cdk.json` の context で指定する。

| context | 既定値 | 説明 |
|---|---|---|
| `sessionSecretParam` | `/partally/session-secret` | セッション署名鍵（手順 2 で作成） |
| `cloudfrontPrivateKeyParam` | `/partally/cloudfront-private-key` | CloudFront 署名用の秘密鍵（デプロイ時に自動作成） |
| `originVerifyParam` | `/partally/origin-verify` | CloudFront から API へのリクエストに付ける秘密の値（`X-Origin-Verify`。デプロイ時に自動作成） |

### Lambda 実行時（CDK が自動で設定するため、手動での設定は不要）

API の Lambda には次のすべて（`OPEN_AS_PARTICIPANT` は develop のデプロイのときだけ）を、写真の取り込み・初期化の Lambda には `TABLE_NAME`・`PHOTO_BUCKET`・`DISTRIBUTION_ID`・`NODE_OPTIONS` だけを、ラウンドの見張りの Lambda には `TABLE_NAME`・`NODE_OPTIONS` だけを設定する。

| 変数 | 説明 |
|---|---|
| `TABLE_NAME` | DynamoDB テーブル名 |
| `SESSION_SECRET_PARAM` | セッション署名鍵の SSM パラメータ名。コールドスタート時に値を取得する |
| `PHOTO_BUCKET` | 写真・景品の画像を置く S3 バケット名 |
| `DISTRIBUTION_ID` | CloudFront ディストリビューション ID（キャッシュの無効化に使う） |
| `CLOUDFRONT_PRIVATE_KEY_PARAM` / `CLOUDFRONT_KEY_PAIR_ID` | 写真・景品の画像の署名付き Cookie / URL を作る鍵（SSM パラメータ名と公開鍵 ID） |
| `ORIGIN_VERIFY_PARAM` | CloudFront から API へのリクエストに付く秘密の値（`X-Origin-Verify`）の SSM パラメータ名。コールドスタート時に値を取得し、合わないリクエストを断る |
| `OPEN_AS_PARTICIPANT` | `true` なら「この人で開く」（#438）の API を受ける。`DEPLOY_ENV` が `develop` のデプロイのときだけ付き、本番には付かない |
| `USER_POOL_ID`・`USER_POOL_CLIENT_ID` | 管理者のメールのログインに使う Cognito。初期化の Lambda にも付く（プライマリー管理者の登録に使う） |
| `ROUND_TIMER_ARN` | 制限時間のあるラウンドの見張り（Step Functions）の ARN。ラウンドを開始したときに始める（#443） |
| `NODE_OPTIONS` | `--enable-source-maps`（エラーのスタックトレースを TypeScript の行番号で出す） |

### 注意

- セッション署名鍵・CloudFront の秘密鍵は SSM の暗号化パラメータに置き、CloudFormation のテンプレートと Lambda の環境変数には名前だけを入れる。
- 予算アラートは `Project=partally` タグで絞り込む。タグでの絞り込みには、請求コンソールで `Project` をコスト配分タグとして有効化しておく必要がある。
- DynamoDB テーブルと写真バケットは誤削除防止のため、スタックを削除しても残る（`RETAIN`）。消し方は「[後片付け](#後片付け)」を参照。

---

## 本番データの初期化

リハーサルの後や次のイベントの前に、データをすべて消してデプロイ直後の状態に戻す。develop の環境（E2E を流した後など）と本番の、どちらかを選んで消す。

- **消えるもの**: 参加者・QR（通し番号も 001 から）・写真（S3 のファイルも）・お気に入り・ゲームと答え・景品（画像も）・スケジュール・設定（既定値に戻る）
- **残るもの**: セッション署名鍵・CloudFront の鍵（SSM）、インフラ自体、画面
- 元に戻せない。QR は印刷し直しになる。参加者は登録ごと消えるのでログインが切れる（管理画面のログインは残る）。
- その環境へデプロイしている間（CI の deploy ジョブが動いている間）は実行しない。初期化とデプロイが重なると、消している途中でリソースが作り替えられることがある。
- 参加者が使っていないときに実行する。消している間に届いた写真や回答は、スキャンし直して消すが、使われ続けていると残ることがある。

### 準備（1 回だけ）

初期化はデプロイ用ロールから初期化 Lambda を呼んで行う。develop 用のアカウントは、A-1 の最新のテンプレートで作っていれば準備は要らない。この機能より前に `partally-github-oidc` スタックを作った場合は、ロールに呼び出し権限を足すため、最新のテンプレートでスタックを更新する（パラメータは前回の値が引き継がれる）。

```sh
curl -fsSLO https://raw.githubusercontent.com/ot-nemoto/partally/develop/infra/github-oidc.yaml
aws cloudformation deploy --stack-name partally-github-oidc \
  --template-file github-oidc.yaml --capabilities CAPABILITY_NAMED_IAM
```

初期化 Lambda はデプロイで作られるので、この機能を含むバージョンを一度デプロイしておく。

### 実行

https://github.com/ot-nemoto/partally/actions/workflows/reset.yml → **Run workflow** で、環境とブランチを選び、確認欄に入力して実行する。

| 消す環境 | 環境の欄 | ブランチ | 確認欄 |
|---|---|---|---|
| develop | `develop`（既定） | `develop` | `初期化` |
| 本番 | `production` | `master` | `本番を初期化` |

- ブランチは、その Environment で許可しているものを選ぶ（ほかのブランチでは Environment の制限で止まる）。
- 実行できるのは、リポジトリへの書き込み権限があり、その Environment に入れる人だけ。誰がいつ実行したかは Actions の履歴に残る。
- 確認欄が、選んだ環境の文言でなければ、何も消さずに止まる。本番は文言を変えて、環境を取り違えて本番を消さないようにしている。
- 「Reset」ステップのログに、消したアイテム数と写真の数が出る（例: `結果: {"items":420,"objects":180}`）。
- 失敗したら、もう一度実行すれば残りを消せる（何度実行しても同じ結果になる）。エラーの詳細は公開ログには出さず、CloudWatch Logs の `ResetLogs` に残る。
- 初期化の後は、管理画面で QR を発行し直して印刷する。景品も登録し直す。

## 管理者のメールのログインの設定

管理者が、メールのパスコードで個人ごとにログインするための設定（#502）。**無いとデプロイが止まる**。develop と本番のアカウントで、それぞれ行う。

> ⚠️ 順番を守る。送信元を SES で検証する前に GitHub に登録すると、デプロイが失敗する。

1. **送信元のアドレスを SES で検証する。** その環境の AWS アカウントで、東京リージョンの [SES の ID の一覧](https://ap-northeast-1.console.aws.amazon.com/ses/home?region=ap-northeast-1#/identities) → **ID の作成** → **E メールアドレス** で送信元を入れて作る。届いたメールのリンクを開き、「検証済み」になるのを確かめる。
2. **GitHub の Environment secrets に登録する。** `PARTALLY_MAIL_FROM`（1 のアドレス）と `PARTALLY_PRIMARY_ADMIN_EMAIL`（プライマリー管理者のアドレス。1 と同じでもよい）。公開リポジトリのログに出ないよう、Variables ではなく Secret にする。
3. **デプロイする。** CI ワークフローをその環境のブランチで手動実行するか、次のデプロイを待つ。「Set primary admin」のステップが成功すれば、登録できている。
4. **プライマリー管理者のアドレスを検証する。** 1 と違うアドレスなら、AWS から確認メール（英語）が届くので、24 時間以内にリンクを開く。
5. **ログインする。** `AdminUrl` を開き、プライマリー管理者のアドレスに届くパスコードで入る。ほかの管理者は、メニューの Admin で登録する（[幹事向けガイド](organizer-guide.md#8-管理者を登録するadmin)）。

- **プライマリー管理者を変える**: `PARTALLY_PRIMARY_ADMIN_EMAIL` を変えてデプロイする。前の人は、その時点で管理者から外れる。
- **SES のサンドボックス**: 新しいアカウントの SES は、検証済みのアドレスにしか送れず、1 日 200 通まで。管理者を登録すると、API が検証を申し込み、本人に確認メールが届く。独自ドメインが無いので、このまま使う。本番利用の許可を取ると、検証は自動で省かれる。
- **メールが届かない**: 迷惑メールを確かめる。SES の ID の一覧で、本人のアドレスが「検証済み」か確かめる。送れなかった理由は、CloudWatch Logs の `ApiLogs` に `adminMailLogin` として残る（アドレスは残らない）。

## 管理者のログインの制限の解除

管理者のログイン（パスコードの送信と確認、復旧用のコード）を続けて試すと、ログインが一時的に断られる（15 分ごとの区切りの中で、接続元ごとに 10 回・全体で 200 回まで）。画面には「しばらくログインできません（あと N 分）」と出る。解除の方法は次のどれか。

- **待つ**: 区切りが終わると自動で解ける（15 分以内）。
- **別の回線から入る**: 接続元ごとの上限なら、スマホの回線などに替えると入れる。
- **解除のワークフローを実行する**: https://github.com/ot-nemoto/partally/actions/workflows/unlock-admin-login.yml → **Run workflow** で、環境（`develop` は既定・ブランチは `develop`、本番は `production`・ブランチは `master`）を選ぶ。試行回数の記録を消すので、すぐに入れる。ほかのデータは消さない。
  - 実行できるのは、リポジトリへの書き込み権限があり、その Environment に入れる人だけ。
  - 初期化と同じ Lambda を呼ぶので、[本番データの初期化](#本番データの初期化)の「準備」が済んでいれば、ほかの準備は要らない。
  - ログには消した記録の数だけが出る。失敗したときの詳細は CloudWatch Logs の `ResetLogs` に残る。

覚えのない失敗で断られている（誰かが試している）ときは、解除しても繰り返し断られることがある。その場合は時間をおく。

## メールが届かないときの復旧

SES やメールの不具合で、パスコードのメールが届かず管理画面に入れないときに使う（#505）。

1. 使う環境の Environment に、`PARTALLY_RECOVERY_CODE` が登録されているか確かめる。無ければ登録する（20 文字以上のランダムな値。登録した値は後から読めないので、手元の安全な場所にも控える）。
2. https://github.com/ot-nemoto/partally/actions/workflows/recover-admin-login.yml → **Run workflow** で、環境（`develop` は既定・ブランチは `develop`、本番は `production`・ブランチは `master`）を選んで実行する。コードはログに出ない。
3. **1 時間以内**に、ログイン画面の「復旧用のコードでログイン」から、控えたコードで入る。プライマリー管理者として入れる。

- 1 回使うか、1 時間たつと、コードでは入れなくなる（入った後のログインは 12 時間続く）。もう一度使うときは、ワークフローを実行し直す。
- コードを人に見られたときは、Secret の値を変えておく。忘れたときも、新しい値に変えてから実行すればよい（どちらもデプロイし直さなくてよい）。
- 「復旧用のコードを使えるようにできませんでした」で止まるときは、コードが 20 文字以上か、デプロイの「Set primary admin」が成功しているかを確かめる。
- 使われたことは、CloudWatch Logs の `ApiLogs` に `adminRecoveryLogin` として残る。

## 管理者のログインを切る

Cookie が漏れたおそれがあるときや、すぐに締め出したいときは、次のようにする。

- **管理者**: プライマリー管理者が、メニューの Admin で削除する。続けて使う人なら、登録し直す（前のログインは戻らない）。
- **プライマリー管理者**: 本人がその端末でログアウトする。端末が手元に無ければ、`PARTALLY_PRIMARY_ADMIN_EMAIL` を別のアドレスに変えてデプロイする（元に戻しても、前のログインは戻らない）。

## 共有のパスワードをやめた版へ上げるとき（#505）

- **上げる前に**、その環境で「[管理者のメールのログインの設定](#管理者のメールのログインの設定)」の 1〜2 を済ませる（本番は、リリースの PR をマージする前）。済んでいないと、デプロイが最初に止まる。
- **上げた後に**、要らなくなったものを消す。残しても動きには影響しない。
  - GitHub の Environment secrets の `PARTALLY_ADMIN_PASSWORD`
  - SSM のパラメータ: `aws ssm delete-parameter --name /partally/admin-password`
  - GitHub Actions のロールの、パラメータに書き込む権限: [ロールのテンプレートを更新する](#既にロールを作ってある場合権限の更新)

## セッション署名鍵とは

手順 2 で作る `/partally/session-secret` は、**ログイン Cookie が改ざん・偽造されていないかを確かめるための秘密の値**。

### 仕組み

QR でログインすると、API はブラウザに `session` Cookie を渡す。

```
<base64url({ uid: ユーザID, tok: QRトークン, iat: 発行時刻 })>.<署名>
```

- 署名は、中身を署名鍵で HMAC-SHA256 した値。
- API はリクエストのたびに同じ計算をして署名と照合し、一致しなければ未ログインとして扱う。
- 中身を書き換える（例: `uid` を他人の ID にする）と署名が合わなくなるため、署名鍵を知らない限りなりすましはできない。
- `tok` を含めているので、管理者が QR の紐づけを解除すると、そのユーザの古い Cookie は使えなくなる。

| Cookie | 用途 | 有効期限 |
|---|---|---|
| `session` | 参加者のログイン | 30 日 |
| `admin_session` | 管理者のログイン | 12 時間 |

### 扱い

- 値は SSM に暗号化して保存し、Lambda だけがコールドスタート時に読み取る。画面や GitHub には出ない。
- **署名鍵を変更すると全員のログインが切れる**（参加者は QR を読み直せば再ログインできる）。漏えいが疑われる場合は、値を変更してから再デプロイ（または Lambda の再起動）する。

  ```sh
  aws ssm put-parameter --name /partally/session-secret --type SecureString --overwrite \
    --value "$(openssl rand -base64 48)"
  ```

- 写真機能で使う「CloudFront 署名用の鍵」とは別物（写真機能の実装時に追加する）。

---

## 後片付け

環境ごとに、そのアカウントで実行する。

```sh
# アプリ本体（CloudFormation コンソールで Partally スタックを削除してもよい）
aws cloudformation delete-stack --stack-name Partally

# GitHub Actions 用ロール
aws cloudformation delete-stack --stack-name partally-github-oidc

# 署名鍵
aws ssm delete-parameter --name /partally/session-secret
```

- DynamoDB テーブルと写真バケットは誤削除防止のため `Partally` スタックを消しても残る。不要ならコンソールから手動で削除する（バケットは中身を空にしてから）。
- CloudFront 署名用の秘密鍵（`/partally/cloudfront-private-key`）は `Partally` スタックの削除時に自動で消える。
- `partally-github-oidc` を `CreateOidcProvider=true` で作った場合、スタック削除で OIDC プロバイダも消える。他のシステムが後から使い始めていないか確認してから削除する。
- `CDKToolkit` スタックは他のシステムも使っている可能性があるため、消さない。
