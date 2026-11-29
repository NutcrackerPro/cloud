// Telegram backend — unlimited free storage.
//
// Encrypted pieces are posted as documents into a private channel by your own bot(s).
// Bot API limits: uploads ≤ 50 MB, downloads ≤ 20 MB per document, so pieces stay under 19 MB.
// Each extra bot is an extra "speed lane": Telegram rate-limits per bot, so N bots ≈ N× upload speed.
//
// CORS note: api.telegram.org answers preflight (OPTIONS) requests with 501, so every call here is a
// "simple" request with no custom headers: a GET with a query string, or — only when a file is being
// uploaded — a POST with a FormData body. Never add headers. Never send an empty FormData either:
// api.telegram.org answers an empty multipart POST (e.g. getMe with no fields) with a bare HTTP 400.
// Downloads are the exception to all of this: Telegram sends no CORS header on a successful file
// download, so a web page can never read one directly. They go through the relay in relay/worker.js.

import { Store, StorageError, backoff, isAbort, readBody } from './base.js';
import { sleep, uid } from '../lib/util.js';
import config from '../../../config.js';

const OFFICIAL_API = 'https://api.telegram.org';

// The real Telegram needs the relay. A test server is only sent through a relay it hosts itself.
function relayFor(api) {
  const relay = config.telegramRelay;
  if (!relay) return '';
  try { return api === OFFICIAL_API || new URL(relay).origin === new URL(api).origin ? relay : ''; } catch { return ''; }
}

const botIdOf = (token) => String(token).split(':')[0];
// Telegram's "slow down" for posting (~20 messages a minute per channel) mustn't stall downloads,
// so posting and reading wait on separate timers.
const POSTS = new Set(['sendDocument', 'pinChatMessage', 'unpinChatMessage', 'deleteMessage', 'setChatDescription']);
const lane = (botId, method) => `${botId}:${POSTS.has(method) ? 'post' : 'read'}`;

// Retries for answers that aren't Bot API JSON at all (see call()). ~25 s in total.
const GARBLED_RETRIES = 8;
const garbledDelay = (attempt) => Math.min(6000, 700 * (attempt + 1)) * (0.75 + Math.random() * 0.5);

// Pulls a bot token out of whatever was pasted — the bare token, or BotFather's whole message.
// Tokens are "<bot id>:<35-character secret>". A one-line text box drops the message's line breaks,
// gluing the next word onto the token ("…AAFxyzKeep your token"), so prefer exactly 35 characters.
const FULL_RE = /^(\d{5,15}):([A-Za-z0-9_-]{30,64})$/;
const BOUNDED_35 = /(?:^|[^0-9])(\d{5,15}):([A-Za-z0-9_-]{35})(?![A-Za-z0-9_-])/;
const GLUED_35 = /(\d{5,15}):([A-Za-z0-9_-]{35})/;
const BOUNDED_ANY = /(\d{5,15}):([A-Za-z0-9_-]{30,64})(?![A-Za-z0-9_-])/;
export const extractToken = (text) => {
  const s = String(text || '').trim();
  if (FULL_RE.test(s)) return s;
  const m = BOUNDED_35.exec(s) || GLUED_35.exec(s) || BOUNDED_ANY.exec(s);
  return m ? `${m[1]}:${m[2]}` : s;
};
export const looksLikeToken = (text) => /\d{5,15}:[A-Za-z0-9_-]{30,}/.test(String(text || ''));

export class TelegramStore extends Store {
  constructor(cfg) {
    super(cfg);
    this.api = (cfg.api || OFFICIAL_API).replace(/\/+$/, '');
    // The relay's address can live inside the vault (encrypted, so it stays private) or in config.js.
    this.relay = cfg.relay || relayFor(this.api);
    this.chat = String(cfg.chat);
    this.tokens = new Map((cfg.bots || []).map((t) => [botIdOf(t), t]));
    this.lanes = [...this.tokens.keys()];
    this.rr = 0;
    this.cooldown = new Map();
    this.paths = new Map();
    this.anchorMsg = null;
  }

  get maxObject() { return 19 * 1024 * 1024; }
  get parallelUp() { return Math.min(12, 2 * Math.max(1, this.lanes.length)); }
  get parallelDown() { return 8; }
  get capacity() { return Infinity; }

  async call(botId, method, params = {}, { signal, file, attempts = 6 } = {}) {
    const token = this.tokens.get(String(botId));
    if (!token) throw new StorageError(`The bot that stored this piece (${botId}) is no longer in your settings.`, { fatal: true });
    const fields = Object.entries(params).filter(([, v]) => v !== undefined && v !== null)
      .map(([k, v]) => [k, typeof v === 'object' ? JSON.stringify(v) : String(v)]);
    let url = `${this.api}/bot${token}/${method}`;
    let init;
    if (file) {
      const body = new FormData();
      for (const [k, v] of fields) body.append(k, v);
      body.append(file.field, file.blob, file.name);
      init = { method: 'POST', body };
    } else {
      const q = new URLSearchParams(fields).toString();
      if (q) url += `?${q}`;
      init = { method: 'GET', cache: 'no-store' };
    }

    for (let attempt = 0; ; attempt++) {
      const wait = (this.cooldown.get(lane(botId, method)) || 0) - Date.now();
      if (wait > 0) await sleep(wait, signal);
      let data = null, status = 0;
      try {
        const res = await fetch(url, { ...init, signal });
        status = res.status;
        const text = await res.text();
        try { data = JSON.parse(text); } catch { data = null; }
      } catch (e) {
        if (isAbort(e)) throw e;
        if (attempt < attempts) { await sleep(backoff(attempt), signal); continue; }
        throw new StorageError('Couldn’t reach Telegram. Check your connection.', { cause: e });
      }
      // Telegram's front servers sometimes answer with an empty body (a bare HTTP 400) for a while.
      // That isn't a real Bot API answer, so it's always worth trying again before giving up.
      if (!data || typeof data.ok !== 'boolean') {
        if (attempt < Math.max(attempts, GARBLED_RETRIES)) { await sleep(garbledDelay(attempt), signal); continue; }
        throw new StorageError(`Telegram isn’t answering properly right now (HTTP ${status || '?'}). Wait a minute and try again.`, { status });
      }
      if (data.ok) return data.result;
      const code = data.error_code;
      if (code === 429) {
        const ra = (data.parameters?.retry_after ?? 3) * 1000 + 250;
        this.cooldown.set(lane(botId, method), Date.now() + ra);
        if (attempt < attempts + 6) continue;
      }
      if (code >= 500 && attempt < attempts) { await sleep(backoff(attempt), signal); continue; }
      const fatal = code === 401 || code === 403 || code === 400 || code === 404;
      const msg = code === 401 ? 'Telegram rejected the bot token.'
        : code === 403 ? 'The bot isn’t allowed to post in that channel. Make it an admin.'
        : `Telegram: ${data.description || 'request failed'}`;
      throw new StorageError(msg, { status: code, fatal });
    }
  }

  nextLane() {
    // Prefer a lane that is not cooling down after a rate limit.
    const now = Date.now();
    for (let i = 0; i < this.lanes.length; i++) {
      const id = this.lanes[(this.rr + i) % this.lanes.length];
      if ((this.cooldown.get(lane(id, 'sendDocument')) || 0) <= now) { this.rr = (this.rr + i + 1) % this.lanes.length; return id; }
    }
    const id = this.lanes[this.rr % this.lanes.length];
    this.rr++;
    return id;
  }

  async connect() {
    if (!this.lanes.length) { this.setState('error', 'No bot token'); return; }
    try {
      const chat = await this.call(this.lanes[0], 'getChat', { chat_id: this.chat }, { attempts: 2 });
      this.chatTitle = chat.title || '';
      // Stamped monthly by the GitHub keep-alive job (keepalive/keepalive.py).
      const m = /Last check-in: (\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z)/.exec(chat.description || '');
      this.lastCheckIn = m ? Date.parse(m[1]) : null;
      this.setState('ready');
    } catch (e) {
      this.setState('error', e.message);
      throw e;
    }
  }

  async put(bytes, { signal, onProgress } = {}) {
    const lane = this.nextLane();
    const t0 = performance.now();
    const msg = await this.call(lane, 'sendDocument', {
      chat_id: this.chat, disable_notification: true, disable_content_type_detection: true,
    }, { signal, file: { field: 'document', blob: new Blob([bytes], { type: 'application/octet-stream' }), name: `${uid(9)}.bin` } });
    const doc = msg.document;
    if (!doc?.file_id) throw new StorageError('Telegram accepted the upload but returned no file reference.');
    this.record('up', bytes.length, performance.now() - t0);
    onProgress?.(bytes.length);
    return { k: lane, m: msg.message_id, f: doc.file_id };
  }

  async filePath(ref, signal) {
    const hit = this.paths.get(ref.f);
    if (hit && hit.exp > Date.now()) return hit.path;
    const f = await this.call(ref.k, 'getFile', { file_id: ref.f }, { signal });
    this.paths.set(ref.f, { path: f.file_path, exp: Date.now() + 50 * 60 * 1000 });
    return f.file_path;
  }

  async download(botId, path, signal) {
    const token = this.tokens.get(String(botId));
    if (!this.relay) return fetch(`${this.api}/file/bot${token}/${path}`, { signal });
    try {
      // A plain-text POST needs no preflight, and keeps the token out of web addresses.
      return await fetch(this.relay, { method: 'POST', body: JSON.stringify({ token, path }), signal, cache: 'no-store' });
    } catch (e) {
      if (isAbort(e)) throw e;
      throw new StorageError('Couldn’t reach the download relay. Check your connection.', { cause: e });
    }
  }

  async get(ref, { signal, onProgress } = {}) {
    for (let attempt = 0; ; attempt++) {
      const t0 = performance.now();
      let got = 0;
      try {
        const path = await this.filePath(ref, signal);
        const res = await this.download(ref.k, path, signal);
        if (res.status === 404) { this.paths.delete(ref.f); throw new StorageError('Piece not found on Telegram', { status: 404 }); }
        if (!res.ok) throw new StorageError(`Telegram download failed (${res.status})`, { status: res.status });
        const bytes = await readBody(res, (n) => { got += n; onProgress?.(n); });
        this.record('down', bytes.length, performance.now() - t0);
        return bytes;
      } catch (e) {
        if (isAbort(e) || (e instanceof StorageError && e.fatal)) throw e;
        if (got) onProgress?.(-got);
        if (attempt >= 5) throw e;
        await sleep(backoff(attempt), signal);
      }
    }
  }

  async del(ref) {
    // Bots can't always delete old channel posts; that's fine — without the key the piece is noise.
    try { await this.call(ref.k, 'deleteMessage', { chat_id: this.chat, message_id: ref.m }, { attempts: 1 }); } catch {}
  }

  async readAnchor({ signal } = {}) {
    const lane = this.lanes[0];
    const chat = await this.call(lane, 'getChat', { chat_id: this.chat }, { signal });
    const pm = chat.pinned_message;
    if (!pm?.document || !String(pm.document.file_name || '').startsWith('nk-anchor')) return null;
    this.anchorMsg = pm.message_id;
    return this.get({ k: lane, m: pm.message_id, f: pm.document.file_id }, { signal });
  }

  // Cheap "has anything changed?" check: the newest catalog revision is in the pinned file's name.
  async peekAnchor() {
    const chat = await this.call(this.lanes[0], 'getChat', { chat_id: this.chat }, { attempts: 2 });
    const m = /^nk-anchor-(\d+)\.([A-Za-z0-9_-]+)\./.exec(chat.pinned_message?.document?.file_name || '');
    return m ? { rev: Number(m[1]), sid: m[2] } : { rev: 0, sid: null };
  }

  async writeAnchor(bytes, { rev = 0, sid = 'x' } = {}) {
    const lane = this.lanes[0];
    const msg = await this.call(lane, 'sendDocument', {
      chat_id: this.chat, disable_notification: true, disable_content_type_detection: true,
    }, { file: { field: 'document', blob: new Blob([bytes], { type: 'application/octet-stream' }), name: `nk-anchor-${rev}.${sid}.${Date.now()}.bin` } });
    await this.call(lane, 'pinChatMessage', { chat_id: this.chat, message_id: msg.message_id, disable_notification: true });
    const previous = this.anchorMsg;
    this.anchorMsg = msg.message_id;
    // Older catalog versions stay in the channel (unpinned) as a safety net.
    if (previous && previous !== msg.message_id) {
      this.call(lane, 'unpinChatMessage', { chat_id: this.chat, message_id: previous }, { attempts: 1 }).catch(() => {});
    }
    return { k: lane, m: msg.message_id, f: msg.document?.file_id };
  }

  /* ---- setup helpers (used by the setup wizard) ---- */

  static async check(api, token) {
    const s = new TelegramStore({ id: 'probe', kind: 'telegram', api, bots: [token], chat: '0' });
    return s.call(botIdOf(token), 'getMe', {}, { attempts: 3 });
  }

  // Finds channels/groups the bot was recently added to (from my_chat_member / channel_post updates).
  static async detectChats(api, token) {
    const s = new TelegramStore({ id: 'probe', kind: 'telegram', api, bots: [token], chat: '0' });
    const updates = await s.call(botIdOf(token), 'getUpdates', {
      allowed_updates: ['my_chat_member', 'channel_post', 'message'], limit: 100, timeout: 0,
    }, { attempts: 3 });
    const chats = new Map();
    for (const u of updates || []) {
      const c = u.my_chat_member?.chat || u.channel_post?.chat || u.message?.chat;
      if (c && (c.type === 'channel' || c.type === 'supergroup' || c.type === 'group')) chats.set(String(c.id), { id: String(c.id), title: c.title || 'Untitled', type: c.type });
    }
    return [...chats.values()];
  }

  // Confirms the bot can post, pin and delete in the chosen chat.
  static async verifyChat(api, token, chat) {
    const s = new TelegramStore({ id: 'probe', kind: 'telegram', api, bots: [token], chat });
    const id = botIdOf(token);
    const info = await s.call(id, 'getChat', { chat_id: chat }, { attempts: 3 });
    const probe = await s.call(id, 'sendDocument', { chat_id: chat, disable_notification: true, disable_content_type_detection: true },
      { attempts: 3, file: { field: 'document', blob: new Blob([crypto.getRandomValues(new Uint8Array(32))]), name: 'nk-probe.bin' } });
    await s.call(id, 'deleteMessage', { chat_id: chat, message_id: probe.message_id }, { attempts: 1 }).catch(() => {});
    return info;
  }
}
