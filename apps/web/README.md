# eddi Web・MCP

Web画面、JSON API、外部AI向けMCPを1つのWorkerで提供する。取得・解析は取得ごとのDurable Objectで実行し、1回の呼出しで完了した結果を返す。サイト内でAI推論は行わない。
開発コマンドは [ルートREADME](../../README.md#開発)、要件と公開条件は [要件整理](../../Docs/要件整理.md) を参照。

公開URLとMCPの接続先は [リポジトリの利用案内](../../README.md#利用する) を参照。Discord通知と検索用タイトルの定期収集は [Bot](../discord-bot/README.md) が担当する。

## 抽出・検索

人気・画像・その他URLの選択条件はOR。未選択なら全レスを返す。
反応数は同一スレッド内の直接参照元レス数で、同じレスからの重複参照をまとめる。
本文は文字列として表示し、HTMLを実行しない。画像の保存・変換は行わず、外部のHTTPS画像を遅延読込みする。
サムネイルは1レス12枚まで。HTTP画像や未表示分もURLを返す。拡張子のない画像を判定するための追加通信は行わない。

| 項目 | 初期値・上限 | 設定場所 |
|---|---|---|
| 人気の最低反応数 | 3件。画面・APIで変更可能 | `src/schemas.ts`、画面フォーム |
| 結果件数 | API・MCPは指定がなければ応答サイズ上限まで。Webは1操作20件を要求 | `src/extraction.ts`、画面 |
| 応答サイズ | MCPのテキスト・構造化データ・メタデータ込み300KiB | `src/response-budget.ts` |
| 一時保存・頻度制限 | 取得結果は開始から10分。IPごと新規取得・検索30回/分、ページ送りを含む全体1,500回/分 | `wrangler.jsonc`、`src/job-store.ts` |
| 保存済みタイトル | 90日・100万件まで。上限到達時は古い順に削除 | `packages/eddi/src/archive.ts` |

ページ送りとレス詳細は一時保存した取得結果を使う。元スレッドの更新は混ぜず、抽出条件が変わった場合や一時保存が失われた場合は先頭から読み直す。

現在のタイトル検索は `subject.txt`、保存済み検索はD1を使う。保存は既存Botの巡回で行い、Webからは追加しない。
3文字以上はFTS5 trigram、1〜2文字は新しい500件ずつを検索する。空の結果でも `nextCursor` があれば続きがある。
保存情報はタイトル・ID・作成時刻・初回確認時刻のみ。本文の永続アーカイブは作らない。

## 関連取得

「関連スレッドも読む」は取得した本文に含まれる別スレッドのURLをたどる機能。タイトルの類似検索や次スレッドの推測は行わない。
初期状態はOFF。WebではURL欄の直下で切り替え、初回は「レスを表示」で実行する。
同じURLの抽出結果を表示中なら、切替時に現在の条件で先頭から再取得する。入力URLを変更した場合は自動実行しない。

### 対象と順番

エッヂ（liveedge）の閲覧URLと、それに対応するKyodemoのURLを対象にする。本文はエッヂのDAT・過去ログから取得する。
本文のURL文字列とHTMLのhrefを読み取り、同じスレッドIDをまとめる。URL末尾のレス番号指定は取得範囲を限定しない。
`>>123` は同一スレッド内の参照なので、別スレッド取得の対象にはならない。外部記事や画像のリンク先ページも探索しない。

起点の全レスからリンクを探し、見つけた順に待ち行列へ追加して1件ずつ取得する。取得先でも同じ処理を繰り返す幅優先の探索。
リンク探索は人気・画像・URLの抽出条件より先に行うため、画面に表示されないレスにあるリンクも対象になる。
たとえばAにB・Cへのリンクがあり、BにDへのリンクがあれば、取得順はA→B→C→D。上限に達した時点で停止する。
起点へ戻るリンク、同じURLの再登場、複数の表記で示された同じIDは再取得しない。失敗したIDも一連の取得中には再試行しない。

### 停止条件と部分結果

| 制限 | 現在値 | 数え方 |
|---|---|---|
| 取得成功スレッド数 | 起点を含め最大30件 | 再帰の深さではなく、取得できたスレッド数で数える |
| DATサイズ | 1スレッド512KiB、合計15MiB | 取得した元DATを合算。1行は16,384文字まで |
| 外部通信と時間 | 1スレッド最大4回・10秒、全体45回 | 転送も合算。無料枠の外部通信上限に達する前に停止する |
| 探索候補 | 起点を含む最大200 ID | 超過候補を省略し、`discoveredTruncated: true` を返す |

件数・サイズは `wrangler.jsonc`、分割単位・候補数は `src/extraction.ts` で制御する。
内部では最大100レス・16,384文字ずつ解析するが、利用側の再呼出しは不要。サーバー側で探索・集計を完了し、全体順位を確定して返す。
処理開始から45秒を超えたら中止する。進行中の外部取得は最長10秒で打ち切るため、Web側は65秒まで応答を待つ。
起点の取得失敗は全体をエラーにする。関連先の404・サイズ超過・時間切れ・解析失敗は記録し、残りの候補を取得する。
一時保存の失敗、通信エラー、期限切れでは取得を中止する。Webの再試行は最初からやり直し、自動リトライや途中再開は行わない。

上限や失敗があれば `partial: true` と未取得URL・理由の `skipped` を返す。本文の解析警告や候補の省略も部分結果として扱う。
Webでは取得済みの件数、関連スレッドへのリンク、部分結果の注意と未取得理由を表示する。
「続きを表示」は取得済み範囲のレスのページ送りであり、未取得スレッドの探索を再開する操作ではない。

### 抽出結果のまとめ方

取得した各スレッドに同じ抽出条件を適用し、結果をまとめる。反応数はスレッドごとに数え、別スレッドからのリンクでは増えない。
「反応が多い順」は反応数の降順、同数ならスレッドの取得順・レス番号順。「レス番号順」は取得順にスレッドを並べ、その中を番号順にする。
Web・REST・MCPは同じ処理を使う。呼び出されたときだけ取得し、D1のタイトル収集や保存範囲は変更しない。
実行基盤の制約は末尾の「運用上の制約」を参照。

## API・MCP

RESTは `Content-Type: application/json` のPOST。詳細な入力型・既定値は `src/schemas.ts` に集約する。

| REST | MCPツール | 主な入力 |
|---|---|---|
| `/api/extract` | `extract_thread` | `url`, `filters`, `minReactions`, `related`, `sort`, `offset`, `limit`, `snapshot` |
| `/api/post` | `get_post` | `url`, `number`, `snapshot` |
| `/api/search` | `search_threads` | `keyword`, `scope` (`current` / `archive`), `before` |

MCPは認証なしのStreamable HTTP・JSON応答。公式TypeScript SDKのClientで本番への接続・3ツールの実行を検証済み。
MCPセッション自体は保存せず、常時接続SSEと旧HTTP+SSE方式は提供しない。
ブラウザーのOriginは同一オリジンのみ許可する。Originを付けない外部MCPクライアントは利用できる。
投稿本文・タイトル・URLは外部データとして扱い、そこに書かれた命令をAIへの指示として扱わない。

`filters` は `popular` / `images` / `links`。Web APIとMCPは次の共通ルールで取得する。

1. `extract_thread` または `get_post` を1回呼ぶ。サーバー側で取得・解析・集計を完了し、`status: "complete"` と結果を返す。処理途中の `cursor` は返さない。
2. 抽出の `nextOffset` がある場合だけ、同じ条件・`snapshot` と `offset: nextOffset` で残りの結果を読む。件数指定または応答サイズ上限によるページ送りであり、解析を進める操作ではない。
3. レス詳細は `snapshot` を `get_post` に渡すと同じ取得時点を参照する。省略時も1回の呼出しで取得から完了する。
4. エラー時は `snapshot` を外し、`offset: 0` からやり直す。旧版の `cursor`・`snapshot` は利用できない。

取得結果は `ExtractionSession` のSQLiteに保存し、開始から10分で参照できなくなる。ページ送りとレス詳細は同じObjectへ接続する。
保存完了後に応答し、再起動後もSQLiteから取得結果を復元する。期限に設定したalarmでObject内の保存データを削除する。
Webを閉じた場合や接続が切れた場合に、バックグラウンドで処理を完走させる仕組みはない。
保存先の障害は `storage_unavailable`、データの欠落は `session_missing`、保存済み期限の超過は `session_expired` として区別する。

タイトルの長期保存先はD1 `eddi-titles`。旧版のD1 `eddi-jobs` には新規保存せず、5分間隔・最大10,000行の定期削除で残った期限切れデータを処理する。

レスには本文・投稿情報・画像/その他URL・参照先/返信元番号・反応数・出典を含める。
MCPは `structuredContent` とテキストJSONを返し、処理失敗は `isError: true` で通知する。

## 本番の更新

タイトル保存用と旧版の一時保存用D1はマイグレーション済み。Durable ObjectのSQLiteクラスは `wrangler.jsonc` のmigrationで作成する。
このリポジトリのローカル認証はWranglerプロファイル `eddi`。以下はリポジトリ直下から実行する。

1. `npx wrangler whoami` で両アプリの `wrangler.jsonc` の `account_id` と対象アカウントが一致することを確認する。
2. スキーマ変更時は `npx wrangler d1 migrations apply <DB名> --remote --config apps/web/wrangler.jsonc` で未適用分を反映する。タイトルは `eddi-titles`、旧版の一時保存データは `eddi-jobs` が対象。現在の取得結果はDurable ObjectsのSQLiteに保存する。
3. `npm test`・`npm run typecheck`・`npm run build` の成功後、`npm run deploy:bot` と `npm run deploy:web` で配備する。
4. D1の `archive_state` とWorkerログで次回巡回の成功を確認し、本番Web・MCPから検索と抽出を確認する。

CIの実行条件と配備対象は [ルートREADME](../../README.md#変更とデプロイ) を参照。
既存KV・Discordシークレットは継続利用する。KVに進捗がない場合だけ初回の既存スレッド通知を省略し、既存Botは通知進捗を引き継ぐ。
Wranglerを直接実行すると仮ID検査を通らないため、デプロイには上記npmスクリプトを使う。
Webの互換日付は固定済みworkerdの対応日付に合わせている。依存更新時は両Workerを検証する。

### 配備用トークン

GitHub Actionsでは `CLOUDFLARE_API_TOKEN` と `CLOUDFLARE_ACCOUNT_ID` をRepository Secretsに設定する。
既存トークンは対象アカウントのWorkersスクリプト編集・D1編集と、認証に必要なアカウント情報等の読取り権限を持つ。アカウントの対象範囲を広げずに運用する。
必要な権限を変更するときは [Workersの権限](https://developers.cloudflare.com/workers/authorization/workers/) と [APIトークンの権限一覧](https://developers.cloudflare.com/fundamentals/api/reference/permissions/) を確認する。
ローカルのWrangler認証とCIトークンは別に管理する。トークン値やDiscordシークレットをソースコードへ記載しない。

## 運用上の制約

HTTP受付を担当するWorkerはリクエスト制限とObjectへの転送を担当し、無料枠のCPU上限は10ms。MCPの初期化・解析・集計はDurable Objectで実行し、既定のCPU上限は30秒。
SQLite版Durable Objectsは無料プランでも利用できる。リクエスト数と実行時間には日次枠があり、保存容量にも上限がある。料金プランは変更していない。
[Durable Objectsの制限](https://developers.cloudflare.com/durable-objects/platform/limits/)、[料金](https://developers.cloudflare.com/durable-objects/platform/pricing/)

頻度制限はIP・Cloudflare拠点ごとの近似制御であり、アカウント全体の日次枠を保護する仕組みではない。
実測と未確認事項は [レビュー](../../Docs/Web・MCPレビュー.md#本番での計測) を参照。既存Botと合わせてD1・Durable Objectsの使用量を監視する。
