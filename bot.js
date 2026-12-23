// VPS Manager Bot for Atyro panel (discord.js v14, Node 20.6+)
const { Client, Events, GatewayIntentBits, SlashCommandBuilder, EmbedBuilder, MessageFlags } = require('discord.js');
const { randomBytes } = require('node:crypto');

const env = process.env;
for (const k of ['DISCORD_TOKEN', 'GUILD_ID', 'ADMIN_IDS', 'PANEL_URL', 'ATYRO_API_KEY']) {
  if (!env[k]) throw new Error(`Missing ${k} in .env`);
}
const admins = new Set(env.ADMIN_IDS.split(',').map(s => s.trim()));
const BASE = env.PANEL_URL.replace(/\/+$/, '') + '/api';
const BRAND = env.BRAND_NAME || 'VPS Hosting';
const COLOR = { info: 0x5865f2, ok: 0x57f287, warn: 0xfee75c, error: 0xed4245 };

const CPU_LIMIT = Number(env.CPU_LIMIT ?? 40);          // percent, 0 = off
const RAM_LIMIT = Number(env.RAM_LIMIT ?? 40);          // percent, 0 = off
const LIMIT_MINUTES = Number(env.LIMIT_MINUTES ?? 7);
const MINER_CPU = Number(env.MINER_CPU ?? 90);          // suspected mining, 0 = off
const MINER_MINUTES = Number(env.MINER_MINUTES ?? 3);
const ALERT_ONLY = env.LIMIT_ACTION === 'alert';
const exempt = new Set((env.EXEMPT_IDS || '').split(',').map(Number));

const limits = [CPU_LIMIT && `CPU above ${CPU_LIMIT}%`, RAM_LIMIT && `RAM above ${RAM_LIMIT}%`].filter(Boolean).join(' or ');
const POLICY = 'Cryptocurrency mining is strictly prohibited.' + (limits && !ALERT_ONLY
  ? ` Servers with ${limits} for ${LIMIT_MINUTES} consecutive minutes are stopped automatically.` : '');

async function api(path, { method = 'GET', body, timeout = 30_000 } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${env.ATYRO_API_KEY}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Panel returned HTTP ${res.status}`);
  return data;
}

const card = (title, text, color = COLOR.info) => new EmbedBuilder()
  .setColor(color).setTitle(title).setDescription(text.slice(0, 4000))
  .setFooter({ text: BRAND }).setTimestamp();

const clean = s => s.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 50);

async function getServer(id) {
  const server = (await api('/dashboard')).servers.find(x => x.id === id);
  if (!server) throw new Error(`Server #${id} was not found.`);
  return server;
}

async function deploy(templateId, body) {
  const password = randomBytes(15).toString('base64url');
  const r = await api(`/admin/templates/${templateId}/deploy`, {
    method: 'POST', timeout: 600_000, body: { ...body, password },
  });
  return { ...r, password };
}

async function sendDetails(member, r) {
  const dm = card('Your server is ready', `Hello ${member.username}, your VPS has been deployed successfully.`, COLOR.ok)
    .addFields(
      { name: 'Server', value: `${r.name} (#${r.id})`, inline: true },
      { name: 'Plan', value: `${r.cores} vCPU · ${r.memory} MB RAM · ${r.disk_size} GB`, inline: true },
      { name: 'IP Address', value: `\`${r.ip}\`` },
      { name: 'Username', value: '`root`', inline: true },
      { name: 'Password', value: `||\`${r.password}\`||`, inline: true },
      { name: 'Security', value: 'Change your password after the first login and never share it.' },
      { name: 'Acceptable Use', value: POLICY });
  try {
    await member.send({ embeds: [dm] });
    return { note: 'Login details were sent to the user by direct message.', extra: [] };
  } catch {
    return { note: 'The user could not be messaged. Please forward the details below securely.', extra: [dm] };
  }
}

const TITLES = {
  list: 'Server List', templates: 'Templates', nodes: 'Node Status', create: 'Server Deployed',
  suspend: 'Server Suspended', unsuspend: 'Server Restored', relocate: 'Server Relocated', delete: 'Server Deleted',
};

const handlers = {
  async list(o) {
    const q = (o.getString('search') || '').toLowerCase();
    const { servers } = await api('/dashboard');
    return servers.filter(s => `${s.name} ${s.owner_name}`.toLowerCase().includes(q))
      .map(s => `${s.status === 'running' ? '🟢' : '🔴'} **#${s.id} ${s.name}** · VMID ${s.vmid} · ${s.node_name} · ${s.owner_name}`)
      .join('\n') || 'No servers found.';
  },

  async templates() {
    const { templates } = await api('/admin/templates');
    return templates.map(t => `**#${t.id} ${t.name}** · ${t.type.toUpperCase()} · ${t.node_name} · ${t.available_ips} free IPs`)
      .join('\n') || 'No templates configured.';
  },

  async nodes() {
    const { nodes } = await api('/nodes/health');
    return nodes.map(n => `${n.status === 'online' ? '🟢' : '🔴'} **${n.name}** · ${n.status}`).join('\n') || 'No nodes found.';
  },

  async create(o) {
    const { user } = await api(`/users/email/${encodeURIComponent(o.getString('email'))}`);
    if (!user) throw new Error('No panel account exists for this email address.');
    const name = clean(o.getString('name'));
    const r = await deploy(o.getInteger('template'), {
      userId: user.id, name, hostname: name,
      cores: o.getInteger('cores') ?? undefined,
      memory: o.getInteger('ram') ?? undefined,
      disk_size: o.getInteger('disk') ?? undefined,
      duration_days: o.getInteger('days') ?? undefined,
    });
    const { note, extra } = await sendDetails(o.getUser('member'), r);
    return { text: `**${r.name}** (#${r.id}, VMID ${r.vmid}) is now online.\n${note}`, extra };
  },

  async suspend(o) {
    const reason = o.getString('reason') || 'Administrative suspension';
    await api(`/servers/${o.getInteger('id')}/suspend`, { method: 'POST', body: { reason } });
    return `Server #${o.getInteger('id')} has been suspended.\n**Reason:** ${reason}`;
  },

  async unsuspend(o) {
    await api(`/servers/${o.getInteger('id')}/unsuspend`, { method: 'POST', body: {} });
    return `Server #${o.getInteger('id')} has been unsuspended.`;
  },

  // The panel API has no migrate endpoint: a NEW server is deployed, data is not copied.
  async relocate(o) {
    const old = await getServer(o.getInteger('id'));
    const extraInfo = (await api(`/users/${old.user_id}/servers`)).servers?.find(x => x.id === old.id) || {};
    if (old.is_suspended || extraInfo.is_suspended) throw new Error('Unsuspend this server before relocating it.');
    const t = (await api('/admin/templates')).templates.find(x => x.id === o.getInteger('template'));
    if (!t) throw new Error('Template not found.');
    if (t.node_id === old.node_id) throw new Error('Choose a template on a different node.');
    if (t.type !== old.type) throw new Error(`Type mismatch: server is ${old.type}, template is ${t.type}.`);

    const name = clean(`${old.name}-${t.node_name}`);
    const r = await deploy(t.id, {
      userId: old.user_id, name, hostname: name, cores: old.cores, memory: old.memory, disk_size: old.disk,
    });
    let warn = '';
    const expires_at = extraInfo.expires_at || old.expires_at;
    if (expires_at) {
      await api(`/servers/${r.id}/renew`, { method: 'POST', body: { expires_at, auto_unsuspend: false } })
        .catch(e => { warn = `\n⚠️ Expiry date was not copied: ${e.message}`; });
    }
    const { note, extra } = await sendDetails(o.getUser('member'), r);
    return { extra, text: `New server **#${r.id}** deployed on **${t.node_name}**.\n${note}${warn}\n` +
      `Copy the data, verify it, then run \`/vps delete\` on #${old.id}.` };
  },

  async delete(o) {
    const id = o.getInteger('id');
    const vmid = o.getInteger('confirm_vmid');
    if ((await getServer(id)).vmid !== vmid) throw new Error('VMID does not match. Nothing was deleted.');
    await api(`/servers/${id}`, { method: 'DELETE', timeout: 120_000, body: { confirm_vmid: vmid, purge: 1 } });
    return `Server #${id} (VMID ${vmid}) has been permanently deleted.`;
  },
};

const opt = (name, desc, required = true) => o => o.setName(name).setDescription(desc).setRequired(required);
const pick = (name, desc) => o => opt(name, desc)(o).setAutocomplete(true);
const member = opt('member', 'Discord user');

const command = new SlashCommandBuilder()
  .setName('vps').setDescription('VPS management')
  .addSubcommand(s => s.setName('list').setDescription('List servers')
    .addStringOption(opt('search', 'Server or owner name', false)))
  .addSubcommand(s => s.setName('templates').setDescription('List templates'))
  .addSubcommand(s => s.setName('nodes').setDescription('Show node status'))
  .addSubcommand(s => s.setName('create').setDescription('Deploy a server for a user')
    .addUserOption(member)
    .addStringOption(opt('email', 'Panel account email'))
    .addIntegerOption(pick('template', 'Template'))
    .addStringOption(opt('name', 'Server name'))
    .addIntegerOption(opt('cores', 'CPU cores', false))
    .addIntegerOption(opt('ram', 'RAM in MB', false))
    .addIntegerOption(opt('disk', 'Disk in GB', false))
    .addIntegerOption(opt('days', 'Validity in days', false)))
  .addSubcommand(s => s.setName('suspend').setDescription('Suspend a server')
    .addIntegerOption(pick('id', 'Server'))
    .addStringOption(opt('reason', 'Reason', false)))
  .addSubcommand(s => s.setName('unsuspend').setDescription('Unsuspend a server')
    .addIntegerOption(pick('id', 'Server')))
  .addSubcommand(s => s.setName('relocate').setDescription('Redeploy on another node (data is not copied)')
    .addIntegerOption(pick('id', 'Current server'))
    .addIntegerOption(pick('template', 'Template on the target node'))
    .addUserOption(member))
  .addSubcommand(s => s.setName('delete').setDescription('Permanently delete a server')
    .addIntegerOption(pick('id', 'Server'))
    .addIntegerOption(opt('confirm_vmid', 'Type the VMID to confirm')));

const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });

// --- Dropdown options ---
const cache = new Map();
async function cached(path) {
  const c = cache.get(path);
  if (c && Date.now() - c.at < 30_000) return c.data;
  try {
    const data = await api(path, { timeout: 2500 });
    cache.set(path, { at: Date.now(), data });
    return data;
  } catch (e) { if (c) return c.data; throw e; }
}

async function autocomplete(i) {
  if (!admins.has(i.user.id)) return i.respond([]);
  const { name, value } = i.options.getFocused(true);
  const items = name === 'template'
    ? (await cached('/admin/templates')).templates.map(t => (
        { value: t.id, name: `${t.name} | ${t.node_name} | ${t.available_ips} free IPs` }))
    : (await cached('/dashboard')).servers.map(s => (
        { value: s.id, name: `VMID ${s.vmid} | ${s.name} | ${s.owner_name} | ${s.node_name}` }));
  const q = String(value).toLowerCase();
  await i.respond(items.filter(x => x.name.toLowerCase().includes(q)).slice(0, 25)
    .map(x => ({ value: x.value, name: x.name.slice(0, 100) })));
}

// --- Resource limit and anti-mining monitor ---
const over = new Map(); // server id -> { high, miner, done }
const sleep = ms => new Promise(r => setTimeout(r, ms));
const due = (since, minutes) => since && Date.now() - since >= minutes * 60_000;
const notifyAdmins = embed => Promise.all([...admins].map(id => client.users.send(id, { embeds: [embed] }).catch(() => {})));

async function checkUsage() {
  const { servers } = await api('/dashboard');
  for (const s of servers) {
    if (s.status !== 'running' || exempt.has(s.id)) { over.delete(s.id); continue; }
    try {
      await sleep(1000); // stay under the API rate limit
      const st = await api(`/servers/${s.id}/status`);
      const cpu = Math.round(st.cpu * 100);
      const ram = st.maxmem ? Math.round((st.mem / st.maxmem) * 100) : 0;
      const high = (CPU_LIMIT && cpu > CPU_LIMIT) || (RAM_LIMIT && ram > RAM_LIMIT);
      const miner = MINER_CPU && cpu >= MINER_CPU;
      if (!high && !miner) { over.delete(s.id); continue; }
      const hit = over.get(s.id) || {};
      hit.high = high ? hit.high || Date.now() : 0;
      hit.miner = miner ? hit.miner || Date.now() : 0;
      over.set(s.id, hit);
      const reason = due(hit.miner, MINER_MINUTES) ? 'Suspected crypto mining (sustained very high CPU).'
        : due(hit.high, LIMIT_MINUTES) ? 'Resource limit exceeded.' : null;
      if (!reason || hit.done) continue;
      if (!ALERT_ONLY) await api(`/servers/${s.id}/action`, { method: 'POST', body: { action: 'stop' } });
      hit.done = true;
      console.log(new Date().toISOString(), ALERT_ONLY ? 'ALERT' : 'STOPPED',
        `#${s.id} VMID ${s.vmid} ${s.name} owner=${s.owner_name} CPU ${cpu}% RAM ${ram}% - ${reason}`);
      await notifyAdmins(card(ALERT_ONLY ? 'Usage Alert' : 'Server Stopped Automatically', reason,
        ALERT_ONLY ? COLOR.warn : COLOR.error).addFields(
        { name: 'Server', value: `${s.name} (#${s.id}, VMID ${s.vmid})` },
        { name: 'Owner', value: String(s.owner_name), inline: true },
        { name: 'Node', value: String(s.node_name), inline: true },
        { name: 'Usage', value: `CPU ${cpu}% · RAM ${ram}%`, inline: true }));
    } catch (e) {
      over.delete(s.id);
      console.error(`Usage check #${s.id}:`, e.message);
    }
  }
}

async function monitor() {
  await checkUsage().catch(e => console.error('Monitor:', e.message));
  setTimeout(monitor, 60_000);
}

client.once(Events.ClientReady, async () => {
  await client.application.commands.set([command.toJSON()], env.GUILD_ID);
  console.log(`Online: ${client.user.tag}`);
  if (CPU_LIMIT || RAM_LIMIT || MINER_CPU) monitor();
});

client.on(Events.InteractionCreate, async i => {
  if (i.isAutocomplete() && i.commandName === 'vps') return autocomplete(i).catch(console.error);
  if (!i.isChatInputCommand() || i.commandName !== 'vps') return;
  const flags = MessageFlags.Ephemeral;
  if (!admins.has(i.user.id)) {
    return i.reply({ embeds: [card('Access Denied', 'You are not authorized to use this command.', COLOR.error)], flags });
  }
  await i.deferReply({ flags });
  const sub = i.options.getSubcommand();
  console.log(new Date().toISOString(), i.user.tag, sub, i.options.getInteger('id') ?? '');
  try {
    const out = await handlers[sub](i.options);
    const { text, extra = [] } = typeof out === 'string' ? { text: out } : out;
    const color = ['suspend', 'delete'].includes(sub) ? COLOR.warn : COLOR.ok;
    await i.editReply({ embeds: [card(TITLES[sub], text, color), ...extra] });
  } catch (e) {
    const msg = e.name === 'TimeoutError'
      ? 'The panel did not respond in time. Check /vps list before trying again.' : e.message;
    await i.editReply({ embeds: [card('Request Failed', msg, COLOR.error)] });
  }
});

process.on('unhandledRejection', console.error);
client.login(env.DISCORD_TOKEN);
