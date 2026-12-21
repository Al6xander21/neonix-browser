/* Neonix — logica dell'interfaccia */
'use strict';

const api = window.neonix;
const $ = (s) => document.querySelector(s);
const NEWTAB = 'neonix://newtab';
const TAB_MAX = 236;

const ENGINES = {
  google: { name: 'Google', url: 'https://www.google.com/search?q=' },
  duckduckgo: { name: 'DuckDuckGo', url: 'https://duckduckgo.com/?q=' },
  bing: { name: 'Bing', url: 'https://www.bing.com/search?q=' },
  brave: { name: 'Brave Search', url: 'https://search.brave.com/search?q=' },
  ecosia: { name: 'Ecosia', url: 'https://www.ecosia.org/search?q=' },
};
const ACCENTS = {
  cyber: ['#00f0ff', '#ff2bd6'],
  toxic: ['#39ff14', '#00ffa3'],
  inferno: ['#ff3d00', '#ff0055'],
  ultra: ['#b026ff', '#ff4df0'],
  ice: ['#7df9ff', '#3d7bff'],
  rgb: ['#ff0040', '#00ff88'],
};
const ACCENT_NAMES = { cyber: 'Cyber', toxic: 'Toxic', inferno: 'Inferno', ultra: 'Ultraviolet', ice: 'Ice', rgb: 'RGB' };
// Ricerca diretta in un sito: "@yt gatti" cerca su YouTube.
const SITE_SEARCH = {
  yt: ['YouTube', 'https://www.youtube.com/results?search_query='],
  twitch: ['Twitch', 'https://www.twitch.tv/search?term='],
  steam: ['Steam', 'https://store.steampowered.com/search/?term='],
  reddit: ['Reddit', 'https://www.reddit.com/search/?q='],
  wiki: ['Wikipedia', 'https://it.wikipedia.org/w/index.php?search='],
  amazon: ['Amazon', 'https://www.amazon.it/s?k='],
  maps: ['Google Maps', 'https://www.google.com/maps/search/'],
  img: ['Google Immagini', 'https://www.google.com/search?udm=2&q='],
};
function siteSearch(text) {
  const m = /^@(\w+)\s+(.+)$/.exec(text.trim());
  const site = m && SITE_SEARCH[m[1].toLowerCase()];
  return site ? { name: site[0], text: m[2], url: site[1] + encodeURIComponent(m[2]) } : null;
}
const DEFAULT_TILES = [
  { title: 'YouTube', url: 'https://www.youtube.com' },
  { title: 'Twitch', url: 'https://www.twitch.tv' },
  { title: 'Reddit', url: 'https://www.reddit.com' },
  { title: 'Steam', url: 'https://store.steampowered.com' },
  { title: 'Wikipedia', url: 'https://it.wikipedia.org' },
  { title: 'Discord', url: 'https://discord.com/app' },
];

let settings = {};
let bookmarks = [];
let shield = { enabled: true, ready: false, total: 0, whitelist: [] };
let tabs = [];
let activeId = null;
let nextId = 1;
const closedStack = [];
let downloadsCache = [];

// ------------------------------------------------------------------ utilità

function hostOf(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return '';
    return u.hostname.replace(/^www\./, '');
  } catch { return ''; }
}

function isWhitelisted(url) {
  const h = hostOf(url);
  return !!h && shield.whitelist.some((w) => h === w || h.endsWith('.' + w));
}

const engine = () => ENGINES[settings.searchEngine] || ENGINES.google;

function toUrl(text) {
  const t = text.trim();
  if (!t) return null;
  const site = siteSearch(t);
  if (site) return site.url;
  if (/^(https?|file|about|data|view-source):/i.test(t)) return t;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i.test(t)) return 'http://' + t;
  if (!/\s/.test(t) && /^[^/?#]+\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(t)) return 'https://' + t;
  return engine().url + encodeURIComponent(t);
}

function displayUrl(url) {
  if (!url || url === NEWTAB) return '';
  return url;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function fmtNum(n) { return Number(n || 0).toLocaleString('it-IT'); }

function fmtBytes(b) {
  if (!b) return '0 B';
  const u = ['B', 'KB', 'MB', 'GB'];
  const i = Math.min(u.length - 1, Math.floor(Math.log(b) / Math.log(1024)));
  return `${(b / 1024 ** i).toFixed(i ? 1 : 0)} ${u[i]}`;
}

function icon(name) { return `<svg><use href="#i-${name}"/></svg>`; }

function favImg(src) {
  return src ? `<img class="fav" src="${esc(src)}" alt="">` : icon('globe');
}
// Se una favicon non si carica, mostra il globo al suo posto.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.classList.contains('fav')) {
    const tpl = document.createElement('template');
    tpl.innerHTML = icon('globe');
    img.replaceWith(tpl.content.firstChild);
  }
}, true);

let toastTimer;
// Avviso in basso. Con dei pulsanti (actions: [[testo, funzione, principale?]]) resta più a
// lungo e si può cliccare; onTimeout parte se scade senza risposta.
function toast(msg, actions = null, { ms, onTimeout } = {}) {
  const el = $('#toast');
  clearTimeout(toastTimer);
  toast.pendingTimeout?.();
  toast.pendingTimeout = null;
  el.textContent = msg;
  el.classList.toggle('actions', !!actions);
  if (actions) {
    const row = document.createElement('span');
    row.className = 'toast-actions';
    for (const [label, run, primary] of actions) {
      const b = document.createElement('button');
      b.className = `btn small${primary ? ' primary' : ''}`;
      b.textContent = label;
      b.addEventListener('click', () => { toast.pendingTimeout = null; el.classList.remove('show'); run(); });
      row.append(b);
    }
    el.append(row);
  }
  el.classList.add('show');
  toast.pendingTimeout = onTimeout || null;
  toastTimer = setTimeout(() => {
    el.classList.remove('show');
    const t = toast.pendingTimeout;
    toast.pendingTimeout = null;
    t?.();
  }, ms || (actions ? 7000 : 2000));
}

const activeTab = () => tabs.find((t) => t.id === activeId);
const tabEl = (id) => document.querySelector(`.tab[data-id="${id}"]`);

// Riavvia un'animazione CSS (rimuove e riaggiunge la classe).
function replay(el, cls) {
  el.classList.remove(cls);
  void el.offsetWidth;
  el.classList.add(cls);
}

// ------------------------------------------------------------------ popover e menu

function openPop(el, { anchor, x, y, align = 'right' } = {}) {
  closePops(el);
  el.classList.add('open');
  const w = el.offsetWidth;
  const h = el.offsetHeight;
  let left; let top;
  if (anchor) {
    const r = anchor.getBoundingClientRect();
    top = r.bottom + 6;
    left = align === 'right' ? r.right - w : r.left;
  } else {
    left = x; top = y;
  }
  left = Math.max(8, Math.min(window.innerWidth - w - 8, left));
  if (top + h > window.innerHeight - 8) top = Math.max(8, window.innerHeight - h - 8);
  el.style.left = `${left}px`;
  el.style.top = `${top}px`;
  el.style.setProperty('--origin', align === 'right' ? 'top right' : 'top left');
}

function closePops(except) {
  document.querySelectorAll('.popover.open').forEach((p) => { if (p !== except) p.classList.remove('open'); });
}

const isOpen = (el) => el.classList.contains('open');

function menuItem(iconName, label, { act, kbd = '', disabled = false, cls = '' } = {}) {
  return `<button class="mi ${cls}" data-act="${act}" ${disabled ? 'disabled' : ''}>${icon(iconName)}<span>${esc(label)}</span><span class="kbd">${esc(kbd)}</span></button>`;
}
const SEP = '<div class="msep"></div>';

// ------------------------------------------------------------------ schede

function createTab(url = NEWTAB, { background = false, lazy = false, title, afterActive = false, pinned = false, private: priv = false } = {}) {
  const tab = {
    id: nextId++, url, title: title || (url === NEWTAB ? 'Nuova scheda' : url), favicon: '', loading: false,
    webview: null, wcId: null, blocked: 0, audible: false, muted: false, zoom: 0, error: null, isNew: true,
    pinned, private: priv, media: false, sleepToken: null, lastActive: Date.now(),
  };
  const idx = afterActive ? tabs.findIndex((t) => t.id === activeId) + 1 : tabs.length;
  // Le schede fissate restano sempre tutte a sinistra.
  const pins = pinnedCount();
  tabs.splice(pinned ? pins : Math.max(pins, idx > 0 ? idx : tabs.length), 0, tab);
  if (!lazy && url !== NEWTAB) ensureWebview(tab);
  if (!background) activate(tab.id); else renderTabs();
  saveSession();
  return tab;
}

function ensureWebview(tab) {
  if (tab.webview || tab.url === NEWTAB) return tab.webview;
  const wv = document.createElement('webview');
  wv.setAttribute('partition', tab.private ? PRIVATE_PARTITION : 'persist:neonix');
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('webpreferences', 'contextIsolation=yes, sandbox=yes');
  wv.src = tab.sleepToken ? RESTORE_URL + tab.sleepToken : tab.url; // scheda in pausa: riparte da dov'era
  tab.sleepToken = null;
  tab.webview = wv;
  bindWebview(tab, wv);
  $('#views').appendChild(wv);
  layoutViews();
  return wv;
}

function bindWebview(tab, wv) {
  const isActive = () => tab.id === activeId;
  // Schermo diviso: cliccando su una delle due pagine, quella diventa la scheda attiva.
  wv.addEventListener('focus', () => { if (!isActive() && isVisibleTab(tab.id)) activate(tab.id); });
  wv.addEventListener('did-attach', () => {
    try { tab.wcId = wv.getWebContentsId(); } catch { /* non ancora */ }
  });
  wv.addEventListener('dom-ready', async () => {
    if (!tab.wcId) {
      try { tab.wcId = wv.getWebContentsId(); } catch { /* ignora */ }
    }
    if (tab.wcId) tab.blocked = await api.adblock.tabCount(tab.wcId);
    if (tab.zoom) wv.setZoomLevel(tab.zoom);
    if (tab.muted) wv.setAudioMuted(true);
    if (isActive()) updateShield();
  });
  wv.addEventListener('did-start-loading', () => {
    tab.loading = true; tab.error = null;
    renderTabs();
    if (isActive()) { updateProgress(); updateNav(); updateErrorPage(); }
  });
  wv.addEventListener('did-stop-loading', () => {
    tab.loading = false;
    renderTabs();
    if (isActive()) { updateProgress(); updateNav(); }
  });
  wv.addEventListener('did-navigate', (e) => {
    if (hostOf(e.url) !== hostOf(tab.url)) tab.favicon = ''; // stesso sito: tieni l'icona
    tab.url = e.url;
    tab.media = false;
    if (!tab.private) api.history.add({ url: e.url, title: tab.title });
    if (isActive()) { updateAddress(); updateNav(); updateShield(); updateStar(); updatePip(); }
    saveSession();
  });
  wv.addEventListener('did-navigate-in-page', (e) => {
    if (!e.isMainFrame) return;
    tab.url = e.url;
    if (!tab.private) api.history.add({ url: e.url, title: tab.title, favicon: tab.favicon });
    if (isActive()) { updateAddress(); updateNav(); updateStar(); }
    saveSession();
  });
  wv.addEventListener('page-title-updated', (e) => {
    tab.title = e.title || tab.url;
    if (!tab.private) api.history.update(tab.url, { title: tab.title });
    renderTabs();
    if (isActive()) document.title = `${tab.title} — Neonix`;
  });
  wv.addEventListener('page-favicon-updated', (e) => {
    tab.favicon = e.favicons?.[0] || '';
    if (!tab.private) {
      if (tab.favicon) faviconByHost.set(hostOf(tab.url), tab.favicon); // icona per le scorciatoie
      api.history.update(tab.url, { favicon: tab.favicon });
    }
    renderTabs();
  });
  wv.addEventListener('did-fail-load', (e) => {
    if (!e.isMainFrame || e.errorCode === -3) return; // -3 = interrotto (normale)
    tab.error = { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL };
    tab.loading = false;
    renderTabs();
    if (isActive()) { updateErrorPage(); updateProgress(); }
  });
  wv.addEventListener('update-target-url', (e) => { if (isActive()) showStatus(e.url); });
  // Icona audio solo se la scheda emette davvero suono (niente anteprime mute che la fanno apparire e sparire).
  let audioTimer;
  const checkAudio = () => {
    clearTimeout(audioTimer);
    audioTimer = setTimeout(() => {
      let audible = false;
      try { audible = wv.isCurrentlyAudible(); } catch { /* non pronto */ }
      if (audible !== tab.audible) { tab.audible = audible; renderTabs(); }
    }, 1200);
  };
  wv.addEventListener('media-started-playing', () => {
    tab.media = true;
    if (isActive()) updatePip();
    checkAudio();
  });
  wv.addEventListener('media-paused', checkAudio);
  wv.addEventListener('enter-html-full-screen', () => { wv.classList.add('full'); document.body.classList.add('fullscreen'); });
  wv.addEventListener('leave-html-full-screen', () => { wv.classList.remove('full'); document.body.classList.remove('fullscreen'); });
  wv.addEventListener('found-in-page', (e) => {
    const r = e.result;
    if (r.finalUpdate) $('#find-count').textContent = r.matches ? `${r.activeMatchOrdinal}/${r.matches}` : '0/0';
  });
  wv.addEventListener('close', () => closeTab(tab.id));
}

function activate(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  const prev = activeTab();
  if (prev) prev.lastActive = Date.now(); // da qui conta il tempo per la pausa automatica
  activeId = id;
  tab.lastActive = Date.now();
  if (inSplit(id) && tab.url === NEWTAB) split = null;
  ensureWebview(tab);
  layoutViews();
  const nt = $('#newtab');
  const showNt = tab.url === NEWTAB;
  if (showNt && (!nt.classList.contains('show') || prev !== tab)) { nt.classList.add('show'); renderNewTab(); } else if (!showNt) nt.classList.remove('show');
  document.title = `${tab.title} — Neonix`;
  closeFind();
  showStatus('');
  renderTabs();
  updateAddress();
  updateNav();
  updateProgress();
  updateShield();
  updateStar();
  updateErrorPage();
  updatePip();
  if (tab.url === NEWTAB) setTimeout(() => $('#nt-input').focus(), 30);
  else tab.webview?.focus();
  saveSession();
}

function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const tab = tabs[i];
  if (tab.url !== NEWTAB && !tab.private) closedStack.push({ url: tab.url, title: tab.title });
  if (closedStack.length > 25) closedStack.shift();
  hideHoverCard(true);

  const el = tabEl(id);
  tabs.splice(i, 1);
  if (tab.sleepToken) api.tab.forget(tab.sleepToken);
  if (inSplit(id)) { split = null; layoutViews(); }
  if (tab.private) endPrivateIfDone();
  if (el) {
    // Fissa la larghezza attuale e poi la porta a zero: chiusura fluida.
    el.style.maxWidth = `${el.offsetWidth}px`;
    void el.offsetWidth;
    el.classList.add('closing');
    el.style.maxWidth = '';
    const done = () => el.remove();
    el.addEventListener('transitionend', (e) => { if (e.propertyName === 'max-width') done(); }, { once: true });
    setTimeout(done, 350);
  }
  setTimeout(() => tab.webview?.remove(), 0);

  if (!tabs.length) { createTab(NEWTAB); return; }
  if (activeId === id) activate(tabs[Math.min(i, tabs.length - 1)].id); else renderTabs();
  saveSession();
}

function closeOtherTabs(keepId, onlyRight = false) {
  const idx = tabs.findIndex((t) => t.id === keepId);
  const ids = tabs.filter((t, i) => t.id !== keepId && !t.pinned && (!onlyRight || i > idx)).map((t) => t.id);
  if (!onlyRight) activate(keepId);
  ids.forEach(closeTab);
}

function duplicateTab(id) {
  const t = tabs.find((x) => x.id === id);
  if (t) createTab(t.url, { title: t.title, afterActive: true, private: t.private });
}

function toggleMute(id) {
  const t = tabs.find((x) => x.id === id);
  if (!t) return;
  t.muted = !t.muted;
  try { t.webview?.setAudioMuted(t.muted); } catch { /* non pronta */ }
  renderTabs();
}

function reopenTab() {
  const t = closedStack.pop();
  if (t) createTab(t.url, { title: t.title });
}

function navigate(input, tab = activeTab()) {
  const url = toUrl(input);
  if (!url || !tab) return;
  tab.error = null;
  if (tab.url === NEWTAB || !tab.webview) {
    tab.url = url;
    tab.title = url;
    $('#newtab').classList.remove('show');
    ensureWebview(tab);
  } else {
    tab.url = url;
    tab.webview.src = url; // gli errori sono gestiti da did-fail-load
  }
  updateAddress();
  renderTabs();
  tab.webview?.focus();
}

function goHome(tab = activeTab()) {
  if (!tab) return;
  if (tab.webview) { tab.webview.remove(); tab.webview = null; tab.wcId = null; }
  tab.url = NEWTAB; tab.title = tab.private ? 'Scheda privata' : 'Nuova scheda'; tab.favicon = ''; tab.error = null; tab.loading = false; tab.blocked = 0;
  activate(tab.id);
}

function buildTabEl(t) {
  const el = document.createElement('div');
  el.className = 'tab';
  el.dataset.id = t.id;
  el.setAttribute('role', 'tab');
  el.innerHTML = `<span class="tab-hover"></span><span class="tab-sep"></span><span class="tab-line"></span>
    <span class="tab-icon"></span><span class="tab-title"></span>
    <button class="tab-audio" hidden></button>
    <button class="tab-close" title="Chiudi scheda (Ctrl+W)">${icon('close')}</button>`;
  el.querySelector('.tab-close').addEventListener('click', (e) => { e.stopPropagation(); closeTab(t.id); });
  el.querySelector('.tab-audio').addEventListener('click', (e) => { e.stopPropagation(); toggleMute(t.id); });
  el.addEventListener('auxclick', (e) => { if (e.button === 1) { e.preventDefault(); closeTab(t.id); } });
  el.addEventListener('mousedown', (e) => { if (e.button === 1) e.preventDefault(); });
  el.addEventListener('dblclick', (e) => e.stopPropagation());
  el.addEventListener('contextmenu', (e) => { e.preventDefault(); openTabMenu(t.id, e.clientX, e.clientY); });
  el.addEventListener('mouseenter', () => scheduleHoverCard(t.id, el));
  el.addEventListener('mouseleave', () => hideHoverCard());
  bindTabDrag(el, t.id);
  return el;
}

// Un caricamento genera decine di eventi: le schede si ridisegnano al massimo una volta per
// fotogramma.
let tabsRaf = 0;
function renderTabs() {
  if (!tabsRaf) tabsRaf = requestAnimationFrame(drawTabs);
}

function drawTabs() {
  tabsRaf = 0;
  const box = $('#tabs');
  const live = [...box.children].filter((c) => !c.classList.contains('closing'));
  const existing = new Map(live.map((c) => [Number(c.dataset.id), c]));
  const pins = pinnedCount();
  const avail = $('#titlebar').clientWidth - 140 - 6 - 36 - 16 - 30 - 32 - pins * 42;
  const narrow = tabs.length > pins && Math.min(TAB_MAX, avail / (tabs.length - pins)) < 64;
  const nextLive = (el) => { while (el && el.classList.contains('closing')) el = el.nextElementSibling; return el; };
  // Via le schede che non esistono più (quelle in chiusura si tolgono da sole).
  for (const [id, el] of existing) if (!tabs.some((t) => t.id === id)) el.remove();
  let slot = nextLive(box.firstElementChild); // elemento che occupa ora la posizione da riempire

  tabs.forEach((t) => {
    let el = existing.get(t.id);
    if (!el) {
      el = buildTabEl(t);
      if (t.isNew && document.body.dataset.ready) {
        el.classList.add('opening');
        requestAnimationFrame(() => requestAnimationFrame(() => el.classList.remove('opening')));
      }
    }
    t.isNew = false;
    el.classList.toggle('active', t.id === activeId);
    el.classList.toggle('narrow', narrow && !t.pinned);
    el.classList.toggle('pinned', !!t.pinned);
    el.classList.toggle('private', !!t.private);
    el.classList.toggle('asleep', isAsleep(t));
    el.classList.toggle('paired', inSplit(t.id));
    el.setAttribute('aria-selected', String(t.id === activeId));
    const iconEl = el.querySelector('.tab-icon');
    const iconKey = t.loading ? 'loading' : (t.favicon || (t.url === NEWTAB ? 'logo' : 'globe'));
    if (iconEl.dataset.key !== iconKey) {
      iconEl.dataset.key = iconKey;
      if (t.loading) iconEl.innerHTML = '<span class="spinner"></span>';
      else if (t.favicon) iconEl.innerHTML = favImg(t.favicon);
      else if (t.url === NEWTAB) iconEl.innerHTML = '<svg><use href="#logo"/></svg>';
      else iconEl.innerHTML = icon('globe');
    }
    const titleEl = el.querySelector('.tab-title');
    if (titleEl.textContent !== t.title) titleEl.textContent = t.title;
    const audio = el.querySelector('.tab-audio');
    audio.hidden = !(t.audible || t.muted);
    audio.classList.toggle('muted', t.muted);
    const audioKey = t.muted ? 'mute' : 'sound';
    if (audio.dataset.key !== audioKey) {
      audio.dataset.key = audioKey;
      audio.innerHTML = icon(audioKey);
      audio.title = t.muted ? 'Riattiva audio scheda' : 'Disattiva audio scheda';
    }
    // Inserisce/sposta solo se fuori posto, così non riparte nessuna animazione. Durante un
    // trascinamento l'ordine lo decide il mouse: spostare la scheda le farebbe perdere il mouse.
    if (slot === el) slot = nextLive(el.nextElementSibling);
    else if (!tabDrag) box.insertBefore(el, slot);
  });
}

// Trascinamento delle schede: la scheda segue il mouse, le altre scivolano al loro posto.
// Gli eventi si ascoltano sulla finestra: anche se la scheda perde il mouse (spostandola nel
// DOM o uscendo dalla barra) il rilascio arriva sempre e il trascinamento si chiude.
let tabDrag = null; // funzione che chiude il trascinamento in corso

function bindTabDrag(el, id) {
  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target.closest('.tab-close, .tab-audio')) return;
    tabDrag?.(); // un trascinamento rimasto a metà si chiude prima di iniziarne un altro
    activate(id);
    hideHoverCard(true);
    const box = $('#tabs');
    const startX = e.clientX;
    let base = startX;
    let dragging = false;
    const capture = () => { try { el.setPointerCapture(e.pointerId); } catch { /* evento sintetico */ } };
    capture();

    const settle = (node, ms) => {
      clearTimeout(node.settleTimer);
      node.settleTimer = setTimeout(() => { node.style.transition = ''; }, ms + 40);
    };
    const slide = (other, fromLeft) => {
      const dx = fromLeft - other.offsetLeft;
      other.style.transition = 'none';
      other.style.transform = `translateX(${dx}px)`;
      void other.offsetWidth;
      other.style.transition = 'transform 180ms cubic-bezier(.16,1,.3,1)';
      other.style.transform = '';
      settle(other, 180);
    };
    const clamp = (x) => Math.max(-el.offsetLeft + 4, Math.min(box.clientWidth - el.offsetLeft - el.offsetWidth - 4, x));

    const move = (ev) => {
      if (ev.pointerId !== e.pointerId) return;
      if (!(ev.buttons & 1)) { up(); return; } // pulsante già rilasciato fuori dalla finestra
      if (!dragging) {
        if (Math.abs(ev.clientX - startX) < 6) return;
        dragging = true;
        el.classList.add('dragging');
        document.body.classList.add('resizing'); // le pagine non rubano il mouse
      }
      const center = el.offsetLeft + clamp(ev.clientX - base) + el.offsetWidth / 2;
      const live = (n) => { while (n && n.classList.contains('closing')) n = n.nextElementSibling; return n; };
      const liveBack = (n) => { while (n && n.classList.contains('closing')) n = n.previousElementSibling; return n; };
      const next = live(el.nextElementSibling);
      const prev = liveBack(el.previousElementSibling);
      const samePin = (other) => !!other && other.classList.contains('pinned') === el.classList.contains('pinned');
      if (samePin(next) && center > next.offsetLeft + next.offsetWidth / 2) {
        const old = next.offsetLeft;
        box.insertBefore(next, el);
        base += next.offsetWidth;
        slide(next, old);
        moveTabInArray(id, 1);
      } else if (samePin(prev) && center < prev.offsetLeft + prev.offsetWidth / 2) {
        const old = prev.offsetLeft;
        box.insertBefore(prev, el.nextSibling); // si sposta l'altra scheda, non quella trascinata
        base -= prev.offsetWidth;
        slide(prev, old);
        moveTabInArray(id, -1);
      }
      el.style.transform = `translateX(${clamp(ev.clientX - base)}px)`;
    };

    const up = () => {
      window.removeEventListener('pointermove', move, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      if (tabDrag === up) tabDrag = null;
      try { el.releasePointerCapture(e.pointerId); } catch { /* già rilasciato */ }
      document.body.classList.remove('resizing');
      if (!dragging) return;
      el.classList.remove('dragging');
      el.style.transition = 'transform 200ms cubic-bezier(.16,1,.3,1)';
      el.style.transform = '';
      settle(el, 200);
      renderTabs();
      saveSession();
    };
    tabDrag = up;
    window.addEventListener('pointermove', move, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
  });
}

function moveTabInArray(id, delta) {
  const i = tabs.findIndex((t) => t.id === id);
  const j = i + delta;
  if (i < 0 || j < 0 || j >= tabs.length) return;
  [tabs[i], tabs[j]] = [tabs[j], tabs[i]];
}

// Anteprima della scheda al passaggio del mouse
let hoverTimer = null;
let hoverHideTimer = null;
function scheduleHoverCard(id, el) {
  clearTimeout(hoverTimer);
  clearTimeout(hoverHideTimer);
  const card = $('#hovercard');
  const show = () => {
    const t = tabs.find((x) => x.id === id);
    if (!t || el.classList.contains('dragging')) return;
    card.querySelector('.hc-title').textContent = t.title;
    card.querySelector('.hc-host').textContent = t.url === NEWTAB ? 'Neonix' : `${hostOf(t.url) || t.url}${isAsleep(t) ? ', in pausa' : ''}`;
    const r = el.getBoundingClientRect();
    card.style.left = `${Math.max(8, Math.min(window.innerWidth - 268, r.left))}px`;
    card.classList.add('show');
  };
  if (card.classList.contains('show')) show(); else hoverTimer = setTimeout(show, 550);
}
function hideHoverCard(now = false) {
  clearTimeout(hoverTimer);
  clearTimeout(hoverHideTimer);
  const card = $('#hovercard');
  if (now) { card.classList.remove('show'); return; }
  hoverHideTimer = setTimeout(() => card.classList.remove('show'), 120);
}

// Menu del tasto destro sulle schede
function openTabMenu(id, x, y) {
  hideHoverCard(true);
  const t = tabs.find((v) => v.id === id);
  if (!t) return;
  const idx = tabs.indexOf(t);
  const menu = $('#tab-menu');
  menu.dataset.tab = id;
  menu.innerHTML = [
    menuItem('plus', 'Nuova scheda a destra', { act: 'tab-new-right' }),
    SEP,
    menuItem('reload', 'Ricarica', { act: 'tab-reload', kbd: 'Ctrl+R', disabled: !t.webview }),
    menuItem('copy', 'Duplica', { act: 'tab-duplicate', disabled: t.url === NEWTAB }),
    menuItem(t.muted ? 'sound' : 'mute', t.muted ? 'Riattiva audio scheda' : 'Disattiva audio scheda', { act: 'tab-mute', disabled: !t.webview }),
    menuItem('pin', t.pinned ? 'Non fissare più' : 'Fissa a sinistra', { act: 'tab-pin' }),
    SEP,
    menuItem('split', inSplit(id) ? 'Chiudi schermo diviso' : 'Affianca alla scheda attiva', { act: 'tab-split', disabled: !inSplit(id) && (id === activeId || t.url === NEWTAB || activeTab()?.url === NEWTAB) }),
    menuItem('moon', 'Metti in pausa', { act: 'tab-sleep', disabled: !t.webview || isVisibleTab(id) }),
    menuItem('bolt', neverSleeps(t) ? 'Consenti la pausa a questo sito' : 'Tieni sempre attivo questo sito', { act: 'tab-never', disabled: !hostOf(t.url) }),
    SEP,
    menuItem('close', 'Chiudi', { act: 'tab-close', kbd: 'Ctrl+W' }),
    menuItem('tab', 'Chiudi le altre schede', { act: 'tab-close-others', disabled: tabs.length < 2 }),
    menuItem('fwd', 'Chiudi le schede a destra', { act: 'tab-close-right', disabled: idx === tabs.length - 1 }),
    SEP,
    menuItem('restore', 'Riapri scheda chiusa', { act: 'reopen-tab', kbd: 'Ctrl+Maiusc+T', disabled: !closedStack.length }),
  ].join('');
  openPop(menu, { x, y, align: 'left' });
}

function runTabMenu(act, id) {
  const t = tabs.find((v) => v.id === id);
  if (!t) return;
  switch (act) {
    case 'tab-new-right': activate(id); createTab(NEWTAB, { afterActive: true }); break;
    case 'tab-reload': t.webview?.reload(); break;
    case 'tab-duplicate': activate(id); duplicateTab(id); break;
    case 'tab-mute': toggleMute(id); break;
    case 'tab-pin': togglePin(id); break;
    case 'tab-split': if (inSplit(id)) endSplit(); else startSplit(id); break;
    case 'tab-sleep': sleepTab(t, true); break;
    case 'tab-never': {
      const h = hostOf(t.url);
      const list = settings.sleepSkip || [];
      const off = neverSleeps(t);
      saveSetting({ sleepSkip: off ? list.filter((x) => h !== x && !h.endsWith(`.${x}`)) : [...list, h] });
      toast(off ? `${h} può andare in pausa` : `${h} resterà sempre attivo`);
      break;
    }
    case 'tab-close': closeTab(id); break;
    case 'tab-close-others': closeOtherTabs(id); break;
    case 'tab-close-right': closeOtherTabs(id, true); break;
    default: runShortcut(act);
  }
}

let sessionTimer;
function saveSession() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    const list = tabs.filter((t) => t.url !== NEWTAB && !t.private)
      .map((t) => ({ url: t.url, title: t.title, favicon: t.favicon, pinned: t.pinned, active: t.id === activeId }));
    api.session.save(list);
  }, 500);
}

// ------------------------------------------------------------------ barra strumenti

function prettyUrl(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol)) return esc(url);
    const rest = (u.pathname === '/' ? '' : u.pathname) + u.search + u.hash;
    return `<span class="host">${esc(u.host)}</span>${esc(rest)}`;
  } catch { return esc(url); }
}

function updateAddress() {
  const t = activeTab();
  const input = $('#address');
  const box = $('#omnibox');
  const url = t && t.url !== NEWTAB ? t.url : '';
  if (document.activeElement !== input) input.value = displayUrl(url);
  $('#address-pretty').innerHTML = url ? prettyUrl(url) : '';
  box.classList.toggle('pretty', !!url);

  const chip = $('#site-chip');
  const secure = url.startsWith('https://');
  const insecure = url.startsWith('http://');
  chip.className = secure ? 'secure' : insecure ? 'insecure' : '';
  chip.innerHTML = !url ? icon('search') : secure ? icon('lock') : insecure ? `${icon('info')}<span class="chip-text">Non sicuro</span>` : icon('info');
  chip.title = secure ? 'La connessione è sicura' : insecure ? 'La connessione a questo sito non è sicura' : 'Informazioni';
}

function updateNav() {
  const t = activeTab();
  const wv = t?.webview;
  let back = false; let fwd = false;
  try { back = !!wv && wv.canGoBack(); fwd = !!wv && wv.canGoForward(); } catch { /* non pronta */ }
  $('#btn-back').disabled = !back && !(t && t.url !== NEWTAB);
  $('#btn-fwd').disabled = !fwd;
  const reload = $('#btn-reload');
  reload.classList.toggle('loading', !!t?.loading);
  reload.title = t?.loading ? 'Interrompi caricamento' : 'Ricarica (F5)';
}

// Il pulsante "video in finestrella" compare solo quando nella pagina c'è un video o un audio.
function updatePip() { $('#btn-pip').hidden = !activeTab()?.media; }

function updateProgress() {
  const p = $('#progress');
  const t = activeTab();
  if (t?.loading) {
    if (!p.classList.contains('loading')) { p.classList.remove('done'); void p.offsetWidth; p.classList.add('loading'); }
  } else if (p.classList.contains('loading')) {
    p.classList.remove('loading'); p.classList.add('done');
  }
}

function updateErrorPage() {
  const t = activeTab();
  const ep = $('#errorpage');
  if (!t?.error) { ep.hidden = true; return; }
  ep.hidden = false;
  const host = hostOf(t.error.url || t.url) || t.error.url || t.url;
  // -20 = ERR_BLOCKED_BY_CLIENT: pagina di pubblicità, popup o truffe fermata dallo scudo.
  const blocked = t.error.code === -20;
  ep.classList.toggle('blocked', blocked);
  $('#err-title').textContent = blocked ? 'Pagina bloccata da Neonix' : 'Impossibile raggiungere il sito';
  $('#err-code').textContent = blocked ? host : (t.error.desc || 'ERR_FAILED');
  $('#err-desc').textContent = blocked
    ? 'Questo sito serve pubblicità invadenti, popup o truffe: Neonix l\'ha fermato prima che si aprisse.'
    : `${host} non risponde o l'indirizzo non è corretto. Controlla la connessione e riprova.`;
  $('#err-retry').hidden = blocked;
  $('#err-back').hidden = !blocked;
  $('#err-allow').hidden = !blocked;
}

let statusTimer;
function showStatus(url) {
  const el = $('#status-bubble');
  clearTimeout(statusTimer);
  if (!url) { statusTimer = setTimeout(() => el.classList.remove('show'), 150); return; }
  el.textContent = url.replace(/^https?:\/\/(www\.)?/, '');
  el.classList.add('show');
}

function updateStar() {
  const t = activeTab();
  const on = !!t && bookmarks.some((b) => b.url === t.url);
  const star = $('#btn-star');
  star.classList.toggle('on', on);
  star.hidden = !t || t.url === NEWTAB;
  star.title = on ? 'Modifica preferito (rimuovi)' : 'Aggiungi ai preferiti (Ctrl+D)';
}

async function toggleBookmark() {
  const t = activeTab();
  if (!t || t.url === NEWTAB) return;
  const was = bookmarks.some((b) => b.url === t.url);
  bookmarks = await api.bookmarks.toggle({ url: t.url, title: t.title, favicon: t.favicon });
  updateStar();
  renderBookmarksBar();
  replay($('#btn-star'), 'pop');
  toast(was ? 'Rimosso dai preferiti' : 'Aggiunto ai preferiti');
}

function renderBookmarksBar() {
  const bar = $('#bookmarks-bar');
  document.body.classList.toggle('no-bbar', !settings.showBookmarksBar);
  if (!bookmarks.length) {
    bar.innerHTML = '<span class="bm-hint">Per accedere rapidamente, aggiungi qui i preferiti con ★ o Ctrl+D</span>';
    return;
  }
  bar.innerHTML = bookmarks.map((b, i) => `<button class="bm-chip" data-i="${i}" title="${esc(b.title)}\n${esc(b.url)}">${favImg(b.favicon)}<span>${esc(b.title)}</span></button>`).join('');
  bar.querySelectorAll('.bm-chip').forEach((el) => {
    const b = bookmarks[Number(el.dataset.i)];
    el.addEventListener('click', (e) => (e.ctrlKey ? createTab(b.url, { background: true, afterActive: true }) : navigate(b.url)));
    el.addEventListener('auxclick', (e) => { if (e.button === 1) createTab(b.url, { background: true, afterActive: true }); });
  });
}

// ------------------------------------------------------------------ suggerimenti di ricerca
// Valgono sia per la barra degli indirizzi sia per la casella della Nuova scheda.
// Mentre scrivi: ricerche già fatte, previsioni del motore di ricerca, preferiti e cronologia.
// Se hai già visitato un sito o fatto una ricerca che inizia così, il resto viene proposto
// direttamente nella casella (selezionato): Invio lo accetta, continuare a scrivere lo sostituisce.

let suggItems = [];
let suggSel = -1;
let suggToken = 0;
let suggInput = null; // casella che sta mostrando i suggerimenti
let suggTyped = ''; // testo scritto davvero, senza il completamento proposto
let remoteTimer = 0;

const suggBox = (input) => (input.id === 'nt-input' ? $('#nt-sugg') : $('#suggestions'));
const suggWrap = (input) => (input.id === 'nt-input' ? $('#nt-search') : $('#omnibox'));
const SEARCH_PAGE = /^https:\/\/(www\.)?(google\.[a-z.]+\/search|bing\.com\/search|duckduckgo\.com\/\?|search\.brave\.com\/search|ecosia\.org\/search)[?&]?.*\bq=/;
const searchUrl = (text) => engine().url + encodeURIComponent(text);
const bareUrl = (url) => url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/$/, '');

// Completamento in linea: prima i siti visitati (indirizzo), poi le ricerche già fatte.
function inlineCompletion(q, hist, past) {
  const ql = q.toLowerCase();
  if (ql.length < 2 || /\s/.test(ql) && !past.length) return null;
  if (!/\s/.test(ql)) {
    for (const u of [...bookmarks.map((b) => b.url), ...hist.map((h) => h.url)]) {
      const host = hostOf(u).replace(/^www\./, '');
      if (host.startsWith(ql) && host !== ql) return { text: host, url: `https://${host}`, kind: 'go' };
    }
  }
  const p = past.find((s) => s.toLowerCase().startsWith(ql) && s.length > q.length);
  return p ? { text: p, url: searchUrl(p), kind: 'past' } : null;
}

async function updateSuggestions(e) {
  const input = e?.target instanceof HTMLInputElement ? e.target : suggInput || $('#address');
  suggInput = input;
  // Se c'è un completamento selezionato, il testo scritto è quello prima della selezione.
  const typed = input.selectionStart < input.value.length && input.selectionEnd === input.value.length
    ? input.value.slice(0, input.selectionStart) : input.value;
  suggTyped = typed;
  const q = typed.trim();
  const token = ++suggToken;
  clearTimeout(remoteTimer);
  const [hist, sug] = await Promise.all([q ? api.history.get(q, 60) : [], api.search.suggest(q, settings.searchEngine, false)]);
  if (token !== suggToken) return;
  if (!q && !sug.past.length) { closeSuggestions(); return; }

  // Proposta in linea solo mentre si aggiungono caratteri (non cancellando) e con il cursore in fondo.
  const adding = e?.inputType?.startsWith('insert') && input.selectionStart === input.value.length;
  const inline = adding ? inlineCompletion(q, hist, sug.past) : null;
  if (inline && typed.trimStart() === q) {
    input.value = typed + inline.text.slice(q.length);
    input.setSelectionRange(typed.length, input.value.length);
  }
  const ctx = { q, hist, past: sug.past, remote: [], inline };
  drawSuggestions(input, ctx);
  // Le previsioni arrivano da internet: si chiedono solo dopo una breve pausa nella scrittura.
  if (q && settings.searchSuggest !== false && !/^@/.test(q)) {
    remoteTimer = setTimeout(async () => {
      const r = await api.search.suggest(q, settings.searchEngine, true);
      if (token !== suggToken || !r.remote.length) return;
      ctx.remote = r.remote;
      drawSuggestions(input, ctx, true);
    }, 120);
  }
}

function drawSuggestions(input, { q, hist, past, remote, inline }, keepSel = false) {
  const ql = q.toLowerCase();
  const items = [];
  const seen = new Set();
  const push = (it) => { const k = it.dedupe || it.url; if (seen.has(k)) return; seen.add(k); items.push(it); };
  const searchItem = (kind, text) => ({ kind, url: searchUrl(text), title: text, dedupe: `s:${text.toLowerCase()}` });

  if (!q) {
    // Casella vuota: le ultime ricerche.
    for (const p of past) push({ ...searchItem('past', p), sub: 'Ricerca recente' });
  } else if (/^@\w*$/.test(q)) {
    // "@" da sola elenca i siti in cui si può cercare direttamente.
    for (const [k, [name]] of Object.entries(SITE_SEARCH)) if (`@${k}`.startsWith(ql)) items.push({ kind: 'search', fill: `@${k} `, title: `@${k}`, sub: `Cerca su ${name}` });
  } else {
    if (inline) push({ ...inline, title: inline.text, sub: inline.kind === 'go' ? 'Vai al sito' : 'Già cercato', dedupe: inline.kind === 'go' ? inline.url : `s:${inline.text.toLowerCase()}` });
    const direct = toUrl(q);
    const site = siteSearch(q);
    const isSearch = !!site || direct.startsWith(engine().url);
    push({ typed: true, kind: isSearch ? 'search' : 'go', url: direct, title: site ? site.text : q, sub: site ? `Cerca su ${site.name}` : isSearch ? `Cerca con ${engine().name}` : 'Vai al sito', dedupe: isSearch && !site ? `s:${ql}` : direct });
    for (const p of past) push({ ...searchItem('past', p), sub: 'Già cercato' });
    // Spazio per i siti: le previsioni non ne prendono più di 5.
    for (const r of remote.slice(0, 5)) if (r.toLowerCase() !== ql) push(searchItem('predict', r));
    for (const b of bookmarks) {
      if (items.length >= 10) break;
      if (b.url.toLowerCase().includes(ql) || b.title.toLowerCase().includes(ql)) push({ kind: 'bookmark', url: b.url, title: b.title, sub: bareUrl(b.url), favicon: b.favicon });
    }
    for (const h of hist) {
      if (items.length >= 10) break;
      if (SEARCH_PAGE.test(h.url)) continue; // le ricerche sono già tra quelle fatte
      push({ kind: 'history', url: h.url, title: h.title || h.url, sub: bareUrl(h.url), favicon: h.favicon });
    }
  }
  if (!items.length) { closeSuggestions(); return; }

  const prevUrl = keepSel && suggSel > 0 ? suggItems[suggSel]?.url : null;
  suggItems = items;
  suggSel = prevUrl ? Math.max(0, items.findIndex((it) => it.url === prevUrl)) : q ? 0 : -1;
  const ico = { search: 'search', predict: 'search', past: 'history', bookmark: 'star', go: 'globe', history: 'globe' };
  // Nelle previsioni la parte che non hai ancora scritto è in evidenza.
  const label = (it) => (it.kind === 'predict' && it.title.toLowerCase().startsWith(ql)
    ? `${esc(it.title.slice(0, q.length))}<b>${esc(it.title.slice(q.length))}</b>` : esc(it.title));
  const box = suggBox(input);
  box.innerHTML = items.map((it, i) => `
    <div class="sugg ${it.kind}${i === suggSel ? ' sel' : ''}" data-i="${i}" role="option">
      ${it.kind === 'history' && it.favicon ? `<img src="${esc(it.favicon)}" alt="">` : icon(ico[it.kind])}
      <span class="s-title">${label(it)}</span>${it.sub ? `<span class="s-url">${esc(it.sub)}</span>` : ''}
      ${it.kind === 'past' ? `<button class="s-del" tabindex="-1" title="Rimuovi dalle ricerche fatte">${icon('close')}</button>` : ''}
    </div>`).join('');
  box.querySelectorAll('img').forEach((img) => img.addEventListener('error', () => img.replaceWith(htmlToEl(icon('globe'))), { once: true }));
  suggWrap(input).classList.add('expanded');
}

const htmlToEl = (html) => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstChild; };

function bindSuggestBox(input) {
  const box = suggBox(input);
  box.addEventListener('mousedown', (e) => {
    const row = e.target.closest('.sugg');
    if (!row) return;
    e.preventDefault(); // la casella non perde il cursore
    const it = suggItems[Number(row.dataset.i)];
    if (e.target.closest('.s-del')) { forgetSearch(input, it); return; }
    if (it.fill) { input.value = it.fill; updateSuggestions({ target: input }); return; }
    openSuggestion(input, it.url, e.button === 1);
  });
  box.addEventListener('mousemove', (e) => {
    const i = Number(e.target.closest('.sugg')?.dataset.i ?? -1);
    if (i >= 0 && i !== suggSel) { suggSel = i; markSugg(); }
  });
  input.addEventListener('input', updateSuggestions);
  // Clic nella casella vuota: compaiono le ricerche recenti.
  input.addEventListener('pointerup', () => { if (!input.value) updateSuggestions({ target: input }); });
}

function forgetSearch(input, it) {
  api.search.forget(it.title);
  input.value = suggTyped;
  toast('Ricerca rimossa');
  updateSuggestions({ target: input });
}

// Tasti comuni alle due caselle. Restituisce true se il tasto è stato gestito.
function suggestKey(e, input) {
  const open = suggWrap(input).classList.contains('expanded');
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!open) { updateSuggestions({ target: input }); return true; }
    moveSugg(e.key === 'ArrowDown' ? 1 : -1);
    return true;
  }
  if ((e.key === 'Tab' || e.key === 'ArrowRight' || e.key === 'End') && input.selectionEnd === input.value.length && input.selectionStart < input.value.length) {
    // Accetta il completamento proposto.
    e.preventDefault();
    input.setSelectionRange(input.value.length, input.value.length);
    updateSuggestions({ target: input });
    return true;
  }
  if (e.key === 'Delete' && e.shiftKey && open && suggItems[suggSel]?.kind === 'past') {
    e.preventDefault();
    forgetSearch(input, suggItems[suggSel]);
    return true;
  }
  if (e.key === 'Enter') {
    e.preventDefault();
    const it = suggItems[suggSel];
    if (it?.fill) { input.value = it.fill; updateSuggestions({ target: input }); return true; }
    openSuggestion(input, it && open ? it.url : input.value, e.altKey);
    return true;
  }
  return false;
}

function openSuggestion(input, target, newTab) {
  if (!String(target || '').trim()) return;
  closeSuggestions();
  if (input.id === 'nt-input') input.value = '';
  if (newTab) createTab(toUrl(target), { afterActive: true, private: !!activeTab()?.private }); else navigate(target);
  input.blur();
}

function closeSuggestions() {
  clearTimeout(remoteTimer);
  suggToken++;
  $('#omnibox').classList.remove('expanded');
  $('#nt-search').classList.remove('expanded');
  suggItems = [];
  suggSel = -1;
}
function markSugg() {
  if (!suggInput) return;
  suggBox(suggInput).querySelectorAll('.sugg').forEach((el, i) => el.classList.toggle('sel', i === suggSel));
}
// Muovendosi con le frecce, nella casella compare il testo della riga scelta (come in Chrome).
function moveSugg(d) {
  if (!suggItems.length) return;
  suggSel = (suggSel + d + suggItems.length + 1) % (suggItems.length + 1);
  if (suggSel === suggItems.length) suggSel = -1; // oltre l'ultima: torna al testo scritto
  markSugg();
  const it = suggItems[suggSel];
  const input = suggInput;
  input.value = !it || it.typed ? suggTyped : it.fill || (['search', 'past', 'predict'].includes(it.kind) ? it.title : it.kind === 'go' ? it.title : it.url);
  input.setSelectionRange(input.value.length, input.value.length);
}

// ------------------------------------------------------------------ scudo adblock

function updateShield() {
  const t = activeTab();
  const btn = $('#btn-shield');
  const siteOff = !!t && isWhitelisted(t.url);
  const on = shield.enabled && !siteOff;
  btn.classList.toggle('on', on);
  btn.classList.toggle('site-off', shield.enabled && siteOff);
  btn.querySelector('use').setAttribute('href', on ? '#i-shield' : '#i-shield-off');
  const count = t && t.url !== NEWTAB ? t.blocked : 0;
  const badge = $('#shield-count');
  badge.textContent = count > 99 ? '99+' : String(count);
  badge.classList.toggle('has', on && count > 0);
  btn.title = !shield.enabled ? 'Blocco pubblicità disattivato' : siteOff ? 'Blocco disattivato su questo sito' : `Blocco pubblicità attivo — ${count} bloccati in questa pagina`;
  $('#nt-blocked').textContent = fmtNum(shield.total);
  if (isOpen($('#shield-pop'))) renderShieldPop();
  if (isOpen($('#site-pop'))) renderSitePop();
}

function renderShieldPop() {
  const t = activeTab();
  const pop = $('#shield-pop');
  const host = t ? hostOf(t.url) : '';
  const siteOff = isWhitelisted(t?.url || '');
  pop.classList.toggle('off', !shield.enabled || siteOff);
  pop.querySelector('.sp-icon use').setAttribute('href', !shield.enabled || siteOff ? '#i-shield-off' : '#i-shield');
  $('#sp-global').checked = shield.enabled;
  $('#sp-sub').textContent = !shield.enabled ? 'Disattivato ovunque' : !shield.ready ? 'Caricamento liste filtri…' : siteOff ? `In pausa su ${host}` : 'Attivo — pubblicità e tracker bloccati';
  $('#sp-page').textContent = fmtNum(t && !siteOff && shield.enabled ? t.blocked : 0);
  $('#sp-total').textContent = fmtNum(shield.total);
  $('#sp-host').textContent = host || 'Nessun sito aperto';
  $('#sp-site').checked = !siteOff;
  $('#sp-site-row').classList.toggle('disabled', !host || !shield.enabled);
  $('#sp-lists').textContent = shield.listsDate ? `Liste del ${new Date(shield.listsDate).toLocaleDateString('it-IT')}` : (shield.ready ? 'Liste caricate' : 'Scaricamento liste…');
}

function toggleShieldPop() {
  const pop = $('#shield-pop');
  if (isOpen(pop)) { pop.classList.remove('open'); return; }
  renderShieldPop();
  openPop(pop, { anchor: $('#btn-shield') });
}

// Popover "informazioni sul sito" (clic sul lucchetto)
function renderSitePop() {
  const t = activeTab();
  const pop = $('#site-pop');
  const url = t && t.url !== NEWTAB ? t.url : '';
  const host = hostOf(url);
  const secure = url.startsWith('https://');
  const siteOff = isWhitelisted(url);
  pop.innerHTML = `
    <div class="si-head">${t?.favicon ? favImg(t.favicon) : icon('globe')}<div class="si-host">${esc(host || url)}</div></div>
    <div class="si-row ${secure ? 'ok' : 'warn'}">${icon(secure ? 'lock' : 'info')}
      <div class="si-text"><div>${secure ? 'La connessione è sicura' : 'La connessione non è sicura'}</div>
      <div class="si-sub">${secure ? 'I dati che invii sono protetti (HTTPS).' : 'Evita di inserire password o dati personali.'}</div></div></div>
    <div class="si-row">${icon(siteOff || !shield.enabled ? 'shield-off' : 'shield')}
      <div class="si-text"><div>Blocca pubblicità su questo sito</div>
      <div class="si-sub">${!shield.enabled ? 'Scudo disattivato ovunque' : siteOff ? 'In pausa su questo sito' : `${fmtNum(t?.blocked || 0)} bloccati in questa pagina`}</div></div>
      <label class="switch"><input type="checkbox" id="si-shield" ${!siteOff ? 'checked' : ''} ${!shield.enabled || !host ? 'disabled' : ''}><span></span></label></div>
    <div class="msep"></div>
    ${menuItem('copy', 'Copia link', { act: 'copy-link' })}`;
  pop.querySelector('#si-shield')?.addEventListener('change', (e) => setSiteShield(host, e.target.checked));
  pop.querySelector('[data-act="copy-link"]').addEventListener('click', () => {
    navigator.clipboard.writeText(url).then(() => toast('Link copiato')).catch(() => toast('Impossibile copiare'));
    pop.classList.remove('open');
  });
}

function toggleSitePop() {
  const pop = $('#site-pop');
  const t = activeTab();
  if (isOpen(pop)) { pop.classList.remove('open'); return; }
  if (!t || t.url === NEWTAB) { $('#address').focus(); return; }
  renderSitePop();
  openPop(pop, { anchor: $('#site-chip'), align: 'left' });
}

async function setSiteShield(host, blocked) {
  if (!host) return;
  shield = await api.adblock.setSite(host, blocked);
  updateShield();
  toast(blocked ? `Blocco riattivato su ${host}` : `Pubblicità consentite su ${host}`);
  reloadActive();
}

function reloadActive() {
  const t = activeTab();
  if (t?.webview) { t.blocked = 0; t.webview.reload(); }
}

// ------------------------------------------------------------------ menu principale ⋮

function zoomPct(t = activeTab()) { return Math.round(1.2 ** (t?.zoom || 0) * 100); }

function renderAppMenu() {
  const t = activeTab();
  const ready = updateState.status === 'ready';
  const hasPage = !!t?.webview;
  $('#app-menu').innerHTML = [
    ready ? menuItem('update', `Aggiorna Neonix ${updateState.version}`, { act: 'install-update', kbd: 'Riavvia', cls: 'accent' }) + SEP : '',
    menuItem('tab', 'Nuova scheda', { act: 'new-tab', kbd: 'Ctrl+T' }),
    menuItem('mask', 'Nuova scheda privata', { act: 'private-tab', kbd: 'Ctrl+Maiusc+N' }),
    menuItem('restore', 'Riapri scheda chiusa', { act: 'reopen-tab', kbd: 'Ctrl+Maiusc+T', disabled: !closedStack.length }),
    menuItem('bolt', 'Comandi rapidi', { act: 'palette', kbd: 'Ctrl+Spazio' }),
    SEP,
    menuItem('game', 'Modalità gioco', { act: 'game-mode', kbd: gameMode ? 'Attiva' : 'Spenta', cls: gameMode ? 'accent' : '' }),
    menuItem('gauge', 'Prestazioni', { act: 'performance', kbd: 'Ctrl+Maiusc+E' }),
    menuItem('split', inSplit(activeId) ? 'Chiudi schermo diviso' : 'Dividi lo schermo', { act: 'split', disabled: !hasPage }),
    menuItem('pip', 'Video in finestrella', { act: 'pip', kbd: 'Ctrl+Maiusc+P', disabled: !hasPage }),
    menuItem('camera', 'Schermata della pagina', { act: 'screenshot', kbd: 'Ctrl+Maiusc+S', disabled: !hasPage }),
    SEP,
    menuItem('history', 'Cronologia', { act: 'history', kbd: 'Ctrl+H' }),
    menuItem('download', 'Download', { act: 'downloads', kbd: 'Ctrl+J' }),
    menuItem('star', 'Preferiti', { act: 'bookmarks', kbd: 'Ctrl+B' }),
    SEP,
    `<div class="mzoom"><span>${icon('search')}Zoom</span>
      <button class="icon-btn" data-act="zoom-out" title="Riduci (Ctrl+-)" ${hasPage ? '' : 'disabled'}>${icon('minus')}</button>
      <span class="zoom-val">${zoomPct(t)}%</span>
      <button class="icon-btn" data-act="zoom-in" title="Ingrandisci (Ctrl++)" ${hasPage ? '' : 'disabled'}>${icon('plus')}</button>
      <span class="tool-sep"></span>
      <button class="icon-btn" data-act="fullscreen" title="Schermo intero (F11)">${icon('expand')}</button></div>`,
    SEP,
    menuItem('search', 'Trova nella pagina…', { act: 'find', kbd: 'Ctrl+F', disabled: !hasPage }),
    menuItem('code', 'Strumenti per sviluppatori', { act: 'devtools', kbd: 'F12', disabled: !hasPage }),
    SEP,
    menuItem(shield.enabled ? 'shield' : 'shield-off', 'Scudo anti‑pubblicità', { act: 'shield', kbd: shield.enabled ? 'Attivo' : 'Spento' }),
    menuItem('close', 'Blocca elemento nella pagina', { act: 'pick-element', disabled: !hasPage }),
    menuItem('gear', 'Opzioni', { act: 'settings' }),
  ].join('');
}

function toggleAppMenu() {
  const menu = $('#app-menu');
  if (isOpen(menu)) { menu.classList.remove('open'); return; }
  renderAppMenu();
  openPop(menu, { anchor: $('#btn-menu') });
}

// ------------------------------------------------------------------ nuova scheda

// Personalizzazione (salvata in settings.newtab), come la pagina Nuova scheda di Chrome.
const NT_MAX_SHORTCUTS = 10;
const NT_COLORS = ['#0a0f19', '#101a2b', '#1a1026', '#0f1f1a', '#2a1212', '#1f1f1f'];
const NT_DEFAULTS = {
  mode: 'custom', // 'custom' = le mie scorciatoie, 'top' = siti più visitati
  hidden: [], // siti nascosti dai "più visitati"
  show: { shortcuts: true, logo: true, clock: true, stats: true },
  bg: 'neonix', // 'neonix' | 'color' | 'image'
  bgColor: '#101a2b',
  glow: true,
};

function ntCfg() {
  const c = settings.newtab || {};
  const shortcuts = Array.isArray(c.shortcuts) ? c.shortcuts
    : (bookmarks.length ? bookmarks.slice(0, 8).map((b) => ({ title: b.title, url: b.url })) : DEFAULT_TILES);
  return { ...NT_DEFAULTS, ...c, shortcuts, show: { ...NT_DEFAULTS.show, ...(c.show || {}) }, hidden: c.hidden || [] };
}

async function saveNt(patch) {
  settings = await api.settings.set({ newtab: { ...ntCfg(), ...patch } });
  if (activeTab()?.url === NEWTAB) renderNewTab();
}

// Icone vere dei siti: prima quella vista visitando il sito (cronologia/preferiti), poi
// l'icona ad alta risoluzione del sito e infine la sua favicon. Vengono chieste al sito
// stesso, senza servizi di terzi.
const faviconByHost = new Map();
async function refreshFaviconMap() {
  try {
    const hist = await api.history.get('', 1500);
    for (const h of [...hist].reverse()) if (h.favicon) faviconByHost.set(hostOf(h.url), h.favicon);
  } catch { /* nessuna cronologia */ }
  for (const b of bookmarks) if (b.favicon) faviconByHost.set(hostOf(b.url), b.favicon);
}
// Ordine: icona grande standard, icona più grande dichiarata dal sito ("resolve:", letta
// dal processo principale), icona vista visitando il sito, favicon classica.
function iconCandidates(url) {
  try {
    const u = new URL(url);
    return [`${u.origin}/apple-touch-icon.png`, `resolve:${u.origin}`, faviconByHost.get(hostOf(url)), `${u.origin}/favicon.ico`].filter(Boolean);
  } catch { return []; }
}
async function nextIcon(img) {
  const alts = (img.dataset.alt || '').split('|').filter(Boolean);
  while (alts.length) {
    const next = alts.shift();
    img.dataset.alt = alts.join('|');
    if (!next.startsWith('resolve:')) { img.src = next; return; }
    const found = await api.newtab.icon(next.slice(8)).catch(() => null);
    if (found) { img.src = found; return; }
  }
  // Finite le alternative: meglio un'icona piccola trovata prima che nessuna icona.
  if (img.dataset.fallback && !img.dataset.final) { img.dataset.final = '1'; img.src = img.dataset.fallback; return; }
  const span = document.createElement('span');
  span.className = 't-letter';
  span.textContent = img.dataset.letter || '?';
  img.replaceWith(span);
}
// Se un'icona non si carica si prova la successiva; finite le alternative resta l'iniziale.
document.addEventListener('error', (e) => {
  const img = e.target;
  if (img instanceof HTMLImageElement && img.classList.contains('t-img')) nextIcon(img);
}, true);
// Icone vuote o troppo piccole (sgranate): si prova un'alternativa migliore, tenendo questa di riserva.
document.addEventListener('load', (e) => {
  const img = e.target;
  if (!(img instanceof HTMLImageElement) || !img.classList.contains('t-img') || img.dataset.final) return;
  if (img.naturalWidth < 8) { nextIcon(img); return; }
  if (img.naturalWidth < 32 && img.dataset.alt) { img.dataset.fallback = img.src; nextIcon(img); }
}, true);

async function topSites(cfg) {
  const hist = await api.history.get('', 3000);
  const byHost = new Map();
  for (const h of hist) {
    const host = hostOf(h.url);
    if (!host || cfg.hidden.includes(host) || /(^|\.)google\.[a-z.]+$/.test(host) && /\/search/.test(h.url)) continue;
    const cur = byHost.get(host) || { host, count: 0, title: '', url: '' };
    cur.count += 1;
    if (!cur.url) { cur.url = new URL(h.url).origin; cur.title = (h.title || host).split(/ [-–|·] /)[0].slice(0, 40); }
    byHost.set(host, cur);
  }
  const list = [...byHost.values()].sort((a, b) => b.count - a.count).map((x) => ({ title: x.title || x.host, url: x.url }));
  return list.length ? list : DEFAULT_TILES;
}

let ntBgCache; // immagine di sfondo personale (data URL), letta una volta sola
let ntRenderSeq = 0;

async function renderNewTab() {
  const seq = ++ntRenderSeq;
  const cfg = ntCfg();
  const nt = $('#newtab');
  $('#nt-engine').textContent = engine().name;
  $('#nt-input').placeholder = `Cerca con ${engine().name} o digita un URL`;
  nt.classList.toggle('no-logo', !cfg.show.logo);
  nt.classList.toggle('no-clock', !cfg.show.clock);
  nt.classList.toggle('no-stats', !cfg.show.stats);
  nt.classList.toggle('no-glow', !cfg.glow);
  nt.dataset.bg = cfg.bg;
  nt.style.setProperty('--nt-color', cfg.bgColor);
  if (cfg.bg === 'image' && ntBgCache === undefined) ntBgCache = await api.newtab.getBg();
  $('#nt-photo').style.backgroundImage = cfg.bg === 'image' && ntBgCache ? `url("${ntBgCache}")` : '';
  $('#nt-blocked').textContent = fmtNum(shield.total);
  nt.classList.toggle('private', !!activeTab()?.private);
  updateClock();
  updateNtStats();

  const box = $('#nt-tiles');
  box.hidden = !cfg.show.shortcuts;
  if (!cfg.show.shortcuts) return;
  if (!faviconByHost.size) await refreshFaviconMap();
  const list = (cfg.mode === 'top' ? await topSites(cfg) : cfg.shortcuts).slice(0, NT_MAX_SHORTCUTS);
  if (seq !== ntRenderSeq) return; // nel frattempo è partito un rendering più recente
  const tiles = list.map((sc, i) => {
    const letter = esc((sc.title || hostOf(sc.url) || '?').trim()[0]?.toUpperCase() || '?');
    const [first, ...alts] = iconCandidates(sc.url);
    const ico = first
      ? `<img class="t-img" src="${esc(first)}" data-alt="${esc(alts.join('|'))}" data-letter="${letter}" alt="">`
      : `<span class="t-letter">${letter}</span>`;
    return `<div class="tile" data-i="${i}" data-url="${esc(sc.url)}" title="${esc(sc.title)}\n${esc(sc.url)}">
      <button class="t-main"><span class="t-ico">${ico}</span><span class="t-name">${esc(sc.title || hostOf(sc.url))}</span></button>
      <button class="t-more" title="${cfg.mode === 'custom' ? 'Modifica scorciatoia' : 'Altre azioni'}">${icon('dots')}</button>
    </div>`;
  });
  if (cfg.mode === 'custom' && list.length < NT_MAX_SHORTCUTS) {
    tiles.push(`<div class="tile add"><button class="t-main" id="nt-add"><span class="t-ico">${icon('plus')}</span><span class="t-name">Aggiungi</span></button></div>`);
  }
  box.innerHTML = tiles.join('');
  box.querySelectorAll('.tile[data-url]').forEach((el) => {
    const url = el.dataset.url;
    const i = Number(el.dataset.i);
    const main = el.querySelector('.t-main');
    main.addEventListener('click', (e) => (e.ctrlKey ? createTab(url, { background: true, afterActive: true }) : navigate(url)));
    main.addEventListener('auxclick', (e) => { if (e.button === 1) createTab(url, { background: true, afterActive: true }); });
    const more = (x, y) => openTileMenu(i, url, cfg.mode, x, y);
    el.querySelector('.t-more').addEventListener('click', (e) => { e.stopPropagation(); const r = e.currentTarget.getBoundingClientRect(); more(r.left, r.bottom + 4); });
    el.addEventListener('contextmenu', (e) => { e.preventDefault(); more(e.clientX, e.clientY); });
  });
  box.querySelector('#nt-add')?.addEventListener('click', () => editShortcut(-1));
}

function openTileMenu(i, url, mode, x, y) {
  const menu = $('#tile-menu');
  menu.innerHTML = mode === 'custom'
    ? [menuItem('edit', 'Modifica scorciatoia', { act: 'edit' }), menuItem('tab', 'Apri in una nuova scheda', { act: 'newtab' }), SEP, menuItem('close', 'Rimuovi', { act: 'remove' })].join('')
    : [menuItem('tab', 'Apri in una nuova scheda', { act: 'newtab' }), menuItem('close', 'Non mostrare questo sito', { act: 'hide' })].join('');
  menu.onclick = async (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    menu.classList.remove('open');
    const cfg = ntCfg();
    if (b.dataset.act === 'edit') editShortcut(i);
    else if (b.dataset.act === 'newtab') createTab(url, { background: true, afterActive: true });
    else if (b.dataset.act === 'remove') {
      const removed = cfg.shortcuts[i];
      await saveNt({ shortcuts: cfg.shortcuts.filter((_, k) => k !== i) });
      toast(`Scorciatoia "${removed?.title || ''}" rimossa`);
    } else if (b.dataset.act === 'hide') {
      await saveNt({ hidden: [...cfg.hidden, hostOf(url)] });
    }
  };
  openPop(menu, { x, y, align: 'left' });
}

// ------------------------------------------------------------------ finestre di dialogo

function openModal(html, bind) {
  closePalette(false);
  const modal = $('#modal');
  modal.innerHTML = html;
  $('#modal-scrim').classList.add('open');
  modal.classList.add('open');
  bind?.(modal);
  modal.querySelector('input:not([type=checkbox]):not([type=radio]):not([type=color])')?.focus();
}
function closeModal() {
  if (!$('#modal').classList.contains('open')) return;
  $('#modal').classList.remove('open');
  $('#modal-scrim').classList.remove('open');
}

function normalizeShortcutUrl(text) {
  const t = text.trim();
  if (!t) return null;
  const withScheme = /^[a-z]+:\/\//i.test(t) ? t : `https://${t}`;
  try { const u = new URL(withScheme); return /^https?:$/.test(u.protocol) && u.hostname.includes('.') ? u.toString() : null; } catch { return null; }
}

function editShortcut(index) {
  const cfg = ntCfg();
  const editing = index >= 0;
  const sc = editing ? cfg.shortcuts[index] : { title: '', url: '' };
  openModal(`
    <h3>${editing ? 'Modifica scorciatoia' : 'Aggiungi scorciatoia'}</h3>
    <label class="m-field"><span>Nome</span><input id="sc-name" type="text" value="${esc(sc.title)}" placeholder="Es. YouTube" maxlength="40"></label>
    <label class="m-field"><span>URL</span><input id="sc-url" type="text" value="${esc(sc.url)}" placeholder="Es. youtube.com"></label>
    <div class="m-error" id="sc-err"></div>
    <div class="m-actions">
      ${editing ? '<button class="btn danger" id="sc-del">Rimuovi</button>' : ''}
      <span class="m-spacer"></span>
      <button class="btn" id="sc-cancel">Annulla</button>
      <button class="btn primary" id="sc-save">Fine</button>
    </div>`, (m) => {
    const save = async () => {
      const url = normalizeShortcutUrl(m.querySelector('#sc-url').value);
      if (!url) { m.querySelector('#sc-err').textContent = 'Inserisci un indirizzo valido, ad esempio youtube.com'; return; }
      const title = m.querySelector('#sc-name').value.trim() || hostOf(url) || url;
      const list = [...ntCfg().shortcuts];
      if (editing) list[index] = { title, url }; else list.push({ title, url });
      closeModal();
      await saveNt({ shortcuts: list.slice(0, NT_MAX_SHORTCUTS), mode: 'custom' });
    };
    m.querySelector('#sc-save').addEventListener('click', save);
    m.querySelector('#sc-cancel').addEventListener('click', closeModal);
    m.querySelectorAll('input').forEach((inp) => inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') save(); }));
    m.querySelector('#sc-del')?.addEventListener('click', async () => {
      closeModal();
      await saveNt({ shortcuts: ntCfg().shortcuts.filter((_, k) => k !== index) });
    });
  });
}

function openCustomize() {
  const cfg = ntCfg();
  const colorSw = NT_COLORS.map((c) => `<button class="swatch ${cfg.bg === 'color' && cfg.bgColor === c ? 'sel' : ''}" data-color="${c}" style="background:${c}" title="${c}"></button>`).join('');
  const accentSw = Object.entries(ACCENTS).map(([k, [c1, c2]]) => `<button class="swatch ${settings.accent === k ? 'sel' : ''}" data-accent="${k}" title="${ACCENT_NAMES[k]}"
     style="background:${k === 'rgb' ? 'conic-gradient(red,yellow,lime,cyan,blue,magenta,red)' : `linear-gradient(135deg,${c1},${c2})`}"></button>`).join('');
  const sw = (id, on, title, sub = '') => `<div class="m-row"><div><div class="p-title">${title}</div>${sub ? `<div class="p-sub">${sub}</div>` : ''}</div>
    <label class="switch"><input type="checkbox" id="${id}" ${on ? 'checked' : ''}><span></span></label></div>`;
  openModal(`
    <h3>Personalizza Nuova scheda</h3>
    <div class="m-scroll">
      <div class="p-group">Sfondo</div>
      <div class="bg-choices">
        <button class="bg-choice ${cfg.bg === 'neonix' ? 'sel' : ''}" data-bg="neonix"><span class="bg-prev neonix"></span>Neonix</button>
        <button class="bg-choice ${cfg.bg === 'color' ? 'sel' : ''}" data-bg="color"><span class="bg-prev" style="background:${cfg.bgColor}"></span>Tinta unita</button>
        <button class="bg-choice ${cfg.bg === 'image' ? 'sel' : ''}" data-bg="image"><span class="bg-prev img" style="${ntBgCache ? `background-image:url('${ntBgCache}')` : ''}">${ntBgCache ? '' : icon('image')}</span>La tua immagine</button>
      </div>
      ${cfg.bg === 'color' ? `<div class="m-row"><div class="p-title">Colore</div><div class="swatches">${colorSw}<label class="swatch custom" title="Scegli un colore"><input type="color" id="nt-color" value="${cfg.bgColor}"></label></div></div>` : ''}
      ${cfg.bg === 'image' ? `<div class="m-row"><div class="p-title">Immagine</div><div style="display:flex;gap:8px"><button class="btn" id="nt-pick">${icon('image')}${ntBgCache ? 'Cambia' : 'Carica'} immagine</button>${ntBgCache ? '<button class="btn danger" id="nt-unpick">Rimuovi</button>' : ''}</div></div>` : ''}
      ${cfg.bg === 'neonix' ? sw('nt-glow', cfg.glow, 'Luce neon', 'Un alone colorato dietro la pagina') : ''}

      <div class="p-group">Scorciatoie</div>
      <div class="m-radio">
        <label><input type="radio" name="nt-mode" value="custom" ${cfg.mode === 'custom' ? 'checked' : ''}><span><b>Le mie scorciatoie</b><em>Scegli tu i siti, con Aggiungi e ⋮</em></span></label>
        <label><input type="radio" name="nt-mode" value="top" ${cfg.mode === 'top' ? 'checked' : ''}><span><b>Siti più visitati</b><em>Scelti in automatico dalla cronologia</em></span></label>
      </div>
      ${sw('nt-show-sc', cfg.show.shortcuts, 'Mostra scorciatoie')}
      ${cfg.hidden.length ? `<div class="m-row"><div class="p-sub">${cfg.hidden.length} siti nascosti dai più visitati</div><button class="link-btn" id="nt-unhide">Mostrali di nuovo</button></div>` : ''}

      <div class="p-group">Elementi della pagina</div>
      ${sw('nt-show-logo', cfg.show.logo, 'Logo Neonix')}
      ${sw('nt-show-clock', cfg.show.clock, 'Data e ora')}
      ${sw('nt-show-stats', cfg.show.stats, 'Memoria, schede in pausa e blocchi')}

      <div class="p-group">Colore neon</div>
      <div class="swatches" style="padding:2px 4px 6px">${accentSw}</div>
    </div>
    <div class="m-actions">
      <button class="link-btn" id="nt-reset">Ripristina predefiniti</button>
      <span class="m-spacer"></span>
      <button class="btn primary" id="nt-done">Fine</button>
    </div>`, (m) => {
    const apply = async (patch) => { await saveNt(patch); openCustomize(); };
    m.querySelectorAll('[data-bg]').forEach((b) => b.addEventListener('click', async () => {
      if (b.dataset.bg === 'image' && !ntBgCache) {
        const img = await api.newtab.pickBg();
        if (!img) return;
        if (img.error) { toast(img.error); return; }
        ntBgCache = img;
      }
      apply({ bg: b.dataset.bg });
    }));
    m.querySelectorAll('[data-color]').forEach((b) => b.addEventListener('click', () => apply({ bg: 'color', bgColor: b.dataset.color })));
    m.querySelector('#nt-color')?.addEventListener('change', (e) => apply({ bg: 'color', bgColor: e.target.value }));
    m.querySelector('#nt-pick')?.addEventListener('click', async () => {
      const img = await api.newtab.pickBg();
      if (!img) return;
      if (img.error) { toast(img.error); return; }
      ntBgCache = img;
      apply({ bg: 'image' });
    });
    m.querySelector('#nt-unpick')?.addEventListener('click', async () => { await api.newtab.clearBg(); ntBgCache = null; apply({ bg: 'neonix' }); });
    m.querySelector('#nt-glow')?.addEventListener('change', (e) => apply({ glow: e.target.checked }));
    m.querySelectorAll('input[name="nt-mode"]').forEach((r) => r.addEventListener('change', () => apply({ mode: r.value })));
    const showKey = { 'nt-show-sc': 'shortcuts', 'nt-show-logo': 'logo', 'nt-show-clock': 'clock', 'nt-show-stats': 'stats' };
    for (const [id, key] of Object.entries(showKey)) {
      m.querySelector(`#${id}`)?.addEventListener('change', (e) => apply({ show: { ...ntCfg().show, [key]: e.target.checked } }));
    }
    m.querySelector('#nt-unhide')?.addEventListener('click', () => apply({ hidden: [] }));
    m.querySelectorAll('[data-accent]').forEach((b) => b.addEventListener('click', async () => { await saveSetting({ accent: b.dataset.accent }); openCustomize(); }));
    m.querySelector('#nt-reset').addEventListener('click', async () => {
      if (!confirm('Ripristinare la pagina Nuova scheda com\'era all\'inizio? Le tue scorciatoie verranno sostituite da quelle predefinite.')) return;
      settings = await api.settings.set({ newtab: { ...NT_DEFAULTS, shortcuts: DEFAULT_TILES } });
      renderNewTab();
      openCustomize();
    });
    m.querySelector('#nt-done').addEventListener('click', closeModal);
  });
  // Mantiene la posizione di scorrimento quando il pannello si ridisegna.
  const sc = $('#modal .m-scroll');
  if (sc && openCustomize.scroll) sc.scrollTop = openCustomize.scroll;
  sc?.addEventListener('scroll', () => { openCustomize.scroll = sc.scrollTop; });
}

function updateClock() {
  const d = new Date();
  $('#nt-time').textContent = d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' });
  $('#nt-date').textContent = d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
}

// ------------------------------------------------------------------ pannello laterale

let currentPanel = null;

function openPanel(name) {
  if (currentPanel === name && $('#panel').classList.contains('open')) { closePanel(); return; }
  currentPanel = name;
  closePops();
  document.querySelectorAll('.panel-tabs button[data-panel]').forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
  $('#panel').classList.add('open');
  $('#panel').setAttribute('aria-hidden', 'false');
  $('#scrim').classList.add('open');
  renderPanel();
}

function closePanel() {
  currentPanel = null;
  $('#panel').classList.remove('open');
  $('#panel').setAttribute('aria-hidden', 'true');
  $('#scrim').classList.remove('open');
}

function renderPanel() {
  const body = $('#panel-body');
  if (currentPanel === 'bookmarks') renderBookmarksPanel(body);
  else if (currentPanel === 'history') renderHistoryPanel(body);
  else if (currentPanel === 'downloads') renderDownloadsPanel(body);
  else if (currentPanel === 'shield') {
    renderShieldPanel(body);
    // Statistiche fresche (i blocchi arrivano di continuo, lo stato completo solo a richiesta).
    clearTimeout(renderPanel.shieldTimer);
    renderPanel.shieldTimer = setTimeout(() => api.adblock.status().then((st) => {
      const changed = JSON.stringify(st.stats) !== JSON.stringify(shield.stats) || st.total !== shield.total;
      shield = st;
      if (changed && currentPanel === 'shield' && document.activeElement?.id !== 'sh-rules') renderShieldPanel(body);
    }), 50);
  }
  else if (currentPanel === 'perf') renderPerfPanel(body);
  else if (currentPanel === 'settings') renderSettingsPanel(body);
}

function renderBookmarksPanel(body) {
  if (!bookmarks.length) {
    body.innerHTML = `<div class="p-empty">${icon('star')}<p>Nessun preferito ancora.<br>Apri un sito e premi ★ (o Ctrl+D).</p></div>`;
    return;
  }
  body.innerHTML = `<div>${bookmarks.map((b, i) => `
    <div class="p-item" data-i="${i}">${favImg(b.favicon)}
      <div class="p-text"><div class="p-title">${esc(b.title)}</div><div class="p-sub">${esc(b.url)}</div></div>
      <button class="icon-btn small" data-del="${i}" title="Rimuovi">${icon('close')}</button>
    </div>`).join('')}</div>`;
  body.querySelectorAll('.p-item').forEach((el) => el.addEventListener('click', async (e) => {
    const b = bookmarks[Number(el.dataset.i)];
    if (e.target.closest('[data-del]')) {
      bookmarks = await api.bookmarks.remove(b.url);
      renderPanel(); renderBookmarksBar(); updateStar();
      return;
    }
    if (e.ctrlKey) createTab(b.url, { background: true, afterActive: true }); else { navigate(b.url); closePanel(); }
  }));
}

let historyQuery = '';
async function renderHistoryPanel(body, keepFocus = false) {
  const list = await api.history.get(historyQuery, 400);
  const groups = new Map();
  const today = new Date().toDateString();
  const yest = new Date(Date.now() - 864e5).toDateString();
  for (const h of list) {
    const d = new Date(h.time);
    const k = d.toDateString() === today ? 'Oggi' : d.toDateString() === yest ? 'Ieri' : d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' });
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k).push(h);
  }
  const items = [...groups].map(([k, arr]) => `<div class="p-group">${esc(k)}</div>` + arr.map((h) => `
    <div class="p-item" data-url="${esc(h.url)}" data-time="${h.time}">${favImg(h.favicon)}
      <div class="p-text"><div class="p-title">${esc(h.title || h.url)}</div><div class="p-sub">${esc(h.url)}</div></div>
      <span class="p-time">${new Date(h.time).toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}</span>
      <button class="icon-btn small" data-del title="Rimuovi">${icon('close')}</button>
    </div>`).join('')).join('');
  body.innerHTML = `
    <input class="p-search" id="hist-search" placeholder="Cerca nella cronologia" value="${esc(historyQuery)}">
    <div class="p-actions"><button class="btn danger" id="hist-clear">Cancella tutta la cronologia</button></div>
    <div>${items || '<div class="p-empty">Nessun risultato</div>'}</div>`;
  const search = body.querySelector('#hist-search');
  if (keepFocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
  search.addEventListener('input', () => { historyQuery = search.value; renderHistoryPanel(body, true); });
  body.querySelector('#hist-clear').addEventListener('click', async () => {
    if (!confirm('Cancellare tutta la cronologia?')) return;
    await api.history.clear(); renderPanel(); toast('Cronologia cancellata');
  });
  body.querySelectorAll('.p-item').forEach((el) => el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-del]')) { await api.history.remove(Number(el.dataset.time)); el.remove(); return; }
    if (e.ctrlKey) createTab(el.dataset.url, { background: true, afterActive: true }); else { navigate(el.dataset.url); closePanel(); }
  }));
}

async function renderDownloadsPanel(body) {
  downloadsCache = await api.downloads.get();
  const rows = downloadsCache.map((d) => {
    const pct = d.total ? Math.round((d.received / d.total) * 100) : 0;
    const prog = d.state === 'progressing';
    const meta = prog ? `${fmtBytes(d.received)} di ${d.total ? fmtBytes(d.total) : '?'}${d.paused ? ' · In pausa' : ` · ${pct}%`}`
      : d.state === 'completed' ? `${fmtBytes(d.total || d.received)} · Completato` : d.state === 'cancelled' ? 'Annullato' : 'Interrotto';
    return `<div class="dl ${d.state === 'cancelled' || d.state === 'interrupted' ? 'failed' : ''}" data-id="${esc(d.id)}">
      <div class="dl-top">
        <span class="dl-name" data-act="open" title="${esc(d.path || d.filename)}">${esc(d.filename)}</span>
        ${prog ? `<button class="icon-btn small" data-act="pause" title="${d.paused ? 'Riprendi' : 'Pausa'}">${icon(d.paused ? 'play' : 'pause')}</button>
                 <button class="icon-btn small" data-act="cancel" title="Annulla">${icon('close')}</button>`
    : `<button class="icon-btn small" data-act="show" title="Mostra nella cartella">${icon('folder')}</button>`}
      </div>
      <div class="dl-meta">${meta}</div>
      ${prog ? `<div class="dl-bar"><div style="width:${pct}%"></div></div>` : ''}
    </div>`;
  }).join('');
  body.innerHTML = `
    <div class="p-actions">
      <button class="btn" id="dl-folder">${icon('folder')}Apri cartella Download</button>
      <button class="btn" id="dl-clear">Pulisci elenco</button>
    </div>
    <div>${rows || `<div class="p-empty">${icon('download')}<p>Nessun download</p></div>`}</div>`;
  body.querySelector('#dl-folder').addEventListener('click', () => api.downloads.folder());
  body.querySelector('#dl-clear').addEventListener('click', async () => { await api.downloads.clear(); renderPanel(); });
  body.querySelectorAll('[data-act]').forEach((el) => el.addEventListener('click', async () => {
    const id = el.closest('.dl').dataset.id;
    const act = el.dataset.act;
    if (act === 'open') { const r = await api.downloads.open(id); if (r) toast(r); } else if (act === 'show') api.downloads.show(id);
    else if (act === 'cancel') api.downloads.cancel(id);
    else if (act === 'pause') api.downloads.pause(id);
  }));
}

// ------------------------------------------------------------------ pannello Scudo

const FILTER_INFO = [
  ['ads', 'Pubblicità, popup e truffe', 'EasyList, uBlock Origin, AdGuard Base e Popup, Phishing Filter', true],
  ['italian', 'Siti italiani', 'EasyList Italia'],
  ['tracking', 'Tracciamento', 'EasyPrivacy, uBlock Privacy, AdGuard Tracking'],
  ['cookies', 'Avvisi sui cookie', 'Nasconde i banner dei cookie (su pochi siti può bloccare i contenuti)'],
  ['annoyances', 'Fastidi', 'Finestre "iscriviti", chat e widget invadenti'],
  ['social', 'Social', 'Pulsanti e widget di Facebook, X e altri social'],
];
let customDraft = null; // testo delle regole non ancora salvato

function renderShieldPanel(body) {
  const st = shield.stats || { today: 0, popups: 0, params: 0, last7: [], topSites: [] };
  const f = shield.filters || {};
  const pv = shield.privacy || {};
  const max = Math.max(1, ...(st.last7 || []).map((d) => d.count));
  const bars = (st.last7 || []).map((d) => {
    const label = new Date(d.day + 'T12:00:00').toLocaleDateString('it-IT', { weekday: 'short' }).slice(0, 3);
    return `<div class="sh-bar" title="${esc(d.day)}: ${fmtNum(d.count)}"><span style="height:${Math.max(3, (d.count / max) * 100)}%"></span><em>${esc(label)}</em></div>`;
  }).join('');
  const sites = (st.topSites || []).map(([h, n]) => `<div class="sh-site"><span>${esc(h)}</span><b>${fmtNum(n)}</b></div>`).join('')
    || '<div class="p-sub" style="padding:4px 2px">Ancora nessun dato.</div>';
  const filters = FILTER_INFO.map(([k, title, sub, locked]) => `
    <div class="set-row"><div><div class="p-title">${esc(title)}</div><div class="p-sub">${esc(sub)}</div></div>
      <label class="switch"><input type="checkbox" data-filter="${k}" ${f[k] ? 'checked' : ''} ${locked ? 'disabled' : ''}><span></span></label></div>`).join('');
  const wl = shield.whitelist.length
    ? shield.whitelist.map((h) => `<div class="wl-item"><span>${esc(h)}</span><button class="icon-btn small" data-wl="${esc(h)}" title="Riattiva il blocco">${icon('close')}</button></div>`).join('')
    : '<div class="p-sub" style="margin-top:6px">Nessun sito escluso. Per escluderne uno usa il lucchetto nella barra degli indirizzi.</div>';
  const siteRow = (h, attr, sub) => `<div class="wl-item"><span>${esc(h)}${sub ? ` <em>${esc(sub)}</em>` : ''}</span><button class="icon-btn small" ${attr}="${esc(h)}" title="Togli dall'elenco">${icon('close')}</button></div>`;
  const popupSites = (shield.popupAllow || []).length
    ? `<div class="set-row" style="display:block"><div class="p-sub">Siti con le finestre consentite</div>${shield.popupAllow.map((h) => siteRow(h, 'data-popallow')).join('')}</div>` : '';
  const notif = Object.entries(shield.notify || {});
  const notifySites = notif.length
    ? `<div class="set-row" style="display:block"><div class="p-sub">Notifiche: scelte fatte per i siti</div>${notif.map(([h, ok]) => siteRow(h, 'data-notify', ok ? 'consentite' : 'bloccate')).join('')}</div>`
    : '<div class="set-row"><div class="p-sub">Quando un sito vuole mandarti notifiche, Neonix te lo chiede. Senza risposta, le blocca.</div></div>';
  const rules = customDraft ?? shield.customRules ?? '';
  const ruleCount = rules.split('\n').filter((l) => l.trim() && !l.trim().startsWith('!')).length;
  const listInfo = shield.building ? 'Aggiornamento filtri in corso…'
    : `${shield.listsDate ? `Filtri del ${new Date(shield.listsDate).toLocaleDateString('it-IT')}` : 'Filtri non ancora scaricati'}, ${fmtNum(shield.popupRules || 0)} siti di pubblicità e truffe bloccati`;
  const scroll = body.scrollTop;
  body.innerHTML = `<div>
    <div class="sh-hero ${shield.enabled ? 'on' : ''}">
      ${icon(shield.enabled ? 'shield' : 'shield-off')}
      <div><div class="sh-title">${shield.enabled ? 'Protezione attiva' : 'Protezione disattivata'}</div>
      <div class="p-sub">${shield.enabled ? 'Pubblicità, popup e tracker vengono bloccati' : 'Le pubblicità non vengono bloccate'}</div></div>
      <label class="switch big"><input type="checkbox" id="sh-global" ${shield.enabled ? 'checked' : ''}><span></span></label>
    </div>
    <div class="sh-stats">
      <div><b>${fmtNum(st.today)}</b><span>bloccati oggi</span></div>
      <div><b>${fmtNum(shield.total)}</b><span>in totale</span></div>
      <div><b>${fmtNum(st.popups)}</b><span>popup fermati</span></div>
      <div><b>${fmtNum(st.params)}</b><span>link ripuliti</span></div>
    </div>
    <div class="sh-chart">${bars}</div>
    <div class="p-group">Siti con più blocchi</div>
    <div class="sh-sites">${sites}</div>

    <div class="p-group">Filtri</div>
    ${filters}
    <div class="sh-foot"><span>${esc(listInfo)}</span><button class="link-btn" id="sh-update" ${shield.building ? 'disabled' : ''}>Aggiorna filtri</button></div>

    <div class="p-group">Privacy</div>
    <div class="set-row"><div><div class="p-title">Ripulisci i link</div><div class="p-sub">Toglie dagli indirizzi i codici di tracciamento (utm, fbclid, gclid…)</div></div>
      <label class="switch"><input type="checkbox" data-privacy="params" ${pv.params ? 'checked' : ''}><span></span></label></div>
    <div class="set-row"><div><div class="p-title">Chiedi di non essere tracciato</div><div class="p-sub">Invia ai siti i segnali Global Privacy Control e Do Not Track</div></div>
      <label class="switch"><input type="checkbox" data-privacy="gpc" ${pv.gpc ? 'checked' : ''}><span></span></label></div>

    <div class="p-group">Finestre e notifiche</div>
    <div class="set-row"><div><div class="p-title">Blocca le finestre indesiderate</div><div class="p-sub">Ferma schede e finestre aperte da clic su sfondi, video o link invisibili. I link e i pulsanti di accesso funzionano come sempre.</div></div>
      <label class="switch"><input type="checkbox" data-privacy="popups" ${pv.popups !== false ? 'checked' : ''}><span></span></label></div>
    ${popupSites}
    ${notifySites}

    <div class="p-group">Regole personalizzate</div>
    <div class="set-row" style="display:block">
      <div class="p-sub" style="margin-bottom:8px">Una regola per riga, stesso formato di AdGuard e uBlock. Es. <code>||pubblicita.it^</code> blocca un dominio, <code>sito.it##.banner</code> nasconde un elemento.</div>
      <textarea id="sh-rules" spellcheck="false" placeholder="! Le righe che iniziano con ! sono commenti&#10;||esempio-pubblicita.com^&#10;sito.it##.banner-laterale">${esc(rules)}</textarea>
      <div class="sh-rule-actions">
        <span class="p-sub">${fmtNum(ruleCount)} regole</span>
        <button class="btn" id="sh-pick">${icon('search')}Blocca elemento</button>
        <button class="btn primary" id="sh-save" ${customDraft === null ? 'disabled' : ''}>Salva</button>
      </div>
    </div>

    <div class="p-group">Siti esclusi</div>
    <div class="set-row" style="display:block">${wl}</div>
    <div class="p-actions" style="margin-top:14px"><button class="btn danger" id="sh-reset">Azzera statistiche</button></div>
  </div>`;
  body.scrollTop = scroll;

  body.querySelector('#sh-global').addEventListener('change', (e) => setGlobalShield(e.target.checked));
  body.querySelectorAll('[data-filter]').forEach((el) => el.addEventListener('change', async () => {
    shield = await api.adblock.setFilters({ [el.dataset.filter]: el.checked });
    toast('Aggiorno i filtri… ci vuole qualche secondo');
    renderPanel();
  }));
  body.querySelectorAll('[data-privacy]').forEach((el) => el.addEventListener('change', async () => {
    shield = await api.adblock.setPrivacy({ [el.dataset.privacy]: el.checked });
    renderPanel();
  }));
  body.querySelector('#sh-update').addEventListener('click', async () => {
    shield.building = true; renderPanel();
    shield = await api.adblock.updateLists();
    toast(shield.ready ? 'Filtri aggiornati' : 'Aggiornamento non riuscito');
    renderPanel();
  });
  const ta = body.querySelector('#sh-rules');
  ta.addEventListener('input', () => {
    customDraft = ta.value;
    body.querySelector('#sh-save').disabled = false;
  });
  body.querySelector('#sh-save').addEventListener('click', async () => {
    shield = await api.adblock.setCustom(customDraft ?? ta.value);
    customDraft = null;
    toast('Regole salvate: valgono dalla prossima pagina che apri');
    renderPanel();
  });
  body.querySelector('#sh-pick').addEventListener('click', () => startPicker());
  body.querySelectorAll('[data-popallow]').forEach((el) => el.addEventListener('click', async () => {
    await saveSetting({ popupAllow: (settings.popupAllow || []).filter((h) => h !== el.dataset.popallow) });
    shield = await api.adblock.status(); renderPanel();
  }));
  body.querySelectorAll('[data-notify]').forEach((el) => el.addEventListener('click', async () => {
    const n = { ...(settings.notify || {}) };
    delete n[el.dataset.notify];
    await saveSetting({ notify: n });
    shield = await api.adblock.status(); renderPanel();
  }));
  body.querySelectorAll('[data-wl]').forEach((el) => el.addEventListener('click', async () => {
    shield = await api.adblock.setSite(el.dataset.wl, true);
    updateShield(); renderPanel();
  }));
  body.querySelector('#sh-reset').addEventListener('click', async () => {
    if (!confirm('Azzerare le statistiche dello scudo?')) return;
    shield = await api.adblock.resetStats();
    updateShield(); renderPanel();
  });
}

function startPicker() {
  const t = activeTab();
  if (!t?.webview || !t.wcId) { toast('Apri prima un sito'); return; }
  closePanel();
  closePops();
  t.webview.focus();
  api.adblock.pick(t.wcId);
}

function renderSettingsPanel(body) {
  const engOpts = Object.entries(ENGINES).map(([k, v]) => `<option value="${k}" ${settings.searchEngine === k ? 'selected' : ''}>${v.name}</option>`).join('');
  const sw = Object.entries(ACCENTS).map(([k, [c1, c2]]) => `<button class="swatch ${settings.accent === k ? 'sel' : ''}" data-accent="${k}" title="${ACCENT_NAMES[k]}"
     style="background:${k === 'rgb' ? 'conic-gradient(red,yellow,lime,cyan,blue,magenta,red)' : `linear-gradient(135deg,${c1},${c2})`}"></button>`).join('');
  const scroll = body.scrollTop;
  body.innerHTML = `<div>
    <div class="p-group">Blocco pubblicità</div>
    <div class="set-row"><div><div class="p-title">Scudo anti-pubblicità</div><div class="p-sub">Filtri, privacy, regole personalizzate e statistiche</div></div>
      <button class="btn" id="set-shield">Apri</button></div>
    <div class="p-group">Prestazioni</div>
    <div class="set-row"><div><div class="p-title">Memoria e modalità gioco</div><div class="p-sub">Quanto consuma ogni scheda e come alleggerirla</div></div>
      <button class="btn" id="set-perf">Apri</button></div>
    <div class="p-group">Aspetto</div>
    <div class="set-row" style="display:block"><div class="p-title" style="margin-bottom:10px">Colore neon</div><div class="swatches">${sw}</div></div>
    <div class="set-row"><div class="p-title">Mostra barra dei preferiti</div>
      <label class="switch"><input type="checkbox" id="set-bbar" ${settings.showBookmarksBar ? 'checked' : ''}><span></span></label></div>
    <div class="set-row"><div><div class="p-title">Animazioni</div><div class="p-sub">Disattivale per un look più sobrio</div></div>
      <label class="switch"><input type="checkbox" id="set-anim" ${settings.animations !== false ? 'checked' : ''}><span></span></label></div>
    <div class="p-group">Navigazione</div>
    <div class="set-row"><div class="p-title">Motore di ricerca</div><select id="set-engine">${engOpts}</select></div>
    <div class="set-row"><div><div class="p-title">Riapri le schede all'avvio</div><div class="p-sub">Riprendi da dove avevi lasciato</div></div>
      <label class="switch"><input type="checkbox" id="set-restore" ${settings.restoreSession ? 'checked' : ''}><span></span></label></div>
    <div class="p-group">Privacy</div>
    <div class="set-row"><div><div class="p-title">Previsioni di ricerca</div><div class="p-sub">Mentre scrivi, ${esc(engine().name === 'Google' || engine().name === 'Bing' ? engine().name : 'DuckDuckGo')} suggerisce come completare la ricerca</div></div>
      <label class="switch"><input type="checkbox" id="set-suggest" ${settings.searchSuggest !== false ? 'checked' : ''}><span></span></label></div>
    <div class="set-row"><div><div class="p-title">Cancella dati di navigazione</div><div class="p-sub">Cookie, cache, accessi ai siti, cronologia e ricerche fatte</div></div>
      <button class="btn danger" id="set-clear">Cancella</button></div>
    <div class="p-group">Aggiornamenti</div>
    <div class="set-row" style="display:block">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
        <div><div class="p-title">Neonix ${esc(updateState.current || '')}</div><div class="p-sub" id="upd-text">${esc(updateText())}</div></div>
        <button class="btn ${updateState.status === 'ready' ? 'primary' : ''}" id="upd-action" ${updateState.supported === false || updateState.status === 'downloading' || updateState.status === 'checking' ? 'disabled' : ''}>
          ${updateState.status === 'ready' ? 'Aggiorna ora' : 'Controlla'}</button>
      </div>
      ${updateState.status === 'downloading' ? `<div class="upd-bar"><div style="width:${updateState.percent || 0}%"></div></div>` : ''}
    </div></div>`;
  body.scrollTop = scroll;
  body.querySelector('#upd-action').addEventListener('click', () => (updateState.status === 'ready' ? installUpdate() : api.update.check()));
  body.querySelector('#set-shield').addEventListener('click', () => openPanel('shield'));
  body.querySelector('#set-perf').addEventListener('click', () => openPanel('perf'));
  body.querySelectorAll('[data-accent]').forEach((el) => el.addEventListener('click', () => saveSetting({ accent: el.dataset.accent })));
  body.querySelector('#set-bbar').addEventListener('change', (e) => saveSetting({ showBookmarksBar: e.target.checked }));
  body.querySelector('#set-anim').addEventListener('change', (e) => saveSetting({ animations: e.target.checked }));
  body.querySelector('#set-engine').addEventListener('change', (e) => saveSetting({ searchEngine: e.target.value }));
  body.querySelector('#set-suggest').addEventListener('change', (e) => saveSetting({ searchSuggest: e.target.checked }));
  body.querySelector('#set-restore').addEventListener('change', (e) => saveSetting({ restoreSession: e.target.checked }));
  body.querySelector('#set-clear').addEventListener('click', async () => {
    if (!confirm('Cancellare cookie, cache e cronologia? Verrai disconnesso dai siti.')) return;
    await api.data.clear(); toast('Dati di navigazione cancellati');
  });
}

async function saveSetting(patch) {
  settings = await api.settings.set(patch);
  applySettings();
  if (currentPanel === 'settings') renderPanel();
}

// Niente animazioni se sono spente nelle opzioni o se è attiva la modalità gioco.
function applyMotion() { document.body.classList.toggle('no-anim', settings.animations === false || gameMode); }

function applySettings() {
  document.body.className = document.body.className.replace(/accent-\S+/g, '').trim();
  document.body.classList.add(`accent-${settings.accent || 'cyber'}`);
  applyMotion();
  document.body.classList.toggle('no-bbar', !settings.showBookmarksBar);
  $('#address').placeholder = `Cerca con ${engine().name} o digita un URL`;
  if (activeTab()?.url === NEWTAB) renderNewTab();
}

async function setGlobalShield(on) {
  shield = await api.adblock.setGlobal(on);
  updateShield();
  toast(on ? 'Blocco pubblicità attivato' : 'Blocco pubblicità disattivato');
  reloadActive();
}

// ------------------------------------------------------------------ aggiornamenti

let updateState = { status: 'idle' };

function updateText() {
  const s = updateState;
  if (s.supported === false) return 'Aggiornamenti automatici disponibili solo nella versione installata con il Setup';
  switch (s.status) {
    case 'checking': return 'Controllo in corso…';
    case 'downloading': return `Scarico la versione ${s.version || ''}… ${s.percent || 0}%`;
    case 'ready': return `Versione ${s.version} pronta da installare`;
    case 'latest': return 'Hai già la versione più recente';
    case 'error': return 'Impossibile controllare gli aggiornamenti (connessione?)';
    default: return 'Neonix controlla da solo ogni 2 ore';
  }
}

function renderUpdate() {
  const btn = $('#btn-update');
  const ready = updateState.status === 'ready';
  if (ready && btn.hidden) toast(`Neonix ${updateState.version} è pronto: clicca "Aggiorna"`);
  btn.hidden = !ready;
  btn.title = ready ? `Installa Neonix ${updateState.version} (riapre le tue schede)` : '';
  if (currentPanel === 'settings') renderPanel();
}

async function installUpdate() {
  $('#btn-update').disabled = true;
  toast('Installo l\'aggiornamento… Neonix si riapre da solo');
  saveSession();
  await new Promise((r) => setTimeout(r, 700)); // lascia salvare le schede aperte
  const ok = await api.update.install();
  if (!ok) { $('#btn-update').disabled = false; toast('Aggiornamento non pronto'); }
}

// ------------------------------------------------------------------ trova nella pagina

function openFind() {
  const t = activeTab();
  if (!t?.webview) return;
  $('#findbar').classList.add('open');
  const inp = $('#find-input');
  inp.focus(); inp.select();
  if (inp.value) t.webview.findInPage(inp.value);
}
function closeFind() {
  const bar = $('#findbar');
  if (!bar.classList.contains('open')) return;
  bar.classList.remove('open');
  $('#find-count').textContent = '';
  tabs.forEach((t) => { try { t.webview?.stopFindInPage('clearSelection'); } catch { /* ignora */ } });
}
function findStep(forward) {
  const t = activeTab();
  const v = $('#find-input').value;
  if (t?.webview && v) t.webview.findInPage(v, { forward, findNext: true });
}

// ------------------------------------------------------------------ scorciatoie

function setZoom(delta) {
  const t = activeTab();
  if (!t?.webview) return;
  t.zoom = delta === 0 ? 0 : Math.max(-5, Math.min(5, t.zoom + delta));
  t.webview.setZoomLevel(t.zoom);
  const val = document.querySelector('#app-menu .zoom-val');
  if (val && isOpen($('#app-menu'))) val.textContent = `${zoomPct(t)}%`; else toast(`Zoom ${zoomPct(t)}%`);
}

function runShortcut(name) {
  const t = activeTab();
  switch (name) {
    case 'new-tab': createTab(NEWTAB); break;
    case 'private-tab': newPrivateTab(); break;
    case 'palette': if (paletteOpen()) closePalette(); else openPalette(); break;
    case 'performance': openPanel('perf'); break;
    case 'game-mode': toggleGameMode(); break;
    case 'split': toggleSplit(); break;
    case 'pip': togglePip(); break;
    case 'screenshot': takeScreenshot(); break;
    case 'sleep-others': sleepOthers(); break;
    case 'close-tab': if (t) closeTab(t.id); break;
    case 'reopen-tab': reopenTab(); break;
    case 'focus-address': $('#address').focus(); $('#address').select(); break;
    case 'reload': reloadActive(); break;
    case 'find': openFind(); break;
    case 'bookmark': toggleBookmark(); break;
    case 'bookmarks': openPanel('bookmarks'); break;
    case 'history': openPanel('history'); break;
    case 'downloads': $('#btn-downloads').classList.remove('done'); openPanel('downloads'); break;
    case 'settings': openPanel('settings'); break;
    case 'shield': openPanel('shield'); break;
    case 'pick-element': startPicker(); break;
    case 'install-update': installUpdate(); break;
    case 'next-tab': case 'prev-tab': {
      const i = tabs.findIndex((x) => x.id === activeId);
      const n = tabs[(i + (name === 'next-tab' ? 1 : -1) + tabs.length) % tabs.length];
      if (n) activate(n.id);
      break;
    }
    case 'zoom-in': setZoom(1); break;
    case 'zoom-out': setZoom(-1); break;
    case 'zoom-reset': setZoom(0); break;
    case 'back': $('#btn-back').click(); break;
    case 'forward': $('#btn-fwd').click(); break;
    case 'fullscreen': api.win.toggleFullscreen(); break;
    case 'devtools': t?.webview?.openDevTools(); break;
    default:
      if (name.startsWith('tab-')) {
        const n = Number(name.slice(4));
        const target = n === 9 ? tabs[tabs.length - 1] : tabs[n - 1];
        if (target) activate(target.id);
      }
  }
}

function shortcutFromEvent(e) {
  const k = e.key.toLowerCase();
  const ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && e.shiftKey) {
    const map = { t: 'reopen-tab', n: 'private-tab', s: 'screenshot', p: 'pip', g: 'game-mode', e: 'performance' };
    if (map[k]) return map[k];
  }
  if (ctrl && !e.shiftKey && !e.altKey && e.code === 'Space') return 'palette';
  if (ctrl && k === 'tab') return e.shiftKey ? 'prev-tab' : 'next-tab';
  if (ctrl && !e.shiftKey && !e.altKey) {
    const map = { t: 'new-tab', n: 'new-tab', w: 'close-tab', l: 'focus-address', r: 'reload', f: 'find', d: 'bookmark', b: 'bookmarks', h: 'history', j: 'downloads', '+': 'zoom-in', '=': 'zoom-in', '-': 'zoom-out', 0: 'zoom-reset' };
    if (map[k]) return map[k];
    if (/^[1-9]$/.test(k)) return `tab-${k}`;
  }
  if (e.altKey && !ctrl && k === 'arrowleft') return 'back';
  if (e.altKey && !ctrl && k === 'arrowright') return 'forward';
  if (k === 'f5') return 'reload';
  if (k === 'f11') return 'fullscreen';
  return null;
}

// ------------------------------------------------------------------ eventi

function bindUi() {
  $('#btn-newtab').addEventListener('click', () => createTab(NEWTAB));
  $('#nt-customize').addEventListener('click', () => { openCustomize.scroll = 0; openCustomize(); });
  $('#modal-scrim').addEventListener('click', () => { closeModal(); closePalette(); });
  bindExtras();
  $('#titlebar').addEventListener('dblclick', (e) => { if (e.target.id === 'tabs' || e.target.id === 'tabstrip') createTab(NEWTAB); });
  $('#btn-back').addEventListener('click', () => {
    const t = activeTab();
    if (t?.webview?.canGoBack()) t.webview.goBack(); else if (t && t.url !== NEWTAB) goHome(t);
  });
  $('#btn-fwd').addEventListener('click', () => { const t = activeTab(); if (t?.webview?.canGoForward()) t.webview.goForward(); });
  $('#btn-reload').addEventListener('click', () => {
    const t = activeTab();
    if (!t?.webview) return;
    if (t.loading) t.webview.stop(); else reloadActive();
  });
  $('#btn-star').addEventListener('click', toggleBookmark);
  $('#btn-shield').addEventListener('click', toggleShieldPop);
  $('#site-chip').addEventListener('click', toggleSitePop);
  $('#btn-menu').addEventListener('click', toggleAppMenu);
  $('#btn-downloads').addEventListener('click', () => runShortcut('downloads'));
  $('#btn-update').addEventListener('click', installUpdate);
  api.update.onState((s) => { updateState = { ...updateState, ...s }; renderUpdate(); });
  api.update.state().then((s) => { updateState = s; renderUpdate(); });
  $('#panel-close').addEventListener('click', closePanel);
  $('#scrim').addEventListener('click', closePanel);
  document.querySelectorAll('.panel-tabs button[data-panel]').forEach((b) => b.addEventListener('click', () => {
    currentPanel = b.dataset.panel;
    document.querySelectorAll('.panel-tabs button[data-panel]').forEach((x) => x.classList.toggle('active', x === b));
    renderPanel();
  }));

  // Menu: un solo gestore per le voci
  $('#app-menu').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    const act = b.dataset.act;
    if (act === 'zoom-in' || act === 'zoom-out') { runShortcut(act); return; } // il menu resta aperto
    $('#app-menu').classList.remove('open');
    runShortcut(act);
  });
  $('#tab-menu').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b) return;
    $('#tab-menu').classList.remove('open');
    runTabMenu(b.dataset.act, Number($('#tab-menu').dataset.tab));
  });

  // Chiudi popover cliccando fuori (o nella pagina web)
  document.addEventListener('mousedown', (e) => {
    if (e.target.closest('.popover, #btn-shield, #btn-menu, #site-chip')) return;
    closePops();
  });
  window.addEventListener('blur', () => setTimeout(() => {
    if (document.activeElement?.tagName === 'WEBVIEW') { closePops(); closeSuggestions(); hideHoverCard(true); }
  }, 0));

  // Barra indirizzi
  const addr = $('#address');
  addr.addEventListener('focus', () => {
    $('#omnibox').classList.add('focus');
    addr.value = displayUrl(activeTab()?.url);
    setTimeout(() => addr.select(), 0);
  });
  addr.addEventListener('blur', () => { $('#omnibox').classList.remove('focus'); closeSuggestions(); updateAddress(); });
  bindSuggestBox(addr);
  addr.addEventListener('keydown', (e) => {
    if (suggestKey(e, addr)) return;
    if (e.key === 'Escape') {
      closeSuggestions(); addr.value = displayUrl(activeTab()?.url); addr.blur(); activeTab()?.webview?.focus();
    }
  });

  // Ricerca nella nuova scheda
  const nti = $('#nt-input');
  $('#nt-search').addEventListener('submit', (e) => e.preventDefault());
  bindSuggestBox(nti);
  nti.addEventListener('keydown', (e) => {
    if (suggestKey(e, nti)) return;
    if (e.key === 'Escape') { closeSuggestions(); nti.value = ''; }
  });
  nti.addEventListener('blur', closeSuggestions);

  // Popover scudo
  $('#sp-global').addEventListener('change', (e) => setGlobalShield(e.target.checked));
  $('#sp-site').addEventListener('change', (e) => setSiteShield(hostOf(activeTab()?.url || ''), e.target.checked));
  $('#sp-open').addEventListener('click', () => openPanel('shield'));

  // Trova
  $('#find-input').addEventListener('input', (e) => {
    const t = activeTab();
    if (!t?.webview) return;
    if (e.target.value) t.webview.findInPage(e.target.value); else { t.webview.stopFindInPage('clearSelection'); $('#find-count').textContent = ''; }
  });
  $('#find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') findStep(!e.shiftKey);
    if (e.key === 'Escape') { closeFind(); activeTab()?.webview?.focus(); }
  });
  $('#find-next').addEventListener('click', () => findStep(true));
  $('#find-prev').addEventListener('click', () => findStep(false));
  $('#find-close').addEventListener('click', closeFind);
  $('#err-back').addEventListener('click', () => {
    const t = activeTab();
    if (!t) return;
    const blockedHost = hostOf(t.error?.url || '');
    let cur = '';
    let back = false;
    try { cur = t.webview?.getURL() || ''; back = t.webview?.canGoBack(); } catch { /* non pronta */ }
    t.error = null;
    updateErrorPage();
    // Il sito di prima è ancora aperto sotto l'avviso (la pagina bloccata non si è mai caricata).
    if (/^https?:/.test(cur) && hostOf(cur) !== blockedHost) { t.url = cur; t.title = t.webview.getTitle() || hostOf(cur); updateAddress(); updateNav(); renderTabs(); return; }
    if (back) t.webview.goBack(); else if (tabs.length > 1) closeTab(t.id); else goHome(t);
  });
  $('#err-allow').addEventListener('click', async () => {
    const t = activeTab();
    if (!t?.error) return;
    const url = t.error.url || t.url;
    await api.adblock.allowOnce(url);
    t.error = null;
    updateErrorPage();
    navigate(url);
  });
  $('#err-retry').addEventListener('click', () => { const t = activeTab(); if (t) { t.error = null; updateErrorPage(); if (t.webview) t.webview.reload(); else navigate(t.url); } });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      if ($('#modal').classList.contains('open')) { closeModal(); return; }
      if (paletteOpen()) { closePalette(); return; }
      if (document.querySelector('.popover.open')) { closePops(); return; }
      if ($('#panel').classList.contains('open')) closePanel();
    }
    const sc = shortcutFromEvent(e);
    if (sc) { e.preventDefault(); runShortcut(sc); }
  });
  let resizeRaf;
  window.addEventListener('resize', () => { cancelAnimationFrame(resizeRaf); resizeRaf = requestAnimationFrame(renderTabs); closePops(); });
  setInterval(() => { if (activeTab()?.url === NEWTAB && !document.hidden) { updateClock(); updateNtStats(); } }, 10000);

  // Eventi dal processo principale
  api.onShortcut(runShortcut);
  api.onOpenTab(({ url, background, private: priv }) => createTab(url, { background: !!background, afterActive: true, private: !!priv }));
  api.onSearch((q, priv) => createTab(toUrl(q), { afterActive: true, private: !!priv }));
  api.onPopupBlocked(({ url, page, wcId }) => {
    replay($('#btn-shield'), 'bump');
    const tab = tabs.find((t) => t.wcId === wcId);
    const site = hostOf(page || tab?.url || '');
    const actions = [['Apri comunque', () => createTab(url, { afterActive: true, private: !!tab?.private })]];
    if (site) {
      actions.push([`Consenti su ${site.replace(/^www\./, '')}`, async () => {
        await api.popup.allowSite(site);
        toast(`Finestre consentite su ${site.replace(/^www\./, '')}`);
        tab?.webview?.reload();
      }]);
    }
    toast(`Finestra pubblicitaria bloccata: ${hostOf(url) || 'sito sconosciuto'}`, actions);
  });
  // Pagina intera di pubblicità/truffe fermata dallo scudo: la scheda mostra "Pagina bloccata".
  api.onPageBlocked(({ wcId, url }) => {
    const tab = tabs.find((t) => t.wcId === wcId);
    if (!tab) return;
    tab.error = { code: -20, desc: 'ERR_BLOCKED_BY_CLIENT', url };
    tab.loading = false;
    tab.title = `Bloccata: ${hostOf(url)}`;
    renderTabs();
    if (tab.id === activeId) { updateErrorPage(); updateProgress(); }
  });
  // Un sito chiede di mandare notifiche: decide l'utente (la scelta resta salvata).
  api.onPermissionAsk(({ id, host }) => {
    const name = host.replace(/^www\./, '');
    toast(`${name} vuole mostrarti notifiche`, [
      ['Blocca', () => api.permission.answer(id, false, true)],
      ['Consenti', () => api.permission.answer(id, true, true), true],
    ], { ms: 25000, onTimeout: () => api.permission.answer(id, false, false) });
  });
  api.win.onFullscreen((on) => document.body.classList.toggle('fullscreen', on));
  api.settings.onChange((s) => { settings = s; applySettings(); });
  api.bookmarks.onChange((list) => { bookmarks = list; renderBookmarksBar(); updateStar(); });
  api.adblock.onStatus((st) => {
    shield = st;
    updateShield();
    // Aggiorna il pannello Scudo, ma non mentre si sta scrivendo nelle regole.
    if (currentPanel === 'shield' && document.activeElement?.id !== 'sh-rules') renderPanel();
  });
  api.adblock.onElementBlocked(({ host }) => toast(`Elemento bloccato su ${host}. Puoi annullare dal pannello Scudo → Regole personalizzate`));
  api.adblock.onBlocked(({ perTab, total }) => {
    shield.total = total;
    let bumped = false;
    for (const t of tabs) {
      if (t.wcId != null && perTab[t.wcId] !== undefined) {
        if (perTab[t.wcId] > t.blocked && t.id === activeId) bumped = true;
        t.blocked = perTab[t.wcId];
      }
    }
    updateShield();
    if (bumped) replay($('#btn-shield'), 'bump');
  });
  api.downloads.onUpdate((d, isNew) => {
    const btn = $('#btn-downloads');
    if (isNew) toast(`Download avviato: ${d.filename}`);
    if (d.state === 'progressing') {
      btn.classList.add('active');
      btn.classList.remove('done');
      const pct = d.total ? d.received / d.total : 0;
      btn.querySelector('.dl-ring circle').style.strokeDashoffset = String(97.4 * (1 - pct));
    } else {
      btn.classList.remove('active');
      if (d.state === 'completed') { btn.classList.add('done'); toast(`Download completato: ${d.filename}`); }
    }
    if (currentPanel === 'downloads') renderPanel();
  });
}

// ------------------------------------------------------------------ avvio

(async function init() {
  [settings, bookmarks, shield] = await Promise.all([api.settings.get(), api.bookmarks.get(), api.adblock.status()]);
  applySettings();
  renderBookmarksBar();
  bindUi();

  const initial = await api.app.initialUrls();
  const saved = settings.restoreSession ? (settings.session || []) : [];
  if (saved.length) {
    let activeTabId = null;
    for (const s of saved) {
      const t = createTab(s.url, { background: true, lazy: true, title: s.title, pinned: !!s.pinned });
      t.favicon = s.favicon || '';
      if (s.active) activeTabId = t.id;
    }
    activate(activeTabId || tabs[tabs.length - 1].id);
  }
  for (const u of initial) createTab(u);
  if (!tabs.length) createTab(NEWTAB);
  // Da qui in poi le nuove schede si aprono con l'animazione.
  requestAnimationFrame(() => { document.body.dataset.ready = '1'; });
})();
