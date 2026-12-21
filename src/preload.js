// Ponte sicuro tra l'interfaccia e il processo principale.
const { contextBridge, ipcRenderer } = require('electron');

const invoke = (ch) => (...args) => ipcRenderer.invoke(ch, ...args);
const on = (ch) => (cb) => {
  const fn = (_e, ...args) => cb(...args);
  ipcRenderer.on(ch, fn);
  return () => ipcRenderer.removeListener(ch, fn);
};

contextBridge.exposeInMainWorld('neonix', {
  settings: { get: invoke('settings:get'), set: invoke('settings:set'), onChange: on('settings:changed') },
  newtab: { getBg: invoke('newtab:get-bg'), pickBg: invoke('newtab:pick-bg'), clearBg: invoke('newtab:clear-bg'), icon: invoke('newtab:icon') },
  adblock: {
    status: invoke('adblock:status'),
    setGlobal: invoke('adblock:set-global'),
    setSite: invoke('adblock:set-site'),
    allowOnce: invoke('adblock:allow-once'),
    tabCount: invoke('adblock:tab-count'),
    resetTab: invoke('adblock:reset-tab'),
    updateLists: invoke('adblock:update-lists'),
    setFilters: invoke('shield:set-filters'),
    setPrivacy: invoke('shield:set-privacy'),
    setCustom: invoke('shield:set-custom'),
    resetStats: invoke('shield:reset-stats'),
    pick: invoke('shield:pick'),
    onElementBlocked: on('shield:element-blocked'),
    onStatus: on('adblock:status'),
    onBlocked: on('adblock:blocked'),
  },
  bookmarks: { get: invoke('bookmarks:get'), toggle: invoke('bookmarks:toggle'), remove: invoke('bookmarks:remove'), onChange: on('bookmarks:changed') },
  search: { suggest: invoke('search:suggest'), forget: invoke('search:forget') },
  history: { add: invoke('history:add'), update: invoke('history:update'), get: invoke('history:get'), remove: invoke('history:remove'), clear: invoke('history:clear') },
  downloads: {
    get: invoke('downloads:get'), open: invoke('downloads:open'), show: invoke('downloads:show'),
    cancel: invoke('downloads:cancel'), pause: invoke('downloads:pause'), clear: invoke('downloads:clear'),
    folder: invoke('downloads:folder'), onUpdate: on('downloads:update'),
  },
  session: { save: (tabs) => ipcRenderer.send('session:save', tabs) },
  data: { clear: invoke('data:clear') },
  win: {
    toggleFullscreen: invoke('window:toggle-fullscreen'),
    onFullscreen: on('window:fullscreen'),
  },
  app: { initialUrls: invoke('app:initial-urls'), version: invoke('app:version') },
  update: { state: invoke('update:state'), check: invoke('update:check'), install: invoke('update:install'), onState: on('update:state') },
  tab: {
    sleep: invoke('tab:sleep'), forget: (token) => ipcRenderer.send('tab:forget', token),
    pip: invoke('tab:pip'), screenshot: invoke('tab:screenshot'),
  },
  priv: { open: invoke('private:open'), end: invoke('private:end') },
  perf: invoke('perf:get'),
  gameMode: invoke('game:set'),
  onOpenTab: on('tabs:open'),
  onPopupBlocked: on('popup:blocked'),
  onPermissionAsk: on('permission:ask'),
  onPageBlocked: on('page:blocked'),
  permission: { answer: invoke('permission:answer') },
  popup: { allowSite: invoke('popup:allow-site') },
  onSearch: on('tabs:search'),
  onShortcut: on('shortcut'),
});
