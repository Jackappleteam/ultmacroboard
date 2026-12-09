/* Ult Macro Board — static Trello-style board for GitHub Pages */
(() => {
'use strict';

const CFG = Object.assign({ WORKER_URL: '', SESSION_DAYS: 14, POLL_MS: 5000 }, window.BOARD_CONFIG || {});
const API = CFG.WORKER_URL.replace(/\/$/, '');
const DAY = 864e5;
const PALETTE = ['#ef4444', '#f97316', '#eab308', '#22c55e', '#14b8a6', '#3b82f6', '#8b5cf6', '#ec4899', '#64748b'];
const $ = (s, e = document) => e.querySelector(s);
const $$ = (s, e = document) => [...e.querySelectorAll(s)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36).slice(-4) + Math.random().toString(36).slice(2, 7);

/* ───────── cookies ───────── */
function setCookie(n, v, days) {
  document.cookie = `${n}=${encodeURIComponent(v)};expires=${new Date(Date.now() + days * DAY).toUTCString()};path=/;SameSite=Lax`;
}
function getCookie(n) {
  const m = document.cookie.split('; ').find(r => r.startsWith(n + '='));
  return m ? decodeURIComponent(m.slice(n.length + 1)) : null;
}
function delCookie(n) { document.cookie = `${n}=;expires=Thu, 01 Jan 1970 00:00:00 GMT;path=/`; }

/* ───────── storage (Cloudflare Worker) ───────── */
function setDeep(o, path, val) {
  const p = path.split('/').filter(Boolean);
  let c = o;
  for (let i = 0; i < p.length - 1; i++) {
    if (typeof c[p[i]] !== 'object' || c[p[i]] === null) c[p[i]] = {};
    c = c[p[i]];
  }
  if (val === null) delete c[p[p.length - 1]]; else c[p[p.length - 1]] = val;
}
let TOKEN = null, ver = 0;
async function api(method, qs, body) {
  const r = await fetch(API + '/api/board' + qs, {
    method, cache: 'no-store',
    headers: { ...(TOKEN ? { Authorization: 'Bearer ' + TOKEN } : {}), ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (r.status === 401) { if (TOKEN) { delCookie('umb_session'); location.reload(); } throw new Error('sign in to edit'); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
const Store = {
  async load() { const r = await api('GET', '?v=' + ver); ver = r.v;
    if (r.me) { ME = r.me.id; ADMIN = !!r.me.admin; }
    else { if (TOKEN) { delCookie('umb_session'); TOKEN = null; } ME = null; ADMIN = false; }   // not (or no longer) a team member: read-only
    return r.same ? null : (r.data || {}); },
  async put(path, val) {
    await api(val === null ? 'DELETE' : 'PUT', '?path=' + encodeURIComponent(path), val === null ? undefined : val);
    ver = 0; // someone else may have written too – force a full refresh on the next poll
  },
  async replace(data) { await api('PUT', '', data); ver = 0; }
};

/* ───────── state ───────── */
let S = {};              // board state
let ME = null, ADMIN = false;   // my Discord id / admin flag (from the server)
let logOpen = false, logTimer = null, logF = { u: '', a: '', w: '', r: '', q: '' }, logS = { items: [], more: false, actors: [], total: 0, paged: false, loaded: false };
let teamOpen = false, descEdit = false, pending = 0, seq = 0, lastRaw = '', drag = null, reopen = null, openCardId = null, pollTimer = null;
const filters = { q: '', who: '', tag: '' };

const lists = () => Object.entries(S.lists || {}).map(([id, l]) => ({ id, ...l })).sort((a, b) => a.pos - b.pos);
const cardsOf = lid => Object.entries(S.cards || {}).filter(([, c]) => c.list === lid).map(([id, c]) => ({ id, ...c })).sort((a, b) => a.pos - b.pos);
const keys = o => Object.keys(o || {});
const safeColor = c => (/^#[0-9a-fA-F]{6}$/.test(c || '') ? c.toLowerCase() : '#64748b');
function normHex(v) {
  v = String(v || '').trim().replace(/^#?/, '#');
  if (/^#[0-9a-fA-F]{3}$/.test(v)) v = '#' + [...v.slice(1)].map(x => x + x).join('');
  return /^#[0-9a-fA-F]{6}$/.test(v) ? v.toLowerCase() : null;
}
const member = id => (S.users || {})[id];
const imgUrl = id => API + '/img/' + id;
const imagesOf = c => Object.entries(c.img || {}).map(([k, v]) => ({ k, ...v })).sort((a, b) => a.at - b.at);
const tag = id => (S.tags || {})[id];
// tags in their saved order (tags without a position keep their original order)
function sortedTags() {
  return Object.entries(S.tags || {}).map(([id, t], i) => ({ id, t, p: typeof t.pos === 'number' ? t.pos : (i + 1) * 1000 })).sort((a, b) => a.p - b.p);
}

function W(path, val) {
  if (!ME) { toast('Sign in with Discord to edit'); return; }
  setDeep(S, path, val);
  seq++; pending++; setSync();
  Store.put(path, val).then(() => { setSyncErr(false); }).catch(e => { console.error(e); setSyncErr(true); toast('Sync failed – check your connection'); })
    .finally(() => { pending--; setSync(); });
}
function setSync() { $('#syncState').textContent = pending ? 'Saving…' : 'Synced'; }
function setSyncErr(b) { const s = $('#syncState'); s.classList.toggle('err', b); if (b) s.textContent = 'Offline'; }

let toastT;
function toast(msg, ms = 2800) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, ms); }

/* ───────── session (everyone can view; team members sign in with Discord to edit) ───────── */
function parseJwtExp(tok) {
  try { return JSON.parse(atob(tok.split('.')[0].replace(/-/g, '+').replace(/_/g, '/'))).exp; } catch { return Date.now() + CFG.SESSION_DAYS * DAY; }
}
async function boot() {
  $('#signin').href = API + '/auth/discord/login?return=' + encodeURIComponent(location.origin + location.pathname);
  // returning from Discord: the Worker puts the result in the URL fragment
  const frag = new URLSearchParams(location.hash.slice(1));
  if (location.hash) history.replaceState(null, '', location.pathname + location.search);
  const fresh = frag.get('session');
  if (fresh) setCookie('umb_session', fresh, Math.max(0.01, (parseJwtExp(fresh) - Date.now()) / DAY));
  await enter(fresh || getCookie('umb_session'));
  if (frag.get('error')) toast(frag.get('error'), 9000);
}
// read-only mode for visitors who aren't signed in as a team member
function applyMode() {
  document.body.classList.toggle('ro', !ME);
}

let loaded = false;
async function enter(token) {
  TOKEN = token || null;
  try { S = (await Store.load()) || {}; loaded = true; setSyncErr(false); }
  catch (e) { console.error(e); S = {}; setSyncErr(true); }
  $('#app').hidden = false;
  applyMode();
  if (loaded && ME && (!S.meta || !S.meta.seeded)) seed();
  if (!loaded) setSyncErr(true); else setSync();
  refreshFilters(); render();
  clearInterval(pollTimer);
  pollTimer = setInterval(poll, CFG.POLL_MS);
  document.addEventListener('visibilitychange', () => { if (!document.hidden) poll(); });
}

function seed() {
  [['l_todo', 'To Do'], ['l_doing', 'In Progress'], ['l_review', 'Review'], ['l_done', 'Done']]
    .forEach(([id, t], i) => W('lists/' + id, { t, pos: (i + 1) * 1000 }));
  [['t_bug', 'Bug', '#ef4444'], ['t_feat', 'Feature', '#22c55e'], ['t_urgent', 'Urgent', '#f97316'], ['t_docs', 'Docs', '#3b82f6']]
    .forEach(([id, n, c]) => W('tags/' + id, { n, c }));
  W('meta/seeded', true);
}

async function poll() {
  if (pending || drag || document.hidden) return;
  const mySeq = seq;
  let d;
  try { d = await Store.load(); setSyncErr(false); } catch { setSyncErr(true); return; }
  if (d === null && loaded) return;                 // nothing changed on the server
  if (pending || seq !== mySeq || drag) { ver = 0; return; }
  // don't wipe something the user is typing
  const ae = document.activeElement;
  const typing = ae && ['INPUT', 'TEXTAREA'].includes(ae.tagName) && ae.id !== 'fSearch' && !(teamOpen && !ae.value && !$('#allowName').value);   // an empty box in the Team dialog doesn't block live updates
  if (typing) { ver = 0; return; }
  loaded = true;
  S = d || {};
  if (ME && (!S.meta || !S.meta.seeded)) seed();
  if (ME && !S.users?.[ME]) { delCookie('umb_session'); location.reload(); return; }
  applyMode(); refreshFilters(); render();
  if (openCardId) { if (S.cards && S.cards[openCardId]) renderCardModal(); else closeModal(); }
  else if (teamOpen) teamDialog();
}

/* ───────── helpers ───────── */
function avatar(id, big) {
  const m = member(id); if (!m) return '';
  return `<img class="av ${big === 'sm' ? 'sm' : big ? 'big' : ''}" src="${esc(m.av)}" alt="" title="${esc(m.n)}" loading="lazy" referrerpolicy="no-referrer">`;
}
function today() { const d = new Date(); return new Date(d.getFullYear(), d.getMonth(), d.getDate()); }
function dueInfo(due, doneAll) {
  if (!due) return null;
  const d = new Date(due + 'T00:00'); const diff = Math.round((d - today()) / DAY);
  const label = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
  let cls = '';
  if (doneAll) cls = 'done'; else if (diff < 0) cls = 'over'; else if (diff <= 2) cls = 'soon';
  return { label, cls };
}
function ago(ts) {
  const s = (Date.now() - ts) / 1000;
  if (s < 60) return 'just now'; if (s < 3600) return Math.floor(s / 60) + 'm ago';
  if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago';
}
function matches(c) {
  const q = filters.q.toLowerCase();
  if (q && !((c.t || '') + ' ' + (c.desc || '')).toLowerCase().includes(q)) return false;
  if (filters.tag && !(c.tags && c.tags[filters.tag])) return false;
  if (filters.who) {
    const w = filters.who === 'me' ? ME : filters.who;
    if (filters.who === 'none') { if (keys(c.as).length) return false; }
    else if (!(c.as && c.as[w])) return false;
  }
  return true;
}
function refreshFilters() {
  const who = $('#fWho'), tg = $('#fTag');
  who.innerHTML = '<option value="">Everyone</option>' + (ME ? '<option value="me">Assigned to me</option>' : '') + '<option value="none">Unassigned</option>' +
    Object.entries(S.users || {}).map(([id, m]) => `<option value="${id}">${esc(m.n)}</option>`).join('');
  tg.innerHTML = '<option value="">All tags</option>' + sortedTags().map(({ id, t }) => `<option value="${id}">${esc(t.n)}</option>`).join('');
  who.value = [...who.options].some(o => o.value === filters.who) ? filters.who : (filters.who = '');
  tg.value = [...tg.options].some(o => o.value === filters.tag) ? filters.tag : (filters.tag = '');
  $('#meBtn').innerHTML = ME && member(ME) ? avatar(ME) + esc(member(ME).n) : '';
}

/* ───────── board rendering ───────── */
function cardHtml(c) {
  const chips = sortedTags().map(x => x.id).filter(id => c.tags && c.tags[id]).map(id => `<span class="chip" style="background:${safeColor(tag(id).c)}">${esc(tag(id).n)}</span>`).join('');
  const cl = Object.values(c.cl || {}); const done = cl.filter(i => i.d).length;
  const di = dueInfo(c.due, cl.length && done === cl.length);
  const nCm = keys(c.cm).length;
  const badges = [
    c.priv ? `<span class="badge priv" title="Hidden from the public (team only)">${icon('eye-off', 12)}</span>` : '',
    di ? `<span class="badge ${di.cls}">${icon('clock', 12)} ${di.label}</span>` : '',
    c.desc ? `<span class="badge" title="Has description">${icon('align-left', 12)}</span>` : '',
    cl.length ? `<span class="badge ${done === cl.length ? 'done' : ''}">${icon('square-check-big', 12)} ${done}/${cl.length}</span>` : '',
    nCm ? `<span class="badge">${icon('message-square', 12)} ${nCm}</span>` : ''
  ].join('');
  const avs = keys(c.as).filter(member).map(id => avatar(id)).join('');
  return `<article class="card" draggable="${ME ? 'true' : 'false'}" data-card="${c.id}">
    ${chips ? `<div class="chips">${chips}</div>` : ''}
    <div class="ct">${esc(c.t)}</div>
    ${(badges || avs) ? `<div class="cm">${badges}<span class="avs">${avs}</span></div>` : ''}
  </article>`;
}

function render() {
  const board = $('#board');
  const scrollL = board.scrollLeft;
  const scrolls = {}; $$('.cards', board).forEach(e => scrolls[e.dataset.cards] = e.scrollTop);
  const ls = lists();
  board.innerHTML = ls.map(l => {
    const cs = cardsOf(l.id).filter(matches);
    return `<section class="list" data-list="${l.id}">
      <div class="lh" draggable="${ME ? 'true' : 'false'}" data-listdrag="${l.id}">
        <h3 data-act="rename-list" title="Click to rename">${esc(l.t)}</h3>
        <span class="count">${cs.length}</span>
        <button class="iconbtn" data-act="del-list" title="Delete list">${icon('trash-2', 15)}</button>
      </div>
      <div class="cards" data-cards="${l.id}">${cs.map(cardHtml).join('')}</div>
      <footer><button class="addcard" data-act="add-card">${icon('plus')} Add a card</button></footer>
    </section>`;
  }).join('') + `<button class="addlist" data-act="add-list">${icon('plus')} Add another list</button>`;
  board.scrollLeft = scrollL;
  $$('.cards', board).forEach(e => { if (scrolls[e.dataset.cards]) e.scrollTop = scrolls[e.dataset.cards]; });
  if (reopen) { const id = reopen; reopen = null; const sec = $(`.list[data-list="${id}"]`); if (sec) openComposer(sec); }
}

function openComposer(sec) {
  const f = $('footer', sec); const lid = sec.dataset.list;
  f.innerHTML = `<div class="composer"><textarea rows="2" placeholder="Card title… (Enter to add)"></textarea>
    <div class="row"><button class="btn primary sm" data-act="composer-add">Add card</button><button class="iconbtn" data-act="composer-cancel">${icon('x')}</button></div></div>`;
  const ta = $('textarea', f); ta.focus();
  const add = () => {
    const t = ta.value.trim(); if (!t) return;
    const last = cardsOf(lid).pop();
    W('cards/' + uid(), { t, list: lid, pos: (last ? last.pos : 0) + 1000, ts: Date.now(), by: ME });
    reopen = lid; render();
  };
  ta.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); add(); }
    if (e.key === 'Escape') render();
  });
  $('[data-act=composer-add]', f).onclick = add;
  $('[data-act=composer-cancel]', f).onclick = () => render();
}

/* board click delegation */
$('#board').addEventListener('click', e => {
  const act = e.target.closest('[data-act]');
  const sec = e.target.closest('.list');
  if (act) {
    const a = act.dataset.act;
    if (!ME) return;
    if (a === 'add-card') return openComposer(sec);
    if (a === 'rename-list') return renameList(sec, act);
    if (a === 'del-list') return delList(sec.dataset.list);
    if (a === 'add-list') return addListForm(act);
    return;
  }
  const card = e.target.closest('[data-card]');
  if (card) openCard(card.dataset.card);
});

function renameList(sec, h3) {
  const id = sec.dataset.list;
  const inp = document.createElement('input'); inp.value = S.lists[id].t;
  h3.replaceWith(inp); inp.focus(); inp.select();
  let done = false;
  const fin = save => { if (done) return; done = true; const v = inp.value.trim(); if (save && v && v !== S.lists[id].t) W(`lists/${id}/t`, v); render(); };
  inp.addEventListener('blur', () => fin(true));
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') fin(true); if (e.key === 'Escape') fin(false); });
}
function delList(id) {
  const n = cardsOf(id).length;
  if (!confirm(`Delete list "${S.lists[id].t}"${n ? ` and its ${n} card${n > 1 ? 's' : ''}` : ''}? This can't be undone.`)) return;
  cardsOf(id).forEach(c => W('cards/' + c.id, null));
  W('lists/' + id, null); render();
}
function addListForm(btn) {
  const f = document.createElement('div'); f.className = 'addlist-form';
  f.innerHTML = '<input placeholder="List title…"><div class="inline"><button class="btn primary sm">Add list</button><button class="iconbtn">' + icon('x') + '</button></div>';
  btn.replaceWith(f);
  const inp = $('input', f); inp.focus();
  const add = () => { const t = inp.value.trim(); if (!t) return; const last = lists().pop(); W('lists/' + uid(), { t, pos: (last ? last.pos : 0) + 1000 }); render(); };
  $('.primary', f).onclick = add; $('.iconbtn', f).onclick = () => render();
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') add(); if (e.key === 'Escape') render(); });
}

/* ───────── drag & drop ───────── */
const board = $('#board');
board.addEventListener('dragstart', e => {
  if (!ME) { e.preventDefault(); return; }
  const card = e.target.closest('[data-card]'), lh = e.target.closest('[data-listdrag]');
  if (card) { drag = { type: 'card', id: card.dataset.card }; card.classList.add('dragging'); }
  else if (lh) { drag = { type: 'list', id: lh.dataset.listdrag }; }
  else return;
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', drag.id);
});
board.addEventListener('dragend', () => { drag = null; clearDrop(); $$('.dragging').forEach(x => x.classList.remove('dragging')); });
function clearDrop() { $$('.dropline').forEach(x => x.remove()); $$('.drop-target').forEach(x => x.classList.remove('drop-target')); }
function cardInsertIndex(container, y) {
  const els = $$('[data-card]:not(.dragging)', container);
  for (let i = 0; i < els.length; i++) { const r = els[i].getBoundingClientRect(); if (y < r.top + r.height / 2) return { i, els }; }
  return { i: els.length, els };
}
board.addEventListener('dragover', e => {
  if (!drag) return;
  e.preventDefault();
  if (drag.type === 'card') {
    const cont = e.target.closest('.cards') || (e.target.closest('.list') && $('.cards', e.target.closest('.list')));
    if (!cont) return;
    clearDrop();
    const { i, els } = cardInsertIndex(cont, e.clientY);
    const line = document.createElement('div'); line.className = 'dropline';
    if (i < els.length) cont.insertBefore(line, els[i]); else cont.appendChild(line);
  } else {
    const sec = e.target.closest('.list');
    clearDrop(); if (sec && sec.dataset.list !== drag.id) sec.classList.add('drop-target');
  }
});
board.addEventListener('drop', e => {
  if (!drag) return; e.preventDefault();
  if (drag.type === 'card') {
    const cont = e.target.closest('.cards') || (e.target.closest('.list') && $('.cards', e.target.closest('.list')));
    if (cont) {
      const lid = cont.dataset.cards;
      const { i, els } = cardInsertIndex(cont, e.clientY);
      const ids = els.map(x => x.dataset.card);
      // neighbour positions among ALL cards in the target list (hidden ones by filters included)
      const all = cardsOf(lid).filter(c => c.id !== drag.id);
      const prevId = ids[i - 1], nextId = ids[i];
      const prev = all.find(c => c.id === prevId), next = all.find(c => c.id === nextId);
      let pos;
      if (prev && next) pos = (prev.pos + next.pos) / 2;
      else if (prev) pos = prev.pos + 1000;
      else if (next) pos = next.pos - 1000;
      else pos = 1000;
      const c = S.cards[drag.id];
      if (c.list !== lid) W(`cards/${drag.id}/list`, lid);
      W(`cards/${drag.id}/pos`, pos);
    }
  } else {
    const sec = e.target.closest('.list');
    if (sec && sec.dataset.list !== drag.id) {
      const ls = lists().filter(l => l.id !== drag.id);
      const idx = ls.findIndex(l => l.id === sec.dataset.list);
      const origIdx = lists().findIndex(l => l.id === drag.id);
      const targetIdx = lists().findIndex(l => l.id === sec.dataset.list);
      const before = targetIdx < origIdx;           // dropping onto a list to the left → go before it
      const t = ls[idx], n = ls[idx + (before ? -1 : 1)];
      let pos;
      if (before) pos = n ? (n.pos + t.pos) / 2 : t.pos - 1000;
      else pos = n ? (t.pos + n.pos) / 2 : t.pos + 1000;
      W(`lists/${drag.id}/pos`, pos);
    }
  }
  drag = null; clearDrop(); render();
});

/* ───────── themed colour picker ───────── */
let pickerEl = null, pickerOff = null;
function closePicker() { if (pickerEl) { pickerEl.remove(); pickerEl = null; } if (pickerOff) { pickerOff(); pickerOff = null; } }
function hexToHsv(hex) {
  const n = parseInt(safeColor(hex).slice(1), 16), r = (n >> 16) / 255, g = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const mx = Math.max(r, g, b), mn = Math.min(r, g, b), d = mx - mn;
  let h = 0;
  if (d) h = mx === r ? ((g - b) / d) % 6 : mx === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [(h * 60 + 360) % 360, mx ? d / mx : 0, mx];
}
function hsvToHex(h, s, v) {
  const f = n => { const k = (n + h / 60) % 6; return v - v * s * Math.max(0, Math.min(k, 4 - k, 1)); };
  return '#' + [f(5), f(3), f(1)].map(x => Math.round(x * 255).toString(16).padStart(2, '0')).join('');
}
function openPicker(anchor, startHex, onLive, onCommit) {
  closePicker();
  let [h, s, v] = hexToHsv(startHex);
  const el = pickerEl = document.createElement('div'); el.className = 'picker';
  el.innerHTML = `<div class="pk-sv"><i class="pk-dot"></i></div><div class="pk-hue"><i class="pk-hdot"></i></div>
    <div class="pk-row"><span class="pk-prev"></span><input class="pk-hex" maxlength="7" spellcheck="false"></div>
    <div class="pk-presets">${PALETTE.map(c => `<button type="button" data-c="${c}" style="background:${c}" title="${c}"></button>`).join('')}</div>`;
  document.body.appendChild(el);
  const r = anchor.getBoundingClientRect();
  el.style.left = Math.max(8, Math.min(r.left, innerWidth - el.offsetWidth - 8)) + 'px';
  el.style.top = (r.bottom + 6 + el.offsetHeight > innerHeight ? Math.max(8, r.top - el.offsetHeight - 6) : r.bottom + 6) + 'px';
  const sv = $('.pk-sv', el), hue = $('.pk-hue', el), hex = $('.pk-hex', el);
  const paint = (commit, skipHex) => {
    const c = hsvToHex(h, s, v);
    sv.style.backgroundColor = hsvToHex(h, 1, 1);
    $('.pk-dot', el).style.cssText = `left:${s * 100}%;top:${(1 - v) * 100}%;background:${c}`;
    $('.pk-hdot', el).style.left = (h / 360 * 100) + '%';
    $('.pk-prev', el).style.background = c;
    if (!skipHex) hex.value = c;
    onLive(c); if (commit) onCommit(c);
  };
  const drag = (box, fn) => box.addEventListener('pointerdown', e => {
    e.preventDefault(); box.setPointerCapture(e.pointerId);
    const move = ev => { const b = box.getBoundingClientRect(); fn(Math.min(1, Math.max(0, (ev.clientX - b.left) / b.width)), Math.min(1, Math.max(0, (ev.clientY - b.top) / b.height))); paint(false); };
    move(e);
    const up = () => { box.removeEventListener('pointermove', move); box.removeEventListener('pointerup', up); paint(true); };
    box.addEventListener('pointermove', move); box.addEventListener('pointerup', up);
  });
  drag(sv, (x, y) => { s = x; v = 1 - y; });
  drag(hue, x => { h = x * 359.99; });
  hex.addEventListener('keydown', e => { e.stopPropagation(); if (e.key === 'Enter') hex.blur(); if (e.key === 'Escape') closePicker(); });
  hex.addEventListener('change', () => { const n = normHex(hex.value); if (n) { [h, s, v] = hexToHsv(n); paint(true); } else hex.value = hsvToHex(h, s, v); });
  el.addEventListener('click', e => { const b = e.target.closest('[data-c]'); if (b) { [h, s, v] = hexToHsv(b.dataset.c); paint(true); } });
  const outside = e => { if (!el.contains(e.target) && !anchor.contains(e.target)) { e.stopPropagation(); e.preventDefault(); closePicker(); } };   // swallow the click so it doesn't also close the dialog
  const esc2 = e => { if (e.key === 'Escape') { e.stopPropagation(); closePicker(); } };
  document.addEventListener('mousedown', outside, true); document.addEventListener('keydown', esc2, true);
  pickerOff = () => { document.removeEventListener('mousedown', outside, true); document.removeEventListener('keydown', esc2, true); };
  paint(false);
}

/* ───────── modal helpers ───────── */
function showModal(inner, cls = '') {
  closePicker(); teamOpen = false; stopLogs();
  const m = $('#modal'); m.hidden = false;
  m.innerHTML = `<div class="mbg"><div class="mbox ${cls}">${inner}</div></div>`;
}
function closeModal() { closePicker(); teamOpen = false; stopLogs(); const m = $('#modal'); m.hidden = true; m.innerHTML = ''; openCardId = null; render(); }
$('#modal').addEventListener('mousedown', e => { if (e.target.classList.contains('mbg')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

/* ───────── card modal ───────── */
function openCard(id) { openCardId = id; descEdit = false; renderCardModal(); }
function renderCardModal(focusSel) {
  const id = openCardId, c = S.cards && S.cards[id]; if (!c) return closeModal();
  const keepScroll = $('.mbg') ? $('.mbg').scrollTop : 0;
  const cl = Object.entries(c.cl || {}).map(([k, v]) => ({ k, ...v })).sort((a, b) => a.o - b.o);
  const done = cl.filter(i => i.d).length;
  const ims = imagesOf(c);
  const cms = Object.entries(c.cm || {}).map(([k, v]) => ({ k, ...v })).sort((a, b) => b.at - a.at);
  showModal(`
    <div class="mhead"><input id="cTitle" value="${esc(c.t)}" maxlength="300"><button class="iconbtn" data-m="close" title="Close">${icon('x', 18)}</button></div>
    ${c.by && member(c.by) ? `<div class="cby big">Created by ${avatar(c.by, 'sm')}<b>${esc(member(c.by).n)}</b>${c.ts ? ' on ' + new Date(c.ts).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : ''}</div>` : ''}
    <div class="mgrid">
      <div>
        <div class="sec"><h4>Description</h4>${descEdit
          ? `<textarea id="cDesc" rows="7" placeholder="Add more details… Markdown supported">${esc(c.desc || '')}</textarea>
             <div class="mdhelp"><code># Heading</code> <code>**bold**</code> <code>*italic*</code> <code>~~strike~~</code> <code>\`code\`</code> <code>- list</code> <code>1. list</code> <code>- [ ] task</code> <code>&gt; quote</code> <code>[text](url)</code> <code>---</code> <code>\`\`\`block\`\`\`</code></div>
             <div class="inline" style="margin-top:6px"><button class="btn primary sm" data-m="desc-done">Done</button></div>`
          : (c.desc ? `<div class="md mdbox" data-m="desc-edit" title="Click to edit">${md(c.desc)}</div>`
                    : ME ? `<button class="mdempty" data-m="desc-edit">${icon('pencil', 14)} Add a more detailed description…</button>` : '<span class="hint">No description.</span>')}</div>
        ${ims.length || ME ? `<div class="sec"><h4>Images ${ims.length ? `(${ims.length})` : ''}</h4>
          ${ims.length ? `<div class="gal">${ims.map(i => `<div class="thumb"><img src="${esc(imgUrl(i.k))}" alt="" loading="lazy" draggable="false" data-m="view" data-k="${i.k}">${ME ? `<button class="iconbtn x" data-m="img-del" data-k="${i.k}" title="Remove image">${icon('x', 14)}</button>` : ''}</div>`).join('')}</div>` : ''}
          ${ME ? `<div class="inline" style="margin-top:6px"><label class="btn sm addimg">${icon('image-plus', 14)} Add image<input type="file" id="imgFile" accept="image/png,image/jpeg,image/webp,image/gif" multiple hidden></label><span class="hint">or paste / drop an image</span></div>` : ''}
        </div>` : ''}
        <div class="sec"><h4>Checklist ${cl.length ? `(${done}/${cl.length})` : ''}</h4>
          ${cl.length ? `<div class="bar"><i style="width:${Math.round(done / cl.length * 100)}%"></i></div>` : ''}
          ${cl.map(i => `<div class="cl ${i.d ? 'done' : ''}"><input type="checkbox" data-m="cl-toggle" data-k="${i.k}" ${i.d ? 'checked' : ''}><span>${esc(i.t)}</span><button class="iconbtn x" data-m="cl-del" data-k="${i.k}">${icon('x', 14)}</button></div>`).join('')}
          <div class="inline" style="margin-top:6px"><input id="clNew" placeholder="Add an item…"><button class="btn sm" data-m="cl-add">Add</button></div>
        </div>
        <div class="sec"><h4>Comments</h4>
          <div class="inline"><textarea id="cmNew" rows="2" placeholder="Write a comment… (Markdown supported)"></textarea><button class="btn primary sm" data-m="cm-add" style="align-self:flex-start">Post</button></div>
          ${cms.map(m => `<div class="cmt">${m.by && member(m.by) ? avatar(m.by, true) : '<span class="av big" style="background:#475569">?</span>'}
            <div class="body"><small><b>${esc(member(m.by) ? member(m.by).n : 'Someone')}</b> · ${ago(m.at)}${m.by === ME ? ` · <a href="#" data-m="cm-del" data-k="${m.k}" style="color:var(--muted)">delete</a>` : ''}</small><div class="md txt">${md(m.t)}</div></div></div>`).join('')}
        </div>
      </div>
      <div class="side">
        <div class="sec"><h4>List</h4><select id="cList">${lists().map(l => `<option value="${l.id}" ${l.id === c.list ? 'selected' : ''}>${esc(l.t)}</option>`).join('')}</select></div>
        <div class="sec"><h4>Assigned</h4><div class="toggles">${Object.entries(S.users || {}).map(([mid, m]) => `<button class="tog ${c.as && c.as[mid] ? 'on' : ''}" style="${c.as && c.as[mid] ? 'background:#5865f2' : ''}" data-m="as" data-k="${mid}">${avatar(mid)}${esc(m.n)}</button>`).join('') || '<span class="hint">No team members yet.</span>'}</div></div>
        <div class="sec"><h4>Tags</h4><div class="toggles">${sortedTags().map(({ id: tid, t }) => `<button class="tog ${c.tags && c.tags[tid] ? 'on' : ''}" style="${c.tags && c.tags[tid] ? `background:${safeColor(t.c)}` : `border-color:${safeColor(t.c)}`}" data-m="tag" data-k="${tid}">${esc(t.n)}</button>`).join('') || '<span class="hint">No tags yet — add them under “Tags”.</span>'}</div></div>
        ${ME ? `<div class="sec"><h4>Visibility</h4><button class="tog ${c.priv ? 'on' : ''}" style="${c.priv ? 'background:#b45309' : ''}" data-m="priv">${icon('eye-off', 14)} Team only</button><p class="hint" style="margin:6px 0 0">${c.priv ? 'Only signed-in team members can see this card.' : 'Visible to everyone. Turn on to hide it from the public.'}</p></div>` : ''}
        <div class="sec"><h4>Due date</h4><input type="date" id="cDue" value="${esc(c.due || '')}"></div>
        <button class="btn danger" data-m="del-card">${icon('trash-2')} Delete card</button>
      </div>
    </div>`);
  const mb = $('.mbg'); if (mb) mb.scrollTop = keepScroll;
  if (!ME) $$('#modal input, #modal textarea, #modal select').forEach(x => x.disabled = true);
  if (focusSel) { const f = $(focusSel); if (f) f.focus(); }
}

$('#modal').addEventListener('change', e => {
  const id = openCardId; if (!id || !S.cards[id]) return;
  if (e.target.id === 'cList') {
    const last = cardsOf(e.target.value).pop();
    W(`cards/${id}/list`, e.target.value); W(`cards/${id}/pos`, (last ? last.pos : 0) + 1000);
  }
  if (e.target.id === 'cDue') W(`cards/${id}/due`, e.target.value || null);
  if (e.target.id === 'cTitle') { const v = e.target.value.trim(); if (v) W(`cards/${id}/t`, v); else e.target.value = S.cards[id].t; }
  if (e.target.id === 'cDesc') W(`cards/${id}/desc`, e.target.value.trim() ? e.target.value : null);
  if (e.target.dataset.m === 'cl-toggle') W(`cards/${id}/cl/${e.target.dataset.k}/d`, e.target.checked);
  if (e.target.dataset.m === 'cl-toggle') renderCardModal();
  if (e.target.id === 'imgFile') { const fs = [...e.target.files]; e.target.value = ''; uploadImages(fs); }
});
$('#modal').addEventListener('click', e => {
  const b = e.target.closest('[data-m]'); if (!b) return;
  const id = openCardId, m = b.dataset.m, k = b.dataset.k;
  if (m === 'close') return closeModal();
  if (m === 'desc-edit') { if (!ME || e.target.closest('a')) return; descEdit = true; return renderCardModal('#cDesc'); }
  if (m === 'desc-done') { descEdit = false; return renderCardModal(); }
  if (!id || !S.cards || !S.cards[id]) return;
  const c = S.cards[id];
  if (m === 'priv') { W(`cards/${id}/priv`, c.priv ? null : true); return renderCardModal(); }
  if (m === 'view') return openLightbox(k);
  if (m === 'img-del') { W(`cards/${id}/img/${k}`, null); return renderCardModal(); }
  if (m === 'as') { W(`cards/${id}/as/${k}`, c.as && c.as[k] ? null : true); return renderCardModal(); }
  if (m === 'tag') { W(`cards/${id}/tags/${k}`, c.tags && c.tags[k] ? null : true); return renderCardModal(); }
  if (m === 'cl-del') { W(`cards/${id}/cl/${k}`, null); return renderCardModal(); }
  if (m === 'cl-add') return addChecklist();
  if (m === 'cm-add') return addComment();
  if (m === 'cm-del') { e.preventDefault(); W(`cards/${id}/cm/${k}`, null); return renderCardModal(); }
  if (m === 'del-card') { if (confirm('Delete this card? This can\'t be undone.')) { W('cards/' + id, null); closeModal(); } }
});
$('#modal').addEventListener('keydown', e => {
  if (e.target.id === 'clNew' && e.key === 'Enter') { e.preventDefault(); addChecklist(); }
  if (e.target.id === 'cmNew' && e.key === 'Enter' && (e.ctrlKey || e.metaKey)) { e.preventDefault(); addComment(); }
  if (e.target.id === 'cTitle' && e.key === 'Enter') e.target.blur();
});
function addChecklist() {
  const inp = $('#clNew'), t = inp.value.trim(); if (!t) return;
  const items = Object.values(S.cards[openCardId].cl || {});
  W(`cards/${openCardId}/cl/${uid()}`, { t, d: false, o: Date.now() + items.length });
  renderCardModal('#clNew');
}
function addComment() {
  const inp = $('#cmNew'), t = inp.value.trim(); if (!t) return;
  W(`cards/${openCardId}/cm/${uid()}`, { t, by: ME, at: Date.now() });
  renderCardModal();
}

/* ───────── images ───────── */
const MAX_IMG = 1500 * 1024, MAX_DIM = 1920, MAX_PER_CARD = 20;
async function shrink(file) {
  if (file.type === 'image/gif') { if (file.size > MAX_IMG) throw new Error('GIF is over 1.5 MB'); const bm = await createImageBitmap(file); return { blob: file, w: bm.width, h: bm.height }; }
  const bm = await createImageBitmap(file);
  let scale = Math.min(1, MAX_DIM / Math.max(bm.width, bm.height)), q = 0.88;
  for (let i = 0; i < 6; i++) {
    const w = Math.max(1, Math.round(bm.width * scale)), h = Math.max(1, Math.round(bm.height * scale));
    const cv = document.createElement('canvas'); cv.width = w; cv.height = h;
    const cx = cv.getContext('2d'); cx.drawImage(bm, 0, 0, w, h);
    let blob = await new Promise(r => cv.toBlob(r, 'image/webp', q));
    if (!blob || blob.type !== 'image/webp') blob = await new Promise(r => cv.toBlob(r, 'image/jpeg', q));   // browsers without WebP encoding
    if (blob && blob.size <= MAX_IMG) return { blob, w, h };
    scale *= 0.8; q = Math.max(0.6, q - 0.08);
  }
  throw new Error('Image is too large');
}
async function uploadImages(files) {
  const cid = openCardId; if (!ME || !cid || !S.cards || !S.cards[cid]) return;
  files = files.filter(f => /^image\/(png|jpe?g|webp|gif)$/.test(f.type));
  if (!files.length) return toast('Choose a PNG, JPG, WebP or GIF image');
  const room = MAX_PER_CARD - keys(S.cards[cid].img).length;
  if (room <= 0) return toast('This card already has ' + MAX_PER_CARD + ' images');
  if (files.length > room) { files = files.slice(0, room); toast('Only ' + room + ' more image' + (room > 1 ? 's' : '') + ' fit on this card'); }
  pending++; setSync(); toast('Uploading ' + files.length + ' image' + (files.length > 1 ? 's' : '') + '…', 20000);
  let ok = 0;
  try {
    for (const f of files) {
      try {
        const { blob, w, h } = await shrink(f);
        const r = await fetch(API + '/api/img', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN }, body: blob });
        if (r.status === 401) { delCookie('umb_session'); location.reload(); return; }
        if (!r.ok) throw new Error(r.status === 415 ? 'Unsupported image' : 'Upload failed (' + r.status + ')');
        const { id } = await r.json();
        if (!S.cards[cid]) return;
        W(`cards/${cid}/img/${id}`, { w, h, by: ME, at: Date.now() }); ok++;
        if (openCardId === cid) renderCardModal();
      } catch (e) { console.error(e); toast(e.message || 'Upload failed', 5000); }
    }
  } finally { pending--; setSync(); }
  if (ok) toast(ok + ' image' + (ok > 1 ? 's' : '') + ' added');
}
document.addEventListener('paste', e => {
  if (!openCardId || $('#modal').hidden || !ME) return;
  const fs = [...(e.clipboardData ? e.clipboardData.files : [])].filter(f => f.type.startsWith('image/'));
  if (fs.length) { e.preventDefault(); uploadImages(fs); }
});
$('#modal').addEventListener('dragover', e => { if (openCardId && ME && [...(e.dataTransfer.types || [])].includes('Files')) e.preventDefault(); });
$('#modal').addEventListener('drop', e => {
  if (!openCardId || !ME || !e.dataTransfer || !e.dataTransfer.files.length) return;
  e.preventDefault(); uploadImages([...e.dataTransfer.files]);
});
function closeLightbox() { const l = $('#lightbox'); if (l) l.remove(); }
function openLightbox(imgId) {
  const c = S.cards && S.cards[openCardId]; if (!c) return;
  const ims = imagesOf(c); let at = Math.max(0, ims.findIndex(i => i.k === imgId));
  closeLightbox();
  const lb = document.createElement('div'); lb.id = 'lightbox';
  const show = () => {
    lb.innerHTML = `<img src="${esc(imgUrl(ims[at].k))}" alt="">${ims.length > 1 ? `<span class="lbn">${at + 1} / ${ims.length}</span>` : ''}<button class="iconbtn lbx" title="Close">${icon('x', 22)}</button>`;
    $('.lbx', lb).onclick = ev => { ev.stopPropagation(); closeLightbox(); };
  };
  lb.addEventListener('click', e => { if (e.target.tagName === 'IMG' && ims.length > 1) { at = (at + 1) % ims.length; show(); } else if (e.target.tagName !== 'IMG') closeLightbox(); });
  document.body.appendChild(lb); show();
}
document.addEventListener('keydown', e => {
  const lb = $('#lightbox'); if (!lb) return;
  if (e.key === 'Escape') { e.stopPropagation(); closeLightbox(); }
}, true);

/* ───────── activity log (team members only; recorded by the Worker) ───────── */
function stopLogs() { logOpen = false; clearInterval(logTimer); logTimer = null; }
function logParams(before) {
  const p = new URLSearchParams({ limit: '100' });
  if (before) p.set('before', before);
  for (const k of ['u', 'a', 'w', 'q']) if (logF[k]) p.set(k, logF[k]);
  const d = new Date(), midnight = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const from = { h: Date.now() - 3600e3, d: midnight, w: Date.now() - 7 * 864e5, m: Date.now() - 30 * 864e5 }[logF.r];
  if (from) p.set('from', from);
  return p;
}
async function loadLogs(more) {
  if (!ME) return;
  const before = more && logS.items.length ? logS.items[logS.items.length - 1].i : 0;
  try {
    const r = await fetch(API + '/api/log?' + logParams(before), { headers: { Authorization: 'Bearer ' + TOKEN } });
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const d = await r.json();
    if (!logOpen) return;
    logS.items = more ? logS.items.concat(d.items) : d.items; logS.more = d.more; logS.total = d.total; logS.actors = d.actors; logS.paged = !!more; logS.loaded = true;
    paintLogs();
  } catch (e) { console.error(e); if ($('#logList')) $('#logList').innerHTML = '<p class="hint">Could not load the log. Try again.</p>'; }
}
const LOG_AREAS = [['card', 'Cards'], ['checklist', 'Checklists'], ['comment', 'Comments'], ['image', 'Images'], ['list', 'Lists'], ['tag', 'Tags'], ['team', 'Team']];
function paintLogs() {
  const who = $('#lfU'); if (who) { const cur = logF.u; who.innerHTML = '<option value="">Everyone</option>' + logS.actors.sort((a, b) => a.n.localeCompare(b.n)).map(x => `<option value="${esc(x.id)}">${esc(x.n)}</option>`).join(''); who.value = [...who.options].some(o => o.value === cur) ? cur : ''; }
  const box = $('#logList'); if (!box) return;
  const day = ts => { const d = new Date(ts), t = new Date(), y = new Date(Date.now() - 864e5); return d.toDateString() === t.toDateString() ? 'Today' : d.toDateString() === y.toDateString() ? 'Yesterday' : d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric', year: d.getFullYear() === t.getFullYear() ? undefined : 'numeric' }); };
  let last = '', html = '';
  for (const e of logS.items) {
    const g = day(e.at); if (g !== last) { html += `<div class="lday">${esc(g)}</div>`; last = g; }
    const live = e.c && S.cards && S.cards[e.c];
    const card = e.ct ? ` <span class="lsep">·</span> <a class="${live ? 'lcard' : 'lcard gone'}" ${live ? `data-lc="${esc(e.c)}"` : 'title="This card no longer exists"'}>${esc(e.ct)}</a>` : '';
    const detail = e.f && e.t ? `<div class="ldet"><span class="lf">${esc(e.f)}</span><span class="la">→</span><span class="lt">${esc(e.t)}</span></div>`
      : e.t ? `<div class="ldet"><span class="lq">${esc(e.t)}</span></div>` : e.f ? `<div class="ldet"><span class="lq lold">${esc(e.f)}</span></div>` : '';
    const when = new Date(e.at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    html += `<div class="le"><span class="ldot ${esc(e.a)}" title="${esc(e.a)}"></span>${member(e.u) ? avatar(e.u, 'sm') : '<span class="av sm"></span>'}<div class="lb"><div><b>${esc(e.un)}</b> ${esc(e.d)}${card}${e.n > 1 ? ` <span class="hint">(×${e.n})</span>` : ''}</div>${detail}</div><time title="${esc(new Date(e.at).toLocaleString())}">${when}</time></div>`;
  }
  if (!logS.items.length) html = `<p class="hint" style="padding:18px 4px">${logS.loaded ? 'No activity matches these filters.' : 'Loading…'}</p>`;
  if (logS.more) html += '<button class="btn sm" data-lm="more" style="margin:10px auto;display:block">Load more</button>';
  const top = box.scrollTop; box.innerHTML = html; box.scrollTop = top;
  const c = $('#logCount'); if (c) c.textContent = logS.loaded ? `${logS.items.length}${logS.more ? '+' : ''} shown · ${logS.total} kept` : '';
}
function logsDialog() {
  if (!ME) return;
  logS = { items: [], more: false, actors: [], total: 0, paged: false, loaded: false };
  const sel = (id, label, opts, val) => `<label class="lfl"><span>${label}</span><select id="${id}" data-lf="${id.slice(2).toLowerCase()}">${opts.map(([v, t]) => `<option value="${v}" ${v === val ? 'selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
  showModal(`<div class="mhead"><h3 style="margin:0;flex:1">Activity log</h3><span class="hint" id="logCount"></span><button class="iconbtn" data-m="close">${icon('x', 18)}</button></div>
    <div class="lfilters">
      <label class="lfl"><span>Person</span><select id="lfU" data-lf="u"><option value="">Everyone</option></select></label>
      ${sel('lfA', 'Action', [['', 'All actions'], ['create', 'Created'], ['edit', 'Edited'], ['move', 'Moved'], ['delete', 'Deleted']], logF.a)}
      ${sel('lfW', 'Area', [['', 'Everything'], ...LOG_AREAS], logF.w)}
      ${sel('lfR', 'When', [['', 'All time'], ['h', 'Last hour'], ['d', 'Today'], ['w', 'Last 7 days'], ['m', 'Last 30 days']], logF.r)}
      <label class="lfl lfq"><span>Search</span><input id="lfQ" data-lf="q" placeholder="Name, card, text…" value="${esc(logF.q)}"></label>
    </div>
    <div id="logList" class="loglist"><p class="hint" style="padding:18px 4px">Loading…</p></div>`, 'wide');
  logOpen = true; clearInterval(logTimer);
  logTimer = setInterval(() => { if (logOpen && !logS.paged && document.activeElement !== $('#lfQ')) loadLogs(false); }, 8000);
  loadLogs(false);
}
let logQT = null;
$('#modal').addEventListener('change', e => {
  const k = e.target.dataset && e.target.dataset.lf; if (!k || k === 'q' || !logOpen) return;
  logF[k] = e.target.value; loadLogs(false);
});
$('#modal').addEventListener('input', e => {
  if (!logOpen || !e.target.dataset || e.target.dataset.lf !== 'q') return;
  logF.q = e.target.value; clearTimeout(logQT); logQT = setTimeout(() => loadLogs(false), 250);
});
$('#modal').addEventListener('click', e => {
  if (!logOpen) return;
  if (e.target.dataset && e.target.dataset.lm === 'more') return loadLogs(true);
  const a = e.target.closest('[data-lc]'); if (a) { const id = a.dataset.lc; closeModal(); if (S.cards && S.cards[id]) openCard(id); }
});

/* ───────── team / tags / identity dialogs ───────── */
function teamDialog(focusId) {
  const us = Object.entries(S.users || {}).sort((a, b) => (a[1].joined || 0) - (b[1].joined || 0));
  const waiting = Object.entries(S.allow || {}).filter(([id]) => !S.users || !S.users[id]).sort((a, b) => (a[1].ts || 0) - (b[1].ts || 0));
  showModal(`<div class="mhead"><h3 style="margin:0;flex:1">Team</h3><button class="iconbtn" data-m="close">${icon('x', 18)}</button></div>
    ${us.map(([id, m]) => `<div class="rowline">${avatar(id, true)}<span style="flex:1">${esc(m.n)}${id === ME ? ' <span class="hint">(you)</span>' : ''}</span>${ADMIN && id !== ME ? `<button class="btn danger sm" data-t="u-del" data-k="${id}">Remove</button>` : ''}</div>`).join('') || '<p class="hint">No accounts yet.</p>'}
    ${ADMIN ? `<h4 class="subh">Allowed Discord IDs</h4>
      ${waiting.map(([id, a]) => `<div class="rowline"><span class="av big idic">${icon('users', 14)}</span><span style="flex:1;min-width:0"><span class="idtxt">${id}</span>${a.n ? ` <span class="hint">${esc(a.n)}</span>` : ''}<br><span class="hint">Waiting for their first sign-in</span></span><button class="btn danger sm" data-t="a-del" data-k="${id}">Remove</button></div>`).join('') || '<p class="hint" style="margin:4px 0 8px">No one is waiting to join.</p>'}
      <div class="inline" style="margin-top:8px"><input id="allowId" placeholder="Discord user ID" inputmode="numeric" maxlength="25" spellcheck="false"><input id="allowName" placeholder="Name (optional)" maxlength="64" style="max-width:130px"><button class="btn primary sm" data-t="a-add">Add</button></div>
      <p class="hint" style="margin-top:8px">Turn on Developer Mode in Discord (Settings → Advanced), then right-click a user and choose Copy User ID. Once they sign in with Discord they join the team automatically.</p>`
    : ''}
    <p class="hint" style="margin-top:12px">${ME ? 'Team members can edit the board and be assigned to cards.' : 'Anyone can view this board. Team members sign in with Discord to edit.'}${ADMIN ? ' As an admin you can remove accounts and allow new Discord IDs.' : ''}</p>`, 'narrow');
  teamOpen = true;
  if (focusId) { const f = $('#' + focusId); if (f) f.focus(); }
}
function tagsDialog() {
  const ts = sortedTags().map(x => [x.id, x.t]);
  showModal(`<div class="mhead"><h3 style="margin:0;flex:1">Tags</h3><button class="iconbtn" data-m="close">${icon('x', 18)}</button></div>
    ${ts.map(([id, t]) => `<div class="rowline" data-row="${id}"><span class="grip" draggable="true" data-grip="${id}" title="Drag to reorder">${icon('grip-vertical', 16)}</span><input value="${esc(t.n)}" data-t="t-name" data-k="${id}"><button type="button" class="swatch" style="background:${safeColor(t.c)}" data-t="t-color" data-k="${id}" title="Pick a colour"></button><input class="hex" value="${safeColor(t.c)}" maxlength="7" spellcheck="false" data-t="t-hex" data-k="${id}" title="Hex colour"><button class="iconbtn" data-t="t-del" data-k="${id}" title="Delete">${icon('trash-2', 15)}</button></div>`).join('') || '<p class="hint">No tags yet.</p>'}
    <div class="inline" style="margin-top:12px"><button type="button" class="swatch" id="newTagColor" data-t="t-newcolor" data-color="${PALETTE[keys(S.tags).length % PALETTE.length]}" style="background:${PALETTE[keys(S.tags).length % PALETTE.length]}" title="Pick a colour"></button><input id="newTag" placeholder="New tag…"><button class="btn primary sm" data-t="t-add">Add</button></div>`, 'narrow');
}
$('#modal').addEventListener('click', e => {
  const b = e.target.closest('[data-t]'); if (!b) return;
  const t = b.dataset.t, k = b.dataset.k;
  if (t === 't-color') {
    const row = b.closest('.rowline');
    return openPicker(b, S.tags[k].c, c => { b.style.background = c; $('[data-t=t-hex]', row).value = c; }, c => W(`tags/${k}/c`, c));
  }
  if (t === 't-newcolor') return openPicker(b, b.dataset.color, c => { b.style.background = c; b.dataset.color = c; }, () => {});
  if (t === 'u-del') {
    if (!confirm(`Remove ${S.users[k].n}? They will be signed out and lose edit access until an admin adds their Discord ID again.`)) return;
    Object.entries(S.cards || {}).forEach(([cid, c]) => { if (c.as && c.as[k]) W(`cards/${cid}/as/${k}`, null); });
    W('users/' + k, null); if (S.allow) delete S.allow[k]; refreshFilters(); return teamDialog();
  }
  if (t === 'a-add') {
    const id = $('#allowId').value.trim(), n = $('#allowName').value.trim();
    if (!/^\d{15,25}$/.test(id)) { toast('Enter a Discord user ID (17–19 digits)'); return $('#allowId').focus(); }
    if (S.users && S.users[id]) { toast('That person is already on the team'); return; }
    W('allow/' + id, { n, ts: Date.now(), by: ME }); return teamDialog('allowId');
  }
  if (t === 'a-del') { W('allow/' + k, null); return teamDialog(); }
  if (t === 't-add') { const n = $('#newTag').value.trim(); if (!n) return; W('tags/t_' + uid(), { n, c: safeColor($('#newTagColor').dataset.color), pos: Math.max(0, ...sortedTags().map(x => x.p)) + 1000 }); refreshFilters(); return tagsDialog(); }
  if (t === 't-del') {
    if (!confirm(`Delete tag "${S.tags[k].n}"? It will be removed from all cards.`)) return;
    Object.entries(S.cards || {}).forEach(([cid, c]) => { if (c.tags && c.tags[k]) W(`cards/${cid}/tags/${k}`, null); });
    W('tags/' + k, null); refreshFilters(); return tagsDialog();
  }
});
$('#modal').addEventListener('change', e => {
  const t = e.target.dataset.t, k = e.target.dataset.k, v = e.target.value.trim();
  if (t === 't-name' && v) { W(`tags/${k}/n`, v); refreshFilters(); }
  if (t === 't-hex') {
    const h = normHex(v);
    if (h) { W(`tags/${k}/c`, h); } else toast('Enter a hex colour like #ff8800');
    return tagsDialog();
  }
});
$('#modal').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'newTag') $('[data-t=t-add]').click();
  if (e.target.id === 'allowId' || e.target.id === 'allowName') $('[data-t=a-add]').click();
});


/* reorder tags: drag the grip handle */
let tagDrag = null;
function tagDropInfo(e) {
  const row = e.target.closest('[data-row]'); if (!row) return null;
  const b = row.getBoundingClientRect();
  return { row, after: e.clientY > b.top + b.height / 2 };
}
function clearTagDrop() { $$('#modal .drop-above,#modal .drop-below').forEach(r => r.classList.remove('drop-above', 'drop-below')); }
$('#modal').addEventListener('dragstart', e => {
  const g = e.target.closest && e.target.closest('[data-grip]'); if (!g) return;
  tagDrag = g.dataset.grip;
  const row = g.closest('.rowline'); row.classList.add('dragging');
  e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', tagDrag); e.dataTransfer.setDragImage(row, 20, 16);
});
$('#modal').addEventListener('dragover', e => {
  if (!tagDrag) return; e.preventDefault();
  const d = tagDropInfo(e); clearTagDrop();
  if (d && d.row.dataset.row !== tagDrag) d.row.classList.add(d.after ? 'drop-below' : 'drop-above');
});
$('#modal').addEventListener('drop', e => {
  if (!tagDrag) return; e.preventDefault();
  const d = tagDropInfo(e); const dragged = tagDrag; tagDrag = null; clearTagDrop();
  if (!d || d.row.dataset.row === dragged) return tagsDialog();
  const ids = sortedTags().map(x => x.id).filter(id => id !== dragged);
  let at = ids.indexOf(d.row.dataset.row) + (d.after ? 1 : 0);
  ids.splice(at, 0, dragged);
  ids.forEach((id, i) => { if (S.tags[id].pos !== (i + 1) * 1000) W(`tags/${id}/pos`, (i + 1) * 1000); });
  refreshFilters(); tagsDialog();
});
$('#modal').addEventListener('dragend', () => { tagDrag = null; clearTagDrop(); $$('#modal .dragging').forEach(r => r.classList.remove('dragging')); });

/* ───────── top bar ───────── */
$('#fSearch').addEventListener('input', e => { filters.q = e.target.value; render(); });
$('#fWho').addEventListener('change', e => { filters.who = e.target.value; render(); });
$('#fTag').addEventListener('change', e => { filters.tag = e.target.value; render(); });
$('.top').addEventListener('click', e => {
  const a = e.target.closest('[data-act]'); if (!a) return;
  const act = a.dataset.act;
  if (act === 'team') teamDialog();
  if (act === 'logs') logsDialog();
  if (act === 'tags') tagsDialog();
  if (act === 'lock') { delCookie('umb_session'); location.reload(); }
});
hydrateIcons();
boot();
})();
