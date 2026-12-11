/* Kanal Filtresi — popup */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const app = document.querySelector('.app');
  const listEl = $('list');
  const emptyEl = $('empty');
  const input = $('input');
  const addBtn = $('add-btn');
  const hint = $('hint');
  const field = $('field');

  let blocked = [];
  let filter = '';
  let busy = false;
  let currentChannel = null;
  const shownStats = { today: 0, total: 0, channels: 0 };

  // ---- helpers -------------------------------------------------------------
  function hue(str) {
    let h = 0;
    for (const ch of String(str)) h = (h * 31 + ch.codePointAt(0)) >>> 0;
    return h % 360;
  }

  function displayName(e) {
    return e.name || (e.handle ? '@' + e.handle : e.channelId || 'Kanal');
  }

  function subline(e) {
    if (e.handle) return '@' + e.handle;
    if (e.channelId) return e.channelId;
    return 'Ada göre eşleşir';
  }

  function fillAvatar(el, e) {
    const name = displayName(e).replace(/^@/, '');
    const h = hue(e.key || name);
    el.style.background = `linear-gradient(135deg, hsl(${h} 78% 62%), hsl(${(h + 32) % 360} 74% 50%))`;
    el.textContent = name.charAt(0).toUpperCase();
    if (e.avatar) {
      const img = new Image();
      img.alt = '';
      img.referrerPolicy = 'no-referrer';
      img.onload = () => img.classList.add('loaded');
      img.onerror = () => img.remove();
      img.src = e.avatar;
      el.appendChild(img);
    }
  }

  function countUp(el, key, to) {
    const from = shownStats[key];
    shownStats[key] = to;
    if (from === to) { el.textContent = fmt(to); return; }
    const start = performance.now();
    const dur = Math.min(900, 300 + Math.abs(to - from) * 12);
    const step = (now) => {
      const t = Math.min(1, (now - start) / dur);
      const eased = 1 - Math.pow(1 - t, 4);
      el.textContent = fmt(Math.round(from + (to - from) * eased));
      if (t < 1) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  }

  const nf = new Intl.NumberFormat('tr-TR');
  const fmt = (n) => nf.format(n);

  function setHint(html, isError) {
    hint.innerHTML = html || '&nbsp;';
    hint.classList.toggle('error', !!isError);
  }

  function shake() {
    field.classList.remove('shake');
    void field.offsetWidth;
    field.classList.add('shake');
  }

  // ---- rendering -----------------------------------------------------------
  function rowFor(e) {
    const li = document.createElement('li');
    li.className = 'row';
    li.dataset.key = e.key;
    li.dataset.search = YTCF.norm([e.name, e.handle, e.channelId].join(' '));

    const av = document.createElement('div');
    av.className = 'avatar';
    fillAvatar(av, e);

    const text = document.createElement('div');
    text.className = 'row-text';
    const nm = document.createElement('span');
    nm.className = 'row-name';
    nm.textContent = displayName(e);
    const sub = document.createElement('span');
    sub.className = 'row-sub';
    sub.textContent = subline(e);
    text.append(nm, sub);

    const rm = document.createElement('button');
    rm.type = 'button';
    rm.className = 'row-remove';
    rm.title = 'Listeden çıkar';
    rm.setAttribute('aria-label', displayName(e) + ' kanalını listeden çıkar');
    rm.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18" /></svg>';
    rm.addEventListener('click', () => removeRow(li, e));

    li.append(av, text, rm);
    return li;
  }

  /** Keyed render: rows that are new animate in, gone rows animate out. */
  function render(animateNew) {
    const existing = new Map([...listEl.children].map((li) => [li.dataset.key, li]));
    const wanted = new Set(blocked.map((e) => e.key));

    for (const [key, li] of existing) {
      if (!wanted.has(key) && !li.dataset.leaving) collapse(li);
    }

    let prev = null;
    for (const e of blocked) {
      let li = existing.get(e.key);
      const sig = [e.name, e.handle, e.channelId, e.avatar].join('|');
      if (li && li.dataset.sig !== sig) {
        // Entry learned a name/avatar: refresh in place.
        const fresh = rowFor(e);
        li.replaceWith(fresh);
        li = fresh;
      }
      if (!li) {
        li = rowFor(e);
        if (animateNew) li.classList.add('enter');
      }
      li.dataset.sig = sig;
      const want = prev ? prev.nextSibling : listEl.firstChild;
      if (li !== want) listEl.insertBefore(li, want);
      prev = li;
    }

    applyFilter();
    updateCounts();
    updateCurrent();
  }

  function collapse(li) {
    li.dataset.leaving = '1';
    const h = li.offsetHeight;
    li.animate(
      [
        { height: h + 'px', opacity: 1, transform: 'none' },
        { height: '0px', opacity: 0, transform: 'translateX(24px)' }
      ],
      { duration: 360, easing: 'cubic-bezier(0.32, 0.72, 0, 1)', fill: 'forwards' }
    ).finished.then(() => { li.remove(); updateEmpty(); });
  }

  function applyFilter() {
    const q = YTCF.norm(filter).replace(/^@/, '');
    let visible = 0;
    for (const li of listEl.children) {
      const show = !q || li.dataset.search.includes(q);
      li.classList.toggle('hidden-by-filter', !show);
      if (show && !li.dataset.leaving) visible++;
    }
    updateEmpty(visible);
  }

  function updateEmpty(visible) {
    if (visible === undefined) {
      visible = [...listEl.children].filter((li) => !li.dataset.leaving && !li.classList.contains('hidden-by-filter')).length;
    }
    const none = visible === 0;
    emptyEl.hidden = !none;
    listEl.hidden = none;
    if (none) {
      const searching = filter.trim() && blocked.length;
      $('empty-title').textContent = searching ? 'Eşleşen kanal yok' : 'Henüz gizlenen kanal yok';
      $('empty-sub').innerHTML = searching
        ? 'Listeye eklemek için <b>Enter</b>’a bas.'
        : 'YouTube’da bir videonun üzerine gel, kanal adının yanındaki <b>gizle</b> düğmesine bas ya da kanal adını yukarıya yaz.';
    }
  }

  function updateCounts() {
    const n = blocked.length;
    $('count').textContent = n;
    countUp($('stat-channels'), 'channels', n);
    updateSubtitle();
  }

  function updateSubtitle() {
    const n = blocked.length;
    const on = $('enabled').checked;
    $('subtitle').textContent = !on ? 'Duraklatıldı' : n ? `${n} kanal gizleniyor` : 'Hazır';
    app.classList.toggle('off', !on);
  }

  // ---- stats ---------------------------------------------------------------
  async function renderStats() {
    const s = await YTCF.getStats();
    countUp($('stat-today'), 'today', s.today);
    countUp($('stat-total'), 'total', s.total);
  }

  // ---- adding --------------------------------------------------------------
  function decodeEntities(s) {
    const t = document.createElement('textarea');
    t.innerHTML = s;
    return t.value;
  }

  /** Look the channel up on YouTube to get its real name, id and picture. */
  async function resolveChannel(p) {
    const url = p.channelId
      ? `https://www.youtube.com/channel/${p.channelId}`
      : `https://www.youtube.com/@${encodeURIComponent(p.handle)}`;
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 7000);
    try {
      const res = await fetch(url, { signal: ctrl.signal, credentials: 'omit' });
      if (res.status === 404) return { notFound: true };
      if (!res.ok) return {};
      const html = await res.text();
      const meta = (prop) => {
        const m = html.match(new RegExp(`<meta[^>]+property="${prop}"[^>]+content="([^"]*)"`));
        return m ? decodeEntities(m[1]) : '';
      };
      const idMatch =
        html.match(/<meta itemprop="identifier" content="(UC[\w-]+)"/) ||
        html.match(/"externalId":"(UC[\w-]+)"/) ||
        html.match(/<link rel="canonical" href="https:\/\/www\.youtube\.com\/channel\/(UC[\w-]+)"/);
      const handleMatch =
        html.match(/"canonicalBaseUrl":"\/@([^"]+)"/) ||
        html.match(/"vanityChannelUrl":"https?:\/\/www\.youtube\.com\/@([^"]+)"/);
      return {
        name: meta('og:title'),
        avatar: meta('og:image'),
        channelId: idMatch ? idMatch[1] : '',
        handle: handleMatch ? YTCF.normHandle(handleMatch[1]) : ''
      };
    } catch (_) {
      return {};
    } finally {
      clearTimeout(timer);
    }
  }

  async function add(raw) {
    if (busy) return;
    const parsed = YTCF.parseInput(raw);
    if (!parsed) {
      setHint('Bu bağlantı bir kanala ait görünmüyor.', true);
      shake();
      return;
    }
    busy = true;
    addBtn.classList.add('loading');
    let entry = { ...parsed };
    if (parsed.handle || parsed.channelId) {
      setHint('Kanal aranıyor…');
      const info = await resolveChannel(parsed);
      if (info.notFound) {
        busy = false;
        addBtn.classList.remove('loading');
        setHint('YouTube’da böyle bir kanal bulunamadı.', true);
        shake();
        return;
      }
      entry = {
        name: info.name || '',
        handle: parsed.handle || info.handle || '',
        channelId: parsed.channelId || info.channelId || '',
        avatar: info.avatar || ''
      };
    }
    const { entry: stored, isNew } = await YTCF.addEntry(entry);
    busy = false;
    addBtn.classList.remove('loading');
    input.value = '';
    filter = '';
    addBtn.disabled = true;
    setHint(isNew ? `“${escapeHtml(displayName(stored))}” gizlendi.` : 'Bu kanal zaten listede.');
    if (!isNew) flashRow(stored.key);
    setTimeout(() => { if (!input.value) setHint(''); }, 2600);
  }

  function flashRow(key) {
    const li = listEl.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (!li) return;
    applyFilter();
    li.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    li.classList.remove('flash');
    void li.offsetWidth;
    li.classList.add('flash');
  }

  function escapeHtml(s) {
    return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  // ---- removing + undo -----------------------------------------------------
  let snackTimer = 0;

  async function removeRow(li, e) {
    if (li.dataset.leaving) return;
    collapse(li);
    const removed = await YTCF.removeEntry(e.key);
    if (!removed) return;
    const readOnlyGist = removed.source === 'gist' && syncState.gistId && !syncState.token;
    showSnack(
      readOnlyGist ? 'Gist’ten de silmezsen sonraki eşitlemede geri gelir' : `“${displayName(removed)}” tekrar görünecek`,
      () => YTCF.restoreEntry(removed)
    );
  }

  function showSnack(text, onUndo) {
    const bar = $('snackbar');
    $('snackbar-text').textContent = text;
    const old = $('snackbar-undo');
    const btn = old.cloneNode(true);
    old.replaceWith(btn);
    btn.addEventListener('click', () => {
      clearTimeout(snackTimer);
      bar.classList.remove('show');
      onUndo();
    }, { once: true });
    clearTimeout(snackTimer);
    bar.classList.add('show');
    snackTimer = setTimeout(() => bar.classList.remove('show'), 4500);
  }

  // ---- channel of the open tab ---------------------------------------------
  async function loadCurrent() {
    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab || !/^https:\/\/www\.youtube\.com\//.test(tab.url || '')) return;
      const res = await chrome.tabs.sendMessage(tab.id, { type: 'ytcf:current-channel' });
      const ch = res && res.channel;
      if (ch && (ch.name || ch.handle || ch.channelId)) {
        currentChannel = ch;
        updateCurrent();
      }
    } catch (_) {
      /* not a YouTube tab, or the page has not loaded the script yet */
    }
  }

  function updateCurrent() {
    const box = $('current');
    if (!currentChannel) { box.hidden = true; return; }
    const ch = currentChannel;
    const already = blocked.some((e) => YTCF.sameChannel(e, ch) ||
      (ch.handle && e.handle === ch.handle) || (ch.channelId && e.channelId === ch.channelId));
    const btn = $('current-block');
    const av = $('current-avatar');
    if (!box.dataset.filled) {
      fillAvatar(av, { ...ch, key: ch.channelId || ch.handle || ch.name });
      $('current-name').textContent = ch.name || '@' + ch.handle;
      box.dataset.filled = '1';
    }
    btn.textContent = already ? 'Gizlendi ✓' : 'Gizle';
    btn.classList.toggle('done', already);
    btn.classList.toggle('danger', !already);
    box.hidden = false;
  }

  $('current-block').addEventListener('click', async () => {
    if (!currentChannel) return;
    await YTCF.addEntry(currentChannel);
  });

  // ---- events --------------------------------------------------------------
  input.addEventListener('input', () => {
    filter = input.value;
    const v = input.value.trim();
    addBtn.disabled = !v;
    applyFilter();
    if (!v) { setHint(''); return; }
    const p = YTCF.parseInput(v);
    if (!p) setHint('Kanal bağlantısı, @kullanıcı adı ya da kanal adı yaz.', true);
    else if (p.handle) setHint(`<kbd>Enter</kbd> ile @${escapeHtml(p.handle)} kanalını gizle`);
    else if (p.channelId) setHint('<kbd>Enter</kbd> ile bu kanal kimliğini gizle');
    else setHint(`<kbd>Enter</kbd> ile “${escapeHtml(v)}” adlı kanalı gizle`);
  });

  input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && input.value) {
      ev.preventDefault();
      input.value = '';
      input.dispatchEvent(new Event('input'));
    }
  });

  $('add-form').addEventListener('submit', (ev) => {
    ev.preventDefault();
    const v = input.value.trim();
    if (v) add(v);
  });

  $('enabled').addEventListener('change', (ev) => {
    YTCF.setSetting('enabled', ev.target.checked);
    updateSubtitle();
  });

  $('hover-button').addEventListener('change', (ev) => {
    YTCF.setSetting('hoverButton', ev.target.checked);
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== 'local') return;
    if (changes.blocked) {
      blocked = Array.isArray(changes.blocked.newValue) ? changes.blocked.newValue : [];
      render(true);
    }
    if (changes.stats) renderStats();
    if (changes.settings) {
      const s = { ...YTCF.DEFAULT_SETTINGS, ...(changes.settings.newValue || {}) };
      $('enabled').checked = s.enabled;
      $('hover-button').checked = s.hoverButton;
      updateSubtitle();
    }
  });

  // ---- gist sync -----------------------------------------------------------
  const syncEl = $('sync');
  let syncState = {};

  function ago(ts) {
    if (!ts) return '';
    const s = Math.round((Date.now() - ts) / 1000);
    if (s < 45) return 'az önce';
    const m = Math.round(s / 60);
    if (m < 60) return m + ' dk önce';
    const h = Math.round(m / 60);
    if (h < 24) return h + ' sa önce';
    return Math.round(h / 24) + ' gün önce';
  }

  function renderSync(working) {
    const s = syncState;
    const connected = !!s.gistId;
    syncEl.classList.toggle('on', connected && !s.lastError);
    syncEl.classList.toggle('err', connected && !!s.lastError);
    syncEl.classList.toggle('working', !!working);
    let text = 'Bağlı değil';
    if (working) text = 'Eşitleniyor…';
    else if (connected && s.lastError) text = s.lastError;
    else if (connected) {
      text = (s.token ? 'İki yönlü' : 'Salt okunur') + (s.lastSync ? ' · ' + ago(s.lastSync) : '');
    }
    $('sync-status-text').textContent = text;
    $('sync-actions-off').hidden = connected;
    $('sync-actions-on').hidden = !connected;
    $('sync-gist').disabled = connected;
    $('sync-token').disabled = connected;
    if (connected) {
      $('sync-gist').value = 'https://gist.github.com/' + (s.owner ? s.owner + '/' : '') + s.gistId;
      $('sync-token').value = s.token ? '••••••••••••' : '';
      $('sync-open').href = 'https://gist.github.com/' + (s.owner ? s.owner + '/' : '') + s.gistId;
    }
  }

  function syncMsg(text, kind) {
    const el = $('sync-msg');
    el.textContent = text || '';
    el.className = 'sync-msg' + (kind ? ' ' + kind : '');
  }

  async function send(msg) {
    try {
      return (await chrome.runtime.sendMessage(msg)) || { ok: false, error: 'Yanıt yok.' };
    } catch (err) {
      return { ok: false, error: String(err && err.message || err) };
    }
  }

  $('sync-toggle').addEventListener('click', () => {
    const open = !syncEl.classList.contains('open');
    syncEl.classList.toggle('open', open);
    $('sync-toggle').setAttribute('aria-expanded', String(open));
    if (open) setTimeout(() => syncEl.scrollIntoView({ block: 'end', behavior: 'smooth' }), 120);
  });

  $('sync-form').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const btn = $('sync-connect');
    btn.disabled = true;
    btn.textContent = 'Bağlanıyor…';
    syncMsg('');
    renderSync(true);
    const res = await send({ type: 'ytcf:sync-connect', gist: $('sync-gist').value, token: $('sync-token').value });
    btn.disabled = false;
    btn.textContent = 'Bağlan';
    syncState = (await chrome.storage.local.get('sync')).sync || {};
    renderSync(false);
    if (res.ok) syncMsg(res.created ? 'Yeni gizli gist oluşturuldu ve bağlandı.' : `Bağlandı · ${res.count || 0} kanal eşitlendi.`, 'ok');
    else { syncMsg(res.error || 'Bağlanamadı.', 'error'); shakeEl($('sync-form')); }
  });

  $('sync-now').addEventListener('click', async () => {
    renderSync(true);
    syncMsg('');
    const res = await send({ type: 'ytcf:sync-now' });
    syncState = (await chrome.storage.local.get('sync')).sync || {};
    renderSync(false);
    if (res.ok) syncMsg('Eşitlendi.', 'ok');
  });

  $('sync-disconnect').addEventListener('click', async () => {
    await send({ type: 'ytcf:sync-disconnect' });
    syncState = {};
    $('sync-gist').value = '';
    $('sync-token').value = '';
    syncMsg('Bağlantı kesildi. Liste bu bilgisayarda kalmaya devam ediyor.');
    renderSync(false);
  });

  function shakeEl(el) {
    el.classList.remove('shake');
    void el.offsetWidth;
    el.classList.add('shake');
  }

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.sync) {
      syncState = changes.sync.newValue || {};
      renderSync(false);
    }
  });

  // ---- boot ----------------------------------------------------------------
  (async () => {
    const [list, settings] = await Promise.all([YTCF.getBlocked(), YTCF.getSettings()]);
    blocked = list;
    $('enabled').checked = settings.enabled;
    $('hover-button').checked = settings.hoverButton;
    render(false);
    renderStats();
    loadCurrent();
    syncState = (await chrome.storage.local.get('sync')).sync || {};
    renderSync(false);
    if (syncState.gistId) send({ type: 'ytcf:sync-now', quiet: true });
    setTimeout(() => input.focus(), 260);
  })();
})();
