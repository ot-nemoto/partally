# CLAUDE.md

このリポジトリで作業するときのルール。資料の一覧は [docs/README.md](docs/README.md)。開発の手順（ローカル開発・テスト・コードの約束事）は [docs/development.md](docs/development.md)、機能のルールは [docs/spec.md](docs/spec.md)、仕組みは [docs/design.md](docs/design.md)、セキュリティ対策は [docs/security.md](docs/security.md)、初期設定とデプロイは [docs/setup.md](docs/setup.md) を参照。

## 作業の進め方

すべての作業は Issue から始める。

1. **Issue を作る**。本文には次の 3 つを必ず書く（GitHub の画面では「作業依頼」テンプレート `.github/ISSUE_TEMPLATE/task.yml` で、この 3 つと「種類」を必須にしている。API などで作るときも同じ見出しで書く。「種類」の見出しは書かなくてよい）。
   - **概要**: 何のために、何をするか
   - **作業内容**: 変更する内容と方針
   - **確認内容**: 何を、どうやって確かめるか（テスト・lint・型チェック・ブラウザでの動作確認など）

   種類のラベルを必ず 1 つ付ける。リリースの版はこのラベルで決まる（6.）。テンプレートで作ったときは、「種類」で選んだラベルを `issue-kind-label.yml` が付ける（本文の「種類」を直すと付け直す）。API などで作るときは、作るときにラベルを付ける。
   - `bug`：不具合の修正（テスト・CI の不具合の修正を含む）
   - `enhancement`：機能の追加・変更（リリースが minor になる）
   - `documentation`：資料だけの変更
2. **ブランチで作業する**。`develop`・`master` へ直接 push しない。
3. **`develop` 宛ての PR を作る**。`.github/pull_request_template.md` に沿って、`Closes #<Issue 番号>` と実際に行った確認とその結果を書く。
4. **CI とレビューの指摘に対応する**。PR を出したら、エージェントのレビュー（`/code-review`）を必ず通し、指摘は直すか、直さない理由を返す。CI（`.github/workflows/ci.yml`）が通るまで直す。
5. **マージはユーザが行う**。develop へマージすると、CI（`ci.yml`）がテストの後に develop の環境（develop 用の AWS アカウント。GitHub の `develop` Environment）へ自動でデプロイする。本番（別のアカウント。`production` Environment）へは、リリースの PR を master へマージしたときにデプロイする（6.）。Environment ごとに、デプロイできるブランチを 1 つ（`develop` / `master`）に限っている。E2E は CI では流さない。ユーザーから指示があったときだけ、develop の環境に向けて流し、本番には流さない。デプロイし直すときは、ユーザから指示があったときだけ CI ワークフローをその環境のブランチで手動実行する。
6. **リリースは自動 PR で行う**。毎朝 develop → master の PR が自動で作られ（`auto-pr-to-master.yml`）、付いた `bump:patch` / `bump:minor` ラベルでバージョンが上がる（`bump-version.yml`）。ユーザが「Create a merge commit」でマージすると、master でタグと GitHub Release が作られる（`release.yml`）。Issue に `enhancement` ラベルがあると minor、なければ patch になる。

作業の途中で範囲が変わったら、Issue の作業内容・確認内容も更新する。種類が変わったら、ラベルも付け直す。リリースの PR の `bump:*` ラベルは、翌朝の `auto-pr-to-master.yml` で付け直されるまで古いままなので、それより前にリリースの PR をマージするときは、`auto-pr-to-master.yml` を手動で実行してから、ラベルを確かめる。

## 守ること

- 個人や環境の情報（AWS アカウント ID、ロール ARN、メールアドレス、パスワード、実際のドメインなど）をリポジトリに書かない。必要な値は GitHub の Environment secrets / variables か SSM に置く。
- 公開リポジトリなので、Actions のログに出る値にも気をつける（秘密の値は Secret にする）。
- テストを無効化・スキップして CI を通さない。E2E は、ユーザーの決定で CI の対象外にしている（#309。指示があったときに develop の環境へ流す）。

## 確認すること

- PR を出す前に、CI と同じ確認を手元で通す: `npx biome ci .`・`npm run typecheck`・`npm test`・`npm run build`。整形の自動修正は `npm run format`。
- 画面に関わる変更は、ローカルで API と画面を起動してブラウザで動きを確かめる（起動方法は [docs/development.md](docs/development.md#ローカル開発)）。
- E2E を流す前には毎回（`E2E_BASE_URL` で検証用の環境へ向けて流すときも）、`e2e` で `npx playwright install --with-deps chromium webkit` を実行する。ブラウザは開発コンテナの中にしか無く、作り直すと消えるため（入っていても数秒かかり、`sudo` とネットワークを使う）。入れられない環境では、[docs/development.md](docs/development.md) の `--project chromium`・`PLAYWRIGHT_CHROMIUM_PATH` を使う。

## 資料を更新すること

変更に合わせて、関係する資料も同じ PR で直す。

| 変更したもの | 直す資料 |
|---|---|
| 機能のルール（ポイント・順位・公開設定など） | `docs/spec.md` |
| 参加者の画面・使い方 | `README.md` |
| 管理画面・幹事の操作 | `docs/organizer-guide.md` |
| API・データ・設定の項目・画面の一覧 | `docs/design.md` |
| デプロイ・環境変数・AWS のリソース | `docs/setup.md` |
| 開発の手順・コマンド・ワークフロー | `docs/development.md` |
| 画面の操作（ボタン・入力欄・ゲームの形式など）を足す・変える・無くす | `docs/e2e-tests.md` の「画面の操作との対応」の表と、その E2E テスト（確かめないときは理由を表に書く） |
| セキュリティ対策（認証・権限・秘密の値・公開範囲・ログに出すもの） | `docs/security.md` |

## リポジトリの基本

- 開発のメインブランチ（デフォルトブランチ）は `develop`。`master` はリリース済みの版を置く。
- npm workspaces のモノレポ（`packages/shared`・`api`・`web`・`infra`・`e2e`）。Node.js 22 と npm 11 以上を使う。
