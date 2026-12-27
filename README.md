NovaNodes VPS Bot

A Discord bot that runs a VPS hosting service on an Atyro (ALPM) panel: deployments, resource protection, giveaways and one-click Pterodactyl.

Files

File 	Runs on 	Purpose
bot.js 	Bot server 	Main bot
accounts.js 	Bot server 	Automatic panel accounts
rewards.js 	Bot server 	Invites, codes, live status
ptero.js, ptero.sh 	Bot server 	Pterodactyl installer
install.sh, update.sh 	Bot server 	Setup and updates
antiminer.sh, ramguard.sh 	Proxmox node 	Optional node protection

Installation (Ubuntu / Debian)

git clone https://github.com/gutssffofficial-byte/Vps-bot.-.git
cd Vps-bot.-
chmod +x install.sh
sudo ./install.sh
sudo apt install -y sshpass   # needed for /pterodactyl

The installer asks for the bot token, server ID, admin IDs, panel URL, API key and brand name.

Discord setup

• Invite the bot with the bot and applications.commands scopes.
• Turn on Server Members Intent in the Developer Portal (invites and announcements).
• Give the bot Manage Server, Send Messages, Embed Links and Read Message History.

Panel API key scopes: vps:read, vps:write, vps:power, templates:read, templates:deploy, nodes:read, users:read, users:write

Roles

• Master admin (ADMIN_IDS): every command.
• VPS admin (added with /admin add): only /vps newuser, /vps create and /vps templates.

Commands

Servers

Command 	Description
/vps newuser 	New panel account (novauser-N@gmail.com) and server, logins sent by DM
/vps create 	Server for an existing account
/vps list · usage · templates · nodes 	Overview
/vps suspend · unsuspend 	Suspension
/vps relocate 	New server on another node (data and IP are not copied)
/vps delete 	Permanent delete (VMID confirmation)

Bulk and maintenance

Command 	Description
/vps stopall · stopidle 	Stop all or idle servers (preview first, then confirm: True)
/vps startall 	Start what stopall / stopidle stopped
/vps suspendall · unsuspendall 	Maintenance; restores only what it suspended
/vps limits 	Show or change CPU %, RAM % and minutes
/vps exempt 	Protect or unprotect a server
/vps announce 	DM all members of a role
/vps setchannel · livestatus 	Activity channel and live node board
/admin add · remove · list 	Manage VPS admins

Rewards

Command 	Description
/vps happyhour 	Double invites for a set time (0 ends it)
/vps createcode · deletecode 	Redeem codes with plan, uses and expiry
/vps codedrop 	One-time giveaway code in a channel
/redeem 	Members claim a VPS
/invites 	Members see their invite progress

Accounts younger than 7 days and re-joins do not count. Invite DMs are limited to 20 per hour. Members with the blocked role cannot claim code drops.

Automatic protection

• A server above the CPU or RAM limit for the set minutes is stopped (default 40% for 7 minutes).
• CPU at 90% or more for 3 minutes is treated as suspected mining.
• Exempt and suspended servers are skipped. The bot's own server is skipped when its hostname or IP matches.

Pterodactyl (/pterodactyl)

The member gives: VPS IP, root password, panel domain, wings domain and Cloudflare Tunnel token. The panel login arrives by DM.

1. Cloudflare → Networking → Tunnels → Create Tunnel, then copy the token.
2. Add two published application routes:
Domain 	Service URL
Panel, e.g. panel.example.com 	http://localhost:80
Wings, e.g. node.example.com 	http://localhost:8080

The VPS needs

• A fresh Ubuntu 24.04 install.
• Root password login over SSH.
• For LXC, on the Proxmox node: pct set <VMID> --features nesting=1,keyctl=1, then restart the VPS.

Ports 25565–25575 are added to the node. The tunnel does not carry game traffic, so players need port forwarding or a service such as playit.gg.

Optional node scripts (Proxmox, LXC only)

# stop containers running known miners
sudo install -m 755 antiminer.sh /usr/local/bin/antiminer.sh
echo '* * * * * root /usr/local/bin/antiminer.sh' | sudo tee /etc/cron.d/antiminer

# stop the heaviest container when host RAM reaches 75%
sudo install -m 755 ramguard.sh /usr/local/bin/ramguard.sh
echo '* * * * * root /usr/local/bin/ramguard.sh' | sudo tee /etc/cron.d/ramguard

Set exemptions and limits inside each script.

Settings (/opt/atyro-bot/.env)

Setting 	Default 	Meaning
DISCORD_TOKEN, GUILD_ID, ADMIN_IDS, PANEL_URL, ATYRO_API_KEY 	required 	Basic setup
BRAND_NAME 	NovaNodes 	Shown in messages
CPU_LIMIT / RAM_LIMIT / LIMIT_MINUTES 	40 / 40 / 7 	Auto stop (/vps limits overrides)
MINER_CPU / MINER_MINUTES 	90 / 3 	Mining rule
LIMIT_ACTION 	stop 	alert only notifies admins
EXEMPT_IDS 	empty 	Server IDs to skip
EMAIL_START 	13 	First account number
BLOCKED_ROLE_ID 	1553365487889547304 	Role that cannot claim drops
INVITE_DM_PER_HOUR 	20 	Invite DM cap

After editing: sudo systemctl restart atyro-bot

Update

cd ~/Vps-bot.-
sudo bash update.sh

Troubleshooting

Problem 	What to check
Commands missing 	Update, then restart the bot
No CPU/RAM data 	/vps usage shows the last error
Redeem fails 	journalctl -u atyro-bot | grep "Redeem:"
Invites not counted 	Server Members Intent and Manage Server
Pterodactyl: password rejected 	Enable root password login on the VPS
Pterodactyl: already installed 	Reinstall the VPS
Bot quarantined by Discord 	Stop mass DMs and file an appeal

Logs: journalctl -u atyro-bot -f

Security

• Never upload .env, tokens or API keys to GitHub.
• Revoke and replace any key that has been shared.
