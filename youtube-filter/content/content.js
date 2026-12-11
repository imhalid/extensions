/* Kanal Filtresi — removes cards of blocked channels from YouTube's DOM. */
(() => {
  'use strict';
  if (window.__ytcfLoaded) return;
  window.__ytcfLoaded = true;

  const { norm, normHandle, parseChannelHref } = YTCF;

  // Every kind of card that can carry a recommendation. A card nested in
  // another card (a lockup inside a rich-grid item) is resolved to the outer one.
  const CARD_SEL = [
    'ytd-rich-item-renderer',
    'ytd-video-renderer',
    'ytd-compact-video-renderer',
    'ytd-grid-video-renderer',
    'ytd-playlist-renderer',
    'ytd-compact-playlist-renderer',
    'ytd-radio-renderer',
    'ytd-compact-radio-renderer',
    'ytd-channel-renderer',
    'ytd-movie-renderer',
    'yt-lockup-view-model',
    '.ytp-videowall-still',
    '.ytp-modern-videowall-still'
  ].join(',');

  const NAME_SEL = [
    'ytd-channel-name yt-formatted-string#text',
    '#channel-title yt-formatted-string#text',
    '.ytp-videowall-still-info-author',
    '.ytp-modern-videowall-still-info-author'
  ].join(',');

  const AVATAR_SEL = [
    'yt-avatar-shape img',
    '#avatar img',
    'yt-img-shadow#avatar-image img',
    '#channel-thumbnail img',
    'yt-decorated-avatar-view-model img'
  ].join(',');

  const OWN = 'ytcf-own'; // marks nodes we inject, so the observer ignores them

  let settings = { ...YTCF.DEFAULT_SETTINGS };
  let blocked = [];
  let index = { handles: new Map(), ids: new Map(), names: new Map() };
  let ready = false;
  let signatures = new WeakMap(); // card -> last seen identity string
  const leaving = new WeakSet(); // cards running their exit animation
  let pendingStats = 0;
  let statsTimer = 0;
  const learned = new Set();

  // ---- context guard -------------------------------------------------------
  // After the extension is reloaded, the old content script loses chrome.*.
  function alive() {
    try { return !!chrome.runtime && !!chrome.runtime.id; } catch (_) { return false; }
  }

  function safe(p) {
    return Promise.resolve(p).catch(() => {});
  }

  // ---- index ---------------------------------------------------------------
  function rebuildIndex() {
    index = { handles: new Map(), ids: new Map(), names: new Map() };
    for (const e of blocked) {
      if (e.handle) index.handles.set(normHandle(e.handle), e);
      if (e.channelId) index.ids.set(e.channelId, e);
      if (e.name) index.names.set(norm(e.name), e);
      for (const n of e.seenNames || []) index.names.set(norm(n), e);
    }
  }

  // ---- reading a card ------------------------------------------------------
  function outerCard(el) {
    let card = el.closest(CARD_SEL);
    if (!card) return null;
    let up = card.parentElement && card.parentElement.closest(CARD_SEL);
    while (up) {
      card = up;
      up = card.parentElement && card.parentElement.closest(CARD_SEL);
    }
    return card;
  }

  function cleanName(text) {
    // End-screen author lines read "Channel • 1.2M views".
    return norm(String(text || '').split(/\s[•·]\s/)[0]);
  }

  function extract(card) {
    const handles = new Set();
    const ids = new Set();
    const names = [];
    const addName = (t) => {
      const n = cleanName(t);
      if (n && n.length < 120 && !names.includes(n)) names.push(n);
    };

    for (const a of card.querySelectorAll('a[href]')) {
      if (a.classList.contains(OWN)) continue;
      const ch = parseChannelHref(a.getAttribute('href'));
      if (!ch) continue;
      if (ch.handle) handles.add(ch.handle);
      if (ch.channelId) ids.add(ch.channelId);
      const t = a.textContent;
      if (t && t.trim()) addName(t);
    }

    for (const el of card.querySelectorAll(NAME_SEL)) addName(el.textContent);

    // New "lockup" cards: the first text of the first metadata row is the
    // channel name (the rest of the row is views / date).
    const meta = card.querySelector('yt-content-metadata-view-model');
    if (meta) {
      const first = meta.querySelector('[class*="MetadataRow"] [class*="MetadataText"], [class*="metadata-row"] [class*="metadata-text"]');
      if (first) addName(first.textContent);
    }

    // Channel search results show "@handle" as text.
    if (card.tagName === 'YTD-CHANNEL-RENDERER') {
      const sub = card.querySelector('#subscribers');
      const m = sub && sub.textContent.match(/@[^\s•]+/);
      if (m) handles.add(normHandle(m[0]));
    }

    return { handles, ids, names };
  }

  function avatarOf(card) {
    const img = card.querySelector(AVATAR_SEL);
    const src = img && (img.currentSrc || img.src);
    return src && /^https:/.test(src) ? src : '';
  }

  function match(info) {
    for (const id of info.ids) if (index.ids.has(id)) return { entry: index.ids.get(id), by: 'id' };
    for (const h of info.handles) if (index.handles.has(h)) return { entry: index.handles.get(h), by: 'handle' };
    for (const n of info.names) if (index.names.has(n)) return { entry: index.names.get(n), by: 'name' };
    return null;
  }

  /** When a card matched, remember whatever the entry was missing. */
  function learn(hit, info, card) {
    const e = hit.entry;
    const patch = {};
    if (!e.name && info.names[0]) {
      // Prefer the text of the link we matched on.
      // Display-cased: the first channel link can be the (empty) avatar link.
      const link = card.querySelector('a[href*="/@"], a[href*="/channel/"]');
      patch.name = (link && link.textContent.trim()) || prettyName(card) || info.names[0];
    }
    if (!e.handle && info.handles.size === 1) patch.handle = [...info.handles][0];
    if (!e.channelId && info.ids.size === 1) patch.channelId = [...info.ids][0];
    if (!e.avatar) patch.avatar = avatarOf(card);
    // Matched by link: remember the name this card shows, so link-less cards
    // (watch-page sidebar) match too when the stored name differs, e.g. a
    // label typed into the gist.
    if (hit.by !== 'name') {
      const shown = prettyName(card) || (info.names[0] || '');
      if (shown && norm(shown) !== norm(e.name) && !(e.seenNames || []).some((n) => norm(n) === norm(shown))) {
        patch.seenNames = [shown];
      }
    }
    const sig = e.key + JSON.stringify(patch);
    if (!Object.values(patch).some((v) => (Array.isArray(v) ? v.length : v)) || learned.has(sig)) return;
    learned.add(sig);
    if (alive()) safe(YTCF.patchEntry(e.key, patch));
  }

  // ---- page context --------------------------------------------------------
  function onChannelPage() {
    return /^\/(@|channel\/|c\/|user\/)/.test(location.pathname);
  }

  /** The channel the user is looking at right now (watch or channel page). */
  function currentChannel() {
    if (location.pathname === '/watch') {
      const owner = document.querySelector('ytd-watch-metadata ytd-video-owner-renderer, ytd-video-owner-renderer');
      if (!owner) return null;
      const info = extract(owner);
      const link = owner.querySelector('ytd-channel-name a, #channel-name a');
      return {
        name: (link && link.textContent.trim()) || info.names[0] || '',
        handle: [...info.handles][0] || '',
        channelId: [...info.ids][0] || '',
        avatar: avatarOf(owner)
      };
    }
    if (onChannelPage()) {
      const ch = parseChannelHref(location.pathname) || {};
      const h1 = document.querySelector('yt-page-header-view-model h1, #page-header h1, ytd-c4-tabbed-header-renderer #channel-name #text');
      const header = document.querySelector('yt-page-header-view-model, #page-header, ytd-c4-tabbed-header-renderer');
      return {
        name: h1 ? h1.textContent.trim() : '',
        handle: ch.handle || '',
        channelId: ch.channelId || '',
        avatar: header ? avatarOf(header) : ''
      };
    }
    return null;
  }

  // ---- removing ------------------------------------------------------------
  function bumpStats(n) {
    pendingStats += n;
    clearTimeout(statsTimer);
    statsTimer = setTimeout(() => {
      const count = pendingStats;
      pendingStats = 0;
      if (alive()) safe(YTCF.addToStats(count));
    }, 1200);
  }

  function isGridItem(card) {
    return card.tagName === 'YTD-RICH-ITEM-RENDERER' || card.tagName === 'YTD-GRID-VIDEO-RENDERER';
  }

  /** Removes the card with an exit animation; resolves with undo info. */
  function animateOut(card) {
    leaving.add(card);
    const parent = card.parentNode;
    const next = card.nextSibling;
    const restore = { card, parent, next };
    const h = card.offsetHeight;
    const cs = getComputedStyle(card);
    const fade = card.animate(
      [
        { opacity: 1, transform: 'scale(1)', filter: 'blur(0px)' },
        { opacity: 0, transform: 'scale(0.94)', filter: 'blur(8px)' }
      ],
      { duration: 340, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' }
    );
    return fade.finished
      .then(() => {
        if (isGridItem(card) || !h) return null;
        card.style.overflow = 'hidden';
        return card.animate(
          [
            { height: h + 'px', marginTop: cs.marginTop, marginBottom: cs.marginBottom, paddingTop: cs.paddingTop, paddingBottom: cs.paddingBottom },
            { height: '0px', marginTop: '0px', marginBottom: '0px', paddingTop: '0px', paddingBottom: '0px' }
          ],
          { duration: 280, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' }
        ).finished;
      })
      .catch(() => {})
      .then(() => {
        card.getAnimations().forEach((a) => a.cancel());
        card.style.overflow = '';
        card.remove();
        leaving.delete(card);
        return restore;
      });
  }

  function processCard(card) {
    if (!card || !card.isConnected || leaving.has(card)) return;
    const filtering = ready && settings.enabled && !onChannelPage();
    if (filtering && blocked.length) {
      const info = extract(card);
      const sig = [...info.ids, '|', ...info.handles, '|', ...info.names].join('\u0001');
      if (signatures.get(card) !== sig) {
        signatures.set(card, sig);
        const hit = match(info);
        if (hit) {
          // Forget the signature: if YouTube re-attaches this element, it is
          // matched again instead of being skipped as "already seen".
          signatures.delete(card);
          card.remove(); // instant on load / navigation; no flash
          bumpStats(1);
          learn(hit, info, card);
          return;
        }
      }
    }
    syncButton(card);
  }

  // ---- the hover button ----------------------------------------------------
  // YouTube enforces Trusted Types, so nothing here uses innerHTML.
  function el(tag, props, children) {
    const node = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (k === 'text') node.textContent = v;
      else node.setAttribute(k, v);
    }
    for (const c of children || []) node.append(c);
    return node;
  }

  function eyeSlashIcon() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('aria-hidden', 'true');
    for (const d of [
      'M3 3l18 18',
      'M10.6 5.1A10.4 10.4 0 0 1 12 5c5 0 8.7 3.4 10 7a11.8 11.8 0 0 1-2.6 3.9M6.6 6.6C4.3 8 2.8 10 2 12c1.3 3.6 5 7 10 7 1.8 0 3.5-.4 4.9-1.2',
      'M9.9 9.9a3 3 0 0 0 4.2 4.2'
    ]) {
      const p = document.createElementNS(NS, 'path');
      p.setAttribute('d', d);
      svg.appendChild(p);
    }
    return svg;
  }

  function wantsButton(card) {
    if (!ready || !settings.hoverButton || onChannelPage()) return false;
    if (card.matches('.ytp-videowall-still, .ytp-modern-videowall-still')) return false;
    if (card.closest('ytd-ad-slot-renderer') || card.querySelector('ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer')) return false;
    return true;
  }

  /**
   * Where the button sits: right after the channel name. The thumbnail is not
   * used because YouTube's hover preview player covers it.
   */
  const ANCHOR_SEL = 'yt-content-metadata-view-model [class*="MetadataRow"] [class*="MetadataText"], ytd-channel-name';

  function nameAnchor(card) {
    for (const c of card.querySelectorAll(ANCHOR_SEL)) {
      if (c.getClientRects().length) return c; // skip hidden duplicates
    }
    return null;
  }

  function syncButton(card) {
    const existing = card.querySelector('.ytcf-btn');
    if (!wantsButton(card)) {
      if (existing) existing.remove();
      return;
    }
    // Already in place: return without touching layout (this runs on every
    // mutation inside the card).
    if (existing) {
      const inline = existing.classList.contains('ytcf-inline');
      const prev = existing.previousElementSibling;
      if (inline && prev && prev.matches(ANCHOR_SEL)) return;
      if (!inline && !card.querySelector(ANCHOR_SEL)) return;
    }
    // Wait until the card shows who made it.
    const info = extract(card);
    if (!info.names.length && !info.handles.size && !info.ids.size) return;
    const anchor = nameAnchor(card);
    if (existing) {
      if (!anchor) return;
      existing.remove();
    }
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ytcf-btn ' + OWN;
    btn.setAttribute('aria-label', 'Bu kanalı gizle');
    btn.append(eyeSlashIcon());
    card.classList.add('ytcf-host');
    if (anchor) {
      btn.classList.add('ytcf-inline');
      anchor.after(btn);
    } else {
      btn.classList.add('ytcf-corner');
      card.appendChild(btn);
    }
  }

  // Clicks are caught in the capture phase so the card never navigates.
  const swallow = (ev) => {
    const btn = ev.target instanceof Element && ev.target.closest('.ytcf-btn');
    if (!btn) return null;
    ev.preventDefault();
    ev.stopPropagation();
    ev.stopImmediatePropagation();
    return btn;
  };
  for (const type of ['pointerdown', 'mousedown', 'mouseup', 'pointerup', 'touchstart']) {
    window.addEventListener(type, swallow, true);
  }
  window.addEventListener(
    'click',
    (ev) => {
      const btn = swallow(ev);
      if (btn) {
        hideTip();
        blockFromCard(outerCard(btn));
      }
    },
    true
  );

  async function blockFromCard(card) {
    if (!card || !alive()) return;
    const info = extract(card);
    const linkEl = card.querySelector('a[href*="/@"], a[href*="/channel/"]');
    const name = (linkEl && linkEl.textContent.trim()) || prettyName(card) || info.names[0] || '';
    const candidate = {
      name,
      handle: [...info.handles][0] || '',
      channelId: [...info.ids][0] || '',
      avatar: avatarOf(card)
    };
    if (!candidate.name && !candidate.handle && !candidate.channelId) return;

    // Animate every card of this channel that is on screen now.
    const probe = { handles: new Map(), ids: new Map(), names: new Map() };
    if (candidate.handle) probe.handles.set(candidate.handle, candidate);
    if (candidate.channelId) probe.ids.set(candidate.channelId, candidate);
    if (candidate.name) probe.names.set(norm(candidate.name), candidate);
    const victims = new Set([card]);
    for (const c of allCards()) {
      const i = extract(c);
      if ([...i.ids].some((x) => probe.ids.has(x)) || [...i.handles].some((x) => probe.handles.has(x)) || i.names.some((x) => probe.names.has(x))) {
        victims.add(c);
      }
    }
    for (const v of victims) leaving.add(v);

    const leavingAll = Promise.all([...victims].map(animateOut));
    const result = await YTCF.addEntry(candidate);
    bumpStats(victims.size);
    showToast(result.entry, candidate.avatar, async () => {
      if (result.isNew) {
        await YTCF.removeEntry(result.entry.key);
        // Update the local index now: storage.onChanged arrives later, and the
        // observer would otherwise remove the restored cards again at once.
        blocked = blocked.filter((e) => e.key !== result.entry.key);
        rebuildIndex();
      }
      // Put the cards back where they were.
      const restores = await leavingAll;
      for (const r of restores.reverse()) {
        if (r.parent && r.parent.isConnected) {
          r.parent.insertBefore(r.card, r.next && r.next.parentNode === r.parent ? r.next : null);
          r.card.animate(
            [{ opacity: 0, transform: 'scale(0.96)' }, { opacity: 1, transform: 'scale(1)' }],
            { duration: 380, easing: 'cubic-bezier(0.34, 1.4, 0.64, 1)' }
          );
        }
      }
      // Take the undone cards back out of the stats (written or still pending).
      const unflushed = Math.min(pendingStats, victims.size);
      pendingStats -= unflushed;
      if (victims.size > unflushed && alive()) safe(YTCF.addToStats(unflushed - victims.size));
    });
  }

  /** Display-cased channel name from a card (extract() lowercases). */
  function prettyName(card) {
    const el = card.querySelector(NAME_SEL);
    if (el) return el.textContent.split(/\s[•·]\s/)[0].trim();
    const meta = card.querySelector('yt-content-metadata-view-model [class*="MetadataRow"] [class*="MetadataText"]');
    return meta ? meta.textContent.trim() : '';
  }

  // ---- tooltip ---------------------------------------------------------------
  // Rendered in a fixed layer: the card rows clip anything that overflows.
  let tipHost = null;
  let tipEl = null;
  let tipFor = null;

  function ensureTip() {
    if (tipHost && tipHost.isConnected) return;
    tipHost = el('div', { class: OWN });
    tipHost.style.cssText = 'position:fixed;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none;';
    const root = tipHost.attachShadow({ mode: 'open' });
    tipEl = el('div', { class: 'tip' });
    root.append(el('style', { text: TIP_CSS }), tipEl);
    document.documentElement.appendChild(tipHost);
  }

  function showTip(btn) {
    ensureTip();
    const card = outerCard(btn);
    const name = card ? prettyName(card) : '';
    tipEl.textContent = name ? '“' + name + '” kanalını gizle' : 'Bu kanalı gizle';
    const r = btn.getBoundingClientRect();
    tipEl.style.left = r.left + r.width / 2 + 'px';
    tipEl.style.top = r.top + 'px';
    tipEl.classList.add('show');
  }

  function hideTip() {
    tipFor = null;
    if (tipEl) tipEl.classList.remove('show');
  }

  document.addEventListener('pointerover', (ev) => {
    const btn = ev.target instanceof Element && ev.target.closest('.ytcf-btn');
    // Entering anything else hides it; this also covers a button that was
    // removed from the page while under the pointer (no pointerout then).
    if (!btn) { if (tipFor) hideTip(); return; }
    if (btn === tipFor) return;
    if (leaving.has(outerCard(btn))) return;
    tipFor = btn;
    showTip(btn);
  }, true);
  document.addEventListener('pointerout', (ev) => {
    if (!tipFor) return;
    const to = ev.relatedTarget;
    if (to instanceof Node && tipFor.contains(to)) return;
    if (ev.target instanceof Element && tipFor.contains(ev.target)) hideTip();
  }, true);
  window.addEventListener('scroll', hideTip, { passive: true, capture: true });

  const TIP_CSS = `
    .tip {
      position: fixed;
      padding: 7px 11px;
      border-radius: 9px;
      color: #fff;
      background: rgba(28, 28, 30, 0.86);
      backdrop-filter: blur(16px) saturate(180%);
      -webkit-backdrop-filter: blur(16px) saturate(180%);
      box-shadow: 0 8px 24px rgba(0,0,0,0.24), inset 0 0 0 0.5px rgba(255,255,255,0.14);
      font: 600 12px/1 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
      letter-spacing: -0.01em;
      white-space: nowrap;
      max-width: 320px;
      overflow: hidden;
      text-overflow: ellipsis;
      opacity: 0;
      transform: translate(-50%, calc(-100% - 6px)) scale(0.92);
      transform-origin: 50% 100%;
      transition: opacity 140ms ease, transform 300ms cubic-bezier(0.34, 1.56, 0.64, 1);
    }
    .tip.show {
      opacity: 1;
      transform: translate(-50%, calc(-100% - 10px)) scale(1);
      transition-delay: 120ms;
    }`;

  // ---- toast ---------------------------------------------------------------
  let toastHost = null;
  let toastTimer = 0;

  function ensureToastHost() {
    if (toastHost && toastHost.isConnected) return toastHost;
    toastHost = document.createElement('div');
    toastHost.className = OWN;
    toastHost.style.cssText = 'position:fixed;inset:auto 0 28px 0;display:flex;justify-content:center;z-index:2147483647;pointer-events:none;';
    const root = toastHost.attachShadow({ mode: 'open' });
    root.append(el('style', { text: TOAST_CSS }), el('div', { class: 'toast', role: 'status', 'aria-live': 'polite' }, [
      el('div', { class: 'avatar' }),
      el('div', { class: 'text' }, [
        el('div', { class: 'title' }),
        el('div', { class: 'sub', text: 'Artık önerilerde görünmeyecek' })
      ]),
      el('button', { type: 'button', text: 'Geri Al' }),
      el('div', { class: 'bar' })
    ]));
    document.documentElement.appendChild(toastHost);
    return toastHost;
  }

  const TOAST_CSS = `
        :host { all: initial; }
        .toast {
          pointer-events: auto;
          display: flex; align-items: center; gap: 12px;
          padding: 8px 8px 8px 8px;
          min-width: 280px; max-width: min(460px, calc(100vw - 32px));
          border-radius: 999px;
          font: 500 14px/1.2 -apple-system, BlinkMacSystemFont, "SF Pro Text", "Inter", system-ui, sans-serif;
          letter-spacing: -0.01em;
          color: #f5f5f7;
          background: rgba(30, 30, 32, 0.72);
          backdrop-filter: blur(24px) saturate(180%);
          -webkit-backdrop-filter: blur(24px) saturate(180%);
          box-shadow: 0 0 0 0.5px rgba(255,255,255,0.14) inset, 0 12px 40px rgba(0,0,0,0.28), 0 2px 8px rgba(0,0,0,0.18);
          transform: translateY(24px) scale(0.92);
          opacity: 0;
          transition: transform 520ms cubic-bezier(0.34, 1.36, 0.64, 1), opacity 260ms ease;
          position: relative; overflow: hidden;
        }
        .toast.show { transform: translateY(0) scale(1); opacity: 1; }
        .toast.hide { transform: translateY(16px) scale(0.96); opacity: 0; transition-duration: 320ms, 220ms; }
        .avatar {
          width: 32px; height: 32px; border-radius: 50%; flex: none;
          background: linear-gradient(135deg, #ff5f57, #ff2d55);
          display: grid; place-items: center; color: white; font-weight: 600; font-size: 14px;
          overflow: hidden;
        }
        .avatar img { width: 100%; height: 100%; object-fit: cover; }
        .text { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 2px; }
        .title { white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .sub { font-size: 12px; font-weight: 400; color: rgba(245,245,247,0.6); }
        button {
          all: unset; cursor: pointer;
          padding: 8px 14px; border-radius: 999px;
          font-weight: 600; font-size: 13px; color: #0a84ff;
          background: rgba(255,255,255,0.08);
          transition: background 160ms ease, transform 160ms ease;
        }
        button:hover { background: rgba(255,255,255,0.14); }
        button:active { transform: scale(0.94); }
        .bar { position: absolute; left: 0; bottom: 0; height: 2px; width: 100%;
          background: rgba(255,255,255,0.35); transform-origin: left; }
        @media (prefers-color-scheme: light) {
          .toast { color: #1d1d1f; background: rgba(255,255,255,0.78);
            box-shadow: 0 0 0 0.5px rgba(0,0,0,0.08) inset, 0 12px 40px rgba(0,0,0,0.14), 0 2px 8px rgba(0,0,0,0.08); }
          .sub { color: rgba(29,29,31,0.55); }
          button { color: #007aff; background: rgba(0,0,0,0.05); }
          button:hover { background: rgba(0,0,0,0.09); }
          .bar { background: rgba(0,0,0,0.18); }
        }`;

  function showToast(entry, avatar, onUndo) {
    const host = ensureToastHost();
    const root = host.shadowRoot;
    const toast = root.querySelector('.toast');
    const av = root.querySelector('.avatar');
    const name = entry.name || (entry.handle ? '@' + entry.handle : 'Kanal');
    root.querySelector('.title').textContent = '“' + name + '” gizlendi';
    av.textContent = '';
    if (avatar || entry.avatar) {
      const img = document.createElement('img');
      img.src = avatar || entry.avatar;
      img.alt = '';
      av.appendChild(img);
    } else {
      av.textContent = name.replace(/^@/, '').charAt(0).toUpperCase();
    }
    const bar = root.querySelector('.bar');
    const btn = root.querySelector('button');
    const fresh = btn.cloneNode(true);
    btn.replaceWith(fresh);

    clearTimeout(toastTimer);
    toast.classList.remove('hide');
    toast.classList.remove('show');
    void toast.offsetWidth;
    toast.classList.add('show');
    bar.getAnimations().forEach((a) => a.cancel());
    bar.animate([{ transform: 'scaleX(1)' }, { transform: 'scaleX(0)' }], { duration: 5000, easing: 'linear', fill: 'forwards' });

    const hide = () => {
      toast.classList.add('hide');
      toast.classList.remove('show');
    };
    fresh.addEventListener('click', () => {
      clearTimeout(toastTimer);
      hide();
      if (alive()) onUndo();
    }, { once: true });
    toastTimer = setTimeout(hide, 5000);
  }

  // ---- scanning ------------------------------------------------------------
  function allCards() {
    const set = new Set();
    for (const el of document.querySelectorAll(CARD_SEL)) {
      const c = outerCard(el);
      if (c) set.add(c);
    }
    return set;
  }

  function fullScan() {
    signatures = new WeakMap();
    for (const c of allCards()) processCard(c);
  }

  const queue = new Set();
  let flushing = false;

  function enqueue(el) {
    const c = outerCard(el);
    if (c) queue.add(c);
  }

  function flush() {
    flushing = false;
    const cards = [...queue];
    queue.clear();
    for (const c of cards) processCard(c);
  }

  const observer = new MutationObserver((mutations) => {
    for (const m of mutations) {
      const target = m.target.nodeType === 1 ? m.target : m.target.parentElement;
      if (!target || (target.closest && target.closest('.' + OWN))) continue;
      if (m.type === 'childList') {
        for (const n of m.addedNodes) {
          if (n.nodeType !== 1 || n.classList.contains(OWN)) continue;
          if (n.matches(CARD_SEL)) enqueue(n);
          else if (n.firstElementChild) n.querySelectorAll(CARD_SEL).forEach(enqueue);
        }
        // A button YouTube re-rendered away is put back by processing the card.
        for (const n of m.removedNodes) {
          if (n.nodeType === 1 && n.classList.contains('ytcf-btn')) enqueue(target);
        }
      }
      if (target.closest) enqueue(target);
    }
    if (queue.size && !flushing) {
      flushing = true;
      flush(); // synchronously, before the frame paints
    }
  });

  function start() {
    observer.observe(document.documentElement, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
      attributeFilter: ['href']
    });
    fullScan();
  }

  // ---- wiring --------------------------------------------------------------
  async function load() {
    if (!alive()) return;
    const [list, s] = await Promise.all([YTCF.getBlocked(), YTCF.getSettings()]);
    blocked = list;
    settings = s;
    rebuildIndex();
    ready = true;
    fullScan();
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.blocked) {
      blocked = Array.isArray(changes.blocked.newValue) ? changes.blocked.newValue : [];
      rebuildIndex();
    }
    if (changes.settings) settings = { ...YTCF.DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
    if (changes.blocked || changes.settings) fullScan();
  });

  chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
    if (msg && msg.type === 'ytcf:current-channel') {
      reply({ channel: currentChannel() });
    }
  });

  // YouTube is a single-page app: rescan after each in-app navigation.
  document.addEventListener('yt-navigate-finish', () => fullScan());
  window.addEventListener('popstate', () => setTimeout(fullScan, 0));

  start();
  load();
})();
