/* Orders — the Order Desk (what to order for customers and the store, plus embroidered wallets),
   inside Mango purchase history. Same data and the same server as the old Order Desk page:
   every action goes to the "orderDesk" server function of the delivery app's database.
   Signing in to purchase history is enough — no store PIN — and the server records the
   signed-in worker's name on every order. The wallet maker still works in his Google Sheet. */

const OD_URL = 'https://yngojleiamlfukridgtp.supabase.co/functions/v1/orderDesk';

const $ = id => document.getElementById(id);
const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const d10 = v => String(v ?? '').replace(/\D/g, '').slice(-10);
const fmtPhone = v => { const p = d10(v); return p.length === 10 ? `(${p.slice(0, 3)}) ${p.slice(3, 6)}-${p.slice(6)}` : String(v ?? '') };
const vname = v => String(v || '—').replace(/_/g, ' ');
const parseD = s => { if (!s) return null; const d = new Date(String(s).replace(/^(\d{4}-\d\d-\d\d) /, '$1T')); return isNaN(d) ? null : d };
const days = s => { const d = parseD(s); return d ? Math.max(0, Math.floor((Date.now() - d) / 864e5)) : 0 };
const ageTxt = n => n === 0 ? 'today' : n === 1 ? '1 day' : n + ' days';
const isStore = r => String(r.phone || '').trim().toUpperCase() === 'STORE';
const groupBy = (list, key) => { const m = new Map(); for (const r of list) { const k = key(r); if (!m.has(k)) m.set(k, { key: k, items: [] }); m.get(k).items.push(r) } return [...m.values()] };
const errMsg = e => (e && e.message) || String(e);

const S = {
  tab: 'overview', data: null, names: {}, sel: new Set(), q: '',
  draft: [], store: false, custQ: '', cust: null, pq: '',
  wallets: null, wname: '', wq: '', paid: null, wtab: 'open', edit: null,
  mmode: 'items', medit: null, mq: '', contacts: null, ccount: 0,
};
let started = false, root = null;

/* ---------- server ---------- */
async function api(fn, ...args) {
  const sb = window.mh?.sb; if (!sb) throw new Error('Please sign in.');
  const { data } = await sb.auth.getSession();
  const token = data?.session?.access_token; if (!token) throw new Error('Please sign in again.');
  let r;
  try { r = await fetch(OD_URL, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ph_token: token, fn, args }) }) }
  catch { throw new Error('No internet connection. Try again.') }
  const b = await r.json().catch(() => { throw new Error('The server did not answer. Try again.') });
  if (b && b.ok) return b.result;
  const m = String(b?.error || 'Something went wrong.');
  if (/LOGIN_/.test(m)) throw new Error('Your login has expired. Log out and sign in again.');
  throw new Error(m);
}
const custName = p => S.names[d10(p)]?.name || '';
function setOrders(o) {
  for (const k of ['toOrder', 'pending', 'received']) if (o[k]) S.data[k] = o[k];
  if (o.names) Object.assign(S.names, o.names);
  saveCache();
}
/* The last lists are kept on this device so Orders opens instantly; fresh data replaces them a moment later.
   They are removed when the worker logs out. */
const CKEY = 'mango-orders-cache';
function saveCache() {
  try { if (S.data && window.mh?.me) localStorage.setItem(CKEY, JSON.stringify({ who: window.mh.me.name, at: Date.now(), data: S.data, names: S.names, wallets: S.wallets })) } catch { }
}
function readCache() {
  try { const c = JSON.parse(localStorage.getItem(CKEY) || 'null'); if (c && c.who === window.mh?.me?.name && Date.now() - c.at < 7 * 864e5) return c } catch { }
  return null;
}
function clearCache() { try { localStorage.removeItem(CKEY) } catch { } }

/* ---------- toast ---------- */
function toast(msg, bad) {
  let t = $('odToast'); if (!t) { t = document.createElement('div'); t.id = 'odToast'; document.body.appendChild(t) }
  t.textContent = msg; t.className = 'od-toast' + (bad ? ' err' : ''); t.hidden = false;
  clearTimeout(toast.t); toast.t = setTimeout(() => { t.hidden = true }, bad ? 5000 : 2600);
}
const fail = e => { toast(errMsg(e), true); $('odMain')?.classList.remove('busy') };

/* ---------- start ---------- */
function shell() {
  root.innerHTML = `
  <div class="od-top"><h2>Orders</h2><span class="heb">חתן · בר מצוה</span><span class="who">Signed in as <b>${esc(window.mh?.me?.name || '')}</b></span></div>
  <nav class="od-tabs" id="odTabs">
    <button class="od-tab" data-t="overview">Overview</button>
    <button class="od-tab" data-t="new">New order</button>
    <button class="od-tab" data-t="toorder">To order <span class="od-n" id="nTo">0</span></button>
    <button class="od-tab" data-t="pending">Pending <span class="od-n" id="nPe">0</span></button>
    <button class="od-tab" data-t="callback">Call back <span class="od-n" id="nCb">0</span></button>
    <button class="od-tab" data-t="wallet">Wallets</button>
    <button class="od-tab" data-t="manage">Manage</button>
    <button class="od-refresh" id="odRefresh" type="button">↻ Refresh</button>
  </nav>
  <div class="od-main" id="odMain"><div class="od-empty">Loading orders…</div></div>
  <div class="od-bar" id="odBar" hidden><div class="in"><span class="info" id="odSel"></span><span id="odActs" style="display:flex;gap:8px;flex-wrap:wrap"></span></div></div>`;
  $('odTabs').addEventListener('click', e => {
    const b = e.target.closest('[data-t]'); if (!b || !S.data) return;
    S.tab = b.dataset.t; S.sel.clear(); S.q = ''; S.edit = null;
    history.replaceState(null, '', '#orders/' + S.tab); render(); scrollTo(0, 0);
  });
  $('odRefresh').addEventListener('click', refresh);
}
let loading = null;
/** Gets fresh lists from the server (only one request at a time). */
function loadDesk() {
  if (!loading) loading = api('getDesk').then(d => {
    const first = !S.data;
    S.data = d; S.names = Object.assign(S.names || {}, d.names || {}); loadMaps(d.mapsKey); saveCache();
    if (root && !root.hidden && started) { if (first || !['new', 'wallet', 'manage'].includes(S.tab) && !S.sel.size && !S.edit) render(); else updateCounts() }
    return d;
  }).finally(() => { loading = null });
  return loading;
}
async function boot() {
  if (!started) { started = true; shell() }
  const want = location.hash.split('/')[1]; if (want) S.tab = want;
  if (!S.data) { const c = readCache(); if (c) { S.data = c.data; S.names = c.names || {}; if (S.wallets === null && c.wallets) S.wallets = c.wallets } }
  if (S.data) { render(); if (!loading && Date.now() - (boot.at || 0) > 20000) { boot.at = Date.now(); loadDesk().catch(() => { }) } return }
  try { boot.at = Date.now(); await loadDesk() }
  catch (e) { $('odMain').innerHTML = `<div class="od-empty"><h3>Could not load the orders</h3><p>${esc(errMsg(e))}</p></div>` }
}
/** Start loading as soon as someone signs in, so Orders is ready before it is opened. */
function preload() {
  if (!window.mh?.me) return;
  const c = readCache(); if (c && !S.data) { S.data = c.data; S.names = c.names || {}; if (c.wallets) S.wallets = c.wallets }
  boot.at = Date.now(); loadDesk().catch(() => { });
}
async function refresh() {
  if (!S.data) return boot();
  try { setOrders(await api('getOrdersNamed')); S.sel.clear(); if (S.tab === 'wallet') rWallet.reload = true; render(); toast('Up to date') } catch (e) { fail(e) }
}
async function act(fn, refs, okMsg, extra = []) {
  $('odMain').classList.add('busy');
  try { setOrders(await api(fn, refs, ...extra)); S.sel.clear(); $('odMain').classList.remove('busy'); render(); toast(okMsg) } catch (e) { fail(e) }
}
// Keep every screen in the store current (every 2 minutes, unless someone is in the middle of something).
setInterval(() => {
  if (!S.data || root?.hidden || S.sel.size || S.edit || ['new', 'wallet', 'manage'].includes(S.tab)) return;
  api('getOrdersNamed').then(o => { setOrders(o); render() }).catch(() => { });
}, 120000);

/* ---------- render ---------- */
function updateCounts() {
  const d = S.data; if (!d || !$('nTo')) return;
  $('nTo').textContent = d.toOrder.length; $('nPe').textContent = d.pending.length;
  $('nCb').textContent = groupBy(d.received, r => d10(r.phone) || '—').length;
}
function render() {
  updateCounts();
  for (const b of root.querySelectorAll('.od-tab')) b.classList.toggle('on', b.dataset.t === S.tab);
  ({ overview: rOverview, new: rNew, toorder: () => rQueue('toorder'), pending: () => rQueue('pending'), callback: rCallback, wallet: rWallet, manage: rManage }[S.tab] || rOverview)();
  updateBar();
}
const prio = n => n >= 5 ? '<span class="pill hi">High</span>' : n >= 3 ? '<span class="pill mid">Medium</span>' : '<span class="pill">Normal</span>';
const head = (eye, title, sub) => `<div class="od-head"><div><div class="od-eye">${eye}</div><h3>${title}</h3>${sub ? `<p class="od-sub">${sub}</p>` : ''}</div></div>`;

/** Every item one customer (or the store) is waiting for: to order, ordered, and arrived. */
function custDetail(key) {
  const d = S.data, mine = r => key === 'STORE' ? isStore(r) : !isStore(r) && d10(r.phone) === key;
  const rows = [
    ...d.toOrder.filter(mine).map(r => ({ r, st: 'Needs order', tone: 'mid', age: days(r.date) })),
    ...d.pending.filter(mine).map(r => ({ r, st: 'Ordered', tone: 'ok', age: days(r.date) })),
    ...d.received.filter(mine).map(r => ({ r, st: 'Arrived · call customer', tone: 'hi', age: days(r.received || r.date) })),
  ];
  const info = S.names[key];
  return `<tr class="od-cdet"><td colspan="4"><div class="od-cbox">
    ${key !== 'STORE' && info?.address ? `<div class="od-cadr">📍 ${esc(info.address)}</div>` : ''}
    ${rows.map(({ r, st, tone, age }) => `<div class="od-ci"><div style="min-width:0"><div class="t"><span class="od-id">${esc(r.id)}</span> · ${esc(r.desc)}</div>
      <div class="m"><span>${esc(vname(r.vendor))}</span><span>Qty <b>${esc(r.qty || 1)}</b></span>${r.size ? `<span>Size <b>${esc(r.size)}</b></span>` : ''}${r.notes ? `<span>Note <b>${esc(r.notes)}</b></span>` : ''}<span>by ${esc(r.worker)}</span>${!isStore(r) && r.paid === false ? '<span class="pill hi">NOT PAID</span>' : ''}</div></div>
      <div class="od-cr"><span class="pill ${tone}">${st}</span><span class="od-age${age >= 3 ? ' old' : ''}">${ageTxt(age)}</span></div></div>`).join('')}
  </div></td></tr>`;
}
function rOverview() {
  const d = S.data, all = d.toOrder.concat(d.pending);
  const oldest = all.reduce((m, r) => Math.max(m, days(r.date)), 0);
  const urgent = all.filter(r => days(r.date) >= 3).length;
  const vendors = groupBy(d.toOrder, r => r.vendor || '—').map(g => ({ ...g, max: g.items.reduce((m, r) => Math.max(m, days(r.date)), 0) })).sort((a, b) => b.max - a.max || b.items.length - a.items.length);
  const toSet = new Set(d.toOrder);
  const cust = groupBy(all, r => isStore(r) ? 'STORE' : (d10(r.phone) || '—')).map(g => ({ ...g, max: g.items.reduce((m, r) => Math.max(m, days(r.date)), 0), stage: g.items.some(r => toSet.has(r)) ? 'Needs order' : 'Ordered' })).sort((a, b) => b.max - a.max);
  const cb = groupBy(d.received, r => d10(r.phone)).length;
  $('odMain').innerHTML = head(new Date().toLocaleDateString(undefined, { weekday: 'long', month: 'long', day: 'numeric' }), 'Where every order stands') +
    `<div class="od-stats">
      <button class="od-stat" data-go="toorder"><span class="od-eye">To order</span><b>${d.toOrder.length}</b><small>lines to send to vendors</small></button>
      <button class="od-stat" data-go="pending"><span class="od-eye">Pending</span><b>${d.pending.length}</b><small>ordered, not arrived</small></button>
      <button class="od-stat" data-go="callback"><span class="od-eye">Call back</span><b>${cb}</b><small>customers with items in</small></button>
      <button class="od-stat" data-go="toorder"><span class="od-eye">Oldest open</span><b class="${oldest >= 3 ? 'bad' : ''}">${oldest}<small style="font-size:15px"> days</small></b><small>${urgent} line${urgent === 1 ? '' : 's'} waiting 3+ days</small></button>
    </div>
    <div class="od-cols">
      <section class="od-panel"><h4>Vendors to call <span class="od-n">${vendors.length}</span></h4>${vendors.length ? `<table class="od-tbl"><thead><tr><th>Vendor</th><th class="r">Lines</th><th class="r">Oldest</th><th>Priority</th></tr></thead><tbody>${vendors.map(g => `<tr><td>${esc(vname(g.key))}</td><td class="r">${g.items.length}</td><td class="r">${ageTxt(g.max)}</td><td>${prio(g.max)}</td></tr>`).join('')}</tbody></table>` : '<div class="od-empty">Nothing waiting to be ordered.</div>'}</section>
      <section class="od-panel"><h4>Customers waiting <span class="od-n">${cust.length}</span></h4>${cust.length ? `<table class="od-tbl"><thead><tr><th>Customer</th><th class="r">Items</th><th>Stage</th><th class="r">Waiting</th></tr></thead><tbody>${cust.map(g => `<tr class="od-crow${S.openCust === g.key ? ' open' : ''}" data-c="${esc(g.key)}" tabindex="0" title="Show this customer's orders"><td><span class="od-car">${S.openCust === g.key ? '▾' : '▸'}</span>${g.key === 'STORE' ? '🏪 Store stock' : `${esc(custName(g.key) || 'Unknown')}<br><span class="od-ph">${esc(fmtPhone(g.key))}</span>`}</td><td class="r">${g.items.length}</td><td><span class="pill ${g.stage === 'Ordered' ? 'ok' : 'mid'}">${g.stage}</span></td><td class="r">${ageTxt(g.max)}</td></tr>${S.openCust === g.key ? custDetail(g.key) : ''}`).join('')}</tbody></table>` : '<div class="od-empty">No customers are waiting.</div>'}</section>
    </div>`;
  for (const b of $('odMain').querySelectorAll('[data-go]')) b.onclick = () => { S.tab = b.dataset.go; history.replaceState(null, '', '#orders/' + S.tab); render() };
  for (const r of $('odMain').querySelectorAll('.od-crow')) {
    const go = () => { S.openCust = S.openCust === r.dataset.c ? null : r.dataset.c; rOverview() };
    r.onclick = go; r.onkeydown = e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go() } };
  }
}

/* ---------- customer picker (New order + Wallets) ---------- */
let cTimer = 0, cSeq = 0;
function custFieldHtml() {
  return `<div class="od-field"><label for="odCust">Customer phone or name</label><input type="search" id="odCust" placeholder="845 555 1234 or last name" value="${esc(S.custQ)}" autocomplete="off"></div><div id="odCustInfo"></div>`;
}
function bindCust() {
  const i = $('odCust'); if (!i) return;
  i.addEventListener('input', () => { S.custQ = i.value; clearTimeout(cTimer); cTimer = setTimeout(drawCust, 220) });
  drawCust();
}
async function drawCust() {
  const box = $('odCustInfo'); if (!box) return;
  const q = S.custQ.trim(), dg = d10(q), my = ++cSeq;
  if (!q) { box.innerHTML = ''; S.cust = null; return }
  if (q.replace(/\D/g, '').length === 10 || (dg.length === 10 && !/[a-z]/i.test(q))) {
    if (S.cust && S.cust.phone === dg) { drawCustCard(); return }
    box.innerHTML = '<p class="od-note">Looking up…</p>';
    let info = null; try { info = await api('contactInfo', dg) } catch { }
    if (my !== cSeq) return;
    S.cust = newCust(dg, info); drawCustCard(); return;
  }
  S.cust = null;
  if (q.replace(/\D/g, '').length < 3 && q.replace(/[^a-z]/gi, '').length < 2) { box.innerHTML = '<p class="od-note">Keep typing…</p>'; return }
  let hits = [];
  try { hits = await api('searchContacts', q, 12) } catch (e) { if (my === cSeq) box.innerHTML = `<p class="od-note">${esc(errMsg(e))}</p>`; return }
  if (my !== cSeq) return;
  box.innerHTML = hits.length ? `<p class="od-note" style="margin-top:0">Tap the customer:</p><div class="od-sugg">${hits.map(c => { const p = c[1] || c[2]; return `<button type="button" class="od-hit" data-p="${esc(p)}"><span class="hn">${esc(c[0] || 'No name on file')}</span><span class="hr"><span class="ic">📞</span><b>${esc(fmtPhone(p))}</b></span><span class="hr"><span class="ic">📍</span>${c[4] ? esc(c[4]) : '<i>No address on file</i>'}</span></button>` }).join('')}</div>` : '<p class="od-note">No match. Type the full 10-digit number.</p>';
  for (const b of box.querySelectorAll('[data-p]')) b.onclick = () => { S.custQ = b.dataset.p; $('odCust').value = fmtPhone(b.dataset.p); drawCust() };
}
function newCust(p, e) {
  e = e || {};
  return { phone: p, fileName: e.name || '', fileEmail: e.email || '', fileAddr: e.address || '', name: '', email: '', address: '', apt: '', editAddr: !e.address, verified: false, mapUrl: '', addrErr: '' };
}
function drawCustCard() {
  const c = S.cust, box = $('odCustInfo'); if (!c || !box) return;
  const known = c.fileName || c.fileEmail || c.fileAddr;
  box.innerHTML = `<div class="od-cust">
    <div class="top"><span class="od-eye">Customer</span>${known ? '<span class="pill ok">✓ Found in contacts</span>' : '<span class="pill mid">New customer</span>'}</div>
    ${c.fileName ? `<div class="nm">${esc(c.fileName)}</div>` : `<div class="od-field"><label for="odCname">Customer name <span class="opt">(optional)</span></label><input type="text" id="odCname" placeholder="Last name, first name" value="${esc(c.name)}"></div>`}
    <div class="row"><span class="ic">📞</span><span class="lb">Phone</span><span class="v">${esc(fmtPhone(c.phone))}</span></div>
    ${!c.editAddr ? `<div class="row"><span class="ic">📍</span><span class="lb">Address</span><span class="v">${esc(c.fileAddr)}</span><button class="od-btn ghost sm" type="button" id="odChAddr">Change</button></div>` : ''}
    ${c.fileEmail ? `<div class="row"><span class="ic">✉️</span><span class="lb">Email</span><span class="v">${esc(c.fileEmail)}</span></div>` : `<div class="od-field" style="margin-top:10px"><label for="odCemail">Email <span class="opt">(optional)</span></label><input type="email" id="odCemail" placeholder="name@example.com" value="${esc(c.email)}"></div>`}
    ${!c.editAddr ? ''
      : `<div class="od-field"><label for="odAddr">Delivery address <span class="req">REQUIRED</span></label><div class="od-ac"><input type="text" id="odAddr" autocomplete="off" spellcheck="false" placeholder="Start typing, e.g. 16 Bu…" value="${esc(c.address)}"><div class="od-acl" id="odAcl" hidden></div></div><div class="od-addr" id="odAddrState"></div></div>
         <div class="od-field"><label for="odApt">Apt / Unit <span class="opt">(optional)</span></label><input type="text" id="odApt" placeholder="Unit 201" value="${esc(c.apt)}"></div>
         ${c.fileAddr ? '<button class="od-btn ghost sm" type="button" id="odKeepAddr">Keep the address on file</button>' : ''}`}
  </div>`;
  const on = (id, f) => { const el = $(id); if (el) f(el) };
  on('odCname', el => el.oninput = () => { c.name = el.value });
  on('odCemail', el => el.oninput = () => { c.email = el.value });
  on('odChAddr', el => el.onclick = () => { c.editAddr = true; c.address = ''; c.verified = false; c.addrErr = ''; drawCustCard(); $('odAddr').focus() });
  on('odKeepAddr', el => el.onclick = () => { c.editAddr = false; drawCustCard() });
  on('odApt', el => el.oninput = () => { c.apt = el.value });
  on('odAddr', el => { el.oninput = onAddrInput; el.onkeydown = onAddrKey; el.onblur = () => setTimeout(hideAc, 150); drawAddrState() });
}
const fullAddr = c => { const a = c.address.trim(), u = c.apt.trim(); if (!u) return a; const k = a.indexOf(','); return k > 0 ? a.slice(0, k) + ', ' + u + a.slice(k) : a + ', ' + u };
/** Checks the customer card before saving. Returns an error message, or '' when it is fine. */
function custProblem() {
  const c = S.cust;
  if (!c || c.phone.length !== 10) return "Enter the customer's 10-digit phone number.";
  if (c.editAddr) {
    if (!c.address.trim()) { $('odAddr')?.focus(); return 'Enter a delivery address.' }
    if (!MAPS.off && !c.verified) { $('odAddr')?.focus(); return c.addrErr || 'Pick the delivery address from the Google list to confirm it.' }
  }
  const em = c.fileEmail ? '' : c.email.trim();
  if (em && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(em)) return 'That email address does not look right.';
  return '';
}

/* ---------- Google Maps address lookup (Places API New), same as the old page ---------- */
const MAPS = { ready: false, off: false, token: null, items: [], idx: -1, center: { lat: 41.1396, lng: -74.0293 } };
function loadMaps(key) {
  if (!key) { MAPS.off = true; return }
  if (window.google?.maps?.importLibrary) { google.maps.importLibrary('places').then(() => { MAPS.ready = true }); return }
  window.__odMapsReady = () => google.maps.importLibrary('places').then(() => { MAPS.ready = true; drawAddrState() }).catch(() => { MAPS.off = true; drawAddrState() });
  window.gm_authFailure = () => { MAPS.ready = false; MAPS.off = true; drawAddrState(); toast('Google Maps refused the key on this website. The address can still be typed in full.', true) };
  const s = document.createElement('script');
  s.src = 'https://maps.googleapis.com/maps/api/js?key=' + encodeURIComponent(key) + '&loading=async&callback=__odMapsReady&v=weekly';
  s.async = true; s.onerror = () => { MAPS.off = true; drawAddrState() };
  document.head.appendChild(s);
}
function drawAddrState() {
  const el = $('odAddrState'), c = S.cust; if (!el || !c) return;
  if (c.verified) el.innerHTML = '<span class="ok">✓ Verified by Google Maps</span>' + (c.mapUrl ? ` · <a href="${esc(c.mapUrl)}" target="_blank" rel="noopener">View on map</a>` : '');
  else if (c.addrErr) el.innerHTML = `<span class="warn">${esc(c.addrErr)}</span>`;
  else if (MAPS.off) el.innerHTML = '<span>Address lookup is off. Type the full address with the house number.</span>';
  else if (!MAPS.ready) el.innerHTML = '<span>Loading address lookup…</span>';
  else if (c.address.trim()) el.innerHTML = '<span class="warn">Pick the address from the list to confirm it is real.</span>';
  else el.innerHTML = '<span>Type the house number and street. Suggestions come from Google Maps.</span>';
}
let aTimer = 0;
function onAddrInput(e) {
  const c = S.cust; c.address = e.target.value; c.verified = false; c.mapUrl = ''; c.addrErr = ''; drawAddrState();
  clearTimeout(aTimer); const v = c.address.trim();
  if (!MAPS.ready || v.length < 2) { hideAc(); return }
  aTimer = setTimeout(() => fetchSugg(v), 180);
}
function fetchSugg(v) {
  const P = google.maps.places; if (!MAPS.token) MAPS.token = new P.AutocompleteSessionToken();
  P.AutocompleteSuggestion.fetchAutocompleteSuggestions({ input: v, sessionToken: MAPS.token, locationBias: { center: MAPS.center, radius: 12000 }, origin: MAPS.center, region: 'us' }).then(r => {
    if (!S.cust || S.cust.address.trim() !== v) return;
    MAPS.items = (r.suggestions || []).filter(s => s.placePrediction).sort((x, y) => (x.placePrediction.distanceMeters ?? 1e9) - (y.placePrediction.distanceMeters ?? 1e9)).slice(0, 6);
    MAPS.idx = -1; renderAc();
  }).catch(e => console.warn(e));
}
function hl(t) {
  if (!t) return ''; const s = t.text || ''; let out = '', p = 0;
  for (const x of (t.matches || []).slice().sort((a, b) => a.startOffset - b.startOffset)) { out += esc(s.slice(p, x.startOffset)) + '<b>' + esc(s.slice(x.startOffset, x.endOffset)) + '</b>'; p = x.endOffset }
  return out + esc(s.slice(p));
}
function renderAc() {
  const l = $('odAcl'); if (!l) return;
  l.innerHTML = (MAPS.items.length ? MAPS.items.map((s, i) => { const p = s.placePrediction; return `<div class="od-aci${i === MAPS.idx ? ' on' : ''}" data-i="${i}"><span>📍</span><span><span>${hl(p.mainText)}</span><small>${esc(p.secondaryText ? p.secondaryText.text : '')}</small></span></div>` }).join('') : '<div class="od-aci">No matching address. Check the spelling.</div>') + '<div class="od-acf">powered by Google</div>';
  l.hidden = false;
  for (const d of l.querySelectorAll('[data-i]')) d.onmousedown = ev => { ev.preventDefault(); pickSugg(+d.dataset.i) };
}
function hideAc() { const l = $('odAcl'); if (l) l.hidden = true }
function onAddrKey(e) {
  const l = $('odAcl'); if (!l || l.hidden || !MAPS.items.length) return;
  if (e.key === 'ArrowDown') { MAPS.idx = (MAPS.idx + 1) % MAPS.items.length; renderAc(); e.preventDefault() }
  else if (e.key === 'ArrowUp') { MAPS.idx = (MAPS.idx - 1 + MAPS.items.length) % MAPS.items.length; renderAc(); e.preventDefault() }
  else if (e.key === 'Enter') { pickSugg(MAPS.idx < 0 ? 0 : MAPS.idx); e.preventDefault() }
  else if (e.key === 'Escape') hideAc();
}
function pickSugg(i) {
  const c = S.cust, s = MAPS.items[i]; if (!s || !c) return;
  hideAc(); const place = s.placePrediction.toPlace();
  place.fetchFields({ fields: ['formattedAddress', 'addressComponents', 'googleMapsURI'] }).then(() => {
    MAPS.token = null;
    const hasNum = (place.addressComponents || []).some(a => (a.types || []).includes('street_number'));
    c.address = String(place.formattedAddress || '').replace(/, (USA|United States)$/, '');
    const inp = $('odAddr'); if (inp) inp.value = c.address;
    if (!hasNum) { c.verified = false; c.addrErr = 'That is a street, not a full address. Add the house number and pick again.' }
    else { c.verified = true; c.addrErr = ''; c.mapUrl = place.googleMapsURI || '' }
    drawAddrState();
  }).catch(() => toast('Could not check that address. Try again.', true));
}

/* ---------- New order ---------- */
function rNew() {
  $('odMain').innerHTML = head('Special order', 'New order', 'Each line goes to the To order list with its vendor filled in.') +
    `<p class="od-note" dir="rtl" style="text-align:right;margin-bottom:12px">נאר אריינלייגען דא זאכן וואס א חתן אדער א בר מצוה דארף</p>
    <div class="od-two">
      <div class="od-card">
        ${S.store ? `<div class="od-field"><label>Order for</label><div class="od-store"><b style="font-size:18px">🏪 For the store (stock)</b><span class="od-note" style="margin:0">No customer, no delivery. Customer orders come first.</span><div><button class="od-btn ghost sm" id="odStoreOff" type="button">Customer order instead</button></div></div></div>`
      : `<div class="od-row" style="align-items:flex-end"><div style="flex:1">${custFieldHtml().replace('<div id="odCustInfo"></div>', '')}</div><button class="od-btn ghost" id="odStoreOn" type="button" style="margin-bottom:12px" title="Order for the store, no phone needed">🏪 For the store</button></div><div id="odCustInfo"></div>
        <div class="od-field" style="margin-top:14px"><label>Payment <span class="req">REQUIRED</span></label>
          <div class="od-pay"><button type="button" data-pay="1" class="${S.paid === true ? 'on yes' : ''}">✓ Paid</button><button type="button" data-pay="0" class="${S.paid === false ? 'on no' : ''}">Not paid</button></div>
          <span class="od-note" style="margin:4px 0 0">Not paid: when it arrives the customer gets a call to pay and is connected to the store — no delivery call.</span></div>`}
        <div class="od-field" style="margin-top:16px"><label for="odPq">Find product (item # or description)</label><input type="search" id="odPq" placeholder="e.g. ILMIO, briefs, gartel" value="${esc(S.pq)}" autocomplete="off"></div>
        <div class="od-results" id="odResults"></div>
      </div>
      <div class="od-card"><h4>Order lines <span class="od-n" id="odDc">0</span><button class="od-btn ghost sm" id="odClear" type="button" style="margin-left:auto">Clear</button></h4>
        <div class="od-draft" id="odDraft"></div>
        <div style="display:flex;justify-content:flex-end;margin-top:14px"><button class="od-btn" id="odSubmit" type="button">Add to To order</button></div>
      </div>
    </div>`;
  if (S.store) $('odStoreOff').onclick = () => { S.store = false; rNew() };
  else {
    $('odStoreOn').onclick = () => { S.store = true; S.custQ = ''; S.cust = null; rNew() }; bindCust();
    for (const b of $('odMain').querySelectorAll('[data-pay]')) b.onclick = () => {
      S.paid = b.dataset.pay === '1';
      for (const x of $('odMain').querySelectorAll('[data-pay]')) x.className = x === b ? (S.paid ? 'on yes' : 'on no') : '';
    };
  }
  $('odPq').addEventListener('input', e => { S.pq = e.target.value; drawResults() });
  $('odClear').onclick = () => { S.draft = []; drawDraft() };
  $('odSubmit').onclick = submitOrder;
  drawResults(); drawDraft();
}
function drawResults() {
  const q = S.pq.trim().toLowerCase(), r = $('odResults'), P = S.data.products;
  if (!q) { r.innerHTML = `<p class="od-note">Type to search ${P.length.toLocaleString()} products.</p>`; return }
  const words = q.split(/\s+/);
  const hits = P.filter(p => { const h = (p[0] + ' ' + p[1] + ' ' + p[2]).toLowerCase(); return words.every(w => h.includes(w)) })
    .sort((a, b) => (a[0].toLowerCase().startsWith(q) ? 0 : 1) - (b[0].toLowerCase().startsWith(q) ? 0 : 1));
  r.innerHTML = hits.length ? hits.slice(0, 60).map(p => `<button type="button" class="od-prod" data-i="${P.indexOf(p)}"><span><span class="od-id">${esc(p[0])}</span> · ${esc(p[1])}<small>${esc(vname(p[2]))}</small></span><span class="add">+ Add</span></button>`).join('') : `<p class="od-note">No product matches “${esc(S.pq)}”.</p>`;
  for (const b of r.querySelectorAll('.od-prod')) b.onclick = () => { const p = P[b.dataset.i]; S.draft.push({ id: p[0], desc: p[1], vendor: p[2], qty: 1, size: '', notes: '' }); drawDraft(); toast(p[0] + ' added') };
}
function drawDraft() {
  const d = $('odDraft'); $('odDc').textContent = S.draft.length;
  if (!S.draft.length) { d.innerHTML = '<div class="od-empty">Search a product and press + Add.</div>'; return }
  d.innerHTML = S.draft.map((l, i) => `<div class="od-dl"><div class="nm"><span class="od-id">${esc(l.id)}</span> ${esc(l.desc)}<small>${esc(vname(l.vendor))}</small></div>
    <input type="number" min="1" data-i="${i}" data-k="qty" value="${esc(l.qty)}" aria-label="Quantity">
    <input type="text" data-i="${i}" data-k="size" value="${esc(l.size)}" placeholder="Size" aria-label="Size">
    <input type="text" data-i="${i}" data-k="notes" value="${esc(l.notes)}" placeholder="Notes" aria-label="Notes">
    <button class="od-x" type="button" data-rm="${i}" aria-label="Remove">×</button></div>`).join('');
  for (const inp of d.querySelectorAll('input')) inp.oninput = () => { S.draft[inp.dataset.i][inp.dataset.k] = inp.value };
  for (const b of d.querySelectorAll('[data-rm]')) b.onclick = () => { S.draft.splice(+b.dataset.rm, 1); drawDraft() };
}
async function submitOrder() {
  if (!S.draft.length) return toast('Add at least one item first.', true);
  const btn = $('odSubmit');
  if (S.store) {
    const n = S.draft.length; btn.disabled = true;
    try { setOrders(await api('placeOrder', { worker: window.mh?.me?.name || '', phone: 'STORE', forStore: true, lines: S.draft, customer: null })); S.draft = []; S.pq = ''; S.store = false; render(); toast(`${n} store line${n > 1 ? 's' : ''} added to To order`) }
    catch (e) { btn.disabled = false; fail(e) }
    return;
  }
  const bad = custProblem(); if (bad) return toast(bad, true);
  if (typeof S.paid !== 'boolean') return toast('Choose Paid or Not paid.', true);
  const c = S.cust, em = c.fileEmail ? '' : c.email.trim();
  const cust = { name: c.fileName ? '' : c.name.trim(), email: em, address: c.editAddr ? fullAddr(c) : '' };
  const n = S.draft.length; btn.disabled = true;
  try {
    setOrders(await api('placeOrder', { worker: window.mh?.me?.name || '', phone: c.phone, lines: S.draft, customer: cust, paid: S.paid }));
    const e = S.names[c.phone] || (S.names[c.phone] = { name: '', email: '', address: '' });
    if (!e.name) e.name = cust.name || c.fileName; if (!e.email) e.email = cust.email || c.fileEmail; if (cust.address || !e.address) e.address = cust.address || c.fileAddr;
    const wasPaid = S.paid; S.draft = []; S.custQ = ''; S.pq = ''; S.cust = null; S.paid = null; render(); toast(`${n} line${n > 1 ? 's' : ''} added to To order${wasPaid ? '' : ' (NOT PAID)'}`);
  } catch (e) { btn.disabled = false; fail(e) }
}

/* ---------- To order / Pending ---------- */
function rQueue(kind) {
  const list = kind === 'toorder' ? S.data.toOrder : S.data.pending;
  const q = S.q.toLowerCase();
  const shown = list.filter(r => !q || `${r.id} ${r.desc} ${r.vendor} ${r.phone} ${custName(r.phone)} ${r.worker}`.toLowerCase().includes(q));
  const groups = groupBy(shown, r => r.vendor || '—').sort((a, b) => a.key.localeCompare(b.key));
  $('odMain').innerHTML = head(kind === 'toorder' ? 'Step 1 · send to vendors' : 'Step 2 · waiting for delivery', kind === 'toorder' ? 'To order' : 'Pending orders',
    kind === 'toorder' ? 'Select the lines you ordered, then mark them ordered.' : 'Select what arrived and mark it received. It moves to Call back.') +
    `<div class="od-field" style="max-width:520px"><input type="search" id="odQf" placeholder="Filter by item, vendor, customer or phone" value="${esc(S.q)}"></div>` +
    (groups.length ? groups.map(g => {
      g.items.sort((a, b) => isStore(a) - isStore(b)); // customer orders first, store stock last
      const all = g.items.every(r => S.sel.has(r.row));
      return `<section class="od-grp"><div class="od-gh"><h4>${esc(vname(g.key))} <span class="od-n">${g.items.length}</span></h4><button class="od-btn ghost sm" type="button" data-all="${esc(g.key)}">${all ? 'Clear' : 'Select all'}</button></div>${g.items.map(r => S.edit === r.row ? editHtml(r) : lineHtml(r)).join('')}</section>`;
    }).join('') : `<div class="od-panel"><div class="od-empty">${list.length ? 'No lines match the filter.' : kind === 'toorder' ? 'Nothing to order. New orders appear here.' : 'Nothing pending. Lines you mark ordered appear here.'}</div></div>`);
  $('odQf').addEventListener('input', e => { S.q = e.target.value; const p = e.target.selectionStart; rQueue(kind); const f = $('odQf'); f.focus(); f.setSelectionRange(p, p) });
  if (S.edit) $('odMain').insertAdjacentHTML('beforeend', `<datalist id="odPids">${S.data.products.slice(0, 3000).map(p => `<option value="${esc(p[0])}">${esc(p[1])}</option>`).join('')}</datalist><datalist id="odVlist2">${vendorList().map(v => `<option value="${esc(vname(v))}">`).join('')}</datalist>`);
  for (const b of $('odMain').querySelectorAll('[data-edit]')) b.onclick = e => { e.preventDefault(); e.stopPropagation(); S.edit = b.dataset.edit; rQueue(kind) };
  bindEdit(kind);
  for (const cb of $('odMain').querySelectorAll('.od-line input')) cb.onchange = () => { const row = cb.closest('.od-line').dataset.row; cb.checked ? S.sel.add(row) : S.sel.delete(row); cb.closest('.od-line').classList.toggle('sel', cb.checked); updateBar() };
  for (const b of $('odMain').querySelectorAll('[data-all]')) b.onclick = () => {
    const items = shown.filter(r => (r.vendor || '—') === b.dataset.all), all = items.every(r => S.sel.has(r.row));
    for (const r of items) all ? S.sel.delete(r.row) : S.sel.add(r.row); rQueue(kind); updateBar();
  };
}
function lineHtml(r) {
  const n = days(r.date), name = custName(r.phone), on = S.sel.has(r.row);
  return `<label class="od-line${on ? ' sel' : ''}${isStore(r) ? ' store' : ''}" data-row="${esc(r.row)}"><input type="checkbox" ${on ? 'checked' : ''}>
    <div style="min-width:0"><div class="t"><span class="od-id">${esc(r.id)}</span> · ${esc(r.desc)}</div><div class="m">
      <span>Qty <b>${esc(r.qty || 1)}</b></span>${r.size ? `<span>Size <b>${esc(r.size)}</b></span>` : ''}${r.notes ? `<span>Note <b>${esc(r.notes)}</b></span>` : ''}
      ${isStore(r) ? '<span class="pill">🏪 Store stock</span>' : `<span>${esc(name || 'Customer')} <b>${esc(fmtPhone(r.phone))}</b></span>`}<span>by ${esc(r.worker)}</span>${!isStore(r) && r.paid === false ? '<span class="pill hi">NOT PAID</span>' : ''}</div></div>
    <div class="od-lr"><span class="od-age${n >= 3 ? ' old' : ''}">${ageTxt(n)}</span><button type="button" class="od-btn ghost sm" data-edit="${esc(r.row)}">Edit</button></div></label>`;
}
/** The edit form shown in place of a line. */
function editHtml(r) {
  const c = S.names[d10(r.phone)] || {};
  return `<div class="od-editl" data-erow="${esc(r.row)}">
    <div class="od-mform">
      <div class="od-field"><label>Item #</label><input type="text" data-f="item_id" list="odPids" value="${esc(r.id)}" autocomplete="off"></div>
      <div class="od-field"><label>Vendor</label><input type="text" data-f="vendor" list="odVlist2" value="${esc(vname(r.vendor).replace(/^—$/, ''))}" autocomplete="off"></div>
      <div class="od-field full"><label>Description</label><input type="text" data-f="description" value="${esc(r.desc)}" autocomplete="off"></div>
      <div class="od-field"><label>Qty</label><input type="number" min="1" data-f="qty" value="${esc(r.qty || 1)}"></div>
      <div class="od-field"><label>Size</label><input type="text" data-f="size" value="${esc(r.size)}"></div>
      <div class="od-field full"><label>Notes</label><input type="text" data-f="notes" value="${esc(r.notes)}"></div>
      ${isStore(r) ? '' : `<div class="od-field full"><label>Customer delivery address <span class="opt">— ${esc(custName(r.phone) || fmtPhone(r.phone))}</span></label><input type="text" data-f="address" value="${esc(c.address || '')}" placeholder="House number and street, town" autocomplete="off"></div>`}
      <div class="full od-row" style="justify-content:flex-end"><button type="button" class="od-btn ghost" data-ecancel="1">Cancel</button><button type="button" class="od-btn" data-esave="1">Save</button></div>
    </div></div>`;
}
function bindEdit(kind) {
  const box = $('odMain').querySelector('.od-editl'); if (!box) return;
  const list = kind === 'toorder' ? S.data.toOrder : S.data.pending;
  const r = list.find(x => x.row === box.dataset.erow); if (!r) { S.edit = null; return }
  const f = k => box.querySelector(`[data-f="${k}"]`);
  f('item_id').addEventListener('change', () => {
    const p = S.data.products.find(p => p[0].toLowerCase() === f('item_id').value.trim().toLowerCase());
    if (p) { f('item_id').value = p[0]; f('description').value = p[1]; f('vendor').value = vname(p[2]) }
  });
  box.querySelector('[data-ecancel]').onclick = () => { S.edit = null; rQueue(kind) };
  box.querySelector('[data-esave]').onclick = async () => {
    const btn = box.querySelector('[data-esave]');
    const vendorTyped = f('vendor').value.trim(), vendor = S.data.products.map(p => p[2]).find(v => vname(v) === vendorTyped) || vendorTyped;
    const patch = { item_id: f('item_id').value.trim(), description: f('description').value.trim(), vendor, qty: Number(f('qty').value), size: f('size').value.trim(), notes: f('notes').value.trim() };
    const addrIn = f('address'), oldAddr = (S.names[d10(r.phone)] || {}).address || '', newAddr = addrIn ? addrIn.value.trim() : '';
    if (addrIn && newAddr !== oldAddr && newAddr && !/^\s*\d/.test(newAddr)) return toast('The address must start with the house number.', true);
    btn.disabled = true;
    try {
      setOrders(await api('editLine', { row: r.row, id: r.id }, patch));
      if (addrIn && newAddr && newAddr !== oldAddr) {
        const info = await api('setAddress', r.phone, newAddr);
        const e = S.names[d10(r.phone)] || (S.names[d10(r.phone)] = { name: '', email: '', address: '' });
        e.address = (info && info.address) || newAddr; saveCache();
      }
      S.edit = null; rQueue(kind); toast('Saved');
    } catch (e) { btn.disabled = false; fail(e) }
  };
}
const selected = list => list.filter(r => S.sel.has(r.row)).map(r => ({ row: r.row, id: r.id, date: r.date }));
function armBtn(b, label, run) {
  b.onclick = () => {
    if (b.classList.contains('armed')) { clearTimeout(b.t); run(); return }
    b.classList.add('armed'); b.textContent = 'Tap again to remove';
    b.t = setTimeout(() => { b.classList.remove('armed'); b.textContent = label }, 4000);
  };
}
function updateBar() {
  const bar = $('odBar'), n = S.sel.size;
  if (!n || (S.tab !== 'toorder' && S.tab !== 'pending') || root.hidden) { bar.hidden = true; return }
  bar.hidden = false; $('odSel').textContent = `${n} line${n > 1 ? 's' : ''} selected`;
  if (S.tab === 'toorder') {
    $('odActs').innerHTML = '<button class="od-btn ghost" id="odDesel" type="button">Clear</button><button class="od-btn danger" id="odRm" type="button">Remove</button><button class="od-btn ghost" id="odPaid" type="button">Paid ✓</button><button class="od-btn ghost" id="odUnpaid" type="button">Not paid</button><button class="od-btn" id="odGo" type="button">Mark ordered</button>';
    $('odGo').onclick = () => act('markOrdered', selected(S.data.toOrder), `${n} moved to Pending`);
    armBtn($('odRm'), 'Remove', () => act('removeLines', selected(S.data.toOrder), `${n} removed`, ['to_order']));
  } else {
    $('odActs').innerHTML = '<button class="od-btn ghost" id="odDesel" type="button">Clear</button><button class="od-btn danger" id="odRm" type="button">Remove</button><button class="od-btn ghost" id="odBack" type="button">Back to To order</button><button class="od-btn ghost" id="odPaid" type="button">Paid ✓</button><button class="od-btn ghost" id="odUnpaid" type="button">Not paid</button><button class="od-btn ok" id="odGo" type="button">Mark received</button>';
    armBtn($('odRm'), 'Remove', () => act('removeLines', selected(S.data.pending), `${n} removed`, ['pending']));
    $('odGo').onclick = () => act('markReceived', selected(S.data.pending), `${n} received, ready to call`);
    $('odBack').onclick = () => act('backToOrder', selected(S.data.pending), `${n} moved back to To order`);
  }
  const list = S.tab === 'toorder' ? S.data.toOrder : S.data.pending;
  $('odPaid').onclick = () => act('markPaid', selected(list), `${n} marked paid`, [true]);
  $('odUnpaid').onclick = () => act('markPaid', selected(list), `${n} marked NOT paid`, [false]);
  $('odDesel').onclick = () => { S.sel.clear(); render() };
}

/* ---------- Call back ---------- */
function rCallback() {
  const groups = groupBy(S.data.received, r => d10(r.phone) || '—').map(g => ({ ...g, max: g.items.reduce((m, r) => Math.max(m, days(r.received || r.date)), 0) })).sort((a, b) => b.max - a.max);
  $('odMain').innerHTML = head('Step 3 · items arrived', 'Customers to call back', 'After you call, press Called. It is saved as a completed callback.') +
    (groups.length ? `<div class="od-cbs">${groups.map((g, i) => `<article class="od-cb"><div><div>${g.max >= 3 ? `<span class="pill hi">${ageTxt(g.max)} since arrival</span>` : `<span class="pill">In ${ageTxt(g.max)}</span>`}</div>
      <h4>${esc(custName(g.key) || 'Unknown customer')}</h4><div class="phone">${esc(fmtPhone(g.key))}</div></div>
      ${g.items.some(r => r.paid === false) ? '<div><span class="pill hi">NOT PAID – collect payment</span></div>' : ''}
      <ul>${g.items.map(r => `<li><span class="od-id">${esc(r.id)}</span> ${esc(r.desc)}${r.size ? ' · ' + esc(r.size) : ''}${r.paid === false ? ' <b style="color:#b3261e">(not paid)</b>' : ''}</li>`).join('')}</ul>
      <div class="row"><button class="od-btn ghost" type="button" data-copy="${esc(g.key)}">Copy number</button><button class="od-btn ok" type="button" data-called="${i}">Called ✓</button></div></article>`).join('')}</div>`
      : '<div class="od-panel"><div class="od-empty">No one to call. Received items show up here.</div></div>');
  for (const b of $('odMain').querySelectorAll('[data-copy]')) b.onclick = () => { const t = b.dataset.copy; navigator.clipboard?.writeText(t).then(() => toast('Copied ' + fmtPhone(t)), () => toast(fmtPhone(t))) };
  for (const b of $('odMain').querySelectorAll('[data-called]')) b.onclick = () => {
    const g = groups[+b.dataset.called];
    act('markCalled', g.items.map(r => ({ row: r.row, id: r.id, date: r.date })), 'Saved call to ' + (custName(g.key) || fmtPhone(g.key)), [window.mh?.me?.name || '', custName(g.key), g.key]);
  };
}

/* ---------- Wallets ---------- */
const HEB_ROWS = [['ק', 'ר', 'א', 'ט', 'ו', 'ן', 'ם', 'פ'], ['ש', 'ד', 'ג', 'כ', 'ע', 'י', 'ח', 'ל', 'ך', 'ף'], ['ז', 'ס', 'ב', 'ה', 'נ', 'מ', 'צ', 'ת', 'ץ']];
// A regular (English) keyboard types Hebrew in the name box, standard Israeli layout.
const HEB_MAP = { e: 'ק', r: 'ר', t: 'א', y: 'ט', u: 'ו', i: 'ן', o: 'ם', p: 'פ', a: 'ש', s: 'ד', d: 'ג', f: 'כ', g: 'ע', h: 'י', j: 'ח', k: 'ל', l: 'ך', ';': 'ף', z: 'ז', x: 'ס', c: 'ב', v: 'ה', b: 'נ', n: 'מ', m: 'צ', ',': 'ת', '.': 'ץ', "'": '״', w: '׳' };
function rWallet() {
  if (rWallet.reload) { rWallet.reload = false; loadWallets() }
  const all = S.wallets || [], q = S.wq.toLowerCase();
  const delivered = all.filter(w => w.delivered), open = all.filter(w => !w.delivered);
  const list = S.wtab === 'done' ? delivered : open;
  const shown = list.filter(w => !q || `${w.name} ${w.customer} ${w.phone} ${w.address}`.toLowerCase().includes(q));
  const waiting = open.filter(w => !w.checked).length;
  $('odMain').innerHTML = head('Embroidered wallets', 'Wallet orders', "The name goes to the wallet maker's sheet. When the maker ticks it ready, it goes out for delivery by itself.") +
    `<div class="od-two">
      <div class="od-card"><h4>New wallet</h4>
        ${custFieldHtml()}
        <div class="od-field" style="margin-top:14px"><label for="odWname">Name to embroider <span class="req">REQUIRED</span></label>
          <input type="text" id="odWname" class="od-wname" dir="auto" placeholder="e.g. שמואל שמעלקי גאלדקלאנג" value="${esc(S.wname)}" inputmode="none" autocomplete="off"></div>
        <div class="od-kb" id="odKb" dir="rtl">${HEB_ROWS.map(r => `<div class="r">${r.map(k => `<button type="button" class="od-k" data-k="${k}">${k}</button>`).join('')}</div>`).join('')}
          <div class="r"><button type="button" class="od-k" data-k="״">״</button><button type="button" class="od-k" data-k="׳">׳</button><button type="button" class="od-k" data-k="-">-</button><button type="button" class="od-k space" data-k=" ">רווח · Space</button><button type="button" class="od-k wide" data-act="back">⌫</button><button type="button" class="od-k wide" data-act="clear">Clear</button></div></div>
        <p class="od-note">Only this name is shown to the wallet maker. Phone and address stay private.</p>
        <div style="display:flex;justify-content:flex-end;margin-top:10px"><button class="od-btn" id="odWsubmit" type="button">Add wallet</button></div>
      </div>
      <div class="od-card"><h4>Wallets <span class="pill mid">${waiting} with the maker</span></h4>
        <div class="od-seg"><button type="button" data-wt="open" class="${S.wtab !== 'done' ? 'on' : ''}">Open <span class="od-n">${open.length}</span></button><button type="button" data-wt="done" class="${S.wtab === 'done' ? 'on' : ''}">✓ Delivered <span class="od-n">${delivered.length}</span></button></div>
        <div class="od-field"><input type="search" id="odWq" placeholder="Search name, customer, phone" value="${esc(S.wq)}"></div>
        ${S.wallets === null ? '<div class="od-empty">Checking the wallet maker’s sheet…</div>' : shown.length ? `<div class="od-wl">${shown.map(w => {
          const tone = w.delivered ? 'ok' : w.status === 'Sent to delivery' ? 'ok' : w.status === 'Send failed' ? 'hi' : 'mid';
          const label = w.delivered ? 'Delivered ' + String(w.deliveredAt || '').slice(0, 10) : w.status === 'Sent to delivery' ? 'Ready · sent to delivery' : w.status === 'Send failed' ? 'Ready · delivery failed' : 'With the maker';
          return `<div class="od-w"><div style="min-width:0"><div class="wn" dir="auto">${esc(w.name)}</div><div class="m"><span>${esc(w.customer || 'Customer')} <b>${esc(fmtPhone(w.phone))}</b></span><span>${esc(w.address)}</span><span>Added ${esc(w.date)}${w.worker ? ' by ' + esc(w.worker) : ''}</span></div></div><div class="wr"><span class="pill ${tone}">${label}</span>${w.logRow && !w.delivered ? `<button class="od-btn danger sm" type="button" data-wdel="${esc(w.logRow)}" data-sent="${w.status === 'Sent to delivery' ? 1 : 0}">Delete</button>` : ''}</div></div>`;
        }).join('')}</div>` : `<div class="od-empty">${list.length ? 'No wallets match.' : S.wtab === 'done' ? 'No delivered wallets yet.' : 'No open wallets. Delivered ones are under ✓ Delivered.'}</div>`}
      </div>
    </div>
    <div class="od-card" style="margin-top:18px"><h4>📞 Phone call to the wallet maker</h4>
      <p class="od-note" style="margin-top:-6px">When a new wallet is added, the Mango delivery phone number calls these numbers and reads the name. Up to 3 numbers.</p>
      <div id="odWcall"><p class="od-note">Loading…</p></div>
    </div>`;
  drawWalletCall();
  for (const b of $('odMain').querySelectorAll('[data-wt]')) b.onclick = () => { S.wtab = b.dataset.wt; rWallet() };
  for (const b of $('odMain').querySelectorAll('[data-wdel]')) b.onclick = () => {
    if (!b.classList.contains('armed')) { b.classList.add('armed'); b.textContent = b.dataset.sent === '1' ? 'Already sent to delivery. Delete anyway?' : 'Tap again to delete'; b.t = setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Delete' }, 5000); return }
    clearTimeout(b.t); b.disabled = true; b.textContent = 'Deleting…';
    api('deleteWallet', b.dataset.wdel).then(w => { S.wallets = w || []; saveCache(); rWallet(); toast("Wallet deleted and taken off the maker's sheet") }).catch(e => { fail(e); b.disabled = false; b.classList.remove('armed'); b.textContent = 'Delete' });
  };
  bindCust();
  $('odWname').addEventListener('input', e => { S.wname = e.target.value });
  $('odWq').addEventListener('input', e => { S.wq = e.target.value; const p = e.target.selectionStart; rWallet(); const f = $('odWq'); f.focus(); f.setSelectionRange(p, p) });
  $('odWsubmit').onclick = submitWallet;
  bindHebKeyboard();
  if ((S.wallets === null || !rWallet.fresh) && !rWallet.loading) loadWallets();
}
function loadWallets() {
  rWallet.loading = true;
  api('getWallets').then(w => { S.wallets = w || []; rWallet.fresh = true; rWallet.loading = false; saveCache(); if (S.tab === 'wallet' && !document.activeElement?.closest?.('#odMain input')) rWallet() })
    .catch(e => { rWallet.loading = false; if (S.wallets === null) S.wallets = []; fail(e); if (S.tab === 'wallet') rWallet() });
}
let wcall = null;
async function drawWalletCall() {
  const box = $('odWcall'); if (!box) return;
  if (!wcall) { try { wcall = await api('getWalletCall') } catch (e) { box.innerHTML = `<p class="od-note">${esc(errMsg(e))}</p>`; return } }
  if (!$('odWcall')) return;
  const p = wcall.phones || [];
  box.innerHTML = `<div class="od-wc">
    ${[0, 1, 2].map(k => `<div class="od-field"><label for="odWp${k}">Phone ${k + 1}${k ? ' <span class="opt">(optional)</span>' : ''}</label><input type="tel" id="odWp${k}" placeholder="845 555 1234" value="${esc(p[k] ? fmtPhone(p[k]) : '')}"></div>`).join('')}
    <div class="full">
      <label class="od-chk"><input type="checkbox" id="odWon" ${wcall.on !== false ? 'checked' : ''}> Call when a new wallet is added</label>
      <div class="od-field"><label for="odWmsg">What the call says <span class="opt">— write {name} where the wallet name should be read</span></label>
        <textarea id="odWmsg" class="od-ta" rows="3" maxlength="600">${esc(wcall.newMsg || '')}</textarea></div>
      <div class="od-row"><button class="od-btn ghost sm" type="button" id="odWtest">▶ Test this call</button></div>
    </div>
    <div class="full od-rem">
      <label class="od-chk"><input type="checkbox" id="odWremOn" ${wcall.remindOn ? 'checked' : ''}> Remind the wallet maker if a wallet is not ready after
        <input type="number" id="odWdays" min="1" max="60" value="${esc(wcall.remindDays || 7)}" class="od-days"> days</label>
      <div class="od-field"><label for="odWrem">What the reminder says <span class="opt">— {name} = the wallet name, {days} = how many days ago it was ordered</span></label>
        <textarea id="odWrem" class="od-ta" rows="3" maxlength="600">${esc(wcall.remindMsg || '')}</textarea></div>
      <p class="od-note">Reminders are called once a day at about 10 AM, Sunday to Friday (never on Shabbos), until the maker ticks the wallet ready.</p>
      <div class="od-row"><button class="od-btn ghost sm" type="button" id="odWtest2">▶ Test the reminder</button></div>
    </div>
    <div class="full od-row"><button class="od-btn" type="button" id="odWsave">Save</button></div>
  </div>`;
  const read = () => ({ phones: [0, 1, 2].map(k => $('odWp' + k).value).filter(v => v.trim()), on: $('odWon').checked, newMsg: $('odWmsg').value, remindOn: $('odWremOn').checked, remindDays: Number($('odWdays').value), remindMsg: $('odWrem').value });
  $('odWsave').onclick = () => busy($('odWsave'), api('saveWalletCall', read())).then(r => { wcall = r; drawWalletCall(); toast(r.phones.length ? 'Saved. New wallets will call ' + r.phones.map(fmtPhone).join(', ') : 'Saved. No phone call will be made.') }, () => { });
  const test = (btn, kind) => busy(btn, api('saveWalletCall', read()).then(r => { wcall = r; return api('testWalletCall', S.wname || '', kind) })).then(r => toast(`Saved, and calling ${r.called} phone${r.called === 1 ? '' : 's'} now`), () => { });
  $('odWtest').onclick = () => test($('odWtest'), 'new');
  $('odWtest2').onclick = () => test($('odWtest2'), 'remind');
}
function bindHebKeyboard() {
  const inp = $('odWname'), kb = $('odKb'); if (!inp || !kb) return;
  const put = txt => { const s = inp.selectionStart ?? inp.value.length, e = inp.selectionEnd ?? s; inp.value = inp.value.slice(0, s) + txt + inp.value.slice(e); const p = s + txt.length; inp.setSelectionRange(p, p); S.wname = inp.value };
  kb.addEventListener('mousedown', e => e.preventDefault()); // keep the cursor in the box
  kb.addEventListener('click', e => {
    const b = e.target.closest('.od-k'); if (!b) return;
    if (b.dataset.act === 'back') { const s = inp.selectionStart, en = inp.selectionEnd; if (s === en && s > 0) { inp.value = inp.value.slice(0, s - 1) + inp.value.slice(en); inp.setSelectionRange(s - 1, s - 1) } else if (s !== en) { inp.value = inp.value.slice(0, s) + inp.value.slice(en); inp.setSelectionRange(s, s) } S.wname = inp.value }
    else if (b.dataset.act === 'clear') { inp.value = ''; S.wname = '' }
    else put(b.dataset.k);
    inp.focus();
  });
  inp.addEventListener('keydown', e => { if (e.ctrlKey || e.metaKey || e.altKey) return; const h = HEB_MAP[e.key.toLowerCase()]; if (h) { e.preventDefault(); put(h) } });
}
async function submitWallet() {
  const bad = custProblem(); if (bad) return toast(bad === "Enter the customer's 10-digit phone number." ? 'Pick the customer (10-digit phone).' : bad, true);
  const nm = S.wname.trim(); if (!nm) { $('odWname').focus(); return toast('Type the name to embroider.', true) }
  const c = S.cust, addr = c.editAddr ? fullAddr(c) : c.fileAddr;
  const cust = { name: c.fileName || c.name.trim(), email: c.fileEmail || c.email.trim(), address: addr, saveName: c.fileName ? '' : c.name.trim(), saveEmail: c.fileEmail ? '' : c.email.trim(), saveAddress: c.editAddr ? addr : '' };
  const btn = $('odWsubmit'); btn.disabled = true;
  try {
    S.wallets = await api('addWallet', { worker: window.mh?.me?.name || '', phone: c.phone, customer: cust, embroidery: nm });
    S.custQ = ''; S.cust = null; S.wname = ''; render(); toast(`Wallet added — "${nm}" is on the maker's sheet`);
  } catch (e) { btn.disabled = false; fail(e) }
}

/* ---------- Manage: items and contacts ---------- */
function rManage() {
  const mode = S.mmode;
  $('odMain').innerHTML = head('Lists', 'Manage items and contacts', 'Add, change or remove the products and customers used on the order pages.') +
    `<div class="od-seg"><button type="button" data-m="items" class="${mode === 'items' ? 'on' : ''}">Items <span class="od-n">${S.data.products.length}</span></button><button type="button" data-m="contacts" class="${mode === 'contacts' ? 'on' : ''}">Contacts <span class="od-n">${S.ccount || '…'}</span></button><button type="button" data-m="unpaid" class="${mode === 'unpaid' ? 'on' : ''}">📞 Not-paid call</button></div><div id="odMbody"></div>`;
  for (const b of $('odMain').querySelectorAll('[data-m]')) b.onclick = () => { S.mmode = b.dataset.m; S.medit = null; S.mq = ''; S.contacts = null; rManage() };
  if (!S.ccount) api('contactCount').then(n => { S.ccount = n; if (S.tab === 'manage') { const el = $('odMain').querySelector('[data-m=contacts] .od-n'); if (el) el.textContent = n.toLocaleString() } }).catch(() => { });
  mode === 'items' ? mItems() : mode === 'unpaid' ? mUnpaid() : mContacts();
}
const vendorList = () => [...new Set(S.data.products.map(p => p[2]).filter(Boolean))].sort();
function searchBox(ph) { return `<div class="od-field"><input type="search" id="odMq" placeholder="${ph}" value="${esc(S.mq)}"></div>` }
function bindSearch(redraw, delay = 0) {
  const f = $('odMq'); let t = 0;
  f.addEventListener('input', () => { S.mq = f.value; clearTimeout(t); t = setTimeout(() => { const p = f.selectionStart; redraw(); const g = $('odMq'); if (g) { g.focus(); g.setSelectionRange(p, p) } }, delay) });
}
async function busy(btn, p) { btn.disabled = true; try { return await p } catch (e) { fail(e); throw e } finally { btn.disabled = false } }
function armOne(b, run) { b.onclick = () => { if (b.classList.contains('armed')) { clearTimeout(b.t); run(); return } b.classList.add('armed'); b.textContent = 'Sure?'; b.t = setTimeout(() => { b.classList.remove('armed'); b.textContent = 'Remove' }, 4000) } }

function mItems() {
  const e = S.medit || {}, q = S.mq.toLowerCase();
  const list = S.data.products.filter(p => !q || `${p[0]} ${p[1]} ${p[2]}`.toLowerCase().includes(q));
  const shown = list.slice(0, 300);
  $('odMbody').innerHTML = `<div class="od-two">
    <div class="od-card"><h4>${e.oldId ? 'Change item' : 'Add item'}</h4><div class="od-mform">
      <div class="od-field"><label for="odPid">Item #</label><input type="text" id="odPid" value="${esc(e.item_id || '')}" autocomplete="off"></div>
      <div class="od-field"><label for="odPven">Vendor</label><input type="text" id="odPven" list="odVlist" value="${esc(vname(e.vendor || '').replace(/^—$/, ''))}" autocomplete="off"><datalist id="odVlist">${vendorList().map(v => `<option value="${esc(vname(v))}">`).join('')}</datalist></div>
      <div class="od-field full"><label for="odPdesc">Description</label><input type="text" id="odPdesc" value="${esc(e.description || '')}" autocomplete="off"></div>
      <div class="full od-row" style="justify-content:flex-end">${e.oldId ? '<button class="od-btn ghost" id="odPcancel" type="button">Cancel</button>' : ''}<button class="od-btn" id="odPsave" type="button">${e.oldId ? 'Save changes' : 'Add item'}</button></div>
    </div></div>
    <div class="od-card"><h4>Items <span class="od-n">${list.length}</span></h4>${searchBox('Search item #, description or vendor')}
      ${shown.length ? `<div class="od-mlist">${shown.map((p, i) => `<div class="od-mrow"><div class="g"><div class="t"><span class="od-id">${esc(p[0])}</span> · ${esc(p[1])}</div><div class="m"><span>${esc(vname(p[2]))}</span></div></div><button class="od-btn ghost sm" type="button" data-pe="${i}">Edit</button><button class="od-btn danger sm" type="button" data-pd="${i}">Remove</button></div>`).join('')}</div>${list.length > shown.length ? '<p class="od-note">Showing the first 300. Search to find more.</p>' : ''}` : '<div class="od-empty">No items match.</div>'}
    </div></div>`;
  bindSearch(mItems);
  $('odPsave').onclick = () => {
    const p = { item_id: $('odPid').value.trim(), description: $('odPdesc').value.trim(), vendor: $('odPven').value.trim(), oldId: e.oldId || '' };
    if (!p.item_id) { $('odPid').focus(); return toast('Type the item #.', true) }
    if (!p.vendor) { $('odPven').focus(); return toast('Type the vendor.', true) }
    busy($('odPsave'), api('saveProduct', p)).then(r => { S.data.products = r.products; S.medit = null; rManage(); toast(e.oldId ? 'Item saved' : `Item ${p.item_id} added`) }, () => { });
  };
  if ($('odPcancel')) $('odPcancel').onclick = () => { S.medit = null; mItems() };
  for (const b of $('odMbody').querySelectorAll('[data-pe]')) b.onclick = () => { const p = shown[+b.dataset.pe]; S.medit = { oldId: p[0], item_id: p[0], description: p[1], vendor: p[2] }; mItems(); scrollTo(0, 0); $('odPdesc').focus() };
  for (const b of $('odMbody').querySelectorAll('[data-pd]')) armOne(b, () => { const p = shown[+b.dataset.pd]; busy(b, api('deleteProduct', p[0])).then(r => { S.data.products = r.products; rManage(); toast('Removed ' + p[0]) }, () => { }) });
}
let mSeq = 0;
async function mContacts() {
  const e = S.medit || {};
  $('odMbody').innerHTML = `<div class="od-two">
    <div class="od-card"><h4>${e.id ? 'Change contact' : 'Add contact'}</h4><div class="od-mform">
      <div class="od-field full"><label for="odCn">Name</label><input type="text" id="odCn" value="${esc(e.name || '')}" autocomplete="off"></div>
      <div class="od-field"><label for="odCp1">Phone</label><input type="tel" id="odCp1" value="${esc(e.p1 ? fmtPhone(e.p1) : '')}" autocomplete="off"></div>
      <div class="od-field"><label for="odCp2">Second phone</label><input type="tel" id="odCp2" value="${esc(e.p2 ? fmtPhone(e.p2) : '')}" autocomplete="off"></div>
      <div class="od-field full"><label for="odCem">Email</label><input type="email" id="odCem" value="${esc(e.email || '')}" autocomplete="off"></div>
      <div class="od-field full"><label for="odCad">Delivery address</label><input type="text" id="odCad" value="${esc(e.address || '')}" autocomplete="off"></div>
      <div class="full od-row" style="justify-content:flex-end">${e.id ? '<button class="od-btn ghost" id="odCcancel" type="button">Cancel</button>' : ''}<button class="od-btn" id="odCsave" type="button">${e.id ? 'Save changes' : 'Add contact'}</button></div>
    </div><p class="od-note">Contacts are shared with the delivery app.</p></div>
    <div class="od-card"><h4>Contacts</h4>${searchBox('Search name, phone, email or address')}<div id="odClist"><div class="od-empty">Loading…</div></div></div></div>`;
  bindSearch(drawContactList, 250);
  $('odCsave').onclick = () => {
    const c = { id: e.id || '', name: $('odCn').value.trim(), phone1: d10($('odCp1').value), phone2: d10($('odCp2').value), email: $('odCem').value.trim(), address: $('odCad').value.trim() };
    if (!c.name) { $('odCn').focus(); return toast('Type the name.', true) }
    if (c.phone1.length !== 10) { $('odCp1').focus(); return toast('Phone must be 10 digits.', true) }
    busy($('odCsave'), api('saveContact', c)).then(() => { S.medit = null; S.ccount = 0; rManage(); toast(e.id ? 'Contact saved' : c.name + ' added') }, () => { });
  };
  if ($('odCcancel')) $('odCcancel').onclick = () => { S.medit = null; mContacts() };
  drawContactList();
}
async function drawContactList() {
  const box = $('odClist'); if (!box) return;
  const my = ++mSeq; let list = [];
  try { list = await api('searchContacts', S.mq, 300) } catch (e) { if (my === mSeq) box.innerHTML = `<div class="od-empty">${esc(errMsg(e))}</div>`; return }
  if (my !== mSeq || !$('odClist')) return;
  box.innerHTML = list.length ? `<div class="od-mlist">${list.map((c, i) => `<div class="od-mrow"><div class="g"><div class="t">${esc(c[0] || 'No name')}</div><div class="m"><span>${esc(fmtPhone(c[1]))}</span>${c[2] ? `<span>${esc(fmtPhone(c[2]))}</span>` : ''}${c[3] ? `<span>${esc(c[3])}</span>` : ''}${c[4] ? `<span>${esc(c[4])}</span>` : ''}</div></div><button class="od-btn ghost sm" type="button" data-ce="${i}">Edit</button><button class="od-btn danger sm" type="button" data-cd="${i}">Remove</button></div>`).join('')}</div>${list.length >= 300 ? '<p class="od-note">Showing the first 300. Search to find more.</p>' : ''}` : '<div class="od-empty">No contacts match.</div>';
  for (const b of box.querySelectorAll('[data-ce]')) b.onclick = () => { const c = list[+b.dataset.ce]; S.medit = { id: c[5], name: c[0], p1: c[1], p2: c[2], email: c[3], address: c[4] }; mContacts(); scrollTo(0, 0); $('odCn').focus() };
  for (const b of box.querySelectorAll('[data-cd]')) armOne(b, () => { const c = list[+b.dataset.cd]; busy(b, api('deleteContact', c[5])).then(() => { S.ccount = 0; drawContactList(); toast('Removed ' + (c[0] || fmtPhone(c[1]))) }, () => { }) });
}

/* ---------- hook into the app's pages ---------- */
function show() {
  root = $('orders');
  if (!window.mh?.me) { if (S.data || started) { clearCache(); location.reload() } return }
  if (!root || root.hidden) { if ($('odBar')) $('odBar').hidden = true; return }
  boot();
}
addEventListener('mh-route', show);
addEventListener('mh-ready', () => { root = $('orders'); preload(); show() });
// Logging out (on this tab) removes the copy of the lists kept on this device.
document.addEventListener('click', e => { if (e.target.closest?.('#logout')) clearCache() }, true);
show();

/* ---------- Manage: the not-paid call ---------- */
async function mUnpaid() {
  const box = $('odMbody'); box.innerHTML = '<div class="od-empty">Loading…</div>';
  let c; try { c = await api('getUnpaidCall') } catch (e) { box.innerHTML = `<div class="od-empty">${esc(errMsg(e))}</div>`; return }
  if (S.mmode !== 'unpaid' || !$('odMbody')) return;
  box.innerHTML = `<div class="od-card" style="max-width:760px"><h4>📞 Call when a NOT PAID item arrives</h4>
    <p class="od-note" style="margin-top:-6px">When you press Mark received on a customer's item that is not paid, it still goes in as a delivery marked NOT PAID, the customer does not get the delivery call, and instead gets this call. Then the call connects them to the store.</p>
    <label class="od-chk"><input type="checkbox" id="odUon" ${c.on ? 'checked' : ''}> Make this call</label>
    <div class="od-field" style="max-width:320px"><label for="odUphone">Store phone to connect the customer to</label><input type="tel" id="odUphone" placeholder="845 555 1234" value="${esc(c.storePhone ? fmtPhone(c.storePhone) : '')}"></div>
    <div class="od-field"><label for="odUmsg">What the call says <span class="opt">— {items} = the items that arrived</span></label><textarea id="odUmsg" class="od-ta" rows="4" maxlength="600">${esc(c.msg)}</textarea></div>
    <div class="od-row" style="flex-wrap:wrap"><button class="od-btn" type="button" id="odUsave">Save</button>
      <input type="tel" id="odUtest" placeholder="Your phone for a test" style="max-width:220px"><button class="od-btn ghost" type="button" id="odUtestBtn">▶ Test call</button></div>
  </div>`;
  const read = () => ({ on: $('odUon').checked, storePhone: $('odUphone').value, msg: $('odUmsg').value });
  $('odUsave').onclick = () => busy($('odUsave'), api('saveUnpaidCall', read())).then(r => { toast(r.storePhone ? 'Saved. Customers will be connected to ' + fmtPhone(r.storePhone) : 'Saved. (No store phone — the call will not connect.)') }, () => { });
  $('odUtestBtn').onclick = () => busy($('odUtestBtn'), api('saveUnpaidCall', read()).then(() => api('testUnpaidCall', $('odUtest').value))).then(() => toast('Saved, and calling now'), () => { });
}
