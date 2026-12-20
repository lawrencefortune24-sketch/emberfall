// Emberfall - zero-dependency Node server (Node 18+).
// Google sign-in (ID token verified against Google's public certs), JSON file storage, admin API.
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const PORT = process.env.PORT || 3000;
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID || '';
const ADMIN_EMAIL = (process.env.ADMIN_EMAIL || '').toLowerCase();
const DEV_LOGIN = process.env.DEV_LOGIN === '1'; // local testing ONLY
const DB_FILE = path.join(__dirname, 'data.json');
const PUBLIC = path.join(__dirname, 'public');

// ---------- storage ----------
let db = { players: {}, sessions: {}, settings: { speed: 1 } };
try { db = Object.assign(db, JSON.parse(fs.readFileSync(DB_FILE, 'utf8'))); } catch (e) {}
let dirty = false;
const save = () => { dirty = true; };
setInterval(() => { if (dirty) { dirty = false; fs.writeFileSync(DB_FILE, JSON.stringify(db)); } }, 2000);
process.on('SIGINT', () => { fs.writeFileSync(DB_FILE, JSON.stringify(db)); process.exit(); });

// ---------- game rules ----------
const BUILDINGS = {
  lumber:    { name: 'Lumber Camp', base: { wood: 60, clay: 40, iron: 20 },  time: 60,  produces: 'wood' },
  claypit:   { name: 'Clay Pit',    base: { wood: 50, clay: 60, iron: 20 },  time: 60,  produces: 'clay' },
  mine:      { name: 'Iron Mine',   base: { wood: 70, clay: 50, iron: 40 },  time: 70,  produces: 'iron' },
  storehouse:{ name: 'Storehouse',  base: { wood: 80, clay: 80, iron: 40 },  time: 90 },
  barracks:  { name: 'Barracks',    base: { wood: 200, clay: 150, iron: 100 }, time: 180 },
};
const UNITS = {
  spearman: { name: 'Spearman', cost: { wood: 50, clay: 30, iron: 10 }, time: 30, atk: 10, def: 15 },
  swordsman:{ name: 'Swordsman', cost: { wood: 30, clay: 30, iron: 70 }, time: 45, atk: 25, def: 20 },
};
const MAX_LEVEL = 30;
const RES = ['wood', 'clay', 'iron'];
const speed = () => Math.max(0.1, Number(db.settings.speed) || 1);
const costFor = (b, lvl) => Object.fromEntries(RES.map(r => [r, Math.round(BUILDINGS[b].base[r] * Math.pow(1.26, lvl))]));
const timeFor = (b, lvl) => Math.round(BUILDINGS[b].time * Math.pow(1.2, lvl) / speed()) * 1000;
const capacity = p => Math.round(1000 * Math.pow(1.23, p.buildings.storehouse));
const rate = (p, r) => { // per hour
  const b = Object.keys(BUILDINGS).find(k => BUILDINGS[k].produces === r);
  return Math.round(30 * Math.pow(1.18, p.buildings[b] - 1) * speed());
};

function newPlayer(sub, email, name, picture) {
  return {
    id: sub, email, name, picture, role: 'player', banned: false, created: Date.now(),
    res: { wood: 500, clay: 500, iron: 300 }, last: Date.now(),
    buildings: { lumber: 1, claypit: 1, mine: 1, storehouse: 1, barracks: 0 },
    queue: [], train: [], units: { spearman: 0, swordsman: 0 },
  };
}
const isAdmin = p => p.role === 'admin' || (ADMIN_EMAIL && p.email.toLowerCase() === ADMIN_EMAIL);

function accrue(p, until) {
  const dt = Math.max(0, until - p.last) / 3600000;
  const cap = capacity(p);
  for (const r of RES) { const v = p.res[r]; p.res[r] = v >= cap ? v : Math.min(v + rate(p, r) * dt, cap); }
  p.last = until;
}
function tick(p, now = Date.now()) {
  // resolve completions in time order so production uses correct levels
  for (;;) {
    const next = p.queue[0] && p.queue[0].finish <= now ? p.queue[0] : null;
    if (!next) break;
    accrue(p, next.finish);
    p.buildings[next.b] = next.level;
    p.queue.shift();
    // next queued item starts when this one finished
    if (p.queue[0]) p.queue[0].finish = next.finish + p.queue[0].duration;
  }
  accrue(p, now);
  while (p.train[0] && p.train[0].finish <= now) {
    const t = p.train.shift();
    p.units[t.unit] += t.count;
  }
}
const view = p => {
  tick(p);
  const cap = capacity(p);
  return {
    id: p.id, name: p.name, email: p.email, picture: p.picture, admin: isAdmin(p),
    res: Object.fromEntries(RES.map(r => [r, Math.floor(p.res[r])])),
    rates: Object.fromEntries(RES.map(r => [r, rate(p, r)])), cap,
    buildings: Object.entries(BUILDINGS).map(([k, b]) => ({
      key: k, name: b.name, level: p.buildings[k], max: MAX_LEVEL,
      next: costFor(k, p.buildings[k]), ms: timeFor(k, p.buildings[k]),
    })),
    queue: p.queue.map(q => ({ b: q.b, name: BUILDINGS[q.b].name, level: q.level, finish: q.finish })),
    units: p.units,
    unitDefs: Object.entries(UNITS).map(([k, u]) => ({ key: k, ...u, ms: Math.round(u.time / speed()) * 1000 })),
    train: p.train.map(t => ({ unit: t.unit, count: t.count, finish: t.finish })),
    speed: speed(), now: Date.now(),
  };
};
const canAfford = (p, c) => RES.every(r => p.res[r] >= c[r]);
const pay = (p, c, n = 1) => RES.forEach(r => (p.res[r] -= c[r] * n));

// ---------- Google token verification ----------
let certCache = { at: 0, certs: {} };
async function googleCerts() {
  if (Date.now() - certCache.at < 3600000 && Object.keys(certCache.certs).length) return certCache.certs;
  const r = await fetch('https://www.googleapis.com/oauth2/v1/certs');
  certCache = { at: Date.now(), certs: await r.json() };
  return certCache.certs;
}
const b64 = s => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
async function verifyGoogle(idToken) {
  const [h, pl, sig] = String(idToken).split('.');
  if (!h || !pl || !sig) throw new Error('bad token');
  const header = JSON.parse(b64(h)), claims = JSON.parse(b64(pl));
  const cert = (await googleCerts())[header.kid];
  if (!cert || header.alg !== 'RS256') throw new Error('unknown key');
  const ok = crypto.verify('RSA-SHA256', Buffer.from(h + '.' + pl), cert, b64(sig));
  if (!ok) throw new Error('bad signature');
  if (!['accounts.google.com', 'https://accounts.google.com'].includes(claims.iss)) throw new Error('bad issuer');
  if (claims.aud !== GOOGLE_CLIENT_ID) throw new Error('bad audience');
  if (claims.exp * 1000 < Date.now()) throw new Error('expired');
  if (!claims.email_verified) throw new Error('email not verified');
  return claims;
}

// ---------- http helpers ----------
const send = (res, code, obj, headers = {}) => {
  res.writeHead(code, { 'Content-Type': 'application/json', ...headers });
  res.end(JSON.stringify(obj));
};
const body = req => new Promise((ok, no) => {
  let d = ''; req.on('data', c => { d += c; if (d.length > 1e5) req.destroy(); });
  req.on('end', () => { try { ok(d ? JSON.parse(d) : {}); } catch (e) { no(e); } });
});
const cookie = req => Object.fromEntries((req.headers.cookie || '').split(';').map(c => c.trim().split('=')).filter(x => x[0]));
const startSession = (res, p, extra) => {
  const t = crypto.randomBytes(32).toString('hex');
  db.sessions[t] = { id: p.id, at: Date.now() }; save();
  send(res, 200, { ok: true, ...extra }, {
    'Set-Cookie': `sid=${t}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000` + (process.env.NODE_ENV === 'production' ? '; Secure' : ''),
  });
};
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png' };

// ---------- routes ----------
async function api(req, res, url) {
  const route = req.method + ' ' + url.pathname;
  if (route === 'GET /api/config') return send(res, 200, { clientId: GOOGLE_CLIENT_ID, devLogin: DEV_LOGIN });

  if (route === 'POST /api/login') {
    const { credential } = await body(req);
    let c;
    try { c = await verifyGoogle(credential); } catch (e) { return send(res, 401, { error: 'Google sign-in failed: ' + e.message }); }
    let p = db.players[c.sub] || (db.players[c.sub] = newPlayer(c.sub, c.email, c.name || c.email, c.picture));
    p.email = c.email; p.name = c.name || p.name; p.picture = c.picture;
    if (p.banned) return send(res, 403, { error: 'This account is banned.' });
    if (isAdmin(p)) p.role = 'admin';
    return startSession(res, p);
  }
  if (route === 'POST /api/dev-login' && DEV_LOGIN) {
    const { email } = await body(req);
    const id = 'dev-' + email;
    const p = db.players[id] || (db.players[id] = newPlayer(id, email, email.split('@')[0], ''));
    if (isAdmin(p)) p.role = 'admin';
    return startSession(res, p);
  }

  // everything below needs a session
  const s = db.sessions[cookie(req).sid];
  const me = s && db.players[s.id];
  if (!me) return send(res, 401, { error: 'Not signed in' });
  if (me.banned) return send(res, 403, { error: 'Banned' });

  if (route === 'POST /api/logout') { delete db.sessions[cookie(req).sid]; save(); return send(res, 200, { ok: true }, { 'Set-Cookie': 'sid=; Max-Age=0; Path=/' }); }
  if (route === 'GET /api/me') return send(res, 200, view(me));

  if (route === 'POST /api/build') {
    const { b } = await body(req);
    if (!BUILDINGS[b]) return send(res, 400, { error: 'Unknown building' });
    tick(me);
    const queuedLevels = me.queue.filter(q => q.b === b).length;
    const level = me.buildings[b] + queuedLevels + 1;
    if (level > MAX_LEVEL) return send(res, 400, { error: 'Max level reached' });
    if (me.queue.length >= 3) return send(res, 400, { error: 'Build queue full (3)' });
    const c = costFor(b, level - 1);
    if (!canAfford(me, c)) return send(res, 400, { error: 'Not enough resources' });
    pay(me, c);
    const duration = timeFor(b, level - 1);
    const start = me.queue.length ? me.queue[me.queue.length - 1].finish : Date.now();
    me.queue.push({ b, level, duration, finish: start + duration });
    save(); return send(res, 200, view(me));
  }
  if (route === 'POST /api/train') {
    const { unit, count } = await body(req);
    const n = Math.floor(Number(count));
    if (!UNITS[unit] || !(n > 0 && n <= 1000)) return send(res, 400, { error: 'Bad request' });
    tick(me);
    if (me.buildings.barracks < 1) return send(res, 400, { error: 'Build a Barracks first' });
    const u = UNITS[unit];
    if (!RES.every(r => me.res[r] >= u.cost[r] * n)) return send(res, 400, { error: 'Not enough resources' });
    pay(me, u.cost, n);
    const dur = Math.round(u.time / speed() / (1 + me.buildings.barracks * 0.05)) * 1000 * n;
    const start = me.train.length ? me.train[me.train.length - 1].finish : Date.now();
    me.train.push({ unit, count: n, finish: start + dur });
    save(); return send(res, 200, view(me));
  }
  if (route === 'GET /api/leaderboard') {
    const rows = Object.values(db.players).filter(p => !p.banned).map(p => ({
      name: p.name,
      points: Object.values(p.buildings).reduce((a, b) => a + b, 0) * 10 + Object.values(p.units).reduce((a, b) => a + b, 0),
    })).sort((a, b) => b.points - a.points).slice(0, 25);
    return send(res, 200, rows);
  }

  // ---------- admin ----------
  if (url.pathname.startsWith('/api/admin/')) {
    if (!isAdmin(me)) return send(res, 403, { error: 'Admins only' });
    if (route === 'GET /api/admin/players') {
      return send(res, 200, { speed: speed(), players: Object.values(db.players).map(p => {
        tick(p);
        return { id: p.id, name: p.name, email: p.email, role: isAdmin(p) ? 'admin' : p.role, banned: p.banned,
          res: Object.fromEntries(RES.map(r => [r, Math.floor(p.res[r])])), buildings: p.buildings, units: p.units, created: p.created };
      }) });
    }
    const d = await body(req);
    const t = db.players[d.id];
    if (route === 'POST /api/admin/speed') { db.settings.speed = Math.min(100, Math.max(0.1, Number(d.speed) || 1)); save(); return send(res, 200, { speed: speed() }); }
    if (!t) return send(res, 404, { error: 'No such player' });
    tick(t);
    if (route === 'POST /api/admin/grant') { RES.forEach(r => (t.res[r] = Math.max(0, t.res[r] + (Number(d[r]) || 0)))); }
    else if (route === 'POST /api/admin/setlevel') {
      if (!BUILDINGS[d.b]) return send(res, 400, { error: 'Unknown building' });
      t.buildings[d.b] = Math.min(MAX_LEVEL, Math.max(0, Math.floor(Number(d.level) || 0)));
    }
    else if (route === 'POST /api/admin/giveunits') {
      if (!UNITS[d.unit]) return send(res, 400, { error: 'Unknown unit' });
      t.units[d.unit] = Math.max(0, t.units[d.unit] + Math.floor(Number(d.count) || 0));
    }
    else if (route === 'POST /api/admin/ban') { if (t.id === me.id) return send(res, 400, { error: "Can't ban yourself" }); t.banned = !!d.banned; }
    else if (route === 'POST /api/admin/role') { if (t.id === me.id) return send(res, 400, { error: "Can't change your own role" }); t.role = d.role === 'admin' ? 'admin' : 'player'; }
    else if (route === 'POST /api/admin/reset') { Object.assign(t, newPlayer(t.id, t.email, t.name, t.picture), { role: t.role }); }
    else return send(res, 404, { error: 'Not found' });
    save(); return send(res, 200, { ok: true });
  }
  return send(res, 404, { error: 'Not found' });
}

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    const f = path.normalize(path.join(PUBLIC, url.pathname === '/' ? 'index.html' : url.pathname));
    if (!f.startsWith(PUBLIC) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); return res.end('Not found'); }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' });
    fs.createReadStream(f).pipe(res);
  } catch (e) { console.error(e); send(res, 500, { error: 'Server error' }); }
}).listen(PORT, () => console.log(`Emberfall running on http://localhost:${PORT}` + (GOOGLE_CLIENT_ID ? '' : '  (GOOGLE_CLIENT_ID not set!)')));
