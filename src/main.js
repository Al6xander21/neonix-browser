// Neonix Browser — processo principale (Electron)
const {
  app, BrowserWindow, ipcMain, session, Menu, clipboard, shell, webContents, nativeTheme, utilityProcess, net,
  dialog, nativeImage,
} = require('electron');
const path = require('path');
const fs = require('fs');
const {
  ElectronBlocker, adsLists, adsAndTrackingLists, fullLists, Request, fetchResources, fromElectronDetails,
} = require('@ghostery/adblocker-electron');
const crypto = require('crypto');
const { parse: parseDomain } = require('tldts-experimental');
const Store = require('./store');
const { PICKER_CODE } = require('./picker');
const { setupUpdater } = require('./updater');
const { setupTools } = require('./tools');

const PARTITION = 'persist:neonix';
const PRIVATE_PARTITION = 'neonix-privata'; // senza "persist:" resta solo in memoria
const FRAME_COLOR = '#080c14'; // come --frame in style.css
const APP_NAME = 'Neonix';
const LISTS_MAX_AGE = 3 * 24 * 60 * 60 * 1000; // aggiorna le liste ogni 3 giorni

// ------------------------------------------------------------------ liste filtri
// Gruppi di liste attivabili dal pannello Scudo (EasyList, uBlock Origin, AdGuard).
const AG = (n) => `https://filters.adtidy.org/extension/ublock/filters/${n}.txt`;
const pick = (lists, name) => lists.filter((u) => u.endsWith(name));
const FILTER_GROUPS = {
  // pubblicità + popup (EasyList, uBlock, AdGuard Base/Popup) + siti di truffe e phishing
  ads: [...adsLists, AG('2_without_easylist'), AG(19), 'https://malware-filter.gitlab.io/malware-filter/phishing-filter-ag.txt'],
  italian: ['https://easylist-downloads.adblockplus.org/easylistitaly.txt'],
  tracking: [...adsAndTrackingLists.filter((u) => !adsLists.includes(u)), AG(3)], // EasyPrivacy, uBlock Privacy, AdGuard Tracking
  cookies: [...pick(fullLists, 'easylist-cookie.txt'), ...pick(fullLists, 'annoyances-cookies.txt'), AG(18)],
  annoyances: [...pick(fullLists, 'annoyances-others.txt'), AG(21), AG(22)], // finestre "iscriviti", chat, widget
  social: [AG(4)], // pulsanti e widget dei social
};
const DEFAULT_FILTERS = { ads: true, italian: true, tracking: true, cookies: false, annoyances: false, social: false };
const DEFAULT_PRIVACY = { params: true, gpc: true, popups: true };
// Liste da cui si ricavano i siti da non aprire affatto (pubblicità, popup, truffe): non quelle
// sul tracciamento, che contengono anche siti visitabili.
const STRICT_LISTS = new Set([...FILTER_GROUPS.ads, ...FILTER_GROUPS.italian]);

function filterChoice() {
  return { ...DEFAULT_FILTERS, ...(settings.get().filters || {}), ads: true };
}
function privacyChoice() {
  return { ...DEFAULT_PRIVACY, ...(settings.get().privacy || {}) };
}
function enabledLists() {
  const f = filterChoice();
  return [...new Set(Object.keys(FILTER_GROUPS).filter((k) => f[k]).flatMap((k) => FILTER_GROUPS[k]))];
}

// Parametri di tracciamento rimossi dagli indirizzi (come la "modalità invisibile" degli adblock).
const TRACKING_PARAMS = /^(utm_[a-z_]+|fbclid|gclid|gclsrc|dclid|gbraid|wbraid|msclkid|yclid|twclid|ttclid|igshid|igsh|mc_cid|mc_eid|_hsenc|_hsmi|mkt_tok|vero_id|oly_anon_id|oly_enc_id|rb_clickid|s_cid|wickedid|__s|_openstat|spm|scm)$/i;
function stripTracking(url) {
  try {
    const u = new URL(url);
    if (!/^https?:$/.test(u.protocol) || !u.search) return null;
    let changed = false;
    for (const key of [...u.searchParams.keys()]) {
      if (TRACKING_PARAMS.test(key)) { u.searchParams.delete(key); changed = true; }
    }
    return changed ? u.toString() : null;
  } catch { return null; }
}

app.setName(APP_NAME);
nativeTheme.themeSource = 'dark';
// Gli script anti-pubblicità a volte falliscono su pagine che cambiano mentre vengono
// iniettati: è innocuo, quindi non riempiamo il log con questi avvisi.
process.on('unhandledRejection', (reason) => {
  if (!/Script failed to execute/.test(String(reason))) console.error(reason);
});
// Un errore imprevisto in background non deve aprire finestre di errore tecniche:
// lo registriamo e Neonix continua a funzionare.
process.on('uncaughtException', (err) => {
  console.error('Errore imprevisto:', err);
  try {
    fs.appendFileSync(path.join(app.getPath('userData'), 'errori.log'), `${new Date().toISOString()} ${err && err.stack ? err.stack : err}\n`);
  } catch { /* ignora */ }
});
// Profilo separato per test/sviluppo, così non si scontra con il Neonix installato.
if (process.env.NEONIX_PROFILE_DIR) app.setPath('userData', process.env.NEONIX_PROFILE_DIR);

// Se Neonix è già aperto, la seconda copia passa il controllo a quella aperta e si chiude
// subito, senza aprire finestre né scrivere nel profilo.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

let mainWindow = null;
let tools = null;
let privateSession = null;
let blocker = null;
let blockerReady = false;
let settings, bookmarks, history, downloadsStore, searches;
const downloads = new Map(); // id -> { item, info }
const tabBlocked = new Map(); // webContentsId -> numero di richieste bloccate
const pendingBlockedNotify = new Set();
let blockedFlushTimer = null;

// ------------------------------------------------------------------ utilità

// Chiamata per ogni richiesta di rete: gli stessi indirizzi tornano centinaia di volte, quindi
// i risultati recenti restano pronti.
const hostCache = new Map();
function hostOf(url) {
  if (!url) return '';
  let host = hostCache.get(url);
  if (host !== undefined) return host;
  try {
    const u = new URL(url);
    host = u.protocol !== 'http:' && u.protocol !== 'https:' ? '' : u.hostname.replace(/^www\./, '');
  } catch {
    host = '';
  }
  if (hostCache.size > 400) hostCache.clear();
  hostCache.set(url, host);
  return host;
}

const isPrivate = (wc) => !!privateSession && !!wc && !wc.isDestroyed() && wc.session === privateSession;

function isSiteAllowed(url) {
  const host = hostOf(url);
  if (!host) return false;
  return settings.get().whitelist.some((h) => host === h || host.endsWith('.' + h));
}

// La pubblicità va bloccata per questa richiesta?
function shouldFilter(details) {
  if (!settings.get().adblock) return false;
  let pageUrl = '';
  try {
    const wc = details.webContents || (details.webContentsId && webContents.fromId(details.webContentsId));
    if (wc && !wc.isDestroyed()) pageUrl = wc.getURL();
  } catch { /* ignore */ }
  if (details.resourceType === 'mainFrame') pageUrl = details.url;
  if (!pageUrl) return true;
  // Su YouTube il filtro di rete fa bloccare il video: lì agisce il "salta pubblicità".
  if (YOUTUBE_HOSTS.test(hostOf(pageUrl))) return false;
  return !isSiteAllowed(pageUrl);
}

function send(channel, ...args) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send(channel, ...args);
}

function cleanUserAgent(ua) {
  // Alcuni siti funzionano peggio se vedono "Electron" nello user agent.
  return ua.replace(/\sElectron\/\S+/, '').replace(new RegExp(`\\s${APP_NAME}\\/\\S+`, 'i'), '').replace(/\sgaming-browser\/\S+/i, '');
}

// ------------------------------------------------------------------ accesso Google
// Google rifiuta l'accesso dai browser basati su Electron. Solo sulle pagine di accesso
// (accounts.google.com) Neonix si presenta come Firefox, che Google accetta.
const FIREFOX_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0';

function isGoogleLogin(url) {
  try { return new URL(url).hostname === 'accounts.google.com'; } catch { return false; }
}

function setupGoogleLogin(ses) {
  // Electron accetta un solo gestore per questo evento: qui facciamo sia l'accesso Google
  // sia il segnale "non tracciarmi" (Global Privacy Control / Do Not Track) dello scudo.
  ses.webRequest.onBeforeSendHeaders({ urls: ['<all_urls>'] }, (details, callback) => {
    const headers = details.requestHeaders;
    if (isGoogleLogin(details.url)) {
      headers['User-Agent'] = FIREFOX_UA;
      // Firefox non invia i "client hints" di Chromium: li togliamo per coerenza.
      for (const k of Object.keys(headers)) if (/^sec-ch-ua/i.test(k)) delete headers[k];
    }
    if (settings.get().adblock && privacyChoice().gpc) {
      headers['Sec-GPC'] = '1';
      headers.DNT = '1';
    }
    callback({ requestHeaders: headers });
  });
  ses.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'frame-preload.js') });
}

// ------------------------------------------------------------------ adblock

let engineFile = null; // cache del motore per l'insieme di liste attivo
let engineBuilding = false;
let customEngine = null; // regole personalizzate dell'utente (anche quelle di "Blocca elemento")



function rebuildCustomEngine() {
  const text = (settings.get().customRules || '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('!')).join('\n');
  try {
    customEngine = text ? ElectronBlocker.parse(text, { loadNetworkFilters: true, loadCosmeticFilters: true }) : null;
  } catch (err) {
    console.error('Regole personalizzate non valide', err);
    customEngine = null;
  }
}

// Download con la rete di Chromium (net.fetch): il fetch di Node (undici) va in crash con
// molti file grandi in parallelo ("assert(!this.paused)").
// ------------------------------------------------------------------ ricerche fatte e previsioni

// Pagine dei risultati dei motori di ricerca: da qui si ricava cosa è stato cercato.
const SEARCH_PAGES = [
  [/(^|\.)google\.[a-z.]+$/, '/search', 'q'],
  [/(^|\.)bing\.com$/, '/search', 'q'],
  [/^duckduckgo\.com$/, '/', 'q'],
  [/^search\.brave\.com$/, '/search', 'q'],
  [/(^|\.)ecosia\.org$/, '/search', 'q'],
];

function searchedText(url) {
  try {
    const u = new URL(url);
    const host = u.hostname.replace(/^www\./, '');
    const hit = SEARCH_PAGES.find(([h, p]) => h.test(host) && u.pathname === p);
    const q = hit && u.searchParams.get(hit[2])?.replace(/\s+/g, ' ').trim();
    return q && q.length <= 200 ? q : null;
  } catch { return null; }
}

function rememberSearch(q) {
  const list = searches.get();
  const key = q.toLowerCase();
  const i = list.findIndex((s) => s.q.toLowerCase() === key);
  const old = i >= 0 ? list.splice(i, 1)[0] : null;
  list.unshift({ q, time: Date.now(), n: (old?.n || 0) + 1 });
  if (list.length > 500) list.length = 500;
  searches.save();
}

// Servizi di completamento. Brave ed Ecosia non li offrono a programmi esterni: per loro si usa
// DuckDuckGo, che non profila chi cerca.
const SUGGEST_URLS = {
  google: (q) => `https://suggestqueries.google.com/complete/search?client=firefox&hl=it&ie=utf-8&oe=utf-8&q=${q}`,
  bing: (q) => `https://www.bing.com/osjson.aspx?market=it-IT&query=${q}`,
  duckduckgo: (q) => `https://duckduckgo.com/ac/?type=list&kl=it-it&q=${q}`,
};
const suggestCache = new Map();

async function predictions(q, engineId) {
  const make = SUGGEST_URLS[engineId] || SUGGEST_URLS.duckduckgo;
  const url = make(encodeURIComponent(q));
  if (suggestCache.has(url)) return suggestCache.get(url);
  try {
    const res = await net.fetch(url, { signal: AbortSignal.timeout(1500), credentials: 'omit' });
    const data = res.ok ? await res.json() : null;
    const list = Array.isArray(data?.[1]) ? data[1].filter((x) => typeof x === 'string').slice(0, 8) : [];
    suggestCache.set(url, list);
    if (suggestCache.size > 300) suggestCache.delete(suggestCache.keys().next().value);
    return list;
  } catch { return []; }
}

const netFetch = (url) => net.fetch(url, { bypassCustomProtocolHandlers: true });

// Le liste si scaricano qui (in modo asincrono, la finestra resta libera); se qualcuna non
// risponde si usano comunque le altre.
async function downloadLists(lists) {
  const results = await Promise.allSettled(lists.map(async (u) => {
    const res = await netFetch(u);
    if (!res.ok) throw new Error(`${res.status} ${u}`);
    return res.text();
  }));
  const ok = results.map((r, i) => [r, lists[i]]).filter(([r]) => r.status === 'fulfilled');
  return { texts: ok.map(([r]) => r.value), strict: ok.map(([, u]) => STRICT_LISTS.has(u)), failed: results.length - ok.length };
}

// L'analisi delle regole avviene in un processo separato (engine-worker.js): fatta qui
// bloccherebbe la finestra per oltre un minuto.
let buildSeq = 0;
async function buildEngineInWorker(lists) {
  const { texts, strict, failed } = await downloadLists(lists);
  if (!texts.length) return { ok: false, error: 'nessuna lista scaricata (offline?)' };
  let resources = null;
  try { resources = await fetchResources(netFetch); } catch { /* facoltative */ }
  const result = await new Promise((resolve) => {
    let done = false;
    const finish = (msg) => { if (!done) { done = true; resolve(msg); } };
    const child = utilityProcess.fork(path.join(__dirname, 'engine-worker.js'), [], { serviceName: 'Neonix filtri' });
    const timer = setTimeout(() => { finish({ ok: false, error: 'tempo scaduto' }); child.kill(); }, 10 * 60 * 1000);
    child.once('message', (msg) => { clearTimeout(timer); finish(msg); child.kill(); });
    child.once('exit', (code) => { clearTimeout(timer); finish({ ok: false, error: `processo terminato (${code})` }); });
    child.postMessage({ texts, strict, resources });
  });
  return { ...result, failed };
}

async function initBlocker(ses, { forceRefresh = false } = {}) {
  const seq = ++buildSeq; // se nel frattempo parte un'altra ricostruzione, vince l'ultima
  engineBuilding = true;
  send('adblock:status', adblockStatus());
  rebuildCustomEngine();
  const dir = app.getPath('userData');
  const lists = enabledLists();
  const hash = crypto.createHash('sha1').update(lists.join('\n')).digest('hex').slice(0, 10);
  const cacheFile = path.join(dir, `adblock-engine-${hash}.bin`);
  const popupFile = path.join(dir, `popup-hosts-${hash}.json`);
  let stale = true;
  try { stale = Date.now() - fs.statSync(cacheFile).mtimeMs > LISTS_MAX_AGE; } catch { /* nessuna cache */ }

  let engine = null;
  let popupList = null;
  let fallbackFile = null;
  if (!forceRefresh && !stale) {
    try {
      engine = ElectronBlocker.deserialize(await fs.promises.readFile(cacheFile));
      popupList = JSON.parse(await fs.promises.readFile(popupFile, 'utf8'));
    } catch { engine = null; }
  }
  if (!engine) {
    const result = await buildEngineInWorker(lists);
    if (seq !== buildSeq) return; // superata da una ricostruzione più recente
    if (result.ok) {
      const bytes = result.engine instanceof Uint8Array ? result.engine : new Uint8Array(result.engine);
      engine = ElectronBlocker.deserialize(bytes);
      popupList = result.hosts;
      try {
        await fs.promises.writeFile(cacheFile, bytes);
        for (const f of fs.readdirSync(dir)) if (/^popup-hosts.*\.json$/.test(f)) { try { fs.unlinkSync(path.join(dir, f)); } catch { /* ok */ } }
        await fs.promises.writeFile(popupFile, JSON.stringify(popupList));
      } catch (err) { console.error(err); }
      if (result.failed) console.warn(`${result.failed} liste filtri non raggiungibili`);
    } else {
      console.warn('Costruzione filtri non riuscita:', result.error);
      // Offline: riusa la cache, anche se vecchia o di un altro insieme di liste.
      const old = fs.readdirSync(dir).filter((f) => /^adblock-engine.*\.bin$/.test(f)).map((f) => path.join(dir, f));
      for (const f of old) {
        try { engine = ElectronBlocker.deserialize(fs.readFileSync(f)); fallbackFile = f; break; } catch { /* prova la prossima */ }
      }
      const oldPopup = fs.readdirSync(dir).find((f) => /^popup-hosts.*\.json$/.test(f));
      if (oldPopup) { try { popupList = JSON.parse(fs.readFileSync(path.join(dir, oldPopup), 'utf8')); } catch { /* ok */ } }
    }
  }
  if (!engine) {
    engineBuilding = false;
    console.error('Adblock non disponibile (offline?)');
    send('adblock:status', adblockStatus());
    return;
  }
  engineFile = fs.existsSync(cacheFile) ? cacheFile : (fallbackFile || engineFile);
  // Elimina le cache di insiemi di liste non più usati.
  for (const f of fs.readdirSync(dir)) {
    if (/^adblock-engine.*\.bin$/.test(f) && path.join(dir, f) !== engineFile) {
      try { fs.unlinkSync(path.join(dir, f)); } catch { /* in uso */ }
    }
  }

  if (blocker) {
    try { blocker.disableBlockingInSession(ses); } catch { /* non attivo */ }
  }
  blocker = engine;

  // Avvolgiamo i gestori originali per supportare l'interruttore globale e quello per sito.
  const origBefore = blocker.onBeforeRequest;
  const origHeaders = blocker.onHeadersReceived;
  const origCosmetic = blocker.onInjectCosmeticFilters;
  blocker.onBeforeRequest = (details, callback) => {
    if (!shouldFilter(details)) return callback({});
    // Privacy: toglie i parametri di tracciamento dagli indirizzi delle pagine.
    if (details.resourceType === 'mainFrame' && details.method === 'GET' && privacyChoice().params) {
      const clean = stripTracking(details.url);
      if (clean) {
        bumpStat('params');
        return callback({ redirectURL: clean });
      }
    }
    if (details.resourceType === 'mainFrame' && isBadPage(details.url)) {
      countBlockedFor(details.webContentsId);
      bumpStat('popups');
      // La scheda non riceve un errore di caricamento: l'avviso "Pagina bloccata" lo chiede Neonix.
      send('page:blocked', { wcId: details.webContentsId, url: details.url });
      return callback({ cancel: true });
    }
    // Regole personalizzate (incluse quelle create con "Blocca elemento").
    if (customEngine && details.resourceType !== 'mainFrame') {
      try {
        const { match } = customEngine.match(fromElectronDetails(details));
        if (match) {
          countBlockedFor(details.webContentsId);
          return callback({ cancel: true });
        }
      } catch { /* regola non applicabile */ }
    }
    return origBefore(details, callback);
  };
  blocker.onHeadersReceived = (details, callback) => {
    if (!shouldFilter(details)) return callback({});
    return origHeaders(details, callback);
  };
  void origCosmetic;
  // Stili che nascondono i riquadri pubblicitari. Gli script (scriptlet) NON vengono
  // iniettati qui: arriverebbero troppo tardi (es. YouTube). Li inietta frame-preload.js
  // in modo sincrono all'avvio della pagina, vedi scriptletsFor().
  blocker.onInjectCosmeticFilters = async (event, url, msg) => {
    if (!settings.get().adblock) return undefined;
    let top = url;
    try { top = event.sender.getURL() || url; } catch { /* ignora */ }
    if (isSiteAllowed(top) || isSiteAllowed(url)) return undefined;
    // YouTube: le regole cosmetiche generiche nascondono parti del player e bloccano il video.
    if (YOUTUBE_HOSTS.test(hostOf(top)) || YOUTUBE_HOSTS.test(hostOf(url))) return undefined;
    const parsed = parseDomain(url);
    const firstRun = msg === undefined;
    const query = {
      url,
      hostname: parsed.hostname || '',
      domain: parsed.domain || '',
      classes: msg?.classes,
      hrefs: msg?.hrefs,
      ids: msg?.ids,
      getBaseRules: firstRun,
      getInjectionRules: false,
      getExtendedRules: false,
      getRulesFromHostname: firstRun,
      getRulesFromDOM: !firstRun,
      callerContext: { frameId: event.frameId, processId: event.processId, lifecycle: msg?.lifecycle },
    };
    const { active, styles } = blocker.getCosmeticsFilters(query);
    if (active !== false && styles.length > 0) event.sender.insertCSS(styles, { cssOrigin: 'user' });
    if (customEngine && firstRun) {
      try {
        const custom = customEngine.getCosmeticsFilters({ ...query, getBaseRules: true, getRulesFromDOM: false });
        if (custom.styles.length > 0) event.sender.insertCSS(custom.styles, { cssOrigin: 'user' });
      } catch { /* regola non applicabile */ }
    }
    return undefined;
  };

  const countBlocked = (request) => countBlockedFor(request.tabId);
  blocker.on('request-blocked', countBlocked);
  blocker.on('request-redirected', countBlocked); // script pubblicitari sostituiti da versioni innocue

  blocker.enableBlockingInSession(ses);
  if (privateSession) protectPrivate(ses);
  blockerReady = true;
  if (popupList) {
    // Vecchio formato (solo elenco popup) o nuovo { popup, bad }.
    popupHosts = new Set(Array.isArray(popupList) ? popupList : popupList.popup);
    badHosts = new Set(Array.isArray(popupList) ? [] : popupList.bad);
  }
  engineBuilding = false;
  send('adblock:status', adblockStatus());
}

// Schede private: stessi filtri della navigazione normale. Il motore registra i suoi canali
// una volta sola, quindi qui si agganciano solo le richieste e lo script delle pagine.
function protectPrivate(ses) {
  const headers = (d, cb) => blocker.onHeadersReceived(d, cb);
  const before = (d, cb) => blocker.onBeforeRequest(d, cb);
  privateSession.webRequest.onHeadersReceived({ urls: ['<all_urls>'] }, headers);
  privateSession.webRequest.onBeforeRequest({ urls: ['<all_urls>'] }, before);
  const have = new Set(privateSession.getPreloadScripts().map((x) => x.filePath));
  for (const script of ses.getPreloadScripts()) {
    if (!have.has(script.filePath)) privateSession.registerPreloadScript({ type: 'frame', filePath: script.filePath });
  }
}

function preparePrivateSession(ses) {
  if (privateSession) return;
  privateSession = session.fromPartition(PRIVATE_PARTITION);
  setupSession(privateSession);
  if (blocker && blockerReady) protectPrivate(ses);
}

// YouTube riconosce gli scriptlet delle liste e blocca il video ("Hai riscontrato interruzioni?").
// Lì usiamo invece il "salta pubblicità" di frame-preload.js.
const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/i;

// ------------------------------------------------------------------ statistiche
const today = () => new Date().toISOString().slice(0, 10);

function statsObj() {
  const s = settings.get();
  if (!s.stats || typeof s.stats !== 'object') s.stats = { days: {}, sites: {}, popups: 0, params: 0 };
  return s.stats;
}

function bumpStat(kind) {
  const st = statsObj();
  st[kind] = (st[kind] || 0) + 1;
  settings.save();
}

function countBlockedFor(tabId) {
  const s = settings.get();
  s.blockedTotal = (s.blockedTotal || 0) + 1;
  const st = statsObj();
  const d = today();
  st.days[d] = (st.days[d] || 0) + 1;
  if (tabId !== undefined && tabId !== -1) {
    tabBlocked.set(tabId, (tabBlocked.get(tabId) || 0) + 1);
    pendingBlockedNotify.add(tabId);
    try {
      const wc = webContents.fromId(tabId);
      const host = isPrivate(wc) ? '' : hostOf(wc?.getURL() || ''); // niente tracce delle schede private
      if (host) st.sites[host] = (st.sites[host] || 0) + 1;
    } catch { /* scheda chiusa */ }
  }
  settings.save();
  scheduleBlockedFlush();
}

// "Blocca elemento": l'utente sceglie un elemento della pagina, che diventa una regola
// personalizzata "sito##selettore" (nascosto subito e anche nelle visite successive).
async function pickElement(contents) {
  let selector = null;
  try { selector = await contents.executeJavaScript(PICKER_CODE, true); } catch { return; }
  if (!selector || contents.isDestroyed()) return;
  const host = hostOf(contents.getURL());
  if (!host) return;
  const rule = `${host}##${selector}`;
  const s = settings.get();
  const lines = (s.customRules || '').split('\n').filter((l) => l.trim());
  if (!lines.includes(rule)) lines.push(rule);
  s.customRules = lines.join('\n');
  settings.save();
  rebuildCustomEngine();
  try { contents.insertCSS(`${selector} { display: none !important; }`, { cssOrigin: 'user' }); } catch { /* ignora */ }
  contents.hostWebContents?.send('shield:element-blocked', { host, selector });
  send('adblock:status', adblockStatus());
}

function statsSummary() {
  const st = statsObj();
  // Tiene solo gli ultimi 30 giorni e i 100 siti con più blocchi.
  const days = Object.keys(st.days).sort();
  for (const d of days.slice(0, Math.max(0, days.length - 30))) delete st.days[d];
  const sites = Object.entries(st.sites).sort((a, b) => b[1] - a[1]);
  if (sites.length > 100) st.sites = Object.fromEntries(sites.slice(0, 100));
  const last7 = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date(Date.now() - i * 864e5).toISOString().slice(0, 10);
    last7.push({ day: d, count: st.days[d] || 0 });
  }
  return { today: st.days[today()] || 0, popups: st.popups || 0, params: st.params || 0, last7, topSites: sites.slice(0, 5) };
}

// ------------------------------------------------------------------ blocco popup
// Il motore Ghostery ignora le regole "$popup" delle liste: le estraiamo noi e le usiamo
// per bloccare le finestre/schede pubblicitarie aperte dai siti.
let popupHosts = new Set();
let badHosts = new Set(); // siti interi di pubblicità/popup/truffe: non si aprono nemmeno come pagina
const allowedOnce = new Set(); // siti aperti comunque dall'utente (fino alla chiusura di Neonix)
const AD_CLICK_HOSTS = /(^|\.)(googleadservices\.com|doubleclick\.net|googlesyndication\.com|adservice\.google\.[a-z.]+|ad\.doubleclick\.net)$/i;
const AD_CLICK_PATH = /\/pagead\/|\/aclk\?|[?&]adurl=/i;

// I domini delle regole "$popup" li estrae engine-worker.js insieme al motore.

function hostMatches(set, hostname) {
  let h = hostname.toLowerCase();
  while (h.includes('.')) {
    if (set.has(h)) return true;
    h = h.slice(h.indexOf('.') + 1);
  }
  return false;
}

function isAdPopup(url, openerUrl) {
  if (!blocker || !blockerReady || !settings.get().adblock) return false;
  if (openerUrl && isSiteAllowed(openerUrl)) return false;
  let u;
  try { u = new URL(url); } catch { return false; }
  if (!/^https?:$/.test(u.protocol)) return false;
  if (AD_CLICK_HOSTS.test(u.hostname) || AD_CLICK_PATH.test(u.pathname + u.search)) return true;
  if (hostMatches(popupHosts, u.hostname) || hostMatches(badHosts, u.hostname)) return true;
  // Domini pubblicitari delle liste normali (valutati come se fossero un riquadro incorporato)
  try {
    const { match } = blocker.match(Request.fromRawDetails({ url, sourceUrl: openerUrl || '', type: 'sub_frame' }));
    return !!match;
  } catch { return false; }
}

// Pagina intera di un sito di pubblicità, popup o truffe (es. una scheda aperta da un sito
// o un reindirizzamento): al suo posto compare l'avviso "Pagina bloccata" con "Apri comunque".
function isBadPage(url) {
  if (!blockerReady) return false;
  let host;
  try { host = new URL(url).hostname.toLowerCase(); } catch { return false; }
  if (allowedOnce.has(host) || isSiteAllowed(url)) return false;
  return hostMatches(badHosts, host) || hostMatches(popupHosts, host);
}

function popupGuardFor(top) {
  return privacyChoice().popups !== false && !(settings.get().popupAllow || []).some((h) => hostOf(top) === h || hostOf(top).endsWith(`.${h}`));
}

function scriptletsFor(url, wc) {
  const none = { code: '', youtube: false, guard: false };
  if (!settings.get().adblock || !/^https?:/i.test(url)) return none;
  let top = url;
  try { top = wc.getURL() || url; } catch { /* ignora */ }
  if (!/^https?:/i.test(top)) top = url;
  if (isSiteAllowed(top) || isSiteAllowed(url)) return none;
  const parsed = parseDomain(url);
  if (YOUTUBE_HOSTS.test(parsed.hostname || '')) return { code: '', youtube: true, guard: false };
  const guard = popupGuardFor(top);
  if (!blocker || !blockerReady) return { ...none, guard };
  const { active, scripts } = blocker.getCosmeticsFilters({
    url,
    hostname: parsed.hostname || '',
    domain: parsed.domain || '',
    getBaseRules: false,
    getInjectionRules: true,
    getExtendedRules: false,
    getRulesFromHostname: true,
    getRulesFromDOM: false,
  });
  if (active === false || !scripts.length) return { ...none, guard };
  return { code: scripts.map((s) => `try{${s}}catch(e){}`).join('\n'), youtube: false, guard };
}

function scheduleBlockedFlush() {
  if (blockedFlushTimer) return;
  blockedFlushTimer = setTimeout(() => {
    blockedFlushTimer = null;
    const perTab = {};
    for (const id of pendingBlockedNotify) perTab[id] = tabBlocked.get(id) || 0;
    pendingBlockedNotify.clear();
    send('adblock:blocked', { perTab, total: settings.get().blockedTotal || 0 });
  }, 250);
}

function adblockStatus() {
  const s = settings.get();
  let listsDate = null;
  try { if (engineFile) listsDate = fs.statSync(engineFile).mtimeMs; } catch { /* ok */ }
  return {
    enabled: s.adblock,
    ready: blockerReady,
    building: engineBuilding,
    total: s.blockedTotal || 0,
    whitelist: s.whitelist,
    listsDate,
    filters: filterChoice(),
    privacy: privacyChoice(),
    stats: statsSummary(),
    customRules: s.customRules || '',
    popupRules: popupHosts.size + badHosts.size,
    popupAllow: s.popupAllow || [],
    notify: s.notify || {},
  };
}

// ------------------------------------------------------------------ download

function downloadInfo(item, id) {
  return {
    id,
    filename: item.getFilename(),
    url: item.getURL(),
    path: item.getSavePath(),
    received: item.getReceivedBytes(),
    total: item.getTotalBytes(),
    state: item.getState(), // progressing | completed | cancelled | interrupted
    paused: item.isPaused(),
    startTime: item.getStartTime() * 1000,
  };
}

function uniquePath(dir, filename) {
  const ext = path.extname(filename);
  const base = path.basename(filename, ext);
  let candidate = path.join(dir, filename);
  let i = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(dir, `${base} (${i})${ext}`);
    i += 1;
  }
  return candidate;
}

function setupDownloads(ses) {
  ses.on('will-download', (_event, item) => {
    const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    item.setSavePath(uniquePath(app.getPath('downloads'), item.getFilename()));
    const entry = { item, info: downloadInfo(item, id) };
    downloads.set(id, entry);
    send('downloads:update', entry.info, true);

    let last = 0;
    item.on('updated', () => {
      entry.info = downloadInfo(item, id);
      const now = Date.now();
      if (now - last > 200) {
        last = now;
        send('downloads:update', entry.info, false);
      }
      if (mainWindow && entry.info.total > 0) mainWindow.setProgressBar(entry.info.received / entry.info.total);
    });
    item.once('done', () => {
      entry.info = downloadInfo(item, id);
      send('downloads:update', entry.info, false);
      if (mainWindow) mainWindow.setProgressBar(-1);
      const list = downloadsStore.get().filter((d) => d.id !== id);
      list.unshift({ ...entry.info });
      downloadsStore.set(list.slice(0, 100));
    });
  });
}

function allDownloads() {
  const live = [...downloads.values()].map((d) => d.info);
  const liveIds = new Set(live.map((d) => d.id));
  const old = downloadsStore.get().filter((d) => !liveIds.has(d.id));
  return [...live, ...old].sort((a, b) => b.startTime - a.startTime);
}

// ------------------------------------------------------------------ finestra

function createWindow() {
  const s = settings.get();
  mainWindow = new BrowserWindow({
    width: s.bounds?.width || 1360,
    height: s.bounds?.height || 860,
    x: s.bounds?.x,
    y: s.bounds?.y,
    minWidth: 640,
    minHeight: 420,
    backgroundColor: FRAME_COLOR,
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: FRAME_COLOR, symbolColor: '#b9c6dc', height: 42 },
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      webviewTag: true,
      spellcheck: false,
    },
  });
  if (s.maximized) mainWindow.maximize();
  mainWindow.once('ready-to-show', () => (process.env.NEONIX_PROFILE_DIR ? mainWindow.showInactive() : mainWindow.show()));
  tools.watchRestores(mainWindow);
  mainWindow.loadFile(path.join(__dirname, 'ui', 'index.html'));

  const saveBounds = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const cur = settings.get();
    cur.maximized = mainWindow.isMaximized();
    if (!cur.maximized && !mainWindow.isFullScreen()) cur.bounds = mainWindow.getBounds();
    settings.save();
  };
  mainWindow.on('resize', saveBounds);
  mainWindow.on('move', saveBounds);
  mainWindow.on('enter-html-full-screen', () => send('window:fullscreen', true));
  mainWindow.on('leave-html-full-screen', () => send('window:fullscreen', false));
  // Schermo intero e barra delle applicazioni: Windows rimette la barra sopra il video appena
  // un'altra finestra prende il primo piano anche per un attimo (notifiche, finestre che
  // lampeggiano) e la toglie solo al clic. Finché Neonix è a schermo intero ED è la finestra
  // attiva resta "sopra tutto"; quando passi a un'altra app si abbassa subito.
  const keepAboveTaskbar = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    const top = mainWindow.isFullScreen() && mainWindow.isFocused();
    if (mainWindow.isAlwaysOnTop() !== top) mainWindow.setAlwaysOnTop(top, 'screen-saver');
  };
  mainWindow.on('focus', keepAboveTaskbar);
  mainWindow.on('blur', keepAboveTaskbar);
  mainWindow.on('enter-full-screen', () => {
    send('window:fullscreen', true);
    setTimeout(() => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.focus(); keepAboveTaskbar(); } }, 50);
  });
  mainWindow.on('leave-full-screen', () => {
    send('window:fullscreen', false);
    keepAboveTaskbar(); // fuori dallo schermo intero non deve più stare "sopra tutto"
    // Uscita dallo schermo intero della finestra (Esc, F11) mentre un video era a schermo
    // intero: facciamo uscire anche il video, così la pagina non resta "incastrata".
    if (videoFullscreen && !videoFullscreen.isDestroyed()) {
      const wc = videoFullscreen;
      videoFullscreen = null;
      wc.executeJavaScript('document.fullscreenElement && document.exitFullscreen()', true).catch(() => {});
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });

  // Sicurezza: le pagine web nelle schede non hanno mai accesso a Node.
  mainWindow.webContents.on('will-attach-webview', (_e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    params.partition = params.partition === PRIVATE_PARTITION ? PRIVATE_PARTITION : PARTITION;
  });
  // La finestra dell'interfaccia non deve mai navigare altrove.
  mainWindow.webContents.on('will-navigate', (e) => e.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
}

// Scorciatoie da tastiera quando il focus è dentro una pagina web.
function shortcutFor(input) {
  if (input.type !== 'keyDown') return null;
  const k = (input.key || '').toLowerCase();
  const ctrl = input.control || input.meta;
  if (ctrl && input.shift) {
    const map = { t: 'reopen-tab', i: 'devtools', n: 'private-tab', s: 'screenshot', p: 'pip', g: 'game-mode', e: 'performance' };
    if (map[k]) return map[k];
  }
  if (ctrl && !input.shift && !input.alt && input.code === 'Space') return 'palette';
  if (ctrl && k === 'tab') return input.shift ? 'prev-tab' : 'next-tab';
  if (ctrl && !input.shift && !input.alt) {
    const map = {
      t: 'new-tab', w: 'close-tab', l: 'focus-address', r: 'reload', f: 'find', d: 'bookmark',
      h: 'history', j: 'downloads', '+': 'zoom-in', '=': 'zoom-in', '-': 'zoom-out', '0': 'zoom-reset',
      n: 'new-tab', b: 'bookmarks',
    };
    if (map[k]) return map[k];
    if (/^[1-9]$/.test(k)) return `tab-${k}`;
  }
  if (input.alt && !ctrl && k === 'arrowleft') return 'back';
  if (input.alt && !ctrl && k === 'arrowright') return 'forward';
  if (k === 'f5') return 'reload';
  if (k === 'f11') return 'fullscreen';
  if (k === 'f12') return 'devtools';
  return null;
}

// Video a schermo intero (es. YouTube): la finestra deve passare a schermo intero VERO,
// altrimenti la barra delle applicazioni di Windows resta sopra il video.
let videoFullscreen = null; // webContents della pagina con il video a schermo intero
let windowWasFullscreen = false; // la finestra era già a schermo intero (F11) prima del video?

function setupGuestContents(contents) {
  const host = () => contents.hostWebContents;
  tools.tabCreated(contents);

  contents.on('enter-html-full-screen', () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    videoFullscreen = contents;
    windowWasFullscreen = mainWindow.isFullScreen();
    if (!windowWasFullscreen) mainWindow.setFullScreen(true);
    send('window:fullscreen', true);
  });
  contents.on('leave-html-full-screen', () => {
    if (videoFullscreen !== contents) return;
    videoFullscreen = null;
    if (mainWindow && !mainWindow.isDestroyed() && !windowWasFullscreen && mainWindow.isFullScreen()) mainWindow.setFullScreen(false);
    send('window:fullscreen', windowWasFullscreen);
  });

  // target=_blank e window.open → nuova scheda
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (url && url !== 'about:blank') {
      let opener = '';
      try { opener = contents.getURL(); } catch { /* ignora */ }
      if (isAdPopup(url, opener)) {
        countBlockedFor(contents.id);
        bumpStat('popups');
        host()?.send('popup:blocked', { url });
      } else {
        host()?.send('tabs:open', { url, background: disposition === 'background-tab', private: isPrivate(contents) });
      }
    }
    return { action: 'deny' };
  });

  // Nuova pagina → azzera il contatore della scheda
  const normalUA = contents.getUserAgent();
  contents.on('did-start-navigation', (e, url, isInPlace, isMainFrame) => {
    const main = e?.isMainFrame ?? isMainFrame;
    const same = e?.isSameDocument ?? isInPlace;
    if (main && !same) {
      // Identità Firefox solo durante l'accesso a Google, poi torna normale.
      const wanted = isGoogleLogin(e?.url ?? url) ? FIREFOX_UA : normalUA;
      if (contents.getUserAgent() !== wanted) contents.setUserAgent(wanted);
      tabBlocked.set(contents.id, 0);
      pendingBlockedNotify.add(contents.id);
      scheduleBlockedFlush();
    }
  });

  contents.on('before-input-event', (event, input) => {
    const sc = shortcutFor(input);
    if (sc) {
      event.preventDefault();
      host()?.send('shortcut', sc);
    }
  });

  contents.on('context-menu', (_e, p) => {
    const t = [];
    const openTab = (url) => host()?.send('tabs:open', { url, background: true, private: isPrivate(contents) });
    if (p.linkURL) {
      t.push(
        { label: 'Apri link in nuova scheda', click: () => openTab(p.linkURL) },
        { label: 'Copia indirizzo link', click: () => clipboard.writeText(p.linkURL) },
        { type: 'separator' },
      );
    }
    if (p.mediaType === 'image' && p.srcURL) {
      t.push(
        { label: 'Apri immagine in nuova scheda', click: () => openTab(p.srcURL) },
        { label: 'Salva immagine…', click: () => contents.downloadURL(p.srcURL) },
        { label: 'Copia immagine', click: () => contents.copyImageAt(p.x, p.y) },
        { label: 'Copia indirizzo immagine', click: () => clipboard.writeText(p.srcURL) },
        { type: 'separator' },
      );
    }
    if (p.isEditable) {
      t.push(
        { label: 'Taglia', role: 'cut', enabled: p.editFlags.canCut },
        { label: 'Copia', role: 'copy', enabled: p.editFlags.canCopy },
        { label: 'Incolla', role: 'paste', enabled: p.editFlags.canPaste },
        { label: 'Seleziona tutto', role: 'selectAll' },
        { type: 'separator' },
      );
    } else if (p.selectionText) {
      const q = p.selectionText.trim().slice(0, 200);
      t.push(
        { label: 'Copia', role: 'copy' },
        { label: `Cerca "${q.length > 30 ? q.slice(0, 30) + '…' : q}"`, click: () => host()?.send('tabs:search', q, isPrivate(contents)) },
        { type: 'separator' },
      );
    }
    t.push(
      { label: 'Indietro', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Avanti', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
      { label: 'Ricarica', click: () => contents.reload() },
      { type: 'separator' },
      { label: 'Blocca elemento…', click: () => pickElement(contents) },
      { label: 'Ispeziona', click: () => contents.inspectElement(p.x, p.y) },
    );
    Menu.buildFromTemplate(t).popup();
  });
}

// ------------------------------------------------------------------ IPC

function registerIpc(ses) {
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:set', (_e, patch) => {
    const allowed = ['searchEngine', 'accent', 'showBookmarksBar', 'restoreSession', 'animations', 'newtab', 'sleepAfter', 'sleepSkip', 'searchSuggest', 'popupAllow', 'notify'];
    const s = settings.get();
    for (const key of allowed) if (key in patch) s[key] = patch[key];
    settings.save();
    send('settings:changed', s);
    return s;
  });

  // Sfondo personale della pagina Nuova scheda: l'immagine scelta viene ridimensionata e
  // salvata nel profilo (file a parte, così le impostazioni restano leggere).
  const bgFile = () => path.join(app.getPath('userData'), 'newtab-sfondo.txt');
  ipcMain.handle('newtab:get-bg', () => { try { return fs.readFileSync(bgFile(), 'utf8'); } catch { return null; } });
  ipcMain.handle('newtab:pick-bg', async () => {
    const res = await dialog.showOpenDialog(mainWindow, {
      title: 'Scegli un\'immagine di sfondo',
      properties: ['openFile'],
      filters: [{ name: 'Immagini', extensions: ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif'] }],
    });
    if (res.canceled || !res.filePaths[0]) return null;
    let img = nativeImage.createFromPath(res.filePaths[0]);
    if (img.isEmpty()) return { error: 'Formato immagine non supportato' };
    const { width } = img.getSize();
    if (width > 2560) img = img.resize({ width: 2560, quality: 'best' });
    const dataUrl = `data:image/jpeg;base64,${img.toJPEG(88).toString('base64')}`;
    fs.writeFileSync(bgFile(), dataUrl);
    return dataUrl;
  });
  ipcMain.handle('newtab:clear-bg', () => { try { fs.unlinkSync(bgFile()); } catch { /* già assente */ } return true; });

  // Icona migliore di un sito per le scorciatoie: legge la pagina iniziale del sito e sceglie
  // l'icona più grande che dichiara (apple-touch-icon, icon con "sizes", SVG).
  const iconCache = new Map();
  ipcMain.handle('newtab:icon', async (_e, origin) => {
    let o;
    try { o = new URL(origin).origin; } catch { return null; }
    if (!/^https?:/.test(o)) return null;
    if (iconCache.has(o)) return iconCache.get(o);
    let best = null;
    try {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 6000);
      const res = await net.fetch(`${o}/`, { signal: ctrl.signal, headers: { 'User-Agent': cleanUserAgent(app.userAgentFallback) } });
      clearTimeout(timer);
      const html = (await res.text()).slice(0, 400000);
      let bestScore = -1;
      for (const [tag] of html.matchAll(/<link\b[^>]*>/gi)) {
        const attr = (name) => (new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag) || [])[1] || '';
        const rel = attr('rel').toLowerCase();
        const href = attr('href');
        if (!href || !/\bicon\b/.test(rel) || /mask-icon/.test(rel)) continue;
        const size = Math.max(0, ...(attr('sizes').match(/\d+/g) || ['0']).map(Number));
        let score = size || 16;
        if (/apple-touch-icon/.test(rel)) score = Math.max(score, 180);
        if (/\.svg(\?|$)/i.test(href) || /svg/.test(attr('type'))) score = Math.max(score, 200);
        if (score > bestScore) { bestScore = score; best = new URL(href, res.url || `${o}/`).toString(); }
      }
    } catch { /* sito non raggiungibile: resta l'iniziale */ }
    iconCache.set(o, best);
    return best;
  });

  // Richiesta sincrona dal preload di ogni pagina/iframe: restituisce gli scriptlet
  // anti-pubblicità da eseguire subito, prima degli script del sito.
  ipcMain.on('neonix:scriptlets', (event, url) => {
    try { event.returnValue = scriptletsFor(String(url || ''), event.sender); } catch { event.returnValue = { code: '', youtube: false }; }
  });
  // Finestra fermata dal blocco nelle pagine (frame-preload.js).
  const lastPopupNotice = new Map();
  ipcMain.on('neonix:popup-blocked', (event, url) => {
    const wc = event.sender;
    countBlockedFor(wc.id);
    bumpStat('popups');
    const now = Date.now();
    if (now - (lastPopupNotice.get(wc.id) || 0) < 1500) return; // raffiche: un avviso solo
    lastPopupNotice.set(wc.id, now);
    let page = '';
    try { page = wc.getURL(); } catch { /* chiusa */ }
    wc.hostWebContents?.send('popup:blocked', { url: String(url), page, wcId: wc.id });
  });
  ipcMain.handle('popup:allow-site', (_e, host) => {
    const h = String(host || '').replace(/^www\./, '').toLowerCase();
    const s = settings.get();
    if (h && !(s.popupAllow || []).includes(h)) s.popupAllow = [...(s.popupAllow || []), h];
    settings.save();
    return true;
  });
  ipcMain.handle('adblock:allow-once', (_e, url) => {
    try { allowedOnce.add(new URL(url).hostname.toLowerCase()); } catch { /* indirizzo non valido */ }
    return true;
  });
  ipcMain.handle('permission:answer', (_e, id, allow, remember) => answerPermission(id, allow, remember));
  ipcMain.handle('adblock:status', () => adblockStatus());
  ipcMain.handle('adblock:set-global', (_e, enabled) => {
    settings.get().adblock = !!enabled;
    settings.save();
    const st = adblockStatus();
    send('adblock:status', st);
    return st;
  });
  ipcMain.handle('adblock:set-site', (_e, host, blocked) => {
    const s = settings.get();
    const h = String(host || '').replace(/^www\./, '').toLowerCase();
    if (!h) return adblockStatus();
    s.whitelist = s.whitelist.filter((x) => x !== h);
    if (!blocked) s.whitelist.push(h);
    settings.save();
    const st = adblockStatus();
    send('adblock:status', st);
    return st;
  });
  ipcMain.handle('adblock:tab-count', (_e, wcId) => tabBlocked.get(wcId) || 0);
  ipcMain.handle('adblock:reset-tab', (_e, wcId) => { tabBlocked.set(wcId, 0); return 0; });
  ipcMain.handle('adblock:update-lists', async () => {
    await initBlocker(ses, { forceRefresh: true });
    return adblockStatus();
  });
  // Pannello Scudo: liste attive, privacy, regole personalizzate, statistiche.
  ipcMain.handle('shield:set-filters', async (_e, patch) => {
    const s = settings.get();
    s.filters = { ...filterChoice(), ...patch, ads: true };
    settings.save();
    initBlocker(ses).catch((err) => console.error(err)); // ricostruisce in background
    return adblockStatus();
  });
  ipcMain.handle('shield:set-privacy', (_e, patch) => {
    const s = settings.get();
    s.privacy = { ...privacyChoice(), ...patch };
    settings.save();
    const st = adblockStatus();
    send('adblock:status', st);
    return st;
  });
  ipcMain.handle('shield:set-custom', (_e, text) => {
    settings.get().customRules = String(text || '').slice(0, 200000);
    settings.save();
    rebuildCustomEngine();
    const st = adblockStatus();
    send('adblock:status', st);
    return st;
  });
  ipcMain.handle('shield:reset-stats', () => {
    const s = settings.get();
    s.stats = { days: {}, sites: {}, popups: 0, params: 0 };
    s.blockedTotal = 0;
    settings.save();
    const st = adblockStatus();
    send('adblock:status', st);
    return st;
  });
  ipcMain.handle('shield:pick', (_e, wcId) => {
    const wc = webContents.fromId(wcId);
    if (wc && !wc.isDestroyed()) pickElement(wc);
  });

  ipcMain.handle('bookmarks:get', () => bookmarks.get());
  ipcMain.handle('bookmarks:toggle', (_e, bm) => {
    let list = bookmarks.get();
    if (list.some((b) => b.url === bm.url)) list = list.filter((b) => b.url !== bm.url);
    else list.push({ url: bm.url, title: bm.title || bm.url, favicon: bm.favicon || '', added: Date.now() });
    bookmarks.set(list);
    send('bookmarks:changed', list);
    return list;
  });
  ipcMain.handle('bookmarks:remove', (_e, url) => {
    const list = bookmarks.get().filter((b) => b.url !== url);
    bookmarks.set(list);
    send('bookmarks:changed', list);
    return list;
  });

  ipcMain.handle('history:add', (_e, entry) => {
    if (!entry?.url || !/^https?:/.test(entry.url)) return;
    const list = history.get();
    const last = list[0];
    if (last && last.url === entry.url) {
      last.title = entry.title || last.title;
      last.favicon = entry.favicon || last.favicon;
      last.time = Date.now();
    } else {
      list.unshift({ url: entry.url, title: entry.title || entry.url, favicon: entry.favicon || '', time: Date.now() });
      if (list.length > 5000) list.length = 5000;
    }
    history.save();
    const q = searchedText(entry.url);
    if (q) rememberSearch(q);
  });
  ipcMain.handle('history:update', (_e, url, patch) => {
    const item = history.get().find((h) => h.url === url);
    if (item) {
      if (patch.title) item.title = patch.title;
      if (patch.favicon) item.favicon = patch.favicon;
      history.save();
    }
  });
  ipcMain.handle('history:get', (_e, query, limit = 300) => {
    const q = (query || '').toLowerCase().trim();
    const list = history.get();
    const res = q ? list.filter((h) => h.url.toLowerCase().includes(q) || (h.title || '').toLowerCase().includes(q)) : list;
    return res.slice(0, limit);
  });
  ipcMain.handle('history:remove', (_e, time) => {
    history.set(history.get().filter((h) => h.time !== time));
  });
  ipcMain.handle('history:clear', () => { history.set([]); searches.set([]); });

  // Suggerimenti mentre si scrive: ricerche già fatte (sempre) e previsioni del motore (se attive).
  ipcMain.handle('search:suggest', async (_e, text, engineId, remote) => {
    const q = String(text || '').replace(/\s+/g, ' ').trimStart().slice(0, 200);
    const ql = q.toLowerCase().trim();
    const words = ql.split(' ').filter(Boolean);
    const past = searches.get()
      .filter((s) => {
        const sl = s.q.toLowerCase();
        return !ql || (sl !== ql && (sl.startsWith(ql) || words.every((w) => sl.includes(w))));
      })
      .map((s) => ({ ...s, rank: (s.q.toLowerCase().startsWith(ql) ? 2 : 1) * Math.log2(2 + s.n) / (1 + (Date.now() - s.time) / 6048e5) }))
      .sort((a, b) => b.rank - a.rank)
      .slice(0, ql ? 3 : 6)
      .map((s) => s.q);
    const remoteList = remote && ql && !/^[a-z]+:\/\//i.test(ql) ? await predictions(q, engineId) : [];
    return { past, remote: remoteList };
  });
  ipcMain.handle('search:forget', (_e, q) => {
    searches.set(searches.get().filter((s) => s.q.toLowerCase() !== String(q).toLowerCase()));
  });

  ipcMain.handle('downloads:get', () => allDownloads());
  ipcMain.handle('downloads:open', (_e, id) => {
    const d = allDownloads().find((x) => x.id === id);
    if (d?.path && fs.existsSync(d.path)) return shell.openPath(d.path);
    return 'File non trovato';
  });
  ipcMain.handle('downloads:show', (_e, id) => {
    const d = allDownloads().find((x) => x.id === id);
    if (d?.path && fs.existsSync(d.path)) shell.showItemInFolder(d.path);
    else shell.openPath(app.getPath('downloads'));
  });
  ipcMain.handle('downloads:cancel', (_e, id) => downloads.get(id)?.item.cancel());
  ipcMain.handle('downloads:pause', (_e, id) => {
    const it = downloads.get(id)?.item;
    if (!it) return;
    if (it.isPaused()) it.resume(); else it.pause();
  });
  ipcMain.handle('downloads:clear', () => {
    for (const [id, d] of downloads) if (d.info.state !== 'progressing') downloads.delete(id);
    downloadsStore.set([]);
    return allDownloads();
  });
  ipcMain.handle('downloads:folder', () => shell.openPath(app.getPath('downloads')));

  ipcMain.on('session:save', (_e, tabs) => {
    settings.get().session = Array.isArray(tabs) ? tabs.slice(0, 50) : [];
    settings.save();
  });

  ipcMain.handle('data:clear', async () => {
    await ses.clearStorageData();
    await ses.clearCache();
    history.set([]);
    searches.set([]);
    return true;
  });

  ipcMain.handle('window:toggle-fullscreen', () => {
    if (mainWindow) mainWindow.setFullScreen(!mainWindow.isFullScreen());
  });
  // Schede private: la sessione nasce alla prima scheda privata e si svuota con l'ultima.
  ipcMain.handle('private:open', () => { preparePrivateSession(ses); return PRIVATE_PARTITION; });
  ipcMain.handle('private:end', async () => {
    if (!privateSession) return;
    await Promise.allSettled([privateSession.clearStorageData(), privateSession.clearCache(), privateSession.clearAuthCache()]);
  });
  ipcMain.handle('app:initial-urls', () => process.argv.slice(1).filter((a) => /^https?:\/\//i.test(a)));
  ipcMain.handle('app:version', () => app.getVersion());
}

// ------------------------------------------------------------------ avvio

app.on('second-instance', (_e, argv) => {
  if (!mainWindow) return;
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  for (const a of argv.slice(1)) if (/^https?:\/\//i.test(a)) send('tabs:open', { url: a });
});

app.on('web-contents-created', (_e, contents) => {
  if (contents.getType() === 'webview') setupGuestContents(contents);
});

// Widevine (DRM per Prime Video, Netflix, Disney+...): disponibile con Electron di castlabs.
// Al primo avvio il modulo viene scaricato; aspettiamo al massimo qualche secondo.
async function widevineReady() {
  const { components } = require('electron');
  if (!components || typeof components.whenReady !== 'function') return 'non disponibile';
  try {
    await Promise.race([components.whenReady(), new Promise((r) => setTimeout(r, 10000))]);
    return JSON.stringify(components.status());
  } catch (err) {
    console.error('Widevine non pronto', err);
    return 'errore';
  }
}

// Notifiche: le chiede il sito, decide l'utente (i siti di spam le chiedono appena si apre la
// pagina per mandare pubblicità). La scelta resta salvata per sito.
const pendingPermissions = new Map();
let permissionSeq = 0;

function notifyChoice(host) { return (settings.get().notify || {})[host]; }

function askNotifications(wc, host, callback) {
  const saved = notifyChoice(host);
  if (saved !== undefined) { callback(saved === true); return; }
  if (isPrivate(wc) || hostMatches(badHosts, host) || hostMatches(popupHosts, host)) { callback(false); return; }
  const id = ++permissionSeq;
  const timer = setTimeout(() => answerPermission(id, false, false), 30000); // senza risposta: no
  pendingPermissions.set(id, { host, callback, timer });
  send('permission:ask', { id, host, kind: 'notifications', wcId: wc.id });
}

function answerPermission(id, allow, remember) {
  const p = pendingPermissions.get(id);
  if (!p) return;
  pendingPermissions.delete(id);
  clearTimeout(p.timer);
  if (remember) {
    const s = settings.get();
    s.notify = { ...(s.notify || {}), [p.host]: !!allow };
    settings.save();
  }
  p.callback(!!allow);
}

function setupSession(ses) {
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
  ses.setPermissionRequestHandler((wc, permission, callback, details) => {
    if (permission === 'notifications') {
      askNotifications(wc, hostOf(details?.requestingUrl || wc.getURL()), callback);
      return;
    }
    // Permessi comuni consentiti; quelli più sensibili sono negati.
    const ok = ['fullscreen', 'clipboard-sanitized-write', 'media', 'pointerLock', 'display-capture', 'mediaKeySystem'];
    if (permission === 'media' || permission === 'display-capture') tools.mediaGranted(wc); // in chiamata: mai in pausa
    callback(ok.includes(permission));
  });
  ses.setPermissionCheckHandler((_wc, permission, origin) => (
    permission === 'notifications' ? notifyChoice(hostOf(origin)) === true : true
  ));
  setupGoogleLogin(ses);
  setupDownloads(ses);
}

app.whenReady().then(async () => {
  const widevine = await widevineReady();
  if (process.env.NEONIX_DEBUG) console.log('Widevine:', widevine);
  const dir = app.getPath('userData');
  settings = new Store(dir, 'settings', {
    adblock: true,
    whitelist: [],
    searchEngine: 'google',
    accent: 'cyber',
    showBookmarksBar: true,
    restoreSession: true,
    animations: true,
    session: [],
    blockedTotal: 0,
    sleepAfter: 15, // minuti prima di mettere in pausa una scheda non usata (0 = mai)
    searchSuggest: true, // previsioni del motore di ricerca mentre si scrive
    sleepSkip: ['discord.com', 'web.whatsapp.com', 'open.spotify.com', 'music.youtube.com'], // mai in pausa
  });
  bookmarks = new Store(dir, 'bookmarks', []);
  history = new Store(dir, 'history', []);
  downloadsStore = new Store(dir, 'downloads', []);
  searches = new Store(dir, 'searches', []);

  Menu.setApplicationMenu(null);

  const ses = session.fromPartition(PARTITION);
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);
  tools = setupTools();
  setupSession(ses);
  registerIpc(ses);
  createWindow();
  setupUpdater(send);
  initBlocker(ses).catch((err) => console.error(err));
});

app.on('before-quit', () => {
  for (const s of [settings, bookmarks, history, downloadsStore, searches]) s?.flush();
});

app.on('window-all-closed', () => app.quit());
