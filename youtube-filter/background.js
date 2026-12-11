/* Kanal Filtresi — background: keeps the block list in sync with a GitHub Gist. */
importScripts('shared.js');

const API = 'https://api.github.com/gists';
const DEFAULT_FILE = 'kanal-filtresi.json';
const PULL_MINUTES = 15;

// ---- sync state ------------------------------------------------------------
async function getSync() {
  const { sync } = await chrome.storage.local.get('sync');
  return sync || {};
}

async function setSync(patch) {
  const s = await getSync();
  Object.assign(s, patch);
  await chrome.storage.local.set({ sync: s });
  return s;
}

function parseGistId(raw) {
  const m = String(raw || '').trim().match(/([0-9a-f]{20,})\/?(?:#.*)?$/i) || String(raw || '').match(/([0-9a-f]{20,})/i);
  return m ? m[1] : '';
}

/** Channel identity only, so learned avatars don't trigger a push. */
function signature(list) {
  return list
    .map((e) => [e.channelId || '', YTCF.normHandle(e.handle || ''), YTCF.norm(e.name || '')].join('|'))
    .sort()
    .join('\n');
}

// ---- format ----------------------------------------------------------------
/**
 * Accepts JSON (an array, or {channels: [...]}) whose items are strings or
 * {name, handle, channelId} objects, or plain text with one channel per line:
 *   @handle            # optional label
 *   https://www.youtube.com/@handle
 *   UCxxxxxxxxxxxxxxxxxxxxxx
 *   Channel Name
 */
function parseContent(text) {
  const src = String(text || '').trim();
  if (!src) return [];
  let items = null;
  if (/^[[{]/.test(src)) {
    try {
      const j = JSON.parse(src);
      items = Array.isArray(j) ? j : j.channels || j.blocked || [];
    } catch (_) {
      items = null;
    }
  }
  if (!items) {
    items = src
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#') && !l.startsWith('//'))
      .map((l) => {
        const [value, label] = l.split(/\s+#\s+/);
        const p = YTCF.parseInput(value.trim());
        if (p && label && !p.name) p.name = label.trim();
        return p;
      });
  }
  const out = [];
  for (const it of items) {
    let e = null;
    if (typeof it === 'string') e = YTCF.parseInput(it);
    else if (it && typeof it === 'object') {
      e = {
        name: it.name ? String(it.name) : '',
        handle: it.handle ? YTCF.normHandle(it.handle) : '',
        channelId: it.channelId || it.id || ''
      };
      if (!e.handle && !e.channelId && !e.name && it.url) e = YTCF.parseInput(it.url);
    }
    if (!e || (!e.name && !e.handle && !e.channelId)) continue;
    const entry = { name: e.name || '', handle: e.handle || '', channelId: e.channelId || '', avatar: '' };
    if (out.some((x) => YTCF.sameChannel(x, entry))) continue;
    out.push(entry);
  }
  return out;
}

function serialize(list, filename) {
  const clean = list.map((e) => {
    const o = {};
    if (e.name) o.name = e.name;
    if (e.handle) o.handle = '@' + e.handle;
    if (e.channelId) o.channelId = e.channelId;
    return o;
  });
  if (/\.json$/i.test(filename || DEFAULT_FILE)) {
    return JSON.stringify({ app: 'Kanal Filtresi', updatedAt: new Date().toISOString(), channels: clean }, null, 2) + '\n';
  }
  const lines = list.map((e) => {
    const value = e.handle ? '@' + e.handle : e.channelId || e.name;
    const label = e.name && value !== e.name ? '  # ' + e.name : '';
    return value + label;
  });
  return '# Kanal Filtresi — her satıra bir kanal (@kullanıcı, bağlantı, kanal kimliği ya da ad)\n' + lines.join('\n') + '\n';
}

// ---- GitHub API ------------------------------------------------------------
function headers(token) {
  const h = { Accept: 'application/vnd.github+json', 'X-GitHub-Api-Version': '2022-11-28' };
  if (token) h.Authorization = 'Bearer ' + token;
  return h;
}

async function apiError(res) {
  if (res.status === 404) return new Error('Gist bulunamadı. Bağlantıyı ya da token yetkisini kontrol et.');
  if (res.status === 401) return new Error('Token geçersiz.');
  if (res.status === 403) {
    const left = res.headers.get('x-ratelimit-remaining');
    return new Error(left === '0' ? 'GitHub istek sınırı doldu, biraz sonra tekrar dene.' : 'Bu token gist’e yazamıyor (gist yetkisi gerekli).');
  }
  return new Error('GitHub hatası (' + res.status + ').');
}

async function fetchGist(s) {
  const res = await fetch(`${API}/${s.gistId}`, { headers: headers(s.token), cache: 'no-store' });
  if (!res.ok) throw await apiError(res);
  const gist = await res.json();
  const files = gist.files || {};
  const names = Object.keys(files);
  let file = s.file && files[s.file] ? s.file : '';
  if (!file) file = names.find((n) => /kanal|channel|block|youtube/i.test(n)) || names[0] || DEFAULT_FILE;
  const f = files[file];
  let content = f ? f.content || '' : '';
  if (f && f.truncated && f.raw_url) content = await (await fetch(f.raw_url, { cache: 'no-store' })).text();
  return { file, content, owner: gist.owner && gist.owner.login };
}

async function writeGist(s, list) {
  const body = { files: { [s.file || DEFAULT_FILE]: { content: serialize(list, s.file) } } };
  const res = await fetch(`${API}/${s.gistId}`, { method: 'PATCH', headers: headers(s.token), body: JSON.stringify(body) });
  if (!res.ok) throw await apiError(res);
}

async function createGist(token, list) {
  const body = {
    description: 'Kanal Filtresi — gizlenen YouTube kanalları',
    public: false,
    files: { [DEFAULT_FILE]: { content: serialize(list, DEFAULT_FILE) } }
  };
  const res = await fetch(API, { method: 'POST', headers: headers(token), body: JSON.stringify(body) });
  if (!res.ok) throw await apiError(res);
  const g = await res.json();
  return { gistId: g.id, url: g.html_url };
}

// ---- merging ---------------------------------------------------------------
/** Keep what the page learned (avatar, names) for channels both sides know. */
function withLocalDetails(remote, local) {
  return remote.map((r) => {
    const l = local.find((x) => YTCF.sameChannel(x, r) || (r.handle && x.handle === r.handle) || (r.channelId && x.channelId === r.channelId));
    const e = {
      name: r.name || (l && l.name) || '',
      handle: r.handle || (l && l.handle) || '',
      channelId: r.channelId || (l && l.channelId) || '',
      avatar: (l && l.avatar) || '',
      seenNames: (l && l.seenNames) || [],
      addedAt: (l && l.addedAt) || Date.now(),
      source: 'gist'
    };
    e.key = (l && l.key) || YTCF.entryKey(e);
    return e;
  });
}

function sameAs(list) {
  return (e) => list.some((x) => YTCF.sameChannel(x, e) || (e.handle && x.handle === e.handle) || (e.channelId && x.channelId === e.channelId));
}

let lastSig = null;
let busy = Promise.resolve();
const serial = (fn) => (busy = busy.then(fn, fn));

async function writeLocal(list) {
  lastSig = signature(list);
  await setSync({ lastSig });
  await chrome.storage.local.set({ blocked: list });
}

/**
 * Pull the gist into the local list.
 * - With a token, the gist is the source of truth (local changes were pushed).
 *   Entries still waiting to be pushed (no `source`) are kept and pushed.
 * - Without a token, gist entries are replaced and local-only entries kept.
 * - On first connect (`union`), both sides are merged.
 */
async function pull({ union = false } = {}) {
  const s = await getSync();
  if (!s.gistId) return { ok: false, error: 'Gist bağlı değil.' };
  try {
    const remote = await fetchGist(s);
    const local = await YTCF.getBlocked();
    const remoteEntries = withLocalDetails(parseContent(remote.content), local);
    const inRemote = sameAs(remoteEntries);
    const keepLocal = local.filter((e) => !inRemote(e) && (union || !e.source));
    const merged = [...keepLocal, ...remoteEntries].sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    await writeLocal(merged);
    await setSync({ file: remote.file, owner: remote.owner || '', lastSync: Date.now(), lastError: '' });
    if (s.token && (keepLocal.length || !remote.content.trim())) await push();
    return { ok: true, count: merged.length };
  } catch (err) {
    await setSync({ lastError: err.message || String(err) });
    return { ok: false, error: err.message || String(err) };
  }
}

async function push() {
  const s = await getSync();
  if (!s.gistId || !s.token) return { ok: false };
  try {
    const list = await YTCF.getBlocked();
    await writeGist(s, list);
    // Re-read: the user may have changed the list while the request ran.
    // Only what was sent is marked; anything newer differs from lastSig and
    // triggers another push.
    const pushed = list.map((e) => e.key);
    const now = await YTCF.getBlocked();
    const marked = now.map((e) => (pushed.includes(e.key) ? { ...e, source: 'gist' } : e));
    lastSig = signature(list);
    await setSync({ lastSig });
    await chrome.storage.local.set({ blocked: marked });
    await setSync({ lastSync: Date.now(), lastError: '' });
    return { ok: true };
  } catch (err) {
    await setSync({ lastError: err.message || String(err) });
    return { ok: false, error: err.message || String(err) };
  }
}

// ---- connect / disconnect --------------------------------------------------
async function connect({ gist, token }) {
  token = String(token || '').trim();
  let gistId = parseGistId(gist);
  if (!gistId && gist && String(gist).trim()) return { ok: false, error: 'Bu bir gist bağlantısına benzemiyor.' };
  if (!gistId && !token) return { ok: false, error: 'Gist bağlantısı ya da kimliği gir.' };
  if (!gistId) {
    // No gist given but a token is: create a secret gist from the current list.
    try {
      const created = await createGist(token, await YTCF.getBlocked());
      gistId = created.gistId;
      await setSync({ gistId, token, file: DEFAULT_FILE, lastError: '' });
      return { ok: true, created: true, ...(await pull({ union: true })) };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }
  await chrome.storage.local.set({ sync: { gistId, token, file: '', lastSync: 0, lastError: '', lastSig: null } });
  const res = await pull({ union: true });
  if (!res.ok) await chrome.storage.local.set({ sync: {} });
  return res;
}

async function disconnect() {
  await chrome.storage.local.set({ sync: {} });
  lastSig = null;
  return { ok: true };
}

// ---- triggers --------------------------------------------------------------
let pushTimer = 0;

chrome.storage.onChanged.addListener(async (changes, area) => {
  if (area !== 'local' || !changes.blocked) return;
  const s = await getSync();
  if (!s.gistId || !s.token) return;
  if (lastSig === null) lastSig = s.lastSig || null;
  const list = Array.isArray(changes.blocked.newValue) ? changes.blocked.newValue : [];
  if (signature(list) === lastSig) return; // our own write, or only avatars changed
  clearTimeout(pushTimer);
  pushTimer = setTimeout(() => serial(push), 1500);
});

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  if (!msg || typeof msg.type !== 'string') return;
  const run = {
    'ytcf:sync-connect': () => serial(() => connect(msg)),
    'ytcf:sync-disconnect': () => serial(disconnect),
    'ytcf:sync-now': () => serial(async () => {
      const s = await getSync();
      if (msg.quiet && s.lastSync && Date.now() - s.lastSync < 60 * 1000) return { ok: true, skipped: true };
      return pull();
    })
  }[msg.type];
  if (!run) return;
  run().then(reply, (err) => reply({ ok: false, error: String(err && err.message || err) }));
  return true; // async reply
});

chrome.alarms.onAlarm.addListener((a) => {
  if (a.name === 'ytcf-pull') serial(pull);
});

function schedule() {
  chrome.alarms.create('ytcf-pull', { periodInMinutes: PULL_MINUTES, delayInMinutes: 1 });
}

chrome.runtime.onInstalled.addListener(schedule);
chrome.runtime.onStartup.addListener(() => {
  schedule();
  serial(pull);
});
