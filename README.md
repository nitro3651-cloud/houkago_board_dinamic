# 放課後ボード（動的Webアプリ版）

Node.js + Express を使った掲示板です。Azure App ServiceでWebサーバーを実行し、投稿をAzure Table Storage、画像をAzure Blob Storageに保存します。ブラウザのlocalStorageには投稿を保存しません。

## 機能
- ニックネーム・タイトル・本文を投稿
- JPEG / PNG / WebP / GIF画像を添付（4MBまで）
- Azure Table Storageに投稿データを保存
- Azure Blob Storageに画像を保存（非公開コンテナー）
- 画像はアプリの `/media/...` ルート経由で配信
- 投稿一覧をAPIから取得
- 入力値のHTMLエスケープ、画像形式シグネチャ確認、投稿レート制限

## 1. Azure Storageを作成
1. Azure Portalで「ストレージ アカウント」を作成します。
2. 「セキュリティ + ネットワーク」などの設定で、Blobの匿名パブリックアクセスを許可しないでください。
3. ストレージアカウントの「アクセスキー」から接続文字列をコピーします。接続文字列は公開しないでください。
4. このアプリは起動時に `board-images` コンテナーと `BoardPosts` テーブルを作成します（存在する場合は再利用）。

## 2. Azure App Serviceを作成
1. Azure Portalで「App Service」→「作成」を選びます。
2. 公開は「コード」、ランタイムスタックは「Node.js 22 LTS」、OSはLinuxを選びます。
3. リージョンは利用可能なものを選択します。サブスクリプションで許可されているリージョンを選んでください。
4. App Serviceを作成します。
5. App Serviceの「設定」→「環境変数」（または「構成」→「アプリケーション設定」）で次を設定し、保存します。

| 名前 | 値 |
|---|---|
| `STORAGE_CONNECTION_STRING` | Storage Accountの接続文字列 |
| `BLOB_CONTAINER` | `board-images` |
| `TABLE_NAME` | `BoardPosts` |
| `SCM_DO_BUILD_DURING_DEPLOYMENT` | `true` |

`STORAGE_CONNECTION_STRING` はGitHubのコードやREADMEに書かず、Azureの環境変数だけに設定してください。

## 3. GitHubへアップロード
1. このZIPを展開します。
2. 展開したファイル・フォルダーを、動的版用のGitHubリポジトリにアップロードします。
3. 既存のStatic Web Apps用リポジトリを置き換える場合は、先にバックアップを取ってください。Static Web Apps用の古いworkflowは、このApp Service版では使用しません。
4. GitHubのリポジトリで「Settings」→「Secrets and variables」→「Actions」→「New repository secret」を選び、次の2つを登録します。

| Secret名 | 値 |
|---|---|
| `AZURE_WEBAPP_NAME` | 作成したApp Serviceの名前 |
| `AZURE_WEBAPP_PUBLISH_PROFILE` | App Serviceの「概要」または「デプロイ センター」から取得した発行プロファイルのXML全文 |

発行プロファイルはパスワード相当です。公開しないでください。

## 4. GitHub Actionsでデプロイ
1. GitHubの「Actions」タブを開きます。
2. `Build and deploy Houkago Board to Azure App Service` が実行されることを確認します。
3. 成功したらApp Serviceの既定ドメインを開きます。
4. `/api/health` を開き、`{"ok":true}` が返ることを確認します。

以後、`main` ブランチに変更をpushすると自動デプロイされます。

## ローカル実行
Node.js 20以上をインストールした環境で、プロジェクトフォルダー内から実行します。

```bash
npm install
```

環境変数 `STORAGE_CONNECTION_STRING` を設定した後、次を実行します。

```bash
npm start
```

ブラウザで `http://localhost:8080` を開きます。

## 注意
- このサンプルはニックネーム投稿で、ユーザー認証や投稿削除機能はありません。学校などで一般公開する前に、ログイン、投稿削除・通報、管理者機能、利用規約・個人情報への配慮を追加してください。
- APIは投稿を1分あたりIPごとに10回までに制限します。学校の共用ネットワークでは複数人が同じIPを共有するため、必要に応じて値を調整してください。
- 画像は4MBまで、JPEG/PNG/WebP/GIFのみです。
- Azureの料金はApp Serviceプラン、Storageの容量・操作量に応じて発生する場合があります。作成時に料金を確認してください。
