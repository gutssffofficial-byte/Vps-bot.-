// Invites, happy hour, redeem codes, activity channel and live node status
const { randomBytes } = require('node:crypto');

module.exports = x => {
  const { checkTemplate = async () => {}, nodeOnline = n => n.status === 'online' } = x;
  const { client, saved, save, api, deploy, sendDetails, createAccount, card, COLOR, BRAND } = x;
  for (const k of ['invites', 'codes', 'accounts']) saved[k] ||= {};
  saved.joined ||= [];
  const MIN_AGE = 7 * 86_400_000; // newer Discord accounts do not count
  const busy = new Set();
  // cap on invite DMs per hour, so a join raid cannot get the bot flagged
  const DM_CAP = Number(x.env.INVITE_DM_PER_HOUR ?? 20);
  let dmTimes = [];
  async function inviteDM(user, embed) {
    dmTimes = dmTimes.filter(t => Date.now() - t < 3_600_000);
    if (dmTimes.length >= DM_CAP) return;
    dmTimes.push(Date.now());
    await user.send({ embeds: [embed] }).catch(e => console.error('Invite DM:', e.message));
  }
  let uses = new Map(), guild;

  const publish = async embed => {
    if (!saved.activity) return;
    try { await (await client.channels.fetch(saved.activity)).send({ embeds: [embed] }); }
    catch (e) { console.error('Activity channel:', e.message); }
  };
  const happy = () => saved.happy && saved.happy.until > Date.now() ? saved.happy : null;
  const bar = (n, max) => '▰'.repeat(Math.round(10 * Math.min(n, max) / (max || 1))).padEnd(10, '▱');
  const stats = id => saved.invites[id] ||= { real: 0, bonus: 0 };

  function progress(id) {
    const s = stats(id), h = happy();
    const fields = [];
    if (h) {
      const done = h.done[id] || 0;
      fields.push({ name: '⚡ Your 2X Multiplier Progress', value: `• Doubled Invites: \`${done} / ${h.cap}\`\n` +
        `• 2X Bonus Invites Left: \`${h.cap - done}\` until your cap\n${bar(done, h.cap)}` });
    }
    fields.push({ name: '🎁 Your Total Reward Stats', value: `• Real Invites: \`${s.real}\`\n• 2X Bonus Invites: \`+${s.bonus}\`\n• **Total Valid Invites:** \`${s.real + s.bonus}\`` },
      { name: '🎯 Server Event Goal', value: h ? `• Current Status: \`Active\` (ends <t:${Math.floor(h.until / 1000)}:R>)` : '• Current Status: `No event`' });
    return fields;
  }
  const rewardCard = (title, text, color, footer = `${BRAND} Rewards • Keep inviting to earn free hosting!`) =>
    card(title, text, color).setFooter({ text: footer });

  async function snapshot() {
    uses = new Map((await guild.invites.fetch()).map(i => [i.code, { n: i.uses, by: i.inviterId }]));
  }

  async function onJoin(member) {
    if (member.guild.id !== x.env.GUILD_ID || member.user.bot) return;
    const before = uses;
    await snapshot();
    const hit = [...uses].find(([code, v]) => v.n > (before.get(code)?.n || 0));
    const by = hit?.[1].by;
    const rejoin = saved.joined.includes(member.id);
    if (!rejoin) saved.joined.push(member.id);
    save();
    if (!by || by === member.id) return;
    const inviter = await client.users.fetch(by);
    if (inviter.bot) return;
    const name = `**${member.user.username}**`;
    let embed;
    if (rejoin) {
      embed = rewardCard('ℹ️ Invite Notice: Re-join Detected', `Hello ${inviter},\n\n${name} joined using your invite link, but previously joined this server.\n\n` +
        '**Re-joins do not qualify for referral rewards or 2X bonus multipliers.**', COLOR.warn, `${BRAND} Anti-Abuse Security Guard`);
    } else if (Date.now() - member.user.createdTimestamp < MIN_AGE) {
      embed = rewardCard('ℹ️ Invite Not Counted', `${name} joined with your link, but the account is less than 7 days old.`, COLOR.warn, `${BRAND} Anti-Abuse Security Guard`);
    } else {
      const s = stats(by), h = happy();
      s.real++;
      const doubled = h && (h.done[by] || 0) < h.cap;
      if (doubled) { s.bonus++; h.done[by] = (h.done[by] || 0) + 1; }
      save();
      embed = rewardCard(doubled ? '🎉 2X Multiplier Bonus Activated!' : '📨 New Invite!',
        `Great job, ${inviter}!\n${name} just joined using your invite link!` +
        (doubled ? '\nBecause the **2X Event** is active, this invite was **DOUBLED**! 🚀' : ''), COLOR.ok).addFields(progress(by));
    }
    await inviteDM(inviter, embed);
    await publish(embed);
  }

  async function updateStatus() {
    if (!saved.status) return;
    try {
      const { nodes } = await api('/nodes/health');
      const channel = await client.channels.fetch(saved.status.channel);
      const embed = card('🌐 Live Node Status', nodes.map(n => `${nodeOnline(n) ? '🟢' : '🔴'} **${n.name}** · ${nodeOnline(n) ? 'online' : 'offline'}`).join('\n') +
        `\n\nUpdated <t:${Math.floor(Date.now() / 1000)}:R>`);
      const old = saved.status.message && await channel.messages.fetch(saved.status.message).catch(() => null);
      if (old) await old.edit({ embeds: [embed] });
      else { saved.status.message = (await channel.send({ embeds: [embed] })).id; save(); }
    } catch (e) { console.error('Live status:', e.message); }
  }

  async function start() {
    const tick = async () => { await updateStatus(); setTimeout(tick, 60_000); };
    tick();
    try {
      guild = await client.guilds.fetch(x.env.GUILD_ID);
      const members = await guild.members.fetch();
      saved.joined = [...new Set([...saved.joined, ...members.keys()])];
      save();
      await snapshot();
      client.on('guildMemberAdd', m => onJoin(m).catch(e => console.error('Invite:', e.message)));
      client.on('inviteCreate', () => snapshot().catch(() => {}));
    } catch (e) {
      console.error('Invite tracking is OFF (enable Server Members Intent and give Manage Server):', e.message);
    }
  }

  function makeCode(o, max, hours) {
    if (max < 1 || hours < 1) throw new Error('Uses and hours must be at least 1.');
    const code = `NOVA-${randomBytes(4).toString('hex').toUpperCase()}`;
    saved.codes[code] = {
      name: o.getString('name'), template: o.getInteger('template'), max, until: Date.now() + hours * 3_600_000, used: [],
      cores: o.getInteger('cores'), ram: o.getInteger('ram'), disk: o.getInteger('disk'), days: o.getInteger('days'),
    };
    if (!save()) throw new Error('limits.json is not writable, the code could not be saved.');
    return code;
  }

  // members with this role cannot claim giveaway codes
  const BLOCKED_ROLE = x.env.BLOCKED_ROLE_ID || '1553365487889547304';
  const isBlocked = m => !m || (m.roles.cache ? m.roles.cache.has(BLOCKED_ROLE) : m.roles.includes(BLOCKED_ROLE));

  const dropMessage = (code, c, status) => {
    const specs = [c.cores && `${c.cores} vCPU`, c.ram && `${c.ram} MB RAM`, c.disk && `${c.disk} GB Disk`].filter(Boolean).join(' · ');
    const embed = card(`🎁 ${BRAND} VPS Giveaway`, status
      ? `${status}\n\n~~\`${code}\`~~`
      : `**The first eligible member to claim wins a free VPS.**\n## \`${code}\`\nClaim it with \`/redeem\``, status ? COLOR.warn : COLOR.info)
      .addFields(
        { name: 'Plan', value: c.name, inline: true },
        { name: 'Specifications', value: specs || 'Standard', inline: true },
        { name: 'Validity', value: c.days ? `${c.days} days` : 'Standard', inline: true },
        { name: 'Code expires', value: `<t:${Math.floor(c.until / 1000)}:R>`, inline: true },
        { name: 'Eligibility', value: `Not open to members with <@&${BLOCKED_ROLE}>`, inline: true });
    return { content: '', embeds: [embed], allowedMentions: { parse: [] } };
  };
  async function updateDrop(code, c, status) {
    if (!c.drop) return;
    try {
      const channel = await client.channels.fetch(c.drop.channel);
      await (await channel.messages.fetch(c.drop.message)).edit(dropMessage(code, c, status));
    } catch (e) { console.error('Code drop:', e.message); }
  }

  const admin = {
    async happyhour(o) {
      const hours = o.getInteger('hours');
      if (hours <= 0) { delete saved.happy; save(); return 'Happy hour ended.'; }
      saved.happy = { until: Date.now() + hours * 3_600_000, cap: o.getInteger('cap') ?? 10, done: {} };
      save();
      const text = `Every invite counts **2X** until <t:${Math.floor(saved.happy.until / 1000)}:f> (up to ${saved.happy.cap} doubled invites per user).`;
      await publish(rewardCard('🎉 Happy Hour is Live!', text, COLOR.ok));
      return text;
    },
    async createcode(o) {
      await checkTemplate(o);
      const code = makeCode(o, o.getInteger('uses'), o.getInteger('hours'));
      const c = saved.codes[code];
      return `Code: \`${code}\`\nPlan: **${c.name}** · ${c.max} uses · expires <t:${Math.floor(c.until / 1000)}:R>\nUsers redeem it with \`/redeem\`.`;
    },
    async codedrop(o) {
      await checkTemplate(o);
      const channel = await client.channels.fetch(o.getChannel('channel').id);
      const code = makeCode(o, 1, o.getInteger('hours') ?? 24);
      saved.codes[code].giveaway = true; // set before posting, so the role rule applies at once
      const message = await channel.send(dropMessage(code, saved.codes[code]));
      saved.codes[code].drop = { channel: channel.id, message: message.id };
      save();
      return `One-time code dropped in <#${channel.id}>.`;
    },
    async deletecode(o) {
      const code = o.getString('code').trim().toUpperCase();
      if (!saved.codes[code]) throw new Error('Code not found.');
      delete saved.codes[code]; save();
      return `Code \`${code}\` deleted.`;
    },
    async setchannel(o) {
      saved.activity = o.getChannel('channel').id; save();
      return `Public activity will be posted in <#${saved.activity}>.`;
    },
    async livestatus(o) {
      saved.status = { channel: o.getChannel('channel').id }; save();
      await updateStatus();
      return `Live node status is shown in <#${saved.status.channel}> and updates every minute.`;
    },
  };

  async function redeem(i) {
    const code = i.options.getString('code').trim().toUpperCase();
    const c = saved.codes[code], id = i.user.id;
    const fail = !c ? 'Invalid code.' : c.until < Date.now() ? 'This code has expired.'
      : (c.giveaway || c.drop) && isBlocked(i.member) ? `You are not eligible for this giveaway because you have the <@&${BLOCKED_ROLE}> role.`
      : c.used.includes(id) ? 'You have already used this code.' : c.used.length >= c.max ? 'This code is fully used.'
      : busy.has(id) ? 'Your previous request is still running.' : null;
    if (fail) return i.editReply({ embeds: [card('Redeem Failed', fail, COLOR.error)] });
    busy.add(id); c.used.push(id); save(); // reserve before any waiting
    const step = text => i.editReply({ embeds: [card('⏳ Creating your VPS', text)] });
    await updateDrop(code, c, `## ⏳ Being claimed by ${i.user}...`);
    let account;
    try {
      let userId = saved.accounts[id];
      await step('▰▱▱ Preparing your account...');
      if (!userId) { account = await createAccount(api); userId = saved.accounts[id] = account.id; save(); }
      await step('▰▰▱ Deploying your server. This can take a few minutes...');
      const host = c.giveaway || c.drop ? 'Novanodes-giveaway-winner' : `nova-${id.slice(-6)}-${randomBytes(2).toString('hex')}`;
      const r = await deploy(c.template, { userId, name: host, hostname: host.toLowerCase(),
        cores: c.cores ?? undefined, memory: c.ram ?? undefined, disk_size: c.disk ?? undefined, duration_days: c.days ?? undefined });
      const { note, extra } = await sendDetails(i.user, r, account);
      await i.editReply({ embeds: [card('✅ VPS Ready', `▰▰▰ ${note}`, COLOR.ok), ...extra] });
      await updateDrop(code, c, `## ✅ This code has been redeemed by ${i.user} (**${i.user.username}**)`);
      await publish(card('🎁 Code Redeemed', `${i.user} received a **${c.name}** VPS. ${c.max - c.used.length} uses left.`, COLOR.ok));
    } catch (e) {
      c.used = c.used.filter(u => u !== id); save();
      await updateDrop(code, c);
      console.error('Redeem:', e.message);
      const login = account ? `\nYour panel login: ${account.email} / ||${account.password}||` : '';
      await i.editReply({ embeds: [card('Redeem Failed', `Your server could not be created. Please contact staff.${login}`, COLOR.error)] });
    } finally { busy.delete(id); }
  }

  async function user(i) {
    await i.deferReply({ flags: 64 }); // private: may contain login details
    if (i.commandName === 'redeem') return redeem(i);
    return i.editReply({ embeds: [rewardCard('📊 Your Invite Progress', `${i.user}, here is your live progress.`).addFields(progress(i.user.id))] });
  }

  return { admin, user, start, publish };
};
