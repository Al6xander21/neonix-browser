// Gira all'inizio di ogni pagina (e di ogni iframe) aperta nelle schede.
const { webFrame, ipcRenderer, contextBridge } = require('electron');

// YouTube: invece di impedire alla pubblicità di caricarsi (YouTube se ne accorge e blocca
// il video), la lasciamo partire ma resta invisibile e muta e viene saltata all'istante.
const YOUTUBE_AD_SKIPPER = `(() => {
  if (window.__neonixYtSkipper) return;
  window.__neonixYtSkipper = true;

  // 1) Gli annunci vengono tolti dai dati che YouTube manda al player (pagina iniziale,
  //    risposte /youtubei/v1/player e /next): il player non sa che c'erano, quindi non
  //    li mostra né all'inizio né a metà video.
  const AD_KEYS = ['adPlacements', 'playerAds', 'adSlots', 'adBreakHeartbeatParams'];
  const hasAdKeys = (s) => typeof s === 'string' && AD_KEYS.some((k) => s.indexOf(k) !== -1);
  const pruneOne = (o) => { if (o && typeof o === 'object') for (const k of AD_KEYS) if (k in o) delete o[k]; };
  const prune = (o) => {
    try {
      if (!o || typeof o !== 'object') return o;
      const list = Array.isArray(o) ? o : [o];
      for (const x of list) {
        if (!x || typeof x !== 'object') continue;
        pruneOne(x);
        pruneOne(x.playerResponse);
        if (x.response) pruneOne(x.response.playerResponse);
      }
    } catch (e) {}
    return o;
  };
  let initialPlayerResponse;
  try {
    Object.defineProperty(window, 'ytInitialPlayerResponse', {
      configurable: true,
      get: () => initialPlayerResponse,
      set: (v) => { initialPlayerResponse = prune(v); },
    });
  } catch (e) {}
  const nativeParse = JSON.parse;
  JSON.parse = function (text, reviver) {
    const r = nativeParse.call(this, text, reviver);
    return hasAdKeys(text) ? prune(r) : r;
  };
  const nativeFetch = window.fetch;
  window.fetch = function (input, init) {
    const url = typeof input === 'string' ? input : (input && input.url) || '';
    const p = nativeFetch.apply(this, arguments);
    if (!/\\/youtubei\\/v1\\/(player|next|reel)/.test(url)) return p;
    return p.then(async (res) => {
      try {
        const text = await res.clone().text();
        if (!hasAdKeys(text)) return res;
        const obj = prune(nativeParse(text));
        const clean = new Response(JSON.stringify(obj), { status: res.status, statusText: res.statusText, headers: res.headers });
        Object.defineProperty(clean, 'url', { value: res.url });
        return clean;
      } catch (e) { return res; }
    });
  };

  // 1b) Anti-"I blocchi degli annunci violano i Termini di servizio": la richiesta del video
  //     viene fatta in una variante per cui YouTube non applica il controllo anti-adblock.
  //     Se YouTube risponde comunque con la schermata di blocco (o il video resta fermo),
  //     si ricarica il video con la variante successiva, senza che l'utente veda niente.
  const isPremium = () => {
    try {
      return window.ytInitialData?.topbar?.desktopTopbarRenderer?.logo?.topbarLogoRenderer?.iconImage?.iconType === 'YOUTUBE_PREMIUM_LOGO'
        || document.getElementById('masthead')?.getAttribute('logo-type') === 'YOUTUBE_PREMIUM_LOGO';
    } catch (e) { return false; }
  };
  const ALL_VARIANTS = location.pathname.startsWith('/embed/') ? ['channel', 'eafg'] : ['channel', 'oaeb', 'eafg'];
  let variants = ALL_VARIANTS.slice();
  let lastSent = null; // variante usata nell'ultima richiesta del video fatta da noi
  const applyVariant = (body) => {
    const v = variants[0];
    if (!v || isPremium()) return;
    const client = body.context && body.context.client;
    if (!client) return;
    if (v === 'channel' && (client.clientName === 'WEB' || client.clientName === 'WEB_EMBEDDED_PLAYER')) client.clientScreen = 'CHANNEL';
    lastSent = v;
    if (v === 'oaeb') body.params = 'oAEBogYBLg';
    if (v === 'eafg') body.params = 'eAFgAQ';
    const cpc = body.playbackContext && body.playbackContext.contentPlaybackContext;
    if (cpc && typeof cpc.referer === 'string' && !cpc.referer.endsWith('#reloadxhr')) cpc.referer += '#reloadxhr';
  };
  const nativeStringify = JSON.stringify;
  JSON.stringify = function (value) {
    try {
      if (value && typeof value === 'object' && !Array.isArray(value)
        && (value.attestationRequest || (value.context && value.context.thirdParty && value.context.thirdParty.embeddedPlayerContext))) {
        applyVariant(value);
      }
    } catch (e) {}
    return nativeStringify.apply(this, arguments);
  };
  // YouTube passa al player una funzione "onAbnormalityDetected" che blocca il video
  // quando si accorge dell'adblock: la sostituiamo con una che non fa niente.
  try {
    // Leggere il testo di una funzione costa: ogni funzione si controlla una volta sola.
    const checked = new WeakMap();
    const fnText = Function.prototype.toString;
    const isDetector = (fn) => {
      let bad = checked.get(fn);
      if (bad === undefined) { bad = fnText.call(fn).includes('onAbnormalityDetected'); checked.set(fn, bad); }
      return bad;
    };
    window.Promise.prototype.then = new Proxy(window.Promise.prototype.then, {
      apply: (fn, self, args) => {
        try {
          if (typeof args[0] === 'function' && isDetector(args[0])) args[0] = function () {};
        } catch (e) {}
        return Reflect.apply(fn, self, args);
      },
    });
  } catch (e) {}
  let lastVideo = '';
  let retries = 0;
  let stallSince = 0;
  let cooldownUntil = 0;
  let enforcementSeen = false;
  const setHideError = (on) => { try { document.documentElement.classList.toggle('neonix-yt-unblock', on); } catch (e) {} };
  const currentVideoId = () => new URLSearchParams(location.search).get('v') || (location.pathname.startsWith('/embed/') ? location.pathname.split('/')[2] : '') || '';
  const reloadWithNextVariant = (player, resp) => {
    // Nella risposta di blocco a volte manca videoDetails: l'ID si prende dall'indirizzo.
    const vid = (resp && resp.videoDetails && resp.videoDetails.videoId) || currentVideoId();
    if (!vid || retries >= ALL_VARIANTS.length * 2) return;
    retries++;
    // La prima risposta (già nella pagina) non ha usato nessuna variante: si prova la prima.
    // Se invece era già stata usata la variante corrente, si passa alla successiva.
    if (lastSent && lastSent === variants[0]) {
      variants = variants.slice(1);
      if (!variants.length) variants = ALL_VARIANTS.slice(); // si ricomincia il giro
    }
    lastSent = null;
    cooldownUntil = Date.now() + 3000;
    const qs = new URLSearchParams(location.search);
    const start = (resp.playerConfig && resp.playerConfig.playbackStartConfig && resp.playerConfig.playbackStartConfig.startSeconds) || parseInt(qs.get('t'), 10) || 0;
    stallSince = 0;
    try { player.loadVideoById(vid, start); } catch (e) {}
  };
  const guard = () => {
    if (isPremium()) return;
    const href = location.href;
    if (!href.includes('/watch?') && !href.includes('/embed/')) { variants = ALL_VARIANTS.slice(); retries = 0; return; }
    const player = document.getElementById('movie_player');
    if (!player || !player.getPlayerResponse) return;
    let resp, stats, prog;
    try { resp = player.getPlayerResponse(); stats = player.getStatsForNerds && player.getStatsForNerds(); prog = player.getProgressState && player.getProgressState(); } catch (e) { return; }
    const vid = currentVideoId();
    if (vid !== lastVideo) { lastVideo = vid; retries = 0; stallSince = 0; if (!variants.length) variants = ALL_VARIANTS.slice(); }
    if (Date.now() < cooldownUntil) return;
    // Pubblicità "cucite" dentro il video (SSAP): si salta alla fine del pezzo.
    if (stats && typeof stats.debug_info === 'string' && stats.debug_info.startsWith('SSAP, AD')) {
      if (prog && prog.duration > 0) try { player.seekTo(prog.duration); } catch (e) {}
      return;
    }
    if (!resp) return;
    const ps = resp.playabilityStatus || {};
    const es = ps.errorScreen;
    const runs = es ? nativeStringify((es.playerErrorMessageRenderer && es.playerErrorMessageRenderer.subreason && es.playerErrorMessageRenderer.subreason.runs)
      || (es.playerInterstitialRenderer && es.playerInterstitialRenderer.content)) || '' : '';
    const enforced = (ps.status === 'UNPLAYABLE' || ps.status === 'ERROR')
      && !(es && es.playerErrorMessageRenderer && es.playerErrorMessageRenderer.playerCaptchaViewModel)
      && (!!(es && es.enforcementMessageViewModel) || runs.includes('support.google.com/youtube/answer/3037019'));
    if (enforced) { enforcementSeen = true; setHideError(true); reloadWithNextVariant(player, resp); return; }
    if (ps.status === 'OK') {
      // Il video ora va: togliamo la schermata di blocco rimasta sopra al player.
      const flexy = document.querySelector('ytd-watch-flexy[player-unavailable]');
      if (flexy) flexy.removeAttribute('player-unavailable');
      if (enforcementSeen) setHideError(true);
    } else if (ps.status) setHideError(false);
    // Video fermo senza immagine (0x0) e senza buffer: YouTube l'ha bloccato in silenzio.
    const stuck = stats && stats.buffer_health_seconds === '0.00 s' && stats.resolution === '0x0'
      && player.getPlayerState && player.getPlayerState() === 3;
    if (stuck) {
      if (!stallSince) stallSince = Date.now();
      else if (Date.now() - stallSince > 6000) reloadWithNextVariant(player, resp);
    } else stallSince = 0;
  };
  setInterval(guard, 500);

  // 2) Riserva: se un annuncio arrivasse comunque, resta coperto e viene saltato subito.
  // NB: i contenitori delle pubblicità DENTRO il player non vanno nascosti con display:none,
  // altrimenti YouTube non avvia il video. Lì rendiamo solo trasparente il video dell'annuncio.
  const css = [
    // Durante l'annuncio il player viene coperto da uno schermo nero di Neonix: niente video,
    // niente tasto "Salta", niente barra gialla. Il velo blocca anche i clic sull'annuncio.
    '#movie_player.ad-showing::after, #movie_player.ad-interrupting::after {',
    '  content: ""; position: absolute; inset: 0; z-index: 2147483647; background: #000; pointer-events: auto; }',
    '#movie_player.ad-showing video, #movie_player.ad-interrupting video { opacity: 0 !important; }',
    '#movie_player.ad-showing .ytp-ad-player-overlay-layout, #movie_player.ad-showing .ytp-ad-player-overlay { opacity: 0 !important; }',
    // L'annuncio invisibile non deve ricevere clic (altrimenti apre la pagina dell'inserzionista).
    '#movie_player.ad-showing .html5-video-container, #movie_player.ad-showing .ytp-ad-player-overlay-layout,',
    '#movie_player.ad-showing .ytp-ad-player-overlay, #movie_player.ad-showing .ytp-ad-module a,',
    '#movie_player.ad-showing [class*="ytp-ad-"]:not([class*="skip"]):not([class*="preview"]) { pointer-events: none !important; }',
    '#player-ads, ytd-ad-slot-renderer, ytd-in-feed-ad-layout-renderer, ytd-banner-promo-renderer,',
    'ytd-promoted-sparkles-web-renderer, ytd-display-ad-renderer, #masthead-ad,',
    'ytd-rich-item-renderer:has(> #content > ytd-ad-slot-renderer), ytd-engagement-panel-section-list-renderer[target-id="engagement-panel-ads"]',
    '{ display: none !important; }',
    // Avvisi anti-adblock (finestra "Gli adblocker non sono consentiti" e notifiche).
    'ytd-enforcement-message-view-model, tp-yt-paper-dialog:has(ytd-enforcement-message-view-model),',
    '#toast:has(> #text-container > yt-formatted-string#text.yt-notification-action-renderer)',
    '{ display: none !important; }',
    // Mentre Neonix aggira il blocco (e dopo), la schermata d'errore non si vede e il player sì.
    'html.neonix-yt-unblock ytd-watch-flexy #error-screen, html.neonix-yt-unblock .ytdMiniplayerPlayerContainerPlayabilityError { display: none !important; }',
    'html.neonix-yt-unblock ytd-watch-flexy :is(#player-container-outer, #cinematics-container, #ytd-player, #ytd-player > #container) { visibility: visible !important; }',
  ].join('\\n');
  const addStyle = () => {
    if (document.getElementById('neonix-yt-css')) return;
    const st = document.createElement('style');
    st.id = 'neonix-yt-css';
    st.textContent = css;
    (document.head || document.documentElement).appendChild(st);
  };
  let skipping = false;
  let wasMuted = false;
  let wasRate = 1;
  const SKIP_BUTTONS = '.ytp-skip-ad-button, .ytp-ad-skip-button, .ytp-ad-skip-button-modern, .ytp-ad-skip-button-slot button, button[id^="skip-button"]';
  const tick = () => {
    if (!document.documentElement) return;
    addStyle();
    const player = document.getElementById('movie_player');
    if (!player) return;
    const enf = document.querySelector('ytd-enforcement-message-view-model');
    if (enf) {
      (enf.closest('tp-yt-paper-dialog') || enf).remove();
      document.querySelectorAll('tp-yt-iron-overlay-backdrop').forEach((b) => b.remove());
      try { if (player.getPlayerState && player.getPlayerState() === 2) player.playVideo(); } catch (e) {}
    }
    const video = player.querySelector('video');
    const ad = player.classList.contains('ad-showing') || player.classList.contains('ad-interrupting');
    if (ad) {
      if (!skipping) {
        skipping = true;
        wasMuted = video ? video.muted : false;
        wasRate = video ? (video.playbackRate || 1) : 1;
      }
      if (video) {
        video.muted = true;
        if (isFinite(video.duration) && video.duration > 0 && video.currentTime < video.duration - 0.1) {
          video.currentTime = video.duration - 0.05;
        }
      }
      document.querySelectorAll(SKIP_BUTTONS).forEach((b) => { try { b.click(); } catch (e) {} });
    } else if (skipping) {
      skipping = false;
      if (video) { video.muted = wasMuted; if (video.playbackRate !== wasRate) video.playbackRate = wasRate; }
      // Finito l'annuncio, fai partire subito il video vero se il player è rimasto fermo.
      [250, 800, 2000].forEach((ms) => setTimeout(() => {
        try {
          const st = player.getPlayerState ? player.getPlayerState() : null;
          if ((st === -1 || st === 5) && !player.classList.contains('ad-showing')) player.playVideo();
        } catch (e) {}
      }, ms));
    }
  };
  // Il controllo continuo serve solo durante un annuncio; per il resto bastano gli eventi qui
  // sotto, con un controllo di sicurezza più lento.
  let slow = 0;
  setInterval(() => { if (skipping || ++slow % 5 === 0) tick(); }, 100);
  // Reagisce subito quando il video dell'annuncio si carica (gli eventi media non risalgono,
  // ma si intercettano in fase di cattura).
  ['loadedmetadata', 'playing'].forEach((ev) => document.addEventListener(ev, tick, true));
  const start = () => {
    const player = document.getElementById('movie_player');
    if (!player) { setTimeout(start, 300); return; }
    new MutationObserver(tick).observe(player, { attributes: true, attributeFilter: ['class'] });
    tick();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start); else start();
})()`;

// 0b) Blocco finestre: i siti di pubblicità aggressiva aprono schede o finestre a ogni clic
//     (anche cliccando su "play" o sullo sfondo), con link invisibili grandi come la pagina o
//     con clic simulati. Una nuova finestra verso un ALTRO sito passa solo se l'utente ha
//     davvero cliccato un link verso quel sito, o un pulsante di un servizio noto (accesso,
//     condivisione, pagamento). Le finestre fermate compaiono in un avviso con "Apri comunque".
const POPUP_GUARD = (report) => `(() => {
  const report = window[${JSON.stringify(report)}];
  if (typeof report !== 'function') return;
  const site = (host) => {
    const p = String(host || '').toLowerCase().replace(/\\.$/, '').split('.');
    if (p.length <= 2 || /^\\d+$/.test(p[p.length - 1])) return p.join('.');
    const n = p[p.length - 2].length <= 3 && p[p.length - 1].length === 2 ? 3 : 2; // es. co.uk, com.br
    return p.slice(-n).join('.');
  };
  const here = site(location.hostname);
  let topSite = here;
  try { topSite = site(window.top.location.hostname); } catch (e) { topSite = null; }
  // Servizi che aprono finestre legittime da un pulsante.
  const KNOWN = /(^|\\.)(google\\.[a-z.]+|youtube\\.com|gstatic\\.com|facebook\\.com|fb\\.com|messenger\\.com|instagram\\.com|twitter\\.com|x\\.com|linkedin\\.com|pinterest\\.[a-z.]+|reddit\\.com|tumblr\\.com|whatsapp\\.com|telegram\\.org|t\\.me|discord\\.com|discord\\.gg|twitch\\.tv|tiktok\\.com|spotify\\.com|apple\\.com|icloud\\.com|microsoft\\.com|microsoftonline\\.com|live\\.com|office\\.com|github\\.com|gitlab\\.com|paypal\\.[a-z.]+|stripe\\.com|klarna\\.[a-z.]+|satispay\\.com|amazon\\.[a-z.]+|steampowered\\.com|steamcommunity\\.com|epicgames\\.com|wikipedia\\.org|yahoo\\.com|vk\\.com|bsky\\.app|threads\\.net|nexi\\.it|poste\\.it|agid\\.gov\\.it|spid\\.gov\\.it)$/i;
  const CONTROL = 'a[href],area[href],button,input,select,textarea,label,summary,option,[role=button],[role=link],[role=menuitem],[role=tab],[role=option],[role=checkbox],[contenteditable]';
  let gesture = null;
  const remember = (e) => { if (e.isTrusted) gesture = { t: performance.now(), el: (e.composedPath && e.composedPath()[0]) || e.target }; };
  for (const type of ['pointerdown', 'mousedown', 'click', 'touchstart', 'keydown']) addEventListener(type, remember, true);
  const recent = () => (gesture && performance.now() - gesture.t < 2000 ? gesture : null);
  const elementOf = (n) => (n && n.nodeType === 1 ? n : n && n.parentElement) || null;
  // Link invisibile o vuoto grande come buona parte della pagina: è una trappola.
  const isOverlay = (a) => {
    try {
      const r = a.getBoundingClientRect();
      if (r.width * r.height < innerWidth * innerHeight * 0.3) return false;
      const s = getComputedStyle(a);
      if (Number(s.opacity) < 0.1 || s.visibility === 'hidden') return true;
      return !a.textContent.trim() && !a.querySelector('img,picture,video,svg,canvas');
    } catch (e) { return false; }
  };
  const blocked = (raw, viaLink) => {
    let u;
    try { u = new URL(raw, location.href); } catch (e) { return false; }
    if (!/^https?:$/.test(u.protocol)) return false;
    const target = site(u.hostname);
    if (target === here || target === topSite) return false;
    const g = recent();
    if (!g) return true; // nessun clic dell'utente
    const el = elementOf(g.el);
    const ctl = el && el.closest(CONTROL);
    if (!ctl) return true; // clic sullo sfondo, sul video, su un riquadro qualsiasi
    const a = el.closest('a[href],area[href]');
    if (a) {
      if (isOverlay(a)) return true;
      let linkSite = '';
      try { linkSite = site(new URL(a.href, location.href).hostname); } catch (e) {}
      if (linkSite === target) return false;
      return !(viaLink && a === viaLink);
    }
    return !KNOWN.test(u.hostname);
  };

  const open = window.open;
  const guardedOpen = function (url) {
    if (url !== undefined && url !== '' && blocked(String(url))) { report(new URL(String(url), location.href).href); return null; }
    return open.apply(this, arguments);
  };
  try { Object.defineProperty(guardedOpen, 'toString', { value: () => 'function open() { [native code] }' }); } catch (e) {}
  window.open = guardedOpen;

  // Link che aprono una nuova scheda: clic veri su trappole e clic simulati dagli script.
  const newWindow = (a) => { const t = (a.getAttribute('target') || '').toLowerCase(); return t && t !== '_self' && t !== '_top' && t !== '_parent'; };
  const check = (a, trusted) => {
    if (!a || !a.href) return false;
    if (trusted) return isOverlay(a) && blocked(a.href) && (report(a.href), true);
    return newWindow(a) && blocked(a.href) && (report(a.href), true);
  };
  addEventListener('click', (e) => {
    const a = elementOf(e.target) && elementOf(e.target).closest('a[href],area[href]');
    if (a && check(a, e.isTrusted)) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);
  // a.click() / dispatchEvent su link non inseriti nella pagina (non arrivano al listener qui sopra).
  const A = [HTMLAnchorElement.prototype, HTMLAreaElement.prototype];
  const origClick = HTMLElement.prototype.click;
  HTMLElement.prototype.click = function () {
    if ((this instanceof HTMLAnchorElement || this instanceof HTMLAreaElement) && !this.isConnected && check(this, false)) return;
    return origClick.apply(this, arguments);
  };
  const origDispatch = EventTarget.prototype.dispatchEvent;
  EventTarget.prototype.dispatchEvent = function (ev) {
    if (ev && ev.type === 'click' && A.some((p) => p.isPrototypeOf(this)) && !this.isConnected && check(this, false)) return false;
    return origDispatch.apply(this, arguments);
  };
  void A;
})()`;

// 0) Anti-pubblicità: gli scriptlet (es. quelli che tolgono le pubblicità di YouTube)
//    devono partire PRIMA degli script del sito, quindi li chiediamo in modo sincrono.
try {
  const res = ipcRenderer.sendSync('neonix:scriptlets', location.href) || {};
  if (res.code) webFrame.executeJavaScript(res.code);
  if (res.youtube && window === window.top) webFrame.executeJavaScript(YOUTUBE_AD_SKIPPER);
  if (res.guard) {
    // Canale con un nome casuale: la pagina non lo conosce in anticipo.
    const name = `__nx${Math.random().toString(36).slice(2)}`;
    contextBridge.exposeInMainWorld(name, (url) => ipcRenderer.send('neonix:popup-blocked', String(url).slice(0, 2000)));
    webFrame.executeJavaScript(POPUP_GUARD(name));
  }
} catch { /* pagina speciale o blocco non pronto */ }

// 1) Passkey: alcuni siti chiedono a Windows una passkey appena si apre la pagina, e così
//    compare da sola la finestra "Sicurezza di Windows". Qui lasciamo passare la richiesta
//    solo se l'utente ha appena cliccato o premuto un tasto (es. "Usa passkey").
webFrame.executeJavaScript(`(() => {
  if (typeof CredentialsContainer === 'undefined') return;
  const P = CredentialsContainer.prototype;
  const origGet = P.get;
  const origCreate = P.create;
  const userActed = () => !navigator.userActivation || navigator.userActivation.isActive;
  const denied = () => Promise.reject(new DOMException('Passkey: serve un clic dell\\'utente', 'NotAllowedError'));
  P.get = function (options) {
    if (options && options.publicKey) {
      // Richiesta "silenziosa" (compilazione automatica): non la inoltriamo mai a Windows.
      if (options.mediation === 'conditional') return new Promise(() => {});
      if (!userActed()) return denied();
    }
    return origGet.call(this, options);
  };
  P.create = function (options) {
    if (options && options.publicKey && !userActed()) return denied();
    return origCreate.call(this, options);
  };
  if (typeof PublicKeyCredential !== 'undefined') {
    PublicKeyCredential.isConditionalMediationAvailable = () => Promise.resolve(false);
  }
})()`);

// 2) Accesso Google: Google rifiuta i browser basati su Electron. Su accounts.google.com
//    rendiamo coerenti con Firefox le proprietà JavaScript che Google controlla.
if (location.hostname === 'accounts.google.com') {
  webFrame.executeJavaScript(`(() => {
    const def = (obj, key, value) => {
      try { Object.defineProperty(obj, key, { get: () => value, configurable: true }); } catch {}
    };
    const ua = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:150.0) Gecko/20100101 Firefox/150.0';
    def(Navigator.prototype, 'userAgent', ua);
    def(Navigator.prototype, 'appVersion', '5.0 (Windows)');
    def(Navigator.prototype, 'vendor', '');
    def(Navigator.prototype, 'platform', 'Win32');
    def(Navigator.prototype, 'oscpu', 'Windows NT 10.0; Win64; x64');
    def(Navigator.prototype, 'userAgentData', undefined);
    try { delete window.chrome; } catch {}
  })()`);
}
