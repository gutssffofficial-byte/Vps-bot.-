# VPS Manager Bot

Discord bot for managing VPS servers on an Atyro (ALPM) panel, with automatic resource limits, anti-mining protection, giveaways and a Pterodactyl installer.

## Installation (Ubuntu / Debian)

```bash
git clone https://github.com/gutssffofficial-byte/Vps-bot.-.git
cd Vps-bot.-
chmod +x install.sh
sudo ./install.sh
sudo apt install -y sshpass
```

The installer asks for the bot token, server ID, admin IDs, panel URL, API key and brand name. Run it again to change any value.

Invite the bot with the `bot` and `applications.commands` scopes, give it **Manage Server**, and turn on **Server Members Intent**. API key scopes: `vps:read`, `vps:write`, `vps:power`, `templates:read`, `templates:deploy`, `nodes:read`, `users:read`, `users:write`.

## Commands

IDs listed in `ADMIN_IDS` can use every command. Admins added with `/admin add` can only use `newuser`, `create` and `templates`.

| Command | Description |
|---|---|
| `/vps list` · `usage` · `templates` · `nodes` | Overview |
| `/vps newuser` | New panel account and server, logins sent by DM |
| `/vps create` | Server for an existing account |
| `/vps suspend` · `unsuspend` | Manage suspension |
| `/vps relocate` | Redeploy on another node (data and IP are not transferred) |
| `/vps delete` | Permanently delete (VMID confirmation required) |
| `/vps stopall` · `stopidle` · `startall` | Bulk stop and start |
| `/vps suspendall` · `unsuspendall` | Maintenance mode |
| `/vps limits` · `exempt` | Change limits, protect a server |
| `/vps announce` | DM all members of a role |
| `/vps setchannel` · `livestatus` | Activity log and live node status |
| `/admin add` · `remove` · `list` | Manage VPS admins |

## Rewards

| Command | Description |
|---|---|
| `/vps happyhour` | Invites count double |
| `/vps createcode` · `deletecode` | Redeem codes |
| `/vps codedrop` | One-time giveaway code in a channel |
| `/redeem` | Claim a VPS with a code |
| `/invites` | Your invite progress |

## Automatic protection

| Setting | Default | Meaning |
|---|---|---|
| `CPU_LIMIT` / `RAM_LIMIT` | 40 | Stop above this percentage (0 = off) |
| `LIMIT_MINUTES` | 7 | Consecutive minutes before stopping |
| `MINER_CPU` / `MINER_MINUTES` | 90 / 3 | Suspected mining rule |
| `LIMIT_ACTION` | stop | `alert` only notifies admins |
| `EXEMPT_IDS` | empty | Server IDs to skip |

Settings are in `/opt/atyro-bot/.env`. After editing, run `sudo systemctl restart atyro-bot`.

## Pterodactyl

`/pterodactyl` installs the panel and Wings on a member's VPS and sends the login by DM. It asks for the VPS IP, root password, panel domain, wings domain and Cloudflare Tunnel token.

| Domain | Cloudflare service URL |
|---|---|
| Panel | `http://localhost:80` |
| Wings | `http://localhost:8080` |

The VPS needs a fresh Ubuntu 24.04 install with root password login. LXC also needs `nesting=1,keyctl=1` on the node. Game ports are not carried by the tunnel.

## Node protection (optional)

`antiminer.sh` and `ramguard.sh` run on the Proxmox node (LXC only):

```bash
sudo install -m 755 antiminer.sh /usr/local/bin/antiminer.sh
echo '* * * * * root /usr/local/bin/antiminer.sh' | sudo tee /etc/cron.d/antiminer
```

## Update

```bash
cd ~/Vps-bot.-
git pull
sudo cp *.js ptero.sh /opt/atyro-bot/
sudo systemctl restart atyro-bot
```

Logs: `journalctl -u atyro-bot -f`
