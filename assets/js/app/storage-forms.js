// Connection forms for each storage type, with guided steps and live checks.
// Shared by the setup wizard and Settings → Storage.
import { h, uid, formatBytes } from '../lib/util.js';
import { icon, GOOGLE_G } from '../ui/icons.js';
import { KINDS } from '../storage/index.js';
import { TelegramStore, extractToken, looksLikeToken } from '../storage/telegram.js';
import { S3Store } from '../storage/s3.js';

function statusLine() {
  const el = h('p', { class: 'status-line', role: 'status', 'aria-live': 'polite' });
  return {
    el,
    ok(t) { el.className = 'status-line ok'; el.innerHTML = `${icon('check-circle', 'i-sm')}<span></span>`; el.lastChild.textContent = t; },
    bad(t) { el.className = 'status-line bad'; el.innerHTML = `${icon('alert', 'i-sm')}<span></span>`; el.lastChild.textContent = t; },
    busy(t) { el.className = 'status-line'; el.textContent = t; },
    clear() { el.className = 'status-line'; el.textContent = ''; },
  };
}

const field = (label, input, hint) => h('label', { class: 'field' }, h('span', null, label), input, hint ? h('small', null, hint) : null);

export function kindPicker(selected, onPick, { kinds = ['telegram', 's3', 'gdrive', 'local'], recommend = 'telegram' } = {}) {
  const wrap = h('div', { class: 'choices', role: 'radiogroup' });
  const render = (sel) => {
    wrap.replaceChildren(...kinds.map((k) => h('button', {
      type: 'button', class: 'choice', role: 'radio', 'aria-checked': String(sel === k),
      onclick: () => { render(k); onPick(k); },
    },
    h('span', { class: 'radio' }),
    h('span', null, h('strong', null, KINDS[k].name, k === recommend ? h('span', { class: 'pill accent', style: 'margin-left:8px;vertical-align:1px' }, 'Recommended') : null), h('small', null, KINDS[k].blurb)),
    h('span', { class: 'cap' }, KINDS[k].capacity))));
  };
  render(selected);
  return wrap;
}

// opts.onReady (Telegram only): called once a pasted token has been checked and its channel verified.
export function storageForm(kind, ctx, existing, opts = {}) {
  if (kind === 'telegram') return telegramForm(ctx, existing, opts);
  if (kind === 's3') return s3Form(ctx, existing);
  if (kind === 'gdrive') return driveForm(ctx, existing);
  return localForm(existing);
}

/* ---------- Telegram ---------- */
function telegramForm(ctx, existing, opts = {}) {
  const api = h('input', { class: 'input mono', value: existing?.api || 'https://api.telegram.org', spellcheck: 'false' });
  const token = h('input', { class: 'input mono', type: 'password', placeholder: 'Paste the token, or BotFather’s whole message', autocomplete: 'off', spellcheck: 'false', value: existing?.bots?.[0] || '' });
  const chat = h('input', { class: 'input mono', placeholder: '-100…', spellcheck: 'false', value: existing?.chat || '' });
  const extra = h('textarea', { class: 'textarea mono', rows: 3, placeholder: 'Optional: one more bot token per line', spellcheck: 'false' });
  extra.value = (existing?.bots || []).slice(1).join('\n');
  const tokenS = statusLine(), chatS = statusLine(), extraS = statusLine();
  const found = h('div', { class: 'chat-pick' });
  let verified = existing ? `${existing.bots?.[0]}|${existing.chat}` : null;

  const apiBase = () => api.value.trim().replace(/\/+$/, '') || 'https://api.telegram.org';

  const checkToken = async () => {
    tokenS.busy('Checking the token…');
    try {
      const me = await TelegramStore.check(apiBase(), token.value.trim());
      tokenS.ok(`Connected to @${me.username}`);
      return me;
    } catch (e) { tokenS.bad(e.message); throw e; }
  };

  const findChats = async () => {
    found.replaceChildren();
    chatS.busy('Looking for channels your bot was added to…');
    try {
      await checkToken();
      const chats = await TelegramStore.detectChats(apiBase(), token.value.trim());
      if (!chats.length) { chatS.bad('No channel found yet. Add the bot as an admin, post any message in the channel, then try again.'); return; }
      chatS.clear();
      for (const c of chats) {
        found.append(h('button', {
          type: 'button', class: 'choice', role: 'radio', 'aria-checked': String(chat.value === c.id),
          onclick: (ev) => { chat.value = c.id; [...found.children].forEach((b) => b.setAttribute('aria-checked', String(b === ev.currentTarget))); verify().catch(() => {}); },
        }, h('span', { class: 'radio' }), h('span', null, h('strong', null, c.title), h('small', null, `${c.type} · ${c.id}`)), h('span')));
      }
      if (chats.length === 1) { chat.value = chats[0].id; found.firstChild.setAttribute('aria-checked', 'true'); await verify(); }
    } catch (e) { if (!tokenS.el.classList.contains('bad')) chatS.bad(e.message); }
  };

  const verify = async () => {
    chatS.busy('Sending a test file and deleting it…');
    try {
      const info = await TelegramStore.verifyChat(apiBase(), token.value.trim(), chat.value.trim());
      chatS.ok(`Ready — the bot can store files in “${info.title || chat.value}”.`);
      verified = `${token.value.trim()}|${chat.value.trim()}`;
    } catch (e) { chatS.bad(e.message); verified = null; throw e; }
  };

  // Paste once, and the rest happens by itself: tidy the token → check it → find the channel → test it.
  let run = 0, timer = 0;
  const autoConnect = async () => {
    const mine = ++run;
    await findChats();
    if (mine === run && verified && verified === `${token.value.trim()}|${chat.value.trim()}`) opts.onReady?.();
  };
  // Read the clipboard text itself, while it still has its line breaks.
  token.addEventListener('paste', (e) => {
    const text = e.clipboardData?.getData('text') || '';
    if (!looksLikeToken(text)) return;
    e.preventDefault();
    token.value = extractToken(text);
    token.dispatchEvent(new Event('input', { bubbles: true }));
  });
  token.addEventListener('input', () => {
    const clean = extractToken(token.value);
    if (looksLikeToken(token.value) && clean !== token.value) token.value = clean;
    clearTimeout(timer);
    if (looksLikeToken(clean)) timer = setTimeout(autoConnect, 300);
    else if (clean) tokenS.busy('That doesn’t look like a bot token yet. A token looks like 1234567890:AAF… (digits, a colon, then a long code).');
    else tokenS.clear();
  });

  const checkExtra = async () => {
    const tokens = extra.value.split(/\s+/).map((t) => t.trim()).filter(Boolean);
    if (!tokens.length) { extraS.clear(); return []; }
    extraS.busy(`Checking ${tokens.length} extra bot${tokens.length > 1 ? 's' : ''}…`);
    for (const t of tokens) {
      try { await TelegramStore.verifyChat(apiBase(), t, chat.value.trim()); }
      catch (e) { extraS.bad(`Bot ${t.split(':')[0]}: ${e.message}`); throw e; }
    }
    extraS.ok(`${tokens.length + 1} speed lanes ready.`);
    return tokens;
  };

  const el = h('div', { style: 'display:grid;gap:22px' },
    h('ol', { class: 'steps-list' },
      h('li', null, h('div', null,
        h('b', null, 'Create your bot. '), 'In Telegram, open ', h('a', { class: 'link', href: 'https://t.me/BotFather', target: '_blank', rel: 'noopener' }, '@BotFather'),
        ', send ', h('code', null, '/newbot'), ', pick any name, then a username ending in “bot”. Paste the token it gives you:',
        h('div', { style: 'display:flex;gap:8px;margin-top:10px' }, token, h('button', { type: 'button', class: 'btn', onclick: () => checkToken().catch(() => {}) }, 'Check')),
        tokenS.el)),
      h('li', null, h('div', null, h('b', null, 'Make a private channel. '), 'New Channel → any name (for example “Nutcracker vault”) → Private.')),
      h('li', null, h('div', null, h('b', null, 'Add the bot as an admin. '), 'Channel → Administrators → Add Admin → your bot. Allow posting, editing and deleting messages, and changing channel info.')),
      h('li', null, h('div', null,
        h('b', null, 'Connect the channel. '),
        h('div', { style: 'display:flex;gap:8px;margin-top:10px;flex-wrap:wrap' }, h('button', { type: 'button', class: 'btn btn-primary', onclick: findChats }, 'Find my channel'), chat, h('button', { type: 'button', class: 'btn', onclick: () => verify().catch(() => {}) }, 'Test')),
        found, chatS.el))),
    h('details', null, h('summary', { class: 'link', style: 'cursor:pointer' }, 'Faster uploads with extra bots (optional)'),
      h('div', { style: 'display:grid;gap:10px;margin-top:12px' },
        h('p', { class: 'muted', style: 'font-size:14px' }, 'Telegram limits how fast one bot can post. Every extra bot (made the same way, and added as an admin to the same channel) adds another lane. You can add these later too.'),
        extra, extraS.el)),
    h('details', null, h('summary', { class: 'link', style: 'cursor:pointer' }, 'Advanced'),
      h('div', { style: 'margin-top:12px' }, field('Bot API server', api, 'Leave as is unless you run your own Bot API server.'))));

  return {
    el,
    async getConfig() {
      if (!token.value.trim()) throw new Error('Paste your bot token first.');
      if (!chat.value.trim()) throw new Error('Connect your channel first.');
      if (verified !== `${token.value.trim()}|${chat.value.trim()}`) await verify();
      const more = await checkExtra();
      return { id: existing?.id || `tg-${uid(4)}`, kind: 'telegram', label: 'Telegram', api: apiBase(), chat: chat.value.trim(), bots: [token.value.trim(), ...more], ...(existing?.relay ? { relay: existing.relay } : {}) };
    },
  };
}

/* ---------- S3 (R2 / B2) ---------- */
const PRESETS = {
  r2: { label: 'Cloudflare R2', endpoint: 'https://ACCOUNT_ID.r2.cloudflarestorage.com', region: 'auto', quota: 10, hint: 'Cloudflare dashboard → R2 → your bucket. The account ID is in the R2 overview; create keys under “Manage R2 API tokens” (Object Read & Write).' },
  b2: { label: 'Backblaze B2', endpoint: 'https://s3.us-west-004.backblazeb2.com', region: 'us-west-004', quota: 10, hint: 'Backblaze → Buckets (private) → the “Endpoint” shown on the bucket. Create an application key with read and write access.' },
  other: { label: 'S3 bucket', endpoint: 'https://', region: 'us-east-1', quota: 0, hint: 'Any S3-compatible service that supports browser CORS.' },
};

function corsRule(preset) {
  const origin = location.origin;
  if (preset === 'b2') {
    return JSON.stringify([{ corsRuleName: 'nutcracker', allowedOrigins: [origin], allowedHeaders: ['*'], allowedOperations: ['s3_get', 's3_put', 's3_delete', 's3_head'], exposeHeaders: ['ETag'], maxAgeSeconds: 3600 }], null, 2);
  }
  return JSON.stringify([{ AllowedOrigins: [origin], AllowedMethods: ['GET', 'PUT', 'DELETE', 'HEAD'], AllowedHeaders: ['*'], ExposeHeaders: ['ETag'], MaxAgeSeconds: 3600 }], null, 2);
}

function s3Form(ctx, existing) {
  let preset = existing?.preset || 'r2';
  const endpoint = h('input', { class: 'input mono', spellcheck: 'false', value: existing?.endpoint || PRESETS.r2.endpoint });
  const region = h('input', { class: 'input mono', spellcheck: 'false', value: existing?.region || 'auto' });
  const bucket = h('input', { class: 'input mono', spellcheck: 'false', placeholder: 'my-vault', value: existing?.bucket || '' });
  const akid = h('input', { class: 'input mono', spellcheck: 'false', autocomplete: 'off', value: existing?.accessKeyId || '' });
  const secret = h('input', { class: 'input mono', type: 'password', autocomplete: 'off', value: existing?.secretAccessKey || '' });
  const quota = h('input', { class: 'input', type: 'number', min: '0', step: '1', value: String(existing?.quota ? existing.quota / 1e9 : 10) });
  const hint = h('p', { class: 'muted', style: 'font-size:14px' });
  const cors = h('pre', { class: 'mono', style: 'margin:0;padding:14px;border-radius:12px;background:var(--bg-sunk);border:1px solid var(--line);font-size:12px;overflow:auto;max-height:200px' });
  const s = statusLine();
  const seg = h('div', { class: 'segmented', role: 'group' });
  const setPreset = (p, fill) => {
    preset = p;
    [...seg.children].forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.p === p)));
    if (fill) { endpoint.value = PRESETS[p].endpoint; region.value = PRESETS[p].region; quota.value = String(PRESETS[p].quota || ''); }
    hint.textContent = PRESETS[p].hint;
    cors.textContent = corsRule(p);
  };
  for (const p of Object.keys(PRESETS)) seg.append(h('button', { type: 'button', 'data-p': p, onclick: () => setPreset(p, true) }, PRESETS[p].label));
  setPreset(preset, false);

  const cfg = () => ({
    id: existing?.id || `s3-${uid(4)}`, kind: 's3', preset, label: PRESETS[preset].label,
    endpoint: endpoint.value.trim().replace(/\/+$/, ''), region: region.value.trim() || 'auto', bucket: bucket.value.trim(),
    accessKeyId: akid.value.trim(), secretAccessKey: secret.value.trim(), quota: Math.max(0, Number(quota.value) || 0) * 1e9, prefix: 'nutcracker/',
  });
  const test = async () => {
    s.busy('Connecting to the bucket…');
    const store = new S3Store(cfg(), { vaultId: 'probe' });
    try { await store.connect(); s.ok('Connected. The bucket accepts requests from this site.'); }
    catch (e) { s.bad(e.message); throw e; }
  };

  const el = h('div', { style: 'display:grid;gap:16px' },
    seg, hint,
    field('Endpoint', endpoint),
    h('div', { style: 'display:grid;grid-template-columns:1fr 1fr;gap:12px' }, field('Bucket', bucket), field('Region', region)),
    field('Access key ID', akid), field('Secret access key', secret),
    field('Free space to use (GB)', quota, 'Nutcracker stops sending backup copies here before this fills up.'),
    h('details', null, h('summary', { class: 'link', style: 'cursor:pointer' }, 'Bucket CORS rule (required, copy into the bucket settings)'),
      h('div', { style: 'display:grid;gap:8px;margin-top:10px' }, cors, h('button', { type: 'button', class: 'btn btn-sm', style: 'justify-self:start', onclick: () => navigator.clipboard?.writeText(cors.textContent) }, 'Copy rule'))),
    h('div', { style: 'display:flex;gap:8px;align-items:center' }, h('button', { type: 'button', class: 'btn', onclick: () => test().catch(() => {}) }, 'Test connection')), s.el);
  return {
    el,
    async getConfig() {
      const c = cfg();
      if (!c.endpoint.startsWith('https://') || c.endpoint.includes('ACCOUNT_ID')) throw new Error('Enter your bucket’s endpoint URL.');
      if (!c.bucket || !c.accessKeyId || !c.secretAccessKey) throw new Error('Fill in the bucket name and both keys.');
      await test();
      return c;
    },
  };
}

/* ---------- Google Drive ---------- */
function driveForm(ctx, existing) {
  const s = statusLine();
  let ok = Boolean(existing && ctx.google?.accessToken());
  if (!ctx.google?.configured) {
    return {
      el: h('div', { class: 'note' }, h('span', { html: icon('info') }), h('div', null, 'Google needs a free client ID before Nutcracker can use your Drive. Follow ', h('b', null, 'docs/SETUP.md → Google sign-in'), ', add the ID to ', h('code', null, 'config.js'), ', then come back here.')),
      async getConfig() { throw new Error('Google sign-in isn’t configured yet.'); },
    };
  }
  const btn = h('button', { type: 'button', class: 'btn', html: `${GOOGLE_G}<span>Connect Google Drive</span>` });
  btn.addEventListener('click', () => {
    const p = ctx.google.signIn({ prompt: ctx.google.accessToken() ? '' : 'consent' });
    s.busy('Waiting for Google…');
    p.then(async () => {
      const prof = await ctx.google.profile();
      if (!(await ctx.google.isAllowed(prof.email))) { ctx.google.signOut(); throw new Error('That Google account isn’t the one this vault is set up for.'); }
      let used = '';
      try {
        const r = await ctx.google.fetch('https://www.googleapis.com/drive/v3/about?fields=storageQuota');
        const q = (await r.json()).storageQuota || {};
        if (q.limit) used = ` · ${formatBytes(Number(q.usage))} of ${formatBytes(Number(q.limit))} used`;
      } catch {}
      s.ok(`Connected as ${prof.email}${used}`);
      ok = true;
    }).catch((e) => s.bad(e.message));
  });
  const el = h('div', { style: 'display:grid;gap:14px' },
    h('p', { class: 'muted', style: 'font-size:14.5px' }, 'Encrypted pieces go into a hidden app folder in your own Drive. They don’t show up in the Drive app and no other app can read them. They do count toward your 15 GB.'),
    h('div', null, btn), s.el);
  return {
    el,
    async getConfig() {
      if (!ok) throw new Error('Connect your Google Drive first.');
      return { id: existing?.id || `gd-${uid(4)}`, kind: 'gdrive', label: 'Google Drive' };
    },
  };
}

/* ---------- This device ---------- */
function localForm(existing) {
  return {
    el: h('div', { class: 'note warn' }, h('span', { html: icon('alert') }), h('div', null, 'Files stay encrypted inside this browser. Handy for trying Nutcracker out, but it uses this device’s storage and other devices can’t see them. Switch to Telegram for the real thing.')),
    async getConfig() { return { id: existing?.id || `local-${uid(4)}`, kind: 'local', label: 'This device' }; },
  };
}
