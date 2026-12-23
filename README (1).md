# 🖥️ Atyro VPS Discord Bot

Discord se apne Atyro (ALPM) panel ke VPS manage karo: create, suspend, unsuspend, relocate aur delete.

**Repository:** https://github.com/gutssffofficial-byte/Vps-bot.-

## Requirements

- Ubuntu ya Debian server (systemd aur root/sudo access ke saath)
- Chalu Atyro ALPM panel aur uski API key
- Discord bot token ([Developer Portal](https://discord.com/developers/applications))

## Installation

```bash
git clone https://github.com/gutssffofficial-byte/Vps-bot.-.git
cd Vps-bot.-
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

Sirf `ADMIN_IDS` wale commands chala sakte hain. Naya admin ya nayi API key daalne ke liye `sudo ./install.sh` dobara chalao (Enter dabane se purani value rehti hai).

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

## Dropdown aur Auto Limit

`template` aur VPS `id` options me dropdown aata hai (VMID ke saath). `delete` me VMID safety ke liye khud type karna hota hai.

Bot har running VPS ka CPU/RAM check karta hai. Limit se upar lagataar rehne par VPS **suspend** hota hai aur admins ko DM jata hai. Wapas chalu karne ke liye `/vps unsuspend`.

| Setting | Default | Matlab |
|---|---|---|
| `CPU_LIMIT` | 30 | CPU % limit, `0` = band |
| `RAM_LIMIT` | 30 | RAM % limit, `0` = band |
| `LIMIT_MINUTES` | 5 | Kitni der upar rahe tab action |
| `LIMIT_ACTION` | suspend | `suspend` ya `alert` (sirf DM) |
| `EXEMPT_IDS` | khali | In VPS IDs ko check mat karo (comma se alag) |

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
| Slash commands nahi dikh rahe | `GUILD_ID`, invite scopes |
| "Permission nahi hai" | Aapki ID `ADMIN_IDS` me hai ya nahi |
| 401 / 403 error | API key, scopes, IP whitelist |
| DM fail | User ke Discord DM settings |
| Create/relocate timeout | Dobara chalane se pehle `/vps list` dekho |

## 🔒 Security

- `.env` ya API key kabhi GitHub pe upload mat karo.
- Key leak ho jaye to turant revoke karke nayi banao.
- API key pe sirf bot server ka IP whitelist karo.
