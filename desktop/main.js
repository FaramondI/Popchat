// Popchat : fenêtre transparente, toujours devant, qui laisse passer les clics et affiche /overlay du serveur.
const { app, BrowserWindow, Tray, Menu, screen, ipcMain, shell, globalShortcut, nativeImage, powerMonitor } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path'), fs = require('fs');

// Tests : POPCHAT_DATA=dossier lance une copie séparée qui ne touche pas à la vraie config.
if (process.env.POPCHAT_DATA) app.setPath('userData', process.env.POPCHAT_DATA);
if (!app.requestSingleInstanceLock()) app.quit();

const CONFIG = path.join(app.getPath('userData'), 'config.json');
const load = () => { try { return JSON.parse(fs.readFileSync(CONFIG, 'utf8')); } catch { return {}; } };
const FIRST_RUN = !fs.existsSync(CONFIG);
const DEFAULTS = { server: 'https://popchat-5mni.onrender.com', key: '', volume: 0.7, display: 0, pos: 'center', size: 70, image: 6, max: 30, tts: false };
const POSITIONS = ['center', 'top', 'bottom', 'left', 'right', 'top-left', 'top-right', 'bottom-left', 'bottom-right'];
let config = { ...DEFAULTS, ...load() };
const save = () => fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));

let overlay, settings, tray, muted = false, retry, loadId = 0, status = '', updateReady = false;
const setStatus = t => { status = t; if (tray) refreshTray(); };

function overlayUrl() {
  const u = new URL('/overlay', config.server);
  u.searchParams.set('autoplay', '1');
  for (const k of ['volume', 'pos', 'size', 'image', 'max']) u.searchParams.set(k, String(config[k]));
  if (config.tts) u.searchParams.set('tts', '1');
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

// Au démarrage du PC, internet n'est pas encore là et Render dort : sa page « réveil » s'afficherait
// en plein écran. On attend donc que le serveur réponde vraiment avant d'afficher quoi que ce soit.
async function loadOverlay() {
  if (!config.server || !overlay) return;
  const id = ++loadId, again = (t, ms = 10000) => { setStatus(t); clearTimeout(retry); retry = setTimeout(loadOverlay, ms); };
  clearTimeout(retry);
  overlay.hide();
  if (!config.key) { setStatus('Mot de passe à mettre dans les réglages'); return; } // évite de compter un échec
  setStatus('Connexion au serveur…');
  let r;
  try { r = await fetch(new URL('/check', config.server), { headers: { 'x-secret': config.key }, signal: AbortSignal.timeout(90000) }); } catch {}
  if (id !== loadId) return;
  if (!r) return again('Serveur injoignable, nouvel essai…');
  if (r.status === 403) { setStatus('Mot de passe incorrect'); return openSettings(); }
  if (r.status === 429) return again('Trop d\'essais, nouvel essai dans 15 min', 15 * 60 * 1000);
  if (!r.ok && r.status !== 404) return again('Serveur pas prêt, nouvel essai…'); // 404 = vieux serveur sans /check
  try { await overlay.loadURL(overlayUrl()); } catch { if (id === loadId) again('Chargement raté, nouvel essai…'); return; }
  if (id !== loadId) return;
  // On vérifie que c'est bien notre page, pas une page d'attente du serveur.
  const ours = await overlay.webContents.executeJavaScript('!!window.popchatLocal').catch(() => false);
  if (!ours) return again('Serveur pas prêt, nouvel essai…');
  setStatus('');
  if (!muted) overlay.showInactive();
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
  muted || status ? overlay.hide() : overlay.showInactive();
  refreshTray();
}

function refreshTray() {
  const autostart = app.getLoginItemSettings().openAtLogin;
  tray.setToolTip(status ? 'Popchat — ' + status : muted ? 'Popchat (en pause)' : 'Popchat');
  tray.setContextMenu(Menu.buildFromTemplate([
    ...(status ? [{ label: status, enabled: false }, { type: 'separator' }] : []),
    ...(updateReady ? [{ label: 'Redémarrer pour mettre à jour', click: () => autoUpdater.quitAndInstall(true, true) }] : []),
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
    size: n(next.size, 20, 100, 70), image: n(next.image, 2, 30, 6), max: n(next.max, 5, 120, 30), tts: !!next.tts };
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
  powerMonitor.on('resume', () => setTimeout(loadOverlay, 5000)); // sortie de veille : connexion à refaire
  startUpdates();
});

// Mises à jour depuis les GitHub Releases du projet (rien à réinstaller à la main).
function startUpdates() {
  if (!app.isPackaged) return;
  autoUpdater.on('error', () => {}); // pas d'internet, pas de release : on réessaiera plus tard
  autoUpdater.on('update-downloaded', () => {
    // Juste après l'allumage du PC, on installe tout de suite : personne n'est en plein live.
    if (process.uptime() < 300) return autoUpdater.quitAndInstall(true, true);
    updateReady = true; refreshTray(); // sinon : au prochain démarrage, ou via le menu
  });
  const check = () => autoUpdater.checkForUpdates().catch(() => {});
  setTimeout(check, 20000); setInterval(check, 6 * 3600 * 1000);
}

app.on('second-instance', openSettings);
app.on('window-all-closed', e => e.preventDefault()); // reste dans la barre des tâches
app.on('will-quit', () => globalShortcut.unregisterAll());
