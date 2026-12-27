// /pterodactyl: installs Panel + Wings on the user's VPS over SSH, using the user's Cloudflare Tunnel
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, SlashCommandBuilder } = require('discord.js');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TITLE = '🔷 Pterodactyl Installer';
const STEPS = ['Connecting to your server', 'Docker and Cloudflare Tunnel', 'Web server and database', 'Pterodactyl panel', 'Wings daemon', 'Node configuration'];
const progress = n => `${'▰'.repeat(n)}${'▱'.repeat(STEPS.length - n)}  **${Math.round((n / STEPS.length) * 100)}%**\n\n` +
  STEPS.map((s, k) => (k < n ? `🟢 ${s}` : k === n ? `🟡 **${s}**` : `⚪ ${s}`)).join('\n');
const DOMAIN = /^([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,}$/;
const cleanDomain = v => v.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/\/.*$/, '');

module.exports = ({ api, card, COLOR, installing, publish }) => {
  const env = process.env;
  const BRAND = env.BRAND_NAME || 'NovaNodes';
  const command = new SlashCommandBuilder().setName('pterodactyl').setDescription('Install Pterodactyl Panel + Wings on your VPS');
  const row = c => new ActionRowBuilder().addComponents(c);
  const footer = { text: `${BRAND} Panel • Pterodactyl Auto-Deploy` };

  const intro = i => i.reply({
    flags: 64,
    embeds: [card(TITLE, 'Set up a Cloudflare Tunnel first (one time). Your domain must be on Cloudflare.', COLOR.info).addFields(
      { name: '🔹 Step 1: Create the tunnel', value: 'Cloudflare dashboard → **Networking → Tunnels → Create Tunnel**.\nCopy the token from the `cloudflared service install` command (it starts with `eyJ`). Do not run that command yourself.' },
      { name: '🔹 Step 2: Add two routes', value: 'Open the tunnel → **Routes → Add route → Published application**.\n\n' +
        '**Panel domain** (e.g. `panel.yourdomain.com`)\nService URL: `http://localhost:80`\n\n' +
        '**Wings domain** (e.g. `node.yourdomain.com`)\nService URL: `http://localhost:8080`\n\n' +
        'Use **http**, not https. Cloudflare adds HTTPS for visitors. Use only one level before your domain.' },
      { name: '🔹 Step 3: Install', value: 'Keep these five ready: VPS IP, root password, panel domain, wings domain, tunnel token.\nThe VPS needs Ubuntu 24.04.' }).setFooter(footer)],
    components: [row(new ButtonBuilder().setCustomId('ptero:start').setLabel('Install Now').setEmoji('🔷').setStyle(ButtonStyle.Success))],
  });

  function form(i) {
    const input = (id, label, placeholder) => row(new TextInputBuilder().setCustomId(id).setLabel(label)
      .setPlaceholder(placeholder).setStyle(TextInputStyle.Short).setRequired(true));
    return i.showModal(new ModalBuilder().setCustomId('ptero:install').setTitle('Server Details').addComponents(
      input('ip', 'VPS IP address', '10.0.0.10'),
      input('password', 'Root password (used once, not saved)', 'Your root password'),
      input('panel', 'Panel domain (localhost:80)', 'panel.yourdomain.com'),
      input('node', 'Wings domain (localhost:8080)', 'node.yourdomain.com'),
      input('token', 'Cloudflare Tunnel token', 'eyJ...')));
  }

  function ssh(ip, password, remote, input, onData) {
    return new Promise(resolve => {
      let out = '', err = '';
      const child = spawn('sshpass', ['-e', 'ssh', '-o', 'StrictHostKeyChecking=no', '-o', 'UserKnownHostsFile=/dev/null',
        '-o', 'ConnectTimeout=20', '-o', 'ServerAliveInterval=30', `root@${ip}`, remote],
      { env: { PATH: env.PATH, SSHPASS: password }, timeout: 13 * 60_000 });
      child.stdin.on('error', () => {});
      child.stdin.end(input);
      child.stdout.on('data', d => { out = (out + d).slice(-4000); onData?.(String(d)); });
      child.stderr.on('data', d => { err = (err + d).slice(-1500); });
      child.on('close', code => resolve({ code, out, err }));
      child.on('error', e => resolve({ code: e.code, out, err: e.message }));
    });
  }

  const reason = r => r.code === 'ENOENT' ? 'sshpass is not installed on the bot server.'
    : r.code === 5 ? 'The root password was rejected. Check that root password login is enabled on the VPS.'
    : r.code === 255 ? 'Could not connect to the server over SSH.'
    : r.code === 3 ? 'This server is not running Ubuntu 24.04.'
    : r.code === 4 ? 'Pterodactyl is already installed on this server.'
    : r.out.match(/ERROR (.+)/)?.[1] || 'The installer stopped unexpectedly.';

  // finds which of our servers has this IP: dashboard first, then each server's config
  async function findServer(ip) {
    // a whole value ("ip": "10.0.0.5/24") or Proxmox style ip=10.0.0.5/24, never a gateway
    const match = new RegExp(`(?:\\bip=|"(?!gw|gateway)\\w*":\\s*\\[?")${ip.replace(/\./g, '\\.')}(?![\\d.])`);
    const { servers } = await api('/dashboard');
    const found = servers.find(s => match.test(JSON.stringify(s)));
    if (found) return found;
    for (const s of servers) {
      const config = await api(`/servers/${s.id}/config`).catch(() => null);
      if (config && match.test(JSON.stringify(config))) return s;
    }
    console.log('Ptero: IP not found. Sample server data:', JSON.stringify(servers[0]).slice(0, 500));
    return null;
  }

  async function install(i) {
    await i.deferReply({ flags: 64 });
    const field = id => i.fields.getTextInputValue(id);
    const ip = field('ip').trim().split('/')[0];
    const password = field('password');
    const panel = cleanDomain(field('panel')), node = cleanDomain(field('node'));
    const token = field('token').match(/eyJ[A-Za-z0-9_=-]{20,}/)?.[0];
    const show = (text, color = COLOR.info) => i.editReply({ embeds: [card(TITLE, text, color).setFooter(footer)] }).catch(() => {});
    const fail = text => show(`🔴 **Installation failed**\n\n${text}\n\nIf you need help, please contact staff.`, COLOR.error);
    // these values go into a shell command, so each one is checked strictly
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return fail('Please enter a valid IPv4 address.');
    if (!DOMAIN.test(panel) || !DOMAIN.test(node) || panel === node) return fail('Enter two different domains, like `panel.yourdomain.com` and `node.yourdomain.com`.');
    if (!token) return fail('The tunnel token is not valid. It starts with `eyJ`.');
    const server = await findServer(ip);
    if (!server) return fail('This IP does not belong to one of our servers.');
    if (server.is_suspended) return fail('This server is suspended.');
    if (installing.has(server.id) || installing.size >= 2) return fail('Another installation is running. Please try again in a few minutes.');

    installing.add(server.id); // also pauses auto stop for this server
    try {
      await show(progress(0));
      const check = await ssh(ip, password, '. /etc/os-release; [ "$VERSION_ID" = 24.04 ] || exit 3; [ ! -e /var/www/pterodactyl/.env ] || exit 4', '');
      if (check.code !== 0) return await fail(reason(check));
      const email = `admin@${panel.split('.').slice(-2).join('.')}`;
      const pass = `${randomBytes(9).toString('hex')}Aa1`;
      const vars = `IP=${ip} ADMIN_EMAIL=${email} ADMIN_PASS=${pass} PANEL_DOMAIN=${panel} NODE_DOMAIN=${node} TUNNEL_TOKEN=${token}`;
      const r = await ssh(ip, password, `${vars} bash -s`, fs.readFileSync(path.join(__dirname, 'ptero.sh')), text => {
        const step = [...text.matchAll(/STEP (\d)\/5/g)].pop();
        if (step) show(progress(Number(step[1])));
      });
      if (r.code !== 0) { console.error('Ptero install:', ip, r.code, r.err); return await fail(reason(r)); }

      const url = `https://${panel}/`;
      const done = card('🎉 Your Pterodactyl Panel is Ready!', 'Your Pterodactyl Panel + Wings installation has completed successfully.', COLOR.info)
        .addFields(
          { name: '🔗 Panel URL', value: url },
          { name: '📧 Admin Email', value: `\`${email}\`` },
          { name: '🔑 Admin Password', value: `\`${pass}\`` },
          { name: '🌐 Wings FQDN', value: `\`${node}\`` },
          { name: '⚠️ Next Steps', value: '1. Log in to your panel with the credentials above and change the password.\n' +
            `2. In Cloudflare **Networking → Tunnels → Routes**, make sure you have:\n\`${panel}\` → \`http://localhost:80\`\n\`${node}\` → \`http://localhost:8080\`\n` +
            '3. Your Wings node should connect automatically within 2 minutes.' })
        .setFooter(footer);
      const message = { embeds: [done], components: [row(new ButtonBuilder().setLabel('Open Panel').setStyle(ButtonStyle.Link).setURL(url))] };
      try {
        await i.user.send(message);
        await show('🟢 **Installation complete.**\n\nYour login details have been sent to you by direct message.', COLOR.ok);
      } catch {
        done.addFields({ name: 'Delivery', value: 'We could not send you a direct message. Save these details now.' });
        await i.editReply(message).catch(() => {});
      }
      await publish(card('🔷 Pterodactyl Installed', `${i.user} set up Pterodactyl on server #${server.id}.`, COLOR.ok));
    } catch (e) {
      console.error('Ptero:', e.message);
      await fail('Something went wrong.');
    } finally {
      installing.delete(server.id);
    }
  }

  async function interaction(i) {
    if (i.isChatInputCommand?.() && i.commandName === 'pterodactyl') { await intro(i); return true; }
    if (i.customId === 'ptero:start') { await form(i); return true; }
    if (i.customId === 'ptero:install') { await install(i); return true; }
    return false;
  }

  return { command, interaction };
};
