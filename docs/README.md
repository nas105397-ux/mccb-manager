# 詳細ドキュメント一覧

README は概要と入口に絞り、詳しい手順や構成情報はこの配下に分けています。

## 読む順番

| 目的 | ドキュメント |
| --- | --- |
| 停電を依頼する（依頼者向け・画像入り） | [停電依頼のしかた](manual-requester.html)（[PDF](manual-requester.pdf)） |
| 依頼を受けて停電・送電する（保全向け・画像入り） | [停電・送電操作のしかた](manual-maintenance.html)（[PDF](manual-maintenance.pdf)） |
| 修繕日の依頼を仮発行する（画像入り） | [修繕日の仮依頼のしかた](manual-draft-request.html)（[PDF](manual-draft-request.pdf)） |
| 管理者モードで設定する（管理担当者向け・画像入り） | [管理者モードの使いかた](manual-admin.html)（[PDF](manual-admin.pdf)） |
| Raspberry Pi を導入・更新・設定する（保守担当者向け・紙用） | [Raspberry Pi の導入・更新・設定のしかた](manual-raspi.html)（[PDF](manual-raspi.pdf)） |
| 日常操作、更新、バックアップ、困ったとき | [取扱説明・運用ガイド](operation-guide.md) |
| アプリ、API、DB、同期処理の構成を確認する | [システム構成](system-architecture.md) |
| 依頼発行時の子札割当ルールを確認する | [子札割当ロジック](card-assignment-logic.md) |
| Raspberry Pi、表示器、プリンター、LAN などの物理構成を確認する | [ハードウェア構成](hardware-architecture.md) |
| OA LAN と現場 LAN の 2 LAN 構成を設定する | [Raspberry Pi OA LAN 接続設定案](raspberry-pi-oalan-settings.md) |
| Raspberry Pi OS Lite を初期セットアップする | [Raspberry Pi OS Lite 導入手順](../deploy/raspi/README-lite.md) |
| Windows PC から Raspberry Pi へデプロイする | [Raspberry Pi オフライン SSH デプロイ](../deploy/raspi/README-ssh-deploy.md) |

## 文書の役割

| 文書 | 役割 |
| --- | --- |
| `manual-*.html` / `.pdf` | 役割別の画像入り操作説明書。共通スタイルは `manual.css`、画像の赤枠は `python scripts/annotateManualImages.py` で `images/manual/` に作り直します。PDF は HTML をブラウザで「PDFに保存」で作ります。 |
| `operation-guide.md` | 操作者・保守担当者向け。画面操作、確認コマンド、バックアップ、復旧、更新、トラブル確認をまとめます。 |
| `system-architecture.md` | 開発者・保守担当者向け。Web アプリ、API、SQLite、同期、停電依頼処理の流れをまとめます。 |
| `card-assignment-logic.md` | 開発者・保守担当者向け。依頼発行時にどの札のどの子札を確保するか、ダミー札の扱い、仮発行との関係をまとめます。 |
| `hardware-architecture.md` | 設置検討向け。Raspberry Pi、ディスプレイ、プリンター、LAN の物理的なつなぎ方をまとめます。 |
| `raspberry-pi-oalan-settings.md` | 実機設定向け。OA LAN と現場 LAN を分離して使う場合の IP、ファイアウォール、証明書設定をまとめます。 |

