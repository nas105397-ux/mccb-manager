# MCCB Manager 取扱説明・運用ガイド

日常操作、バックアップ、更新、トラブル確認の手順をまとめます。
Raspberry Pi への導入や OS 設定は、[Raspberry Pi OS Lite 導入手順](../deploy/raspi/README-lite.md) と [Raspberry Pi オフライン SSH デプロイ](../deploy/raspi/README-ssh-deploy.md) を参照してください。

## 画面の開き方

Raspberry Pi で動かしている場合:

```text
https://<Raspberry PiのIP>/#/
```

例:

```text
https://192.168.40.111/#/
```

主な画面:

| 画面 | URL | 使う場面 |
| --- | --- | --- |
| メイン操作 | `/#/` | 設備の検索、停電・送電、子札貸出 |
| 依頼発行・印刷 | `/#/request` | 停電依頼表の作成、印刷 |
| 依頼一覧 | `/#/request-list` | 進行中依頼、仮発行、履歴、編集、再印刷、作業完了 |
| 電気室モニター | `/#/monitor` | モニター表示用 |
| 管理画面 | `/#/admin` | 設備登録、CSV、マスター、ログ、DB バックアップ |

管理者モードの初期パスワードは `admin` です。変更方法は [README](../README.md) を参照してください。

## 基本操作

### 設備を探す

1. メイン操作画面を開きます。
2. 設備名称で検索します。
3. 必要に応じて、右上の `⇅ 表示・並び順` から表示する電気室や状態の並び順を変更します。お気に入り登録した設備は、同じ状態・電気室内で上位に表示されます。
4. 設備カードをクリックすると、操作画面が開きます。

状態の見方:

| 表示 | 意味 |
| --- | --- |
| 送電中 | 通常運用中です |
| 停電中 | 操作禁止、停電扱いです |
| 依頼発行中 | 停電依頼に含まれています |
| 札返却済み | 停電中で、子札はすべて返却済みです |

### 停電・送電を切り替える

1. メイン操作画面で設備をクリックします。
2. `設備停電ステータス` は、左に現在の状態、右に実行する操作ボタンが並びます。
3. 停電にするときは右の `🔴 停電にする`、送電に戻すときは右の `🟢 送電にする` を押します。
4. 停電中に未返却の子札がある場合、操作ボタンは灰色になり送電には戻せません。

注意:

- 停電依頼を発行しても、設備の送電・停電状態は自動では変わりません。
- 送電へ戻す操作は、設備ごとの画面で手動で行います。
- 送電前に未返却の子札がないことを必ず確認してください。

### 子札を貸し出す

1. メイン操作画面で設備をクリックします。
2. 空いている子札の行に使用者名を入力します。
3. `貸出` を押します。
4. 返却時は同じ画面で `札を返却` を押します。

### 停電依頼表を作成して印刷する

1. 上部メニューの `依頼発行・印刷` を開きます。
2. 作業責任者名を入力します。
3. 作業内容・目的を入力します。
4. 対象設備を選択します。
5. ダミー札を選んだ場合は、代替する実際の設備名称を入力します。
6. 右側のプレビューで対象設備と子札番号を確認します。
7. `停電依頼を発行して印刷` を押します（ボタン名は管理画面の印刷方式により変わります）。

発行すると、依頼一覧に追加されます。
子札に空きがある設備は、依頼用の子札が確保されます。
自札に空きがない設備は、空いているダミー札へ自動で振り替わります。ダミーにも空きがない場合は札が確保されず、依頼一覧に `札の空きなし` と表示されます。

`仮発行として保存` を押すと、子札を確保せずに内容だけを保存します。
仮発行した依頼は依頼一覧の `仮発行` タブで編集・発行・削除ができ、子札は発行した時点の空き札で割り当てます。

操作説明は各画面の右側に表示されます。不要なときは上部の `操作説明を閉じる` で閉じられます。

### 進行中の依頼を確認する

1. 上部メニューの `依頼一覧` を開きます。
2. `進行中` タブで現在の依頼を確認します。
3. 必要に応じて次の操作をします。

| 操作 | 内容 |
| --- | --- |
| 編集 | 発行済み依頼の作業者・作業内容・対象設備を変更します。設備を追加すると札を確保し、チェックを外すと札を返却します |
| 札を一部返却 | 作業が終わった設備だけを選び、札を返却して依頼の対象から外します |
| 依頼表を再印刷 | 同じ依頼表をもう一度印刷します |
| 解約・作業完了 | 依頼を完了し、依頼で確保した札を解放します |

`札を一部返却` は依頼を続けたまま、一部の設備だけ札を返す操作です。
返却した札は他の作業者が使用できるようになり、返却済みの設備は依頼と履歴に記録として残ります。
作業を一時中断するだけの場合は、設備ごとの `一時返却` を使い、札の確保を続けてください。
残り1面になると一部返却はできません。依頼自体を終える場合は `解約・作業完了` を使います。

作業完了後は `履歴` タブで確認できます。
依頼表のバーコードを依頼一覧画面で読み取ると、その依頼の完了確認が表示されます。

### 過去の依頼と同じ内容で発行する

1. 依頼一覧の `履歴` タブを開きます。
2. 再利用したい依頼の `コピーして発行` を押します。
3. 作業者、作業内容、対象設備が入力された依頼発行画面が開くので、内容を確認・修正して発行します。

子札は当時の割当を引き継がず、発行時点の空き札で割り当て直します。削除済みの設備は引き継がれません。

### 管理画面を使う

1. 右上の `モード: ユーザー` を押します。
2. パスワード `admin` を入力します。
3. 上部メニューの `管理画面` を開きます。

管理画面でできること:

- 設備の新規登録
- CSV 取り込み、CSV 出力
- 電気室マスターの追加、編集、削除
- 区分マスターの追加、編集、削除、表示色変更
- 停電依頼で使う設備グループの作成
- 操作ログの確認、削除
- 依頼履歴の保持件数設定、削除
- SQLite DB バックアップ作成
- 表示端末の画面スリープ設定

### 表示端末の画面スリープを設定する

管理画面の `表示端末 画面スリープ設定` から、現場の表示端末（kiosk）の消灯動作を変更できます。
SSH 接続やサービス再起動は不要で、保存すると最大 1 分ほどで端末へ反映されます。

スリープ方式:

```text
スリープしない    常時点灯
無操作時のみ      指定した分数だけ操作がなければ消灯
時間帯のみ        指定した時間帯だけ消灯（日をまたぐ指定も可）
無操作＋時間帯    上記の両方
```

期間設定（カレンダー）:

- `スリープしない期間` は、工事期間中など画面を消したくない日付範囲に使います。
- `終日スリープ期間` は、長期休業中など終日消灯したい日付範囲に使います。
- 期間中はスリープ方式より優先されます。
- `今日から1週間スリープしない` ボタンで、期間をワンタッチで追加できます。
- 追加・削除したあとは `スリープ設定を保存` を押してください。

消灯中に画面へ触れると復帰します。`画面に触れた後の点灯維持` で指定した分数が過ぎるまで再消灯しません。

## 動作確認

ブラウザで開きます。

```text
https://<Raspberry PiのIP>/#/
```

サービス確認:

```bash
systemctl status mccb-manager.service
systemctl status nginx
systemctl status mccb-xsession.service
systemctl --user status mccb-kiosk.service
```

Pi 本体の kiosk 画面を使う場合は、再起動後に Chromium が自動で全画面表示されれば OK です。

HTTPS は Raspberry Pi 上の nginx で終端します。初回セットアップ時に自己署名証明書が作成されます。

```text
/etc/ssl/certs/mccb-manager-selfsigned.crt
/etc/ssl/private/mccb-manager-selfsigned.key
```

PC やタブレットからスター精密プリンターを接続する場合は、上記の `.crt` をその端末の信頼済み証明書として登録してから `https://<Raspberry PiのIP>/#/` を開きます。

Pi 本体の Chromium/kiosk から USB 接続のスター精密プリンターを使う場合:

```bash
cd /home/pi/mccb-manager
sudo bash deploy/raspi/install-star-webusb-driver.sh
sudo reboot
```

## よく使うコマンド

アプリ再起動:

```bash
sudo systemctl restart mccb-manager.service
```

kiosk 画面再起動:

```bash
systemctl --user restart mccb-kiosk.service
```

kiosk 画面停止:

```bash
systemctl --user stop mccb-kiosk.service
pkill chromium
```

nginx 確認:

```bash
sudo nginx -t
sudo systemctl reload nginx
```

ログ確認:

```bash
journalctl -u mccb-manager.service --no-pager -n 80
journalctl -u mccb-xsession.service --no-pager -n 80
journalctl --user -u mccb-kiosk.service --no-pager -n 80
```

Raspberry Pi の状態確認:

```bash
vcgencmd measure_temp
vcgencmd get_throttled
free -h
df -h
```

目安:

```text
throttled=0x0 なら電源・温度は概ね正常
温度は75度未満を目安にする
```

## バックアップと復旧

運用データは次に保存されます。

```text
data/mccb_data.sqlite
```

バックアップは次に保存されます。

```text
data/backups/
```

バックアップは起動時と 24 時間ごとに自動作成されます。
管理画面の `DBバックアップ作成` から手動作成もできます。

バックアップ確認:

```bash
ls -lh /home/pi/mccb-manager/data/backups
```

復旧する場合:

```bash
cd /home/pi/mccb-manager
sudo systemctl stop mccb-manager.service
cp data/mccb_data.sqlite data/mccb_data.before-restore.sqlite
cp data/backups/<backup-file>.sqlite data/mccb_data.sqlite
sudo systemctl start mccb-manager.service
```

## 更新するとき

Windows PC で最新版を転送します。

```powershell
.\deploy\raspi\deploy-over-ssh.ps1 -Target pi@<Raspberry PiのIP> -StartKiosk
```

サーバーのみ、kiosk のみなど他の役割の選び方は [Raspberry Pi オフライン SSH デプロイ](../deploy/raspi/README-ssh-deploy.md) の「サーバー + kiosk と kiosk のみを選ぶ」を参照してください。

注意:

- `data/` は運用データです。
- 更新時に `data/` を手動で上書きしないでください。
- 大きな更新前は、管理画面で DB バックアップを作成してください。

## 困ったとき

### 画面が開かない

```bash
systemctl status mccb-manager.service
systemctl status nginx
journalctl -u mccb-manager.service --no-pager -n 120
```

### 画面が古い

Pi 本体の kiosk 画面:

```bash
systemctl --user restart mccb-kiosk.service
```

PC やタブレットの場合は、ブラウザを再読み込みします。

### nginx の Welcome 画面が出る

```bash
sudo nginx -t
sudo systemctl reload nginx
ls -l /etc/nginx/sites-enabled/
```

### kiosk が出ない

```bash
systemctl status mccb-xsession.service
systemctl --user status mccb-kiosk.service
journalctl -u mccb-xsession.service --no-pager -n 80
journalctl --user -u mccb-kiosk.service --no-pager -n 80
```

## 注意事項

- 停電操作、送電操作、禁止札運用は現場安全に直結します。
- 送電前に未返却の子札がないことを必ず確認してください。
- 管理者モードは信頼できる担当者だけが使用してください。
- Raspberry Pi の電源を切る前に、可能なら DB バックアップを確認してください。
