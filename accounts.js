// Auto-creates panel accounts: novauser-13@gmail.com, novauser-14@gmail.com, ...
const { randomBytes } = require('node:crypto');

const PREFIX = 'novauser-';
const DOMAIN = '@gmail.com';
const START = Number(process.env.EMAIL_START ?? 13);

const numberOf = email => {
  const e = String(email || '').toLowerCase();
  if (!e.startsWith(PREFIX) || !e.endsWith(DOMAIN)) return 0;
  const n = e.slice(PREFIX.length, -DOMAIN.length);
  return /^\d+$/.test(n) ? Number(n) : 0;
};

// api = the panel request function from bot.js
module.exports = async function createAccount(api) {
  const res = await api('/admin/users');
  const users = Array.isArray(res) ? res : res.users || res.data || [];
  let n = Math.max(START - 1, ...users.map(u => numberOf(u.email))) + 1;
  for (let tries = 0; ; tries++, n++) {
    const username = `${PREFIX}${n}`, email = username + DOMAIN;
    const password = randomBytes(12).toString('base64url');
    try {
      const r = await api('/admin/users', { method: 'POST', body: { username, email, password, role: 'user' } });
      const id = r.id ?? r.user?.id ?? (await api(`/users/email/${encodeURIComponent(email)}`)).user?.id;
      return { id, email, password };
    } catch (e) {
      if (tries >= 5 || !/exist|taken|already|unique/i.test(e.message)) throw e;
    }
  }
};
