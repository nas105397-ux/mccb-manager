# MCCB Manager 取扱説明・運用ガイド

ふだんの使い方、管理画面、バックアップ、更新、困ったときの対応をまとめています。

## 1. まず読むもの（画面の使い方）

画面の操作は、役割ごとの画像入り説明書を見てください。

| だれが | 説明書 |
| --- | --- |
| 停電を頼む人 | [停電依頼のしかた](manual-requester.html)（[PDF](manual-requester.pdf)） |
| 保全（停電・送電する人） | [停電・送電操作のしかた](manual-maintenance.html)（[PDF](manual-maintenance.pdf)） |
| 修繕日の担当 | [修繕日の仮依頼のしかた](manual-draft-request.html)（[PDF](manual-draft-request.pdf)） |

各画面の右側にも短い「操作説明」が出ます。上の「操作説明」ボタンで出したり消したりできます。

## 2. 画面の開き方

ブラウザで次の住所を開きます。

```text
https://192.168.40.111/#/
```

| 画面 | 使うとき |
| --- | --- |
| 禁止札操作画面 | 設備をさがす、停電・送電にする、子札を貸す・返す、場所を探す |
| 依頼発行・印刷 | 停電依頼を出す、仮発行する |
| 依頼一覧 | 進行中・仮発行・履歴を見る、編集、再印刷、解約・作業完了 |
| 電気室モニター | 大きな画面に表示する |
| 管理画面 | 設備の登録、印刷・表示端末・地図の設定、バックアップ（管理者だけ） |

## 3. 覚えておくこと

- **画面を押しても現場の設備は止まりません。** 現場で停電・送電したあとに、画面を切り替えます。
- 依頼を発行しても、設備は「停電中」になりません。停電したら禁止札操作画面で「停電にする」を押します。
- 子札が戻っていないと「送電にする」は押せません。子札がそろってから送電します。

カードの表示:

| 表示 | 意味 |
| --- | --- |
| 送電中 | ふだんどおり電気が来ている |
| 依頼発行中 | 停電を頼まれている（まだ電気は来ている） |
| 停電中 | 止めてある。操作禁止 |
| 送電可能 | 止めてあり、子札が全部戻った。送電してよい（上の絞り込みでは `札返却済み`） |

## 4. 管理画面（管理者だけ）

画像入りの説明は [管理者モードの使いかた](manual-admin.html) にあります。

1. 右上の `モード: ユーザー` を押します。
2. 管理者パスワードを入れます（デプロイ時に作られたもの。変え方は [README](../README.md)）。
3. 上の `管理画面` を開きます。

操作しないまま 30 分たったときや、サーバーを再起動したときは、もう一度管理者モードに入ります。

| 項目 | できること |
| --- | --- |
| 設備の新規登録 | 設備を1台ずつ登録。CSV で取り込み・書き出し（取り込みは今のデータを丸ごと置き換えるので、先に書き出して控えを取る） |
| 電気室・区分マスター | 電気室と区分の追加・変更・削除、カードの色 |
| 設備グループ | 依頼画面でまとめて選ぶ設備のグループを作る |
| 印刷設定 | レシート印刷・ブラウザ印刷・印刷なしを選ぶ。レシートプリンターの接続とテスト印刷 |
| 表示端末設定 | 現場の画面を消す時間を決める（下の「画面スリープ」） |
| 電気室マップ | 地図の画像や PDF を追加・差し替え・削除する |
| ログ管理 | 依頼履歴・操作ログの件数設定と削除、DB バックアップ・復旧 |

地図の盤の場所は、禁止札操作画面の `📍 場所を探す` で地図を開いて登録します。簡略図では盤を押して `この位置に登録`、画像・PDF の地図では盤をドラッグで囲んで名前を付けます（`登録解除` で取り消し）。

### 画面スリープ

`表示端末設定` → `表示端末 画面スリープ設定` で決めます。保存すると 1 分ほどで現場の画面に反映されます。

| 方式 | 動き |
| --- | --- |
| スリープしない | ずっと点けておく |
| 無操作時のみ | 決めた分数さわらなければ消す |
| 時間帯のみ | 決めた時間帯だけ消す |
| 無操作＋時間帯 | 両方 |

- 工事中など消したくない日は `スリープしない期間`、長い休みは `終日スリープ期間` に日付を入れます。期間の設定が優先されます。
- `今日から1週間スリープしない` ボタンで、すぐ期間を追加できます。
- 追加・削除したら `スリープ設定を保存` を押します。
- 消えている画面はさわると点きます。

## 5. バックアップと復旧

データは `data/mccb_data.sqlite`、バックアップは `data/backups/` に入っています。

- バックアップは、起動したときと 24 時間ごとに自動で作られます。
- 保守作業の前は、管理画面の `ログ管理` → `💾 DBバックアップ作成` を押します（新しい 10 件まで残ります）。
- 元に戻すときは、同じ場所でバックアップを選び `♻️ 選択バックアップからDB復旧` を押します。戻す前の状態も自動で保存されます。

画面が使えないときは、Raspberry Pi でコマンドを使って戻します。

```bash
cd /home/pi/mccb-manager
ls -lh data/backups
sudo systemctl stop mccb-manager.service
cp data/mccb_data.sqlite data/mccb_data.before-restore.sqlite
rm -f data/mccb_data.sqlite-wal data/mccb_data.sqlite-shm
cp data/backups/<戻したいファイル>.sqlite data/mccb_data.sqlite
sudo systemctl start mccb-manager.service
```

## 6. 更新するとき

Windows PC から最新版を送ります。

```powershell
.\deploy\raspi\deploy-over-ssh.ps1 -Target pi@<Raspberry PiのIP> -StartKiosk
```

- 送る前に、管理画面で DB バックアップを作ります。
- `data/` は運用データです。手で上書きしないでください。
- サーバーだけ（`-StartKiosk` なし）・表示端末だけ（`-KioskOnly`）を更新する方法は [Raspberry Pi オフライン SSH デプロイ](../deploy/raspi/README-ssh-deploy.md) を見てください。
- 新しく Raspberry Pi を用意するときは [Raspberry Pi OS Lite 導入手順](../deploy/raspi/README-lite.md) を見てください。

## 7. 困ったとき

| 困ったこと | まずやること |
| --- | --- |
| 画面が古いまま | PC・タブレットはブラウザを再読み込み。現場の画面は `systemctl --user restart mccb-kiosk.service` |
| 画面が開かない | `systemctl status mccb-manager.service` と `systemctl status nginx` で動いているか見る |
| `403 Forbidden` と出る | その端末の IP が許可されていない。`/etc/nginx/mccb-allowed-clients.conf` に足して `sudo nginx -t && sudo systemctl reload nginx`（[SSH デプロイ](../deploy/raspi/README-ssh-deploy.md)の「画面を開ける端末を絞る」） |
| nginx の Welcome 画面が出る | `sudo nginx -t` のあと `sudo systemctl reload nginx` |
| 現場の画面（kiosk）が出ない | `systemctl status mccb-xsession.service` と `systemctl --user status mccb-kiosk.service` |
| 印刷できない | 管理画面の印刷設定でテスト印刷する。PC・タブレットからは下の証明書の登録が必要 |

### よく使うコマンド

```bash
# アプリを再起動
sudo systemctl restart mccb-manager.service

# 現場の画面を再起動・止める
systemctl --user restart mccb-kiosk.service
systemctl --user stop mccb-kiosk.service && pkill chromium

# ログを見る
journalctl -u mccb-manager.service --no-pager -n 80
journalctl -u mccb-xsession.service --no-pager -n 80
journalctl --user -u mccb-kiosk.service --no-pager -n 80

# Raspberry Pi の温度・電源・メモリ・ディスク
vcgencmd measure_temp
vcgencmd get_throttled
free -h
df -h
```

`throttled=0x0` なら電源と温度は問題ありません。温度は 75 度未満が目安です。

### 証明書とプリンター

HTTPS の証明書は Raspberry Pi の中にあります。

```text
/etc/ssl/certs/mccb-manager-selfsigned.crt
```

- PC やタブレットからレシートプリンターを使うときは、この `.crt` をその端末に「信頼する証明書」として登録してから画面を開きます。
- kiosk のみの Raspberry Pi の画面から USB のレシートプリンターを使うときは、一度だけ次を実行します（サーバーの Pi では起動のたびに自動で実行されます）。

```bash
cd /home/pi/mccb-manager
sudo bash deploy/raspi/install-star-webusb-driver.sh
sudo reboot
```

## 8. 注意

- 停電・送電と禁止札は、現場の安全に直結します。
- 送電する前に、子札がすべて戻っていることを必ず確かめます。
- 管理者モードは、決められた担当者だけが使います。
- Raspberry Pi の電源を切る前に、できればバックアップを作ります。
