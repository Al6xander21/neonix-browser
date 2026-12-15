// Aggiornamenti automatici da GitHub Releases (solo nella versione installata con il Setup).
const { app, ipcMain } = require('electron');
const { autoUpdater } = require('electron-updater');

const CHECK_EVERY = 2 * 60 * 60 * 1000; // ogni 2 ore

let state = { status: 'idle', version: null, percent: 0, error: null };

function setupUpdater(send) {
  const update = (patch) => {
    state = { ...state, ...patch };
    send('update:state', state);
  };

  // La versione portatile e "npm start" non possono aggiornarsi da sole.
  const supported = app.isPackaged && !process.env.PORTABLE_EXECUTABLE_DIR;
  ipcMain.handle('update:state', () => ({ ...state, supported, current: app.getVersion() }));

  if (!supported) {
    ipcMain.handle('update:check', () => ({ ...state, supported }));
    ipcMain.handle('update:install', () => false);
    return;
  }

  autoUpdater.autoDownload = true; // scarica in background, installa solo quando clicchi
  autoUpdater.autoInstallOnAppQuit = true; // oppure alla prossima chiusura di Neonix
  autoUpdater.logger = null;
  autoUpdater.disableWebInstaller = true;

  autoUpdater.on('checking-for-update', () => update({ status: 'checking', error: null }));
  autoUpdater.on('update-available', (info) => update({ status: 'downloading', version: info.version, percent: 0 }));
  autoUpdater.on('update-not-available', () => update({ status: 'latest' }));
  autoUpdater.on('download-progress', (p) => update({ status: 'downloading', percent: Math.round(p.percent) }));
  autoUpdater.on('update-downloaded', (info) => update({ status: 'ready', version: info.version, percent: 100 }));
  autoUpdater.on('error', (err) => update({ status: 'error', error: String(err?.message || err).split('\n')[0] }));

  const check = () => autoUpdater.checkForUpdates().catch(() => { /* gestito da 'error' */ });

  // Si controlla anche con un aggiornamento già pronto: se nel frattempo ne è uscito uno più
  // nuovo, si scarica quello.
  ipcMain.handle('update:check', async () => {
    if (state.status !== 'downloading') await check();
    return { ...state, supported };
  });
  ipcMain.handle('update:install', () => {
    if (state.status !== 'ready') return false;
    // Installazione silenziosa, poi Neonix si riapre da solo con le stesse schede.
    setImmediate(() => autoUpdater.quitAndInstall(true, true));
    return true;
  });

  setTimeout(check, 8000);
  setInterval(check, CHECK_EVERY);
}

module.exports = { setupUpdater };
