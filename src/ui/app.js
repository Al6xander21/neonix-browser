/* Neonix — logica dell'interfaccia */
'use strict';

const api = window.neonix;
const $ = (s) => document.querySelector(s);
const NEWTAB = 'neonix://newtab';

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

function toUrl(text) {
  const t = text.trim();
  if (!t) return null;
  if (/^(https?|file|about|data|view-source):/i.test(t)) return t;
  if (/^(localhost|\d{1,3}(\.\d{1,3}){3}|\[[0-9a-f:]+\])(:\d+)?(\/.*)?$/i.test(t)) return 'http://' + t;
  if (!/\s/.test(t) && /^[^/?#]+\.[a-z]{2,}(:\d+)?([/?#].*)?$/i.test(t)) return 'https://' + t;
  const eng = ENGINES[settings.searchEngine] || ENGINES.google;
  return eng.url + encodeURIComponent(t);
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
function toast(msg) {
  const el = $('#toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), 1800);
}

const activeTab = () => tabs.find((t) => t.id === activeId);

// ------------------------------------------------------------------ schede

function createTab(url = NEWTAB, { background = false, lazy = false, title, afterActive = false } = {}) {
  const tab = {
    id: nextId++, url, title: title || (url === NEWTAB ? 'Nuova scheda' : url), favicon: '', loading: false,
    webview: null, wcId: null, blocked: 0, audible: false, zoom: 0, error: null,
  };
  const idx = afterActive ? tabs.findIndex((t) => t.id === activeId) + 1 : tabs.length;
  tabs.splice(idx || tabs.length, 0, tab);
  if (!lazy && url !== NEWTAB) ensureWebview(tab);
  if (!background) activate(tab.id);
  renderTabs();
  saveSession();
  return tab;
}

function ensureWebview(tab) {
  if (tab.webview || tab.url === NEWTAB) return tab.webview;
  const wv = document.createElement('webview');
  wv.setAttribute('partition', 'persist:neonix');
  wv.setAttribute('allowpopups', '');
  wv.setAttribute('webpreferences', 'contextIsolation=yes, sandbox=yes');
  wv.src = tab.url;
  tab.webview = wv;
  bindWebview(tab, wv);
  $('#views').appendChild(wv);
  if (tab.id === activeId) wv.classList.add('active');
  return wv;
}

function bindWebview(tab, wv) {
  const isActive = () => tab.id === activeId;
  wv.addEventListener('did-attach', () => {
    try { tab.wcId = wv.getWebContentsId(); } catch { /* not yet */ }
  });
  wv.addEventListener('dom-ready', async () => {
    if (!tab.wcId) {
      try { tab.wcId = wv.getWebContentsId(); } catch { /* ignore */ }
    }
    if (tab.wcId) tab.blocked = await api.adblock.tabCount(tab.wcId);
    if (tab.zoom) wv.setZoomLevel(tab.zoom);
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
    api.history.add({ url: e.url, title: tab.title });
    if (isActive()) { updateAddress(); updateNav(); updateShield(); updateStar(); }
    saveSession();
  });
  wv.addEventListener('did-navigate-in-page', (e) => {
    if (!e.isMainFrame) return;
    tab.url = e.url;
    api.history.add({ url: e.url, title: tab.title, favicon: tab.favicon });
    if (isActive()) { updateAddress(); updateNav(); updateStar(); }
    saveSession();
  });
  wv.addEventListener('page-title-updated', (e) => {
    tab.title = e.title || tab.url;
    api.history.update(tab.url, { title: tab.title });
    renderTabs();
    if (isActive()) document.title = `${tab.title} — Neonix`;
  });
  wv.addEventListener('page-favicon-updated', (e) => {
    tab.favicon = e.favicons?.[0] || '';
    api.history.update(tab.url, { favicon: tab.favicon });
    renderTabs();
  });
  wv.addEventListener('did-fail-load', (e) => {
    if (!e.isMainFrame || e.errorCode === -3) return; // -3 = interrotto (normale)
    tab.error = { code: e.errorCode, desc: e.errorDescription, url: e.validatedURL };
    tab.loading = false;
    renderTabs();
    if (isActive()) { updateErrorPage(); updateProgress(); }
  });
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
  wv.addEventListener('media-started-playing', checkAudio);
  wv.addEventListener('media-paused', checkAudio);
  wv.addEventListener('enter-html-full-screen', () => document.body.classList.add('fullscreen'));
  wv.addEventListener('leave-html-full-screen', () => document.body.classList.remove('fullscreen'));
  wv.addEventListener('found-in-page', (e) => {
    const r = e.result;
    if (r.finalUpdate) $('#find-count').textContent = r.matches ? `${r.activeMatchOrdinal}/${r.matches}` : '0/0';
  });
  wv.addEventListener('close', () => closeTab(tab.id));
}

function activate(id) {
  const tab = tabs.find((t) => t.id === id);
  if (!tab) return;
  activeId = id;
  ensureWebview(tab);
  for (const t of tabs) t.webview?.classList.toggle('active', t.id === id);
  $('#newtab').classList.toggle('show', tab.url === NEWTAB);
  if (tab.url === NEWTAB) renderNewTab();
  document.title = `${tab.title} — Neonix`;
  closeFind();
  renderTabs();
  updateAddress();
  updateNav();
  updateProgress();
  updateShield();
  updateStar();
  updateErrorPage();
  if (tab.url === NEWTAB) setTimeout(() => $('#nt-input').focus(), 30);
  else tab.webview?.focus();
  saveSession();
}

function closeTab(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const tab = tabs[i];
  if (tab.url !== NEWTAB) closedStack.push({ url: tab.url, title: tab.title });
  if (closedStack.length > 25) closedStack.shift();

  const el = document.querySelector(`.tab[data-id="${id}"]`);
  tabs.splice(i, 1);
  const finish = () => {
    el?.remove();
    tab.webview?.remove();
    renderTabs();
  };
  if (el) { el.classList.add('closing'); setTimeout(finish, 200); } else finish();

  if (!tabs.length) {
    createTab(NEWTAB);
    return;
  }
  if (activeId === id) activate(tabs[Math.min(i, tabs.length - 1)].id);
  saveSession();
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
    tab.webview.classList.toggle('active', tab.id === activeId);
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
  tab.url = NEWTAB; tab.title = 'Nuova scheda'; tab.favicon = ''; tab.error = null; tab.loading = false; tab.blocked = 0;
  activate(tab.id);
}

function renderTabs() {
  const box = $('#tabs');
  const existing = new Map([...box.children].filter((c) => !c.classList.contains('closing')).map((c) => [Number(c.dataset.id), c]));
  const frag = [];
  for (const t of tabs) {
    let el = existing.get(t.id);
    if (!el) {
      el = document.createElement('div');
      el.className = 'tab';
      el.dataset.id = t.id;
      el.draggable = true;
      el.innerHTML = '<span class="tab-icon"></span><span class="tab-title"></span><svg class="tab-audio" hidden><use href="#i-sound"/></svg><button class="tab-close" title="Chiudi scheda (Ctrl+W)"><svg><use href="#i-close"/></svg></button>';
      el.addEventListener('mousedown', (e) => {
        if (e.button === 1) { e.preventDefault(); closeTab(t.id); } else if (e.button === 0 && !e.target.closest('.tab-close')) activate(t.id);
      });
      el.querySelector('.tab-close').addEventListener('click', (e) => { e.stopPropagation(); closeTab(t.id); });
      el.addEventListener('dblclick', (e) => e.stopPropagation());
      // L'animazione di entrata va fatta una volta sola, anche se la scheda viene spostata.
      el.addEventListener('animationend', () => el.classList.add('entered'), { once: true });
      bindTabDrag(el);
    }
    el.classList.toggle('active', t.id === activeId);
    const iconEl = el.querySelector('.tab-icon');
    const iconKey = t.loading ? 'loading' : (t.favicon || (t.url === NEWTAB ? 'logo' : 'globe'));
    if (iconEl.dataset.key !== iconKey) {
      iconEl.dataset.key = iconKey;
      if (t.loading) iconEl.innerHTML = '<span class="spinner"></span>';
      else if (t.favicon) iconEl.innerHTML = favImg(t.favicon);
      else if (t.url === NEWTAB) iconEl.innerHTML = '<svg><use href="#logo"/></svg>';
      else iconEl.innerHTML = icon('globe');
    }
    el.querySelector('.tab-title').textContent = t.title;
    el.title = t.title;
    el.querySelector('.tab-audio').hidden = !t.audible;
    frag.push(el);
  }
  // Sposta solo gli elementi fuori posto: reinserirli tutti farebbe ripartire
  // l'animazione di apertura a ogni aggiornamento (effetto "lampeggio").
  frag.forEach((el, i) => {
    if (box.children[i] !== el) box.insertBefore(el, box.children[i] || null);
  });
  for (const [id, el] of existing) if (!tabs.some((t) => t.id === id)) el.remove();
  const available = $('#titlebar').clientWidth - 150 - 34 - 40 - 16;
  const narrow = tabs.length > 0 && available / tabs.length < 90;
  for (const el of box.children) el.classList.toggle('narrow', narrow);
}

// Riordino delle schede con trascinamento
let dragId = null;
function bindTabDrag(el) {
  el.addEventListener('dragstart', (e) => { dragId = Number(el.dataset.id); el.classList.add('dragging'); e.dataTransfer.effectAllowed = 'move'; });
  el.addEventListener('dragend', () => { el.classList.remove('dragging'); dragId = null; saveSession(); });
  el.addEventListener('dragover', (e) => {
    e.preventDefault();
    const overId = Number(el.dataset.id);
    if (dragId == null || overId === dragId) return;
    const from = tabs.findIndex((t) => t.id === dragId);
    const to = tabs.findIndex((t) => t.id === overId);
    const [moved] = tabs.splice(from, 1);
    tabs.splice(to, 0, moved);
    renderTabs();
  });
}

let sessionTimer;
function saveSession() {
  clearTimeout(sessionTimer);
  sessionTimer = setTimeout(() => {
    const list = tabs.filter((t) => t.url !== NEWTAB).map((t) => ({ url: t.url, title: t.title, active: t.id === activeId }));
    api.session.save(list);
  }, 500);
}

// ------------------------------------------------------------------ barra strumenti

function updateAddress() {
  const t = activeTab();
  const input = $('#address');
  if (document.activeElement !== input) input.value = displayUrl(t?.url);
  const si = $('#site-icon');
  const secure = t && t.url.startsWith('https://');
  si.classList.toggle('secure', !!secure);
  si.innerHTML = icon(t && t.url !== NEWTAB ? (secure ? 'lock' : 'globe') : 'search');
  si.title = secure ? 'Connessione sicura (HTTPS)' : (t && t.url.startsWith('http://') ? 'Connessione non sicura' : '');
}

function updateNav() {
  const t = activeTab();
  const wv = t?.webview;
  let back = false, fwd = false;
  try { back = !!wv && wv.canGoBack(); fwd = !!wv && wv.canGoForward(); } catch { /* not ready */ }
  $('#btn-back').disabled = !back && !(t && t.url !== NEWTAB);
  $('#btn-fwd').disabled = !fwd;
  const reload = $('#btn-reload');
  reload.innerHTML = icon(t?.loading ? 'stop' : 'reload');
  reload.title = t?.loading ? 'Interrompi' : 'Ricarica (F5)';
}

function updateProgress() {
  const p = $('#progress');
  const t = activeTab();
  if (t?.loading) { p.classList.remove('done'); p.classList.add('loading'); } else if (p.classList.contains('loading')) {
    p.classList.remove('loading'); p.classList.add('done');
  }
}

function updateErrorPage() {
  const t = activeTab();
  const ep = $('#errorpage');
  if (!t?.error) { ep.hidden = true; return; }
  ep.hidden = false;
  $('#err-code').textContent = String(t.error.desc || 'ERRORE').replace(/^ERR_/, '').replace(/_/g, ' ');
  $('#err-desc').textContent = `Impossibile caricare ${t.error.url || t.url}. Controlla la connessione o l'indirizzo e riprova.`;
}

function updateStar() {
  const t = activeTab();
  const on = !!t && bookmarks.some((b) => b.url === t.url);
  const star = $('#btn-star');
  star.classList.toggle('on', on);
  star.hidden = !t || t.url === NEWTAB;
  star.title = on ? 'Rimuovi dai preferiti' : 'Aggiungi ai preferiti (Ctrl+D)';
}

async function toggleBookmark() {
  const t = activeTab();
  if (!t || t.url === NEWTAB) return;
  const was = bookmarks.some((b) => b.url === t.url);
  bookmarks = await api.bookmarks.toggle({ url: t.url, title: t.title, favicon: t.favicon });
  updateStar();
  renderBookmarksBar();
  const star = $('#btn-star');
  star.classList.remove('pop'); void star.offsetWidth; star.classList.add('pop');
  toast(was ? 'Rimosso dai preferiti' : '★ Aggiunto ai preferiti');
}

function renderBookmarksBar() {
  const bar = $('#bookmarks-bar');
  document.body.classList.toggle('no-bbar', !settings.showBookmarksBar);
  if (!bookmarks.length) {
    bar.innerHTML = '<span class="bm-hint">Premi ★ nella barra degli indirizzi per salvare qui i tuoi siti preferiti</span>';
    return;
  }
  bar.innerHTML = bookmarks.map((b, i) => `<button class="bm-chip" data-i="${i}" title="${esc(b.title)}\n${esc(b.url)}">${favImg(b.favicon)}<span>${esc(b.title)}</span></button>`).join('');
  bar.querySelectorAll('.bm-chip').forEach((el) => {
    const b = bookmarks[Number(el.dataset.i)];
    el.addEventListener('click', (e) => (e.ctrlKey ? createTab(b.url, { background: true }) : navigate(b.url)));
    el.addEventListener('auxclick', (e) => { if (e.button === 1) createTab(b.url, { background: true }); });
  });
}

// ------------------------------------------------------------------ suggerimenti barra indirizzi

let suggItems = [];
let suggSel = -1;
let suggToken = 0;

async function updateSuggestions() {
  const input = $('#address');
  const q = input.value.trim();
  const box = $('#suggestions');
  if (!q) { box.classList.remove('open'); suggItems = []; return; }
  const token = ++suggToken;
  const hist = await api.history.get(q, 60);
  if (token !== suggToken) return;
  const ql = q.toLowerCase();
  const seen = new Set();
  const items = [];
  const direct = toUrl(q);
  const isSearch = direct.startsWith((ENGINES[settings.searchEngine] || ENGINES.google).url);
  items.push({ kind: isSearch ? 'search' : 'go', url: direct, title: isSearch ? `Cerca “${q}”` : q, sub: isSearch ? (ENGINES[settings.searchEngine] || ENGINES.google).name : 'Vai al sito' });
  for (const b of bookmarks) {
    if (items.length >= 7) break;
    if ((b.url.toLowerCase().includes(ql) || b.title.toLowerCase().includes(ql)) && !seen.has(b.url)) {
      seen.add(b.url); items.push({ kind: 'bookmark', url: b.url, title: b.title, sub: b.url, favicon: b.favicon });
    }
  }
  for (const h of hist) {
    if (items.length >= 7) break;
    if (seen.has(h.url)) continue;
    seen.add(h.url); items.push({ kind: 'history', url: h.url, title: h.title, sub: h.url, favicon: h.favicon });
  }
  suggItems = items;
  suggSel = 0;
  box.innerHTML = items.map((it, i) => `
    <div class="sugg${i === 0 ? ' sel' : ''}" data-i="${i}">
      ${it.kind === 'search' ? icon('search') : it.kind === 'bookmark' ? icon('star') : it.kind === 'go' ? icon('globe') : favImg(it.favicon)}
      <span class="s-title">${esc(it.title)}</span><span class="s-url">${esc(it.sub)}</span>
    </div>`).join('');
  box.querySelectorAll('.sugg').forEach((el) => el.addEventListener('mousedown', (e) => {
    e.preventDefault();
    const it = suggItems[Number(el.dataset.i)];
    closeSuggestions();
    navigate(it.url);
    $('#address').blur();
  }));
  box.classList.add('open');
}

function closeSuggestions() { $('#suggestions').classList.remove('open'); suggItems = []; suggSel = -1; }

function moveSugg(d) {
  if (!suggItems.length) return;
  suggSel = (suggSel + d + suggItems.length) % suggItems.length;
  document.querySelectorAll('.sugg').forEach((el, i) => el.classList.toggle('sel', i === suggSel));
}

// ------------------------------------------------------------------ scudo adblock

function updateShield() {
  const t = activeTab();
  const btn = $('#btn-shield');
  const siteOff = !!t && isWhitelisted(t.url);
  btn.classList.toggle('on', shield.enabled && !siteOff);
  btn.classList.toggle('site-off', shield.enabled && siteOff);
  btn.querySelector('use').setAttribute('href', shield.enabled && !siteOff ? '#i-shield' : '#i-shield-off');
  const count = t && t.url !== NEWTAB ? t.blocked : 0;
  $('#shield-count').textContent = shield.enabled && !siteOff ? fmtNum(count) : 'OFF';
  btn.title = !shield.enabled ? 'Blocco pubblicità disattivato' : siteOff ? 'Blocco disattivato su questo sito' : `Blocco pubblicità attivo — ${count} bloccati in questa pagina`;
  $('#nt-blocked').textContent = fmtNum(shield.total);
  if (!$('#shield-pop').hidden) renderShieldPop();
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

function toggleShieldPop(force) {
  const pop = $('#shield-pop');
  const show = force ?? pop.hidden;
  if (!show) { pop.hidden = true; return; }
  const r = $('#btn-shield').getBoundingClientRect();
  pop.style.top = `${r.bottom + 8}px`;
  pop.style.left = `${Math.max(8, Math.min(window.innerWidth - 328, r.right - 320))}px`;
  pop.hidden = false;
  renderShieldPop();
}

function reloadActive() {
  const t = activeTab();
  if (t?.webview) { t.blocked = 0; t.webview.reload(); }
}

// ------------------------------------------------------------------ nuova scheda

function renderNewTab() {
  const eng = ENGINES[settings.searchEngine] || ENGINES.google;
  $('#nt-engine').textContent = eng.name;
  const list = (bookmarks.length ? bookmarks : DEFAULT_TILES).slice(0, 12);
  $('#nt-tiles').innerHTML = list.map((b, i) => {
    const letter = esc((b.title || hostOf(b.url) || '?').trim()[0]?.toUpperCase() || '?');
    const [c1, c2] = Object.values(ACCENTS)[i % 6];
    return `<button class="tile" data-url="${esc(b.url)}" title="${esc(b.url)}">
      <span class="t-ico" style="${b.favicon ? '' : `background:linear-gradient(135deg,${c1}55,${c2}55)`}">${b.favicon ? favImg(b.favicon) : letter}</span>
      <span class="t-name">${esc(b.title || hostOf(b.url))}</span></button>`;
  }).join('');
  $('#nt-tiles').querySelectorAll('.tile').forEach((el) => el.addEventListener('click', () => navigate(el.dataset.url)));
  $('#nt-blocked').textContent = fmtNum(shield.total);
  updateClock();
}

function updateClock() {
  const d = new Date();
  $('#nt-clock').textContent = `${d.toLocaleDateString('it-IT', { weekday: 'long', day: 'numeric', month: 'long' }).toUpperCase()}  ·  ${d.toLocaleTimeString('it-IT', { hour: '2-digit', minute: '2-digit' })}`;
}

// ------------------------------------------------------------------ pannello laterale

let currentPanel = null;

function openPanel(name) {
  if (currentPanel === name && $('#panel').classList.contains('open')) { closePanel(); return; }
  currentPanel = name;
  toggleShieldPop(false);
  document.querySelectorAll('.panel-tabs button[data-panel]').forEach((b) => b.classList.toggle('active', b.dataset.panel === name));
  $('#panel').classList.add('open');
  $('#panel').setAttribute('aria-hidden', 'false');
  $('#scrim').hidden = false;
  renderPanel();
}

function closePanel() {
  currentPanel = null;
  $('#panel').classList.remove('open');
  $('#panel').setAttribute('aria-hidden', 'true');
  $('#scrim').hidden = true;
}

function renderPanel() {
  const body = $('#panel-body');
  if (currentPanel === 'bookmarks') renderBookmarksPanel(body);
  else if (currentPanel === 'history') renderHistoryPanel(body);
  else if (currentPanel === 'downloads') renderDownloadsPanel(body);
  else if (currentPanel === 'settings') renderSettingsPanel(body);
}

function renderBookmarksPanel(body) {
  if (!bookmarks.length) {
    body.innerHTML = `<div class="p-empty">${icon('star')}<p>Nessun preferito ancora.<br>Apri un sito e premi ★ (o Ctrl+D).</p></div>`;
    return;
  }
  body.innerHTML = bookmarks.map((b, i) => `
    <div class="p-item" data-i="${i}">${favImg(b.favicon)}
      <div class="p-text"><div class="p-title">${esc(b.title)}</div><div class="p-sub">${esc(b.url)}</div></div>
      <button class="icon-btn small" data-del="${i}" title="Rimuovi">${icon('close')}</button>
    </div>`).join('');
  body.querySelectorAll('.p-item').forEach((el) => el.addEventListener('click', async (e) => {
    const b = bookmarks[Number(el.dataset.i)];
    if (e.target.closest('[data-del]')) {
      bookmarks = await api.bookmarks.remove(b.url);
      renderPanel(); renderBookmarksBar(); updateStar();
      return;
    }
    navigate(b.url); closePanel();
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
    ${items || '<div class="p-empty">Nessun risultato</div>'}`;
  const search = body.querySelector('#hist-search');
  if (keepFocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
  search.addEventListener('input', () => { historyQuery = search.value; renderHistoryPanel(body, true); });
  body.querySelector('#hist-clear').addEventListener('click', async () => {
    if (!confirm('Cancellare tutta la cronologia?')) return;
    await api.history.clear(); renderPanel(); toast('Cronologia cancellata');
  });
  body.querySelectorAll('.p-item').forEach((el) => el.addEventListener('click', async (e) => {
    if (e.target.closest('[data-del]')) { await api.history.remove(Number(el.dataset.time)); el.remove(); return; }
    if (e.ctrlKey) createTab(el.dataset.url, { background: true }); else { navigate(el.dataset.url); closePanel(); }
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
    ${rows || `<div class="p-empty">${icon('download')}<p>Nessun download</p></div>`}`;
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

function renderSettingsPanel(body) {
  const engOpts = Object.entries(ENGINES).map(([k, v]) => `<option value="${k}" ${settings.searchEngine === k ? 'selected' : ''}>${v.name}</option>`).join('');
  const sw = Object.entries(ACCENTS).map(([k, [c1, c2]]) => `<button class="swatch ${settings.accent === k ? 'sel' : ''}" data-accent="${k}" title="${ACCENT_NAMES[k]}"
     style="background:${k === 'rgb' ? 'conic-gradient(red,yellow,lime,cyan,blue,magenta,red)' : `linear-gradient(135deg,${c1},${c2})`}"></button>`).join('');
  const wl = shield.whitelist.length
    ? shield.whitelist.map((h) => `<div class="wl-item"><span>${esc(h)}</span><button class="icon-btn small" data-wl="${esc(h)}" title="Riattiva il blocco">${icon('close')}</button></div>`).join('')
    : '<div class="p-sub" style="margin-top:6px">Nessun sito escluso.</div>';
  body.innerHTML = `
    <div class="p-group">Blocco pubblicità</div>
    <div class="set-row"><div><div class="p-title">Blocca pubblicità e tracker</div><div class="p-sub">Liste EasyList, EasyList Italia, uBlock e EasyPrivacy</div></div>
      <label class="switch"><input type="checkbox" id="set-adblock" ${shield.enabled ? 'checked' : ''}><span></span></label></div>
    <div class="set-row" style="display:block"><div class="p-title">Siti in cui il blocco è disattivato</div>${wl}</div>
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
    <div class="set-row"><div><div class="p-title">Cancella dati di navigazione</div><div class="p-sub">Cookie, cache, accessi ai siti e cronologia</div></div>
      <button class="btn danger" id="set-clear">Cancella</button></div>
    <div class="p-group">Aggiornamenti</div>
    <div class="set-row" style="display:block">
      <div style="display:flex;align-items:center;justify-content:space-between;gap:12px">
        <div><div class="p-title">Neonix ${esc(updateState.current || '')}</div><div class="p-sub" id="upd-text">${esc(updateText())}</div></div>
        <button class="btn ${updateState.status === 'ready' ? 'primary' : ''}" id="upd-action" ${updateState.supported === false || updateState.status === 'downloading' || updateState.status === 'checking' ? 'disabled' : ''}>
          ${updateState.status === 'ready' ? 'Aggiorna ora' : 'Controlla'}</button>
      </div>
      ${updateState.status === 'downloading' ? `<div class="upd-bar"><div style="width:${updateState.percent || 0}%"></div></div>` : ''}
    </div>`;
  body.querySelector('#upd-action').addEventListener('click', () => (updateState.status === 'ready' ? installUpdate() : api.update.check()));
  body.querySelector('#set-adblock').addEventListener('change', (e) => setGlobalShield(e.target.checked));
  body.querySelectorAll('[data-wl]').forEach((el) => el.addEventListener('click', async () => {
    shield = await api.adblock.setSite(el.dataset.wl, true);
    updateShield(); renderPanel();
  }));
  body.querySelectorAll('[data-accent]').forEach((el) => el.addEventListener('click', () => saveSetting({ accent: el.dataset.accent })));
  body.querySelector('#set-bbar').addEventListener('change', (e) => saveSetting({ showBookmarksBar: e.target.checked }));
  body.querySelector('#set-anim').addEventListener('change', (e) => saveSetting({ animations: e.target.checked }));
  body.querySelector('#set-engine').addEventListener('change', (e) => saveSetting({ searchEngine: e.target.value }));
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

function applySettings() {
  document.body.className = document.body.className.replace(/accent-\S+/g, '').trim();
  document.body.classList.add(`accent-${settings.accent || 'cyber'}`);
  document.body.classList.toggle('no-anim', settings.animations === false);
  document.body.classList.toggle('no-bbar', !settings.showBookmarksBar);
  if (activeTab()?.url === NEWTAB) renderNewTab();
}

async function setGlobalShield(on) {
  shield = await api.adblock.setGlobal(on);
  updateShield();
  toast(on ? '🛡 Blocco pubblicità attivato' : 'Blocco pubblicità disattivato');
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
  if (ready && btn.hidden) toast(`✨ Neonix ${updateState.version} è pronto: clicca "Aggiorna Neonix"`);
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
  $('#findbar').hidden = false;
  const inp = $('#find-input');
  inp.focus(); inp.select();
  if (inp.value) t.webview.findInPage(inp.value);
}
function closeFind() {
  if ($('#findbar').hidden) return;
  $('#findbar').hidden = true;
  $('#find-count').textContent = '';
  tabs.forEach((t) => { try { t.webview?.stopFindInPage('clearSelection'); } catch { /* ignore */ } });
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
  toast(`Zoom ${Math.round(1.2 ** t.zoom * 100)}%`);
}

function runShortcut(name) {
  const t = activeTab();
  switch (name) {
    case 'new-tab': createTab(NEWTAB); break;
    case 'close-tab': if (t) closeTab(t.id); break;
    case 'reopen-tab': reopenTab(); break;
    case 'focus-address': $('#address').focus(); $('#address').select(); break;
    case 'reload': reloadActive(); break;
    case 'find': openFind(); break;
    case 'bookmark': toggleBookmark(); break;
    case 'bookmarks': openPanel('bookmarks'); break;
    case 'history': openPanel('history'); break;
    case 'downloads': openPanel('downloads'); break;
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
  if (ctrl && e.shiftKey && k === 't') return 'reopen-tab';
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
  $('#titlebar').addEventListener('dblclick', (e) => { if (e.target.id === 'tabs' || e.target.classList.contains('drag-spacer')) createTab(NEWTAB); });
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
  $('#btn-home').addEventListener('click', () => goHome());
  $('#btn-star').addEventListener('click', toggleBookmark);
  $('#btn-shield').addEventListener('click', (e) => { e.stopPropagation(); toggleShieldPop(); });
  $('#btn-downloads').addEventListener('click', () => { $('#btn-downloads').classList.remove('done'); openPanel('downloads'); });
  $('#btn-update').addEventListener('click', installUpdate);
  api.update.onState((s) => { updateState = { ...updateState, ...s }; renderUpdate(); });
  api.update.state().then((s) => { updateState = s; renderUpdate(); });
  $('#btn-menu').addEventListener('click',() => openPanel(currentPanel || 'bookmarks'));
  $('#panel-close').addEventListener('click', closePanel);
  $('#scrim').addEventListener('click', closePanel);
  document.querySelectorAll('.panel-tabs button[data-panel]').forEach((b) => b.addEventListener('click', () => {
    currentPanel = b.dataset.panel;
    document.querySelectorAll('.panel-tabs button[data-panel]').forEach((x) => x.classList.toggle('active', x === b));
    renderPanel();
  }));

  // Barra indirizzi
  const addr = $('#address');
  addr.addEventListener('focus', () => { $('#omnibox').classList.add('focus'); setTimeout(() => addr.select(), 0); });
  addr.addEventListener('blur', () => { $('#omnibox').classList.remove('focus'); closeSuggestions(); updateAddress(); });
  addr.addEventListener('input', updateSuggestions);
  addr.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); moveSugg(1); } else if (e.key === 'ArrowUp') { e.preventDefault(); moveSugg(-1); } else if (e.key === 'Enter') {
      e.preventDefault();
      const it = suggItems[suggSel];
      const value = addr.value;
      closeSuggestions();
      if (e.altKey) createTab(toUrl(it ? it.url : value)); else navigate(it ? it.url : value);
      addr.blur();
    } else if (e.key === 'Escape') {
      closeSuggestions(); addr.value = displayUrl(activeTab()?.url); addr.blur(); activeTab()?.webview?.focus();
    }
  });

  // Ricerca nella nuova scheda
  $('#nt-search').addEventListener('submit', (e) => {
    e.preventDefault();
    const v = $('#nt-input').value;
    $('#nt-input').value = '';
    navigate(v);
  });

  // Popover scudo
  $('#shield-pop').addEventListener('click', (e) => e.stopPropagation());
  $('#sp-global').addEventListener('change', (e) => setGlobalShield(e.target.checked));
  $('#sp-site').addEventListener('change', async (e) => {
    const host = hostOf(activeTab()?.url || '');
    if (!host) return;
    shield = await api.adblock.setSite(host, e.target.checked);
    updateShield();
    toast(e.target.checked ? `Blocco riattivato su ${host}` : `Pubblicità consentite su ${host}`);
    reloadActive();
  });
  $('#sp-update').addEventListener('click', async (e) => {
    e.target.disabled = true;
    e.target.textContent = 'Aggiorno…';
    shield = await api.adblock.updateLists();
    e.target.disabled = false;
    e.target.textContent = 'Aggiorna liste';
    renderShieldPop();
    toast(shield.ready ? 'Liste filtri aggiornate' : 'Aggiornamento non riuscito');
  });
  document.addEventListener('click', () => toggleShieldPop(false));
  window.addEventListener('blur', () => setTimeout(() => { if (document.activeElement?.tagName === 'WEBVIEW') toggleShieldPop(false); }, 0));

  // Trova
  $('#find-input').addEventListener('input', (e) => {
    const t = activeTab();
    if (!t?.webview) return;
    if (e.target.value) t.webview.findInPage(e.target.value); else { t.webview.stopFindInPage('clearSelection'); $('#find-count').textContent = ''; }
  });
  $('#find-input').addEventListener('keydown', (e) => {
    if (e.key === 'Enter') findStep(!e.shiftKey);
    if (e.key === 'Escape') closeFind();
  });
  $('#find-next').addEventListener('click', () => findStep(true));
  $('#find-prev').addEventListener('click', () => findStep(false));
  $('#find-close').addEventListener('click', closeFind);
  $('#err-retry').addEventListener('click', () => { const t = activeTab(); if (t) { t.error = null; updateErrorPage(); t.webview ? t.webview.reload() : navigate(t.url); } });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { toggleShieldPop(false); if ($('#panel').classList.contains('open')) closePanel(); }
    const sc = shortcutFromEvent(e);
    if (sc) { e.preventDefault(); runShortcut(sc); }
  });
  window.addEventListener('resize', () => renderTabs());
  setInterval(() => { if (activeTab()?.url === NEWTAB) updateClock(); }, 15000);

  // Eventi dal processo principale
  api.onShortcut(runShortcut);
  api.onOpenTab(({ url, background }) => createTab(url, { background: !!background, afterActive: true }));
  api.onSearch((q) => createTab(toUrl(q), { afterActive: true }));
  api.win.onFullscreen((on) => document.body.classList.toggle('fullscreen', on));
  api.settings.onChange((s) => { settings = s; applySettings(); });
  api.bookmarks.onChange((list) => { bookmarks = list; renderBookmarksBar(); updateStar(); });
  api.adblock.onStatus((st) => { shield = st; updateShield(); });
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
    if (bumped) { const b = $('#btn-shield'); b.classList.remove('bump'); void b.offsetWidth; b.classList.add('bump'); }
  });
  api.downloads.onUpdate((d, isNew) => {
    const btn = $('#btn-downloads');
    if (isNew) toast(`⬇ Download avviato: ${d.filename}`);
    if (d.state === 'progressing') {
      btn.classList.add('active');
      const pct = d.total ? d.received / d.total : 0;
      btn.querySelector('.dl-ring circle').style.strokeDashoffset = String(97.4 * (1 - pct));
    } else {
      btn.classList.remove('active');
      if (d.state === 'completed') { btn.classList.add('done'); toast(`✔ Download completato: ${d.filename}`); }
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
      const t = createTab(s.url, { background: true, lazy: true, title: s.title });
      if (s.active) activeTabId = t.id;
    }
    activate(activeTabId || tabs[tabs.length - 1].id);
  }
  for (const u of initial) createTab(u);
  if (!tabs.length) createTab(NEWTAB);
})();
