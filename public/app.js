const $ = s => document.querySelector(s);
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
let state = null, tab = 'village', offset = 0;

async function api(path, body) {
  const r = await fetch('/api/' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && path !== 'login') showLogin();
  if (!r.ok) throw new Error(j.error || 'Request failed');
  return j;
}
const fmt = ms => { ms = Math.max(0, Math.round(ms / 1000)); const h = Math.floor(ms / 3600), m = Math.floor(ms % 3600 / 60), s = ms % 60; return (h ? h + 'h ' : '') + (m || h ? m + 'm ' : '') + s + 's'; };
const costStr = c => `🪵${c.wood} 🧱${c.clay} ⛏️${c.iron}`;
const flash = t => { $('#msg').textContent = t || ''; if (t) setTimeout(() => ($('#msg').textContent = ''), 4000); };

function showLogin() { $('#login').classList.remove('hidden'); $('#game').classList.add('hidden'); }
async function enter() {
  state = await api('me'); offset = state.now - Date.now();
  $('#login').classList.add('hidden'); $('#game').classList.remove('hidden');
  $('#who').textContent = state.name + (state.admin ? ' · Admin' : '');
  $('#admintab').classList.toggle('hidden', !state.admin);
  render();
}

async function initLogin() {
  const cfg = await api('config');
  if (cfg.devLogin) {
    $('#devbtn').classList.remove('hidden');
    $('#devbtn').onclick = async () => {
      const email = prompt('Dev email (use your ADMIN_EMAIL to test admin):');
      if (email) { await api('dev-login', { email }); enter(); }
    };
  }
  if (!cfg.clientId) { $('#loginerr').textContent = 'Server has no GOOGLE_CLIENT_ID configured.'; return; }
  const wait = setInterval(() => {
    if (!window.google) return; clearInterval(wait);
    google.accounts.id.initialize({
      client_id: cfg.clientId,
      callback: async r => {
        try { await api('login', { credential: r.credential }); enter(); }
        catch (e) { $('#loginerr').textContent = e.message; }
      },
    });
    google.accounts.id.renderButton($('#gbtn'), { theme: 'filled_black', size: 'large', text: 'signin_with' });
  }, 100);
}

function render() {
  if (!state) return;
  const now = Date.now() + offset;
  $('#resbar').innerHTML = ['wood', 'clay', 'iron'].map(r => {
    const icon = { wood: '🪵', clay: '🧱', iron: '⛏️' }[r];
    return `<div class="res">${icon} <b>${Math.floor(state.res[r])}</b> / ${state.cap}<br><small>+${state.rates[r]}/h</small></div>`;
  }).join('') + `<div class="res"><small>Game speed</small><br><b>x${state.speed}</b></div>`;

  if (tab === 'village') {
    const q = state.queue.map(q => `<tr><td>${esc(q.name)} → ${q.level}</td><td>${fmt(q.finish - now)}</td></tr>`).join('');
    $('#village').innerHTML = `<div class="grid">${state.buildings.map(b => `
      <div class="box"><h3>${esc(b.name)} <span class="tag">Lv ${b.level}</span></h3>
        <div class="cost">Next: ${costStr(b.next)} · ${fmt(b.ms)}</div>
        <button data-b="${b.key}" ${b.level >= b.max ? 'disabled' : ''}>Upgrade</button></div>`).join('')}</div>
      <h3>Build queue</h3>${q ? `<table>${q}</table>` : '<p class="cost">Nothing under construction.</p>'}`;
  }
  if (tab === 'army') {
    const q = state.train.map(t => `<tr><td>${t.count}× ${esc(t.unit)}</td><td>${fmt(t.finish - now)}</td></tr>`).join('');
    $('#army').innerHTML = `<div class="grid">${state.unitDefs.map(u => `
      <div class="box"><h3>${esc(u.name)} <span class="tag">${state.units[u.key]}</span></h3>
        <div class="cost">${costStr(u.cost)} each · ⚔️${u.atk} 🛡️${u.def}</div>
        <div class="row"><input type="number" min="1" value="5" id="n-${u.key}"><button data-u="${u.key}">Train</button></div></div>`).join('')}</div>
      <h3>Training queue</h3>${q ? `<table>${q}</table>` : '<p class="cost">No units in training. (Needs a Barracks.)</p>'}`;
  }
}
// avoid clobbering inputs: re-render only on state change or for countdowns when no input focused
setInterval(() => { if (!document.activeElement || document.activeElement.tagName !== 'INPUT') render(); }, 1000);
setInterval(async () => { if (state && tab !== 'admin') { try { state = await api('me'); offset = state.now - Date.now(); } catch (e) {} } }, 15000);

document.addEventListener('click', async e => {
  const t = e.target;
  try {
    if (t.dataset.tab) {
      tab = t.dataset.tab;
      document.querySelectorAll('header nav button[data-tab]').forEach(b => b.classList.toggle('on', b === t));
      document.querySelectorAll('.tab').forEach(d => d.classList.toggle('hidden', d.id !== tab));
      if (tab === 'board') loadBoard(); if (tab === 'admin') loadAdmin(); render();
    } else if (t.dataset.b) { state = await api('build', { b: t.dataset.b }); render(); }
    else if (t.dataset.u) { state = await api('train', { unit: t.dataset.u, count: $('#n-' + t.dataset.u).value }); render(); }
    else if (t.id === 'logout') { await api('logout', {}); state = null; showLogin(); }
    else if (t.dataset.act) adminAct(t);
  } catch (err) { flash(err.message); }
});

async function loadBoard() {
  const rows = await api('leaderboard');
  $('#board').innerHTML = `<table><tr><th>#</th><th>Lord</th><th>Points</th></tr>${rows.map((r, i) => `<tr><td>${i + 1}</td><td>${esc(r.name)}</td><td>${r.points}</td></tr>`).join('')}</table>`;
}

// ---------- admin ----------
async function loadAdmin() {
  const d = await api('admin/players');
  $('#admin').innerHTML = `
    <div class="box"><b>World speed</b>
      <div class="row"><input id="spd" type="number" step="0.5" min="0.1" max="100" value="${d.speed}"><button data-act="speed">Set</button></div></div>
    <h3>Players (${d.players.length})</h3>
    <div class="scroll"><table><tr><th>Player</th><th>Resources</th><th>Actions</th></tr>${d.players.map(p => `
      <tr data-id="${esc(p.id)}"><td><b>${esc(p.name)}</b> ${p.role === 'admin' ? '<span class="tag">admin</span>' : ''}${p.banned ? '<span class="tag ban">banned</span>' : ''}<br><small>${esc(p.email)}</small></td>
      <td>🪵${p.res.wood} 🧱${p.res.clay} ⛏️${p.res.iron}<br><small>${Object.entries(p.buildings).map(([k, v]) => k + ':' + v).join(' ')}</small></td>
      <td><div class="row"><input class="g" placeholder="+wood"><input class="g" placeholder="+clay"><input class="g" placeholder="+iron"><button data-act="grant">Grant</button></div>
      <div class="row"><select class="bsel"><option>lumber</option><option>claypit</option><option>mine</option><option>storehouse</option><option>barracks</option></select><input class="lv" placeholder="level"><button data-act="setlevel">Set level</button></div>
      <div class="row"><button class="ghost" data-act="ban" data-v="${!p.banned}">${p.banned ? 'Unban' : 'Ban'}</button>
      <button class="ghost" data-act="role" data-v="${p.role === 'admin' ? 'player' : 'admin'}">${p.role === 'admin' ? 'Demote' : 'Make admin'}</button>
      <button class="ghost" data-act="reset">Reset</button></div></td></tr>`).join('')}</table></div>`;
}
async function adminAct(btn) {
  const act = btn.dataset.act;
  if (act === 'speed') { await api('admin/speed', { speed: $('#spd').value }); flash('Speed updated'); return loadAdmin(); }
  const tr = btn.closest('tr'), id = tr.dataset.id, g = [...tr.querySelectorAll('.g')].map(i => Number(i.value) || 0);
  if (act === 'reset' && !confirm('Reset this player\'s village?')) return;
  const payloads = {
    grant: { wood: g[0], clay: g[1], iron: g[2] },
    setlevel: { b: tr.querySelector('.bsel').value, level: tr.querySelector('.lv').value },
    ban: { banned: btn.dataset.v === 'true' }, role: { role: btn.dataset.v }, reset: {},
  };
  await api('admin/' + act, { id, ...payloads[act] }); flash('Done'); loadAdmin();
}

initLogin();
api('me').then(enter).catch(() => showLogin());
