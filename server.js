// Livechat : node server.js  (aucune dépendance) — voir LISEZMOI.md
const http = require('http'), fs = require('fs'), path = require('path'), crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const SECRET = process.env.SECRET || '';     // mot de passe pour envoyer (vide = tout le monde)
const ADMIN = process.env.ADMIN || '';       // mot de passe streamer pour passer / vider (vide = désactivé)
const COOLDOWN = (+process.env.COOLDOWN || 10) * 1000; // délai entre deux envois par personne
const MAX = (+process.env.MAX_MB || 50) * 1024 * 1024;
const KEEP = 60 * 60 * 1000; // les fichiers envoyés sont supprimés après 1 h
const UP = path.join(__dirname, 'uploads');
fs.mkdirSync(UP, { recursive: true });

const EXT = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/gif': 'gif', 'image/webp': 'webp',
  'video/mp4': 'mp4', 'video/webm': 'webm',
  'audio/mpeg': 'mp3', 'audio/mp3': 'mp3', 'audio/ogg': 'ogg', 'audio/wav': 'wav', 'audio/x-wav': 'wav', 'audio/wave': 'wav' };
const MIME = { png: 'image/png', jpg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav' };

const clients = new Set();
const broadcast = msg => { const d = `data: ${JSON.stringify(msg)}\n\n`; for (const c of clients) c.write(d); };
setInterval(() => { for (const c of clients) c.write(': ping\n\n'); }, 25000);

// Nettoyage des vieux fichiers
setInterval(() => {
  for (const f of fs.readdirSync(UP)) {
    const p = path.join(UP, f);
    fs.stat(p, (e, s) => { if (!e && Date.now() - s.mtimeMs > KEEP) fs.rm(p, () => {}); });
  }
}, 10 * 60 * 1000);

// shortcut: anti-spam par IP en mémoire ; l'en-tête de proxy peut être falsifié si le serveur est exposé sans tunnel/proxy.
const ipOf = req => req.headers['cf-connecting-ip'] || (req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress;
const last = { send: new Map(), upload: new Map() };
const waitLeft = (kind, req) => {
  const ip = ipOf(req), now = Date.now(), left = (last[kind].get(ip) || 0) + COOLDOWN - now;
  if (left > 0) return Math.ceil(left / 1000);
  last[kind].set(ip, now);
  return 0;
};

const json = (res, code, obj) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(obj)); };

// Comparaison à temps constant (on compare des empreintes de même longueur).
const sha = s => crypto.createHash('sha256').update(String(s)).digest();
const same = (a, b) => !!b && crypto.timingSafeEqual(sha(a), sha(b));
const keyOf = req => req.headers['x-secret'] || new URL(req.url, 'http://x').searchParams.get('key') || '';
const isAdmin = req => same(keyOf(req), ADMIN);
const authed = req => !SECRET || same(keyOf(req), SECRET) || isAdmin(req);

// Anti-devinette : 10 mauvais mots de passe → IP bloquée 15 min.
const fails = new Map();
const blocked = req => { const f = fails.get(ipOf(req)); return f && f.n >= 10 && Date.now() - f.t < 15 * 60 * 1000; };
const failed = req => {
  const ip = ipOf(req), f = fails.get(ip);
  fails.set(ip, f && Date.now() - f.t < 15 * 60 * 1000 ? { n: f.n + 1, t: f.t } : { n: 1, t: Date.now() });
};
setInterval(() => { // vide les anciennes entrées pour ne pas garder les IP indéfiniment
  const old = Date.now() - 15 * 60 * 1000;
  for (const [ip, f] of fails) if (f.t < old) fails.delete(ip);
  for (const map of Object.values(last)) for (const [ip, t] of map) if (t < old) map.delete(ip);
}, 5 * 60 * 1000);

const readBody = (req, cb) => {
  let body = '';
  req.on('data', c => { body += c; if (body.length > 10000) req.destroy(); });
  req.on('end', () => { try { cb(JSON.parse(body || '{}')); } catch { cb(null); } });
};

http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');

  // Toute route protégée : refuse les IP bloquées, compte les mauvais mots de passe.
  if (url.pathname === '/events' || url.pathname === '/check' || req.method === 'POST') {
    if (blocked(req)) return json(res, 429, { error: 'trop d\'essais, réessaie dans 15 min' });
    const ok = url.pathname === '/skip' || url.pathname === '/clear' ? isAdmin(req) : authed(req);
    if (!ok) { failed(req); return json(res, 403, { error: 'mauvais mot de passe' }); }
  }

  if (req.method === 'GET' && (url.pathname === '/' || url.pathname === '/overlay')) {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    return fs.createReadStream(path.join(__dirname, url.pathname === '/' ? 'send.html' : 'overlay.html')).pipe(res);
  }

  if (req.method === 'GET' && url.pathname === '/check') return json(res, 200, { ok: true, viewers: clients.size }); // mot de passe bon

  if (req.method === 'GET' && url.pathname === '/events') {
    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache',
      Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
    res.write(': ok\n\n');
    clients.add(res);
    return req.on('close', () => clients.delete(res));
  }

  const m = url.pathname.match(/^\/uploads\/([a-f0-9]{16}\.(\w+))$/);
  if (req.method === 'GET' && m && MIME[m[2]]) {
    const file = path.join(UP, m[1]);
    if (!fs.existsSync(file)) return json(res, 404, { error: 'introuvable' });
    res.writeHead(200, { 'Content-Type': MIME[m[2]], 'Cache-Control': 'public, max-age=3600' });
    return fs.createReadStream(file).pipe(res);
  }

  if (req.method === 'POST' && url.pathname === '/upload') {
    if (!authed(req)) return json(res, 403, { error: 'mauvais mot de passe' });
    const ext = EXT[req.headers['content-type']];
    if (!ext) return json(res, 415, { error: 'format non supporté' });
    if (+req.headers['content-length'] > MAX) return json(res, 413, { error: `fichier trop gros (${MAX >> 20} Mo max)` });
    const wait = isAdmin(req) ? 0 : waitLeft('upload', req);
    if (wait) return json(res, 429, { error: `attends encore ${wait} s` });
    const name = crypto.randomBytes(8).toString('hex') + '.' + ext;
    const file = path.join(UP, name), out = fs.createWriteStream(file);
    let size = 0;
    req.on('data', chunk => { size += chunk.length; if (size > MAX) { req.destroy(); out.destroy(); fs.rm(file, () => {}); } });
    req.pipe(out);
    out.on('finish', () => json(res, 200, { url: '/uploads/' + name }));
    out.on('error', () => json(res, 500, { error: 'échec écriture' }));
    return;
  }

  if (req.method === 'POST' && url.pathname === '/send') {
    if (!authed(req)) return json(res, 403, { error: 'mauvais mot de passe' });
    return readBody(req, msg => {
      if (!msg) return json(res, 400, { error: 'JSON invalide' });
      const { kind, url: u = '', text = '', from = '' } = msg;
      if (!['image', 'video', 'audio', 'text'].includes(kind)) return json(res, 400, { error: 'type invalide' });
      // Uniquement nos fichiers : un lien externe révélerait l'IP de chaque spectateur à son hébergeur.
      if (kind !== 'text' && !/^\/uploads\/[a-f0-9]{16}\.\w+$/.test(u)) return json(res, 400, { error: 'fichier invalide' });
      const wait = isAdmin(req) ? 0 : waitLeft('send', req);
      if (wait) return json(res, 429, { error: `attends encore ${wait} s` });
      broadcast({ kind, url: u, text: String(text).slice(0, 200), from: String(from).slice(0, 30) });
      json(res, 200, { ok: true, viewers: clients.size });
    });
  }

  if (req.method === 'POST' && (url.pathname === '/skip' || url.pathname === '/clear')) {
    if (!isAdmin(req)) return json(res, 403, { error: 'réservé au streamer' });
    broadcast({ kind: url.pathname.slice(1) });
    return json(res, 200, { ok: true });
  }

  json(res, 404, { error: 'introuvable' });
}).listen(PORT, () => console.log(`Livechat sur http://localhost:${PORT}  (overlay : /overlay)`
  + (SECRET ? '' : '\n  ⚠ pas de SECRET : tout le monde avec le lien peut envoyer')
  + (ADMIN ? '' : '\n  ⚠ pas d\'ADMIN : boutons Passer / Vider désactivés')));
