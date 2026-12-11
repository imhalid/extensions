/* Shared helpers for the content script and the popup. */
// eslint-disable-next-line no-unused-vars
const YTCF = (() => {
  'use strict';

  const DEFAULT_SETTINGS = { enabled: true, hoverButton: true };

  /** Normalise a display name so "  Apple " and "apple" match. */
  function norm(s) {
    return String(s || '')
      .normalize('NFKC')
      .replace(/[​-‍﻿]/g, '')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  /** Normalise a handle: "@Foo%C3%A7" -> "fooç". */
  function normHandle(h) {
    let s = String(h || '').trim();
    try { s = decodeURIComponent(s); } catch (_) { /* keep raw */ }
    return s.replace(/^@/, '').split(/[/?#]/)[0].trim().toLowerCase();
  }

  /**
   * Read a YouTube link (relative or absolute) and return its channel identity.
   * Returns null when the link does not point at a channel.
   */
  function parseChannelHref(href) {
    if (!href) return null;
    let url;
    try { url = new URL(href, 'https://www.youtube.com'); } catch (_) { return null; }
    if (!/(^|\.)youtube\.com$/i.test(url.hostname)) return null;
    const path = url.pathname;
    let m = path.match(/^\/@([^/]+)/);
    if (m) return { handle: normHandle(m[1]) };
    m = path.match(/^\/channel\/(UC[\w-]{10,})/);
    if (m) return { channelId: m[1] };
    m = path.match(/^\/(?:c|user)\/([^/]+)/);
    if (m) return { handle: normHandle(m[1]) };
    return null;
  }

  /** Turn whatever the user typed (URL, @handle, channel id, name) into an entry. */
  function parseInput(raw) {
    const s = String(raw || '').trim();
    if (!s) return null;
    if (/^(https?:\/\/)?(www\.|m\.)?youtube\.com\//i.test(s)) {
      const parsed = parseChannelHref(/^https?:/i.test(s) ? s : 'https://' + s);
      if (parsed) return parsed;
      return null;
    }
    if (/^@[^\s/]+$/.test(s)) return { handle: normHandle(s) };
    if (/^UC[\w-]{20,}$/.test(s)) return { channelId: s };
    return { name: s };
  }

  function entryKey(e) {
    if (e.channelId) return 'id:' + e.channelId;
    if (e.handle) return 'h:' + normHandle(e.handle);
    return 'n:' + norm(e.name);
  }

  /** True when two entries describe the same channel. */
  function sameChannel(a, b) {
    if (a.channelId && b.channelId) return a.channelId === b.channelId;
    if (a.handle && b.handle) return normHandle(a.handle) === normHandle(b.handle);
    if (a.name && b.name) return norm(a.name) === norm(b.name);
    return false;
  }

  // ---- storage -----------------------------------------------------------
  // Each key is read again right before every write, so several YouTube tabs
  // and the popup can change the list without overwriting each other.

  const area = () => chrome.storage.local;

  async function getBlocked() {
    const { blocked } = await area().get('blocked');
    return Array.isArray(blocked) ? blocked : [];
  }

  async function getSettings() {
    const { settings } = await area().get('settings');
    return { ...DEFAULT_SETTINGS, ...(settings || {}) };
  }

  async function setSetting(key, value) {
    const s = await getSettings();
    s[key] = value;
    await area().set({ settings: s });
    return s;
  }

  /** Adds an entry (or merges it into an existing one). Returns the stored entry. */
  async function addEntry(input) {
    const list = await getBlocked();
    const entry = {
      name: input.name ? String(input.name).trim() : '',
      handle: input.handle ? normHandle(input.handle) : '',
      channelId: input.channelId || '',
      avatar: input.avatar || '',
      addedAt: Date.now()
    };
    const existing = list.find((e) => sameChannel(e, entry));
    if (existing) {
      for (const k of ['name', 'handle', 'channelId', 'avatar']) {
        if (!existing[k] && entry[k]) existing[k] = entry[k];
      }
      if (!existing.key) existing.key = entryKey(existing);
      await area().set({ blocked: list });
      return { entry: existing, isNew: false };
    }
    entry.key = entryKey(entry);
    list.unshift(entry);
    await area().set({ blocked: list });
    return { entry, isNew: true };
  }

  // An entry's key is fixed when it is created, so undo and remove keep
  // working after the entry later learns its handle or name from the page.

  async function removeEntry(key) {
    const list = await getBlocked();
    const removed = list.find((e) => e.key === key) || null;
    await area().set({ blocked: list.filter((e) => e.key !== key) });
    return removed;
  }

  /** Re-insert an entry exactly as it was (used by undo). */
  async function restoreEntry(entry) {
    const list = await getBlocked();
    if (list.some((e) => e.key === entry.key)) return;
    list.push(entry);
    list.sort((a, b) => (b.addedAt || 0) - (a.addedAt || 0));
    await area().set({ blocked: list });
  }

  /** Fill in missing fields (name, handle, avatar) learned from the page. */
  async function patchEntry(key, patch) {
    const list = await getBlocked();
    const e = list.find((x) => x.key === key);
    if (!e) return;
    let changed = false;
    for (const [k, v] of Object.entries(patch)) {
      if (k === 'seenNames') {
        // Names the channel showed on cards; matched like `name`.
        const seen = Array.isArray(e.seenNames) ? e.seenNames : [];
        for (const n of v || []) {
          if (n && !seen.includes(n) && norm(n) !== norm(e.name)) { seen.push(n); changed = true; }
        }
        e.seenNames = seen.slice(-5);
      } else if (v && !e[k]) { e[k] = v; changed = true; }
    }
    if (changed) await area().set({ blocked: list });
  }

  function today() {
    const d = new Date();
    return d.getFullYear() + '-' + (d.getMonth() + 1) + '-' + d.getDate();
  }

  async function getStats() {
    const { stats } = await area().get('stats');
    const s = { total: 0, today: 0, day: today(), ...(stats || {}) };
    if (s.day !== today()) { s.day = today(); s.today = 0; }
    return s;
  }

  async function addToStats(n) {
    if (!n) return;
    const s = await getStats();
    s.total = Math.max(0, s.total + n);
    s.today = Math.max(0, s.today + n);
    await area().set({ stats: s });
  }

  return {
    DEFAULT_SETTINGS,
    norm,
    normHandle,
    parseChannelHref,
    parseInput,
    entryKey,
    sameChannel,
    getBlocked,
    getSettings,
    setSetting,
    addEntry,
    removeEntry,
    restoreEntry,
    patchEntry,
    getStats,
    addToStats
  };
})();
