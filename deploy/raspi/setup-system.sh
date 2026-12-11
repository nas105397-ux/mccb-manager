#!/usr/bin/env bash
set -euo pipefail

APP_DIR="${APP_DIR:-$HOME/mccb-manager}"
NODE_MAJOR_MIN="${NODE_MAJOR_MIN:-24}"
ENABLE_KIOSK="${ENABLE_KIOSK:-1}"
ENABLE_SERVER="${ENABLE_SERVER:-1}"
MCCB_SERVER_HOST="${MCCB_SERVER_HOST:-192.168.40.111}"
MCCB_KIOSK_HOST="${MCCB_KIOSK_HOST:-localhost}"
KIOSK_MODE="${KIOSK_MODE:-dual}"
MAIN_GEOMETRY="${MAIN_GEOMETRY:-1920x1080+0+0}"
DASHBOARD_GEOMETRY="${DASHBOARD_GEOMETRY:-3840x2160+1920+0}"
MAIN_SCALE="${MAIN_SCALE:-1}"
DASHBOARD_SCALE="${DASHBOARD_SCALE:-1.5}"
DISPLAY_SLEEP_MODE="${DISPLAY_SLEEP_MODE:-off}"
IDLE_SLEEP_MINUTES="${IDLE_SLEEP_MINUTES:-15}"
SLEEP_START_TIME="${SLEEP_START_TIME:-}"
SLEEP_END_TIME="${SLEEP_END_TIME:-}"
WAKE_GRACE_MINUTES="${WAKE_GRACE_MINUTES:-5}"

if [ ! -d "$APP_DIR" ]; then
  echo "APP_DIR does not exist: $APP_DIR" >&2
  exit 1
fi

if [ "${ALLOW_DESKTOP_OS:-0}" != "1" ] && \
  command -v dpkg-query >/dev/null 2>&1 && \
  dpkg-query -W -f='${Status}' raspberrypi-ui-mods 2>/dev/null | grep -q "install ok installed"; then
  echo "Raspberry Pi OS with Desktop is not supported. Use Raspberry Pi OS Lite 64-bit for this deployment." >&2
  echo "If this is an intentionally minimized Lite image with raspberrypi-ui-mods installed, rerun with ALLOW_DESKTOP_OS=1." >&2
  exit 1
fi

cd "$APP_DIR"

export PATH="$HOME/.local/bin:$HOME/bin:/usr/local/bin:/usr/bin:/bin:/usr/local/sbin:/usr/sbin:/sbin:$PATH"

chmod +x deploy/kiosk/start-kiosk.sh

if [ "$ENABLE_SERVER" = "1" ]; then

if ! command -v node >/dev/null 2>&1; then
  for nvm_dir in "${NVM_DIR:-}" "$HOME/.nvm" "/usr/local/nvm"; do
    if [ -n "$nvm_dir" ] && [ -s "$nvm_dir/nvm.sh" ]; then
      # shellcheck source=/dev/null
      . "$nvm_dir/nvm.sh"
      if command -v nvm >/dev/null 2>&1; then
        nvm use --silent default >/dev/null 2>&1 || nvm use --silent "$NODE_MAJOR_MIN" >/dev/null 2>&1 || true
      fi
      break
    fi
  done
fi

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js is not installed. Install Node.js ${NODE_MAJOR_MIN}+ on the Raspberry Pi image before offline deployment." >&2
  exit 1
fi

NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])")"
if [ "$NODE_MAJOR" -lt "$NODE_MAJOR_MIN" ]; then
  echo "Node.js ${NODE_MAJOR_MIN}+ is required for node:sqlite. Current version: $(node -v)" >&2
  exit 1
fi

if ! node -e "require('node:sqlite').DatabaseSync" >/dev/null 2>&1; then
  echo "Current Node.js does not provide node:sqlite DatabaseSync. Install a newer Node.js 24 build." >&2
  exit 1
fi

if [ ! -d node_modules/express ]; then
  echo "Server runtime dependencies were not deployed. Run deploy-over-ssh.ps1 without -SkipBuild, or restore node_modules with npm ci." >&2
  exit 1
fi

mkdir -p data/backups

NODE_BIN="$(command -v node)"

# 管理者パスワード: 未設定なら1回だけランダムに作る。systemctl edit で設定済みならそれを使う。
ADMIN_ENV_FILE=/etc/mccb-manager.env
if ! sudo test -f "$ADMIN_ENV_FILE" && \
  ! systemctl show mccb-manager -p Environment 2>/dev/null | grep -q "MCCB_ADMIN_PASSWORD="; then
  ADMIN_PASSWORD="$("$NODE_BIN" -e "console.log(require('crypto').randomBytes(9).toString('base64url'))")"
  # 書き込む前に root だけが読める空ファイルを作り、パスワードが一瞬でも他人に読めないようにする。
  sudo install -m 600 -o root -g root /dev/null "$ADMIN_ENV_FILE"
  echo "MCCB_ADMIN_PASSWORD=$ADMIN_PASSWORD" | sudo tee "$ADMIN_ENV_FILE" >/dev/null
  echo "=================================================="
  echo " 管理者パスワードを作成しました: $ADMIN_PASSWORD"
  echo " 控えておいてください。変更は sudo nano $ADMIN_ENV_FILE"
  echo "=================================================="
fi
# ReadWritePaths は存在しないとサービスが起動しないので、先に作っておく。
mkdir -p "$APP_DIR/data/backups"
sudo tee /etc/systemd/system/mccb-manager.service >/dev/null <<SERVICE
[Unit]
Description=MCCB Manager app server
After=network-online.target

[Service]
Type=simple
User=$USER
WorkingDirectory=$APP_DIR
Environment=NODE_ENV=production
Environment=HOST=127.0.0.1
Environment=PORT=5000
EnvironmentFile=-$ADMIN_ENV_FILE
ExecStart=$NODE_BIN $APP_DIR/server.js
Restart=always
RestartSec=5
# 乗っ取られても被害を広げないよう、書き込みは data/ だけ、sudo などで権限を上げられないようにする。
NoNewPrivileges=yes
ProtectSystem=strict
ProtectHome=read-only
ReadWritePaths=$APP_DIR/data
PrivateTmp=yes
PrivateDevices=yes
ProtectKernelTunables=yes
ProtectKernelModules=yes
ProtectKernelLogs=yes
ProtectControlGroups=yes
ProtectClock=yes
ProtectHostname=yes
RestrictSUIDSGID=yes
RestrictNamespaces=yes
RestrictRealtime=yes
LockPersonality=yes
RestrictAddressFamilies=AF_INET AF_INET6 AF_UNIX
SystemCallArchitectures=native

[Install]
WantedBy=multi-user.target
SERVICE

sudo systemctl daemon-reload
sudo systemctl enable mccb-manager.service
sudo systemctl restart mccb-manager.service

if command -v nginx >/dev/null 2>&1; then
  CERT_PATH="/etc/ssl/certs/mccb-manager-selfsigned.crt"
  KEY_PATH="/etc/ssl/private/mccb-manager-selfsigned.key"
  TRUSTED_CERT_PATH="/usr/local/share/ca-certificates/mccb-manager-selfsigned.crt"

  if [ "${MCCB_REGENERATE_CERT:-0}" = "1" ]; then
    echo "MCCB_REGENERATE_CERT=1: removing existing HTTPS certificate."
    sudo rm -f "$CERT_PATH" "$KEY_PATH"
  fi

  if sudo test -f "$CERT_PATH"; then
    echo "HTTPS certificate file exists: $CERT_PATH"
  else
    echo "HTTPS certificate file is missing: $CERT_PATH"
  fi
  if sudo test -f "$KEY_PATH"; then
    echo "HTTPS private key file exists: $KEY_PATH"
  else
    echo "HTTPS private key file is missing: $KEY_PATH"
  fi

  if ! sudo test -f "$CERT_PATH" || ! sudo test -f "$KEY_PATH"; then
    if ! command -v openssl >/dev/null 2>&1; then
      echo "openssl is required to create the HTTPS certificate. Install openssl and rerun setup." >&2
      exit 1
    fi

    LOCAL_IP="$(hostname -I | awk '{print $1}')"
    LOCAL_HOSTNAME="$(hostname)"
    OPENSSL_CONFIG="$(mktemp)"
    cat > "$OPENSSL_CONFIG" <<SSL_CONFIG
[req]
default_bits = 2048
prompt = no
default_md = sha256
x509_extensions = v3_req
distinguished_name = dn

[dn]
CN = $LOCAL_HOSTNAME

[v3_req]
subjectAltName = @alt_names
# 端末に「信頼する証明書」として登録するため CA にしているが、鍵が漏れても
# この Pi の名前・IP 以外の偽証明書は作れないよう nameConstraints で縛る。
basicConstraints = critical,CA:TRUE,pathlen:0
keyUsage = critical, digitalSignature, keyEncipherment, keyCertSign
extendedKeyUsage = serverAuth
nameConstraints = critical,@name_constraints

[alt_names]
DNS.1 = $LOCAL_HOSTNAME
DNS.2 = ${LOCAL_HOSTNAME}.local
DNS.3 = localhost
IP.1 = 127.0.0.1
IP.2 = $MCCB_SERVER_HOST
SSL_CONFIG
    DNS_INDEX=4
    for EXTRA_DNS in $(echo "${MCCB_CERT_EXTRA_DNS:-}" | tr ',;' '  '); do
      if [ -n "$EXTRA_DNS" ]; then
        echo "DNS.$DNS_INDEX = $EXTRA_DNS" >> "$OPENSSL_CONFIG"
        DNS_INDEX=$((DNS_INDEX + 1))
      fi
    done
    IP_INDEX=3
    if [ -n "$LOCAL_IP" ] && [ "$LOCAL_IP" != "$MCCB_SERVER_HOST" ]; then
      echo "IP.$IP_INDEX = $LOCAL_IP" >> "$OPENSSL_CONFIG"
      IP_INDEX=$((IP_INDEX + 1))
    fi
    for EXTRA_IP in $(echo "${MCCB_CERT_EXTRA_IPS:-}" | tr ',;' '  '); do
      if [ -n "$EXTRA_IP" ] && [ "$EXTRA_IP" != "$MCCB_SERVER_HOST" ] && [ "$EXTRA_IP" != "$LOCAL_IP" ]; then
        echo "IP.$IP_INDEX = $EXTRA_IP" >> "$OPENSSL_CONFIG"
        IP_INDEX=$((IP_INDEX + 1))
      fi
    done

    echo "[name_constraints]" >> "$OPENSSL_CONFIG"
    NC_INDEX=0
    while IFS= read -r ALT_NAME; do
      case "$ALT_NAME" in
        DNS.*) echo "permitted;DNS.$NC_INDEX = ${ALT_NAME#*= }" ;;
        IP.*) echo "permitted;IP.$NC_INDEX = ${ALT_NAME#*= }/255.255.255.255" ;;
        *) continue ;;
      esac
      NC_INDEX=$((NC_INDEX + 1))
    done < <(sed -n '/^\[alt_names\]/,/^\[name_constraints\]/p' "$OPENSSL_CONFIG") >> "$OPENSSL_CONFIG.nc"
    cat "$OPENSSL_CONFIG.nc" >> "$OPENSSL_CONFIG"
    rm -f "$OPENSSL_CONFIG.nc"

    sudo openssl req -x509 -nodes -days 825 -newkey rsa:2048 \
      -keyout "$KEY_PATH" \
      -out "$CERT_PATH" \
      -config "$OPENSSL_CONFIG"
    rm -f "$OPENSSL_CONFIG"
    sudo chmod 600 "$KEY_PATH"
    echo "Created HTTPS certificate:"
  else
    echo "Using existing HTTPS certificate:"
    if ! openssl x509 -in "$CERT_PATH" -noout -ext nameConstraints 2>/dev/null | grep -q Permitted; then
      echo "WARNING: この証明書は古い形式です（鍵が漏れると他サイトの偽証明書を作れます）。" >&2
      echo "         -RegenerateCert を付けて再デプロイし、PC・タブレットに証明書を登録し直してください。" >&2
    fi
  fi
  openssl x509 -in "$CERT_PATH" -noout -fingerprint -sha256 -dates || true

  if command -v update-ca-certificates >/dev/null 2>&1; then
    if [ ! -f "$TRUSTED_CERT_PATH" ] || ! sudo cmp -s "$CERT_PATH" "$TRUSTED_CERT_PATH"; then
      sudo cp "$CERT_PATH" "$TRUSTED_CERT_PATH"
      sudo update-ca-certificates
    else
      echo "Local trusted certificate is already up to date."
    fi
  fi

  # 接続を許す端末。指定があれば作り直し、無ければ初回だけ Pi がつながっている LAN から作る（手で直した内容は残す）。
  ALLOWED_CLIENTS_FILE=/etc/nginx/mccb-allowed-clients.conf
  if [ -n "${MCCB_ALLOWED_CLIENTS:-}" ] || ! sudo test -f "$ALLOWED_CLIENTS_FILE"; then
    CLIENTS="${MCCB_ALLOWED_CLIENTS:-}"
    if [ -z "$CLIENTS" ]; then
      CLIENTS="$(ip -4 route show proto kernel scope link | awk '{print $1}')"
      if [ -n "${MCCB_STATIC_IP:-}" ]; then
        CLIENTS="$CLIENTS $(python3 -c 'import ipaddress,sys; print(ipaddress.ip_interface(sys.argv[1] if "/" in sys.argv[1] else sys.argv[1] + "/24").network)' "$MCCB_STATIC_IP")"
      fi
    fi
    ALLOW_LINES=""
    for CLIENT in $(echo "$CLIENTS" | tr ',; ' '\n\n\n' | sort -u); do
      if ! [[ "$CLIENT" =~ ^[0-9]{1,3}(\.[0-9]{1,3}){3}(/[0-9]{1,2})?$ ]]; then
        echo "Invalid allowed client: $CLIENT (use IP or CIDR, e.g. 192.168.40.0/24)" >&2
        exit 1
      fi
      ALLOW_LINES="${ALLOW_LINES}allow $CLIENT;"$'\n'
    done
    printf '%s\n%sallow 127.0.0.1;\ndeny all;\n' \
      "# MCCB Manager: 画面を開ける端末。変更後は sudo nginx -t && sudo systemctl reload nginx" \
      "$ALLOW_LINES" | sudo tee "$ALLOWED_CLIENTS_FILE" >/dev/null
  fi
  echo "Allowed clients ($ALLOWED_CLIENTS_FILE):"
  sudo grep '^allow' "$ALLOWED_CLIENTS_FILE" | sed 's/^/  /'

  sudo cp deploy/nginx/mccb-manager.conf /etc/nginx/sites-available/mccb-manager
  if [ ! -e /etc/nginx/sites-enabled/mccb-manager ]; then
    sudo ln -s /etc/nginx/sites-available/mccb-manager /etc/nginx/sites-enabled/mccb-manager
  fi
  if [ -e /etc/nginx/sites-enabled/default ]; then
    sudo rm /etc/nginx/sites-enabled/default
  fi
  sudo nginx -t
  sudo systemctl reload nginx
else
  echo "nginx is not installed. Skipping HTTPS reverse proxy; the app is reachable only from this Pi at http://localhost:5000/#/."
fi

chmod +x deploy/raspi/install-star-webusb-driver.sh

sudo tee /etc/systemd/system/mccb-star-webusb.service >/dev/null <<SERVICE
[Unit]
Description=MCCB Manager Star WebUSB device setup
After=systemd-udevd.service local-fs.target
Before=mccb-manager.service

[Service]
Type=oneshot
ExecStart=/bin/bash $APP_DIR/deploy/raspi/install-star-webusb-driver.sh
RemainAfterExit=yes

[Install]
WantedBy=multi-user.target
SERVICE

sudo systemctl daemon-reload
sudo systemctl enable mccb-star-webusb.service
sudo systemctl restart mccb-star-webusb.service || true

fi

# 現場のキーボードからシェルに入れないよう、tty1 の自動ログインを外す（kiosk の画面は tty7 の X で動くので不要）。
AUTOLOGIN_CONF=/etc/systemd/system/getty@tty1.service.d/autologin.conf
if [ -e "$AUTOLOGIN_CONF" ]; then
  sudo rm -f "$AUTOLOGIN_CONF"
  sudo systemctl daemon-reload
  sudo systemctl restart getty@tty1.service || true
fi

if [ "$ENABLE_KIOSK" = "1" ]; then
  # Ctrl+Alt+F1 などで X からコンソールへ切り替えたり、Ctrl+Alt+Backspace で X を落としたりできないようにする。
  sudo mkdir -p /etc/X11/xorg.conf.d
  sudo tee /etc/X11/xorg.conf.d/10-mccb-kiosk-lockdown.conf >/dev/null <<'XORG'
Section "ServerFlags"
    Option "DontVTSwitch" "true"
    Option "DontZap" "true"
EndSection
XORG
  # kiosk はサーバーの証明書の公開鍵だけを信頼する（他の証明書エラーは無視しない）。
  # 同じ Pi の証明書はファイルから、kiosk のみの Pi はデプロイ時にサーバーから取得して固定する。
  if [ "$MCCB_KIOSK_HOST" = "localhost" ] && sudo test -f /etc/ssl/certs/mccb-manager-selfsigned.crt; then
    KIOSK_CERT_SOURCE="$(sudo cat /etc/ssl/certs/mccb-manager-selfsigned.crt)"
  else
    KIOSK_CERT_SOURCE="$(openssl s_client -connect "$MCCB_KIOSK_HOST:443" -servername "$MCCB_KIOSK_HOST" </dev/null 2>/dev/null || true)"
  fi
  KIOSK_CERT_PIN="$(printf '%s\n' "$KIOSK_CERT_SOURCE" | openssl x509 -pubkey -noout 2>/dev/null \
    | openssl pkey -pubin -outform der 2>/dev/null | openssl dgst -sha256 -binary | base64)"
  if [ -z "$KIOSK_CERT_SOURCE" ] || [ "$KIOSK_CERT_PIN" = "47DEQpj8HBSa+/TImW+5JCeuQeRkm5NMpJWZG3hSuFU=" ]; then
    echo "Could not read the HTTPS certificate of $MCCB_KIOSK_HOST. Check that the server Pi is running and reachable, then deploy again." >&2
    exit 1
  fi
  echo "kiosk trusts the server certificate key: sha256/$KIOSK_CERT_PIN"

  if command -v chromium-browser >/dev/null 2>&1 || command -v chromium >/dev/null 2>&1; then
    if command -v xset >/dev/null 2>&1; then
      loginctl enable-linger "$USER" || true
      mkdir -p "$HOME/.config/systemd/user" "$HOME/.config/mccb-kiosk"
      cat > "$HOME/.config/systemd/user/mccb-kiosk.service" <<SERVICE
[Unit]
Description=MCCB Manager Chromium kiosk
After=graphical-session.target network-online.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
Environment=DISPLAY=:0
Environment=GTK_IM_MODULE=fcitx
Environment=QT_IM_MODULE=fcitx
Environment=XMODIFIERS=@im=fcitx
Environment=XCURSOR_SIZE=24
Environment=APP_URL=https://$MCCB_KIOSK_HOST
Environment=KIOSK_MODE=$KIOSK_MODE
Environment=MAIN_GEOMETRY=$MAIN_GEOMETRY
Environment=DASHBOARD_GEOMETRY=$DASHBOARD_GEOMETRY
Environment=MAIN_SCALE=$MAIN_SCALE
Environment=DASHBOARD_SCALE=$DASHBOARD_SCALE
Environment=DISPLAY_SLEEP_MODE=$DISPLAY_SLEEP_MODE
Environment=IDLE_SLEEP_MINUTES=$IDLE_SLEEP_MINUTES
Environment=SLEEP_START_TIME=$SLEEP_START_TIME
Environment=SLEEP_END_TIME=$SLEEP_END_TIME
Environment=WAKE_GRACE_MINUTES=$WAKE_GRACE_MINUTES
Environment=ENABLE_GPU_TUNING=0
Environment=KIOSK_CERT_PIN=$KIOSK_CERT_PIN
Environment="CHROMIUM_FLAGS=--disable-gpu-vsync --ignore-certificate-errors-spki-list=$KIOSK_CERT_PIN --unsafely-treat-insecure-origin-as-secure=https://$MCCB_KIOSK_HOST"
EnvironmentFile=-%h/.config/mccb-kiosk/kiosk.env
ExecStartPre=/bin/sleep 8
ExecStartPre=-/usr/bin/xset s off
ExecStartPre=-/usr/bin/xset -dpms
ExecStartPre=-/usr/bin/xset s noblank
ExecStart=$APP_DIR/deploy/kiosk/start-kiosk.sh
ExecStopPost=-/usr/bin/pkill -u %u -f /tmp/mccb-kiosk-
KillMode=mixed
TimeoutStopSec=10
SendSIGKILL=yes
Restart=always
RestartSec=5

[Install]
WantedBy=default.target
SERVICE
      systemctl --user daemon-reload
      systemctl --user enable mccb-kiosk.service
    else
      echo "xset is not installed. Skipping kiosk service registration."
    fi
  else
    echo "Chromium is not installed. Skipping kiosk service registration."
  fi
fi

if [ "$ENABLE_SERVER" = "1" ]; then
  cat <<MSG
Setup completed.

App:
  https://$MCCB_SERVER_HOST/#/
  http://localhost:5000/#/  (this Pi only)
  https://$MCCB_SERVER_HOST/#/monitor
  http://localhost:5000/#/monitor

Kiosk display URL (this Raspberry Pi only):
  https://$MCCB_KIOSK_HOST/#/

HTTPS certificate:
  /etc/ssl/certs/mccb-manager-selfsigned.crt
  Install this certificate as trusted on client devices before using Star WebUSB over LAN.
MSG
else
  cat <<MSG
Setup completed (kiosk only, no local server).

Connected server:
  https://$MCCB_KIOSK_HOST/#/

If the server uses a self-signed HTTPS certificate, browser warnings may still
appear for embedded resources; the kiosk browser already ignores certificate
errors for this host.
MSG
fi
