import { SUPABASE_URL, SUPABASE_KEY } from '../config.js?v=5';
const { createClient } = window.supabase;

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const norm = v => String(v ?? '').toUpperCase().replace(/\s+/g, '').trim();
const digits = v => String(v ?? '').replace(/\D/g, '');
const fmtPhone = p => p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : (p.startsWith('011') ? '+' + p.slice(3) : p);
const pad = n => String(n).padStart(2, '0');
const ymd = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const prettyDate = s => { const [y, m, d] = String(s).split('-').map(Number); if (!y) return s; return new Date(y, m - 1, d).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric' }) };
const DOMAIN = 'users.mango-history.app', PAGE = 60, INSERT = 1000;
const slugify = n => (n.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'user') + '-' + Math.random().toString(36).slice(2, 7);
const err = e => (e && (e.message || e.error_description || e.code)) || String(e);

if (!SUPABASE_URL) { $('lerr').textContent = 'Setup is not finished yet (database not connected).'; throw new Error('no config') }
const sb = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: true, autoRefreshToken: true, storageKey: 'mango-history' } });

let me = null, canEdit = false, booting = false;
let cat = new Map(), catKeys = [], lookCache = new Map();
const st = { q: '', groups: new Set(), from: '', to: '', brand: '', phone: '' };
let list = [], offset = 0, more = false, seq = 0;

/* ---------- login ---------- */
async function showLogin(msg = '') {
  $('login').hidden = false; $('hdr').hidden = true;
  $('lerr').textContent = 'Loading…';
  const { data, error } = await sb.rpc('login_names');
  if (error) { $('lerr').textContent = 'Cannot reach the database: ' + err(error); return }
  $('lbtn').hidden = false; $('lpw').hidden = false; $('lerr').textContent = msg;
  if (!data.length) {
    $('lsub').textContent = 'First time setup — create the main admin login';
    $('lpick').hidden = true; $('lnew').hidden = false; $('lbtn').textContent = 'Create admin'; $('lform').dataset.mode = 'boot';
  } else {
    $('lsub').textContent = 'Purchase history — sign in';
    $('lpick').hidden = false; $('lnew').hidden = true; $('lbtn').textContent = 'Sign in'; $('lform').dataset.mode = 'in';
    let last = ''; try { last = localStorage.getItem('mh-last') || '' } catch { }
    $('luser').innerHTML = '<option value="">Select your name</option>' + data.map(u => `<option value="${esc(u.email)}" ${u.email === last ? 'selected' : ''}>${esc(u.name)}</option>`).join('');
  }
}
$('lform').addEventListener('submit', async e => {
  e.preventDefault(); $('lerr').textContent = ''; const pw = $('lpass').value; $('lbtn').disabled = true;
  try {
    if ($('lform').dataset.mode === 'boot') {
      const name = $('lname').value.trim(); if (!name) throw new Error('Enter your name');
      if (pw.length < 6) throw new Error('Password must be 6+ characters');
      const email = `${slugify(name)}@${DOMAIN}`;
      booting = true;
      const { data, error } = await sb.auth.signUp({ email, password: pw });
      if (error) throw error;
      if (!data.session) throw new Error('Email confirmation is still on in Supabase. Turn it off, then try again.');
      const r = await sb.from('profiles').insert({ id: data.user.id, name, role: 'admin', email });
      if (r.error) throw r.error;
      booting = false;
      try { localStorage.setItem('mh-last', email) } catch { }
      await start(data.session.user, true);
    } else {
      const email = $('luser').value; if (!email) throw new Error('Select your name');
      const { error } = await sb.auth.signInWithPassword({ email, password: pw });
      if (error) throw (/invalid/i.test(error.message) ? new Error('Wrong password.') : error);
      try { localStorage.setItem('mh-last', email) } catch { }
    }
    $('lpass').value = '';
  } catch (x) { booting = false; $('lerr').textContent = err(x) }
  $('lbtn').disabled = false;
});
$('logout').addEventListener('click', async e => { e.preventDefault(); await sb.auth.signOut() });

sb.auth.onAuthStateChange((ev, session) => {
  if (booting) return;
  if (session?.user) setTimeout(() => start(session.user), 0);
  else { me = null; canEdit = false; window.mh = null; showLogin() }
});

async function start(u, force) {
  if (me && me.id === u.id && !force) return;
  const { data, error } = await sb.from('profiles').select('*').eq('id', u.id).maybeSingle();
  if (error || !data) { await sb.auth.signOut(); showLogin(error ? err(error) : 'This login was removed. Ask an admin.'); return }
  me = data; canEdit = me.role === 'admin';
  $('login').hidden = true; $('hdr').hidden = false;
  $('navBack').hidden = !canEdit; $('logout').textContent = 'Log out (' + me.name + ')';
  window.mh = { sb, me }; dispatchEvent(new Event('mh-ready'));
  route(); showStart(); totals(); loadCatalog(); setTimeout(() => $('q').focus(), 50);
}

/* ---------- catalog (names, groups, which items have a picture) ---------- */
async function loadCatalog() {
  const all = []; let from = 0;
  for (; ;) { const { data, error } = await sb.from('catalog').select('key,title,grp,brand,has_pic,img').range(from, from + 999); if (error || !data.length) break; all.push(...data); if (data.length < 1000) break; from += 1000 }
  cat = new Map(all.map(c => [c.key, c])); catKeys = [...cat.keys()].sort((a, b) => b.length - a.length); lookCache = new Map();
  draw();
}
function lookKey(item) {
  const k = norm(item); if (!k) return null;
  if (lookCache.has(k)) return lookCache.get(k);
  let r = cat.has(k) ? k : null;
  if (!r) { let s = k; while (!r && s.includes('-')) { s = s.slice(0, s.lastIndexOf('-')); if (cat.has(s)) r = s } }
  if (!r && k.length >= 4) r = catKeys.find(c => c.length >= 4 && k.startsWith(c)) || null;
  lookCache.set(k, r); return r;
}
const picCache = new Map();
const picIO = new IntersectionObserver(es => { for (const e of es) if (e.isIntersecting) { picIO.unobserve(e.target); loadPic(e.target) } }, { rootMargin: '400px' });
async function loadPic(el) {
  const k = el.dataset.k;
  if (!picCache.has(k)) picCache.set(k, sb.from('pics').select('data').eq('key', k).maybeSingle().then(r => r.data?.data || null));
  const url = await picCache.get(k);
  if (url && /^data:image\//.test(url)) { const img = new Image(); img.alt = ''; img.decoding = 'async'; img.src = url; el.replaceChildren(img) }
}

/* ---------- customer lookup (nothing loads until you search) ---------- */
let cust = null, crow = [];            // selected customer + all their purchase lines
const quick = [['All dates', ''], ['Last 30 days', 30], ['Last 90 days', 90], ['This year', 'y']];
function qRange(i) { const x = quick[i]; if (x[1] === '') return ['', '']; const d = new Date(); if (x[1] === 'y') return [`${d.getFullYear()}-01-01`, '']; d.setDate(d.getDate() - x[1]); return [ymd(d), ''] }
async function totals() {
  const { count } = await sb.from('customers').select('phone', { count: 'exact', head: true });
  $('hint').textContent = count ? `${(+count).toLocaleString()} customers · type a phone number or name` : 'No purchases uploaded yet.';
}
function sideState(on) { $('filters').classList.toggle('off', !on); $('dateSide').classList.toggle('off', !on) }
function showStart(msg) {
  cust = null; crow = []; sideState(false);
  $('brands').innerHTML = ''; $('count').textContent = ''; $('more').hidden = true;
  $('custBox').innerHTML = '';
  $('list').innerHTML = `<div class="empty"><h2>${msg || 'Look up a customer'}</h2><p>Type a phone number (or part of it) or a customer name above.</p></div>`;
}
async function refresh() {  // called when the search box changes
  if (!me) return;
  const q = st.q.trim(); const my = ++seq;
  if (q.replace(/\D/g, '').length < 3 && q.replace(/[^A-Za-z]/g, '').length < 2) { showStart(); return }
  const { data, error } = await sb.rpc('find_customers', { q });
  if (my !== seq) return;
  if (error) { $('list').innerHTML = `<div class="empty"><h2>Could not search</h2><p>${esc(err(error))}</p></div>`; return }
  if (!data.length) { showStart('No customer found'); return }
  const d = digits(q);
  const exact = data.find(c => c.phone === d || c.phone === d.slice(-10));
  if (exact) return openCustomer(exact.phone);
  if (data.length === 1) return openCustomer(data[0].phone);
  cust = null; crow = []; sideState(false); $('brands').innerHTML = ''; $('count').textContent = ''; $('more').hidden = true; $('list').innerHTML = '';
  $('custBox').innerHTML = `<p class="count">${data.length >= 30 ? '30+' : data.length} customers match — pick one</p><div class="pick">${data.map(c => `<button data-p="${esc(c.phone)}"><b>${esc(c.name || fmtPhone(c.phone))}</b><small>${esc(fmtPhone(c.phone))} · ${esc(c.items)} items · last ${esc(prettyDate(c.last))}</small></button>`).join('')}</div>`;
}
async function openCustomer(phone) {
  const my = ++seq;
  $('list').style.opacity = .5;
  const [r, c] = await Promise.all([
    sb.from('sales').select('id,d,item,color,size,qty,name,brand,grp,descr,upc').eq('phone', phone).order('d', { ascending: false }).order('id', { ascending: false }).limit(5000),
    sb.from('customers').select('*').eq('phone', phone).maybeSingle()
  ]);
  if (my !== seq) return;
  $('list').style.opacity = 1;
  if (r.error) { $('list').innerHTML = `<div class="empty"><h2>Could not load</h2><p>${esc(err(r.error))}</p></div>`; return }
  cust = c.data || { phone, name: r.data.find(x => x.name)?.name || '' }; crow = r.data;
  st.groups.clear(); st.brand = ''; st.from = ''; st.to = ''; shown = 120;
  sideState(true); draw();
}
let shown = 120;
const grpOf = r => r.grp || 'Other';
function draw() {
  if (!cust) return;
  const inDate = r => (!st.from || r.d >= st.from) && (!st.to || r.d <= st.to);
  const base = crow.filter(inDate);
  // groups
  const gc = new Map(); for (const r of base) gc.set(grpOf(r), (gc.get(grpOf(r)) || 0) + r.qty);
  const gs = [...gc].sort((a, b) => a[0] === 'Other' ? 1 : b[0] === 'Other' ? -1 : a[0].localeCompare(b[0]));
  const total = gs.reduce((a, x) => a + x[1], 0);
  $('groups').innerHTML = `<button class="gbtn ${st.groups.size ? '' : 'on'}" data-g="">All groups<b>${total}</b></button>` + gs.map(([g, n]) => `<button class="gbtn ${st.groups.has(g) ? 'on' : ''}" data-g="${esc(g)}">${esc(g)}<b>${n}</b></button>`).join('');
  // brands of the chosen group
  const ing = base.filter(r => !st.groups.size || st.groups.has(grpOf(r)));
  const bc = new Map(); for (const r of ing) if (r.brand) bc.set(r.brand, (bc.get(r.brand) || 0) + r.qty);
  const bs = [...bc].sort((a, b) => b[1] - a[1]);
  const gname = st.groups.size ? [...st.groups][0] : '';
  $('brands').innerHTML = `<div class="lbl">${gname ? esc(gname) + ' — brands' : 'All brands'}</div>` + (bs.length ? `<button class="bchip ${st.brand ? '' : 'on'}" data-b="">All brands</button>` + bs.map(([b, n]) => `<button class="bchip ${st.brand === b ? 'on' : ''}" data-b="${esc(b)}">${esc(b)}<b>${n}</b></button>`).join('') : '');
  $('dates').innerHTML = quick.map((x, i) => { const [f, t] = qRange(i); return `<button class="dbtn ${st.from === f && st.to === t ? 'on' : ''}" data-qi="${i}">${x[0]}</button>` }).join('');
  $('dFrom').value = st.from; $('dTo').value = st.to;
  // customer header
  const all = crow;
  $('custBox').innerHTML = `<div class="cust"><div><h2>${esc(cust.name || fmtPhone(cust.phone))}</h2><div class="ph">${esc(fmtPhone(cust.phone))}${all[0] ? ' · last visit ' + esc(prettyDate(all[0].d)) : ''}</div></div>
    <div class="stats"><div><strong>${new Set(all.map(r => r.d)).size}</strong><span>visits</span></div><div><strong>${all.reduce((a, r) => a + r.qty, 0)}</strong><span>items</span></div></div>
    <button class="btn ghost" id="backAll">New search</button></div>`;
  // purchases
  const list = ing.filter(r => !st.brand || r.brand === st.brand);
  const items = list.reduce((a, r) => a + r.qty, 0);
  $('count').textContent = `${items} item${items === 1 ? '' : 's'}`;
  if (!list.length) { $('list').innerHTML = `<div class="empty"><h2>Nothing here</h2><p>No purchases match these filters.</p></div>`; $('more').hidden = true; return }
  const perDay = new Map(); for (const r of list) perDay.set(r.d, (perDay.get(r.d) || 0) + r.qty);
  let html = '', day = '', buf = [];
  const flush = () => { if (buf.length) html += `<div class="grid">${buf.join('')}</div>`; buf = [] };
  for (const r of list.slice(0, shown)) { if (r.d !== day) { flush(); day = r.d; const n = perDay.get(day); html += `<div class="day"><h3>${esc(prettyDate(day))}</h3><span>${n} item${n === 1 ? '' : 's'}</span></div>` } buf.push(card(r)) }
  flush(); $('list').innerHTML = html; $('more').hidden = list.length <= shown;
  for (const el of $('list').querySelectorAll('.lazy')) picIO.observe(el);
}
function card(r) {
  const k = lookKey(r.item); const c = k ? cat.get(k) : null;
  const pic = c?.img && /^https:\/\//.test(c.img) ? `<img loading="lazy" decoding="async" alt="" src="${esc(c.img)}">` : c?.has_pic ? `<span class="ni lazy" data-k="${esc(k)}">mango</span>` : `<span class="ni">mango</span>`;
  const desc = r.descr || c?.title || '';
  return `<article class="card"><div class="pic">${pic}${r.qty > 1 ? `<span class="qty">×${esc(r.qty)}</span>` : ''}</div><div class="info">
  <div class="item">${esc(r.item)}</div>${desc ? `<div class="desc">${esc(desc)}</div>` : ''}
  <div class="tags">${r.color ? `<span class="tag">${esc(r.color)}</span>` : ''}${r.size ? `<span class="tag size">Size ${esc(r.size)}</span>` : ''}${r.brand ? `<span class="tag">${esc(r.brand)}</span>` : ''}</div>
  </div></article>`;
}
let tmr;
const soon = () => { clearTimeout(tmr); tmr = setTimeout(refresh, 250) };

/* ---------- events (front) ---------- */
$('q').addEventListener('input', () => { st.q = $('q').value; soon() });
$('sform').addEventListener('submit', e => { e.preventDefault(); clearTimeout(tmr); st.q = $('q').value; refresh(); $('q').blur() });
$('groups').addEventListener('click', e => { const b = e.target.closest('[data-g]'); if (!b) return; const g = b.dataset.g; const same = st.groups.has(g); st.groups.clear(); if (g && !same) st.groups.add(g); st.brand = ''; draw() });
$('brands').addEventListener('click', e => { const b = e.target.closest('[data-b]'); if (!b) return; st.brand = b.dataset.b === st.brand ? '' : b.dataset.b; draw() });
$('dates').addEventListener('click', e => { const b = e.target.closest('[data-qi]'); if (!b) return;[st.from, st.to] = qRange(+b.dataset.qi); draw() });
$('dFrom').addEventListener('change', e => { st.from = e.target.value; draw() });
$('dTo').addEventListener('change', e => { st.to = e.target.value; draw() });
$('clearAll').addEventListener('click', () => { st.from = ''; st.to = ''; st.brand = ''; st.groups.clear(); draw() });
$('front').addEventListener('click', e => {
  const b = e.target.closest('[data-p]'); if (b) openCustomer(b.dataset.p);
  if (e.target.id === 'backAll') { st.q = ''; $('q').value = ''; showStart(); $('q').focus() }
});
$('more').addEventListener('click', () => { shown += 240; draw() });

/* ---------- routing ---------- */
function route() {
  if (!me) return;
  const be = location.hash === '#backend', od = location.hash.startsWith('#orders');
  $('backend').hidden = !be; $('orders').hidden = !od; $('appBody').hidden = be || od; $('searchBand').hidden = be || od;
  $('navFront').classList.toggle('on', !be && !od); $('navBack').classList.toggle('on', be); $('navOrders').classList.toggle('on', od);
  dispatchEvent(new Event('mh-route'));
  $('noEdit').hidden = canEdit; $('beBody').hidden = !canEdit;
  if (be && canEdit) { renderBatches(); picStat(); renderUsers() }
}
addEventListener('hashchange', route);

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
  ['n', 'Full name', [/^(customername|fullname|name)$/]],
  ['b', 'Brand', [/^brand$/, /brand/, /vendor/]],
  ['g', 'Group', [/^mg$/, /group|categ|dept/]],
  ['ds', 'Description', [/^description$/, /desc|title/]],
  ['u', 'UPC', [/^upc$/, /barcode/]],
  ['rc', 'Receipt #', [/^receiptno$/, /receipt|invoice|trans/]],
  ['ln2', 'Line #', [/^line$/, /^lineitem$/, /^line(no|#)?$/]],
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
    const wb = XLSX.read(await f.arrayBuffer(), { cellDates: false, raw: /\.(csv|txt)$/i.test(f.name) });
    const aoa = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, raw: true, defval: '' });
    const hi = aoa.findIndex(r => r.filter(x => String(x).trim()).length >= 3); if (hi < 0) throw new Error('The sheet looks empty');
    const head = aoa[hi].map(h => String(h).trim());
    parsed = { file: f.name, head, data: aoa.slice(hi + 1).filter(r => r.some(x => String(x).trim())) };
    mapping = {}; const used = new Set();
    for (const [k, , res] of FIELDS) for (const re of res) { const i = head.findIndex((h, j) => !used.has(j) && re.test(h.toLowerCase().replace(/[\s_]/g, ''))); if (i >= 0) { mapping[k] = i; used.add(i); break } }
    drawMap(); $('mapBox').hidden = false; $('xmsg').textContent = '';
  } catch (e) { $('xmsg').textContent = err(e); $('xmsg').className = 'msg err' }
}
function drawMap() {
  $('map').innerHTML = FIELDS.map(([k, l]) => `<label>${l}<select data-k="${k}"><option value="">—</option>${parsed.head.map((h, i) => `<option value="${i}" ${mapping[k] === i ? 'selected' : ''}>${esc(h || 'Column ' + (i + 1))}</option>`).join('')}</select></label>`).join('');
  drawPrev();
}
const normPhone = v => { const x = digits(v); return x.length === 11 && x[0] === '1' ? x.slice(1) : x };
const clean = v => String(v ?? '').replace(/\s+/g, ' ').trim();
function convert() {
  const out = []; let bad = 0, ret = 0;
  parsed.data.forEach((r, idx) => {
    const g = k => mapping[k] === undefined ? '' : r[mapping[k]];
    const phone = normPhone(g('p')), d = toDate(g('d')), item = clean(g('it')), qty = Number(g('q')) || 1;
    if (!phone || !d || !item) { bad++; return }
    if (qty <= 0) { ret++; return }
    let size = clean(g('s')); if (/^n\/?a$/i.test(size)) size = '';
    const rc = clean(g('rc')), ln = clean(g('ln2'));
    const rkey = rc ? `${rc}#${ln || idx}` : [phone, d, item, clean(g('c')), size, qty, idx].join('|');
    out.push({ rkey, phone, d, item, color: clean(g('c')), size, qty, name: clean(g('n')) || [clean(g('fn')), clean(g('ln'))].filter(Boolean).join(' '), brand: clean(g('b')), grp: clean(g('g')), descr: clean(g('ds')), upc: digits(g('u')) });
  });
  return { out, bad, ret };
}
function drawPrev() {
  const { out, bad, ret } = convert();
  $('prev').innerHTML = '<tr><th>Phone</th><th>Date</th><th>Item</th><th>Color</th><th>Size</th><th>Qty</th><th>Name</th><th>Brand</th><th>Group</th></tr>' + out.slice(0, 6).map(a => `<tr>${[fmtPhone(a.phone), a.d, a.item, a.color, a.size, a.qty, a.name, a.brand, a.grp].map(x => `<td>${esc(x)}</td>`).join('')}</tr>`).join('');
  const miss = ['p', 'd', 'it'].filter(k => mapping[k] === undefined).map(k => FIELDS.find(f => f[0] === k)[1]);
  $('prevMsg').textContent = miss.length ? `Pick the column for: ${miss.join(', ')}` : `${out.length.toLocaleString()} rows ready${bad ? ` · ${bad} skipped (no phone, date or item)` : ''}${ret ? ` · ${ret} returns skipped` : ''}${mapping.rc === undefined ? ' · no receipt column, so re-uploading the same file would add it twice' : ''}`;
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
  const { out } = convert(); if (!out.length) return;
  $('saveX').disabled = true; $('xmsg').className = 'msg'; $('xmsg').textContent = 'Saving…';
  const id = 'b' + Date.now().toString(36); const ds = out.map(a => a.d).sort();
  try {
    let r = await sb.from('batches').insert({ id, file: parsed.file, by_name: me.name, rows: 0, d_from: ds[0], d_to: ds[ds.length - 1] }); if (r.error) throw r.error;
    let added = 0;
    for (let i = 0; i < out.length; i += INSERT) {
      const part = out.slice(i, i + INSERT).map(a => ({ ...a, batch: id }));
      r = await sb.from('sales').upsert(part, { onConflict: 'rkey', ignoreDuplicates: true }).select('id'); if (r.error) throw r.error;
      added += r.data.length; $('xbar').style.width = (Math.min(out.length, i + INSERT) / out.length * 100) + '%';
    }
    if (!added) await sb.from('batches').delete().eq('id', id); else await sb.from('batches').update({ rows: added }).eq('id', id);
    const dup = out.length - added;
    $('xmsg').textContent = `Saved ${added.toLocaleString()} new purchases from ${parsed.file}.${dup ? ` ${dup.toLocaleString()} were already saved and skipped.` : ''}`;
    $('mapBox').hidden = true; $('xfile').value = ''; parsed = null;
    await sb.rpc('refresh_customers'); renderBatches(); totals(); picStat();
  } catch (e) { $('xmsg').textContent = 'Save failed: ' + err(e); $('xmsg').className = 'msg err'; $('saveX').disabled = false }
});
async function renderBatches() {
  const { data: bs } = await sb.from('batches').select('*').order('at', { ascending: false }).limit(200);
  $('batches').innerHTML = bs?.length ? '<tr><th>File</th><th>Uploaded</th><th>New rows</th><th>Dates</th><th></th></tr>' + bs.map(b => `<tr><td>${esc(b.file)}</td><td>${esc(new Date(b.at).toLocaleString())}${b.by_name ? ' · ' + esc(b.by_name) : ''}</td><td>${esc(b.rows)}</td><td>${esc(b.d_from)} → ${esc(b.d_to)}</td><td><button class="btn ghost" data-del="${esc(b.id)}">Remove</button></td></tr>`).join('') : '<tr><td>No sheets uploaded yet.</td></tr>';
}
$('batches').addEventListener('click', async e => {
  const b = e.target.closest('[data-del]'); if (!b) return;
  if (b.dataset.sure !== '1') { b.dataset.sure = '1'; b.textContent = 'Tap again to remove'; return }
  b.disabled = true;
  const r = await sb.from('batches').delete().eq('id', b.dataset.del);
  if (r.error) { b.textContent = 'Failed' } else { await sb.rpc('refresh_customers'); renderBatches(); totals() }
});

/* ---------- back end: pictures ---------- */
async function picStat() {
  const n = [...cat.values()].filter(c => c.has_pic || c.img).length;
  const { data } = await sb.rpc('missing_pics');
  const miss = (data || []).filter(m => { const c = cat.get(lookKey(m.item)); return !(c?.has_pic || c?.img) });
  $('picStat').textContent = `${n.toLocaleString()} pictures saved · ${miss.length >= 400 ? '400+' : miss.length} sold items still without a picture`;
  $('miss').innerHTML = miss.slice(0, 300).map(m => `<span>${esc(m.item)}</span>`).join('') || '<span>None — all set</span>';
}
async function shrink(blob) {
  const bm = await createImageBitmap(blob); const s = Math.min(1, 360 / Math.max(bm.width, bm.height));
  const c = document.createElement('canvas'); c.width = Math.round(bm.width * s); c.height = Math.round(bm.height * s);
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height); x.drawImage(bm, 0, 0, c.width, c.height);
  let q = .8, url = c.toDataURL('image/webp', q);
  while (url.length > 90000 && q > .4) { q -= .15; url = c.toDataURL('image/webp', q) }
  return url;
}
async function saveCatalog(entries, bar, msg) {
  let i = 0, fail = 0, saved = 0;
  for (const e of entries) {
    i++; bar.style.width = (i / entries.length * 100) + '%';
    const key = norm(e.key); if (!key) continue;
    try {
      const old = cat.get(key) || {};
      const row = { key, title: e.t ? String(e.t).slice(0, 120) : old.title || null, grp: e.g ? String(e.g).slice(0, 40) : old.grp || null, brand: e.b ? String(e.b).slice(0, 40) : old.brand || null, has_pic: !!(old.has_pic || e.blob) };
      let r = await sb.from('catalog').upsert(row); if (r.error) throw r.error;
      if (e.blob) { const d = await shrink(e.blob); r = await sb.from('pics').upsert({ key, data: d }); if (r.error) throw r.error; picCache.set(key, Promise.resolve(d)) }
      cat.set(key, row); saved++;
    } catch (x) { fail++ }
  }
  catKeys = [...cat.keys()].sort((a, b) => b.length - a.length); lookCache = new Map();
  msg.textContent = `Saved ${saved} item${saved === 1 ? '' : 's'}.${fail ? ` ${fail} could not be saved.` : ''}`; msg.className = 'msg' + (fail ? ' err' : '');
  picStat(); draw();
}
$('pfiles').addEventListener('change', async e => {
  const fs = [...e.target.files]; if (!fs.length) return;
  $('pmsg').textContent = `Saving ${fs.length} picture(s)…`; $('pmsg').className = 'msg';
  await saveCatalog(fs.map(f => ({ key: f.name.replace(/\.[^.]+$/, ''), blob: f })), $('pbar'), $('pmsg')); e.target.value = '';
});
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

/* ---------- back end: pictures from mangomens.com ---------- */
const SHOP = 'https://mangomens.com';
const z0 = s => String(s || '').replace(/^0+/, '');
async function syncShop() {
  const btn = $('shopSync'), msg = $('pmsg'), bar = $('pbar');
  btn.disabled = true; msg.className = 'msg'; msg.textContent = 'Reading mangomens.com products…'; bar.style.width = '5%';
  try {
    const prods = [];
    for (let p = 1; p < 40; p++) {
      const r = await fetch(`${SHOP}/products.json?limit=250&page=${p}`); if (!r.ok) throw new Error('mangomens.com answered ' + r.status);
      const j = await r.json(); if (!j.products.length) break; prods.push(...j.products); msg.textContent = `Reading mangomens.com products… ${prods.length}`;
    }
    const bySku = new Map();
    for (const p of prods) for (const v of p.variants || []) if (v.sku) bySku.set(z0(v.sku), { p, v });
    bar.style.width = '30%'; msg.textContent = 'Matching items by UPC…';
    const { data: iu, error } = await sb.rpc('item_upcs'); if (error) throw error;
    const rows = [];
    for (const { item, upcs } of iu) {
      let hit = null; for (const u of upcs || []) { hit = bySku.get(z0(u)); if (hit) break }
      if (!hit) continue;
      let src = hit.v.featured_image?.src || hit.p.images?.[0]?.src; if (!src || !/^https:\/\//.test(src)) continue;
      src += (src.includes('?') ? '&' : '?') + 'width=400';
      const old = cat.get(item) || {};
      rows.push({ key: item, title: hit.p.title?.slice(0, 120) || old.title || null, grp: old.grp || hit.p.product_type || null, brand: old.brand || hit.p.vendor || null, has_pic: !!old.has_pic, img: src });
    }
    for (let i = 0; i < rows.length; i += 200) {
      const r = await sb.from('catalog').upsert(rows.slice(i, i + 200)); if (r.error) throw r.error;
      bar.style.width = (30 + 70 * Math.min(1, (i + 200) / rows.length)) + '%';
    }
    for (const r of rows) cat.set(r.key, r); catKeys = [...cat.keys()].sort((a, b) => b.length - a.length); lookCache = new Map();
    msg.textContent = `Done: ${rows.length} of ${iu.length} items now have a picture from mangomens.com (${prods.length} website products read).`;
    picStat(); draw();
  } catch (e) { msg.textContent = 'Could not get pictures: ' + err(e); msg.className = 'msg err' }
  bar.style.width = '100%'; btn.disabled = false;
}
$('shopSync').addEventListener('click', syncShop);

/* ---------- back end: logins ---------- */
const sb2 = createClient(SUPABASE_URL, SUPABASE_KEY, { auth: { persistSession: false, autoRefreshToken: false, storageKey: 'mango-history-add' } });
async function renderUsers() {
  const { data: us } = await sb.from('profiles').select('*').order('name');
  $('users').innerHTML = '<tr><th>Name</th><th>Role</th><th></th></tr>' + (us || []).map(u => `<tr><td>${esc(u.name)}${u.id === me.id ? ' (you)' : ''}</td><td>${u.role === 'admin' ? 'Admin' : 'Worker'}</td><td>
    <button class="btn ghost" data-pw="${esc(u.id)}" data-n="${esc(u.name)}">New password</button>
    ${u.id === me.id ? '' : `<button class="btn ghost" data-role="${esc(u.id)}" data-r="${esc(u.role)}">Make ${u.role === 'admin' ? 'worker' : 'admin'}</button> <button class="btn ghost" data-rm="${esc(u.id)}">Remove</button>`}</td></tr>`).join('');
}
const umsg = (t, bad) => { $('umsg').textContent = t; $('umsg').className = 'msg' + (bad ? ' err' : '') };
$('uAdd').addEventListener('click', async () => {
  const name = $('uName').value.trim(), pw = $('uPass').value, role = $('uRole').value;
  if (!name) return umsg('Enter a name.', 1);
  if (pw.length < 6) return umsg('Password must be 6+ characters.', 1);
  $('uAdd').disabled = true; umsg('Adding…');
  try {
    const email = `${slugify(name)}@${DOMAIN}`;
    const { data, error } = await sb2.auth.signUp({ email, password: pw }); if (error) throw error;
    await sb2.auth.signOut();
    const r = await sb.from('profiles').insert({ id: data.user.id, name, role, email }); if (r.error) throw r.error;
    umsg(`Added ${name}. They sign in by picking their name and typing the password.`); $('uName').value = ''; $('uPass').value = ''; renderUsers();
  } catch (e) { umsg('Could not add: ' + err(e), 1) }
  $('uAdd').disabled = false;
});
$('users').addEventListener('click', async e => {
  const r = e.target.closest('[data-role]'), m = e.target.closest('[data-rm]'), p = e.target.closest('[data-pw]');
  try {
    if (r) { const x = await sb.from('profiles').update({ role: r.dataset.r === 'admin' ? 'worker' : 'admin' }).eq('id', r.dataset.role); if (x.error) throw x.error; renderUsers() }
    if (m) {
      if (m.dataset.sure !== '1') { m.dataset.sure = '1'; m.textContent = 'Tap again to remove'; return }
      const x = await sb.rpc('admin_delete_user', { p_user: m.dataset.rm }); if (x.error) throw x.error; umsg('Login removed.'); renderUsers();
    }
    if (p) {
      const row = p.closest('tr'); if (row.querySelector('.pwbox')) return;
      const box = document.createElement('span'); box.className = 'pwbox';
      box.innerHTML = `<input class="uin" type="text" placeholder="New password" style="width:150px"> <button class="btn">Save</button>`;
      p.after(box);
      box.querySelector('button').onclick = async () => {
        const v = box.querySelector('input').value; if (v.length < 6) return umsg('Password must be 6+ characters.', 1);
        const x = await sb.rpc('admin_set_password', { p_user: p.dataset.pw, p_password: v });
        if (x.error) return umsg('Failed: ' + err(x.error), 1);
        umsg(`New password saved for ${p.dataset.n}.`); box.remove();
      };
    }
  } catch (x) { umsg('Failed: ' + err(x), 1) }
});
