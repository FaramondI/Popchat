// Popchat : fenêtre transparente, toujours devant, qui laisse passer les clics et affiche /overlay du serveur.
const { app, BrowserWindow, Tray, Menu, screen, ipcMain, shell, globalShortcut, nativeImage } = require('electron');
const path = require('path'), fs = require('fs');

// Tests : POPCHAT_DATA=dossier lance une copie séparée qui ne touche pas à la vraie config.
if (process.env.POPCHAT_DATA) app.setPath('userData', process.env.POPCHAT_DATA);
if (!app.requestSingleInstanceLock()) app.quit();

const CONFIG = path.join(app.getPath('userData'), 'config.json');
const load = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return {}; } };
const FIRST_RUN = !fs.existsSync(CONFIG);
const DEFAULTS = { server: 'https://popchat-5mni.onrender.com', key: '', volume: 0.7, display: 0, pos: 'center', size: 70, image: 6, max: 30 };
const POSITIONS = ['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
let config = { ...DEFAULTS, ...load() };
const save = () => fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));

let overlay, settings, tray, muted = false, retry;

function overlayUrl() {
  const u = new URL('/overlay', config.server);
  u.searchParams.set('autoplay', '1');
  for (const k of ['volume', 'pos', 'size', 'image', 'max']) u.searchParams.set(k, String(config[k]));
  if (config.key) u.searchParams.set('key', config.key);
  return u.href;
}

function createOverlay() {
  const { bounds } = targetDisplay();
  overlay = new BrowserWindow({
    ...bounds, transparent: true, frame: false, resizable: false, movable: false,
    skipTaskbar: true, focusable: false, hasShadow: false, show: false,
    webPreferences: { autoplayPolicy: 'no-user-gesture-required', backgroundThrottling: false },
  });
  placeOverlay();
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

// Écran choisi dans les réglages, ou l'écran principal s'il est débranché.
const targetDisplay = () => screen.getAllDisplays().find(d => d.id === config.display) || screen.getPrimaryDisplay();
// Windows réduit la fenêtre à la zone sans barre des tâches à la création : on force la taille de l'écran.
const placeOverlay = () => overlay && overlay.setBounds(targetDisplay().bounds);
const local = m => overlay && overlay.webContents.executeJavaScript(`window.popchatLocal && popchatLocal(${JSON.stringify(m)})`).catch(() => {});
const testOverlay = () => local({ kind: 'text', text: 'Popchat est prêt ✔', from: 'test, visible que chez toi' });
const skipLocal = () => local({ kind: 'skip' });

function loadOverlay() {
  if (!config.server || !overlay) return;
  overlay.loadURL(overlayUrl());
  overlay.showInactive();
}

function openSettings() {
  if (settings) return settings.focus();
  settings = new BrowserWindow({
    width: 480, height: 900, resizable: false, title: 'Popchat — réglages', icon: path.join(__dirname, 'icon.png'),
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
    { label: 'Passer ce message (chez moi)', accelerator: 'Ctrl+Alt+S', click: skipLocal },
    { label: 'Tester l\'affichage', click: testOverlay },
    { label: 'Recharger', click: loadOverlay },
    { type: 'separator' },
    { label: 'Démarrer avec Windows', type: 'checkbox', checked: autostart,
      click: item => { app.setLoginItemSettings({ openAtLogin: item.checked }); refreshTray(); } },
    { label: 'Réglages…', click: openSettings },
    { label: 'Quitter', click: () => app.quit() },
  ]));
}

ipcMain.handle('get-config', () => {
  const primary = screen.getPrimaryDisplay().id;
  const displays = screen.getAllDisplays().map((d, i) => ({ id: d.id,
    label: `Écran ${i + 1} — ${d.size.width}×${d.size.height}${d.id === primary ? ' (principal)' : ''}` }));
  return { ...config, display: targetDisplay().id, displays, autostart: app.getLoginItemSettings().openAtLogin };
});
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
  const n = (v, lo, hi, def) => Number.isFinite(+v) ? Math.min(hi, Math.max(lo, +v)) : def;
  config = { server: url.origin, key: String(next.key), volume: n(next.volume, 0, 1, 0.7),
    display: +next.display || 0, pos: POSITIONS.includes(next.pos) ? next.pos : 'center',
    size: n(next.size, 20, 100, 70), image: n(next.image, 2, 30, 6), max: n(next.max, 5, 120, 30) };
  save();
  placeOverlay();
  overlay.webContents.once('did-finish-load', () => setTimeout(testOverlay, 1500)); // montre où ça s'affiche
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
  globalShortcut.register('Ctrl+Alt+S', skipLocal);
  // Écran branché, débranché ou changé de résolution.
  for (const ev of ['display-added', 'display-removed', 'display-metrics-changed']) screen.on(ev, placeOverlay);
  if (FIRST_RUN) openSettings(); // le mot de passe reste à taper
});

app.on('second-instance', openSettings);
app.on('window-all-closed', e => e.preventDefault()); // reste dans la barre des tâches
app.on('will-quit', () => globalShortcut.unregisterAll());
