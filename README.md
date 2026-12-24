# kancolle-notify

ブラウザ上の艦これ通信を**受動観測のみ**で監視し、遠征・入渠・建造・泊地修理・疲労回復・手動予約の終了予定を Cloudflare Workers 経由でデスクトップ OS 通知・Discord・Telegram へ配信する通知システムです。

## 主な機能

- **終了予定の自動検知・通知**
  - 遠征・入渠・建造・泊地修理・疲労回復（母港給糧）および手動タイマー予約に対応
- **FDI（進発安全機構）**
  - 危険状態を検知し、ゲーム画面上へオーバーレイ警告を表示
- **デスクトップ常駐 & 管理 GUI**
  - Windows / Linux の OS ネイティブ通知、カスタム音声・アイコン設定、OS 自動起動に対応
  - ブラウザ上で動作する管理 GUI（`kancolle-gui` 経由でローカルサーバーを開く構成）
- **外部通知連携**
  - Discord Webhook 通知
  - Telegram Bot 通知および Webhook コマンド
- **オールインワン・セットアップ**
  - 単一バイナリ（`kancolle-setup`）から Cloudflare Workers のデプロイとローカル一括配置を実行可能
  - 招待コードによる複数デバイス連携

## アーキテクチャ & リポジトリ構成

```text
Browser Extension ──▶ Cloudflare Workers (Durable Objects) ──┬──▶ Desktop Daemon (OS通知 / 管理GUI)
                                                             ├──▶ Discord Webhook
                                                             └──▶ Telegram Bot
```

- `apps/extension` — WXT + React 製のブラウザ拡張機能（通信の受動観測・FDI オーバーレイ・ポップアップ/オプション UI）
- `apps/server` — Cloudflare Workers + Hono + Durable Objects 製のバックエンドサーバー
- `apps/desktop-ui` — `kancolle-daemon` に埋め込まれる管理 GUI（React + Vite）
- `apps/setup-ui` — `kancolle-setup` に埋め込まれるセットアップ UI（React + Vite）
- `packages/contract` — TypeScript 側の共通契約・スキーマ定義（`valibot`）
- `crates/daemon` — 常駐デーモン `kancolle-daemon`（Rust / Tokio / Axum）
- `crates/gui-launcher` — 管理 GUI ランチャー `kancolle-gui`
- `crates/setup` — オールインワンインストーラー `kancolle-setup`
- `crates/protocol` — Rust 側の共通プロトコル・設定型定義
- `scripts/` — ビルド補助スクリプト（HTML インライン化・サーバーハッシュ算出）

## 差分同期と更新時の注意

ゲーム開始時に通知サーバーから現在の予約を一度取得します。その後は通常プレイで確認した枠を比較し、変更分だけ送信します。別端末の更新と競合した場合、古い更新を破棄し、該当する枠の次の観測を待ちます。拡張未導入の環境で変更した予約は、次の観測まで以前の予定で通知されることがあります。

通知設定と手動予約はサーバーで管理します。拡張は通常の同期応答で変更を受け取り、Desktop は WebSocket で差分を受け取ります。通知成功履歴は保存しません。重複防止のため、現在のイベントの配信先別状態は保持します。

クラウドの HTTP と WebSocket の通信契約はともに v2 です。サーバー、拡張、Desktop、セットアップを同じ版に揃えてください。通知サーバーの接続先は HTTPS の `*.workers.dev` と開発用 HTTP の `localhost`・`127.0.0.1` に限定しています。

更新時は既存の Durable Object と端末設定を維持します。旧履歴や旧同期番号のテーブルは参照せず、自動削除もしません。切り替え前に有効な予約と通知先を控え、切り替え後に同じ予約・設定と端末接続を確認してください。旧版への切り戻しでは新しい配信状態を扱えないため、旧プログラムだけを戻して稼働させないでください。

## 導入方法（GitHub Releases）

1. GitHub Releases から環境に合わせたセットアップバイナリをダウンロードして実行します。
   - Windows: `kancolle-setup-windows-x64.exe`
   - Linux: `kancolle-setup-linux-x64`
2. ブラウザでセットアップ UI が開くので、案内に従って Cloudflare Workers のデプロイとローカル展開を行います。
3. 展開先フォルダ内の `extension/` をブラウザの拡張機能管理画面（デベロッパーモードを有効化し「パッケージ化されていない拡張機能を読み込む」）から読み込みます。

## 開発

### 前提環境

- Node.js 22+
- pnpm
- Rust (`cargo`)

### 依存関係のインストール・型チェック

```powershell
pnpm install
pnpm typecheck
```

## 安全性（ゼロ・トラフィック原則）

本システムは艦これのゲームサーバー（API・公式サーバー）へ能動的なリクエストを一切送信しません。ブラウザ上で通常発生する通信の受動観測のみを起点として動作します。

## ライセンス

[MIT License](./LICENSE)
