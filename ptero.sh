#!/usr/bin/env bash
# Pterodactyl Panel + Wings on Ubuntu 24.04, no questions asked. Uses the VPS IP over http.
{ # the braces make bash read the whole script first (it is piped over SSH)
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive COMPOSER_ALLOW_SUPERUSER=1
IP=${IP:-$(hostname -I | awk '{print $1}')}
ADMIN_EMAIL=${ADMIN_EMAIL:-admin@novanodes.local}
ADMIN_PASS=${ADMIN_PASS:-$(openssl rand -hex 8)Aa1}
die() { echo "ERROR $*"; exit 1; }
# with a domain (Cloudflare Tunnel) everything is https; without one it uses the IP
URL="http://$IP"; FQDN="$IP"; SCHEME=http; PROXY=0; NPORT=8080
if [[ -n ${TUNNEL_TOKEN:-} ]]; then URL="https://$PANEL_DOMAIN"; FQDN="$NODE_DOMAIN"; SCHEME=https; PROXY=1; NPORT=443; fi

[[ $EUID -eq 0 ]] || die "Run as root."
. /etc/os-release
[[ $ID == ubuntu && $VERSION_ID == 24.04 ]] || die "Ubuntu 24.04 is required."
[[ ! -e /var/www/pterodactyl/.env ]] || die "Pterodactyl is already installed on this server."

echo "STEP 1/5 Installing Docker"
apt-get update -qq
apt-get install -y -qq curl ca-certificates tar openssl >/dev/null
command -v docker >/dev/null || curl -sSL https://get.docker.com/ | CHANNEL=stable bash >/dev/null
systemctl enable --now docker >/dev/null 2>&1 || true
docker run --rm hello-world >/dev/null 2>&1 || die "Docker cannot run here. Staff must enable nesting=1,keyctl=1 for this VPS."

arch=$([[ $(uname -m) == x86_64 ]] && echo amd64 || echo arm64)
if [[ -n ${TUNNEL_TOKEN:-} ]]; then
  curl -sSL -o /tmp/cloudflared.deb "https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-$arch.deb"
  dpkg -i /tmp/cloudflared.deb >/dev/null
  cloudflared service uninstall >/dev/null 2>&1 || true
  cloudflared service install "$TUNNEL_TOKEN" >/dev/null 2>&1 || die "The Cloudflare Tunnel token was not accepted."
  sleep 5
  systemctl is-active --quiet cloudflared || die "Cloudflare Tunnel did not start. Check the token."
fi

echo "STEP 2/5 Installing web server and database"
apt-get install -y -qq nginx mariadb-server redis-server php8.3-{cli,fpm,gd,mysql,mbstring,bcmath,xml,curl,zip} unzip cron >/dev/null
systemctl enable --now mariadb redis-server php8.3-fpm nginx cron >/dev/null 2>&1
curl -sS https://getcomposer.org/installer | php -- --install-dir=/usr/local/bin --filename=composer >/dev/null

echo "STEP 3/5 Installing the panel"
mkdir -p /var/www/pterodactyl && cd /var/www/pterodactyl
curl -sSL https://github.com/pterodactyl/panel/releases/latest/download/panel.tar.gz | tar -xz
chmod -R 755 storage/* bootstrap/cache/
DBPASS=$(openssl rand -hex 16)
mariadb <<SQL
CREATE DATABASE IF NOT EXISTS panel;
CREATE USER IF NOT EXISTS 'pterodactyl'@'127.0.0.1' IDENTIFIED BY '$DBPASS';
ALTER USER 'pterodactyl'@'127.0.0.1' IDENTIFIED BY '$DBPASS';
GRANT ALL PRIVILEGES ON panel.* TO 'pterodactyl'@'127.0.0.1';
SQL
cp .env.example .env
composer install --no-dev --optimize-autoloader --no-interaction -q
php artisan key:generate --force
php artisan p:environment:setup --author="$ADMIN_EMAIL" --url="$URL" --timezone=Asia/Kolkata \
  --cache=redis --session=redis --queue=redis --redis-host=127.0.0.1 --redis-pass=null --redis-port=6379 --settings-ui=true --no-interaction
php artisan p:environment:database --host=127.0.0.1 --port=3306 --database=panel --username=pterodactyl --password="$DBPASS" --no-interaction
[[ -z ${TUNNEL_TOKEN:-} ]] || echo "TRUSTED_PROXIES=*" >> .env
php artisan migrate --seed --force
php artisan p:user:make --email="$ADMIN_EMAIL" --username=admin --name-first=Admin --name-last=User --password="$ADMIN_PASS" --admin=1 --no-interaction
chown -R www-data:www-data /var/www/pterodactyl
echo "* * * * * www-data php /var/www/pterodactyl/artisan schedule:run >/dev/null 2>&1" > /etc/cron.d/pterodactyl

cat > /etc/systemd/system/pteroq.service <<'UNIT'
[Unit]
Description=Pterodactyl Queue Worker
After=redis-server.service
[Service]
User=www-data
Restart=always
ExecStart=/usr/bin/php /var/www/pterodactyl/artisan queue:work --queue=high,standard,low --sleep=3 --tries=3
[Install]
WantedBy=multi-user.target
UNIT

cat > /etc/nginx/sites-available/pterodactyl.conf <<'NGINX'
server {
    listen 80 default_server;
    server_name _;
    root /var/www/pterodactyl/public;
    index index.php;
    client_max_body_size 100m;
    location / { try_files $uri $uri/ /index.php?$query_string; }
    location ~ \.php$ {
        include snippets/fastcgi-php.conf;
        fastcgi_pass unix:/run/php/php8.3-fpm.sock;
        fastcgi_param PHP_VALUE "upload_max_filesize=100M \n post_max_size=100M";
    }
    location ~ /\.ht { deny all; }
}
NGINX
rm -f /etc/nginx/sites-enabled/default
ln -sf /etc/nginx/sites-available/pterodactyl.conf /etc/nginx/sites-enabled/
systemctl restart nginx

echo "STEP 4/5 Installing Wings"
curl -sSL -o /usr/local/bin/wings "https://github.com/pterodactyl/wings/releases/latest/download/wings_linux_$arch"
chmod u+x /usr/local/bin/wings
cat > /etc/systemd/system/wings.service <<'UNIT'
[Unit]
Description=Pterodactyl Wings
After=docker.service
Requires=docker.service
StartLimitIntervalSec=0
[Service]
User=root
WorkingDirectory=/etc/pterodactyl
LimitNOFILE=4096
ExecStart=/usr/local/bin/wings
Restart=on-failure
RestartSec=15
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable --now pteroq >/dev/null 2>&1

echo "STEP 5/5 Connecting Wings to the panel"
mem=$(( $(free -m | awk '/^Mem:/{print $2}') - 768 )); (( mem > 512 )) || mem=512
disk=$(( $(df -m --output=size / | tail -n1) - 4096 )); (( disk > 1024 )) || disk=1024
last_number() { grep -oE '[0-9]+' | tail -n1; }
loc=$(php artisan p:location:make --short=nova --long="NovaNodes" --no-interaction | last_number)
node=$(php artisan p:node:make --name=NovaNode --description="NovaNodes node" --locationId="$loc" --fqdn="$FQDN" \
  --public=1 --scheme="$SCHEME" --proxy="$PROXY" --maintenance=0 --maxMemory="$mem" --overallocateMemory=0 --maxDisk="$disk" \
  --overallocateDisk=0 --uploadSize=100 --daemonListeningPort="$NPORT" --daemonSFTPPort=2022 \
  --daemonBase=/var/lib/pterodactyl/volumes --no-interaction | last_number)
for port in $(seq 25565 25575); do
  mariadb panel -e "INSERT INTO allocations (node_id, ip, port, created_at, updated_at) VALUES ($node, '$IP', $port, NOW(), NOW())"
done
mkdir -p /etc/pterodactyl
php artisan p:node:configuration "$node" > /etc/pterodactyl/config.yml
if [[ -n ${TUNNEL_TOKEN:-} ]]; then
  # the tunnel sends the wings domain to port 8080; visitors still use 443
  sed -i 's/^\( *\)port: 443$/\1port: 8080/' /etc/pterodactyl/config.yml
  printf '\nignore_panel_config_updates: true\n' >> /etc/pterodactyl/config.yml
fi
systemctl enable --now wings >/dev/null 2>&1
sleep 5
# with a tunnel, wings keeps retrying until the routes exist
systemctl is-active --quiet wings || [[ -n ${TUNNEL_TOKEN:-} ]] || die "Wings did not start. Run: journalctl -u wings -n 30"
echo "DONE $URL  Login: $ADMIN_EMAIL  Password: $ADMIN_PASS"
exit 0
}
