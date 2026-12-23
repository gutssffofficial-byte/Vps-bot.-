#!/usr/bin/env bash
# Atyro VPS Bot installer (Ubuntu/Debian)
set -euo pipefail

APP=atyro-bot
DIR=/opt/$APP

[[ $EUID -eq 0 ]] || { echo "Please run: sudo ./install.sh"; exit 1; }
command -v apt-get >/dev/null || { echo "Only Ubuntu/Debian is supported"; exit 1; }
cd "$(dirname "$(readlink -f "$0")")"

node_ok() {
  command -v node >/dev/null && command -v npm >/dev/null &&
  node -e 'const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>20||(a===20&&b>=6)?0:1)'
}

if ! node_ok; then
  echo ">> Installing Node.js 22..."
  apt-get update
  apt-get install -y curl ca-certificates
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash -
  apt-get install -y nodejs
fi

id "$APP" &>/dev/null || useradd --system --no-create-home --shell /usr/sbin/nologin "$APP"

echo ">> Copying files..."
mkdir -p "$DIR"
[[ -f package.json ]] || echo '{"dependencies":{"discord.js":"^14.16.0"}}' > package.json
cp bot.js package.json "$DIR/"
(cd "$DIR" && npm install --omit=dev)

# --- settings ---
ENV=$DIR/.env
KEYS='DISCORD_TOKEN|GUILD_ID|ADMIN_IDS|PANEL_URL|ATYRO_API_KEY|BRAND_NAME'
old() { [[ -f $ENV ]] && sed -n "s/^$1=//p" "$ENV" | tail -n1 || true; }
valid() {
  case $1 in
    GUILD_ID) [[ $2 =~ ^[0-9]+$ ]] ;;
    ADMIN_IDS) [[ $2 =~ ^[0-9][0-9,\ ]*$ ]] ;;
    PANEL_URL) [[ $2 == http* ]] ;;
    ATYRO_API_KEY) [[ $2 == atyro_live_* ]] ;;
    *) [[ -n $2 ]] ;;
  esac
}
ask() {  # ask VAR "Question" [secret]
  local cur val
  cur=$(old "$1"); cur=${cur:-${4:-}}
  while true; do
    if [[ ${3:-} == secret ]]; then
      read -rsp "$2${cur:+ [Enter = keep current]}: " val; echo
    else
      read -rp "$2${cur:+ [$cur]}: " val
    fi
    val=${val:-$cur}
    valid "$1" "$val" && break
    echo "   Invalid value, please try again"
  done
  printf '%s=%s\n' "$1" "$val" >> "$ENV.tmp"
}

echo
echo "=== Bot Settings ==="
umask 077
if [[ -f $ENV ]]; then grep -vE "^($KEYS)=" "$ENV" > "$ENV.tmp" || true; else : > "$ENV.tmp"; fi
ask DISCORD_TOKEN "1) Discord bot token" secret
ask GUILD_ID "2) Discord server ID"
ask ADMIN_IDS "3) Admin user IDs (comma separated)"
ask PANEL_URL "4) Panel URL"
ask ATYRO_API_KEY "5) Atyro API key" secret
ask BRAND_NAME "6) Your hosting brand name" "" "VPS Hosting"
mv "$ENV.tmp" "$ENV"
umask 022
# --- end settings ---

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
  echo "✅ Bot is running. Logs: journalctl -u $APP -f"
else
  echo "❌ Bot failed to start:"; journalctl -u "$APP" -n 20 --no-pager; exit 1
fi
