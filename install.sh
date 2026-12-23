#!/usr/bin/env bash
# Atyro VPS Bot installer (Ubuntu/Debian)
set -euo pipefail

APP=atyro-bot
DIR=/opt/$APP

[[ $EUID -eq 0 ]] || { echo "sudo ./install.sh se chalao"; exit 1; }
command -v apt-get >/dev/null || { echo "Sirf Ubuntu/Debian support hai"; exit 1; }
cd "$(dirname "$(readlink -f "$0")")"

node_ok() {
  command -v node >/dev/null && command -v npm >/dev/null &&
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=6)?0:1)'
}

if ! node_ok; then
  echo ">> Node.js 22 install ho raha hai..."
  apt-get update
  apt-get install -y curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

id "$APP" &>/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin "$APP"

echo ">> Files copy ho rahi hain..."
mkdir -p "$DIR"
cp bot.js package.json "$DIR/"
(cd "$DIR" && npm install --omit=dev)

ask() {  # ask VAR "Question" [secret]
  local val=""
  while [[ -z $val ]]; do
    if [[ ${3:-} == secret ]]; then read -rsp "$2: " val; echo; else read -rp "$2: " val; fi
  done
  printf '%s=%s\n' "$1" "$val" >> "$DIR/.env.tmp"
}

if [[ ! -f $DIR/.env ]]; then
  umask 077
  : > "$DIR/.env.tmp"
  ask DISCORD_TOKEN "Discord bot token" secret
  ask GUILD_ID "Discord server (guild) ID"
  ask ADMIN_IDS "Admin Discord IDs (comma se alag)"
  ask PANEL_URL "Panel URL (https://panel.example.com)"
  ask ATYRO_API_KEY "Nayi Atyro API key" secret
  mv "$DIR/.env.tmp" "$DIR/.env"
  umask 022
else
  echo ">> Purani .env mil gayi, wahi use hogi"
fi

cat > /etc/systemd/system/$APP.service <<UNIT
[Unit]
Description=Atyro VPS Discord Bot
After=network-online.target
Wants=network-online.target

[Service]
User=$APP
WorkingDirectory=$DIR
EnvironmentFile=$DIR/.env
ExecStart=$(command -v node) $DIR/bot.js
Restart=always
RestartSec=5
NoNewPrivileges=true

[Install]
WantedBy=multi-user.target
UNIT

systemctl daemon-reload
systemctl enable "$APP"
systemctl restart "$APP"
sleep 3

if systemctl is-active --quiet "$APP"; then
  echo "✅ Bot chal raha hai. Logs: journalctl -u $APP -f"
else
  echo "❌ Bot start nahi hua:"; journalctl -u "$APP" -n 20 --no-pager; exit 1
fi
