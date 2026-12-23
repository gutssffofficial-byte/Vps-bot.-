# VPS Manager Bot

Discord bot for managing VPS servers on an Atyro (ALPM) panel, with automatic resource limits and anti-mining protection.

## Installation (Ubuntu / Debian)

```bash
git clone https://github.com/gutssffofficial-byte/Vps-bot.-.git
cd Vps-bot.-
chmod +x install.sh
sudo ./install.sh
```

The installer asks for the bot token, server ID, admin IDs, panel URL, API key and brand name. Run it again to change any value.

Invite the bot with the `bot` and `applications.commands` scopes. API key scopes: `vps:read`, `vps:write`, `vps:power`, `templates:read`, `templates:deploy`, `nodes:read`, `users:read`.

## Commands

Only IDs listed in `ADMIN_IDS` can use them.

| Command | Description |
|---|---|
| `/vps list` · `templates` · `nodes` | Overview |
| `/vps create` | Deploy a server and send login details by DM |
| `/vps suspend` · `unsuspend` | Manage suspension |
| `/vps relocate` | Redeploy on another node (data and IP are not transferred) |
| `/vps delete` | Permanently delete (VMID confirmation required) |

## Automatic protection

| Setting | Default | Meaning |
|---|---|---|
| `CPU_LIMIT` / `RAM_LIMIT` | 40 | Stop above this percentage (0 = off) |
| `LIMIT_MINUTES` | 7 | Consecutive minutes before stopping |
| `MINER_CPU` / `MINER_MINUTES` | 90 / 3 | Suspected mining rule |
| `LIMIT_ACTION` | stop | `alert` only notifies admins |
| `EXEMPT_IDS` | empty | Server IDs to skip |

Edit `/opt/atyro-bot/.env`, then run `sudo systemctl restart atyro-bot`. A stopped server is not suspended, so its owner can start it again.

## Node anti-miner (LXC only)

Run on each Proxmox node:

```bash
sudo install -m 755 antiminer.sh /usr/local/bin/antiminer.sh
echo '* * * * * root /usr/local/bin/antiminer.sh' | sudo tee /etc/cron.d/antiminer
```

It detects known miner processes and stratum URLs. Renamed miners and KVM guests are not covered.

## Logs

```bash
journalctl -u atyro-bot -f
journalctl -t antiminer
```
