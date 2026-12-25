# 開発ガイド

partally を開発するための資料です。作業の進め方のルールは [CLAUDE.md](../CLAUDE.md)、機能のルールは [機能仕様書](spec.md)、仕組みは [設計書](design.md)、本番へのデプロイは [初期設定・デプロイ手順](setup.md) を見てください。

## リポジトリ構成

npm workspaces のモノレポです。

| ディレクトリ | 内容 |
|---|---|
| `packages/shared` | API と画面で共有する型・入力検証（zod）・二つ名の単語リスト・景品の順位の計算 |
| `api` | API（Hono / AWS Lambda）、写真の取り込み、本番データの初期化と管理者ログインの制限の解除 |
| `web` | 画面（Vite + React の静的 SPA）。参加者の画面と管理画面 |
| `infra` | AWS CDK（DynamoDB / Lambda / API Gateway / S3 / CloudFront）。デプロイのときに動くカスタムリソースの Lambda（CloudFront 署名用の鍵ペア・CloudFront から API へ付ける秘密の値）は `infra/lambda` |
| `e2e` | 画面を通した E2E テスト（Playwright） |
| `docs` | 設計書・手順書・ガイド（一覧は [docs/README.md](README.md)） |
| `.github` | CI・リリース・初期化・管理者ログインの制限の解除（Unlock admin login）のワークフロー、AWS へのログインをまとめたアクション（`actions/aws-oidc`）、Issue・PR のテンプレート、Dependabot |

API（`api/src`）の主なファイル:

| ファイル | 内容 |
|---|---|
| `app.ts` | `createApp()`。CloudFront を通ったかの確かめ（`X-Origin-Verify`）、CSP の報告の受け口、共通のミドルウェアと管理者の認証（`/admin/*`）を付けてから、`routes/` の処理を登録する |
| `routes/context.ts` | 処理の間で共有する依存と部品（Cookie、署名付き URL、点数の読み込み、`requireUser`・`requireAdmin` など） |
| `routes/<領域>.ts` | API の処理（`auth`・`admin`・`ranking`・`photos`・`prizes`・`schedule`・`games`・`csp-report`） |
| `scoring.ts` | ゲームの点数・ポイント・ランキングの計算（保存せず、毎回データから数える） |
| `dto.ts` / `http.ts` | 応答の形への変換 / エラーの応答と入力の検証 |
| `repository.ts` ほか | 保存先（DynamoDB とメモリ）、写真の保存と取り込み、セッション |

画面（`web/src`）は、`pages/` に画面ごと（管理画面は `pages/admin/`）、`components/` に参加者の画面と管理画面で共通の部品を置きます。大きな画面のダイアログは、画面の名前のフォルダに分けます（データの移行は `pages/admin/data/` に種類ごとの書き出し・取り込みと取り込みの画面、管理画面のゲームは `pages/admin/games/` に、作成・編集・答えの一覧・プレビュー・人を選ぶダイアログと、形式の表）。管理画面の画面どうしで共通の部品は `pages/admin/` に置きます（景品・ゲームの画像の入力 `ImageField`、画像のアップロード `prizeImage.ts`）。

## 必要なもの

- Node.js 22
- npm 11 以上（npm 10 では依存解決時にエラーになることがあるため。`npx npm@11 install` でも可）
- デプロイするときは AWS CLI と認証情報（[初期設定・デプロイ手順](setup.md)）

## ローカル開発

AWS なしで動かせます。API は DynamoDB・S3 の代わりにメモリ上のデータを使います（再起動で消えます）。写真・景品の画像のアップロードと配信もローカルで再現します（署名の確認は省きます）。

```sh
npm install
npm run dev:api   # http://localhost:8787 。起動時にお試し用の QR URL を 5 件表示する
npm run dev:web   # http://localhost:5173 （/api・/photos・/prizes は API へプロキシ）
```

- 管理画面: http://localhost:5173/admin （パスワードは `admin`。`ADMIN_PASSWORD` で変えられる）。メールのパスコードでは `primary@example.com`（プライマリー管理者。`PRIMARY_ADMIN_EMAIL` で変えられる）と `123456` で入れる（メールは送らず、ターミナルに出す）
- 参加者: `dev:api` のログに出る `http://localhost:5173/q/...` を開く
- スマホから試すときは、`WEB_ORIGIN=http://<PC の IP>:5173 npm run dev:api` と `npm run dev -w web -- --host` で起動し（`--host` で画面をほかの端末から開けるようにする）、ログに出る URL を開く

画面に関わる変更は、ローカルで API と画面を起動して、ブラウザで動きを確かめます。

### ローカルの環境変数（`npm run dev:api`、すべて任意）

| 変数 | 既定値 | 説明 |
|---|---|---|
| `PORT` | `8787` | API のポート。変えるときは、画面のプロキシ先（`web/vite.config.ts` の `api`）も合わせて変える |
| `WEB_ORIGIN` | `http://localhost:5173` | 起動ログに出すお試し用 QR URL・管理画面 URL のオリジン |
| `ADMIN_PASSWORD` | `admin` | ローカルの管理者パスワード |
| `PRIMARY_ADMIN_EMAIL` | `primary@example.com` | ローカルのプライマリー管理者のメールアドレス |

## テスト・型チェック・lint

```sh
npm test          # 全パッケージのテスト（Vitest）
npm run typecheck # 全パッケージの型チェック
npm run lint      # Biome による lint と整形のチェック
npm run format    # 整形と import の並べ替え、安全な自動修正を適用する
npm run build     # 画面のビルド
npm run e2e       # 画面を通した E2E テスト（Playwright。API と画面を起動して実行する）
```

PR を出す前に、CI と同じ確認（`npx biome ci .`・`npm run typecheck`・`npm test`・`npm run build`）を手元で通します。E2E は CI では流さず、手元でもふだんは流しません。ユーザーが指示したときだけ、デプロイした develop の環境に向けて流します（[E2E テスト一覧](e2e-tests.md#データの入った環境へ向けて流す)。#309）。

- テストは `packages/shared`・`api` では `src/**/*.test.ts`、`infra` では `test/*.test.ts` にあります。API のテストはメモリ上のリポジトリ・ストレージで動かし、DynamoDB・S3・CloudFront を呼ぶ部分は `aws-sdk-client-mock` で確かめます。
- API のテストは領域ごとに `api/src/app.<領域>.test.ts`（`app.auth`・`app.accounts`・`app.admin`・`app.admins`・`app.admin-login`・`app.admin-session`・`app.photos`・`app.upload-limit`・`app.favorites`・`app.game`・`app.game-<形式>`・`app.round`・`app.prizes`・`app.schedule`・`app.event`・`app.ingest`・`app.origin-verify`・`app.csp-report`）に、ランキングの計算は `scoring.test.ts` に分けています。部品ごとのテスト（`session`・`url-signer`・`photo-storage`・`dynamo-repository`・`cached-value`・`reset`）もあります。共通の準備は `api/src/test-support.ts` の `useApiTest()` を使います（テストごとにメモリ上のリポジトリとアプリを作り直し、`register()` で参加者の登録、`adminClient()` で管理者のログインまで済ませたクライアントを返します）。
- 画面（`web`）の単体テストは少ししかありません。画面の計算のうち、テストしたいもの（景品の順位の数え方など）は `packages/shared` に置いてテストします。
- 画面を通した流れは、`e2e/tests` の E2E テスト（Playwright）で確かめます。一覧と分担は [E2E テスト一覧](e2e-tests.md) にあります。
  - `npm run e2e` は、メモリ上の API（`api/src/dev.ts`）と画面（Vite）、本番と同じビルドの画面（`vite preview`。CSP を効かせるテストで使います）を起動してから実行します。手元で起動済みなら、それを使います。
  - データの入った検証用の環境へ向けて流すときは、`E2E_BASE_URL` と `ADMIN_PASSWORD` を付けます（例：`E2E_BASE_URL=<環境の URL> ADMIN_PASSWORD=<管理者パスワード> npm run e2e`）。テストが作ったデータが残るので、流した後は初期化する前提です。注意は [E2E テスト一覧](e2e-tests.md#データの入った環境へ向けて流す) にあります。
  - API は 1 つでデータはテストの間で共有されるので、1 つずつ順に実行します。各テストは自分で作ったデータだけを見て、開催中のゲームやイベントの終了を残さないようにします。
  - 準備のデータ（QR の発行・参加者の登録・ゲームの作成）は `e2e/tests/helpers.ts` の `adminApi()`・`participant()` で API から作り、確かめたい流れだけを画面から操作します。確認ダイアログは `acceptConfirm()` で「OK」を押します。
  - E2E を流す前には毎回（`E2E_BASE_URL` で検証用の環境へ向けて流すときも）、`npx playwright install --with-deps chromium webkit`（`e2e` で）を実行して、ブラウザと、動かすためのライブラリを入れます。入っていても、ライブラリを apt で確かめるので数秒かかり、`sudo` とネットワークを使います。ブラウザとライブラリは開発コンテナの中にしか無いので、コンテナを作り直すと消えます。Playwright の版を上げたときも、合う版のブラウザを入れ直す必要があります。入れずに流すと、そのブラウザのテストは起動できずに失敗します（`Executable doesn't exist`）。WebKit は CSP のテストの最後に流れるので、ほかを流し終えた後で失敗します（#302）。WebKit（iPhone の Safari と同じエンジン）は、CSP のテスト（`csp.spec.ts`）だけで使います（#227）。
  - WebKit を入れられない環境では、`npm run e2e -- --project chromium` で Chromium の分だけを流します（CSP の WebKit の分は確かめられないので、WebKit を入れられる環境で流し直します）。
  - ブラウザを入れられない環境（クラウドの開発環境で、別の版のブラウザが入っているときなど）では、入っている Chromium の場所を `PLAYWRIGHT_CHROMIUM_PATH` に入れて実行します（例：`PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome npm run e2e`）。版が合わないブラウザだけがあるときは、`Executable doesn't exist` で全部失敗するので、これを使います。`PLAYWRIGHT_CHROMIUM_PATH` は Chromium にだけ効くので、WebKit を入れられないときは上の `--project chromium` と合わせて使います。

## コードの約束事

- lint と整形は [Biome](https://biomejs.dev/) で行います。設定は `biome.json`。エディタに Biome の拡張機能（VS Code なら `biomejs.biome`）を入れると、保存時に整形できます。
- `style/noNonNullAssertion` は無効にしています。`noUncheckedIndexedAccess` を有効にしているため、添字アクセスの後の `!` を意図して使います。テストでは `any` を許可しています。
- コメントは日本語で書きます。画面の文言は日本語と英語を、呼ぶ所に並べて書きます（`web/src/i18n.tsx` の `t("日本語", "English")`。画面の中では `useT()`、React の外では `tr()`）。新しい画面も、日本語と英語の両方で書きます。英語の点数・人数は `pts(n)`・`people(n)` で書きます。
- 英語は短く平易に書き、ボタンは動詞で始めます（例: Register, Log in）。数で変わる語は単数・複数を分けます（1 point / 2 points）。幹事や参加者が入れた内容と二つ名は訳しません。
- 設定（`Settings`）に項目を足すときは、`updateSettingsRequestSchema` で省略可にし、`DEFAULT_SETTINGS` に既定値を入れます。保存済みの設定に無い項目は既定値で補われます（古い画面から保存されても 400 にしないため）。
- ゲームの形式ごとの決まりは表にまとめています。答えに使う項目と順位の単位は `packages/shared/src/game-rules.ts` の `GAME_FORMAT_RULES`、点数の数え方は `api/src/scoring.ts` の `GAME_SCORING` に書きます。形式を足すときは、`GAME_FORMATS` と、この 2 つの表と、形式ごとの名前・表示の表（`GAME_FORMAT_LABEL` と英語の `GAME_FORMAT_LABEL_EN`、お知らせの `game-banner.ts`（日本語と英語）、管理画面の `web/src/pages/admin/games/formats.ts` のアイコン・説明（`FORMAT_TEXT` と英語の `FORMAT_TEXT_EN`）・並び）と、画面（`GameView`・管理画面のゲーム）を直します。足し忘れた表は型チェックで分かります。
- 管理画面の一覧（GSI で読むもの）は、保存・削除の直後に取り直すと古い内容が返ることがあります（反映が少し遅れるため）。保存・削除の後は、応答で受け取ったものを `web/src/hooks/useFreshList.ts` で一覧に重ね、取り直した一覧だけに頼らないでください。
- 確認は `window.confirm()` ではなく、`web/src/components/ConfirmDialog.tsx` の `confirmDialog()`（画面内の確認ダイアログ）を使います（`if (!(await confirmDialog("…よろしいですか？"))) return;`）。ブラウザ標準のダイアログは、自動操作で承認できず、見た目もほかのモーダルと揃わないためです。
- 個人や環境の情報（AWS アカウント ID、ロール ARN、メールアドレス、パスワード、実際のドメインなど）はリポジトリに書きません。

## ブランチ・PR・リリース

- 開発のメインブランチ（デフォルトブランチ）は `develop`、リリース済みの版は `master` に置きます。`develop`・`master` へ直接 push しません。どちらもルールセットで削除と強制 push を禁止し、`master` は PR からしか入れません（マージは merge commit だけ。[設定](setup.md#ブランチの保護ルールセット)）。
- 作業は Issue から始め、ブランチで作業して `develop` 宛ての PR を作ります（詳しくは [CLAUDE.md](../CLAUDE.md)）。
- Issue には、種類のラベル（`fix`・`enhancement`・`testing`・`documentation`・`ci`）を付けます。テンプレートで作ると、「種類」で選んだラベルが自動で付きます。リリースの版はこのラベルで決まります。

| ワークフロー | いつ動くか | 何をするか |
|---|---|---|
| `ci.yml` | `develop` 宛ての PR、`develop`・`master` への push、手動実行 | lint・型チェック・テスト・ビルド。push と手動実行では、続けてブランチの環境へデプロイする（`develop` → develop の環境、`master` → 本番。アカウントは別。[手順](setup.md#環境は-2-つアカウントも別)） |
| `auto-pr-to-master.yml` | 毎朝 | `develop` → `master` の PR を作り、Issue のラベルから `bump:patch` / `bump:minor` を付ける |
| `bump-version.yml` | 上の PR のラベル | バージョンを上げる（Issue に `enhancement` があれば minor、なければ patch） |
| `release.yml` | `master` へのマージ | タグと GitHub Release を作る（本番へのデプロイは `ci.yml` が行う） |
| `issue-kind-label.yml` | Issue の作成・編集 | 「作業依頼」テンプレートの「種類」の答えから、種類のラベルを付ける（種類を変えたら付け直す。本文に「種類」が無ければ何もしない） |
| `claude.yml` | Issue・PR のコメントなどに `@claude` があるとき（リポジトリの持ち主が書いたものだけ） | GitHub Actions の中で Claude Code が動き、調査・実装・PR の作成・レビューをする。進め方は [開発手順](../.claude/WORKFLOW.md) |
| `reset.yml` | 手動実行 | データの初期化。環境（develop / 本番）を選ぶ（[手順](setup.md#本番データの初期化)） |
| `unlock-admin-login.yml` | 手動実行 | 管理者のログインの制限の解除。環境（develop / 本番）を選ぶ（[手順](setup.md#管理者のログインの制限の解除)） |

依存パッケージと Actions の更新は、Dependabot が毎週 `develop` 宛てに PR を作ります。

ワークフローで使うアクションは、次のように指定します（`infra/test/workflows.test.ts` で確かめています）。

- GitHub 以外が作るアクション（`actions/*` 以外）は、コミットの SHA で固定し、後ろのコメントに元の版を書きます（例: `uses: softprops/action-gh-release@<40 桁の SHA> # v3.0.4`）。タグは付け替えられるので、作者のアカウントが乗っ取られると中身を差し替えられるためです。Dependabot は SHA とコメントをまとめて更新します。
- GitHub 公式のアクション（`actions/*`）は、版の番号（`@v7` など）で指定します。
- このリポジトリの中のアクション（`./.github/actions/*`）はそのまま使います。

## コメントから Claude に頼む

Issue・PR のコメント（PR のレビューも含む）に `@claude` を付けて書くと、`claude.yml` で GitHub Actions の中の Claude Code が動きます。進め方は [開発手順](../.claude/WORKFLOW.md) のとおりです。本文に `@claude` を含む Issue を作ったときも動きます。

- **頼み方**: Issue に作業の内容（目的・完了条件など）を書き、その Issue に `@claude この Issue を進めて` とコメントします。Claude は調査結果と方針をコメントして止まります（コードはまだ変えません）。方針でよければ `@claude 承認。進めて` と返すと、実装・PR の作成・レビューと対応・CI の確認まで進み、最後に結果をコメントします。マージは人が行います（結果のコメントが付くまではマージしません）。
- **PR ができたあとの直し**: その PR のコメントで、`@claude` を付けて頼みます。依頼はリポジトリ全体で 1 つずつ順に動きます。前の依頼の途中で同じ PR に次を頼み、待っている間に前の依頼が push すると、`was updated after the trigger` で止まります。前の依頼が終わってから、直してほしいことを 1 回のコメントにまとめて頼みます。
- **動かせる人**: リポジトリの持ち主だけです。ほかの人のコメントや、`Generated by [Claude Code]` を含む文では動きません。`@claude` の前（コメントの先頭なら不要）と後ろには空白を入れます（後ろは改行や `.`・`,`・`!`・`?`・`;`・`:` でもよい）。無いと `Check the mention` のステップが失敗します。
- **動かないとき**: リポジトリの **Actions** の画面で **Claude**（`claude.yml`）の実行の一覧を開き、コメントした時刻の実行を見ます。灰色（Skipped）は、条件に合わず動かなかった実行です（Claude 自身のコメントでも増えます）。
- **トークンの作り直し**: 赤（失敗）で、トークンが違う・期限が切れているときは、Claude Code の入ったターミナルで `claude setup-token` を実行して新しいトークンを表示し、リポジトリの **Settings** → **Secrets and variables** → **Actions** の `CLAUDE_CODE_OAUTH_TOKEN` を新しい値に更新します。トークンはチャットや Issue に貼りません。
