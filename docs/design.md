# partally 設計書

忘年会などの余興イベントで、参加者の管理・写真共有・ポイント集計を行う社内向け Web システム。

- 想定規模: 参加者 80 名程度 / 1 イベント
- 利用端末: 参加者はスマートフォン（ブラウザ）、管理者は PC またはスマートフォン
- 方針: サーバレス・低コスト・フロントエンドは静的コンテンツ

本書は、ユーザ管理・写真共有・ポイントとお気に入り・ゲーム（クイズ・ドボン・多数決・数値予想・投票・合言葉・抽選・代表チャレンジ・結果入力）・ランキング・景品の仕組み（構成・データモデル・認証・API・画面）を扱う。機能の決まり事は [機能仕様書](spec.md)、使い方は [README](../README.md) と [幹事向けガイド](organizer-guide.md)、開発の進め方は [開発ガイド](development.md)、デプロイは [初期設定・デプロイ手順](setup.md) を参照。

---

## 1. 要件

機能の要件（U-1・P-1・F-1・Q-1・G-1 など）と、扱わないもの・決まっていないことは [機能仕様書](spec.md) にまとめている。本書は、それをどう作っているかを扱う。

---

## 2. システム構成

AWS（ap-northeast-1）上に構築する。IaC は AWS CDK（TypeScript）。

```mermaid
flowchart LR
  subgraph Client[スマートフォン / PC]
    SPA[SPA<br/>Vite + React]
  end

  subgraph AWS
    CF[CloudFront]
    WebS3[(S3<br/>web バケット)]
    PhotoS3[(S3<br/>photos バケット)]
    APIGW[API Gateway<br/>HTTP API]
    ApiFn[Lambda<br/>api]
    IngestFn[Lambda<br/>photo-ingest]
    Timer[Step Functions<br/>RoundTimer]
    TimerFn[Lambda<br/>round-timer]
    DDB[(DynamoDB)]
    SSM[SSM Parameter Store<br/>SecureString]
    Cognito[Cognito<br/>管理者のパスコード]
    SES[SES<br/>メール]
  end

  SPA -- "/*（静的）" --> CF
  SPA -- "/api/*" --> CF
  SPA -- "/photos/*（署名付き Cookie/URL）" --> CF
  CF --> WebS3
  CF --> APIGW --> ApiFn
  CF --> PhotoS3
  SPA -- "署名付き POST で直接アップロード" --> PhotoS3
  PhotoS3 -- "ObjectCreated イベント" --> IngestFn
  ApiFn --> DDB
  ApiFn --> PhotoS3
  ApiFn --> SSM
  ApiFn -- "管理者のログイン（設定した環境だけ）" --> Cognito --> SES
  IngestFn --> DDB
  ApiFn -- "制限時間のあるラウンドの開始" --> Timer
  Timer -- "時間になるたびに確認" --> TimerFn --> DDB
  IngestFn --> PhotoS3
```

### 2.1 CloudFront のビヘイビア

画面・API・写真を **同一ドメイン** で配信し、Cookie をファーストパーティで扱う。

| パスパターン | オリジン | 備考 |
|---|---|---|
| `/api/*` | API Gateway (HTTP API) | キャッシュ無効。Cookie・クエリ・必要ヘッダを転送。秘密の値を `X-Origin-Verify` ヘッダで付け、API はこれが合わないリクエスト（API Gateway の元の URL に直接送られたもの）を 403 で断る |
| `/photos/approved/*` | photos バケット (OAC) | **署名付き Cookie または URL** 必須（公開済み写真） |
| `/photos/pending/*` | photos バケット (OAC) | **署名付き URL** 必須（検閲待ち。管理者・本人のみ） |
| `/prizes/*` | photos バケット (OAC) | **署名付き URL** 必須（景品の画像とゲームの画像（問題・選択肢）。管理者と、景品を見せる設定・開催中のゲームの参加者） |
| `/*`（デフォルト） | web バケット (OAC) | CloudFront Function で拡張子のないパスを `/index.html` に書き換え（SPA ルーティング） |

- S3 バケットはどちらも非公開（Block Public Access 有効）とし、CloudFront の OAC 経由でのみ読み取る。
- 写真バケットの領域は次の 3 つ。配信する領域のキーは CloudFront のパスと同じにし、パスの書き換えを不要にする。

  | 領域 | キー | 書き込む者 | 配信 |
  |---|---|---|---|
  | 受け口 | `uploads/<photoId>/{full\|thumb}.jpg` | 参加者（署名付き POST） | しない。取り込み後に削除し、残りもライフサイクルで 1 日後に削除 |
  | 検閲待ち | `photos/pending/<photoId>/{full\|thumb}.jpg` | サーバのみ | 署名付き URL |
  | 公開済み | `photos/approved/<photoId>/{full\|thumb}.jpg` | サーバのみ | 署名付き Cookie / URL |

  署名付き POST は有効期限内なら何度でも使えるため、参加者が書き込める受け口と、検閲・公開する領域を分ける。これにより、検閲後に同じフォームで画像を差し替えることはできない。
- 景品の画像は、管理者が署名付き POST で受け口 `uploads/prizes/<imageId>.jpg` に置き（ブラウザで長辺 1200px の JPEG に縮小、2MB まで）、景品を保存したときにサーバが `prizes/<imageId>.jpg` へ移して景品に付ける。景品に付けなかった画像は受け口のライフサイクルで 1 日後に消え、移した後は受け口から消すので同じ画像を 2 つの景品に付けることもない。差し替え・削除のときは古い画像を消す。画像を差し替えると ID ごと変わるので、同じ URL の中身は変わらない。署名付き URL の期限は 1 時間ごとの区切りにそろえ、同じ時間帯は同じ URL にする。画像は `Cache-Control: max-age=0, must-revalidate, s-maxage=86400` で保存し、ブラウザは使うたびに CloudFront へ確かめ（変わっていなければ 304 で中身は送らない）、CloudFront は 1 日置く。画像を消すときは CloudFront の `/prizes/<imageId>.jpg` も無効化し、削除・差し替えのすぐ後から見えないようにする。
- 署名はカスタムポリシーで、Resource のホスト部をワイルドカード（`https://*/photos/approved/*` など）にする。API がディストリビューションのドメインを知らなくてよく、鍵グループはこのディストリビューション専用なので他所では使えない。
- 写真は **必ず CloudFront 経由で配信** する（S3 から直接配信すると転送料が発生するため）。
- SPA フォールバックは「403/404 をカスタムエラーで index.html に返す」方式だと `/api` や `/photos` のエラーまで書き換わるため、CloudFront Function をデフォルトビヘイビアにのみ適用する。

### 2.2 Lambda

| 関数 | トリガ | 役割 |
|---|---|---|
| `api` | API Gateway | すべての API。Node.js 22 + [Hono](https://hono.dev/) で 1 関数内ルーティング（処理は領域ごとのファイルに分ける。構成は[開発ガイド](development.md#リポジトリ構成)） |
| `photo-ingest` | S3 `ObjectCreated`（`uploads/*/full.jpg`） | アップロード完了の検証と写真レコード登録、アップロード数加算 |
| `round-timer` | Step Functions（下の「ラウンドの見張り」） | 制限時間を過ぎたラウンドを進め、次に確かめる時刻を返す（#443） |
| `partally-reset` | GitHub Actions から手動で呼び出し | 本番データの初期化（Reset ワークフロー）と、管理者ログインの制限の解除（Unlock admin login ワークフロー）。初期化は、決まった合言葉付きの呼び出しでなければ何もしない |
| （カスタムリソース） | デプロイ時 | CloudFront 署名用の鍵ペアを生成し、秘密鍵を SSM に保存、公開鍵を CloudFront に登録 |
| （カスタムリソース） | デプロイ時 | CloudFront から API へのリクエストに付ける秘密の値を生成し、SSM に保存、CloudFront のオリジンのカスタムヘッダに入れる |

**ラウンドの見張り**（#443。`infra/lib/partally-stack.ts` の `RoundTimer`、`api/src/round-timer.ts`）: 制限時間のあるラウンドを、誰も画面を開いていなくても時間で進める。API が、ラウンドを開始したとき・開始中に制限時間を付けたか変えたときに 1 つ始め、「Lambda で確認 → 返された時刻まで待つ」を繰り返す。

- 待つ時刻は秒に切り上げて渡す（Step Functions はミリ秒を切り捨てるので、そのまま渡すと時間の前に起きる）。
- 確認のたびにラウンドの今の状態を読むので、手で次の問題へ進めたときは待ち直し、終了したり下書きに戻したりしていれば止まる。開始の時刻か制限時間が見張りを始めたときと違えば、新しい見張りがいるので止まる。
- 進める処理（`api/src/round-expiry.ts`）は画面からの確認と同じもので、条件付きの書き込みなので、重なっても進むのは 1 問だけ。
- 終了できない問題があって進められないときは 1 分ごとに確かめ、制限時間から 6 時間たったら止まる。
- 始められなくてもラウンドの操作は成功させ、ログ（`ApiLogs`）に残す。そのときは画面からの確認だけで進む。
- 1 分ごとの定期実行にしなかったのは、使わない日も動き続け、1 問につき最大 1 分遅れるため。
- ローカル（`api/src/dev.ts`）では、Step Functions の代わりに API のプロセスの中で待つ。

### 2.3 秘密情報

| 名前 | 保管場所 | 用途 |
|---|---|---|
| `ADMIN_PASSWORD` | SSM SecureString（`/partally/admin-password`） | 管理者ログイン。GitHub の Secret `PARTALLY_ADMIN_PASSWORD` から、デプロイの CI が書き込む（[setup.md](setup.md#a-2-github-の-environment-設定)）。テンプレートと Lambda の環境変数には入らない |
| `SESSION_SECRET` | SSM SecureString（`/partally/session-secret`） | セッション Cookie の HMAC 署名。作成手順と扱いは [setup.md](setup.md#セッション署名鍵とは) |
| `X-Origin-Verify` の値 | SSM SecureString（`/partally/origin-verify`） | CloudFront を通ったリクエストだけを API が受けるための値。**デプロイ時にカスタムリソースが自動生成**し、一度作ったら使い回す。CloudFront のオリジンのカスタムヘッダに入る（スタックの表示には出さない）。API の Lambda は起動時に SSM から読む |
| CloudFront 署名用秘密鍵 | SSM SecureString（`/partally/cloudfront-private-key`） | 署名付き Cookie / URL の発行。**デプロイ時にカスタムリソースが自動生成**し、公開鍵だけを CloudFront の Key Group に登録する（テンプレートに秘密鍵は残らない） |

SSM Parameter Store の標準パラメータは無料。Lambda のコールドスタート時に取得してメモリにキャッシュする。管理者パスワードだけは 5 分ごとに読み直し、変わっていればアプリを作り直す（パスワードを変えたとき、温まっている Lambda も切り替わるように）。

---

## 3. データモデル（DynamoDB）

テーブルは 1 つ（シングルテーブル設計）、課金はオンデマンド。

### 3.1 キー設計

| エンティティ | PK | SK | GSI1PK | GSI1SK |
|---|---|---|---|---|
| QR トークン | `TOKEN#<token>` | `META` | `TOKENS` | `<label>` |
| ユーザ | `USER#<userId>` | `PROFILE` | `USERS` | `<createdAt>` |
| 二つ名ロック | `EPITHET#<epithet>` | `LOCK` | – | – |
| 写真 | `PHOTO#<photoId>` | `META` | `PHOTOS#<status>` | `<createdAt>#<photoId>` |
| お気に入り | `USER#<userId>` | `FAV#<photoId>` | `FAVS#<photoId>` | `<userId>` |
| 景品 | `PRIZE#<prizeId>` | `META` | `PRIZES` | `<createdAt>#<prizeId>` |
| スケジュールの項目 | `SCHEDULE#<itemId>` | `META` | `SCHEDULE` | `<createdAt>#<itemId>` |
| ゲーム | `GAME#<gameId>` | `META` | `GAMES` | `<createdAt>#<gameId>` |
| ゲームの答え（結果入力以外） | `USER#<userId>` | `GANSWER#<gameId>` | `GANSWERS#<gameId>` | `<userId>` |
| ラウンド | `ROUND#<roundId>` | `META` | `ROUNDS` | `<createdAt>#<roundId>` |
| 開催中の印 | `GAME_STATE` | `OPEN` | – | – |
| 設定 | `SETTINGS` | `GLOBAL` | – | – |
| イベントの終了 | `EVENT` | `END` | – | – |
| 通し番号カウンタ | `COUNTER` | `TOKEN_LABEL` | – | – |
| 写真のアップロード枠の発行数 | `USER#<userId>` | `UPLOADS#<区切りの始まり>` | – | – |
| 管理者のログインの試行回数 | `ADMIN_LOGIN` | `<区切りの始まり>#ALL`（全体）・`<区切りの始まり>#SRC#<IP>`（接続元ごと） | – | – |
| 管理者（#502） | `ADMIN` | `<メールアドレス（小文字）>` | – | – |
| 管理者のセッション（#502） | `ADMIN_SESSION#<Cookie の値の SHA-256>` | `META` | – | – |
| パスコードの確認待ち（#502） | `ADMIN_CHALLENGE#<画面に渡した値の SHA-256>` | `META` | – | – |

- **GSI1**: 一覧取得用（トークン一覧・ユーザ一覧・状態別の写真一覧を時系列で、写真ごとのお気に入りした人の一覧、景品一覧、スケジュールの項目の一覧、ゲーム一覧、ゲームごとの答えの一覧）。
- 写真のアップロード枠の発行数は `issued`（回数）と `expiresAt` を、管理者のログインの試行回数は `attempts`（回数）と `expiresAt`（エポック秒）を持つ。どちらもテーブルの TTL（`expiresAt`）で、区切りが終わって 1 時間ほど後に自動で消える。
- 以前のクイズ（`QUIZ#`・`ANSWER#`・`QUIZ_STATE`）は、ゲームに統合したので読まない（残っていても使われず、初期化で消える）。
- **GSI2**: ユーザ別の写真一覧。写真のみ `GSI2PK = USER#<uploaderId>`, `GSI2SK = <createdAt>#<photoId>` を持つ。
- QR トークンの GSI1SK は通し番号を 6 桁ゼロ埋めした値（表示用 `label` は 3 桁）。通し番号はカウンタへのアトミック加算で採番する。
- ID は ULID（時系列ソート可能）。トークンは 128bit の暗号論的乱数を base64url（22 文字）にしたもの。

### 3.2 属性

**QR トークン**

| 属性 | 型 | 説明 |
|---|---|---|
| `token` | string | ランダムトークン |
| `label` | string | 印刷用の通し番号（例 `001`）。配布管理用 |
| `status` | `unbound` \| `bound` | 紐づけ状態 |
| `userId` | string? | 紐づけ先ユーザ |
| `createdAt` / `boundAt` | string (ISO8601) | |

**ユーザ**

| 属性 | 型 | 説明 |
|---|---|---|
| `userId` | string | ULID |
| `name` | string | 入力された名前（NFKC 正規化・前後空白除去、1〜20 文字） |
| `epithet` | string | 二つ名（例 `疾風の魔術師`） |
| `token` | string? | 紐づいている QR トークン（解除後は空） |
| `status` | `active` \| `unbound` | 紐づけ解除されたら `unbound`（セッション無効化） |
| `uploadCount` | number | アップロード数（検閲待ち＋公開済み。却下・削除で減算） |
| `approvedCount` | number | 公開済み写真数 |
| `favoritesGiven` | number | 自分が選んでいるお気に入りの数 |
| `favoritesReceived` | number | 自分の写真がお気に入りに選ばれている数（全写真の合計） |
| `pinHash` | string? | 暗証番号のハッシュ（`scrypt$<salt>$<hash>`、base64url。N=16384・r=8・p=1）。決めていなければ無い |
| `excluded` | boolean? | ランキング・景品の対象外（幹事など）。対象外のときだけ `true` を持ち、外すと属性ごと消す（#397） |
| `pinFailures` | number? | 暗証番号を続けて間違えた回数。試す前に条件付きの `ADD` で数え（`pinFailures < 5` のときだけ）、合えば 0 に戻す。5 以上ならロック中 |
| `createdAt` / `updatedAt` | string | |

表示名は `〈二つ名〉名前`（例 `〈疾風の魔術師〉田中`）。API は日本語の表示名を返し、英語の画面では、画面が〈〉の中の二つ名を英語にして出す（`@partally/shared` の `epithetInEnglish`・`displayNameInEnglish`。抽選の前半と後半の組み合わせだけを訳し、ほかはそのまま。#465）。

**写真**

| 属性 | 型 | 説明 |
|---|---|---|
| `photoId` | string | ULID |
| `uploaderId` | string | アップロードしたユーザ |
| `status` | `pending` \| `approved` \| `rejected` \| `deleted` | 状態。`deleted` は管理者が削除した写真の記録 |
| `favoriteCount` | number | お気に入りに選ばれている数 |
| `createdAt` / `reviewedAt` | string | |

- 却下時は S3 のオブジェクトを削除し、レコードは `rejected` で残す（監査用）。
- 管理者による削除（公開済み写真）はオブジェクトを削除し、レコードは `deleted` で残す。同じ photoId の再取り込み（有効期限内の署名付き POST の使い回し）で写真が復活しないようにするため。

**設定**

| 属性 | 型 | 説明 |
|---|---|---|
| `moderation` | `pre` \| `post` | `pre`: 管理者承認後に公開（既定） / `post`: 即時公開・事後削除 |
| `uploadPoints` | number | 写真 1 枚が公開されたときのポイント（既定 1、0〜100） |
| `favoritesEnabled` | boolean | お気に入りの受付（既定 オン） |
| `favoriteLimit` | number | 1 人が選べるお気に入りの数（既定 10、0〜100） |
| `favoritePoints` | number | お気に入りに 1 回選ばれたときのポイント（既定 1、0〜100）。選ばれた人に入る |
| `favoriteGivenPoints` | number | お気に入りを 1 枚選んだときのポイント（既定 10、0〜100）。選んだ人に入る |
| `showPoints` | boolean | 参加者にポイントを見せるか（既定 オン）。オフの間は参加者向けの API 応答からポイント・選ばれた数・写真の ♥ の数を除く。集計は続き、管理画面では見える。写真の ♥ の数は、オンのときも、送った本人の写真にだけ付ける（ほかの人の写真の数は返さない。#291） |
| `showGamePoints` | boolean | 参加者にゲームの点数と、点数が入ったものを見せるか（既定 オン）。オフの間は `/api/me` からゲームの点数と `gameAwards` を除く。合計のポイントにはゲームの点数も含む（以前あった `showQuizPoints` は読まない） |
| `rankingVisible` / `rankingHideNames` / `rankingHidePoints` | boolean | 参加者にランキングを見せるか（既定 オフ）と、名前・ポイントを伏せるか（既定 オフ） |
| `trendVisible` / `trendHideNames` / `trendHidePoints` | boolean | 参加者にポイントの推移を見せるか（既定 オフ）と、名前・ポイントを伏せるか（既定 オフ） |
| `prizesVisible` | boolean | 参加者に景品（何位で何がもらえるか）を見せるか（既定 オフ） |
| `scheduleVisible` / `scheduleDate` | boolean / string | 参加者にスケジュールを見せるか（既定 オフ）と、イベントの日付（`YYYY-MM-DD`、空なら決めない） |
| `rankingFromTime` | string | 管理画面の Ranking・Trend の開始時刻（`HH:MM`、空なら全期間。既定 空）。画面が「`scheduleDate`（空なら端末の今日）＋この時刻」を端末の時刻として日時にし、`GET /api/admin/ranking?from=` に渡す。参加者向けの `rules` には返さない。Setting 画面の保存では送らない（Ranking・Trend で変える。#403） |
| `homeRankVisible` | boolean | イベントを終了した後、参加者のホームに自分の順位を見せるか（既定 オン。#459）。終了していない間は `/api/me/standing` が返さない |
| `homePrizeVisible` | boolean | イベントを終了した後、参加者のホームに自分の順位の景品（画像・名前）を見せるか（既定 オン。#459）。終了していない間は `/api/me/standing` が返さない |
| `homeRaceVisible` | boolean | イベントを終了したとき、参加者のホームで、順位の推移の再生とクラッカーの演出で順位を発表するか（既定 オン。#460）。`homeRankVisible` がオンのときだけ効く。名前・ポイントは `trendHideNames`・`trendHidePoints` に従う |
| `gameResultsVisible` | boolean | 参加者に終了したラウンドの中のゲームの結果（正解・自分の答えと結果・入った人。点数は見せない）を見せるか（既定 オフ）。オフの間は `/api/game-results` が空を返す |
| `participantLoginClosed` | boolean | 参加者のログインを止める（既定は false。#490）。true の間は、`requireUser` を通る参加者の API と `/api/auth/qr`・`/api/auth/register`・`/api/accounts`・`/api/accounts/switch`・`/api/me` を 403 `login_closed` で断る（Cookie は消さない）。`requireUser` は、参加者の画面が数秒ごとに呼ぶ API でも読み込みを増やさないよう、この値を Lambda の中で 10 秒覚える（`PUT /api/admin/settings` で保存すると、その Lambda では捨てる）。参加者の `rules` には返さない |
| `tieBreakOrder` | list | 合計が同じ人の順位の決め方。`upload`（写真のアップロード）・`favoriteGiven`（お気に入りを選んだ）・`favoriteReceived`（お気に入りに選ばれた）・`game`（ゲーム）・`registered`（登録順）を 1 回ずつ並べ、先頭から比べる。ポイントの項目は多い人を、`registered` は先に登録した人を上にする（既定はこの順）。読み込むときに、知らない項目（以前あった `quiz` など）と重複を除き、足りない項目を補う。足りないポイントの項目は `registered` の前に入れる（後ろに入れると比べられることがない） |

保存されていない項目は既定値で補う（項目を追加しても既存の設定レコードをそのまま使える）。

**イベントの終了**: 属性は `endedAt`（押した時刻）と `counts`（押した時点の全員の `approvedCount`・`favoritesReceived`・`favoritesGiven`。userId ごと）。押したときに「存在しないこと」を条件に作り、取り消すと消す。これがある間は、写真・お気に入りのポイントを `counts` の数で計算し（後から登録した人は 0）、`endedAt` より後に終了したゲームと、推移の `endedAt` より後の出来事を数えない。受付（写真・お気に入り・ゲーム）はそのまま続く。

**お気に入り**: 「誰がどの写真を選んだか」の記録。属性は `userId`・`photoId`・`createdAt`。

**景品**

| 属性 | 型 | 説明 |
|---|---|---|
| `prizeId` | string | ULID |
| `name` | string | 名前（NFKC 正規化・前後空白除去、1〜50 文字） |
| `description` | string? | 説明（前後空白除去、改行は残す、200 文字まで）。空なら持たない |
| `adminNote` | string? | 幹事メモ（前後空白除去、改行は残す、500 文字まで）。幹事向けの API だけが返し、参加者向けの `/api/prizes`・`/api/me/standing` には含めない。空なら持たない |
| `quantity` | number | 数量（1〜100） |
| `positions` | list | 渡す順位（上から何番目の人か、1〜1000）を小さい順に。1 つにつき 1 個を使うので数量まで。同じ順位は重ねない |
| `imageId` | string? | 画像（`prizes/<imageId>.jpg`）。無ければ画像なし |
| `createdAt` / `updatedAt` | string | |

**ゲーム**

| 属性 | 型 | 説明 |
|---|---|---|
| `gameId` | string | ULID |
| `format` | `quiz` \| `dobon` \| `majority` \| `number` \| `vote` \| `keyword` \| `lottery` \| `challenge` \| `result` | 形式。代表チャレンジ（幹事が選んだ 1 人の口頭の答えを幹事が判定し、正解なら回答者、不正解なら観客に点数）／クイズ（参加者が選択肢から選ぶ）／ドボン（参加者が選択肢をいくつでも選び、外れ（0 点の選択肢）を 1 つも選んでいなければ点数の合計、1 つでも選べば 0 点）／多数決（参加者が選択肢から 1 つ選び、票の最も多い・少ない選択肢を選んだ人に多数派・少数派の点数）／数値予想（参加者が数を予想し、正解に近い順の順位で点数が決まる）／投票（参加者が全員の中から 1 人に投票し、得票の順位で点数が決まる）／合言葉（参加者が合言葉を入れ、正解した順で点数が決まる）／抽選（参加者が参加し、終了したときに無作為に決めた順番で点数が決まる）／結果入力（幹事が枠ごとに人を選ぶ）。作るときに決め、後から変えない（無いアイテムは `result` として読む） |
| `name` | string | 名前（NFKC 正規化・前後空白除去、1〜50 文字） |
| `description` | string | 説明（クイズ・ドボン・多数決・数値予想なら問題文。前後の空白だけ除く、0〜500 文字、改行可。無いアイテムは空として読む） |
| `imageId` | string? | 問題（ゲーム本体）の画像。景品と同じ置き場（`prizes/<imageId>.jpg`）に置く。無ければ画像なし |
| `answerText` | string? | 答え（ゲームが終わった後に参加者に出す文章。500 文字まで。#481）。無ければ無し |
| `answerImageId` | string? | 答えの画像。問題の画像と同じ置き場に置く。無ければ画像なし |
| `status` | `draft` \| `open` \| `confirmed` | 下書き（ポイントに入らない）／開催中（参加者に知らせる。同時に 1 つだけ）／終了 |
| `choices` | list | クイズ・ドボン・多数決の選択肢 `{choiceId, text, points, imageId?}` の配列（0〜10 個。開始するには 2 個以上。text は 1〜100 文字、points は 0〜100。ドボンは points が 0 の選択肢が外れ。多数決は points を使わず 0）。ほかの形式では空 |
| `slots` | list | 結果入力の枠 `{slotId, name, points, userIds}` の配列（0〜20 個、name は 1〜30 文字、points は 0〜100）。1 人は 1 つの枠にだけ入る。ほかの形式では空 |
| `ranks` | list | 数値予想・投票・合言葉・抽選の順位の範囲 `{from, to, points}` の配列（0〜20 個、順位は 1〜1000 で from ≤ to、範囲は重ならない、points は 0〜100）。from の小さい順に保存する。ほかの形式では空（無いアイテムは空として読む） |
| `correctNumber` | number? | 数値予想の正解の数（0〜100 の整数）。終了までに入れる（無いと終了できない） |
| `overIsOut` | boolean? | 数値予想で、正解を超えた答えをアウト（順位なし・0 点）にするとき `true`。しないなら項目を持たない（API の `GameDto` では常に真偽値） |
| `voterPoints` | number | 投票で、投票した人に入る点数（0〜100。0 なら入らない）。ほかの形式では 0（無いアイテムは 0 として読む） |
| `majorityPoints`・`minorityPoints` | number | 多数決で、票の最も多い選択肢（多数派）・最も少ない選択肢（少数派）を選んだ人に入る点数（それぞれ 0〜100。0 なら入らない）。ほかの形式では 0（無いアイテムは 0 として読む） |
| `responderPoints`・`audiencePoints` | number | 代表チャレンジで、正解のとき回答者に・不正解のとき観客の全員に入る点数（それぞれ 0〜100。0 なら入らない）。ほかの形式では 0（無いアイテムは 0 として読む。#427） |
| `keyword` | string? | 合言葉（前後の空白を除いて 1〜50 文字）。合言葉の形式だけ。省けるが、無いと開始できない。開催中・終了後は外せない（409）。参加者には返さない |
| `keywordAliases` | list? | 合言葉の別の正解（1 つ 1〜50 文字、10 個まで。合言葉と同じ言葉や重なる言葉は 400）。合言葉の形式だけで、合言葉が無いと付けられない。無いか空なら無し（空にすると項目ごと消す）。参加者には返さない（#362） |
| `keywordMaxAttempts` | number? | 合言葉で、1 人が答えられる回数（1〜100。正解を送った回も数える）。合言葉の形式だけ。無ければ何度でも。開催中・終了後も直せる（#360） |
| `drawOrder` | list? | 抽選で、終了したときに無作為に決めた参加者の順番（userId の配列。紐づけを解除した人は除く。Fisher–Yates、乱数は `crypto.randomInt`）。終了の直前の参加を取りこぼさないよう、参加者（GSI・結果整合）を 1 秒空けて 2 回読んで合わせ、終了の時刻は 2 回目の読み取りの直前に決める（待っている間の参加も数える）。下書きに戻すと消える |
| `audienceAll` | `false`? | 代表チャレンジで、全員を観客にしないときだけ `false` を持つ。無ければオン（#457）。開始した後は変えられない（409）。API の `GameDto.audienceAll` は、オンでも、判定したのに `audienceIds` が無いゲーム（この機能より前に判定したもの）は `false` として返す |
| `audienceIds` | list? | 代表チャレンジで、全員を観客にするゲームを最初に判定したときの登録者（`status` が `active`、回答者を除く userId の配列）。判定の書き込みで `if_not_exists` で付け、判定を直しても変えない。下書きに戻すと消える（#457） |
| `responderId` | string? | 代表チャレンジで、幹事が承認した回答者。ある間は参加を締め切り、参加者に問題を見せる。承認の取り消しと、下書きに戻したときに消える |
| `verdict` | `correct` \| `wrong`? | 代表チャレンジの判定。終了と同じ書き込みで付ける（`responderId` が読んだときのままのときだけ）。ラウンドの中では開催中のまま判定だけを付け、次へ進むときに終了する（#441）。下書きに戻すと消える |
| `openedAt` | string? | 最後に開催した時刻 |
| `answersFrom` | string? | この時刻からの答えだけを数える（開始するたびに `openedAt` と同じ時刻を入れる。下の「下書きに戻すときの答え」）。無いのは、#452 より前に開始したゲームで、すべての答えを数える |
| `confirmedAt` | string? | 終了した時刻。下書きに戻すと消える |
| `createdAt` / `updatedAt` | string | `updatedAt` は名前・説明・選択肢・枠・人・状態を変えるたびに進む。更新の版の確かめに使う |

1 つのゲームを 1 アイテムにまとめる（参加者は 80 名程度なので、選んだ人の一覧を持っても 400KB の上限に届かない。人を選び直すたびに書き込みが増えないようにする）。

**ゲームの答え（結果入力以外）**: 1 人 1 ゲームにつき 1 件。属性は `gameId`・`userId`・`answeredAt` と、クイズ・多数決なら `choiceId`、ドボンなら `choiceIds`（選んだ選択肢の ID の配列。1 つ以上、選択肢の順にそろえて保存する）、数値予想なら `value`（0〜100 の整数）、投票なら `targetUserId`（選んだ人）、合言葉なら `text`（正解した言葉。正解したときだけ保存し、正解した後は上書きしない。自分の答えを強い整合性で読み、読んだときから変わっていないときだけ条件付きで保存するので、同時に送られても先の正解の時刻を守る）と `missCount`（不正解を送った回数。言葉は残さず、今ある答え（合言葉を直す前の正解など）はそのままで回数だけ足す。不正解だけの人は `text` の無い答えとして保存する。回数を決めていないゲームでも数える。読んだときから `answeredAt` と `missCount` が変わっていないときだけ条件付きで保存し、変わっていたら読み直して数え直すので、同時に送られても取りこぼさない。#360）、抽選なら `entry: true`（参加した）。答え直すと上書きする。

**代表チャレンジの参加**（#427）: 答えと同じアイテムに `role`（`responder` / `audience` / `none`）で持つ。取り消しはアイテムを消さずに `none` にする。変えるたびに `answeredAt` を付け直し、希望者はその順に並べる。全員が一斉に押すので、ゲームを含むトランザクションにはしない。前の参加を読んだ後（#429）と保存した後にゲームを強い整合性で読み直す。前の参加を読んだ後に承認済みなら保存せずに断り、保存する間に回答者が決まっていたら、前の参加に戻して 409 にする（締め切った後の参加を残さないため）。回答者は `responderId` だけで決めるので、承認と同時に本人が取り消しても回答者のまま。

**下書きに戻すときの答え**（#452）: 下書きに戻したゲームの答えは、次の 2 つで数えないようにする。
- 状態を変えた後に、その時刻までの答えを 1 件ずつ条件付きで消す（`clearGameAnswers`）。答えは最大で人数 × 問題の数あり、状態の変更と同じトランザクションには入りきらないので、別に行う。消すのに失敗しても、下書きに戻す操作は成功とする。
- 消し漏れ（一覧の GSI の遅れ、下書きに戻す直前に送られて遅れて保存された答え、消すのに失敗した答え）があっても数えないよう、答えを読むときは必ず `currentAnswers`（`api/src/current-answers.ts`）を通し、下書きのゲームと、`answersFrom` より前の答えは無いものとして扱う。新しい答えは、残っている前の答えに上書きできる。

消すだけだと消し漏れが次の回に混ざり、時刻で分けるだけだと要らない答えが残り続けるので、両方を行う。

**開催中の印**: 属性は `gameIds`（開催中のゲーム。ラウンドなら出す順。1 問ずつ出すラウンドは今出している 1 問。空は問題と問題の間で、前の版で問題だけを下書きに戻した状態。新しくはできないが、次の問題へ進むことと下書きに戻すことはできる。#417）と、1 問なら `gameId`、ラウンドなら `roundId`（前の版の印は `gameId` だけで、1 問として読む）。開催時に「存在しないこと」を条件にゲーム（ラウンドなら中の全問とラウンド）の状態の変更と同じトランザクションで作り、開催中から変える（終了する・下書きに戻す）ときに同じく消すことで、開催中を「1 問」か「1 ラウンド」の 1 つに限る。

**ラウンド**: 複数のゲームをまとめて開始・終了する単位。属性は `roundId`（ULID）・`name`（1〜50 文字）・`gameIds`（入っているゲーム。参加者に出す順。20 個まで）・`status`（ゲームと同じ `draft` / `open` / `confirmed`）・`position`（ラウンドの並び）・`openedAt`・`confirmedAt`・`createdAt`・`updatedAt`。1 つのゲームが入れるラウンドは 1 つまで（入れるときに確かめる）。開始・終了・下書きに戻すは、ラウンド・中の全問・開催中の印を 1 トランザクションでまとめて変える（中の全問が同じ時刻になる）。ラウンドの条件には、読んだときの `gameIds` も含める。ゲームの出し入れは下書きのときだけ。ゲームを削除すると、入っていたラウンドから外す。`mode`（出し方）は `sequential`（1 問ずつ出す）のときだけ持ち、無ければまとめて出す。変えられるのは下書きのときだけ。`timeLimitSeconds`（制限時間の秒数。30〜10800）は決めたときだけ持つ（無しにすると REMOVE で消す。#444 より前は分の `timeLimitMinutes` で、残っていれば読むときに秒へ直し、次に制限時間を変えたときに消す）。終了の時刻は保存せず、まとめて出すラウンドは `openedAt + timeLimitSeconds`、1 問ずつ出すラウンドは `questionOpenedAt + timeLimitSeconds`（今の問題が終わる時刻。#421）で決める（#380。開始し直すと数え直し、開始中に直すと変わる）。`revealSeconds`（答えを出す時間の秒数。1〜300。#482）は決めたときだけ持つ（0 か無しにすると REMOVE で消す）。答えを出し終える時刻も保存せず、`questionOpenedAt + timeLimitSeconds + revealSeconds` で決める。答えを出している間は、今の問題を終了して印の `gameIds` を空にした状態（出している問題が無い）で、次の問題はまだ下書き。`questionOpenedAt` は、1 問ずつ出すラウンドで最後に問題を出した時刻（`stepRound` で問題を開始するたびに変える。この項目を足す前に開始したラウンドには無く、`openedAt` から数える）。1 問ずつ出すラウンドは、ラウンド・動かすゲーム・印を 1 トランザクションで 1 歩ずつ変える（`stepRound`）。印は、開始で作り（無いこと）、次の問題で `gameIds` を変え、最後の問題の終了・ここで終了・下書きに戻すときに消す（変える・消すときは、このラウンドの印で、`gameIds` が読んだときのままであることを条件にする）。ラウンドの `questionOpenedAt` が読んだときのままであることも条件にする（時間になったときに、先に切り替わったことを知らない読み込みが、出たばかりの次の問題を終えないように）。終了したラウンドを下書きに戻すときは、終了した問題とラウンドだけを変え、印には触れない（#421 より前の版で制限時間で終わったラウンドには、出していない問題が下書きのまま残っているため）。

**制限時間の自動の終了**（#380）: ラウンドの見張り（#443。2.2）と、`GET /api/game/current`・`GET /api/admin/games`・`GET /api/admin/rounds`・答え・ラウンドの操作の初めに、開催中の印のラウンドの終了の時刻を過ぎていないか確かめ、過ぎていれば終了の時刻を `at` にして終了する（まとめて出す: `changeRoundStatus`。1 問ずつ: 出している問題を終了の時刻で終了し、次の問題を今の時刻で開始する `stepRound`。次の問題が無ければラウンドも終了し印を消す。進めるのは 1 回に 1 問だけ。#421）。書き込みは状態と印を条件にするので、同時に何人が確かめても終了は 1 回だけ（後の書き込みは条件で断られ、何もしない）。抽選は、終了の時刻までに参加した人で順番を決める（終了の時刻から 5 秒の間だけ、直前に受け付けた参加の保存を待ち、待った後にラウンドを読み直して、終了の時刻が変わっていれば（開始し直した・次の問題へ進んだなど）古い終了の時刻では終えない）。終了できない問題があれば終了しない（1 問ずつ出すラウンドは、次の問題が開始できないときも進めない）。1 問ずつ出すラウンドでは、`GET /api/game/current` は切り替えた後に読み直して次の問題を返す（印・ラウンド・ゲームを読む間に切り替わって内容が混ざったときも、一度だけ読み直す）。管理画面の一覧（GSI で結果整合）は、開催中のラウンドと中のゲームだけ今の内容を読んで差し替える（切り替わった直後に前の問題を返さないように）。画面はラウンドを先に、ゲームを後に読む。ほかのゲーム・ラウンドの開始の前にも、時間を過ぎた開始中のラウンドを終える（「ほかが開催中」で断らないように）。時間を過ぎた答えは、終了の前でも時刻で断る（点数は `answeredAt <= confirmedAt` の答えだけを数えるので、終了の直前に受け付けた答えも、終了の時刻より後なら数えない）。

**スケジュールの項目**

| 属性 | 型 | 説明 |
|---|---|---|
| `itemId` | string | ULID |
| `title` | string | タイトル（NFKC 正規化・前後空白除去、1〜50 文字） |
| `detail` | string | 詳細（前後の空白だけ除く、0〜500 文字、改行可） |
| `startMinute` / `durationMinutes` | number | 開始時刻（0:00 からの分）と長さ（分、5 以上）。終わりは 1440（24:00）まで |
| `column` | number | 置いた列（0 から）。列を持つ前に作った項目には無く、時刻から決めた以前の並べ方の列で返す（次にスケジュールを書き換えたときに保存する）。応答の `column` は何もない列を詰めた値 |
| `hidden` | boolean? | 参加者に見せない（列ごとにそろえる）。無ければ見せる。参加者の一覧（`GET /api/schedule`）には入れない |
| `color` | string? | 項目の色の名前（`orange`・`yellow`・`green`・`cyan`・`blue`・`purple`・`gray`。`SCHEDULE_COLORS`）。無ければ標準（テーマの色）。実際の色は画面の CSS で決める |
| `columnName` | string? | 置いた列の名前（NFKC 正規化・前後空白除去、20 文字まで）。列は保存しない（項目の `column` から決まり、詰める・足すで番号が変わる）ので、`hidden` と同じく項目ごとに持ち、列ごとにそろえる。無ければ名前なし |
| `roundId` | string? | 紐づけたラウンド（#381）。付いている項目はラウンドの列の項目（#388。`column` は 0、`hidden` は true、`columnName` は持たず、ふつうの列の並べ方に入れない）。ラウンドを消しても残し、画面で「ラウンドが見つかりません」と出す（ロック中でもラウンドは消せるので、消すときに項目を書き換えない）。参加者の一覧（`GET /api/schedule`）には入れない |
| `createdAt` / `updatedAt` | string | |

### 3.3 ポイントの計算

ポイントは台帳を持たず、表示のたびにユーザのカウンタと現在の設定から計算する。

```
ポイント = approvedCount × uploadPoints + favoritesReceived × favoritePoints + favoritesGiven × favoriteGivenPoints + ゲームの点数
ゲームの点数 = 終了したゲームの点数の合計
  クイズ: 終了した時刻までに選んだ選択肢の points
  数値予想: 終了した時刻までの答えを |value − correctNumber| の小さい順に並べた順位（差が同じなら同じ順位）が入る ranks の points（どの範囲にも入らなければ 0）。overIsOut なら value > correctNumber の答えはアウト（順位なし・0 点で、点数の記録も残さない）にし、残りの答えだけで順位を付ける
  投票: 終了した時刻までの票を選ばれた人ごとに数え、票の多い順の順位（同じ票数なら同じ順位）が入る ranks の points（0 票・範囲外は 0）。投票した人には voterPoints
  合言葉: 終了した時刻までの答えのうち、今の keyword か keywordAliases のどれかに合う（matchesKeyword。normalizeKeyword で比べる）ものを answeredAt の順に並べた番号が入る ranks の points
  抽選: drawOrder の何番目かが入る ranks の points
  代表チャレンジ: verdict が correct なら responderId の人に responderPoints、wrong なら観客（responderId の人を除く）に audiencePoints。観客は、audienceAll がオンで audienceIds があればその人たち、無ければ role が responder か audience の人（#457）
  ドボン: choiceIds に 0 点の選択肢が無ければ、選んだ選択肢の points の合計。あれば 0（dobonResult）
  多数決: 終了した時刻までの choiceId を選択肢ごとに数え（0 票の選択肢も含める）、票がいちばん多い選択肢を選んだ人に majorityPoints、いちばん少ない選択肢を選んだ人に minorityPoints。同じ票数はどれも同じ側。全部が同じ票数なら誰にも入らない（tallyMajority）
  結果入力: その人が入っている枠の points
```

- 公開された写真だけが数えられる（検閲待ち・却下・削除された写真は 0 ポイント）。
- お気に入りは今選んでいる分だけを数える（外したお気に入りや、削除された写真へのお気に入りは、選ばれた人・選んだ人とも数えない）。
- 設定を変えると、これまでの分も含めて全員のポイントが変わる。選択肢の点数を直した場合も同じ。
- 下書き・開催中のゲームは数えない（クイズを選び直して点数の変化から正解を探れないようにするため）。
- 答えの保存はゲームを含むトランザクションにしない（全員が一斉に答えると TransactionConflict が多発するため）。開催中かを強い整合性で読み、制限時間を確かめたときの時刻を `answeredAt` にして保存する（#458）。確かめた後、保存するまでの間（合言葉の前の答えや投票の相手を読む間など）に締め切られても、受け付けた答えは締め切りの前の時刻になるので数える。以前は保存の直前の時刻を付けていたため、制限時間の間際に受け付けた答えが 1 ミリ秒遅れて数えられないことがあった（2026-12-17 の運用テストで約 3,600 件中 1 件）。開催中かを読む前に締め切られていれば、今までどおり断る。
- **順位**: 合計の高い順。合計が同じ人は `tieBreakOrder` の順に、その項目のポイント（`approvedCount × uploadPoints`・`favoritesGiven × favoriteGivenPoints`・`favoritesReceived × favoritePoints`・ゲームの点数）が多い人を上にする。`registered` は先に登録した人を上にする。順位は並びのとおり 1 から 1 人ずつ付け、同じ順位は作らない（登録の時刻まで同じなら userId で並べる）。参加者向けに紐づけを解除した人と `excluded` の人を除くときは、残った人に 1 から付け直す。景品の順位（上から何番目か）も、この 2 つを除いて数える。
- ゲームの点数はユーザのカウンタに持たず、表示のたびに全ゲームと答えから数える（参加者は全ゲームと自分の答えと、自分が答えた終了済みの数値予想・合言葉と終了済みの投票は全員の答え（順位を決めるため。投票は自分が投票していなくても選ばれていることがある）、管理画面は結果入力以外のゲームごとの答えを読む。ゲームは数十程度の想定）。

### 3.4 整合性

- 初回登録は `TransactWriteItems` で「トークン `unbound → bound`（条件付き）」「ユーザ作成」「二つ名ロック作成（存在しないこと）」を同時に行う。二重登録・二つ名重複を防ぐ。
- 写真の状態遷移とカウンタ増減も同一トランザクションで行い、数のずれを防ぐ。
- お気に入りの追加は 1 トランザクションで「お気に入りレコード作成（存在しないこと）」「選んだ人の `favoritesGiven` 加算（上限未満であること）」「写真の `favoriteCount` 加算（公開済みであること）」「アップロードした人の `favoritesReceived` 加算」を行う。解除はその逆（レコードが存在すること）。同時に押されても上限を超えず、二重に数えない。
- 公開済み写真を削除するときは、その写真のお気に入りをすべて解除する（選んだ人は枠が戻り、アップロードした人のポイントも減る）。

---

## 4. 認証・セッション

### 4.1 参加者

- QR 認証成功時に API が `session` Cookie を発行する。
  - 形式: `<base64url(JSON)>.<base64url(HMAC-SHA256)>`。JSON は `{ uid, tok, iat }`（ユーザ ID・QR トークン・発行時刻）
  - 署名鍵は `SESSION_SECRET`。署名が合わない Cookie は未ログインとして扱うため、中身を書き換えてのなりすましはできない
  - 属性: `HttpOnly; Secure; SameSite=Lax; Path=/; Max-Age=30日`。`iat` から 30 日を過ぎたものもサーバ側で拒否する
- 1 台の端末で複数の参加者を使うため、ログインした参加者を `accounts` Cookie に覚える（[機能仕様書 U-9](spec.md#2-参加ログイン)）。
  - JSON は `{ acc: [{ uid, tok }, …], iat }`（新しくログインした順、5 人まで）。`session` と同じ鍵で署名し、属性も同じ。
  - ログイン・登録・切り替えのたびに、その人をいちばん前に置く。`accounts` を使う前からログインしていた人（今の `session`）も入れる。
  - 使うときは、ユーザレコードの `status = active` と `token` が `tok` と一致するかを確かめる（紐づけを解除された人は使えず、一覧からも外す）。
  - 覚えている人の QR コードでは、暗証番号を聞かずにログインする。
  - 今の `session` の人が使えなくなっていたら（紐づけ解除など）、`GET /api/me` だけは、覚えているほかの人（使える人のうち一覧の前の方）に切り替えて返す。ほかの API はそのまま 401 にする（別の参加者として操作してしまわないように）。画面はほかの API で 401 を受けたら `GET /api/me` を読み直し、別の人になっていれば画面を開き直す。写真のアップロード枠は、覚えている人を指定すれば、その人として発行する（送信待ちの写真を撮った人で送るため）。
- API は毎リクエストでユーザレコードを読み、`status = active` かつ `token` が Cookie の `tok` と一致することを確認する。紐づけ解除・再紐づけされたユーザの古い Cookie は 401 となり、SPA は QR 読み込みを促す。
- 署名鍵を変更すると、発行済みの Cookie はすべて無効になる（全員が再ログイン）。管理者の Cookie だけを無効にするときは、管理者パスワードを変える（[4.2](#42-管理者)）。
- 更新系 API は `Content-Type: application/json` のみ受け付ける。クロスオリジンからの JSON 送信はプリフライトが必要になるため、`SameSite=Lax` と合わせて CSRF 対策とする。
- 同時に **CloudFront 署名付き Cookie**（`CloudFront-Policy` / `CloudFront-Signature` / `CloudFront-Key-Pair-Id`、`Path=/photos/approved/`、有効期限 12 時間）を発行する。`GET /api/me` を呼ぶたびに再発行する（参加者画面は表示時に必ず呼ぶ）。
- Cookie を失った場合（ブラウザ変更・アプリ内ブラウザ等）は QR を再度読み込み、暗証番号を入れればログインできる。QR コードだけを見た人はログインできない（暗証番号は 5 回間違えるとロック）。

> **注意（運用）**: LINE 等のアプリ内 QR リーダーで開くとアプリ内ブラウザに Cookie が保存され、Safari/Chrome では未ログインになる。案内で「標準カメラで読み込む」ことを周知し、アプリ内ブラウザを検知した場合は注意文を表示する。

### 4.2 管理者

管理者は、共有のパスワードか、メールのパスコード（#502。メールの送信元を設定した環境だけ）でログインする。どちらも `admin_session` Cookie を使い、値の形で見分ける（`api/src/routes/context.ts` の `requireAdmin`）。共有のパスワードは、#505 でやめる予定。

#### メールのパスコード

- パスコードの作成・送信・確認は Cognito（`EMAIL_OTP`。Essentials プラン）が行い、メールは SES から送る。API の Lambda が Cognito を呼び（`api/src/admin-mail-login.ts`）、Cognito のトークンは使わずに失効させる。画面は Cognito を知らない。
- **誰が管理者かは DynamoDB（`ADMIN`）を正とする。** 属性は `adminId`・`email`・`role`（`primary` / `admin`）・`status`（`pending` / `active`）・`createdAt`・`activatedAt?`。Cognito には、パスコードを送る相手だけを置く。
- 流れ：
  1. `POST /api/admin/login/code` で Cognito にパスコードを送らせ、Cognito の確認用の値を `ADMIN_CHALLENGE` に置く（10 分）。画面には、それを指す乱数（`challenge`）だけを返す。登録の無いアドレスでも、送れなくても、同じ形で返す。
  2. `POST /api/admin/login/verify` で確かめる。合ったら確認待ちを消し（1 回だけ使える）、`status` が `pending` なら `active` にする（**パスコードを受け取れたことを、アドレスの本人確認にする**）。
  3. 32 バイトの乱数を Cookie に入れ、`ADMIN_SESSION` にはそのハッシュと `email`・`adminId`・`expiresAt`（12 時間）だけを置く。
- 管理者の API のたびに、セッションと管理者を読む。削除された人と、削除して登録し直された人（`adminId` が違う）のセッションは使えない。ログアウトは `ADMIN_SESSION` も消す。
- **プライマリー管理者**は、デプロイの CI が初期化 Lambda を `{"action":"set-primary-admin","email":"…"}` で呼んで決める（GitHub Actions のロールが、すでに呼べる関数のため）。前のプライマリー管理者は、同じトランザクションで消す。
- SES がサンドボックスの間は、受け取る人のアドレスも SES での検証が要る。登録したときに API が検証を申し込み（`CreateEmailIdentity`）、AWS から本人に確認メールが届く。確認済みのアドレスと、サンドボックスの外では何もしない。
- 回数の制限は下のパスワードと共通で、送信も確認も 1 回に数える。加えて、送信は 1 つのアドレスに 15 分に 5 回まで。

#### 共有のパスワード

- `/admin` 画面でパスワードを入力 → `POST /api/admin/login` で `ADMIN_PASSWORD` と定数時間比較。
- 成功時に `admin_session` Cookie（`{ adm: true, iat }` を HMAC 署名、`HttpOnly; Secure; SameSite=Strict; Path=/api/admin; Max-Age=12時間`）を発行。
  - 署名鍵は、`SESSION_SECRET` と `ADMIN_PASSWORD` から作った鍵（`HMAC(SESSION_SECRET, "admin-session:" + ADMIN_PASSWORD)`）。管理者パスワードを変えると鍵も変わり、それまでの管理者の Cookie は署名が合わずに未ログインとして扱う（盗まれた Cookie も、パスワードを変えれば使えなくなる）。参加者の Cookie には影響しない。
  - ログアウトは手元の Cookie を消すだけで、サーバ側では取り消さない。Cookie が漏れたおそれがあるときは、管理者パスワードを変える。
- パスワードの総当たりは、次の 2 つで防ぐ。
  - `POST /api/admin/login`（と `/login/code`・`/login/verify`）だけを別のルートにして付けた低いスロットリング（5 rps / バースト 10）。ステージ全体の上限は、参加者の一斉の答えに合わせて 200 rps / バースト 400 と高いため。
  - 試行回数の制限（`api/src/admin-login-limit.ts`）。15 分ごとの区切りの中で、接続元ごとに 10 回、全体で 200 回まで試せる。上限に達したら、その区切りが終わるまで 429 `login_locked`（あと何分かと `Retry-After`）で断り、合っていても断る。
    - 接続元は、CloudFront が付ける閲覧者の IP（`CloudFront-Viewer-Address` のポートを外したもの）。
    - 試す前に数える（DynamoDB の条件付き更新を、接続元ごとと全体の 2 つまとめてトランザクションで行う）。同時にたくさん送っても上限までしか試せない。
    - 合っていたら、その接続元の回数を消し、全体の回数から 1 つ引く（全体は間違えた数だけを数える）。
    - 全体の上限は、接続元をたくさん使う攻撃でも、試せる総数を抑えるためのもの。そのぶん、攻撃を受けている間は幹事も入れないことがある。#221 で接続元を偽れなくなったので、締め出しに 20 回線が要る 200 回にしている（1 日に試せるのは約 2 万回）。
    - 接続元を偽って `CloudFront-Viewer-Address` を付けたリクエストを API Gateway に直接送っても、`X-Origin-Verify` が合わないので API が断る（[2.1](#21-cloudfront-のビヘイビア)）。
    - 解除：区切りが終わるのを待つ（15 分以内）、別の回線から入る（接続元ごとの上限のとき）、GitHub Actions の「Unlock admin login」で記録を消す（初期化 Lambda を `{"action":"unlock-admin-login"}` で呼ぶ）。

---

## 5. 主要フロー

### 5.1 QR ログイン / 初回登録

```mermaid
sequenceDiagram
  actor U as 参加者
  participant S as SPA
  participant A as API
  participant D as DynamoDB

  U->>S: QR 読み込み（/q/<token> を開く）
  S->>A: POST /api/auth/qr {token}
  A->>D: TOKEN#<token> 取得
  alt トークンが存在しない
    A-->>S: 404（無効な QR）
  else 紐づけ済みで、その人としてログインしたままの端末か、この端末で覚えている人（session Cookie か accounts Cookie の uid・tok が一致）
    A-->>S: 200 {status: "bound", user} + session / CloudFront Cookie
    S-->>U: ホーム画面へ
  else 紐づけ済みで、ほかの端末
    A-->>S: 200 {status: "pin_required", setup}
    S-->>U: 暗証番号の入力（setup なら決める）
    U->>S: 暗証番号を入力
    S->>A: POST /api/auth/qr {token, pin}
    A->>D: pinFailures を 1 つ増やす（5 未満のときだけ）
    alt 番号が合う
      A->>D: pinFailures を 0 に戻す
      A-->>S: 200 {status: "bound", user} + Cookie
    else 違う
      A-->>S: 401 pin_invalid（あと N 回）／ 5 回目は 423 pin_locked
    end
  else 未紐づけ
    A-->>S: 200 {status: "unbound"}
    S-->>U: 名前入力フォーム
    U->>S: 名前を入力
    S->>A: POST /api/auth/register {token, name, pin}
    A->>A: 二つ名を抽選
    A->>D: TransactWrite（トークン bound / ユーザ作成 / 二つ名ロック）
    Note over A,D: 二つ名衝突時は再抽選して再試行
    A-->>S: 201 {user} + Cookie
    S-->>U: 「あなたの二つ名は〈…〉です」
  end
```

### 5.2 二つ名の生成

- 「形容」リストと「称号」リストを用意し、組み合わせて生成する（例: `疾風の` + `魔術師` → `疾風の魔術師`）。
- 各 50 語程度で 2,500 通りあり、80 名なら衝突はまれ。衝突時は再抽選（最大 10 回）。
- 単語リストはコード内の定数（`packages/shared`）として管理し、社内向けに不快感のない語を選ぶ。
- 管理者による変更時は、旧ロック削除・新ロック作成・ユーザ更新を 1 トランザクションで行う。

### 5.3 写真アップロード

```mermaid
sequenceDiagram
  actor U as 参加者
  participant S as SPA
  participant A as API
  participant P as S3 photos
  participant I as photo-ingest
  participant D as DynamoDB

  U->>S: 撮影（カメラアプリ起動）
  S->>S: HEIC→JPEG 変換（必要時）<br/>本体: 長辺1600px / サムネ: 長辺400px に縮小・再エンコード
  S->>A: POST /api/photos/upload-url
  A-->>S: {photoId, full: 署名付きPOST, thumb: 署名付きPOST}
  S->>P: uploads/<photoId>/thumb.jpg を POST
  S->>P: uploads/<photoId>/full.jpg を POST
  P-)I: ObjectCreated (uploads/<photoId>/full.jpg)
  I->>D: 同じ photoId の記録があれば受け口を消して終了（重複・再アップロード）
  I->>P: HeadObject（本体・サムネイルのアップロード者メタデータが一致するか確認）
  I->>P: 受け口から photos/pending/（即時公開なら photos/approved/）へコピー
  I->>D: 写真レコード作成 + uploadCount（即時公開なら approvedCount も）加算（条件付き・冪等）
  I->>P: 受け口（uploads/）を削除
  S->>A: GET /api/photos/mine（状態確認）
```

- **撮影**: `<input type="file" accept="image/*" capture="environment">` で端末のカメラアプリを起動する（`getUserMedia` による自前カメラ UI は将来の拡張）。
- **ブラウザ側処理**
  - HEIC は [heic2any](https://github.com/alexcorvi/heic2any)（libheif WASM）で JPEG に変換。サイズが大きいため HEIC 検出時のみ遅延読み込みする。
  - Canvas で縮小・JPEG 再エンコード（本体 品質 0.8 / サムネ 品質 0.7）。再エンコードにより EXIF（位置情報含む）は除去される。
  - 変換・縮小に失敗した場合は **元画像を送らず** エラーを表示する。
- **署名付き POST の条件**（有効期限 5 分）
  - オブジェクトキー固定: `uploads/<photoId>/full.jpg` / `uploads/<photoId>/thumb.jpg`
  - `Content-Type = image/jpeg`
  - `content-length-range`: 本体 ≤ 5MB、サムネ ≤ 500KB
  - メタデータ `x-amz-meta-uploader = <userId>` を固定（ingest で照合）
- **再送**: 送信待ちの画像を IndexedDB に保持し、失敗時・`online` イベント時に自動で再送する（会場の通信混雑対策）。
  - 1 枚ずつ IndexedDB から読み直して送るので、送信中に追加した写真も同じ流れで送られる。
  - 発行済みのアップロード先（photoId と署名付き POST）を写真と一緒に保存し、期限内の再送では使い回す。応答だけが失われた場合でも、同じ photoId なので二重に登録されない。
  - サーバに断られた写真は後回しにして次の写真へ進む。5 回断られた写真は破棄して利用者に知らせる（後ろの写真が送れなくなるのを防ぐ）。
  - 画像は Blob ではなく ArrayBuffer で保存し、送信のたびに Blob を作り直す（iOS Safari では IndexedDB から読み出した Blob の送信が通信エラーになることがあるため）。
  - 失敗時は理由と「今すぐ再送」ボタンを表示する。
- photos バケットには POST を許可する CORS を設定する。オリジンは `*`（バケットの CORS にディストリビューションのドメインを入れると CDK で循環参照になるため）。POST は API が署名したポリシーが無いと受け付けられないので、オリジンを絞らなくても任意のアップロードはできない。
- 取り込み時は、アップロード者が有効なユーザであること、本体とサムネイルのアップロード者が一致することを確認する。条件を満たさないアップロードは登録しない（S3 には残る）。
- 同じ S3 イベントが重複して届いても、写真レコードの条件付き作成によりカウンタは 1 回だけ増える。

### 5.4 検閲・削除

| 操作 | 処理 |
|---|---|
| 承認 | `pending/` → `approved/` へコピー → DB を `status=approved`・`approvedCount` 加算 → `pending/` を削除。DB 更新が失敗したら（同時に却下された等）`approved/` のコピーを削除する。ただし、同時に来た別の承認が先に済んでいたとき（写真が `approved` になっている）は、その承認が公開した画像なので消さない。`pending/` がもう無くてコピーできなかったときも、写真が `pending` でなければ 409 を返す |
| 却下 | DB を `status=rejected`・`uploadCount` 減算 → `pending/` のオブジェクトを削除 |
| 削除（公開済み） | DB を `status=deleted`・`uploadCount`・`approvedCount` 減算 → `approved/` のオブジェクトを削除 → CloudFront の `/photos/approved/<photoId>/*` を Invalidation |

検閲待ちの写真は削除ではなく却下する（削除 API は公開済みのみ受け付ける）。

- 検閲待ち写真は管理者・本人にのみ、API が発行する **CloudFront 署名付き URL**（有効期限 1 時間）で表示する。
- 公開済み写真は `Cache-Control: max-age=3600` で保存する（`private` にすると CloudFront でキャッシュされず、S3 への GET が増えるため）。削除後もブラウザには最大 1 時間残り得る。

### 5.5 ギャラリー

- `GET /api/photos?cursor=` で公開済み写真を新しい順にページング取得（GSI1 `PHOTOS#approved`）。
- 画像は `/photos/approved/<photoId>/thumb.jpg`（一覧）・`full.jpg`（詳細）を署名付き Cookie で読み込む。
- 新着は自動では取り込まず、画面を開き直したとき（参加者は画面を下に引っ張って読み込み直したときなど）に取り込む（下記）。
- 管理画面は管理者が参加者 Cookie を持たないため、状態にかかわらずすべて署名付き URL（有効期限 1 時間）で表示する。
- 写真用 Cookie は `/api/me`・`/api/photos`・`/api/photos/mine` のたびに更新する。画面は自動では取り直さず（参加者の開催中のゲームの確認は例外で 5 秒ごと。その確認でイベントの終了・ホームでの発表が変わったと分かったときは、自分の情報と順位も取り直す（#435）。自分の写真は写真を送り終えたときに取り直す）、画面を開いたとき（参加者はブラウザで画面を下に引っ張って読み込み直したときを含む。参加者の画面には「更新」ボタンを置かない。#294）だけ取り直す（管理画面も同じで、最新にするときはブラウザの再読み込みを使う。#437。管理画面の例外は、回答数の反映の遅れに備えて Game を開いた 2 秒後にもう一度、開催中の代表チャレンジの参加した人を 3 秒ごと、制限時間のあるラウンドが時間になったとき）。写真用 Cookie（12 時間）はそのたびに更新される。署名付き URL（有効期限 1 時間。管理画面と、参加者の「自分の写真」の確認待ち・非公開の写真）が切れて画像が出なくなったら、読み込み直す。
- アップロード者の表示名は、一覧に出てくるユーザだけを BatchGetItem で取得する。

---

## 6. API 一覧

すべて `/api` 配下、JSON。参加者 API は `session` Cookie、管理者 API は `admin_session` Cookie が必要。

### 6.1 参加者

| メソッド | パス | 説明 |
|---|---|---|
| POST | `/api/auth/qr` | トークンでログイン `{token, pin?}`。未紐づけなら `unbound`。その人としてログインしたままの端末でも、この端末で覚えている人（`accounts` Cookie、[4.1](#41-参加者)）でもなければ、`pin` が無いと `pin_required`（`setup` が true なら暗証番号が無いので、送った `pin` を暗証番号にする）、違えば 401 `pin_invalid`、ロック中は 423 `pin_locked`。発行していないトークンと、文字列で形の違うトークンは 404 `invalid_token` |
| POST | `/api/auth/register` | 未紐づけトークンに名前と暗証番号（数字 4 桁）を登録（二つ名自動付与）。発行していないトークンと、文字列で形の違うトークンは 404 `invalid_token`、紐づけ済みは 409 `token_already_bound` |
| POST | `/api/auth/logout` | 今の参加者を端末から外す。ほかに覚えている参加者がいれば、その人に切り替えて `{user}` を返す。いなければ Cookie を消す |
| GET | `/api/accounts` | この端末で覚えている参加者の一覧（`current`・`accounts[{userId, name, epithet}]`）。紐づけを解除された人などは外して覚え直す |
| POST | `/api/accounts/switch` | `{userId}` の参加者に切り替える（この端末で覚えている人だけ。暗証番号は聞かない）。覚えていなければ 404 |
| GET | `/api/me` | 自分の情報（表示名・アップロード数・ポイント・お気に入りの数・ゲームの点数と、点数が入ったもの `gameAwards`（ゲーム名・枠の名前かクイズで選んだ答えかドボンの「当たり N 個」「ドボン」か多数決の「多数派（犬派）」「少数派（鳥派）」か数値予想の「N 位（予想 X）」か投票の「N 位（M 票）」「投票」か合言葉の「N 番目に正解」か抽選の「1 等に当選」か代表チャレンジの「回答者（正解）」「観客（回答者が不正解）」・点数））とポイントのルール。CloudFront Cookie の再発行。今の参加者が使えなくなっていれば、この端末で覚えているほかの参加者に切り替えて返す（いなければ 401） |
| GET | `/api/game/current` | 開催中のゲーム。`games` は開催中の全問（ラウンドなら出す順）、`game` はその 1 問目（前の版の画面用）、`round` は開催中のラウンドの `{roundId, name}`（1 問ずつ出すラウンドでは付けない）、`endsAt` は開催中のラウンドに制限時間があれば終了の時刻（1 問ずつ出すラウンドにも付ける。#380）。1 問ずつ出すラウンドでは今の問題が終わる時刻（#421）。呼ばれたときに制限時間を過ぎていれば、ラウンドを終了して空を返す（1 問ずつ出すラウンドで次の問題があれば、切り替えて次の問題を返す）。1 問ずつ出すラウンドで答えを出す時間があれば（#482）、今の問題だけを終了して空を返し、答えを出している間は次の問題を出す時刻 `revealEndsAt` を付ける（その間は中のゲームを読まない）。出し終える時刻を過ぎていれば、次の問題を出して返す。それぞれ（形式・名前・説明・画像の署名付き URL と、クイズなら選択肢（画像の URL も）と自分の答え `myChoiceId`、ドボンなら選択肢と自分の答え `myChoiceIds`、数値予想なら自分の答え `myValue`、投票なら自分が選んだ人 `myTargetUserId`、合言葉なら自分が正解したか `myKeywordCorrect` と、回数を決めていればあと何回答えられるか `myKeywordAttemptsLeft`（0 で正解していなければ使い切り）、抽選なら自分が参加したか `myEntry`）。画像の URL は景品と同じく 1 時間ごとの区切りの期限で、同じ期限の URL はサーバの中で使い回す（5 秒ごとに呼ばれても署名を作り直さない）。無ければ `null`。何をしたら何点か（選択肢・枠・順位の範囲の点数、投票した人の点数）と、数値予想の正解の数・合言葉・誰がどの枠に入ったか・投票の票数は返さない。画面の表示中は 5 秒ごとと、別のアプリから戻ったときに呼ぶ（画面が見えていない間は呼ばない）。開催・終了が自動で反映される。開催中のゲームが無いときだけ、イベントの終了とホームでの発表の状態 `event`（`{endedAt, homeRankVisible, homePrizeVisible, homeRaceVisible}`。終了していなければ `{}`）を付ける。順位・景品そのものは含めない。読み込みは 1 件（終了した後は設定も読むので 2 件）増えるだけで、開催中は増えない。画面は表示中の状態と違えば、0〜5 秒のばらつきを置いて `/api/me` を取り直す（付いていなければ何もしない。#435） |
| GET | `/api/game/reveals?ids=` | 終わったゲームの答え（#481）。`reveals` は答え（文章か画像）を入れたゲームと多数決の `{gameId, name, answerText?, answerImageUrl?, majorityResult?, choiceCounts?}`（出した順。多数決は多数派・少数派の文 `majorityResult` と選択肢ごとの人数 `choiceCounts`（自分の選択に `mine`。誰が選んだかは返さない。#487））、`round` は終わったラウンドの `{roundId, name}`（1 問だけのゲームには無い）。`ids`（画面が最後に出していたゲーム。カンマ区切り）があれば、それが入っているラウンドが終わっていればラウンドの全問、終わっていなければ（1 問ずつ出すラウンドの途中）そのゲームだけを見る。無ければ、一覧からいちばん最近終わったラウンドか 1 問だけのゲームを探す。ゲームは強い整合性で読み直し、終わったもの（`confirmed`）だけを返す（終わった直後は一覧（GSI）にまだ出ないことがあるため）。参加者のゲームの画面が、開催中のゲームが無くなったとき（と開いたとき）に 1 回だけ呼ぶ（5 秒ごとの確認では呼ばない）。最後に出していたゲームは、読み込み直しても使えるよう `sessionStorage` に覚える |
| GET | `/api/ranking` | ランキング（推移なし）。設定 `rankingVisible` がオフなら 404。紐づけを解除した人とランキング・景品の対象外（`excluded`）の人は除き、順位を付け直す。名前を伏せるときは全員の名前・称号・表示名を `???` にし、ユーザ ID を順番の番号（`r1`…）に置き換え、推移の始まり（登録した時刻）も全員そろえる。ポイントを伏せるときは、最大値を 100 とした割合（小数第 1 位まで）だけを返す。応答に `hideNames`・`hidePoints` を含む |
| GET | `/api/trend` | ランキングと累計ポイントの推移。`trendVisible` がオフなら 404。伏せ方は `/api/ranking` と同じ（`trendHideNames`・`trendHidePoints` に従う） |
| GET | `/api/prizes` | 景品の一覧（名前・説明・数量・渡す順位・画像の署名付き URL。幹事メモは含めない）。`prizesVisible` がオフなら 404 |
| GET | `/api/schedule` | スケジュール（開始時刻の早い順）とイベントの日付。見せない列（`hidden` の項目が 1 つでもある列。管理画面の表示と同じ）の項目は除き、残った列を詰める（`visibleSchedule`）。`scheduleVisible` がオフなら 404 |
| GET | `/api/me/standing` | イベントを終了した後に、ホームで見せる自分の順位 `rank` と、その順位の景品 `prizes`（`homeRankVisible`・`homePrizeVisible` がオンの項目だけ）。順位は景品と同じく、紐づけを解除した人と対象外の人を除いて上から数える（対象外の人には `rank` が無く、`prizes` は空）。終了していないか、どちらもオフなら 404。発表すると全員の画面が続けて取りに来るので、順位の計算の結果は Lambda の中で 10 秒使い回す（8.3 節。#435）。画面は、読めなければ 3・6・12 秒後に取り直す |
| GET | `/api/me/standing/race` | ホームでの結果発表で再生する、イベントを終了した時点までの全員の推移（#460）。形は参加者の推移（`/api/trend`）と同じで、紐づけを解除した人と対象外の人を除き、名前・ポイントは推移の伏せる設定で伏せる。`generatedAt` と推移の終わりは終了した時刻。`me` は一覧の中の自分の `userId`（名前を伏せるときは置き換えた ID。対象外の人には無い）。終了していないか、`homeRankVisible`・`homeRaceVisible` のどちらかがオフなら 404。計算は `/api/me/standing` と同じ順位の計算の結果を 10 秒使い回す |
| GET | `/api/game-results` | 終了したラウンドの結果 `rounds`（終了した順。ラウンドごとに `roundId`・`name`・`confirmedAt` と、中の終了したゲームの結果 `games`（ラウンドに入れた順））。ラウンドに入っていないゲームと、開催中のラウンドは返さない（#382）。ゲームごとに、正解 `correct`（クイズは点数がいちばん高い選択肢、ドボンは当たり（点数が 1 以上の選択肢）、多数決は「多数派: 犬派 / 少数派: 鳥派」（全部が同じ票数なら「引き分け」）、数値予想は正解の数、合言葉は合言葉）、自分が答えたか `answered`・自分の答え `myAnswer`・クイズの正誤 `myCorrect`・自分の結果 `myResult`（順位・当選・入った枠）、入った人 `winners`（結果入力は枠ごと、投票・合言葉・抽選は点数が入った順位ごと。数値予想は無い（#474）。代表チャレンジは空）、代表チャレンジの回答者 `responder`（表示名と、正解か `correct`）と自分の立場 `myRole`（参加していなければ無し。全員を観客にしたゲームでは、保存した観客の一覧に入っていれば押していなくても `audience` で、`answered` も true。#457。#441）。幹事が入れた答え `answerText`・`answerImageUrl`（入れていなければ無い。#481）。数値予想は全員の答えた数 `numberValues`（小さい順）、多数決は選択肢ごとの人数 `choiceCounts`（`text`・`count`、自分が選んだものに `mine`）も返す（誰の答えかは返さない。#469）。点数は返さない。イベントの終了の後に終了したゲームは `uncounted`。見せない設定のときは `rounds` が空 |
| PUT | `/api/game/{gameId}/answer` | ゲームに答える。クイズ・多数決は `{choiceId}`、ドボンは `{choiceIds}`（1 つ以上、重複なし、ゲームの選択肢にあるもの。上限は選択肢の数）、数値予想は `{value}`（0〜100 の整数）、投票は `{targetUserId}`、合言葉は `{text}`（応答に正解か `correct` を含める。不正解は言葉を保存せず不正解の回数だけ足し、正解した後は上書きしない。答えられる回数を使い切った後は、正しい言葉でも 409 `already_answered`）、抽選は `{entry: true}`、代表チャレンジは `{role}`（`responder` / `audience` / `none`（取り消し）。回答者が決まるまで何度でも変えられ、決まった後は 409 `game_closed`）。合言葉と代表チャレンジ以外は 1 人 1 回だけで、既に答えていれば 409 `already_answered`（先の答えのまま）。開催中でなければ 409 `game_closed`（開催中のラウンドの制限時間を過ぎていても 409 `game_closed`。そのときラウンドを終了する・次の問題に切り替える。#380）、形式に合わない答え・結果入力のゲーム・自分や登録されていない人や紐づけを解除した人への投票は 400 |
| GET | `/api/game/{gameId}/candidates` | 投票で選べる人 `{userId, displayName}` の一覧（自分と紐づけを解除した人を除き、名前の順）。ゲームの画面を開いたとき・アプリに戻ったときに呼ぶ（5 秒ごとの確認には含めない）。投票でなければ 400、開催中でなければ 409 `game_closed` |
| POST | `/api/photos/upload-url` | アップロード用署名付き POST を発行。`{userId}` を付けると、この端末で覚えている別の参加者として発行する（覚えていなければ 403）。確認待ちが 30 枚以上なら 429 `too_many_pending`、10 分ごとの区切りの中で 30 回を超えると 429 `upload_rate_limited`（あと何分かと `Retry-After`。断ったものは数えない） |
| GET | `/api/photos` | 公開済み写真一覧（アップロード者の表示名・お気に入り数・自分が選んでいるか付き） |
| PUT | `/api/photos/{photoId}/favorite` | お気に入りに選ぶ（選択済みなら何もしない）。受付終了は 409 `favorites_disabled`、上限超過は 409 `favorite_limit`、自分の写真・未公開は 409 `invalid_state` |
| DELETE | `/api/photos/{photoId}/favorite` | お気に入りを外す（未選択なら何もしない） |
| GET | `/api/photos/mine` | 自分の写真一覧（検閲待ちは署名付き URL 付き） |

### 6.2 管理者

| メソッド | パス | 説明 |
|---|---|---|
| POST | `/api/csp-report` | CSP の違反の報告を受ける（ブラウザが送る。`application/csp-report`）。伏せた要約をログに残して 204。8KB を超えるもの・読めないものは捨てる（[8.2](#82-応答のヘッダセキュリティ)） |
| POST | `/api/admin/login` | パスワードでログイン。違えば 401 `unauthorized`、続けて間違えて断っている間は 429 `login_locked`（[4.2](#42-管理者)） |
| GET | `/api/admin/login` | 使えるログインの方法 `{mail}`。`mail` は、メールのパスコードでログインできるか。ログインしていなくても呼べる |
| POST | `/api/admin/login/code` | パスコードをメールで送る `{email}` → `{challenge}`。登録の無いアドレスでも同じ形で返す。メールの設定が無い環境は 404、回数の上限は 429 `login_locked` |
| POST | `/api/admin/login/verify` | パスコードでログイン `{challenge, code}`。違うとき（何度も間違えて Cognito が受け付けなくなったときも）は 401 `login_code_invalid`、10 分の期限切れ・使用済みは 401 `login_code_expired` |
| GET | `/api/admin/me` | 管理者としてログインしているかの確かめ（ログインしていれば 200、していなければ 401）。「この人で開く」を使える環境なら `openAsParticipant: true`、メールのパスコードでログインした人なら `admin: {email, role}` を付ける |
| POST | `/api/admin/logout` | Cookie 削除 |
| GET | `/api/admin/admins` | 管理者の一覧 `{admins: [{adminId, email, role, status, createdAt, activatedAt?}]}`。`/api/admin/admins` 以下はプライマリー管理者だけで、ほかは 403 |
| POST | `/api/admin/admins` | 管理者を登録する `{email}`。登録済みなら 409 `admin_exists` |
| POST | `/api/admin/admins/{adminId}/resend` | SES の確認メールをもう一度送る（確認済みなら何もしない） |
| DELETE | `/api/admin/admins/{adminId}` | 管理者を削除する。プライマリー管理者は 409 |
| POST | `/api/admin/tokens` | QR トークンを N 件発行 `{count}` |
| GET | `/api/admin/tokens` | トークン一覧（印刷・配布管理用） |
| GET | `/api/admin/users` | ユーザ一覧（アップロード数・ポイント・お気に入りの数・ゲームの点数付き。対象外の人は `excluded: true`） |
| GET | `/api/admin/ranking` | ポイントの高い順のランキング（同点の決め方は「3.3 ポイントの計算」の順位）と、各ユーザの累計ポイントの推移。推移は保存せず、公開中の写真（公開した時刻）・そのお気に入り（選ばれた時刻）・締め切ったゲーム（締め切った時刻）から現在の設定で組み立てる。削除した写真や外したお気に入りは含めず、最後の点はユーザ一覧と同じポイント。対象外の人の行には `excluded: true` を付ける。`from`（開始時刻。日時の文字列）を付けると、その時刻から後の出来事だけでポイント・同点の比べ方・推移を出し、推移は `from`（その後に登録した人は登録した時刻）の 0 から始め、応答に `from` を含める（#400）。`from` はタイムゾーン付きの ISO 8601 の日時だけを受け、ほかの形は 400、空なら全期間。未来の `from` では全員 0 点になり、推移の始まりは今の時刻に切り詰める |
| PATCH | `/api/admin/users/{userId}` | 名前・二つ名・ランキング・景品の対象外の変更 `{name?, epithet?, excluded?}`（どれか 1 つは要る。#397） |
| POST | `/api/admin/users/{userId}/unbind` | QR との紐づけ解除 |
| POST | `/api/admin/users/{userId}/open` | その参加者としてログインする（`session`・`accounts` Cookie を付ける。デバッグ用。#438）。API の Lambda の環境変数 `OPEN_AS_PARTICIPANT` が `true` のときだけ受け、ほかは 404。この環境変数は、デプロイの CI の `DEPLOY_ENV` が `develop` のときだけ CDK が付ける |
| POST | `/api/admin/users/{userId}/pin/unlock` | 暗証番号のロックを解除（間違えた回数を 0 に戻す） |
| DELETE | `/api/admin/users/{userId}/pin` | 暗証番号を消す（次にログインしていない端末で読み込んだときに決め直す） |
| GET | `/api/admin/photos?status=` | 状態別写真一覧（検閲待ちは署名付き URL 付き） |
| POST | `/api/admin/photos/{photoId}/approve` | 承認 |
| POST | `/api/admin/photos/{photoId}/reject` | 却下 |
| DELETE | `/api/admin/photos/{photoId}` | 削除 |
| GET | `/api/admin/games` | ゲームの一覧（作成順、結果入力以外は回答数（合言葉は正解した人数、抽選・代表チャレンジは参加した人数）、抽選は終了後の順番 `drawOrder`、クイズ・ドボン・多数決は選択肢ごとの回答数も付く。ドボンは選んだ選択肢ごとに数える）。回答数 `answerCount` と選択肢ごとの人数は、ポイントの計算と同じ数え方（終了より後に届いた答え・今の合言葉と別の正解のどれにも合わない答え・終了した抽選で抽選に入らなかった人を数えない）。保存されている答えの数は `storedAnswerCount` |
| GET | `/api/admin/games/{gameId}/answers` | 結果入力以外のゲームと、答えた人の一覧（選んだ選択肢（ドボンは `choiceIds`）か、答えた数か、選んだ人とその表示名か、正解した言葉か、抽選への参加か、代表チャレンジの参加のしかた `role`）。代表チャレンジで回答者が決まった後は、観客の人数 `audienceCount`（全員を観客にするゲームでは、判定した後は保存した一覧の人数、判定する前は今の登録者から回答者を除いた人数。#457） |
| POST | `/api/admin/games/image-upload` | ゲームの画像（問題・答え・選択肢）を 1 枚、受け口へアップロードする署名付き POST と `imageId` を発行（景品と同じ受け口・置き場） |
| POST | `/api/admin/games` | ゲームを作る `{format, name, description?, imageId?, answerText?, answerImageId?, choices?: [{text, points, imageId?}], slots?: [{name, points, userIds}], ranks?: [{from, to, points}], correctNumber?, overIsOut?, voterPoints?, majorityPoints?, minorityPoints?, responderPoints?, audiencePoints?, keyword?, keywordAliases?, keywordMaxAttempts?}`（下書き）。`imageId`・`answerImageId` は受け口にアップロード済みであること（無い・ほかで使った画像は 400 `image_not_uploaded`、同じ画像を 2 か所は 400）。保存時に配信する領域へ移す。答え（`answerText`・`answerImageId`）はどの形式にも付けられ、終わるまで参加者には返さない（#481）。クイズ・ドボン・多数決は選択肢 0〜10 個で枠なし（2 個に満たないと開始できない）、結果入力は選択肢なし（枠は空でもよい）、数値予想・投票・合言葉は選択肢・枠なし（`ranks` は数値予想・投票・合言葉だけ、`correctNumber`・`overIsOut` は数値予想だけ、`voterPoints` は投票だけ、`majorityPoints`・`minorityPoints` は多数決だけ、`keyword`・`keywordAliases`（10 個まで。合言葉が要る）・`keywordMaxAttempts`（1〜100）は合言葉だけで省ける。範囲の逆転・重なりは 400）。同じ人が 2 つの枠に入る・登録されていない人や紐づけを解除した人を新しく選ぶと 400 |
| PUT | `/api/admin/games/{gameId}` | 名前・説明・選択肢・枠・選んだ人・順位の範囲・正解の数・投票した人の点数・多数派と少数派の点数・回答者と観客の点数・合言葉・別の正解・答えられる回数を直す（作るときと同じ形。既存の選択肢・枠は `choiceId`・`slotId` を付けて送る）。開催中・終了済みでも直せる。差し替えた・外した画像は消す（保存できなかったときは、新しく移した画像を消す）。形式を変えると 400。クイズ・ドボン・多数決の選択肢の増減は、下書きの間だけ（それ以外は 409）。終了した結果入力から枠を、終了した数値予想から正解の数か順位の範囲を、終了した投票・合言葉・抽選から順位の範囲を全部外すと 409。画面が持っている `updatedAt` を `baseUpdatedAt` で送ると、ほかで直されていたとき（保存済みと違うとき）は上書きせず 409 |
| POST | `/api/admin/games/{gameId}/open` | 開催。下書きでない・別のゲームかラウンドが開催中・ラウンドに入っているゲーム・開始の条件（`gameStartProblem`: クイズ・ドボン・多数決は選択肢 2 個以上、合言葉は合言葉）を満たさないなら 409（開始・終了・下書きに戻すのどれも、ラウンドに入っているゲームは 409） |
| POST | `/api/admin/games/{gameId}/stop` | 開催中から下書きに戻す（答え・参加も消す。3.2 の「下書きに戻すときの答え」）。開催中でなければ 409 |
| POST | `/api/admin/games/{gameId}/confirm` | 終了（その時刻でポイントが入る）。開催中からだけ。下書き・終了済み・結果入力で枠が 1 つも無い・数値予想で正解の数か順位の範囲が無い・投票・合言葉・抽選で順位の範囲が無いときは 409。抽選は、終了するときに参加した人の順番を決めて保存する。代表チャレンジは常に 409（`judge` で終了する） |
| POST | `/api/admin/games/{gameId}/responder` | 代表チャレンジの回答者を承認する `{userId}`。開催中でない・もう決まっている・その人が今は希望していない・紐づけを解除した人なら 409、ほかの形式は 400 |
| DELETE | `/api/admin/games/{gameId}/responder` | 代表チャレンジの承認を取り消し、募集に戻す `{userId}`（画面が見ている今の回答者。#429）。開催中でない・回答者が決まっていない・判定した後（#441）・今の回答者が `userId` でなければ 409 |
| POST | `/api/admin/games/{gameId}/judge` | 代表チャレンジを判定する `{verdict, responderId, currentVerdict}`（`verdict` は `correct` / `wrong`。`responderId` と `currentVerdict`（まだなら `null`）は画面が見ているもので、今と違えば 409。#429）。開催中なら判定して終了し、終了済みなら判定だけを直す（終了した時刻は変えない）。ラウンドの中のゲームは、開催中でも判定だけを付け・直し、終了は `next` か `confirm` で行う（#441）。回答者が決まっていない・下書きなら 409 |
| POST | `/api/admin/games/{gameId}/unconfirm` | 終了から下書きに戻す（ポイントと、答え・参加も消す）。終了していなければ 409 |
| DELETE | `/api/admin/games/{gameId}` | 削除（答え・画像も消え、終了済みなら入ったポイントも消える）。開催中は 409 |
| GET | `/api/admin/rounds` | ラウンドの一覧（並びの順）。制限時間があれば `timeLimitSeconds`、開始中なら終了の時刻 `endsAt` も（1 問ずつ出すラウンドでは、今の問題が終わる時刻。#421）。答えを出す時間があれば `revealSeconds` と、開始中なら答えを出し終える時刻 `revealEndsAt`（`endsAt + revealSeconds`。#482）も。読む前に、制限時間を過ぎた開始中のラウンドを終了する・次の問題に切り替える |
| POST | `/api/admin/rounds` | ラウンドを作る `{name, gameIds, mode?, timeLimitSeconds?, revealSeconds?}`（後ろに足す。`mode` は `all`（既定）か `sequential`。`timeLimitSeconds` は 30〜10800 の整数か `null`（無し）。`revealSeconds`（答えを出す時間。#482）は 0〜300 の整数か `null`（0 と `null` は無し）。範囲の外は 400）。無いゲームは 400、ほかのラウンドに入っている・下書きでないゲームは 409。代表チャレンジは、`sequential` で制限時間が無いとき以外は 409（#441） |
| PUT | `/api/admin/rounds/{roundId}` | 名前とゲーム（出し入れ・並べ替え）と出し方 `mode` と制限時間 `timeLimitSeconds` と答えを出す時間 `revealSeconds` を直す（`mode`・`timeLimitSeconds`・`revealSeconds` を省くと今のまま。`null` で無し。`revealSeconds` は開始中にも直せ、答えを出している最中なら今の待ち時間も変わる）。ゲームと出し方を変えるのは下書きのときだけ（違えば 409。名前と制限時間は直せる）。開始中に制限時間を直すとき、開始から（1 問ずつ出すラウンドは今の問題を出してから）もう過ぎている時間なら 409。代表チャレンジが入るなら、直した後が `sequential` で制限時間が無いとき以外は 409（#441） |
| PUT | `/api/admin/rounds/order` | ラウンドの並び `{roundIds}`（全ラウンドを 1 回ずつ。違えば 400） |
| DELETE | `/api/admin/rounds/{roundId}` | ラウンドを消す（中のゲームは残る）。開始中は 409 |
| POST | `/api/admin/rounds/{roundId}/{open・stop・confirm・finish・unconfirm・next}` | 共通: 制限時間を過ぎた開始中のラウンドは、押した操作の前に終了の時刻で終了し（1 問ずつ出すラウンドは次の問題に切り替え）、409 で知らせる（#380・#421） |
| POST | `/api/admin/rounds/{roundId}/open` | 開始（中の全問を開催。1 問ずつ出すラウンドは 1 問目だけ）。下書きでない・空・ほかが開催中なら 409。開始できないゲームがあれば、ゲームごとの理由を添えて 409。代表チャレンジが入っていて `sequential` でないか制限時間があるときも 409（同時の編集で入ったとき。#441） |
| POST | `/api/admin/rounds/{roundId}/stop` | 開始中から下書きに戻す（全問。答え・参加も消す。#452）。1 問ずつ出すラウンドは、出している問題と終了した問題を下書きに戻すので、終了した問題のポイントも消える（#417）。本文の `currentGameId`（画面が見ている問題。問題と問題の間なら `null`）が今の問題と違えば 409（省くと確かめない。#420） |
| POST | `/api/admin/rounds/{roundId}/confirm` | 終了（全問を同じ時刻に終了。抽選は順番を決める）。1 問ずつ出すラウンドは、最後の問題を出しているときだけ受け付け、その問題とラウンドを終了する（出している問題が無い・最後の問題でなければ 409）。終了できない問題があれば、問題ごとの理由を添えて 409 |
| POST | `/api/admin/rounds/{roundId}/finish` | 途中で終える（「ここで終了」。#450）。出している問題を終了し（抽選は順番を決める）、終了できない問題はポイント無しで下書きに戻し（答え・参加も消す）、まだ出していない問題は下書きのまま残して、ラウンドを終了する。本文の `currentGameId`（1 問ずつ出すラウンドで画面が見ている問題。問題と問題の間と、まとめて出すラウンドは `null`）が今の問題と違えば 409。終了した・終了できる問題が 1 つも無い・開始中でないなら 409 |
| POST | `/api/admin/rounds/{roundId}/next` | 1 問ずつ出すラウンドで、問題を出していればその問題を終了し（抽選は順番を決める）、次の問題（出す順で最初の下書き）を開催する。終了と開始は同じ時刻で 1 トランザクション。本文の `currentGameId` は画面が終えるつもりの問題（問題と問題の間なら `null`）で、今の問題と違えば 409（古い画面から押されて、出したばかりの問題を終えないため）。まとめて出すラウンド・開始中でない・次が無い・今の問題が終了できない・次の問題が開始できないなら 409 |
| POST | `/api/admin/rounds/{roundId}/unconfirm` | 終了から下書きに戻す（全問。答え・参加も消す。途中で終えたラウンドにも使えるよう、終了した問題だけを下書きに戻す） |
| GET | `/api/admin/prizes` | 景品の一覧（作成順、画像の署名付き URL と幹事メモ `adminNote` 付き） |
| POST | `/api/admin/prizes/image-upload` | 景品の画像を 1 枚、受け口へアップロードする署名付き POST と `imageId` を発行 |
| POST | `/api/admin/prizes` | 景品を登録する `{name, description?, adminNote?, quantity, positions, imageId?}`。割り当てが数量を超える・順位が重複するときは 400。`imageId` は受け口にアップロード済みであること（無い・別の景品で使った画像は 400 `image_not_uploaded`。画面は、保存し直すときに前にアップロードした画像を使い回し、これが返ったときだけアップロードし直す）。保存時に配信する領域へ移す |
| PUT | `/api/admin/prizes/{prizeId}` | 景品を直す（登録と同じ形）。`imageId` を省くと画像を外す。差し替え・外した画像は消す |
| DELETE | `/api/admin/prizes/{prizeId}` | 景品を削除（画像も消す） |
| GET | `/api/admin/schedule` | スケジュール（開始時刻の早い順）とイベントの日付、ロック中か `locked`。ふつうの列の項目は `items`、ラウンドの列の項目は `roundItems`（#388。列の操作は `items` だけを使う） |
| PUT | `/api/admin/schedule/lock` | ロックの切り替え `{locked}`（#379）。ロック中は、下の項目・列の `POST`・`PUT`・`DELETE` と、`PUT /api/admin/settings` でのイベントの日付の変更を 409 で断る（ほかの設定は保存できる）。ロックの状態は 1 つの項目（`PK=SCHEDULE_LOCK`, `SK=GLOBAL`）に `locked` と `updatedAt` を持つ（記録が無ければロックしていない） |
| POST | `/api/admin/schedule` | 項目を作る `{title, detail, startMinute, durationMinutes, column?, hidden?, color?, columnName?, roundId?}`（時刻は 0:00 からの分。長さは 5 分以上、終わりは 24:00 まで。列は 0〜49 で、省くと左端。色は `SCHEDULE_COLORS` の名前か `""`（標準）で、省くと標準。違えば 400）。同じ列のほかの項目と重なれば、すぐ右に列を足して移し、何もない列は詰める（`arrangeScheduleColumns`）。置いた列にほかの項目があれば、`hidden` はその列に合わせる（`placedScheduleHidden`。省いて新しい列なら見せる）。列・`hidden` が変わった項目は、その値だけを保存し直す（`setScheduleLayout`）。`roundId` を付けると、ラウンドの列の項目として作る（#381・#388。`column`・`hidden`・`columnName` は使わず、ふつうの列の並べ方に入れない。無いラウンドは 400、ほかのラウンドの項目と時間が重なれば 409） |
| PUT | `/api/admin/schedule/{itemId}` | 項目を直す（作るときと同じ形。タイムラインのドラッグでも使う。`column`・`hidden`・`color`・`roundId` を省くと今のまま。`color` を `""` にすると標準に戻す（属性を消す））。重なり・空いた列・見せるかの扱いは作るときと同じ。ラウンドの列の項目は、`roundId` で別のラウンドに付け替えられ（外せない）、`column`・`hidden`・`columnName` は使わず、ほかのラウンドの項目と時間が重なれば 409。ふつうの列の項目に `roundId` を送ると 400（#388） |
| PUT | `/api/admin/schedule/columns/{column}` | 列を参加者に見せるか・列の名前 `{hidden?, name?}`（どちらか 1 つ以上。省いたものは今のまま、`name` の `""` は名前を消す）。今の並びでその列にある項目をまとめて切り替え（列を持たない項目は、ほかの列も含めて今の列を保存する）、スケジュール全体を返す（`GET` と同じ形）。項目の無い列は 404 |
| DELETE | `/api/admin/schedule/{itemId}` | 項目を削除（何もなくなった列は詰める） |
| DELETE | `/api/admin/schedule/columns/{column}` | 列の項目をまとめて削除 `{itemIds}`（画面が確認で件数を見せた、その列の項目。1〜1000 件）。消すのは送った項目だけで、サーバでは列から選び直さない（一覧の索引は結果整合で、保存の直後は列の中身が画面とずれるため）。何もなくなった列を詰めて、スケジュール全体を返す（`GET` と同じ形）。送った項目がどれも無い・列が範囲外（0〜49 以外）は 404 |
| GET | `/api/admin/event` | イベントの終了の状態 `{endedAt?}` |
| POST | `/api/admin/event/end` | イベントを終了する（今の時刻と、全員の写真・お気に入りの数を残す）。既に終了しているか、開催中のゲーム・ラウンドがあれば 409 |
| POST | `/api/admin/event/reopen` | イベントの終了を取り消す（終了した後の分も数える）。`homeRankVisible`・`homePrizeVisible` は変えない（#459） |
| GET / PUT | `/api/admin/settings` | 設定（公開方法・ポイント・お気に入り）の取得・更新。PUT は全項目を送る（後から追加した `showPoints`・`showGamePoints`・`favoriteGivenPoints`・参加者への公開の項目（`prizesVisible` を含む）・`tieBreakOrder` は省略可で、省略時は今の値を残す。`tieBreakOrder` は 5 項目を 1 回ずつ並べたものでなければ 400） |
| GET / PUT | `/api/admin/settings/qr-image` | QR コードのカードの画像（#413）の取得 `{imageId?, imageUrl?}`（署名付き URL）・登録 `{imageId}`（`null` で外す。受け口に無い画像は 400 `image_not_uploaded`）。画像の扱いは景品と同じ（保存時に `prizes/` へ移し、差し替え・外した画像は消す）。ほかの設定の保存と重なって消した画像の ID が戻らないよう、設定とは別の 1 つの項目（`PK=QR_IMAGE`, `SK=GLOBAL`）に `imageId?` と `updatedAt` を持つ |
| POST | `/api/admin/settings/qr-image/image-upload` | QR コードのカードの画像のアップロード URL を発行する（景品の `image-upload` と同じ形） |

### 6.3 紐づけ解除の挙動

- トークンを `unbound` に戻し、ユーザを `status=unbound`・`token` 空にする（1 トランザクション）。
- 該当ユーザの既存セッションは次回 API 呼び出しで 401 となる。
- ユーザレコード・二つ名ロック・写真は残す（アップロード者の表示を維持）。
- 解除したトークンは再度読み込むと新規ユーザとして登録できる。

---

## 7. 画面

### 7.1 参加者

参加者の画面（`/q/:token` 以外）の上の段には、端末に 2 人以上覚えているとき参加者の切り替え（名前のボタン。`web/src/components/UserSwitch.tsx`）を、ホームではその右に言語の切り替えを出す。

| パス | 画面 | 内容 |
|---|---|---|
| `/q/:token` | QR 着地 | ログイン処理 → 未紐づけなら名前入力、紐づけ済みならホームへ |
| `/privacy` | データの扱い | 参加者のデータを、何を集め、誰に何が見え、スマホに何を残し、いつ消すか（日英）。ログインしていなくても開ける。案内の画面・QR の登録の画面（別のタブで開く）・ホームからリンクする（#291） |
| `/` | ホーム | 表示名・ポイント（公開中の写真数・選ばれた数）・ポイントのルール・お気に入りの選択数・撮影ボタン。ゲームの点数と、点数が入ったもの（例: じゃんけん大会 優勝 +30、第 1 問 北海道 +10）も出す。設定 `showPoints` がオフならポイント・選ばれた数を、`showGamePoints` がオフならゲームの点数と点数が入ったものを出さない。未ログイン時は「QR を読み込んでください」。いちばん下に「データの扱い」へのリンク |
| `/gallery` | ギャラリー | 公開済み写真のグリッド表示、タップで拡大（アップロード者表示）。他の人の写真は ♡ でお気に入りの付け外し（選択数と上限を表示）。受付終了後は押せないが、選んだ写真は ♥ のまま見える |
| `/mine` | 自分の写真 | 自分のアップロード一覧と状態（検閲待ち／公開／却下）、送信待ちキュー |
| `/standings` | イベント情報 | スケジュール・ランキング・ポイントの推移・景品・ゲームの結果のうち、見せる設定のもの（複数なら切り替え）。見せ方は [機能仕様書 7.3・8・9・10](spec.md#73-参加者の画面イベント情報) |
| `/game` | ゲーム | 開催中のゲーム（ラウンドなら、ラウンドの名前の下に全問を番号付きで順に並べ、1 問ずつ答える）の名前・説明と、クイズなら選択肢（選んで「決定」で答える。答えた後は選び直せず「対応済み」のスタンプを出す）、ドボンなら選択肢（押すたびに選ぶ・外す。遊び方の案内と選んでいる数を出し、1 つ以上選んで「決定」で答える）、多数決なら選択肢（クイズと同じく 1 つ選んで「決定」。票数は出さない）、数値予想なら数の入力欄（「決定」で答える。答え直せない）、投票なら選べる人の一覧（名前・二つ名で絞り込み、選んで「決定」で投票。選び直せない）、合言葉なら入力欄（送るとその場で正解か分かる。回数を決めていれば残りの回数を出し、使い切ると入力欄を消して「はずれ」とスタンプを出す）、抽選なら「参加する」のボタン、結果入力なら名前・説明だけ。答えた（参加した・合言葉に正解した）後は「対応済み」（英語は COMPLETED）のゴム印のようなスタンプを出す。何をしたら何点かは出さない。開催中は他の画面の上部にお知らせ（クイズ・ドボン・多数決・数値予想は「問題が出ています」、投票は「投票受付中」、合言葉は「合言葉を受付中」、抽選は「抽選の参加受付中」、結果入力は「ゲーム開催中」）を出し、ここへ案内する。開催中のラウンドに制限時間があれば、上に残り時間と終了の時刻を出し、時間になったら読み直す（終わったら「時間になったので終わりました」。#380）。終わったら、その下に幹事が入れた答え（文章と画像）を出す（`/api/game/reveals`。#481）。1 問ずつ出すラウンドで答えを出している間（`revealEndsAt` がある間。#482）は、「次の問題まで」の残り時間と終わった問題の答えを出し、時間になったら読み直す。以前の `/quiz` はここへ移す |

- 参加者の画面と管理画面は日本語と英語を切り替えられる（[機能仕様書 1.3](spec.md#13-言語)）。言語は `web/src/i18n.tsx` で扱い、選んだ言語は localStorage（`partally-lang`）に覚える。API の応答は言語によらず同じで、文言は画面で選ぶ（API のエラーは `errorMessage` で言語に合わせた文にする）。

### 7.2 管理者

| パス | 画面 | 内容 |
|---|---|---|
| `/admin/login` | ログイン | パスワード入力（タイトル「partally admin」は、ログイン前の参加者の画面と同じく管理画面の見出しの書体で中央に出す）。続けて間違えて断られている間（`login_locked`）は、あと何分かと、解除の方法（時間をおく・別の回線から試す・GitHub Actions の「Unlock admin login」）を出す |
| `/admin/tokens` | QR 管理 | トークン発行、紐づけ状況、印刷用ページ、参加リンク（`/q/<token>`）のコピー（管理画面だけに出す。コピーできない環境では欄に出して選べるようにする） |
| `/admin/tokens/print` | QR 印刷 | 名刺サイズ（91×55mm）のカード（左半分に設定で登録した画像、右半分に QR と通し番号）を A4 に 10 枚ずつ並べたページ。ブラウザの印刷機能で PDF 化。用紙の余白は、このページだけの名前付きの `@page`（`qr-cards`）で 0 にし、カードの側で空ける（#413） |
| `/admin/users` | ユーザ管理 | 一覧（表示名・ポイント・暗証番号の状態。アップロード数・公開数・選ばれた数・選んだ数・ゲームの点数は「表示」で列ごとに出せ、初めは隠す）、名前／二つ名の編集、紐づけ解除、暗証番号のロック解除・消去 |
| `/admin/result` | 結果発表（Result） | イベントの終了（終了する・取り消す）。終了すると順位の推移を再生し（`RankingRace`。「スキップ」あり）、続けて 1〜5 位（景品と同じ数え方）を景品と一緒に出し、1 位で紙吹雪（`Confetti`）を出す。推移は Ranking・Trend の開始時刻（`rankingFromTime`）から終了した時刻（`endedAt`）までで、`/admin/ranking` の結果を終了した時刻で切って出す（`clipAtEnd`）。開始時刻があるときは景品を添えない（#475）。終了した後に開くと、発表のやり直しと取り消し（#470） |
| `/admin/ranking` | ランキング（Ranking） | 順位・表示名・ポイントと横棒、各行の景品（推移の再生は結果発表へ移した。#470）。順位の付け方と見せ方は [機能仕様書 7](spec.md#7-ランキング推移) |
| `/admin/trend` | ポイントの推移（Trend） | 累計ポイントの推移の折れ線（全員を灰色、選んだ 10 人までを色付き）。表の行にカーソルを合わせた人の線を強調する |
| `/admin/photos` | 検閲・写真管理 | 検閲待ちの承認／却下、公開済みの削除（送っている間は、その写真のボタンを押せなくする） |
| `/admin/games/rounds` | ゲーム（Game）のラウンドの表示 | ラウンドをカードで並べる。右上に開始・終了（1 問ずつ出すラウンドは、次の問題があれば「次の問題へ」、最後の問題を出していれば「終了」。見出しの横に「N 問中 M 問目を出しています」などの進み具合、中のゲームに出題中・回答済（判定した代表チャレンジ。#468）・終了の印）、中に入っているゲームを出す順に（それぞれのプレビュー・編集）、下に削除／下書きに戻す・ここで終了・↑↓（表示しているラウンドの中で動かす）・編集。作成・編集のダイアログで名前と、出し方（まとめて出す／1 問ずつ出す）と、制限時間（分と秒。どちらも空欄なら無し。1 問ずつ出すなら「1 問ごとの制限時間」）と、入れるゲームの追加・外す・並べ替え。制限時間があれば、見出しの横に「制限時間 1 分 30 秒」、開始中は残り時間と終了（1 問ずつ出すラウンドで次の問題があれば、次の問題へ切り替わる）時刻を出し、時間になったら一覧を読み直す（#380）。状態の絞り込みはゲームの表示と同じものを使う。`/admin/games` とはタブで切り替え、開催中のものがある表示のタブに印を付ける |
| `/admin/games` | ゲーム（Game）のゲームの表示 | ゲームの作成（形式をアイコン付きのパネルから選ぶ）、参加者の画面のプレビュー（スマホの大きさの枠に、お知らせとゲームの画面を参加者の画面と同じ部品で出す。答えは試せるが保存しない。点数・正解・合言葉は出さない）・編集・削除（名前・説明と、クイズ・ドボンは選択肢、多数決は選択肢と多数派・少数派の点数、数値予想は順位の範囲と正解の数、投票は順位の範囲と投票した人の点数、合言葉は合言葉と別の正解と答えられる回数と正解した順の範囲、抽選は等の範囲、結果入力は枠の名前・点数・並び）、開催・終了・下書きに戻す、クイズの選択肢ごとの回答数と回答者の一覧、ドボンの人ごとの選んだもの・結果・点数と選択肢ごとの人数（外れは「外れ」）、多数決の選択肢ごとの多数派・少数派・点数・人数と選んだ人、数値予想の回答者の一覧（正解の数があれば近い順に順位・差・点数）、投票の集計（票の多い順に順位・票数・点数・投票した人）、合言葉の正解した人の一覧（正解した順に名前・入れた言葉・時刻・点数）、抽選の参加者と当選者の一覧（終了後は順番どおり）、結果入力の枠ごとに人を選ぶ（名前・二つ名・通し番号で絞り込み、チェックで複数選択、全員を選ぶ・選択を外す）。ゲームは番号（第 N ゲーム）の新しい順に並べ、状態（開催中・下書き・終了）ごとに表示・非表示を選べる（このブラウザに覚える）。初めはラウンドに入っていないゲームだけを出し、「ラウンドに入っているゲームも出す」で全部を出す（このブラウザに覚える）。以前の `/admin/quizzes` はここへ移す。操作は [機能仕様書 6](spec.md#6-ゲーム) |
| `/admin/prizes` | 景品（Prize） | 景品の登録・編集（画像・名前・説明・幹事メモ・数量・渡す順位を「1, 3, 5-10」のように指定）・削除（割り当てが残っている景品だけに絞り込める。#411）と、順位ごとの景品の表（説明・幹事メモも出し、景品ごとに編集できる。#415） |
| `/admin/schedule` | スケジュール（Schedule） | 縦の時間軸のタイムラインで項目を作る・動かす（上下で時刻、左右で列）・長さを変える・編集する・削除する（列ごとにまとめても消せる）、イベントの日付。列ごとに参加者に見せるかの切り替え、参加者の画面のプレビュー（時刻を選んで「いま」を見る）。左端の管理者用の「ラウンド」の列（#388。項目が無くても出し、参加者には出さない）にラウンドの項目を置くと、ブロックにラウンドの名前・状態（進み具合・残り時間）を出し、押すとラウンドの操作のダイアログ（ラウンドの画面のカードと同じ部品 `RoundControls` と確認の文言 `useRoundActions`。ロック中も開ける）を開く（#381）。操作は [機能仕様書 9](spec.md#9-スケジュール) |
| `/admin/settings` | 設定 | 検閲モード（事前承認／即時公開）、ポイント、お気に入りの受付・上限、同じポイントのときの順位（各項目の左の ⋮⋮ をドラッグするか ↑↓ で並べ替え。ドラッグ中は Esc で取り消し）、参加者への公開（ランキング・推移・景品・スケジュール・ゲームの結果）、QR コードのカードの画像（#413）、イベントの終了の様子（終了・取り消しは結果発表の画面への案内。#470）と、ホームでの順位・景品の発表（終了する前でも切り替えられる。「保存」で反映し、終了している間だけ参加者に出る） |
| `/admin/data` | データの移行（Data） | ゲーム・景品・スケジュール・設定のうち選んだものを 1 つの ZIP にエクスポート・インポート（下記）。操作は [機能仕様書 11](spec.md#11-データの移行) |
| `/admin/admins` | 管理者（Admin） | 管理者の登録・一覧・削除・確認メールの再送。メニューはプライマリー管理者にだけ出す（#502） |

**データの移行（エクスポート・インポート）**: API は増やさず、画面（`/admin/data`）でファイルを作る・読む。取り込みは、今の作成と同じ API で 1 件ずつ行う。

- ZIP（`@partally/shared/data-archive`）は `data.json` と `images/NN.jpg`（ゲームの問題・選択肢、景品、QR コードのカードの順に通し番号）を入れる。`data.json` は `{format: "partally-data", version: 1, exportedAt, games?, prizes?, schedule?, settings?}` で、選んだ種類だけを入れる。

| 種類 | `data.json` の中身 | 取り込み |
|---|---|---|
| `games` | `[{format, name, description, image?, choices: [{text, points, image?}], slots: [{name, points}], ranks, correctNumber?, overIsOut?, voterPoints, majorityPoints, minorityPoints, responderPoints, audiencePoints, keyword?, keywordAliases?, keywordMaxAttempts?, round?: {name, position, index, mode?, timeLimitSeconds?}}]`（作成順。`round` は入っていたラウンドの名前・ラウンドの並び・中の順と、1 問ずつ出すなら `mode: "sequential"`、制限時間を決めていれば `timeLimitSeconds`（#380。前の版の `timeLimitMinutes`（分）も読む。作成の決まりに合わなければ無しとして読む）。状態・答え・抽選の順番・枠に選んだ人は入れない） | 下書きとして追加か置き換え（`POST /api/admin/games`。ラウンドに入っていたゲームは、作った後に `POST /api/admin/rounds` でラウンドを作り直す。置き換えは、ラウンドまで作り直してから、押した時点の今のラウンド → ゲームを `DELETE /api/admin/rounds`・`DELETE /api/admin/games` で消す。終了したゲームのポイントも消える。開催中のゲーム・ラウンドがあれば取り込まない） |
| `prizes` | `[{name, description?, adminNote?, quantity, positions, image?}]`（作成順。`image` は ZIP の中のパス） | 追加か置き換え（`POST`・`DELETE /api/admin/prizes`） |
| `schedule` | `{date?, items: [{title, detail, startMinute, durationMinutes, column?, hidden?, color?}], roundItems?: [{startMinute, durationMinutes, detail, color?, round: {name, position}}]}`（`hidden` は見せない項目だけ `true`、`color` は色を選んだ項目だけ）（開始時刻の早い順）。`roundItems` はラウンドの列の項目で、ラウンドを名前と並び（`games` の `round.position` と同じ数え方）で表す（#418。この一覧を持つ前のファイルには無い。`items` が空でも、`roundItems` があれば読む）。`roundId` は書き出さず、ファイルにあっても読まない（ラウンドの ID は環境ごとに違い、ゲームの取り込みでも新しい ID で作り直すため。#381・#388） | 追加か置き換え（`POST`・`DELETE /api/admin/schedule`）。項目は今の列の右に、ファイルの列の並びのまま（列の小さい順に）作る。`roundItems` のつなぎ方・取り込まないものは `web/src/pages/admin/data/scheduleRounds.ts` の `planRoundItems()` で決め、最後に `roundId` を付けて作る（置き換えなら、今のラウンドの項目を先に消す。一覧の索引は結果整合で、消した項目と重なるとして 409 になることがあるので、間を空けて送り直す。#418）。日付は選んだときだけ設定に入れる |
| `settings` | 設定（`scheduleDate` を除く）と `qrImage`（QR コードのカードの画像の ZIP の中のパス。登録していなければ `null`、この項目を持つ前のファイルには無い。#413） | 今の設定に重ねて `PUT /api/admin/settings`（イベントの日付は今のまま）。`qrImage` があれば `PUT /api/admin/settings/qr-image`（`null` なら外す。無ければ今のまま） |

- 以前の形式（景品の ZIP `prizes.json`（`partally-prizes`）、ゲームの ZIP `games.json`（`partally-games`）、スケジュールの JSON（`partally-schedule`））も読む。それぞれの中身は `data.json` の同じ種類と同じ形。
- ZIP のライブラリ fflate は、Data の画面で使うときだけ読み込む。ZIP の読み書き（大きさの確かめ、一覧の JSON の探し方）は `packages/shared/src/archive.ts`、種類ごとの書き方・確かめ方は `prize-archive.ts`・`game-archive.ts`・`schedule-file.ts` にある。
- 画像は今の配信 URL から取る（JPEG は圧縮し直さない）。取り込むときは、作成と同じ流れ（画像を端末で縮小・JPEG にしてから `image-upload` → 署名付き POST → `POST /api/admin/prizes`・`POST /api/admin/games`）で 1 件ずつ作る。
- 取り込みはゲーム → 景品 → スケジュール → 設定の順。置き換えのときは、その種類をすべて取り込めてから（スケジュールのラウンドの項目だけは先に。#418）今のものを削除する（ほかの画面で先に消されていたもの（404）は消えているとみなして続ける）。途中で止まったときは、どこで止まったかを出す。
- 大きさは、ファイルを読む前（50MB）と、展開するとき（1 ファイル 20MB・合計 200MB）に確かめる。件数には上限を設けない（アプリでは件数を限っていないので、書き出したものをそのまま取り込めるように。取り込みは 1 件ずつ API を呼ぶので、件数が多いと時間がかかるだけ。#279）。一覧の JSON は ZIP のいちばん上か 1 つ下のフォルダから探し、macOS の付属ファイルは読まない。各件は作成と同じ決まり（`prizeRequestSchema`・`gameRequestSchema`・`scheduleItemRequestSchema`・`updateSettingsRequestSchema`）で確かめ、1 件でも合わなければ何も取り込まない。
- 画面は `web/src/pages/admin/AdminData.tsx` と `web/src/pages/admin/data/`（種類ごとの書き出し・取り込み・中身の一覧と、取り込みの画面）。

---

## 8. 非機能

### 8.1 コスト（80 名・1 イベント）

ブラウザ側圧縮（本体 500KB + サムネ 50KB）と CloudFront 配信を前提とした概算。

| シナリオ | 枚数 | 保存 | 配信 | 月額目安 |
|---|---|---|---|---|
| 少なめ（5 枚/人） | 400 | 0.2GB | 3GB | ほぼ 0 円 |
| 普通（20 枚/人） | 1,600 | 0.9GB | 40GB | 15 円前後 |
| 多め（50 枚/人） | 4,000 | 2.2GB | 100GB | 20 円前後 |

- ラウンドの見張り（Step Functions）は、状態が移った回数で課金される（待っている時間にはかからない）。1 問につき約 3 回なので、1 イベント 100 問で約 300 回。無料枠は毎月 4,000 回（アカウント単位。期限なし）。
- CloudFront の無料枠（1TB/月）・Lambda / DynamoDB の無料枠はアカウント単位。既存アカウントで他システムが使用している場合は超過分が課金される（普通シナリオで数百円程度）。
- 管理者のメールのログイン（Cognito・SES。#502）は、管理者が数人なら、ほぼ 0 円の見込み（Cognito の無料枠は月 10,000 人、SES は 1,000 通で約 0.1 ドル。料金は変わることがある）。
- 独自ドメインを使う場合は Route 53 ホストゾーン $0.5/月。
- AWS Budgets で月 $5 超過時に通知するアラートを設定する。

### 8.2 応答のヘッダ（セキュリティ）

CloudFront の応答ヘッダーのポリシー（`infra/lib/partally-stack.ts` の `SecurityHeaders`）で、画面・API・写真・景品の画像のすべての応答に次を付ける（オリジンが付けた値より優先する）。

| ヘッダ | 値 | ねらい |
|---|---|---|
| `Strict-Transport-Security` | `max-age=31536000` | 以後は HTTPS だけで開かせる |
| `X-Content-Type-Options` | `nosniff` | 写真などを、送った Content-Type 以外（HTML・スクリプト）として扱わせない |
| `X-Frame-Options` | `DENY` | ほかのサイトの枠（iframe）に入れさせない（クリックジャッキング対策） |
| `Referrer-Policy` | `same-origin` | ほかのサイトへ URL を送らない（参加リンク `/q/<トークン>` の URL にトークンが入るため） |
| `Content-Security-Policy` | 下の「読み込み元を絞る CSP」 | 許していないところからのスクリプト・画像などの読み込みと通信を、ブラウザに止めさせる（万一 XSS があったときの被害を小さくする） |

読み込み元を絞る CSP（`infra/lib/csp.ts` の `contentSecurityPolicy()`）:

- `default-src 'self'`。スタイル・フォントも自分のサイトだけ。
- `script-src 'self' 'unsafe-eval'` と `worker-src 'self' blob:`（と `child-src 'self' blob:`）：HEIC の変換（heic2any）が `blob:` の URL から Worker を作り、その中で `new Function` を使うため。`'unsafe-eval'` が無いと HEIC の写真を送れない（ローカルで確かめた）。インラインのスクリプトとほかのサイトのスクリプトは許さない。`child-src` は、`worker-src` を知らない古い Safari（iOS 15.4 以前）が Worker の許可を `child-src` で決めるため（古い Safari では確かめていない）。
- `img-src 'self' data: blob:`：端末で縮小した写真や QR の画像のため。
- `connect-src 'self' https://*.s3.<リージョン>.amazonaws.com https://s3.<リージョン>.amazonaws.com`：写真・景品の画像の署名付き POST の送り先。バケット名は書かない。
- `object-src 'none'`・`base-uri 'self'`・`form-action 'self'`・`frame-ancestors 'none'`。
- `report-uri /api/csp-report`：違反を API に報告させる。API は、違反した項目、読み込もうとしたもののオリジンか種類（`inline`・`eval`・`data` など）、ページとスクリプトのパスだけを、CloudWatch Logs（`ApiLogs`）に `{"cspViolation": …}` で残す。参加リンクのトークン（`/q/<トークン>`）とクエリは伏せる。報告は `application/csp-report` で届くので、「更新は JSON だけ」の確かめより前に受ける（状態は変えない）。

初めは Report-Only（報告だけ）で付けて試した。強制に移す前の確かめは、本番のログを見る代わりに E2E（`e2e/tests/csp.spec.ts`）で行った。同じ値を効かせて、参加者・幹事の主な流れを Chromium と WebKit（iPhone の Safari と同じエンジン）で通し、違反が出ないことを確かめた（#227）。E2E では、アプリ内ブラウザ（LINE など）やブラウザの拡張機能による違反は確かめられない。本番のログ（`{"cspViolation": …}`）は見られるときに見て、画面が動かなくなる違反が出ていたら、報告だけに戻してデプロイする（運用でカバーする）。戻すときは次のようにする。

- `partally-stack.ts` で、読み込み元を絞る CSP を `customHeadersBehavior` の `Content-Security-Policy-Report-Only` に移す
- `Content-Security-Policy` には、画面の動きに関わらない項目（`frame-ancestors 'none'; base-uri 'self'; object-src 'none'; form-action 'self'`）を残す（クリックジャッキングなどの対策まで報告だけにしない）
- `infra/test/partally-stack.test.ts` の CSP のテスト（強制で付き、Report-Only が無いことを確かめている）も合わせて直す

### 8.3 運用・その他

- すべてのリソースに `Project=partally` タグを付与し、コストを分離する。
- 事前に数名でリハーサルし、会場の通信状況を確認する。QR は予備を印刷しておく。
- API Gateway のステージ全体にスロットリング（200 rps / バースト 400）を設定する。参加者 100 人なら、開催中のゲームの確認（5 秒ごと）だけで 20 rps、ゲームで全員がほぼ同時に答えると数秒のうちに 100 件近く重なるため、余裕を見た値にしている。料金は呼び出し回数で決まるので、上限の高さで料金は変わらない。
- **ホームでの発表の負荷**（#435）: 順位の計算は全員の写真・お気に入り・ゲームの答えを読むので重い（develop の参加者 294 人・ゲーム 227 件で 1.1〜1.8 秒）。発表に気づいた参加者の画面が数秒のうちに続けて取りに来るため、画面の側で 0〜5 秒ばらつかせ、API の側で計算した順位を 10 秒使い回す。計算 1.3 秒とした見積もりでは、100 人で計算が 100 回から 9 回、同時に動く Lambda が 29 から 9 に減る（順位の取得だけの見積もり。先に全員が取り直す `/api/me` の分は含まない。実際に 100 人で同時に開いた状態では測っていない）。
  - 結果発表の演出（#460）では、順位に続けて推移（`/api/me/standing/race`）を取りに来る。推移も順位と同じ計算の結果から作るので、計算の回数は増えない。応答は全員分の推移で大きい（develop の 70 人で、管理画面のランキングが約 136 KB、gzip で約 18 KB）。
  - 使い回すのは順位だけで、設定・終了の時刻・景品は毎回読む（発表のオン・オフと終了の取り消しはすぐ効く）。計算の後に登録した人が来たとき、管理画面の API で何かを変えたときは計算し直す。ただし使い回しは Lambda ごとなので、紐づけの解除や対象外の変更の後、ほかの Lambda は最長 10 秒、前の順位を返すことがある。これは API の応答の話で、画面は終了の時刻と発表のオン・オフが変わったときだけ取り直すため、すでに順位が出ている画面は、読み込み直すまで前の順位・景品のまま。
- **本番データの初期化**: GitHub Actions の Reset ワークフロー（手動実行。環境を選び、その Environment（`develop` / `production`）で動く。確認欄は develop なら `初期化`、本番なら `本番を初期化`）から初期化 Lambda（`partally-reset`）を呼び、テーブルの全アイテム（景品を含む）と写真バケットの全オブジェクト（景品・ゲームの画像を含む）を消して `/photos/*`・`/prizes/*` を無効化する。管理画面からは実行できない（管理者パスワードを知っているだけでは消せないようにするため）。Lambda も決まった合言葉付きの呼び出しでなければ何もしない。手順は [初期設定・デプロイ手順](setup.md#本番データの初期化)。

---

## 9. 今後の拡張

- **クイズの拡張**: 正解のアプリ上での発表、制限時間。
- **自前カメラ UI**: `getUserMedia` でフレーム・スタンプ合成撮影。
- **写真の保存期間**: S3 ライフサイクルルールで自動削除。
- **会場スクリーン表示**: 公開写真のスライドショー、ランキング表示。

---

## 10. リポジトリ構成

npm workspaces によるモノレポ。各ディレクトリの内容は [開発ガイド](development.md#リポジトリ構成) を参照。

```
partally/
├── docs/            設計書・手順書・ガイド
├── infra/           AWS CDK（TypeScript）
├── api/             Lambda（api / photo-ingest / round-timer / reset）
├── web/             SPA（Vite + React）
└── packages/
    └── shared/      型定義・入力検証（zod）・二つ名単語リスト・ゲームの決まり（game-rules: 順位付け・集計・終了の条件など）・景品の順位の計算・データの移行の ZIP（エクスポート・インポート）
```

---

## 11. 未決事項

[機能仕様書の「決まっていないこと」](spec.md#132-決まっていないこと) を参照。
