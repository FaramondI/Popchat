// Popchat : fenêtre transparente, toujours devant, qui laisse passer les clics et affiche /overlay du serveur.
const { app, BrowserWindow, Tray, Menu, screen, ipcMain, shell, globalShortcut, nativeImage } = require('electron');
const path = require('path'), fs = require('fs');

if (!app.requestSingleInstanceLock()) app.quit();

const CONFIG = path.join(app.getPath('userData'), 'config.json');
const load = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return {}; } };
const FIRST_RUN = !fs.existsSync(CONFIG);
let config = { server: 'https://popchat-5mni.onrender.com', key: '', volume: 0.7, ...load() };
const save = () => fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));

let overlay, settings, tray, muted = false, retry;

function overlayUrl() {
  const u = new URL('/overlay', config.server);
  u.searchParams.set('autoplay', '1');
  u.searchParams.set('volume', String(config.volume));
  if (config.key) u.searchParams.set('key', config.key);
  return u.href;
}

function createOverlay() {
  // shortcut: écran principal seulement ; ajouter un choix d'écran si quelqu'un en a plusieurs.
  const { bounds } = screen.getPrimaryDisplay();
  overlay = new BrowserWindow({
    ...bounds, transparent: true, frame: false, resizable: false, movable: false,
    skipTaskbar: true, focusable: false, hasShadow: false, show: false,
    webPreferences: { autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false },
  });
  overlay.setBounds(bounds); // Windows réduit la fenêtre à la zone sans barre des tâches à la création
  overlay.setAlwaysOnTop(true, 'screen-saver');
  overlay.setVisibleOnAllWorkspaces(true);
  overlay.setIgnoreMouseEvents(true); // les clics passent à travers
  overlay.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  overlay.webContents.on('will-navigate', e => e.preventDefault());
  // Si le serveur dort (Render gratuit) ou si internet coupe : on réessaie.
  overlay.webContents.on('did-fail-load', () => { clearTimeout(retry); retry = setTimeout(loadOverlay, 10000); });
  overlay.webContents.on('render-process-gone', () => setTimeout(loadOverlay, 2000));
  loadOverlay();
}

function loadOverlay() {
  if (!config.server || !overlay) return;
  overlay.loadURL(overlayUrl());
  overlay.showInactive();
}

function openSettings() {
  if (settings) return settings.focus();
  settings = new BrowserWindow({
    width: 460, height: 540, resizable: false, title: 'Popchat — réglages', icon: path.join(__dirname, 'icon.png'),
    autoHideMenuBar: true, webPreferences: { preload: path.join(__dirname, 'preload.js') },
  });
  settings.loadFile('settings.html');
  settings.on('closed', () => { settings = null; });
}

function toggleMute() {
  muted = !muted;
  overlay.webContents.setAudioMuted(muted);
  muted ? overlay.hide() : overlay.showInactive();
  refreshTray();
}

function refreshTray() {
  const autostart = app.getLoginItemSettings().openAtLogin;
  tray.setToolTip(muted ? 'Popchat (en pause)' : 'Popchat');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Envoyer un truc…', enabled: !!config.server, click: () => shell.openExternal(new URL('/', config.server).href) },
    { label: muted ? 'Reprendre' : 'Mettre en pause', accelerator: 'Ctrl+Alt+P', click: toggleMute },
    { label: 'Recharger', click: loadOverlay },
    { type: 'separator' },
    { label: 'Démarrer avec Windows', type: 'checkbox', checked: autostart,
      click: item => { app.setLoginItemSettings({ openAtLogin: item.checked }); refreshTray(); } },
    { label: 'Réglages…', click: openSettings },
    { label: 'Quitter', click: () => app.quit() },
  ]));
}

ipcMain.handle('get-config', () => ({ ...config, autostart: app.getLoginItemSettings().openAtLogin }));
ipcMain.handle('save-config', async (_e, next) => {
  let url;
  try { url = new URL(next.server); } catch { return 'Adresse invalide'; }
  // http seulement en local : sinon le mot de passe circulerait en clair.
  const local = ['localhost', '127.0.0.1'].includes(url.hostname);
  if (url.protocol !== 'https:' && !(local && url.protocol === 'http:')) return 'L\'adresse doit commencer par https://';
  if (!next.key) return 'Mets le mot de passe';
  // On vérifie le mot de passe avant d'enregistrer (Render gratuit peut mettre ~1 min à se réveiller).
  let r;
  try {
    r = await fetch(new URL('/check', url.origin), { headers: { 'x-secret': next.key }, signal: AbortSignal.timeout(90000) });
  } catch { return 'Serveur injoignable : vérifie l\'adresse et ta connexion'; }
  if (r.status === 403) return 'Mot de passe incorrect';
  if (r.status === 429) return 'Trop d\'essais : réessaie dans 15 min';
  if (!r.ok && r.status !== 404) return 'Le serveur a répondu une erreur (' + r.status + ')'; // 404 = serveur pas encore à jour
  config = { server: url.origin, key: String(next.key || ''), volume: Math.min(1, Math.max(0, +next.volume || 0)) };
  save();
  app.setLoginItemSettings({ openAtLogin: !!next.autostart });
  loadOverlay();
  refreshTray();
  return '';
});

app.whenReady().then(() => {
  // Premier lancement : démarrer avec Windows par défaut.
  if (FIRST_RUN && app.isPackaged) app.setLoginItemSettings({ openAtLogin: true });
  tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')));
  tray.on('click', () => tray.popUpContextMenu());
  createOverlay();
  refreshTray();
  globalShortcut.register('Ctrl+Alt+P', toggleMute);
  if (FIRST_RUN) openSettings(); // le mot de passe reste à taper
});

app.on('second-instance', openSettings);
app.on('window-all-closed', e => e.preventDefault()); // reste dans la barre des tâches
app.on('will-quit', () => globalShortcut.unregisterAll());
