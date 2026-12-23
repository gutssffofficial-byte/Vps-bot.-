# 🖥️ Atyro VPS Discord Bot

Discord se apne Atyro (ALPM) panel ke VPS manage karo: create, suspend, unsuspend, relocate aur delete.

## Requirements

- Ubuntu ya Debian server (systemd aur root/sudo access ke saath)
- Chalu Atyro ALPM panel aur uski API key
- Discord bot token ([Developer Portal](https://discord.com/developers/applications))

## Installation

```bash
git clone https://github.com/USERNAME/atyro-bot.git
cd atyro-bot
chmod +x install.sh
sudo ./install.sh
```

Installer zaroorat ho to Node.js 22 install karta hai, settings poochta hai aur `atyro-bot` service bana deta hai.

Bot ko apne Discord server me `bot` aur `applications.commands` scopes ke saath invite karo.

## Configuration

| Setting | Matlab |
|---|---|
| `DISCORD_TOKEN` | Discord bot token |
| `GUILD_ID` | Discord server ID |
| `ADMIN_IDS` | Admin user IDs, comma se alag |
| `PANEL_URL` | Panel ka URL (HTTPS recommended), end me `/api` mat lagao |
| `ATYRO_API_KEY` | Panel API key |

API key ke scopes: `vps:read`, `vps:write`, `vps:power`, `templates:read`, `templates:deploy`, `nodes:read`, `users:read`

Settings badalne ke liye:

```bash
sudo nano /opt/atyro-bot/.env
sudo systemctl restart atyro-bot
```

## Commands

Command chalane wale ki ID `ADMIN_IDS` me honi chahiye. Commands by default sirf server Administrators ko dikhte hain (Server Settings → Integrations se badal sakte ho).

| Command | Kaam |
|---|---|
| `/vps list [search]` | VPS list |
| `/vps templates` | Templates, unke node aur free IPs |
| `/vps nodes` | Node status |
| `/vps create member email template name [cores] [ram] [disk] [days]` | User ko naya VPS (RAM MB me, disk GB me) |
| `/vps suspend id [reason]` | VPS suspend |
| `/vps unsuspend id` | VPS unsuspend |
| `/vps relocate id template member` | Dusri node pe naya VPS |
| `/vps delete id confirm_vmid` | VPS permanently delete |

`create` se pehle user ka panel account usi email se bana hona chahiye.

## ⚠️ Relocate kaise kaam karta hai

Ye live migration **nahi** hai. Target node ke template se naya VPS banta hai, **data aur IP transfer nahi hote**.

1. `/vps relocate` chalao.
2. Data purane VPS se naye pe copy karo.
3. Naya VPS check karo.
4. Uske baad hi purana `/vps delete` karo.

## Update aur Logs

```bash
git pull && sudo ./install.sh
journalctl -u atyro-bot -f
```

## Uninstall

```bash
sudo systemctl disable --now atyro-bot
sudo rm /etc/systemd/system/atyro-bot.service
sudo rm -rf /opt/atyro-bot
sudo userdel atyro-bot
sudo systemctl daemon-reload
```

## Troubleshooting

| Problem | Check karo |
|---|---|
| Slash commands nahi dikh rahe | `GUILD_ID`, invite scopes, Administrator permission |
| "Permission nahi hai" | Aapki ID `ADMIN_IDS` me hai ya nahi |
| 401 / 403 error | API key, scopes, IP whitelist |
| DM fail | User ke Discord DM settings |
| Create/relocate timeout | Dobara chalane se pehle `/vps list` dekho |

## 🔒 Security

- `.env` ya API key kabhi GitHub pe upload mat karo.
- Key leak ho jaye to turant revoke karke nayi banao.
- API key pe sirf bot server ka IP whitelist karo.
