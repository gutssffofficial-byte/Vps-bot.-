// Atyro ALPM VPS Manager Bot (discord.js v14, Node 20.6+)
const { Client, Events, GatewayIntentBits, SlashCommandBuilder, MessageFlags } = require('discord.js');
const { randomBytes } = require('node:crypto');

for (const k of ['DISCORD_TOKEN', 'GUILD_ID', 'ADMIN_IDS', 'PANEL_URL', 'ATYRO_API_KEY']) {
  if (!process.env[k]) throw new Error(`.env me ${k} missing hai`);
}
const { DISCORD_TOKEN, GUILD_ID, ADMIN_IDS, PANEL_URL, ATYRO_API_KEY } = process.env;
const admins = new Set(ADMIN_IDS.split(',').map(s => s.trim()));
const BASE = PANEL_URL.replace(/\/+$/, '') + '/api';

async function api(path, { method = 'GET', body, timeout = 30_000 } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: { Authorization: `Bearer ${ATYRO_API_KEY}`, 'Content-Type': 'application/json' },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Panel HTTP ${res.status}`);
  return data;
}

const clean = s => s.toLowerCase().replace(/[^a-z0-9-]/g, '-').slice(0, 50);

async function getServer(id) {
  const { servers } = await api('/dashboard');
  const s = servers.find(x => x.id === id);
  if (!s) throw new Error(`VPS ID ${id} nahi mila`);
  return s;
}

async function deploy(templateId, body) {
  const password = randomBytes(15).toString('base64url');
  const r = await api(`/admin/templates/${templateId}/deploy`, {
    method: 'POST', timeout: 600_000, body: { ...body, password },
  });
  return { ...r, password };
}

async function sendDetails(member, r) {
  const text = `🖥️ **Aapka VPS ready hai**\nName: ${r.name}\nIP: \`${r.ip}\`\nUser: \`root\`\n` +
    `Password: ||\`${r.password}\`||\nLogin karke password turant change karein.`;
  try { await member.send(text); return 'User ko DM bhej diya ✅'; }
  catch { return `⚠️ DM fail hua. Ye details user ko khud bhejo:\n${text}`; }
}

const handlers = {
  async list(o) {
    const q = (o.getString('search') || '').toLowerCase();
    const { servers } = await api('/dashboard');
    return servers
      .filter(s => `${s.name} ${s.owner_name}`.toLowerCase().includes(q))
      .map(s => `**#${s.id}** ${s.name} | VMID ${s.vmid} | ${s.node_name} | ${s.status} | ${s.owner_name}`)
      .join('\n') || 'Koi VPS nahi mila';
  },

  async templates() {
    const { templates } = await api('/admin/templates');
    return templates.map(t => `**${t.id}** ${t.name} | ${t.type} | node ${t.node_name} | free IP ${t.available_ips}`)
      .join('\n') || 'Koi template nahi hai';
  },

  async nodes() {
    const { nodes } = await api('/nodes/health');
    return nodes.map(n => `${n.status === 'online' ? '🟢' : '🔴'} ${n.name} (ID ${n.id})`).join('\n') || 'Koi node nahi';
  },

  async create(o) {
    const email = o.getString('email');
    const { user } = await api(`/users/email/${encodeURIComponent(email)}`);
    if (!user) throw new Error('Is email ka panel account nahi hai. Pehle panel me banao.');
    const name = clean(o.getString('name'));
    const r = await deploy(o.getInteger('template'), {
      userId: user.id, name, hostname: name,
      cores: o.getInteger('cores') ?? undefined,
      memory: o.getInteger('ram') ?? undefined,
      disk_size: o.getInteger('disk') ?? undefined,
      duration_days: o.getInteger('days') ?? undefined,
    });
    return `✅ VPS #${r.id} ban gaya (VMID ${r.vmid})\n${await sendDetails(o.getUser('member'), r)}`;
  },

  async suspend(o) {
    const reason = o.getString('reason') || 'Admin suspension';
    const r = await api(`/servers/${o.getInteger('id')}/suspend`, { method: 'POST', body: { reason } });
    return `⛔ ${r.message || 'Suspend ho gaya'}`;
  },

  async unsuspend(o) {
    const r = await api(`/servers/${o.getInteger('id')}/unsuspend`, { method: 'POST', body: {} });
    return `✅ ${r.message || 'Unsuspend ho gaya'}`;
  },

  // Panel API me migrate endpoint nahi hai: target node pe NAYA VPS banta hai.
  // Purana VPS waise hi rehta hai, taaki data copy ho sake.
  async relocate(o) {
    const old = await getServer(o.getInteger('id'));
    const extra = (await api(`/users/${old.user_id}/servers`)).servers?.find(x => x.id === old.id) || {};
    if (old.is_suspended || extra.is_suspended) throw new Error('VPS suspended hai, pehle unsuspend karo.');
    const { templates } = await api('/admin/templates');
    const t = templates.find(x => x.id === o.getInteger('template'));
    if (!t) throw new Error('Template nahi mila');
    if (t.node_id === old.node_id) throw new Error('Ye template usi node ka hai. Dusri node ka chuno.');
    if (t.type !== old.type) throw new Error(`Type match nahi: VPS ${old.type} hai, template ${t.type}.`);

    const name = clean(`${old.name}-${t.node_name}`);
    const r = await deploy(t.id, {
      userId: old.user_id, name, hostname: name,
      cores: old.cores, memory: old.memory, disk_size: old.disk,
    });

    let warn = '';
    const expires_at = extra.expires_at || old.expires_at;
    if (expires_at) {
      await api(`/servers/${r.id}/renew`, { method: 'POST', body: { expires_at, auto_unsuspend: false } })
        .catch(e => { warn = `\n⚠️ Expiry copy nahi hui: ${e.message}`; });
    }
    return `✅ Naya VPS #${r.id} node **${t.node_name}** pe ban gaya.\n${await sendDetails(o.getUser('member'), r)}${warn}\n` +
      `Ab data copy karo, check karo, phir purana delete karo: \`/vps delete id:${old.id}\``;
  },

  async delete(o) {
    const id = o.getInteger('id');
    const vmid = o.getInteger('confirm_vmid');
    const s = await getServer(id);
    if (s.vmid !== vmid) throw new Error('VMID match nahi hua. /vps list se check karo.');
    const r = await api(`/servers/${id}`, { method: 'DELETE', timeout: 120_000, body: { confirm_vmid: vmid, purge: 1 } });
    return `🗑️ ${r.message || 'Delete ho gaya'}`;
  },
};

const int = (name, desc, required = true) => o => o.setName(name).setDescription(desc).setRequired(required);
const str = int;
const member = o => o.setName('member').setDescription('Discord user').setRequired(true);

const command = new SlashCommandBuilder()
  .setName('vps').setDescription('VPS admin').setDefaultMemberPermissions(0)
  .addSubcommand(s => s.setName('list').setDescription('Saare VPS')
    .addStringOption(str('search', 'Name ya owner', false)))
  .addSubcommand(s => s.setName('templates').setDescription('Templates aur unke node'))
  .addSubcommand(s => s.setName('nodes').setDescription('Node status'))
  .addSubcommand(s => s.setName('create').setDescription('User ko VPS do')
    .addUserOption(member)
    .addStringOption(str('email', 'Panel account email'))
    .addIntegerOption(int('template', 'Template ID'))
    .addStringOption(str('name', 'VPS name'))
    .addIntegerOption(int('cores', 'CPU cores', false))
    .addIntegerOption(int('ram', 'RAM in MB', false))
    .addIntegerOption(int('disk', 'Disk in GB', false))
    .addIntegerOption(int('days', 'Validity in days', false)))
  .addSubcommand(s => s.setName('suspend').setDescription('VPS suspend')
    .addIntegerOption(int('id', 'VPS ID'))
    .addStringOption(str('reason', 'Reason', false)))
  .addSubcommand(s => s.setName('unsuspend').setDescription('VPS unsuspend')
    .addIntegerOption(int('id', 'VPS ID')))
  .addSubcommand(s => s.setName('relocate').setDescription('Dusri node pe naya VPS (data copy manual)')
    .addIntegerOption(int('id', 'Purana VPS ID'))
    .addIntegerOption(int('template', 'Target node ka template ID'))
    .addUserOption(member))
  .addSubcommand(s => s.setName('delete').setDescription('VPS permanently delete')
    .addIntegerOption(int('id', 'VPS ID'))
    .addIntegerOption(int('confirm_vmid', 'Confirm karne ke liye VMID')));

const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });

client.once(Events.ClientReady, async () => {
  await client.application.commands.set([command.toJSON()], GUILD_ID);
  console.log(`Online: ${client.user.tag}`);
});

client.on(Events.InteractionCreate, async i => {
  if (!i.isChatInputCommand() || i.commandName !== 'vps') return;
  const flags = MessageFlags.Ephemeral;
  if (!admins.has(i.user.id)) return i.reply({ content: '⛔ Permission nahi hai.', flags });
  await i.deferReply({ flags });
  const sub = i.options.getSubcommand();
  console.log(new Date().toISOString(), i.user.tag, sub, i.options.getInteger('id') ?? '');
  try {
    await i.editReply((await handlers[sub](i.options)).slice(0, 1990));
  } catch (e) {
    const msg = e.name === 'TimeoutError'
      ? 'Panel ne time pe jawab nahi diya. Dobara chalane se pehle /vps list check karo.'
      : e.message;
    await i.editReply(`⚠️ ${msg}`.slice(0, 1990));
  }
});

process.on('unhandledRejection', console.error);
client.login(DISCORD_TOKEN);
