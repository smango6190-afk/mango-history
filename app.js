import { firebaseConfig } from './config.js';
import { initializeApp, deleteApp } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-app.js';
import { getAuth, onAuthStateChanged, signInWithEmailAndPassword, createUserWithEmailAndPassword, signOut, setPersistence, browserLocalPersistence } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-auth.js';
import { initializeFirestore, persistentLocalCache, persistentMultipleTabManager, doc, getDoc, setDoc, deleteDoc, collection, onSnapshot, writeBatch } from 'https://www.gstatic.com/firebasejs/10.14.1/firebase-firestore.js';

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = v => String(v ?? '').toUpperCase().replace(/\s+/g, '').trim();
const digits = v => String(v ?? '').replace(/\D/g, '');
const fmtPhone = p => { const d = p.length > 10 ? p.slice(-10) : p; return d.length === 10 ? `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}` : p };
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const prettyDate = s => { const [y, m, d] = s.split('-').map(Number); if (!y) return s; return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) };
const hash = s => { let h = 0; for (const c of s) h = (h * 31 + c.charCodeAt(0)) | 0; return Math.abs(h) };
const picId = k => k.replace(/[\/.#$\[\]]/g, '_').slice(0, 300) || '_';
const BUCKETS = 32, CHUNK = 2000, DOMAIN = 'users.mango-history.app';
const mail = slug => `${slug}@${DOMAIN}`;
const slugify = n => (n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'user') + '-' + Math.random().toString(36).slice(2, 7);

if (!firebaseConfig) { $('lerr').textContent = 'Setup is not finished yet (Firebase not connected).'; throw new Error('no config') }
const app = initializeApp(firebaseConfig);
const auth = getAuth(app);
await setPersistence(auth, browserLocalPersistence).catch(() => { });
const db = initializeFirestore(app, { localCache: persistentLocalCache({ tabManager: persistentMultipleTabManager() }) });

let me = null, canEdit = false, subs = [], booting = false;
let rows = [], salesDocs = new Map(), catDocs = new Map(), cat = new Map(), batchDocs = [], userDocs = [], publicUsers = [];
let catKeys = [], lookCache = new Map();
const st = { q: '', groups: new Set(), from: '', to: '', brand: '', phone: '', shown: 60 };

/* ---------- login ---------- */
async function loadPublic() {
  try {
    const s = await getDoc(doc(db, 'public', 'users'));
    publicUsers = s.exists() ? (s.data().list || []) : [];
    return s.exists();
  } catch (e) { return null }
}
async function showLogin(msg = '') {
  $('login').hidden = false; $('hdr').hidden = true; $('front').hidden = true; $('filters').hidden = true; $('backend').hidden = true;
  const has = await loadPublic();
  $('lbtn').hidden = false; $('lpw').hidden = false; $('lerr').textContent = msg;
  if (has === false || !publicUsers.length) {
    $('lsub').textContent = 'First time setup — create the main admin login';
    $('lpick').hidden = true; $('lnew').hidden = false; $('lbtn').textContent = 'Create admin'; $('lform').dataset.mode = 'boot';
    $('lpass').autocomplete = 'new-password';
  } else {
    $('lsub').textContent = 'Purchase history — sign in';
    $('lpick').hidden = false; $('lnew').hidden = true; $('lbtn').textContent = 'Sign in'; $('lform').dataset.mode = 'in';
    const last = (() => { try { return localStorage.getItem('mh-last') } catch { return '' } })();
    $('luser').innerHTML = '<option value="">Select your name</option>' + [...publicUsers].sort((a, b) => a.n.localeCompare(b.n)).map(u => `<option value="${esc(u.e)}" ${u.e === last ? 'selected' : ''}>${esc(u.n)}</option>`).join('');
  }
}
$('lform').addEventListener('submit', async e => {
  e.preventDefault(); $('lerr').textContent = ''; const pw = $('lpass').value; $('lbtn').disabled = true;
  try {
    if ($('lform').dataset.mode === 'boot') {
      const name = $('lname').value.trim(); if (!name) throw new Error('Enter your name');
      if (pw.length < 6) throw new Error('Password must be 6+ characters');
      const email = mail(slugify(name));
      booting = true;
      const cred = await createUserWithEmailAndPassword(auth, email, pw);
      const b = writeBatch(db);
      b.set(doc(db, 'config', 'setup'), { at: new Date().toISOString() });
      b.set(doc(db, 'users', cred.user.uid), { n: name, role: 'admin', e: email });
      b.set(doc(db, 'public', 'users'), { list: [{ n: name, e: email, u: cred.user.uid }] });
      await b.commit();
      booting = false;
      try { localStorage.setItem('mh-last', email) } catch { }
      start(cred.user);
    } else {
      const email = $('luser').value; if (!email) throw new Error('Select your name');
      await signInWithEmailAndPassword(auth, email, pw);
      try { localStorage.setItem('mh-last', email) } catch { }
    }
    $('lpass').value = '';
  } catch (err) {
    booting = false;
    $('lerr').textContent = /invalid-credential|wrong-password|user-not-found/.test(err.code || '') ? 'Wrong password.' : (err.code === 'auth/too-many-requests' ? 'Too many tries. Wait a minute.' : (err.message || String(err)));
  }
  $('lbtn').disabled = false;
});
$('logout').addEventListener('click', e => { e.preventDefault(); signOut(auth) });

onAuthStateChanged(auth, u => { if (booting) return; if (u) start(u); else { stop(); showLogin() } });

async function start(u) {
  if (me && me.uid === u.uid) return;
  let ud;
  try { ud = await getDoc(doc(db, 'users', u.uid)) } catch (e) { ud = null }
  if (!ud || !ud.exists()) { await signOut(auth); showLogin('This login was removed. Ask an admin.'); return }
  me = { uid: u.uid, ...ud.data() }; canEdit = me.role === 'admin';
  $('login').hidden = true; $('hdr').hidden = false;
  $('navBack').hidden = !canEdit; $('logout').textContent = 'Log out (' + me.n + ')';
  route(); render(); subscribe();
}
function stop() { subs.forEach(f => f()); subs = []; me = null; canEdit = false; rows = []; salesDocs.clear(); catDocs.clear(); cat.clear(); batchDocs = []; userDocs = [] }

/* ---------- catalog lookup ---------- */
function rebuildCat() {
  cat = new Map();
  for (const d of catDocs.values()) { const it = d.items || {}; for (const k in it) cat.set(k, it[k]) }
  catKeys = [...cat.keys()].sort((a, b) => b.length - a.length); lookCache = new Map();
}
function lookKey(item) {
  const k = norm(item); if (!k) return null;
  if (lookCache.has(k)) return lookCache.get(k);
  let r = cat.has(k) ? k : null;
  if (!r) { let s = k; while (!r && s.includes('-')) { s = s.slice(0, s.lastIndexOf('-')); if (cat.has(s)) r = s } }
  if (!r && k.length >= 4) r = catKeys.find(c => c.length >= 4 && k.startsWith(c)) || null;
  lookCache.set(k, r); return r;
}
const look = item => { const k = lookKey(item); return k ? cat.get(k) : null };
const grp = r => r.g || look(r.it)?.g || 'Other';
const brandOf = r => r.b || look(r.it)?.b || '';

/* pictures load lazily, one small doc per item */
const picCache = new Map();
const picIO = new IntersectionObserver(es => {
  for (const e of es) { if (!e.isIntersecting) continue; picIO.unobserve(e.target); loadPic(e.target) }
}, { rootMargin: '400px' });
async function loadPic(el) {
  const k = el.dataset.k; let url = picCache.get(k);
  if (url === undefined) {
    const p = getDoc(doc(db, 'pics', picId(k))).then(s => s.exists() ? s.data().d : null).catch(() => null);
    picCache.set(k, p); url = p;
  }
  url = await url; picCache.set(k, url);
  if (url && /^data:image\//.test(url)) { const img = new Image(); img.alt = ''; img.decoding = 'async'; img.src = url; el.replaceChildren(img) }
}

/* ---------- data ---------- */
function rebuildRows() {
  const out = [];
  for (const d of salesDocs.values()) {
    for (const s of (d.r || [])) {
      const a = s.split('\t');
      out.push({ p: a[0] || '', d: a[1] || '', it: a[2] || '', c: a[3] || '', s: a[4] || '', q: +a[5] || 1, n: a[6] || '', b: a[7] || '', g: a[8] || '', ds: a[9] || '', u: a[10] || '' })
    }
  }
  out.sort((a, b) => a.d < b.d ? 1 : a.d > b.d ? -1 : 0);
  rows = out;
}
function filtered() {
  const q = st.q.trim().toLowerCase(), qd = digits(q), isNum = qd.length >= 3 && qd.length >= q.replace(/[\s()\-+.]/g, '').length;
  return rows.filter(r => {
    if (st.phone && r.p !== st.phone) return false;
    if (st.from && r.d < st.from) return false;
    if (st.to && r.d > st.to) return false;
    if (st.groups.size && !st.groups.has(grp(r))) return false;
    if (st.brand && brandOf(r) !== st.brand) return false;
    if (q && !st.phone) {
      if (isNum) { if (!r.p.includes(qd) && !norm(r.it).includes(norm(q)) && r.u !== qd) return false }
      else { const cs = look(r.it); const h = (r.n + ' ' + r.it + ' ' + brandOf(r) + ' ' + r.ds + ' ' + (cs?.t || '') + ' ' + r.c + ' ' + grp(r)).toLowerCase(); if (!q.split(/\s+/).every(w => h.includes(w))) return false }
    }
    return true;
  });
}

/* ---------- render ---------- */
function renderGroups() {
  const base = rows.filter(r => (!st.phone || r.p === st.phone));
  const cnt = new Map(); for (const r of base) { const g = grp(r); cnt.set(g, (cnt.get(g) || 0) + r.q) }
  const gs = [...cnt.keys()].sort((a, b) => a === 'Other' ? 1 : b === 'Other' ? -1 : a.localeCompare(b));
  $('groups').innerHTML = `<button class="chip ${st.groups.size ? '' : 'on'}" data-g="">All</button>` + gs.map(g => `<button class="chip ${st.groups.has(g) ? 'on' : ''}" data-g="${esc(g)}">${esc(g)}<b>${cnt.get(g)}</b></button>`).join('');
  const bs = [...new Set(base.map(brandOf).filter(Boolean))].sort();
  $('brand').innerHTML = '<option value="">All brands</option>' + bs.map(b => `<option ${b === st.brand ? 'selected' : ''}>${esc(b)}</option>`).join('');
}
const quick = [['All dates', ''], ['Last 30 days', 30], ['Last 90 days', 90], ['This year', 'y']];
function qRange(i) { const x = quick[i]; if (x[1] === '') return ['', '']; const d = new Date(); if (x[1] === 'y') return [`${d.getFullYear()}-01-01`, '']; d.setDate(d.getDate() - x[1]); return [ymd(d), ''] }
function renderDates() {
  $('dates').innerHTML = quick.map((x, i) => { const [f, t] = qRange(i); return `<button class="chip ${st.from === f && st.to === t ? 'on' : ''}" data-qi="${i}">${x[0]}</button>` }).join('');
  $('dFrom').value = st.from; $('dTo').value = st.to;
}
function card(r, showWho) {
  const k = lookKey(r.it); const c = k ? cat.get(k) : null;
  const pic = c?.p ? `<span class="ni lazy" data-k="${esc(k)}">MANGO</span>` : `<span class="ni">MANGO</span>`;
  const desc = r.ds || c?.t || '';
  return `<article class="card"><div class="pic">${pic}${r.q > 1 ? `<span class="qty">×${r.q}</span>` : ''}</div><div class="info">
  <div class="item">${esc(r.it)}</div>${desc ? `<div class="desc">${esc(desc)}</div>` : ''}
  <div class="tags">${r.c ? `<span class="tag">${esc(r.c)}</span>` : ''}${r.s ? `<span class="tag size">Size ${esc(r.s)}</span>` : ''}${brandOf(r) ? `<span class="tag">${esc(brandOf(r))}</span>` : ''}</div>
  ${showWho ? `<div class="who">${esc(prettyDate(r.d))} · <button data-p="${esc(r.p)}">${esc(r.n || fmtPhone(r.p))}</button></div>` : ''}
  </div></article>`;
}
function render() {
  if (!me) return;
  renderGroups(); renderDates();
  const list = filtered();
  let ch = '';
  if (st.phone) {
    const all = rows.filter(r => r.p === st.phone); const name = all.find(r => r.n)?.n || '';
    const visits = new Set(all.map(r => r.d)).size, items = all.reduce((s, r) => s + r.q, 0), last = all[0]?.d;
    ch = `<div class="cust"><div><h2>${esc(name || fmtPhone(st.phone))}</h2><div class="ph">${esc(fmtPhone(st.phone))}${last ? ' · last visit ' + esc(prettyDate(last)) : ''}</div></div>
    <div class="stats"><div><strong>${visits}</strong><span>visits</span></div><div><strong>${items}</strong><span>items</span></div></div>
    <button class="btn ghost" id="backAll">All customers</button></div>`;
  } else if (st.q.trim()) {
    const ph = new Map(); for (const r of list) { if (!ph.has(r.p)) ph.set(r.p, { n: r.n, c: 0 }); ph.get(r.p).c += r.q; if (r.n) ph.get(r.p).n = r.n }
    if (ph.size > 1 && ph.size <= 40) ch = `<div class="pick">${[...ph].map(([p, v]) => `<button data-p="${esc(p)}"><b>${esc(v.n || fmtPhone(p))}</b><small>${esc(fmtPhone(p))} · ${v.c} items</small></button>`).join('')}</div>`;
    else if (ph.size === 1) { st.phone = [...ph.keys()][0]; return render() }
  }
  $('custBox').innerHTML = ch;
  const items = list.reduce((s, r) => s + r.q, 0);
  $('count').textContent = rows.length ? `${items.toLocaleString()} item${items === 1 ? '' : 's'} · ${list.length.toLocaleString()} line${list.length === 1 ? '' : 's'}` : '';
  if (!rows.length) { $('list').innerHTML = `<div class="empty"><h2>No purchases yet</h2><p>${canEdit ? 'Open the back end and upload the VRP export.' : 'Purchases show here once an admin uploads the weekly sheet.'}</p></div>`; $('more').hidden = true; return }
  if (!list.length) { $('list').innerHTML = `<div class="empty"><h2>Nothing found</h2><p>Try another phone number, or clear the filters.</p></div>`; $('more').hidden = true; return }
  const part = list.slice(0, st.shown); let html = '', day = '', buf = [];
  const flush = () => { if (buf.length) html += `<div class="grid">${buf.join('')}</div>`; buf = [] };
  if (st.phone) {
    for (const r of part) { if (r.d !== day) { flush(); day = r.d; const n = list.filter(x => x.d === day).reduce((s, x) => s + x.q, 0); html += `<div class="day"><h3>${esc(prettyDate(day))}</h3><span>${n} item${n === 1 ? '' : 's'}</span></div>` } buf.push(card(r, false)) }
  } else { for (const r of part) buf.push(card(r, true)) }
  flush(); $('list').innerHTML = html; $('more').hidden = list.length <= st.shown;
  for (const el of $('list').querySelectorAll('.lazy')) picIO.observe(el);
}
function hintText() {
  const ph = new Set(rows.map(r => r.p)).size, last = rows[0]?.d;
  $('hint').textContent = rows.length ? `${ph.toLocaleString()} customers · ${rows.length.toLocaleString()} purchase lines${last ? ' · up to ' + prettyDate(last) : ''}` : 'No purchases uploaded yet.';
}

/* ---------- events (front) ---------- */
let tmr;
$('q').addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(() => { st.q = $('q').value; st.phone = ''; st.shown = 60; render() }, 180) });
$('sform').addEventListener('submit', e => { e.preventDefault(); st.q = $('q').value; st.phone = ''; st.shown = 60; render(); $('q').blur() });
$('groups').addEventListener('click', e => { const b = e.target.closest('[data-g]'); if (!b) return; const g = b.dataset.g; if (!g) st.groups.clear(); else st.groups.has(g) ? st.groups.delete(g) : st.groups.add(g); st.shown = 60; render() });
$('dates').addEventListener('click', e => { const b = e.target.closest('[data-qi]'); if (!b) return;[st.from, st.to] = qRange(+b.dataset.qi); st.shown = 60; render() });
$('dFrom').addEventListener('change', e => { st.from = e.target.value; render() });
$('dTo').addEventListener('change', e => { st.to = e.target.value; render() });
$('brand').addEventListener('change', e => { st.brand = e.target.value; render() });
$('clearAll').addEventListener('click', () => { Object.assign(st, { q: '', phone: '', from: '', to: '', brand: '', shown: 60 }); st.groups.clear(); $('q').value = ''; render() });
$('front').addEventListener('click', e => { const b = e.target.closest('[data-p]'); if (b) { st.phone = b.dataset.p; st.shown = 200; render(); scrollTo({ top: $('filters').offsetTop, behavior: 'smooth' }) } if (e.target.id === 'backAll') { st.phone = ''; st.q = ''; $('q').value = ''; render() } });
$('more').addEventListener('click', () => { st.shown += 120; render() });
new IntersectionObserver(es => { if (es[0].isIntersecting && !$('more').hidden) { st.shown += 120; render() } }).observe($('more'));

/* ---------- routing ---------- */
function route() {
  if (!me) return;
  const be = location.hash === '#backend';
  $('backend').hidden = !be; $('front').hidden = be; $('filters').hidden = be; $('searchBand').hidden = be;
  $('navFront').classList.toggle('on', !be); $('navBack').classList.toggle('on', be);
  $('noEdit').hidden = canEdit; $('beBody').hidden = !canEdit;
  if (be && canEdit) renderBackend();
}
addEventListener('hashchange', route);

/* ---------- subscriptions ---------- */
function subscribe() {
  const slow = setTimeout(() => { $('hint').textContent = 'Still loading… check the internet connection.' }, 10000);
  subs.push(onSnapshot(collection(db, 'sales'), s => {
    for (const c of s.docChanges()) { if (c.type === 'removed') salesDocs.delete(c.doc.id); else salesDocs.set(c.doc.id, c.doc.data()) }
    if (!s.metadata.fromCache) clearTimeout(slow);
    rebuildRows(); hintText(); render(); if (location.hash === '#backend' && canEdit) picStat();
  }, err => { clearTimeout(slow); $('hint').textContent = 'Could not load purchases (' + err.code + ').' }));
  subs.push(onSnapshot(collection(db, 'catalog'), s => {
    for (const c of s.docChanges()) { if (c.type === 'removed') catDocs.delete(c.doc.id); else catDocs.set(c.doc.id, c.doc.data()) }
    rebuildCat(); render(); if (location.hash === '#backend' && canEdit) picStat();
  }, () => { }));
  if (canEdit) {
    subs.push(onSnapshot(collection(db, 'batches'), s => { batchDocs = s.docs.map(d => ({ id: d.id, ...d.data() })); if (location.hash === '#backend') renderBatches() }, () => { }));
    subs.push(onSnapshot(collection(db, 'users'), s => { userDocs = s.docs.map(d => ({ id: d.id, ...d.data() })); if (location.hash === '#backend') renderUsers() }, () => { }));
  }
}

/* ---------- back end: Excel ---------- */
const FIELDS = [
  ['p', 'Phone', [/^phonenumber$/, /phone|tel|mobile|cell/]],
  ['d', 'Date', [/^trsdate$/, /date/]],
  ['it', 'Item #', [/^productid$/, /^item/, /style|sku|product/]],
  ['c', 'Color', [/^colou?r$/, /colou?r/]],
  ['s', 'Size', [/^size$/, /size/]],
  ['q', 'Quantity', [/^quantity$/, /qty|quant|pcs|units/]],
  ['fn', 'First name', [/^firstname$/, /first/]],
  ['ln', 'Last name', [/^lastname$/, /last/]],
  ['n', 'Full name', [/^(customer ?name|full ?name|name)$/]],
  ['b', 'Brand', [/^brand$/, /brand/, /vendor/]],
  ['g', 'Group', [/^mg$/, /group|categ|dept/]],
  ['ds', 'Description', [/^description$/, /desc|title/]],
  ['u', 'UPC', [/^upc$/, /barcode/]],
];
let parsed = null, mapping = {};
function loadXLSX() { return window.XLSX ? Promise.resolve() : new Promise((ok, no) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'; s.onload = ok; s.onerror = () => no(new Error('Could not load the Excel reader')); document.head.appendChild(s) }) }
function toDate(v) {
  if (v instanceof Date && !isNaN(v)) return ymd(v);
  if (typeof v === 'number' && v > 20000 && v < 80000) { const d = new Date(Math.round((v - 25569) * 864e5)); return `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}` }
  const s = String(v ?? '').trim(); let m;
  if (m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/)) return `${m[1]}-${pad(m[2])}-${pad(m[3])}`;
  if (m = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})/)) { let y = +m[3]; if (y < 100) y += 2000; return `${y}-${pad(m[1])}-${pad(m[2])}` }
  const d = new Date(s); return isNaN(d) ? '' : ymd(d);
}
async function readFile(f) {
  $('xmsg').textContent = 'Reading ' + f.name + '…'; $('xmsg').className = 'msg';
  try {
    await loadXLSX();
    const wb = XLSX.read(await f.arrayBuffer(), { cellDates: true });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const aoa = XLSX.utils.sheet_to_json(ws, { header: 1, raw: true, defval: '' });
    const hi = aoa.findIndex(r => r.filter(x => String(x).trim()).length >= 3); if (hi < 0) throw new Error('The sheet looks empty');
    const head = aoa[hi].map(h => String(h).trim());
    parsed = { file: f.name, head, data: aoa.slice(hi + 1).filter(r => r.some(x => String(x).trim())) };
    mapping = {}; const used = new Set();
    for (const [k, , res] of FIELDS) { for (const re of res) { const i = head.findIndex((h, j) => !used.has(j) && re.test(h.toLowerCase().replace(/[\s_]/g, ''))); if (i >= 0) { mapping[k] = i; used.add(i); break } } }
    drawMap(); $('mapBox').hidden = false; $('xmsg').textContent = '';
  } catch (e) { $('xmsg').textContent = e.message || String(e); $('xmsg').className = 'msg err' }
}
function drawMap() {
  $('map').innerHTML = FIELDS.map(([k, l]) => `<label>${l}<select data-k="${k}"><option value="">—</option>${parsed.head.map((h, i) => `<option value="${i}" ${mapping[k] === i ? 'selected' : ''}>${esc(h || 'Column ' + (i + 1))}</option>`).join('')}</select></label>`).join('');
  drawPrev();
}
const clean = v => String(v ?? '').replace(/[\t\r\n]+/g, ' ').trim();
function convert() {
  const out = []; let bad = 0, ret = 0;
  for (const r of parsed.data) {
    const g = k => mapping[k] === undefined ? '' : r[mapping[k]];
    const p = digits(g('p')).slice(-10), d = toDate(g('d')), it = clean(g('it')), q = Number(g('q')) || 1;
    if (!p || !d || !it) { bad++; continue }
    if (q <= 0) { ret++; continue }
    const n = clean(g('n')) || [clean(g('fn')), clean(g('ln'))].filter(Boolean).join(' ');
    let s = clean(g('s')); if (/^n\/?a$/i.test(s)) s = '';
    out.push([p, d, it, clean(g('c')), s, q, n, clean(g('b')), clean(g('g')), clean(g('ds')), digits(g('u'))]);
  }
  return { out, bad, ret };
}
function drawPrev() {
  const { out, bad, ret } = convert();
  $('prev').innerHTML = '<tr><th>Phone</th><th>Date</th><th>Item</th><th>Color</th><th>Size</th><th>Qty</th><th>Name</th><th>Brand</th><th>Group</th></tr>' + out.slice(0, 6).map(a => `<tr>${[fmtPhone(a[0]), a[1], a[2], a[3], a[4], a[5], a[6], a[7], a[8]].map(x => `<td>${esc(x)}</td>`).join('')}</tr>`).join('');
  const miss = ['p', 'd', 'it'].filter(k => mapping[k] === undefined).map(k => FIELDS.find(f => f[0] === k)[1]);
  $('prevMsg').textContent = miss.length ? `Pick the column for: ${miss.join(', ')}` : `${out.length.toLocaleString()} rows ready${bad ? ` · ${bad} skipped (no phone, date or item)` : ''}${ret ? ` · ${ret} returns skipped` : ''}`;
  $('prevMsg').className = 'msg' + (miss.length ? ' err' : '');
  $('saveX').disabled = !!miss.length || !out.length;
}
$('map').addEventListener('change', e => { const k = e.target.dataset.k; if (!k) return; e.target.value === '' ? delete mapping[k] : mapping[k] = +e.target.value; drawPrev() });
$('xfile').addEventListener('change', e => { const f = e.target.files[0]; if (f) readFile(f) });
const drop = $('drop');
drop.addEventListener('dragover', e => { e.preventDefault(); drop.classList.add('over') });
drop.addEventListener('dragleave', () => drop.classList.remove('over'));
drop.addEventListener('drop', e => { e.preventDefault(); drop.classList.remove('over'); const f = e.dataTransfer.files[0]; if (f) readFile(f) });
$('saveX').addEventListener('click', async () => {
  let { out } = convert(); if (!out.length) return;
  // skip lines already stored (same phone+date+item+color+size+qty) so re-uploading overlapping weeks is safe
  const seen = new Set(rows.map(r => [r.p, r.d, r.it, r.c, r.s, r.q].join('|')));
  const before = out.length; out = out.filter(a => !seen.has([a[0], a[1], a[2], a[3], a[4], a[5]].join('|')));
  const dup = before - out.length;
  if (!out.length) { $('xmsg').textContent = `All ${before} rows are already saved.`; $('xmsg').className = 'msg'; return }
  $('saveX').disabled = true;
  const id = 'b' + Date.now().toString(36); const n = Math.ceil(out.length / CHUNK);
  const ds = out.map(a => a[1]).sort();
  try {
    for (let i = 0; i < n; i++) {
      await setDoc(doc(db, 'sales', `${id}-${i}`), { b: id, r: out.slice(i * CHUNK, (i + 1) * CHUNK).map(a => a.join('\t')) });
      $('xbar').style.width = ((i + 1) / n * 100) + '%';
    }
    await setDoc(doc(db, 'batches', id), { file: parsed.file, at: new Date().toISOString(), by: me.n, rows: out.length, chunks: n, from: ds[0], to: ds[ds.length - 1] });
    $('xmsg').textContent = `Saved ${out.length.toLocaleString()} purchases from ${parsed.file}.${dup ? ` ${dup} were already saved and skipped.` : ''}`; $('xmsg').className = 'msg';
    $('mapBox').hidden = true; $('xfile').value = ''; parsed = null;
  } catch (e) { $('xmsg').textContent = 'Save failed: ' + (e.message || e.code); $('xmsg').className = 'msg err'; $('saveX').disabled = false }
});
function renderBatches() {
  const bs = [...batchDocs].sort((a, b) => a.at < b.at ? 1 : -1);
  $('batches').innerHTML = bs.length ? '<tr><th>File</th><th>Uploaded</th><th>Rows</th><th>Dates</th><th></th></tr>' + bs.map(b => `<tr><td>${esc(b.file)}</td><td>${esc(new Date(b.at).toLocaleString())}${b.by ? ' · ' + esc(b.by) : ''}</td><td>${esc(b.rows)}</td><td>${esc(b.from)} → ${esc(b.to)}</td><td><button class="btn ghost" data-del="${esc(b.id)}">Remove</button></td></tr>`).join('') : '<tr><td>No sheets uploaded yet.</td></tr>';
}
$('batches').addEventListener('click', async e => {
  const b = e.target.closest('[data-del]'); if (!b) return;
  if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to remove'; return }
  b.disabled = true; const id = b.dataset.del; const bd = batchDocs.find(x => x.id === id);
  try { for (let i = 0; i < (bd?.chunks || 0); i++) await deleteDoc(doc(db, 'sales', `${id}-${i}`)); await deleteDoc(doc(db, 'batches', id)) } catch (err) { b.textContent = 'Failed' }
});

/* ---------- back end: pictures ---------- */
function picStat() {
  const sold = [...new Set(rows.map(r => r.it))]; const missing = sold.filter(i => !look(i)?.p);
  $('picStat').textContent = `${[...cat.values()].filter(c => c.p).length.toLocaleString()} pictures saved · ${(sold.length - missing.length).toLocaleString()} of ${sold.length.toLocaleString()} sold items have a picture`;
  $('miss').innerHTML = missing.slice(0, 300).map(i => `<span>${esc(i)}</span>`).join('') + (missing.length > 300 ? `<span>+${missing.length - 300} more</span>` : '') || '<span>None — all set</span>';
}
function renderBackend() { renderBatches(); picStat(); renderUsers() }
async function shrink(blob) {
  const bm = await createImageBitmap(blob); const s = Math.min(1, 360 / Math.max(bm.width, bm.height));
  const c = document.createElement('canvas'); c.width = Math.round(bm.width * s); c.height = Math.round(bm.height * s);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bm, 0, 0, c.width, c.height);
  let q = .8, url = c.toDataURL('image/webp', q);
  while (url.length > 90000 && q > .4) { q -= .15; url = c.toDataURL('image/webp', q) }
  return url;
}
async function saveCatalog(entries, bar, msg) {
  const done = {}; let i = 0, fail = 0;
  for (const e of entries) {
    const k = norm(e.key); if (!k) continue;
    const v = { ...(cat.get(k) || {}) };
    if (e.t) v.t = String(e.t).slice(0, 120); if (e.g) v.g = String(e.g).slice(0, 40); if (e.b) v.b = String(e.b).slice(0, 40);
    if (e.blob) { try { const d = await shrink(e.blob); await setDoc(doc(db, 'pics', picId(k)), { d }); picCache.set(k, d); v.p = 1 } catch (err) { fail++ } }
    const bk = 'b' + (hash(k) % BUCKETS); (done[bk] ??= {})[k] = v;
    i++; bar.style.width = (i / entries.length * 90) + '%';
  }
  for (const bk in done) await setDoc(doc(db, 'catalog', bk), { items: done[bk] }, { merge: true });
  bar.style.width = '100%';
  msg.textContent = `Saved ${i - fail} item${i - fail === 1 ? '' : 's'}.${fail ? ` ${fail} pictures could not be read.` : ''}`; msg.className = 'msg' + (fail ? ' err' : '');
}
$('pfiles').addEventListener('change', async e => {
  const fs = [...e.target.files]; if (!fs.length) return;
  $('pmsg').textContent = `Saving ${fs.length} picture(s)…`; $('pmsg').className = 'msg';
  await saveCatalog(fs.map(f => ({ key: f.name.replace(/\.[^.]+$/, ''), blob: f })), $('pbar'), $('pmsg')); e.target.value = '';
});
// Pictures sent from a helper tab (VRP or mangomens.com)
let incoming = null;
addEventListener('message', e => {
  const d = e.data; if (!d || d.type !== 'mango-pics' || !Array.isArray(d.items) || !canEdit) return;
  incoming = d.items.filter(x => x && typeof x.key === 'string').slice(0, 10000);
  $('incoming').hidden = false; $('inMsg').textContent = `${incoming.length} items received. Save them?`;
  if (location.hash !== '#backend') location.hash = '#backend';
  try { e.source?.postMessage({ type: 'mango-pics-ok', n: incoming.length }, '*') } catch { }
});
$('inSave').addEventListener('click', async () => {
  if (!incoming) return; $('inSave').disabled = true;
  const es = []; for (const x of incoming) { let blob = null; if (typeof x.img === 'string' && /^data:image\/(png|jpe?g|webp|gif);base64,/.test(x.img)) blob = await (await fetch(x.img)).blob(); es.push({ key: x.key, blob, t: x.title, g: x.group, b: x.brand }) }
  await saveCatalog(es, $('pbar'), $('pmsg')); incoming = null; $('incoming').hidden = true; $('inSave').disabled = false;
});

/* ---------- back end: logins ---------- */
function renderUsers() {
  const us = [...userDocs].sort((a, b) => a.n.localeCompare(b.n));
  $('users').innerHTML = '<tr><th>Name</th><th>Role</th><th></th></tr>' + us.map(u => `<tr><td>${esc(u.n)}${u.id === me.uid ? ' (you)' : ''}</td><td>${u.role === 'admin' ? 'Admin' : 'Worker'}</td><td>${u.id === me.uid ? '' : `<button class="btn ghost" data-role="${esc(u.id)}">Make ${u.role === 'admin' ? 'worker' : 'admin'}</button> <button class="btn ghost" data-rm="${esc(u.id)}">Remove</button>`}</td></tr>`).join('');
}
async function savePublic() {
  const list = userDocs.map(u => ({ n: u.n, e: u.e, u: u.id }));
  await setDoc(doc(db, 'public', 'users'), { list });
}
$('uAdd').addEventListener('click', async () => {
  const name = $('uName').value.trim(), pw = $('uPass').value, role = $('uRole').value;
  if (!name) { $('umsg').textContent = 'Enter a name.'; $('umsg').className = 'msg err'; return }
  if (pw.length < 6) { $('umsg').textContent = 'Password must be 6+ characters.'; $('umsg').className = 'msg err'; return }
  $('uAdd').disabled = true; $('umsg').className = 'msg'; $('umsg').textContent = 'Adding…';
  let tmp;
  try {
    // a second app instance so the admin stays signed in
    tmp = initializeApp(firebaseConfig, 'add-' + Date.now());
    const email = mail(slugify(name));
    const cred = await createUserWithEmailAndPassword(getAuth(tmp), email, pw);
    await signOut(getAuth(tmp));
    await setDoc(doc(db, 'users', cred.user.uid), { n: name, role, e: email });
    userDocs = [...userDocs.filter(u => u.id !== cred.user.uid), { id: cred.user.uid, n: name, role, e: email }];
    await savePublic();
    $('umsg').textContent = `Added ${name}. They sign in by picking their name and typing the password.`;
    $('uName').value = ''; $('uPass').value = '';
  } catch (e) { $('umsg').textContent = 'Could not add: ' + (e.message || e.code); $('umsg').className = 'msg err' }
  if (tmp) deleteApp(tmp).catch(() => { });
  $('uAdd').disabled = false;
});
$('users').addEventListener('click', async e => {
  const r = e.target.closest('[data-role]'), m = e.target.closest('[data-rm]');
  try {
    if (r) { const u = userDocs.find(x => x.id === r.dataset.role); await setDoc(doc(db, 'users', u.id), { n: u.n, e: u.e, role: u.role === 'admin' ? 'worker' : 'admin' }) }
    if (m) {
      if (m.dataset.sure !== '1') { m.dataset.sure = '1'; m.textContent = 'Tap again to remove'; return }
      await deleteDoc(doc(db, 'users', m.dataset.rm));
      userDocs = userDocs.filter(u => u.id !== m.dataset.rm); await savePublic();
      $('umsg').textContent = 'Login removed. To change someone\'s password, remove them and add them again.'; $('umsg').className = 'msg';
    }
  } catch (err) { $('umsg').textContent = 'Failed: ' + (err.message || err.code); $('umsg').className = 'msg err' }
});
