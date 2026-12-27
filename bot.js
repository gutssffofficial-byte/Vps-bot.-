// VPS Manager Bot for Atyro panel (discord.js v14, Node 20.6+)
const { Client, Events, GatewayIntentBits, SlashCommandBuilder, EmbedBuilder, MessageFlags, Routes, IntentsBitField } = require('discord.js');
const { randomBytes } = require('node:crypto');
const createAccount = require('./accounts');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const env = process.env;
for (const k of ['DISCORD_TOKEN', 'GUILD_ID', 'ADMIN_IDS', 'PANEL_URL', 'ATYRO_API_KEY']) {
  if (!env[k]) throw new Error(`Missing ${k} in .env`);
}
const admins = new Set(env.ADMIN_IDS.split(',').map(s => s.trim()));
const BASE = env.PANEL_URL.replace(/\/+$/, '') + '/api';
const BRAND = env.BRAND_NAME || 'NovaNodes';
const COLOR = { info: 0x5865f2, ok: 0x57f287, warn: 0xfee75c, error: 0xed4245 };

// limits set with /vps limits are kept in limits.json
const LIMITS_FILE = path.join(__dirname, 'limits.json');
let saved = {};
try { saved = JSON.parse(fs.readFileSync(LIMITS_FILE, 'utf8')); } catch {}
const save = () => { try { fs.writeFileSync(LIMITS_FILE, JSON.stringify(saved)); return true; } catch { return false; } };
let CPU_LIMIT = Number(saved.cpu ?? env.CPU_LIMIT ?? 40);          // percent, 0 = off
let RAM_LIMIT = Number(saved.ram ?? env.RAM_LIMIT ?? 40);          // percent, 0 = off
let LIMIT_MINUTES = Number(saved.minutes ?? env.LIMIT_MINUTES ?? 7);
const MINER_CPU = Number(env.MINER_CPU ?? 90);          // suspected mining, 0 = off
const MINER_MINUTES = Number(env.MINER_MINUTES ?? 3);
const ALERT_ONLY = env.LIMIT_ACTION === 'alert';
const exempt = new Set((env.EXEMPT_IDS || '').split(',').map(Number));

const policy = () => {
  const limits = [CPU_LIMIT && `CPU above ${CPU_LIMIT}%`, RAM_LIMIT && `RAM above ${RAM_LIMIT}%`].filter(Boolean).join(' or ');
  return 'Cryptocurrency mining is strictly prohibited.' + (limits && !ALERT_ONLY
    ? ` Servers with ${limits} for ${LIMIT_MINUTES} consecutive minutes are stopped automatically.` : '');
};
const describeLimits = () => `CPU ${CPU_LIMIT ? `> ${CPU_LIMIT}%` : 'off'} or RAM ${RAM_LIMIT ? `> ${RAM_LIMIT}%` : 'off'} for ${LIMIT_MINUTES} min`;

// ADMIN_IDS are master admins (everything). VPS admins can only give VPS.
saved.vpsAdmins ||= [];
const VPS_ADMIN_COMMANDS = ['newuser', 'create', 'templates'];
const canUse = (id, sub) => admins.has(id) || (saved.vpsAdmins.includes(id) && VPS_ADMIN_COMMANDS.includes(sub));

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

// panels report node health in different shapes
const nodeOnline = n => n.online === true || n.status?.uptime > 0 ||
  /^(online|ok|up|healthy|active|connected|running)$/i.test(String(n.status));

async function checkTemplate(o) {
  const t = (await api('/admin/templates')).templates.find(x => x.id === o.getInteger('template'));
  if (!t) throw new Error('Template not found on this node.');
  if (t.node_id !== o.getInteger('node')) throw new Error('That template is not on the selected node. Choose the node first, then a template from the list.');
  return t;
}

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

async function sendDetails(member, r, account) {
  const dm = card('Your server is ready', `Hello ${member.username}, your VPS has been deployed successfully.`, COLOR.ok)
    .addFields(
      { name: 'Server', value: `${r.name} (#${r.id})`, inline: true },
      { name: 'Plan', value: `${r.cores} vCPU · ${r.memory} MB RAM · ${r.disk_size} GB`, inline: true },
      { name: 'IP Address', value: `\`${r.ip}\`` },
      { name: 'Username', value: '`root`', inline: true },
      { name: 'Password', value: `||\`${r.password}\`||`, inline: true },
      ...(account ? [{ name: 'Panel Login', value: `${env.PANEL_URL.replace(/\/+$/, '')}\n` +
        `Email: \`${account.email}\`\nPassword: ||\`${account.password}\`||` }] : []),
      { name: 'Security', value: 'Change your passwords after the first login and never share them.' },
      { name: 'Acceptable Use', value: policy() });
  try {
    await member.send({ embeds: [dm] });
    return { note: 'Login details were sent to the user by direct message.', extra: [] };
  } catch {
    return { note: 'The user could not be messaged. Please forward the details below securely.', extra: [dm] };
  }
}

// the bot's own server is never touched by bulk actions or the monitor
const myIps = Object.values(os.networkInterfaces()).flat().map(n => n.address);
const installing = new Set(); // servers with a running Pterodactyl install
const protectedServer = s => exempt.has(s.id) || installing.has(s.id) || (saved.exempt || []).includes(s.id)
  || [s.name, s.hostname].some(n => n && n.toLowerCase() === os.hostname().toLowerCase())
  || [s.ip, s.ip_address].some(ip => ip && myIps.includes(String(ip).split('/')[0]));

// --- Bulk actions ---
const power = (id, action) => api(`/servers/${id}/action`, { method: 'POST', body: { action } });
const targets = async () => (await api('/dashboard')).servers.filter(s => !protectedServer(s) && !s.is_suspended);
const names = list => list.map(s => `#${s.id} ${s.name}`).join(', ') || 'none';
const report = (verb, r) => `${verb}: **${r.done.length}**` + (r.failed.length ? `\nFailed: ${r.failed.join(' | ')}` : '');
let idlePreview = null;

async function bulk(list, run) { // one server per second
  const done = [], failed = [];
  for (const item of list) {
    try { await run(item); done.push(item); }
    catch (e) { failed.push(`#${item.id}: ${e.message}`); }
    await sleep(1000);
  }
  return { done, failed };
}

async function runningServers() {
  const list = [];
  const r = await bulk(await targets(), async s => {
    const u = await readUsage(s.id);
    if (u.status !== 'stopped') list.push({ ...s, ...u });
  });
  return { list, failed: r.failed };
}

async function stopServers(list) {
  const r = await bulk(list, async s => {
    await power(s.id, 'stop');
    saved.stopped = [...new Set([...(saved.stopped || []), s.id])];
    save();
  });
  return report('Stopped', r);
}

async function provision(o, userId, account) {
  const name = clean(o.getString('name'));
  let r;
  try {
    r = await deploy(o.getInteger('template'), {
      userId, name, hostname: name,
      cores: o.getInteger('cores') ?? undefined,
      memory: o.getInteger('ram') ?? undefined,
      disk_size: o.getInteger('disk') ?? undefined,
      duration_days: o.getInteger('days') ?? undefined,
    });
  } catch (e) {
    if (!account) throw e;
    const why = e.name === 'TimeoutError' ? 'The panel did not respond in time. Check /vps list first.' : e.message;
    throw new Error(`${why}\nThe account was created: ${account.email} / ||${account.password}||\n` +
      `To retry, run /vps create with email: ${account.email}`);
  }
  const { note, extra } = await sendDetails(o.getUser('member'), r, account);
  return { text: `**${r.name}** (#${r.id}, VMID ${r.vmid}) is now online.\n${note}`, extra };
}

const TITLES = {
  announce: 'Announcement Sent', exempt: 'Exempt List', stopall: 'Stop All', stopidle: 'Idle Servers', startall: 'Start All',
  suspendall: 'Maintenance Suspend', unsuspendall: 'Maintenance Restore', limits: 'Resource Limits',
  newuser: 'Account and Server Created',
  list: 'Server List', usage: 'Resource Monitor', templates: 'Templates', nodes: 'Node Status', create: 'Server Deployed',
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

  async usage() {
    const head = `Mode: **${ALERT_ONLY ? 'alert only' : 'auto stop'}** · ${describeLimits()}\n` +
      `Last full check: ${lastRun ? `<t:${Math.floor(lastRun / 1000)}:R>` : 'not finished yet'}\n` +
      (lastError ? `⚠️ Last error: ${lastError}\n` : '');
    const rows = (await api('/dashboard')).servers.map(s => {
      const h = seen.get(s.id);
      const since = h && (h.high || h.miner);
      const state = protectedServer(s) ? 'exempt' : s.is_suspended ? 'suspended' : !h ? 'no reading yet'
        : `CPU ${h.cpu}% · RAM ${h.ram}% · ${h.status || 'unknown'}` +
          (since ? ` · over limit ${Math.floor((Date.now() - since) / 60_000)} min` : '');
      return `**#${s.id} ${s.name}** · ${state}`;
    });
    return head + (rows.join('\n') || 'No servers found.');
  },

  async announce(o) {
    const role = o.getRole('role');
    if (role.id === env.GUILD_ID) throw new Error('Choose your customer role, not @everyone.');
    const text = o.getString('message').replace(/\\n/g, '\n');
    const message = card(o.getString('title') || 'Announcement', text);
    let result;
    try {
      result = await dmRole(role.id, message);
    } catch (e) {
      throw new Error(`Could not read server members: ${e.message}. Enable "Server Members Intent" in the Discord Developer Portal.`);
    }
    if (!result.sent && !result.failed) throw new Error('No members have this role.');
    return `Direct messages: ${result.sent} sent, ${result.failed} failed.`;
  },

  async limits(o) {
    const cpu = o.getInteger('cpu'), ram = o.getInteger('ram'), minutes = o.getInteger('minutes');
    if ([cpu, ram].some(v => v !== null && (v < 0 || v > 100))) throw new Error('CPU and RAM must be 0 to 100 (0 = off).');
    if (minutes !== null && (minutes < 1 || minutes > 1440)) throw new Error('Minutes must be 1 to 1440.');
    let note = '';
    if (cpu !== null || ram !== null || minutes !== null) {
      CPU_LIMIT = cpu ?? CPU_LIMIT;
      RAM_LIMIT = ram ?? RAM_LIMIT;
      LIMIT_MINUTES = minutes ?? LIMIT_MINUTES;
      seen.clear(); // timers start again with the new limits
      Object.assign(saved, { cpu: CPU_LIMIT, ram: RAM_LIMIT, minutes: LIMIT_MINUTES });
      note = save() ? '\nSaved.' : '\n⚠️ Not saved, so it resets on restart. limits.json is not writable.';
    }
    return `**Limits:** ${describeLimits()}\nMining rule (separate): CPU ≥ ${MINER_CPU}% for ${MINER_MINUTES} min${note}`;
  },

  async stopall(o) {
    const { list, failed } = await runningServers();
    const unread = failed.length ? `\n⚠️ Could not read: ${failed.join(' | ')}` : '';
    if (!o.getBoolean('confirm')) {
      return `**Preview:** ${list.length} running servers would be stopped.\n${names(list)}\nRun again with confirm: True.${unread}`;
    }
    return (await stopServers(list)) + unread;
  },

  async stopidle(o) {
    if (o.getBoolean('confirm')) {
      if (!idlePreview || Date.now() - idlePreview.at > 10 * 60_000) {
        throw new Error('Run /vps stopidle without confirm first and check the list.');
      }
      const list = idlePreview.list;
      idlePreview = null;
      return stopServers(list);
    }
    const maxCpu = o.getInteger('cpu') ?? 3;
    const first = (await runningServers()).list;
    await sleep(60_000); // second sample, to measure network traffic
    const idle = [];
    await bulk(first, async s => {
      const u = await readUsage(s.id);
      const kbs = (u.net - s.net) / 1024 / Math.max(1, (u.at - s.at) / 1000);
      if (u.status !== 'stopped' && u.uptime > 3600 && s.cpu < maxCpu && u.cpu < maxCpu && kbs < 5) {
        idle.push({ ...s, line: `#${s.id} ${s.name} · CPU ${u.cpu}% · RAM ${u.ram}% · ${Math.max(0, kbs).toFixed(1)} KB/s` });
      }
    });
    if (!idle.length) return 'No idle servers found.';
    idlePreview = { at: Date.now(), list: idle };
    return `**${idle.length} idle servers** (CPU below ${maxCpu}%, network below 5 KB/s):\n${idle.map(s => s.line).join('\n')}\n\n` +
      '⚠️ Small bots and websites can look idle. To stop this list, run /vps stopidle confirm: True';
  },

  async startall() {
    const ids = saved.stopped || [];
    const list = (await api('/dashboard')).servers.filter(s => ids.includes(s.id) && !s.is_suspended);
    if (!list.length) return 'Nothing to start. This only starts servers stopped by stopall or stopidle.';
    const r = await bulk(list, s => power(s.id, 'start'));
    saved.stopped = ids.filter(id => !r.done.some(s => s.id === id));
    save();
    return report('Started', r);
  },

  async suspendall(o) {
    if (!o.getBoolean('confirm')) {
      const list = await targets();
      return `**Preview:** ${list.length} servers would be suspended.\n${names(list)}\nRun again with confirm: True.`;
    }
    if (!save()) throw new Error('limits.json is not writable, so the servers could not be restored later.');
    const running = new Set((await runningServers()).list.map(s => s.id));
    const reason = o.getString('reason') || 'Scheduled maintenance';
    const r = await bulk(await targets(), async s => {
      await api(`/servers/${s.id}/suspend`, { method: 'POST', body: { reason } });
      saved.suspended = [...(saved.suspended || []).filter(x => x.id !== s.id), { id: s.id, running: running.has(s.id) }];
      save();
    });
    return report('Suspended', r) + '\nRestore them with /vps unsuspendall.';
  },

  async unsuspendall() {
    const list = saved.suspended || [];
    if (!list.length) return 'Nothing to restore. This only restores servers suspended by suspendall.';
    const r = await bulk(list, async x => {
      await api(`/servers/${x.id}/unsuspend`, { method: 'POST', body: {} });
      if (x.running) await power(x.id, 'start');
    });
    saved.suspended = list.filter(x => !r.done.includes(x));
    save();
    return report('Restored', r);
  },

  async exempt(o) {
    const id = o.getInteger('id');
    const list = new Set(saved.exempt || []);
    const on = !list.delete(id);
    if (on) list.add(id);
    saved.exempt = [...list];
    if (!save()) throw new Error('limits.json is not writable.');
    return `Server #${id} is ${on ? 'now' : 'no longer'} exempt from auto stop and bulk actions.`;
  },

  async templates() {
    const { templates } = await api('/admin/templates');
    return templates.map(t => `**#${t.id} ${t.name}** · ${t.type.toUpperCase()} · ${t.node_name} · ${t.available_ips} free IPs`)
      .join('\n') || 'No templates configured.';
  },

  async nodes() {
    const { nodes } = await api('/nodes/health');
    return nodes.map(n => {
      if (nodeOnline(n)) return `🟢 **${n.name}** · online`;
      const why = n.reason || n.error || n.message || `status: ${typeof n.status === 'string' ? n.status : 'unknown'}`;
      console.log('Node offline:', n.name, why, 'fields:', Object.keys(n).join(','));
      return `🔴 **${n.name}** · offline\n${String(why).slice(0, 200)}`;
    }).join('\n') || 'No nodes found.';
  },

  // new panel account (novauser-N) + server
  async newuser(o) {
    // check the template first, so a failed deploy does not leave an unused account
    const t = await checkTemplate(o);
    if (t.available_ips === 0) throw new Error('This template has no free IP addresses.');
    const account = await createAccount(api);
    return provision(o, account.id, account);
  },

  // server for an existing panel account
  async create(o) {
    const { user } = await api(`/users/email/${encodeURIComponent(o.getString('email'))}`);
    if (!user) throw new Error('No panel account exists for this email address. Use /vps newuser instead.');
    await checkTemplate(o);
    return provision(o, user.id);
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
    const t = await checkTemplate(o);
    if (t.node_id === old.node_id) throw new Error('This server is already on that node. Choose a different node.');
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

const sizeOptions = s => s
  .addIntegerOption(opt('cores', 'CPU cores', false))
  .addIntegerOption(opt('ram', 'RAM in MB', false))
  .addIntegerOption(opt('disk', 'Disk in GB', false))
  .addIntegerOption(opt('days', 'Validity in days', false));

const command = new SlashCommandBuilder()
  .setName('vps').setDescription('VPS management')
  .addSubcommand(s => s.setName('list').setDescription('List servers')
    .addStringOption(opt('search', 'Server or owner name', false)))
  .addSubcommand(s => s.setName('usage').setDescription('Show what the monitor sees'))
  .addSubcommand(s => s.setName('announce').setDescription('Send a direct message to all customers')
    .addStringOption(opt('message', 'Text. Type \\n for a new line'))
    .addRoleOption(opt('role', 'Customer role to message'))
    .addStringOption(opt('title', 'Title', false)))
  .addSubcommand(s => s.setName('limits').setDescription('Show or change the CPU and RAM limits')
    .addIntegerOption(opt('cpu', 'CPU percent, 0 = off', false))
    .addIntegerOption(opt('ram', 'RAM percent, 0 = off', false))
    .addIntegerOption(opt('minutes', 'Minutes over the limit before stopping', false)))
  .addSubcommand(s => s.setName('stopall').setDescription('Stop all running servers')
    .addBooleanOption(opt('confirm', 'True to run, empty to preview', false)))
  .addSubcommand(s => s.setName('stopidle').setDescription('Find and stop unused servers')
    .addBooleanOption(opt('confirm', 'True to stop the previewed list', false))
    .addIntegerOption(opt('cpu', 'Idle if CPU is below this percent (default 3)', false)))
  .addSubcommand(s => s.setName('startall').setDescription('Start servers stopped by stopall or stopidle'))
  .addSubcommand(s => s.setName('suspendall').setDescription('Suspend all servers for maintenance')
    .addBooleanOption(opt('confirm', 'True to run, empty to preview', false))
    .addStringOption(opt('reason', 'Reason', false)))
  .addSubcommand(s => s.setName('unsuspendall').setDescription('Restore servers suspended by suspendall'))
  .addSubcommand(s => s.setName('exempt').setDescription('Protect a server from auto stop (run again to undo)')
    .addIntegerOption(pick('id', 'Server')))
  .addSubcommand(s => s.setName('templates').setDescription('List templates'))
  .addSubcommand(s => s.setName('nodes').setDescription('Show node status'))
  .addSubcommand(s => sizeOptions(s.setName('newuser').setDescription('New panel account + server')
    .addUserOption(member)
    .addIntegerOption(pick('node', 'Node'))
    .addIntegerOption(pick('template', 'Template'))
    .addStringOption(opt('name', 'Server name'))))
  .addSubcommand(s => sizeOptions(s.setName('create').setDescription('Server for an existing account')
    .addUserOption(member)
    .addStringOption(opt('email', 'Existing panel account email'))
    .addIntegerOption(pick('node', 'Node'))
    .addIntegerOption(pick('template', 'Template'))
    .addStringOption(opt('name', 'Server name'))))
  .addSubcommand(s => s.setName('suspend').setDescription('Suspend a server')
    .addIntegerOption(pick('id', 'Server'))
    .addStringOption(opt('reason', 'Reason', false)))
  .addSubcommand(s => s.setName('unsuspend').setDescription('Unsuspend a server')
    .addIntegerOption(pick('id', 'Server')))
  .addSubcommand(s => s.setName('relocate').setDescription('Redeploy on another node (data is not copied)')
    .addIntegerOption(pick('id', 'Current server'))
    .addIntegerOption(pick('node', 'Target node'))
    .addIntegerOption(pick('template', 'Template on the target node'))
    .addUserOption(member))
  .addSubcommand(s => s.setName('delete').setDescription('Permanently delete a server')
    .addIntegerOption(pick('id', 'Server'))
    .addIntegerOption(opt('confirm_vmid', 'Type the VMID to confirm')));

const client = new Client({ intents: [GatewayIntentBits.Guilds], allowedMentions: { parse: [] } });
const rewards = require('./rewards')({ client, saved, save, api, deploy, sendDetails, createAccount, card, COLOR, BRAND, env, checkTemplate, nodeOnline });
Object.assign(handlers, rewards.admin);
Object.assign(TITLES, { happyhour: 'Happy Hour', createcode: 'Redeem Code Created', codedrop: 'Code Drop', deletecode: 'Redeem Code Deleted',
  setchannel: 'Activity Channel', livestatus: 'Live Status' });
command
  .addSubcommand(s => s.setName('happyhour').setDescription('Start a 2X invite event')
    .addIntegerOption(opt('hours', 'Duration in hours, 0 = end'))
    .addIntegerOption(opt('cap', 'Max doubled invites per user (default 10)', false)))
  .addSubcommand(s => sizeOptions(s.setName('createcode').setDescription('Create a VPS redeem code')
    .addStringOption(opt('name', 'Plan name'))
    .addIntegerOption(pick('node', 'Node'))
    .addIntegerOption(pick('template', 'Template'))
    .addIntegerOption(opt('uses', 'How many users can redeem it'))
    .addIntegerOption(opt('hours', 'Code expires after this many hours'))))
  .addSubcommand(s => sizeOptions(s.setName('codedrop').setDescription('Drop a one-time VPS code in a channel')
    .addChannelOption(opt('channel', 'Where to drop it'))
    .addStringOption(opt('name', 'Plan name'))
    .addIntegerOption(pick('node', 'Node'))
    .addIntegerOption(pick('template', 'Template')))
    .addIntegerOption(opt('hours', 'Expires after this many hours (default 24)', false)))
  .addSubcommand(s => s.setName('deletecode').setDescription('Delete a redeem code')
    .addStringOption(opt('code', 'Code')))
  .addSubcommand(s => s.setName('setchannel').setDescription('Channel for public activity')
    .addChannelOption(opt('channel', 'Channel')))
  .addSubcommand(s => s.setName('livestatus').setDescription('Post a live node status board')
    .addChannelOption(opt('channel', 'Channel')));
const ptero = require('./ptero')({ api, card, COLOR, installing, publish: rewards.publish });
const userCommands = [
  new SlashCommandBuilder().setName('redeem').setDescription('Redeem a VPS code')
    .addStringOption(opt('code', 'Your code')),
  new SlashCommandBuilder().setName('admin').setDescription('Manage VPS admins (master admin only)')
    .addSubcommand(s => s.setName('add').setDescription('Add a VPS admin').addUserOption(member))
    .addSubcommand(s => s.setName('remove').setDescription('Remove a VPS admin').addUserOption(member))
    .addSubcommand(s => s.setName('list').setDescription('Show the admin team')),
  new SlashCommandBuilder().setName('invites').setDescription('Your live invite progress'),
];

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
  const { name, value } = i.options.getFocused(true);
  if (!admins.has(i.user.id) && !(['template', 'node'].includes(name) && saved.vpsAdmins.includes(i.user.id))) return i.respond([]);
  let items;
  if (name === 'node') {
    items = (await cached('/nodes/health')).nodes.map(n => ({ value: n.id, name: `${n.name} (${nodeOnline(n) ? 'online' : 'offline'})` }));
  } else if (name === 'template') {
    const node = Number(i.options.get?.('node')?.value) || 0;
    items = (await cached('/admin/templates')).templates.filter(t => !node || t.node_id === node)
      .map(t => ({ value: t.id, name: `${t.name} | ${t.node_name} | ${t.available_ips} free IPs` }));
    if (!items.length) items = [{ value: 0, name: 'No template on this node. Create one in the panel.' }];
  } else {
    items = (await cached('/dashboard')).servers.map(s => (
      { value: s.id, name: `VMID ${s.vmid} | ${s.name} | ${s.owner_name} | ${s.node_name}` }));
  }
  const q = String(value).toLowerCase();
  await i.respond(items.filter(x => x.name.toLowerCase().includes(q)).slice(0, 25)
    .map(x => ({ value: x.value, name: x.name.slice(0, 100) })));
}

// --- Resource limit and anti-mining monitor ---
const seen = new Map(); // server id -> latest reading and timers
let lastRun = 0, lastError = '';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const due = (since, minutes) => since && Date.now() - since >= minutes * 60_000;
const notifyAdmins = embed => rewards.publish(embed) && Promise.all([...admins].map(id => client.users.send(id, { embeds: [embed] }).catch(() => {})));

// DM every member of a role, one per second
async function dmRole(roleId, embed) {
  let after = '0', sent = 0, failed = 0;
  for (;;) {
    const page = await client.rest.get(Routes.guildMembers(env.GUILD_ID),
      { query: new URLSearchParams({ limit: '1000', after }) });
    for (const m of page) {
      if (m.user.bot || !m.roles.includes(roleId)) continue;
      try { await client.users.send(m.user.id, { embeds: [embed] }); sent++; } catch { failed++; }
      await sleep(1000);
    }
    if (page.length < 1000) return { sent, failed };
    after = page[page.length - 1].user.id;
  }
}

async function readUsage(id) {
  const res = await api(`/servers/${id}/status`);
  const st = [res, res.status, res.data].find(x => x?.cpu !== undefined || x?.cpu_usage !== undefined) || res;
  const cpu = Number(st.cpu ?? st.cpu_usage) * 100;
  const ram = st.maxmem ? (st.mem / st.maxmem) * 100 : Number(st.mem_usage) * 100;
  if (!Number.isFinite(cpu) && !Number.isFinite(ram)) {
    throw new Error(`No CPU/RAM data from panel: ${JSON.stringify(res).slice(0, 150)}`);
  }
  return { cpu: Math.round(cpu || 0), ram: Math.round(ram || 0), status: st.status,
    net: (st.netin || 0) + (st.netout || 0), uptime: st.uptime || 0, at: Date.now() };
}

async function checkUsage() {
  const { servers } = await api('/dashboard');
  const stale = 5 * 60_000 + servers.length * 2000;
  let error = '';
  for (const s of servers) {
    if (protectedServer(s) || s.is_suspended) { seen.delete(s.id); continue; }
    await sleep(1000); // stay under the API rate limit
    try {
      const u = await readUsage(s.id);
      const now = Date.now();
      let hit = seen.get(s.id);
      if (!hit || now - hit.at > stale || u.status === 'stopped') hit = { lows: 0 };
      Object.assign(hit, u, { at: now });
      seen.set(s.id, hit);
      if (u.status === 'stopped') continue;
      const high = (CPU_LIMIT && u.cpu > CPU_LIMIT) || (RAM_LIMIT && u.ram > RAM_LIMIT);
      const miner = MINER_CPU && u.cpu >= MINER_CPU;
      if (!high && !miner) { // a single low reading does not reset the timer
        if (++hit.lows >= 2) Object.assign(hit, { high: 0, miner: 0, done: false });
        continue;
      }
      hit.lows = 0;
      hit.high = high ? hit.high || now : 0;
      hit.miner = miner ? hit.miner || now : 0;
      console.log(`OVER #${s.id} CPU ${u.cpu}% RAM ${u.ram}% for ${Math.floor((now - (hit.high || hit.miner)) / 60_000)} min`);
      const reason = due(hit.miner, MINER_MINUTES) ? 'Suspected crypto mining (sustained very high CPU).'
        : due(hit.high, LIMIT_MINUTES) ? 'Resource limit exceeded.' : null;
      if (!reason || hit.done) continue;
      if (!ALERT_ONLY) await api(`/servers/${s.id}/action`, { method: 'POST', body: { action: 'stop' } });
      if (ALERT_ONLY) hit.done = true; else hit.high = hit.miner = 0; // restart the timer
      console.log(new Date().toISOString(), ALERT_ONLY ? 'ALERT' : 'STOPPED',
        `#${s.id} VMID ${s.vmid} ${s.name} owner=${s.owner_name} CPU ${u.cpu}% RAM ${u.ram}% - ${reason}`);
      await notifyAdmins(card(ALERT_ONLY ? 'Usage Alert' : 'Server Stopped Automatically', reason,
        ALERT_ONLY ? COLOR.warn : COLOR.error).addFields(
        { name: 'Server', value: `${s.name} (#${s.id}, VMID ${s.vmid})` },
        { name: 'Owner', value: String(s.owner_name), inline: true },
        { name: 'Node', value: String(s.node_name), inline: true },
        { name: 'Usage', value: `CPU ${u.cpu}% · RAM ${u.ram}%`, inline: true }));
    } catch (e) {
      error = `#${s.id}: ${e.message}`;
      console.error('Usage check', error);
    }
  }
  lastError = error;
  lastRun = Date.now();
}

async function monitor() {
  await checkUsage().catch(e => { lastError = e.message; console.error('Monitor:', e.message); });
  setTimeout(monitor, 60_000);
}

client.once(Events.ClientReady, async () => {
  await client.application.commands.set([command, ...userCommands, ptero.command].map(c => c.toJSON()), env.GUILD_ID);
  console.log(`Online: ${client.user.tag}`);
  monitor();
  rewards.start();
});

async function adminCommand(i) {
  const reply = (title, text, color, flags) => i.reply({ embeds: [card(title, text, color)], flags, allowedMentions: { parse: [] } });
  const fail = text => reply('Request Failed', text, COLOR.error, MessageFlags.Ephemeral);
  if (!admins.has(i.user.id)) return fail('Only the master admin can manage admins.');
  const sub = i.options.getSubcommand();
  if (sub !== 'list') {
    const u = i.options.getUser('member');
    if (u.bot || admins.has(u.id)) return fail('Choose a normal member who is not a master admin.');
    const before = saved.vpsAdmins;
    saved.vpsAdmins = sub === 'add' ? [...new Set([...before, u.id])] : before.filter(id => id !== u.id);
    if (!save()) { saved.vpsAdmins = before; return fail('limits.json is not writable, nothing changed.'); }
  }
  const list = ids => ids.map(id => `<@${id}>`).join(', ') || 'none';
  return reply('Admin Team', `**Master admin:** ${list([...admins])}\n**VPS admins** (can only give VPS): ${list(saved.vpsAdmins)}`, COLOR.ok);
}

client.on(Events.InteractionCreate, async i => {
  if (await ptero.interaction(i).catch(e => { console.error('Ptero:', e.message); return true; })) return;
  if (i.isAutocomplete() && i.commandName === 'vps') return autocomplete(i).catch(console.error);
  if (i.isChatInputCommand() && ['redeem', 'invites'].includes(i.commandName)) return rewards.user(i).catch(console.error);
  if (i.isChatInputCommand() && i.commandName === 'admin') return adminCommand(i).catch(console.error);
  if (!i.isChatInputCommand() || i.commandName !== 'vps') return;
  const flags = MessageFlags.Ephemeral;
  if (!canUse(i.user.id, i.options.getSubcommand())) {
    return i.reply({ embeds: [card('Access Denied', 'You are not authorized to use this command.', COLOR.error)], flags });
  }
  const sub = i.options.getSubcommand();
  await i.deferReply(sub === 'createcode' ? { flags } : {});
  console.log(new Date().toISOString(), i.user.tag, sub, i.options.getInteger('id') ?? '');
  try {
    const out = await handlers[sub](i.options);
    const { text, extra = [] } = typeof out === 'string' ? { text: out } : out;
    const color = ['suspend', 'delete'].includes(sub) ? COLOR.warn : COLOR.ok;
    await i.editReply({ embeds: [card(TITLES[sub], text, color)] });
    if (extra.length) await i.followUp({ embeds: extra, flags });
  } catch (e) {
    const msg = e.name === 'TimeoutError'
      ? 'The panel did not respond in time. Check /vps list before trying again.' : e.message;
    await i.deleteReply().catch(() => {});
    await i.followUp({ embeds: [card('Request Failed', msg, COLOR.error)], flags });
  }
});

process.on('unhandledRejection', console.error);
// add the member and invite intents only if they are enabled, so the bot never fails to start
(async () => {
  const app = await fetch('https://discord.com/api/v10/applications/@me', { headers: { Authorization: `Bot ${env.DISCORD_TOKEN}` } })
    .then(r => r.json()).catch(() => ({}));
  if (app.flags & ((1 << 14) | (1 << 15))) {
    client.options.intents = new IntentsBitField([GatewayIntentBits.Guilds, GatewayIntentBits.GuildMembers, GatewayIntentBits.GuildInvites]);
  }
  await client.login(env.DISCORD_TOKEN);
})();
