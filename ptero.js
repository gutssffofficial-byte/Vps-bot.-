// /pterodactyl: installs Panel + Wings on the user's VPS over SSH, with an automatic Cloudflare domain if configured
const { ActionRowBuilder, ButtonBuilder, ButtonStyle, ModalBuilder, TextInputBuilder, TextInputStyle, SlashCommandBuilder } = require('discord.js');
const { spawn } = require('node:child_process');
const { randomBytes } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const TITLE = '🔷 Pterodactyl Installer';
const STEPS = ['Connecting to your server', 'Docker engine', 'Web server and database', 'Pterodactyl panel', 'Wings daemon', 'Node configuration'];
const progress = n => `${'▰'.repeat(n)}${'▱'.repeat(STEPS.length - n)}  **${Math.round((n / STEPS.length) * 100)}%**\n\n` +
  STEPS.map((s, k) => (k < n ? `🟢 ${s}` : k === n ? `🟡 **${s}**` : `⚪ ${s}`)).join('\n');

module.exports = ({ api, card, COLOR, installing, publish }) => {
  const env = process.env;
  const autoDomain = Boolean(env.CF_API_TOKEN && env.CF_ACCOUNT_ID && env.CF_ZONE_ID && env.CF_DOMAIN);
  const command = new SlashCommandBuilder().setName('pterodactyl').setDescription('Install Pterodactyl Panel + Wings on your VPS');
  const row = c => new ActionRowBuilder().addComponents(c);

  const intro = i => i.reply({
    flags: 64,
    embeds: [card(TITLE, 'Set up your own game server panel in one go.', COLOR.info).addFields(
      { name: '🔹 What you get', value: '• Pterodactyl Panel\n• Wings daemon and node\n• Game ports 25565–25575' },
      { name: '🔹 Requirements', value: '• Ubuntu 24.04 VPS\n• Root password\n• About 10 minutes', inline: true },
      { name: '🔹 Address', value: autoDomain ? 'Free domain with HTTPS, created automatically' : 'Your VPS IP (HTTP)', inline: true })],
    components: [row(new ButtonBuilder().setCustomId('ptero:start').setLabel('Install Now').setEmoji('🔷').setStyle(ButtonStyle.Success))],
  });

  function form(i) {
    const input = (id, label) => row(new TextInputBuilder().setCustomId(id).setLabel(label).setStyle(TextInputStyle.Short).setRequired(true));
    return i.showModal(new ModalBuilder().setCustomId('ptero:install').setTitle('Server Details')
      .addComponents(input('ip', 'VPS IP address'), input('password', 'Root password (used once, not saved)')));
  }

  async function cf(url, method = 'GET', body) {
    const res = await fetch(`https://api.cloudflare.com/client/v4${url}`, {
      method, headers: { Authorization: `Bearer ${env.CF_API_TOKEN}`, 'Content-Type': 'application/json' },
      body: body && JSON.stringify(body), signal: AbortSignal.timeout(20_000),
    });
    const data = await res.json().catch(() => ({}));
    if (!data.success) throw new Error(`Cloudflare: ${data.errors?.[0]?.message || res.status}`);
    return data.result;
  }

  async function createDomain(id) {
    const panel = `panel-${id}.${env.CF_DOMAIN}`, node = `node-${id}.${env.CF_DOMAIN}`;
    const tunnels = `/accounts/${env.CF_ACCOUNT_ID}/cfd_tunnel`, dns = `/zones/${env.CF_ZONE_ID}/dns_records`;
    const tunnel = await cf(tunnels, 'POST', { name: `nova-${id}-${randomBytes(3).toString('hex')}`, config_src: 'cloudflare' });
    await cf(`${tunnels}/${tunnel.id}/configurations`, 'PUT', { config: { ingress: [
      { hostname: panel, service: 'http://localhost:80' }, { hostname: node, service: 'http://localhost:443' }, { service: 'http_status:404' }] } });
    for (const name of [panel, node]) {
      for (const old of await cf(`${dns}?name=${name}`)) await cf(`${dns}/${old.id}`, 'DELETE');
      await cf(dns, 'POST', { type: 'CNAME', name, content: `${tunnel.id}.cfargotunnel.com`, proxied: true });
    }
    return { panel, node, token: tunnel.token || await cf(`${tunnels}/${tunnel.id}/token`) };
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
    : r.code === 5 ? 'The root password is incorrect.'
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
    const ip = i.fields.getTextInputValue('ip').trim().split('/')[0];
    const password = i.fields.getTextInputValue('password');
    const show = (text, color = COLOR.info) => i.editReply({ embeds: [card(TITLE, text, color)] }).catch(() => {});
    const fail = text => show(`🔴 **Installation failed**\n\n${text}\n\nIf you need help, please contact staff.`, COLOR.error);
    if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(ip)) return fail('Please enter a valid IPv4 address.');
    const server = await findServer(ip);
    if (!server) return fail('This IP does not belong to one of our servers.');
    if (server.is_suspended) return fail('This server is suspended.');
    if (installing.has(server.id) || installing.size >= 2) return fail('Another installation is running. Please try again in a few minutes.');

    installing.add(server.id); // also pauses auto stop for this server
    try {
      await show(progress(0));
      // check the server before creating any domain
      const check = await ssh(ip, password, '. /etc/os-release; [ "$VERSION_ID" = 24.04 ] || exit 3; [ ! -e /var/www/pterodactyl/.env ] || exit 4', '');
      if (check.code !== 0) return await fail(reason(check));
      const domain = autoDomain ? await createDomain(server.id) : null;
      const email = `admin@${env.CF_DOMAIN || 'novanodes.local'}`;
      const pass = `${randomBytes(9).toString('hex')}Aa1`;
      const vars = `IP=${ip} ADMIN_EMAIL=${email} ADMIN_PASS=${pass}` +
        (domain ? ` PANEL_DOMAIN=${domain.panel} NODE_DOMAIN=${domain.node} TUNNEL_TOKEN=${domain.token}` : '');
      const r = await ssh(ip, password, `${vars} bash -s`, fs.readFileSync(path.join(__dirname, 'ptero.sh')), text => {
        const step = [...text.matchAll(/STEP (\d)\/5/g)].pop();
        if (step) show(progress(Number(step[1])));
      });
      if (r.code !== 0) { console.error('Ptero install:', ip, r.code, r.err); return await fail(reason(r)); }

      const url = domain ? `https://${domain.panel}` : `http://${ip}`;
      const done = card(TITLE, '**Installation complete.** Your panel and node are ready.', COLOR.ok).addFields(
        { name: '🔹 Panel', value: url },
        { name: '🔹 Email', value: `\`${email}\``, inline: true },
        { name: '🔹 Password', value: `||\`${pass}\`||`, inline: true },
        { name: '🔹 Node', value: domain ? domain.node : ip },
        { name: '🔹 Game ports', value: domain ? '25565–25575 (players need port forwarding or playit.gg without a public IP)' : '25565–25575' },
        { name: '🔹 Next step', value: 'Log in and change your password.' });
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
      await fail(e.message.startsWith('Cloudflare') ? 'The domain could not be created. Staff need to check the Cloudflare settings.' : 'Something went wrong.');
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
