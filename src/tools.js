// Strumenti leggeri di Neonix: schede in pausa, prestazioni, modalità gioco, mini player,
// schermate. Nessun lavoro in background: tutto avviene solo quando serve.
const { app, ipcMain, webContents, clipboard, nativeImage } = require('electron');
const fs = require('fs');
const os = require('os');
const path = require('path');

const RESTORE_URL = 'about:blank#neonix-ripristina=';

// Da eseguire in ogni riquadro della pagina: mette il video più grande nella finestrella.
const PIP_CODE = `(async () => {
  if (document.pictureInPictureElement) { await document.exitPictureInPicture(); return 'off'; }
  const list = [...document.querySelectorAll('video')].filter((v) => v.readyState >= 1 && v.videoWidth > 0)
    .sort((a, b) => (b.clientWidth * b.clientHeight + (b.paused ? 0 : 1e7)) - (a.clientWidth * a.clientHeight + (a.paused ? 0 : 1e7)));
  if (!list.length) return 'none';
  list[0].disablePictureInPicture = false;
  await list[0].requestPictureInPicture();
  return 'on';
})()`;

function setupTools() {
  // ---------------------------------------------------------------- schede in pausa
  // Una scheda in pausa non ha più nessun processo: si conservano solo cronologia, posizione
  // di scorrimento e moduli compilati, che tornano al loro posto al risveglio.
  const sleeping = new Map(); // gettone -> { entries, index }
  const capturing = new Set(); // schede che usano microfono/webcam (es. chiamate)
  let nextToken = 1;

  const alive = (id) => {
    const wc = webContents.fromId(id);
    return wc && !wc.isDestroyed() ? wc : null;
  };

  ipcMain.handle('tab:sleep', (_e, id, force) => {
    const wc = alive(id);
    if (!wc) return null;
    if (!force && (capturing.has(id) || wc.isCurrentlyAudible() || wc.isDevToolsOpened() || wc.isBeingCaptured())) return null;
    const entries = wc.navigationHistory.getAllEntries();
    if (!entries.length) return null;
    const token = String(nextToken++);
    sleeping.set(token, { entries, index: wc.navigationHistory.getActiveIndex() });
    return token;
  });
  ipcMain.on('tab:forget', (_e, token) => sleeping.delete(String(token)));

  // Il ripristino della cronologia funziona solo su una pagina che non ha ancora caricato
  // niente: togliamo l'indirizzo prima dell'aggancio e poi ripristiniamo.
  function watchRestores(win) {
    const queue = [];
    win.webContents.on('will-attach-webview', (_e, _prefs, params) => {
      const src = String(params.src || '');
      const token = src.startsWith(RESTORE_URL) ? src.slice(RESTORE_URL.length) : null;
      if (token) params.src = '';
      queue.push(token);
    });
    win.webContents.on('did-attach-webview', (_e, wc) => {
      const token = queue.shift();
      if (!token) return;
      const saved = sleeping.get(token);
      sleeping.delete(token);
      if (!saved) return;
      wc.navigationHistory.restore(saved).catch(() => {
        const url = saved.entries[saved.index]?.url;
        if (url && !wc.isDestroyed()) wc.loadURL(url).catch(() => {});
      });
    });
  }

  // ---------------------------------------------------------------- prestazioni
  ipcMain.handle('perf:get', (_e, ids = []) => {
    const metrics = app.getAppMetrics();
    const byPid = new Map(metrics.map((m) => [m.pid, m]));
    const mb = (m) => Math.round((m?.memory?.privateBytes ?? m?.memory?.workingSetSize ?? 0) / 1024);
    const tabs = {};
    for (const id of ids) {
      const wc = alive(id);
      const m = wc && byPid.get(wc.getOSProcessId());
      if (m) tabs[id] = { mb: mb(m), cpu: m.cpu.percentCPUUsage };
    }
    return {
      mb: metrics.reduce((a, m) => a + mb(m), 0),
      cpu: metrics.reduce((a, m) => a + m.cpu.percentCPUUsage, 0),
      processes: metrics.length,
      ramTotal: Math.round(os.totalmem() / 1048576),
      ramFree: Math.round(os.freemem() / 1048576),
      tabs,
    };
  });

  // ---------------------------------------------------------------- modalità gioco
  // Windows dà la precedenza al gioco: i processi di Neonix scendono di priorità.
  let gameMode = false;
  const applyPriority = () => {
    const level = gameMode ? os.constants.priority.PRIORITY_BELOW_NORMAL : os.constants.priority.PRIORITY_NORMAL;
    for (const m of app.getAppMetrics()) {
      try { os.setPriority(m.pid, level); } catch { /* processo appena chiuso o protetto */ }
    }
  };
  ipcMain.handle('game:set', (_e, on) => { gameMode = !!on; applyPriority(); return gameMode; });

  // ---------------------------------------------------------------- mini player e schermata
  ipcMain.handle('tab:pip', async (_e, id) => {
    const wc = alive(id);
    if (!wc) return 'none';
    for (const frame of wc.mainFrame.framesInSubtree) {
      try {
        const r = await frame.executeJavaScript(PIP_CODE, true);
        if (r !== 'none') return r;
      } catch { /* riquadro senza video o non accessibile */ }
    }
    return 'none';
  });

  ipcMain.handle('tab:screenshot', async (_e, id) => {
    const wc = alive(id);
    if (!wc) return null;
    const png = (await wc.capturePage()).toPNG();
    if (!png.length) return null;
    const dir = path.join(app.getPath('pictures'), 'Neonix');
    await fs.promises.mkdir(dir, { recursive: true });
    const d = new Date();
    const two = (n) => String(n).padStart(2, '0');
    const name = `Neonix ${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}.${two(d.getMinutes())}.${two(d.getSeconds())}.png`;
    await fs.promises.writeFile(path.join(dir, name), png);
    clipboard.writeImage(nativeImage.createFromBuffer(png));
    return name;
  });

  return {
    watchRestores,
    // Una scheda nuova in modalità gioco deve partire già con la priorità bassa.
    tabCreated(wc) {
      const id = wc.id;
      wc.on('did-navigate', () => { capturing.delete(id); if (gameMode) applyPriority(); });
      wc.once('destroyed', () => capturing.delete(id));
    },
    mediaGranted(wc) { if (wc) capturing.add(wc.id); },
  };
}

module.exports = { setupTools };
