# システム構成

MCCB Manager は、Raspberry Pi 上で常時稼働する単一拠点向け Web アプリです。React/Vite の画面、Express API、Node.js 組み込み SQLite による永続化を 1 台に集約し、Pi 本体の kiosk、PC、タブレットから同じ画面を利用します。

この文書では、アプリケーション、API、DB、同期処理の構成をまとめます。Raspberry Pi、ディスプレイ、プリンター、LAN の物理構成は [ハードウェア構成](hardware-architecture.md)、OA LAN と現場 LAN の実機設定は [Raspberry Pi OA LAN 接続設定案](raspberry-pi-oalan-settings.md) を参照してください。

## 標準システム構成

```mermaid
flowchart LR
  subgraph Clients[利用端末]
    Kiosk[Raspberry Pi 本体\nChromium kiosk]
    Browser[PC / タブレット\nChrome・Edge など]
    Printer[スター精密プリンター\nUSB / WebUSB]
  end

  subgraph Pi[Raspberry Pi]
    Nginx[Nginx\nHTTPS 終端\n80 -> 443 リダイレクト]
    App[Node.js + Express\nserver.js\n127.0.0.1:5000]
    Static[ビルド済み SPA\ndist/]
    Service[停電依頼・札割当\nserver/requestAssignmentService.js]
    Store[SQLite ストア\ndbStore.js]
    Db[(data/mccb_data.sqlite\nWAL 有効)]
    Backups[(data/backups/\nDB バックアップ)]
  end

  Browser -->|HTTPS / Fetch /api/*| Nginx
  Kiosk -->|localhost または HTTPS| Nginx
  Nginx -->|proxy_pass| App
  App -->|SPA 配信| Static
  App -->|依頼処理| Service
  App -->|読込・保存| Store
  Service -->|札割当確認・更新| Store
  Store --> Db
  Store --> Backups
  Browser -.->|印刷操作端末に接続| Printer
  Kiosk -.->|印刷操作端末に接続| Printer
```

## アプリケーション構成

```mermaid
flowchart TB
  Router[src/App.jsx\nHashRouter + 画面ルーティング]
  AppController[src/hooks/useAppController.js\n画面状態・操作集約]
  DataHook[src/hooks/useMccbData.js\nAPI 通信・5秒ポーリング]

  Router --> AppController
  AppController --> DataHook

  subgraph Screens[主要画面]
    Dashboard[メイン操作\n設備検索・停電/送電・子札貸出]
    RequestForm[停電依頼作成\n依頼発行・印刷]
    RequestList[依頼一覧\n進行中・履歴・再印刷]
    Monitor[電気室モニター\n表示専用]
    Admin[管理画面\n設備・マスター・ログ・DB]
  end

  Router --> Dashboard
  Router --> RequestForm
  Router --> RequestList
  Router --> Monitor
  Router --> Admin

  DataHook -->|GET /api/mccb?core=1| CoreApi[初回・更新データ取得]
  DataHook -->|GET /api/mccb/version| VersionApi[更新バージョン確認]
  DataHook -->|GET /api/logs| LogsApi[操作ログ取得]
  DataHook -->|GET /api/request-history| HistoryApi[依頼履歴取得]
  DataHook -->|POST / PATCH / DELETE /api/*| WriteApi[設備・依頼・管理操作]
```

## サーバー API と永続化

```mermaid
flowchart LR
  subgraph Api[Express API]
    MccbApi["/api/mccb\n/api/mccb/version\n/api/mccb/:id\n/api/mccbs"]
    AdminApi["/api/admin/*\nログイン・CSV・マスター・ログ・バックアップ\n電気室マップ・kiosk スリープ"]
    RequestApi["/api/requests/*\n/api/draft-requests/*"]
    KioskApi["/api/room-maps\n/api/kiosk/sleep-policy"]
  end

  subgraph Persistence[SQLite 永続化]
    Mccbs[(mccbs\n設備本体)]
    Cards[(child_cards\n子札状態)]
    Collections[(app_collections\n依頼・マスター・ログ等の JSON)]
    Meta[(app_meta\ndata_version)]
    Maps[(room_maps\n電気室マップ画像)]
    Backup[(data/backups/\n世代管理)]
  end

  MccbApi --> Mccbs
  MccbApi --> Cards
  AdminApi --> Collections
  AdminApi --> Backup
  RequestApi --> Collections
  RequestApi --> Mccbs
  RequestApi --> Cards
  MccbApi --> Meta
  AdminApi --> Meta
  RequestApi --> Meta
  AdminApi --> Maps
  KioskApi --> Maps
  KioskApi --> Collections
```

SQLite では、設備本体を `mccbs`、子札を `child_cards` に分離して保持します。部屋マスター、区分マスター、色設定、操作ログ、停電依頼、下書き依頼、依頼履歴、設備グループなどの横断データは `app_collections` に JSON として保存します。`app_meta` の `data_version` はクライアントの差分確認に使います。管理画面から追加した電気室マップの画像は `room_maps` に BLOB として保存し、DB バックアップ・復旧の対象にします。

## 通常同期フロー

```mermaid
sequenceDiagram
  participant UI as ブラウザ UI
  participant Hook as useMccbData
  participant API as Express API
  participant DB as SQLite

  UI->>Hook: 画面表示
  Hook->>API: GET /api/mccb?core=1
  API->>DB: 現在データ読み込み
  DB-->>API: 設備・依頼・マスター・version
  API-->>Hook: JSON
  Hook-->>UI: 状態反映

  loop 5秒ごと
    Hook->>API: GET /api/mccb/version
    API-->>Hook: data_version
    alt 更新あり
      Hook->>API: GET /api/mccb?core=1
      API->>DB: 最新データ読み込み
      API-->>Hook: 最新データ
      Hook-->>UI: 再描画
    end
  end
```

## 停電依頼発行フロー

札の確保ルールそのものは [子札割当ロジック](card-assignment-logic.md) にまとめています。

```mermaid
sequenceDiagram
  participant User as 利用者
  participant UI as 停電依頼作成画面
  participant API as Express API
  participant Assign as 札割当サービス
  participant DB as SQLite

  User->>UI: 対象設備・作業内容を入力
  UI->>API: POST /api/requests
  API->>Assign: 依頼用子札を割当
  Assign->>DB: 設備・子札状態を確認
  DB-->>Assign: 現在状態
  Assign-->>API: 依頼データ・変更設備
  API->>DB: 依頼・子札・ログを保存
  API-->>UI: 作成済み依頼・変更設備・ログ
  UI-->>User: 依頼一覧更新・印刷へ
```

## OA LAN 拡張構成の位置づけ

会社 OA LAN から事務所 PC で操作し、現場側 Raspberry Pi はメイン Raspberry Pi の画面を kiosk 表示する構成です。アプリケーションとしては標準構成と同じく、データベースをメイン Raspberry Pi に集約し、全端末が同じ Web アプリへ HTTPS で接続します。

```mermaid
flowchart LR
  Office[事務所 PC]
  OALAN[会社 OA LAN]

  subgraph MainPi[メイン Raspberry Pi]
    OaNic[LAN 1\nOA LAN 側]
    FieldNic[LAN 2\n現場 LAN 側]
    Nginx2[Nginx\nHTTPS 443]
    App2[Express API + SPA]
    Db2[(SQLite DB)]
    Kiosk2[Chromium kiosk]
  end

  FieldHub[現場 HUB]

  subgraph Field[現場端末]
    PiA[電気室 A Raspberry Pi\nkiosk]
    PiB[電気室 B Raspberry Pi\nkiosk]
    PiN[電気室 N Raspberry Pi\nkiosk]
  end

  Office -->|HTTPS| OALAN
  OALAN -->|LAN 1| OaNic
  OaNic -->|HTTPS| Nginx2
  Nginx2 --> App2
  App2 --> Db2
  Kiosk2 -->|localhost または HTTPS| Nginx2
  FieldNic -->|LAN 2| FieldHub
  FieldHub --> PiA
  FieldHub --> PiB
  FieldHub --> PiN
  PiA -->|HTTPS でメイン Pi を表示| Nginx2
  PiB -->|HTTPS でメイン Pi を表示| Nginx2
  PiN -->|HTTPS でメイン Pi を表示| Nginx2
```

OA LAN と現場 LAN は別セグメントにし、メイン Raspberry Pi をルーター、NAT、ブリッジとして使いません。公開する入口は原則 Nginx の HTTPS `443/tcp` に限定し、Express API は `127.0.0.1:5000` のみで待ち受けます。

物理構成の検討は [ハードウェア構成](hardware-architecture.md)、固定 IP、IP 転送無効化、ファイアウォール、証明書の設定例は [Raspberry Pi OA LAN 接続設定案](raspberry-pi-oalan-settings.md) にまとめています。

## 運用上のポイント

- 本番運用では Raspberry Pi 上で Node.js/Express を起動し、Nginx は HTTPS 終端と `127.0.0.1:5000` へのリバースプロキシを担当します。
- `mccb-manager.service` は書き込みを `data/` だけに制限し、権限の昇格（sudo など）もできない設定で動かします。`data/` 以外へ書き込む変更を入れるときは、`setup-system.sh` の `ReadWritePaths` も直します。
- Express は `/api/*` とビルド済みフロントエンド `dist/` の SPA 配信を担当します。
- クライアント側のルーティングは `HashRouter` なので、各画面は `/#/request` や `/#/admin` のような URL で開きます。
- WebUSB 印刷を使う端末は、Chrome/Edge で `localhost` または HTTPS の安全なコンテキストから開く必要があります。
- SQLite は WAL モードで動作し、定期チェックポイントとバックアップ作成に対応します。
- 管理画面から CSV 取込・マスター編集・ログ管理・履歴管理・DB バックアップ作成を実行できます。
- メイン Raspberry Pi が単一障害点になるため、DB バックアップ、予備 microSD、予備 Raspberry Pi、UPS、復旧手順を事前に用意します。
