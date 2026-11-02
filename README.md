# eddi エッヂ・リーダー

エッヂのスレッドを検索・閲覧する、MCP対応のWebサイトです。
ブラウザーと外部AIから同じ取得・検索機能を利用できます。Discord Botもこのリポジトリで管理し、通知と検索用タイトルの収集を担います。

## 利用する

| 利用方法 | 操作 |
|---|---|
| [Webサイト](https://eddi-web.shika.workers.dev) | スレッドURLを入力するか、タイトルで検索する |
| [MCP接続先](https://eddi-web.shika.workers.dev/mcp) | Streamable HTTP対応のAIクライアントに登録する。認証は不要 |
| [Discord Bot](apps/discord-bot/README.md#discord-botを追加する) | キーワードに一致する新着スレッドをDiscordで受け取る |

Webでは反応が多いレス、画像、その他のURLを抽出できます。「関連スレッドも読む」を有効にすると、本文のリンクをたどってまとめて取得します。
MCPも1回の呼出しで取得・解析・集計を完了し、結果を返します。結果が大きい場合はページ送りに対応します。
対応URL・検索範囲・取得上限・APIの仕様は [Web・MCPの説明](apps/web/README.md) を参照してください。

## リポジトリの構成

npm workspacesでWeb・MCP、Discord Bot、共通処理を管理します。Web・MCPとBotは別のCloudflare Workerとして配備します。

| 配置 | 役割 |
|---|---|
| [apps/web](apps/web/README.md) | Web画面、JSON API、MCP。Durable Objectsで取得・解析と結果の一時保存を実行 |
| [apps/discord-bot](apps/discord-bot/README.md) | Discord通知と定期巡回。共有D1へ検索用タイトルを保存 |
| `packages/eddi` | URL正規化、DAT解析、反応数集計、タイトル検索の共通コード |
| [Docs](Docs/要件整理.md) | 要件・設計根拠と検証記録 |

共有D1のスキーマは `migrations/` にあります。旧版の一時保存用D1は新規保存を止め、残存データの削除用に `apps/web/migrations-jobs/` を維持しています。

## 開発

Node.js 22.13以上を使い、リポジトリ直下で実行します。

```sh
npm ci
npm run db:local
npm run dev:web
```

[http://localhost:8788](http://localhost:8788) を開きます。ローカルのD1・Durable Objectsのデータは `trash/state/` に保存します。
Botのローカル起動は `npm run dev` です。Bot用シークレットの準備は [Botのセットアップ](apps/discord-bot/README.md#セットアップ) を参照してください。

検証には次のコマンドを使います。

```sh
npm run typecheck
npm test
npm run build
```

`build` は両Workerのdry-runで、アップロードしません。出力先は `trash/build/` です。
`npm run types` はWrangler設定からバインディングの型を再生成します。
テストは通信をモックし、Discordへの送信と本番DBへの書込みを行いません。

## 変更とデプロイ

CIは両Workerの型チェック・テスト・ビルドを実行します。mainへの関連ファイルのpushではBotを自動更新し、PRでは検証だけを行います。
Web・MCPは `npm run deploy:web` で配備します。Botの手動配備は `npm run deploy:bot` です。既存の `npm run deploy` もBotを配備します。
対象アカウント、D1・Durable Objectsの設定、配備権限と確認手順は [Web・MCPの運用手順](apps/web/README.md#本番の更新) を参照してください。

作業の引継ぎと未完了事項は [プロジェクト状況](プロジェクト状況.md) に記録します。
ソースコードのライセンスは [MIT](LICENSE) です。掲示板の投稿・外部画像には適用されません。
