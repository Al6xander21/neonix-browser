// Neonix Browser — processo principale (Electron)
const {
  app, BrowserWindow, ipcMain, session, Menu, clipboard, shell, webContents, nativeTheme,
} = require('electron');
const path = require('path');
const fs = require('fs');
const { ElectronBlocker, adsAndTrackingLists, Request } = require('@ghostery/adblocker-electron');
const { parse: parseDomain } = require('tldts-experimental');
const Store = require('./store');
const { setupUpdater } = require('./updater');

const PARTITION = 'persist:neonix';
const APP_NAME = 'Neonix';
const LISTS_MAX_AGE = 3 * 24 * 60 * 60 * 1000; // aggiorna le liste ogni 3 giorni
const EXTRA_LISTS = [
  // Lista italiana per i siti in italiano
  'https://easylist-downloads.adblockplus.org/easylistitaly.txt',
];

app.setName(APP_NAME);
nativeTheme.themeSource = 'dark';
// Gli script anti-pubblicità a volte falliscono su pagine che cambiano mentre vengono
// iniettati: è innocuo, quindi non riempiamo il log con questi avvisi.
process.on('unhandledRejection', (reason) => {
  if (!/Script failed to execute/.test(String(reason))) console.error(reason);
});
// Profilo separato per test/sviluppo, così non si scontra con il Neonix installato.
if (process.env.NEONIX_PROFILE_DIR) app.setPath('userData', process.env.NEONIX_PROFILE_DIR);

// Se Neonix è già aperto, la seconda copia passa il controllo a quella aperta e si chiude
// subito, senza aprire finestre né scrivere nel profilo.
if (!app.requestSingleInstanceLock()) {
  app.exit(0);
}

let mainWindow = null;
let blocker = null;
let blockerReady = false;
let settings, bookmarks, history, downloadsStore;
const downloads = new Map(); // id -> { item, info }
const tabBlocked = new Map(); // webContentsId -> numero di richieste bloccate
const pendingBlockedNotify = new Set();
let blockedFlushTimer = null;

// ------------------------------------------------------------------ utilità

function hostOf(url) {
  try {
    const u = new URL(url);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    return u.hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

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
  ses.webRequest.onBeforeSendHeaders({ urls: ['https://accounts.google.com/*'] }, (details, callback) => {
    const headers = details.requestHeaders;
    headers['User-Agent'] = FIREFOX_UA;
    // Firefox non invia i "client hints" di Chromium: li togliamo per coerenza.
    for (const k of Object.keys(headers)) if (/^sec-ch-ua/i.test(k)) delete headers[k];
    callback({ requestHeaders: headers });
  });
  ses.registerPreloadScript({ type: 'frame', filePath: path.join(__dirname, 'frame-preload.js') });
}

// ------------------------------------------------------------------ adblock

async function initBlocker(ses, { forceRefresh = false } = {}) {
  const cacheFile = path.join(app.getPath('userData'), 'adblock-engine.bin');
  let stale = true;
  try {
    stale = Date.now() - fs.statSync(cacheFile).mtimeMs > LISTS_MAX_AGE;
  } catch { /* nessuna cache */ }
  if (forceRefresh || stale) {
    try { fs.unlinkSync(cacheFile); } catch { /* ok */ }
  }

  const caching = {
    path: cacheFile,
    read: fs.promises.readFile,
    write: fs.promises.writeFile,
  };

  let engine;
  try {
    engine = await ElectronBlocker.fromLists(fetch, [...adsAndTrackingLists, ...EXTRA_LISTS], {
      enableCompression: true,
      loadNetworkFilters: true,
      loadCosmeticFilters: true,
    }, caching);
  } catch (err) {
    console.error('Impossibile scaricare le liste, uso solo quelle principali', err);
    try {
      engine = await ElectronBlocker.fromPrebuiltAdsAndTracking(fetch, caching);
    } catch (err2) {
      console.error('Adblock non disponibile (offline?)', err2);
      send('adblock:status', adblockStatus());
      return;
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
    const { active, styles } = blocker.getCosmeticsFilters({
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
    });
    if (active !== false && styles.length > 0) event.sender.insertCSS(styles, { cssOrigin: 'user' });
    return undefined;
  };

  const countBlocked = (request) => countBlockedFor(request.tabId);
  blocker.on('request-blocked', countBlocked);
  blocker.on('request-redirected', countBlocked); // script pubblicitari sostituiti da versioni innocue

  blocker.enableBlockingInSession(ses);
  blockerReady = true;
  send('adblock:status', adblockStatus());
  loadPopupHosts(forceRefresh).catch((err) => console.error('Regole popup non caricate', err));
}

// YouTube riconosce gli scriptlet delle liste e blocca il video ("Hai riscontrato interruzioni?").
// Lì usiamo invece il "salta pubblicità" di frame-preload.js.
const YOUTUBE_HOSTS = /(^|\.)(youtube\.com|youtube-nocookie\.com)$/i;

function countBlockedFor(tabId) {
  const s = settings.get();
  s.blockedTotal = (s.blockedTotal || 0) + 1;
  settings.save();
  if (tabId !== undefined && tabId !== -1) {
    tabBlocked.set(tabId, (tabBlocked.get(tabId) || 0) + 1);
    pendingBlockedNotify.add(tabId);
  }
  scheduleBlockedFlush();
}

// ------------------------------------------------------------------ blocco popup
// Il motore Ghostery ignora le regole "$popup" delle liste: le estraiamo noi e le usiamo
// per bloccare le finestre/schede pubblicitarie aperte dai siti.
let popupHosts = new Set();
const AD_CLICK_HOSTS = /(^|\.)(googleadservices\.com|doubleclick\.net|googlesyndication\.com|adservice\.google\.[a-z.]+|ad\.doubleclick\.net)$/i;
const AD_CLICK_PATH = /\/pagead\/|\/aclk\?|[?&]adurl=/i;

async function loadPopupHosts(forceRefresh = false) {
  const file = path.join(app.getPath('userData'), 'popup-hosts.json');
  let stale = true;
  try { stale = Date.now() - fs.statSync(file).mtimeMs > LISTS_MAX_AGE; } catch { /* nessun file */ }
  if (!forceRefresh && !stale) {
    try { popupHosts = new Set(JSON.parse(fs.readFileSync(file, 'utf8'))); return; } catch { /* rigenera */ }
  }
  const hosts = new Set();
  const lists = [...adsAndTrackingLists, ...EXTRA_LISTS];
  await Promise.all(lists.map(async (listUrl) => {
    try {
      const text = await (await fetch(listUrl)).text();
      for (const line of text.split('\n')) {
        // es. ||dominio-pubblicita.com^$popup   oppure  ||dominio.com^$popup,third-party
        const m = /^\|\|([a-z0-9.-]+\.[a-z]{2,})\^?\$([^#\s]+)$/i.exec(line.trim());
        if (!m) continue;
        const opts = m[2].split(',');
        if (opts.includes('popup') && !opts.some((o) => o.startsWith('domain=') || o.startsWith('~') || o === 'badfilter')) {
          hosts.add(m[1].toLowerCase());
        }
      }
    } catch { /* lista non raggiungibile: si usano le altre */ }
  }));
  if (hosts.size) {
    popupHosts = hosts;
    fs.writeFileSync(file, JSON.stringify([...hosts]));
  }
}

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
  if (hostMatches(popupHosts, u.hostname)) return true;
  // Domini pubblicitari delle liste normali (valutati come se fossero un riquadro incorporato)
  try {
    const { match } = blocker.match(Request.fromRawDetails({ url, sourceUrl: openerUrl || '', type: 'sub_frame' }));
    return !!match;
  } catch { return false; }
}

function scriptletsFor(url, wc) {
  const none = { code: '', youtube: false };
  if (!blocker || !blockerReady || !settings.get().adblock || !/^https?:/i.test(url)) return none;
  let top = url;
  try { top = wc.getURL() || url; } catch { /* ignora */ }
  if (isSiteAllowed(top) || isSiteAllowed(url)) return none;
  const parsed = parseDomain(url);
  if (YOUTUBE_HOSTS.test(parsed.hostname || '')) return { code: '', youtube: true };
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
  if (active === false || !scripts.length) return none;
  return { code: scripts.map((s) => `try{${s}}catch(e){}`).join('\n'), youtube: false };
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
  try {
    listsDate = fs.statSync(path.join(app.getPath('userData'), 'adblock-engine.bin')).mtimeMs;
  } catch { /* ok */ }
  return {
    enabled: s.adblock,
    ready: blockerReady,
    total: s.blockedTotal || 0,
    whitelist: s.whitelist,
    listsDate,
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
    backgroundColor: '#07070c',
    title: APP_NAME,
    icon: path.join(__dirname, '..', 'build', 'icon.png'),
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#07070c', symbolColor: '#c9c9de', height: 42 },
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
  mainWindow.once('ready-to-show', () => mainWindow.show());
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
  mainWindow.on('enter-full-screen', () => send('window:fullscreen', true));
  mainWindow.on('leave-full-screen', () => send('window:fullscreen', false));
  mainWindow.on('closed', () => { mainWindow = null; });

  // Sicurezza: le pagine web nelle schede non hanno mai accesso a Node.
  mainWindow.webContents.on('will-attach-webview', (_e, prefs, params) => {
    delete prefs.preload;
    prefs.nodeIntegration = false;
    prefs.contextIsolation = true;
    prefs.sandbox = true;
    params.partition = PARTITION;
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
  if (ctrl && input.shift && k === 't') return 'reopen-tab';
  if (ctrl && input.shift && k === 'i') return 'devtools';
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

function setupGuestContents(contents) {
  const host = () => contents.hostWebContents;

  // target=_blank e window.open → nuova scheda
  contents.setWindowOpenHandler(({ url, disposition }) => {
    if (url && url !== 'about:blank') {
      let opener = '';
      try { opener = contents.getURL(); } catch { /* ignora */ }
      if (isAdPopup(url, opener)) {
        countBlockedFor(contents.id);
        host()?.send('popup:blocked', { url });
      } else {
        host()?.send('tabs:open', { url, background: disposition === 'background-tab' });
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
    const openTab = (url) => host()?.send('tabs:open', { url, background: true });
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
        { label: `Cerca "${q.length > 30 ? q.slice(0, 30) + '…' : q}"`, click: () => host()?.send('tabs:search', q) },
        { type: 'separator' },
      );
    }
    t.push(
      { label: 'Indietro', enabled: contents.navigationHistory.canGoBack(), click: () => contents.navigationHistory.goBack() },
      { label: 'Avanti', enabled: contents.navigationHistory.canGoForward(), click: () => contents.navigationHistory.goForward() },
      { label: 'Ricarica', click: () => contents.reload() },
      { type: 'separator' },
      { label: 'Ispeziona', click: () => contents.inspectElement(p.x, p.y) },
    );
    Menu.buildFromTemplate(t).popup();
  });
}

// ------------------------------------------------------------------ IPC

function registerIpc(ses) {
  ipcMain.handle('settings:get', () => settings.get());
  ipcMain.handle('settings:set', (_e, patch) => {
    const allowed = ['searchEngine', 'accent', 'showBookmarksBar', 'restoreSession', 'animations'];
    const s = settings.get();
    for (const key of allowed) if (key in patch) s[key] = patch[key];
    settings.save();
    send('settings:changed', s);
    return s;
  });

  // Richiesta sincrona dal preload di ogni pagina/iframe: restituisce gli scriptlet
  // anti-pubblicità da eseguire subito, prima degli script del sito.
  ipcMain.on('neonix:scriptlets', (event, url) => {
    try { event.returnValue = scriptletsFor(String(url || ''), event.sender); } catch { event.returnValue = { code: '', youtube: false }; }
  });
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
    blockerReady = false;
    send('adblock:status', adblockStatus());
    await initBlocker(ses, { forceRefresh: true });
    return adblockStatus();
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
  ipcMain.handle('history:clear', () => history.set([]));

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
    return true;
  });

  ipcMain.handle('window:toggle-fullscreen', () => {
    if (mainWindow) mainWindow.setFullScreen(!mainWindow.isFullScreen());
  });
  ipcMain.handle('window:set-overlay', (_e, color) => {
    try { mainWindow?.setTitleBarOverlay({ color, symbolColor: '#c9c9de', height: 42 }); } catch { /* ignore */ }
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
  });
  bookmarks = new Store(dir, 'bookmarks', []);
  history = new Store(dir, 'history', []);
  downloadsStore = new Store(dir, 'downloads', []);

  Menu.setApplicationMenu(null);

  const ses = session.fromPartition(PARTITION);
  ses.setUserAgent(cleanUserAgent(ses.getUserAgent()));
  app.userAgentFallback = cleanUserAgent(app.userAgentFallback);
  ses.setPermissionRequestHandler((_wc, permission, callback) => {
    // Permessi comuni consentiti; quelli più sensibili sono negati.
    const ok = ['fullscreen', 'clipboard-sanitized-write', 'notifications', 'media', 'pointerLock', 'display-capture', 'mediaKeySystem'];
    callback(ok.includes(permission));
  });

  setupGoogleLogin(ses);
  setupDownloads(ses);
  registerIpc(ses);
  createWindow();
  setupUpdater(send);
  initBlocker(ses).catch((err) => console.error(err));
});

app.on('before-quit', () => {
  for (const s of [settings, bookmarks, history, downloadsStore]) s?.flush();
});

app.on('window-all-closed', () => app.quit());
