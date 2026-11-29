// Gira all'inizio di ogni pagina (e di ogni iframe) aperta nelle schede.
const { webFrame, ipcRenderer } = require('electron');

// 0) Anti-pubblicità: gli scriptlet (es. quelli che tolgono le pubblicità di YouTube)
//    devono partire PRIMA degli script del sito, quindi li chiediamo in modo sincrono.
try {
  const code = ipcRenderer.sendSync('neonix:scriptlets', location.href);
  if (code) webFrame.executeJavaScript(code);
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
