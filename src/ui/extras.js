/* Neonix — funzioni extra: pausa schede, schermo diviso, prestazioni, modalità gioco,
   comandi rapidi. Condivide variabili e funzioni con app.js (caricato subito dopo). */
'use strict';

const RESTORE_URL = 'about:blank#neonix-ripristina=';
const PRIVATE_PARTITION = 'neonix-privata';

const fmtRam = (mb) => (mb >= 1024 ? `${(mb / 1024).toLocaleString('it-IT', { maximumFractionDigits: 1 })} GB` : `${Math.round(mb)} MB`);
const fmtPct = (n) => `${n.toLocaleString('it-IT', { maximumFractionDigits: 1 })}%`;

// ------------------------------------------------------------------ schede in pausa

let split = null; // schermo diviso: { a, b }, gli id delle due schede affiancate

const isAsleep = (t) => !t.webview && t.url !== NEWTAB;
const inSplit = (id) => !!split && (split.a === id || split.b === id);
const isVisibleTab = (id) => id === activeId || (inSplit(id) && inSplit(activeId));
const neverSleeps = (t) => {
  const h = hostOf(t.url);
  return (settings.sleepSkip || []).some((x) => h === x || h.endsWith(`.${x}`));
};

// Chiude il processo della scheda conservando cronologia, posizione e moduli.
async function sleepTab(t, force = false) {
  if (!t?.webview || !t.wcId || isVisibleTab(t.id) || t.loading || (!force && neverSleeps(t))) return false;
  const token = await api.tab.sleep(t.wcId, force);
  if (!token) return false;
  // Nel frattempo la scheda potrebbe essere stata riaperta o chiusa.
  if (isVisibleTab(t.id) || !t.webview || !tabs.includes(t)) { api.tab.forget(token); return false; }
  t.webview.remove();
  t.webview = null;
  t.wcId = null;
  t.sleepToken = token;
  t.audible = false;
  t.media = false;
  renderTabs();
  return true;
}

async function sleepAll() {
  let n = 0;
  for (const t of [...tabs]) if (await sleepTab(t)) n += 1;
  return n;
}

async function sleepOthers() {
  const n = await sleepAll();
  toast(n ? `${n} ${n === 1 ? 'scheda messa' : 'schede messe'} in pausa` : 'Nessuna scheda da mettere in pausa');
}

setInterval(() => {
  const min = Number(settings.sleepAfter ?? 15);
  if (!min) return;
  const limit = Date.now() - min * 60000;
  for (const t of tabs) if (t.webview && !isVisibleTab(t.id) && t.lastActive < limit) sleepTab(t);
}, 60000);

// ------------------------------------------------------------------ schede private

async function newPrivateTab() {
  await api.priv.open();
  createTab(NEWTAB, { private: true, title: 'Scheda privata' });
}

// Chiusa l'ultima scheda privata si cancellano cookie e cache di quella sessione.
function endPrivateIfDone() {
  setTimeout(() => { if (!tabs.some((t) => t.private)) api.priv.end(); }, 600);
}

// ------------------------------------------------------------------ schede fissate

const pinnedCount = () => tabs.filter((t) => t.pinned).length;

function togglePin(id) {
  const i = tabs.findIndex((t) => t.id === id);
  if (i < 0) return;
  const [t] = tabs.splice(i, 1);
  const at = pinnedCount(); // in fondo alle fissate, o subito dopo
  t.pinned = !t.pinned;
  tabs.splice(at, 0, t);
  renderTabs();
  saveSession();
}

// ------------------------------------------------------------------ schermo diviso

function layoutViews() {
  const on = inSplit(activeId);
  for (const t of tabs) {
    const c = t.webview?.classList;
    if (!c) continue;
    c.toggle('active', isVisibleTab(t.id));
    c.toggle('split-a', on && split.a === t.id);
    c.toggle('split-b', on && split.b === t.id);
    c.toggle('focused', on && t.id === activeId);
  }
  $('#split-bar').hidden = !on;
}

function startSplit(otherId) {
  const cur = activeTab();
  const other = tabs.find((t) => t.id === otherId);
  if (!cur || !other || cur === other || cur.url === NEWTAB || other.url === NEWTAB) {
    toast('Per dividere lo schermo servono due siti aperti');
    return;
  }
  split = { a: cur.id, b: other.id };
  $('#content').style.setProperty('--split', '50%');
  ensureWebview(other);
  layoutViews();
  renderTabs();
}

function endSplit() {
  split = null;
  layoutViews();
  renderTabs();
}

// Con una sola scheda da affiancare si fa subito; se sono tante si sceglie dall'elenco.
function toggleSplit() {
  if (inSplit(activeId)) { endSplit(); return; }
  const others = tabs.filter((t) => t.id !== activeId && t.url !== NEWTAB);
  if (activeTab()?.url === NEWTAB || !others.length) { toast('Per dividere lo schermo servono due siti aperti'); return; }
  if (others.length === 1) startSplit(others[0].id); else openPalette('split');
}

function bindSplitBar() {
  const bar = $('#split-bar');
  bar.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button')) return;
    bar.setPointerCapture(e.pointerId);
    document.body.classList.add('resizing'); // i siti non devono rubare il mouse
    const box = $('#content').getBoundingClientRect();
    const move = (ev) => {
      const pct = Math.max(20, Math.min(80, ((ev.clientX - box.left) / box.width) * 100));
      $('#content').style.setProperty('--split', `${pct}%`);
    };
    bar.addEventListener('pointermove', move);
    bar.addEventListener('lostpointercapture', () => {
      document.body.classList.remove('resizing');
      bar.removeEventListener('pointermove', move);
    }, { once: true });
  });
  $('#split-close').addEventListener('click', endSplit);
}

// ------------------------------------------------------------------ modalità gioco

let gameMode = false;

async function toggleGameMode() {
  gameMode = !gameMode;
  applyMotion();
  $('#btn-perf').classList.toggle('game', gameMode);
  if (currentPanel === 'perf') renderPanel();
  if (!gameMode) {
    await api.gameMode(false);
    toast('Modalità gioco disattivata');
    return;
  }
  const before = await api.perf([]);
  const n = await sleepAll();
  await api.gameMode(true);
  toast('Modalità gioco attiva: Neonix lascia spazio al gioco');
  if (n) setTimeout(async () => {
    const freed = before.mb - (await api.perf([])).mb;
    if (freed > 50) toast(`Liberati ${fmtRam(freed)} di RAM: ${n} ${n === 1 ? 'scheda' : 'schede'} in pausa`);
  }, 2500);
}

// ------------------------------------------------------------------ video staccato e schermata

async function togglePip() {
  const t = activeTab();
  if (!t?.wcId) { toast('Apri prima un video'); return; }
  if (await api.tab.pip(t.wcId) === 'none') toast('In questa pagina non c\'è un video da staccare');
}

async function takeScreenshot() {
  const t = activeTab();
  if (!t?.wcId) { toast('Apri prima un sito'); return; }
  const name = await api.tab.screenshot(t.wcId).catch(() => null);
  if (!name) { toast('Schermata non riuscita'); return; }
  replay($('#content'), 'flash');
  toast('Schermata copiata e salvata in Immagini, cartella Neonix');
}

// ------------------------------------------------------------------ pannello Prestazioni
// I dati si leggono solo a pannello aperto: da chiuso non costa niente.

const cpuTrail = [];
let perfTimer = null;
const SLEEP_OPTIONS = [[5, 'Dopo 5 minuti'], [15, 'Dopo 15 minuti'], [30, 'Dopo 30 minuti'], [60, 'Dopo un\'ora'], [0, 'Mai']];

function renderPerfPanel(body) {
  const opts = SLEEP_OPTIONS.map(([v, l]) => `<option value="${v}" ${Number(settings.sleepAfter ?? 15) === v ? 'selected' : ''}>${l}</option>`).join('');
  const skip = (settings.sleepSkip || []).map((h) => `<div class="wl-item"><span>${esc(h)}</span><button class="icon-btn small" data-skip="${esc(h)}" title="Togli dall'elenco">${icon('close')}</button></div>`).join('');
  body.innerHTML = `<div>
    <div class="set-row game-row ${gameMode ? 'on' : ''}">${icon('game')}<div class="p-text"><div class="p-title">Modalità gioco</div>
      <div class="p-sub">Mette in pausa le schede, ferma le animazioni e dà la precedenza al gioco</div></div>
      <label class="switch big"><input type="checkbox" id="pf-game" ${gameMode ? 'checked' : ''}><span></span></label></div>
    <div class="pf-box"><div class="pf-head"><span>Processore</span><b id="pf-cpu">0%</b></div><canvas id="pf-trail" height="56"></canvas></div>
    <div class="pf-box"><div class="pf-head"><span>Memoria di Neonix</span><b id="pf-ram">–</b></div>
      <div class="pf-bar"><i id="pf-mine"></i><i id="pf-other"></i></div><div class="p-sub" id="pf-sys"></div></div>
    <div class="p-group">Schede</div>
    <div id="pf-tabs"></div>
    <div class="p-actions pf-all"><button class="btn" id="pf-sleep">${icon('moon')}Metti in pausa le altre</button></div>
    <div class="p-group">Pausa automatica</div>
    <div class="set-row"><div><div class="p-title">Schede non usate</div><div class="p-sub">In pausa non consumano nulla e si riaprono dove le avevi lasciate</div></div><select id="pf-after">${opts}</select></div>
    <div class="set-row pf-skip"><div class="p-sub">Siti sempre attivi. Per aggiungerne uno: tasto destro sulla sua scheda.</div>${skip}</div>
  </div>`;
  body.querySelector('#pf-game').addEventListener('change', toggleGameMode);
  body.querySelector('#pf-sleep').addEventListener('click', () => sleepOthers().then(refreshPerf));
  body.querySelector('#pf-after').addEventListener('change', (e) => saveSetting({ sleepAfter: Number(e.target.value) }));
  body.querySelectorAll('[data-skip]').forEach((b) => b.addEventListener('click', async () => {
    await saveSetting({ sleepSkip: settings.sleepSkip.filter((h) => h !== b.dataset.skip) });
    renderPanel();
  }));
  body.querySelector('#pf-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button');
    const id = Number(e.target.closest('.p-item')?.dataset.id);
    if (!id) return;
    if (!b) { activate(id); closePanel(); return; }
    if (b.dataset.do === 'close') { closeTab(id); refreshPerf(); } else sleepTab(tabs.find((t) => t.id === id), true).then(refreshPerf);
  });
  refreshPerf();
}

async function refreshPerf() {
  clearTimeout(perfTimer);
  if (currentPanel !== 'perf') return;
  const p = await api.perf(tabs.map((t) => t.wcId).filter(Boolean));
  const list = $('#pf-tabs');
  if (currentPanel !== 'perf' || !list) return;
  cpuTrail.push(p.cpu);
  if (cpuTrail.length > 60) cpuTrail.shift();
  $('#pf-cpu').textContent = fmtPct(p.cpu);
  $('#pf-ram').textContent = fmtRam(p.mb);
  const used = p.ramTotal - p.ramFree;
  $('#pf-mine').style.width = `${(p.mb / p.ramTotal) * 100}%`;
  $('#pf-other').style.width = `${(Math.max(0, used - p.mb) / p.ramTotal) * 100}%`;
  $('#pf-sys').textContent = `In tutto il PC sta usando ${fmtRam(used)} su ${fmtRam(p.ramTotal)}`;
  drawTrail($('#pf-trail'));
  const rows = tabs.filter((t) => t.url !== NEWTAB)
    .map((t) => ({ t, m: t.wcId ? p.tabs[t.wcId] : null }))
    .sort((x, y) => (y.m?.mb || 0) - (x.m?.mb || 0));
  list.innerHTML = rows.map(({ t, m }) => `<div class="p-item ${m ? '' : 'asleep'}" data-id="${t.id}">${favImg(t.favicon)}
    <div class="p-text"><div class="p-title">${esc(t.title)}</div><div class="p-sub">${m ? `${fmtRam(m.mb)}, processore ${fmtPct(m.cpu)}` : 'In pausa'}</div></div>
    ${m && !isVisibleTab(t.id) ? `<button class="icon-btn small" data-do="sleep" title="Metti in pausa">${icon('moon')}</button>` : ''}
    <button class="icon-btn small" data-do="close" title="Chiudi scheda">${icon('close')}</button></div>`).join('') || '<div class="p-sub pf-none">Nessun sito aperto</div>';
  clearTimeout(perfTimer);
  perfTimer = setTimeout(refreshPerf, 2000);
}

function drawTrail(cv) {
  cv.width = cv.clientWidth;
  const w = cv.width;
  const h = cv.height;
  const g = cv.getContext('2d');
  const top = Math.max(10, ...cpuTrail) * 1.15;
  const x = (i) => w - (cpuTrail.length - 1 - i) * (w / 59);
  const y = (v) => h - 2 - (v / top) * (h - 6);
  const color = getComputedStyle(document.body).getPropertyValue('--a1');
  g.beginPath();
  cpuTrail.forEach((v, i) => (i ? g.lineTo(x(i), y(v)) : g.moveTo(x(i), y(v))));
  g.strokeStyle = color; g.lineWidth = 2; g.lineJoin = 'bevel'; g.stroke();
  g.lineTo(w, h); g.lineTo(x(0), h); g.closePath();
  g.globalAlpha = 0.14; g.fillStyle = color; g.fill();
}

// ------------------------------------------------------------------ comandi rapidi (Ctrl+Spazio)

const COMMANDS = [
  ['tab', 'Nuova scheda', 'new-tab', 'Ctrl+T'],
  ['mask', 'Nuova scheda privata', 'private-tab', 'Ctrl+Maiusc+N'],
  ['restore', 'Riapri scheda chiusa', 'reopen-tab', 'Ctrl+Maiusc+T'],
  ['game', 'Modalità gioco: attiva o disattiva', 'game-mode', 'Ctrl+Maiusc+G'],
  ['gauge', 'Prestazioni', 'performance', 'Ctrl+Maiusc+E'],
  ['split', 'Dividi lo schermo', 'split', ''],
  ['pip', 'Video in finestrella', 'pip', 'Ctrl+Maiusc+P'],
  ['camera', 'Schermata della pagina', 'screenshot', 'Ctrl+Maiusc+S'],
  ['moon', 'Metti in pausa le altre schede', 'sleep-others', ''],
  ['star', 'Preferiti', 'bookmarks', 'Ctrl+B'],
  ['history', 'Cronologia', 'history', 'Ctrl+H'],
  ['download', 'Download', 'downloads', 'Ctrl+J'],
  ['shield', 'Scudo anti-pubblicità', 'shield', ''],
  ['close', 'Blocca elemento nella pagina', 'pick-element', ''],
  ['search', 'Trova nella pagina', 'find', 'Ctrl+F'],
  ['expand', 'Schermo intero', 'fullscreen', 'F11'],
  ['gear', 'Opzioni', 'settings', ''],
];

let palItems = [];
let palSel = 0;
let palMode = 'all'; // 'split' = scelta della scheda da affiancare
let palToken = 0;

const paletteOpen = () => $('#palette').classList.contains('open');

function openPalette(mode = 'all') {
  closePops();
  closePanel();
  closeModal();
  palMode = mode;
  const inp = $('#pal-input');
  inp.value = '';
  inp.placeholder = mode === 'split' ? 'Quale scheda vuoi affiancare?' : 'Cerca comandi, schede, preferiti e cronologia';
  $('#palette').classList.add('open');
  $('#modal-scrim').classList.add('open');
  inp.focus();
  fillPalette();
}

function closePalette(refocus = true) {
  if (!paletteOpen()) return;
  $('#palette').classList.remove('open');
  $('#modal-scrim').classList.remove('open');
  if (refocus) activeTab()?.webview?.focus();
}

async function fillPalette() {
  const q = $('#pal-input').value.trim();
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hit = (...texts) => { const s = texts.join(' ').toLowerCase(); return words.every((w) => s.includes(w)); };
  const token = ++palToken;
  const tabRows = tabs.filter((t) => t.id !== activeId && t.url !== NEWTAB && hit(t.title, t.url)).map((t) => ({
    ico: favImg(t.favicon), title: t.title, sub: isAsleep(t) ? 'Scheda in pausa' : 'Scheda aperta',
    run: () => (palMode === 'split' ? startSplit(t.id) : activate(t.id)),
  }));
  let items = tabRows;
  if (palMode === 'all') {
    const cmds = COMMANDS.filter(([, l]) => hit(l)).map(([ic, title, act, kbd]) => ({ ico: icon(ic), title, sub: kbd, run: () => runShortcut(act) }));
    if (!q) items = [...cmds, ...tabRows];
    else {
      const seen = new Set(tabs.map((t) => t.url));
      const web = [];
      const add = (ic, list, max) => {
        for (const x of list) {
          if (web.length >= max) break;
          if (seen.has(x.url)) continue;
          seen.add(x.url);
          web.push({ ico: x.favicon ? favImg(x.favicon) : icon(ic), title: x.title || x.url, sub: hostOf(x.url), run: () => openFromPalette(x.url) });
        }
      };
      add('star', bookmarks.filter((b) => hit(b.title, b.url)), 4);
      const hist = await api.history.get(words[0], 80);
      if (token !== palToken) return;
      add('history', hist.filter((h) => hit(h.title || '', h.url)), 8);
      const site = siteSearch(q);
      items = [...cmds.slice(0, 5), ...tabRows.slice(0, 5), ...web,
        { ico: icon('search'), title: site ? site.text : q, sub: `Cerca con ${site ? site.name : engine().name}`, run: () => openFromPalette(toUrl(q)) }];
    }
  }
  palItems = items;
  palSel = 0;
  $('#pal-list').innerHTML = items.map((it, i) => `<div class="sugg ${i ? '' : 'sel'}" data-i="${i}">${it.ico}<span class="s-title">${esc(it.title)}</span><span class="s-url">${esc(it.sub)}</span></div>`).join('')
    || '<div class="p-empty">Nessun risultato</div>';
  $('#pal-list').scrollTop = 0;
}

function openFromPalette(url) {
  const t = activeTab();
  if (t?.url === NEWTAB) navigate(url); else createTab(url, { afterActive: true, private: !!t?.private });
}

function runPalette(i) {
  const it = palItems[i];
  if (!it) return;
  closePalette(false);
  it.run();
}

function markPalette(i, scroll) {
  palSel = i;
  [...$('#pal-list').children].forEach((el, k) => el.classList.toggle('sel', k === i));
  if (scroll) $('#pal-list').children[i]?.scrollIntoView({ block: 'nearest' });
}

// ------------------------------------------------------------------ dati sulla Nuova scheda

async function updateNtStats() {
  if (activeTab()?.url !== NEWTAB || $('#newtab').classList.contains('no-stats')) return;
  const p = await api.perf([]);
  $('#nt-ram').textContent = fmtRam(p.mb);
  $('#nt-sleep').textContent = String(tabs.filter(isAsleep).length);
}

// ------------------------------------------------------------------ eventi

function bindExtras() {
  bindSplitBar();
  const inp = $('#pal-input');
  inp.addEventListener('input', fillPalette);
  inp.addEventListener('keydown', (e) => {
    const n = palItems.length;
    if (e.key === 'ArrowDown' && n) { e.preventDefault(); markPalette((palSel + 1) % n, true); }
    if (e.key === 'ArrowUp' && n) { e.preventDefault(); markPalette((palSel - 1 + n) % n, true); }
    if (e.key === 'Enter') { e.preventDefault(); runPalette(palSel); }
  });
  const row = (e) => { const el = e.target.closest('.sugg'); return el ? Number(el.dataset.i) : -1; };
  $('#pal-list').addEventListener('mousemove', (e) => { const i = row(e); if (i >= 0 && i !== palSel) markPalette(i); });
  $('#pal-list').addEventListener('click', (e) => runPalette(row(e)));
  $('#btn-perf').addEventListener('click', () => openPanel('perf'));
  $('#btn-pip').addEventListener('click', togglePip);
  $('#nt-palette').addEventListener('click', () => openPalette());
}
