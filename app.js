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
    headers: { Authorization: 'Bearer ' + TOKEN, ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  if (r.status === 401) { delCookie('umb_session'); location.reload(); throw new Error('session expired'); }
  if (!r.ok) throw new Error('HTTP ' + r.status);
  return r.json();
}
const Store = {
  async load() { const r = await api('GET', '?v=' + ver); ver = r.v; return r.same ? null : (r.data || {}); },
  async put(path, val) {
    await api(val === null ? 'DELETE' : 'PUT', '?path=' + encodeURIComponent(path), val === null ? undefined : val);
    ver = 0; // someone else may have written too – force a full refresh on the next poll
  },
  async replace(data) { await api('PUT', '', data); ver = 0; }
};

/* ───────── state ───────── */
let S = {};              // board state
let ME = null;           // current member id
let pending = 0, seq = 0, lastRaw = '', drag = null, reopen = null, openCardId = null, pollTimer = null;
const filters = { q: '', who: '', tag: '' };

const lists = () => Object.entries(S.lists || {}).map(([id, l]) => ({ id, ...l })).sort((a, b) => a.pos - b.pos);
const cardsOf = lid => Object.entries(S.cards || {}).filter(([, c]) => c.list === lid).map(([id, c]) => ({ id, ...c })).sort((a, b) => a.pos - b.pos);
const keys = o => Object.keys(o || {});
const member = id => (S.members || {})[id];
const tag = id => (S.tags || {})[id];

function W(path, val) {
  setDeep(S, path, val);
  seq++; pending++; setSync();
  Store.put(path, val).then(() => { setSyncErr(false); }).catch(e => { console.error(e); setSyncErr(true); toast('Sync failed – check your connection'); })
    .finally(() => { pending--; setSync(); });
}
function setSync() { $('#syncState').textContent = pending ? 'Saving…' : 'Synced'; }
function setSyncErr(b) { const s = $('#syncState'); s.classList.toggle('err', b); if (b) s.textContent = 'Offline'; }

let toastT;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.hidden = false; clearTimeout(toastT); toastT = setTimeout(() => t.hidden = true, 2800); }

/* ───────── gate / session ───────── */
async function boot() {
  const saved = getCookie('umb_session');
  if (saved) { await enter(saved); return; }
  $('#gate').hidden = false;
  $('#gateCode').focus();
}
$('#gateForm').addEventListener('submit', async e => {
  e.preventDefault();
  const code = $('#gateCode').value.trim();
  const err = $('#gateErr');
  err.hidden = true;
  if (!code) return;
  const fail = m => { err.textContent = m; err.hidden = false; };
  let r;
  try {
    r = await fetch(API + '/api/login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ code }) });
  } catch { return fail("Can't reach the server. Is the Worker deployed?"); }
  if (r.status === 401) { fail('Wrong access code.'); return $('#gateCode').select(); }
  if (!r.ok) return fail('Server error (' + r.status + ').');
  const { token, exp } = await r.json();
  setCookie('umb_session', token, (exp - Date.now()) / DAY);
  await enter(token);
});

let loaded = false;
async function enter(token) {
  TOKEN = token;
  try { S = (await Store.load()) || {}; lastRaw = JSON.stringify(S); loaded = true; setSyncErr(false); }
  catch (e) { console.error(e); S = {}; setSyncErr(true); }
  $('#gate').hidden = true;
  $('#app').hidden = false;
  if (loaded && (!S.meta || !S.meta.seeded)) seed();
  ME = getCookie('umb_me');
  if (ME && !member(ME)) ME = null;
  if (!loaded) setSyncErr(true); else setSync();
  refreshFilters(); render();
  if (!ME && loaded && !getCookie('umb_me_skip')) pickIdentity();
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
  const typing = document.activeElement && ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName) && document.activeElement.id !== 'fSearch';
  if (typing) { ver = 0; return; }
  const wasLoaded = loaded; loaded = true;
  S = d || {};
  if (!S.meta || !S.meta.seeded) seed();
  refreshFilters(); render();
  if (!wasLoaded && !ME && !getCookie('umb_me_skip')) pickIdentity();
  if (openCardId) { if (S.cards && S.cards[openCardId]) renderCardModal(); else closeModal(); }
}

/* ───────── helpers ───────── */
function initials(n) { return (n || '?').trim().split(/\s+/).map(w => w[0]).slice(0, 2).join('').toUpperCase(); }
function avatar(id, big) {
  const m = member(id); if (!m) return '';
  return `<span class="av ${big ? 'big' : ''}" style="background:${m.c}" title="${esc(m.n)}">${esc(initials(m.n))}</span>`;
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
  who.innerHTML = '<option value="">Everyone</option><option value="me">Assigned to me</option><option value="none">Unassigned</option>' +
    Object.entries(S.members || {}).map(([id, m]) => `<option value="${id}">${esc(m.n)}</option>`).join('');
  tg.innerHTML = '<option value="">All tags</option>' + Object.entries(S.tags || {}).map(([id, t]) => `<option value="${id}">${esc(t.n)}</option>`).join('');
  who.value = [...who.options].some(o => o.value === filters.who) ? filters.who : (filters.who = '');
  tg.value = [...tg.options].some(o => o.value === filters.tag) ? filters.tag : (filters.tag = '');
  $('#meBtn').textContent = ME ? '👤 ' + member(ME).n : '👤 Who am I?';
}

/* ───────── board rendering ───────── */
function cardHtml(c) {
  const chips = keys(c.tags).filter(tag).map(id => `<span class="chip" style="background:${tag(id).c}">${esc(tag(id).n)}</span>`).join('');
  const cl = Object.values(c.cl || {}); const done = cl.filter(i => i.d).length;
  const di = dueInfo(c.due, cl.length && done === cl.length);
  const nCm = keys(c.cm).length;
  const badges = [
    di ? `<span class="badge ${di.cls}">🕒 ${di.label}</span>` : '',
    c.desc ? '<span class="badge" title="Has description">☰</span>' : '',
    cl.length ? `<span class="badge ${done === cl.length ? 'done' : ''}">☑ ${done}/${cl.length}</span>` : '',
    nCm ? `<span class="badge">💬 ${nCm}</span>` : ''
  ].join('');
  const avs = keys(c.as).filter(member).map(id => avatar(id)).join('');
  return `<article class="card" draggable="true" data-card="${c.id}">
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
      <div class="lh" draggable="true" data-listdrag="${l.id}">
        <h3 data-act="rename-list" title="Click to rename">${esc(l.t)}</h3>
        <span class="count">${cs.length}</span>
        <button class="iconbtn" data-act="del-list" title="Delete list">✕</button>
      </div>
      <div class="cards" data-cards="${l.id}">${cs.map(cardHtml).join('')}</div>
      <footer><button class="addcard" data-act="add-card">＋ Add a card</button></footer>
    </section>`;
  }).join('') + `<button class="addlist" data-act="add-list">＋ Add another list</button>`;
  board.scrollLeft = scrollL;
  $$('.cards', board).forEach(e => { if (scrolls[e.dataset.cards]) e.scrollTop = scrolls[e.dataset.cards]; });
  if (reopen) { const id = reopen; reopen = null; const sec = $(`.list[data-list="${id}"]`); if (sec) openComposer(sec); }
}

function openComposer(sec) {
  const f = $('footer', sec); const lid = sec.dataset.list;
  f.innerHTML = `<div class="composer"><textarea rows="2" placeholder="Card title… (Enter to add)"></textarea>
    <div class="row"><button class="btn primary sm" data-act="composer-add">Add card</button><button class="iconbtn" data-act="composer-cancel">✕</button></div></div>`;
  const ta = $('textarea', f); ta.focus();
  const add = () => {
    const t = ta.value.trim(); if (!t) return;
    const last = cardsOf(lid).pop();
    W('cards/' + uid(), { t, list: lid, pos: (last ? last.pos : 0) + 1000, ts: Date.now() });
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
  f.innerHTML = '<input placeholder="List title…"><div class="inline"><button class="btn primary sm">Add list</button><button class="iconbtn">✕</button></div>';
  btn.replaceWith(f);
  const inp = $('input', f); inp.focus();
  const add = () => { const t = inp.value.trim(); if (!t) return; const last = lists().pop(); W('lists/' + uid(), { t, pos: (last ? last.pos : 0) + 1000 }); render(); };
  $('.primary', f).onclick = add; $('.iconbtn', f).onclick = () => render();
  inp.addEventListener('keydown', e => { if (e.key === 'Enter') add(); if (e.key === 'Escape') render(); });
}

/* ───────── drag & drop ───────── */
const board = $('#board');
board.addEventListener('dragstart', e => {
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

/* ───────── modal helpers ───────── */
function showModal(inner, cls = '') {
  const m = $('#modal'); m.hidden = false;
  m.innerHTML = `<div class="mbg"><div class="mbox ${cls}">${inner}</div></div>`;
}
function closeModal() { const m = $('#modal'); m.hidden = true; m.innerHTML = ''; openCardId = null; render(); }
$('#modal').addEventListener('mousedown', e => { if (e.target.classList.contains('mbg')) closeModal(); });
document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#modal').hidden) closeModal(); });

/* ───────── card modal ───────── */
function openCard(id) { openCardId = id; renderCardModal(); }
function renderCardModal(focusSel) {
  const id = openCardId, c = S.cards && S.cards[id]; if (!c) return closeModal();
  const keepScroll = $('.mbg') ? $('.mbg').scrollTop : 0;
  const cl = Object.entries(c.cl || {}).map(([k, v]) => ({ k, ...v })).sort((a, b) => a.o - b.o);
  const done = cl.filter(i => i.d).length;
  const cms = Object.entries(c.cm || {}).map(([k, v]) => ({ k, ...v })).sort((a, b) => b.at - a.at);
  showModal(`
    <div class="mhead"><input id="cTitle" value="${esc(c.t)}" maxlength="300"><button class="iconbtn" data-m="close" title="Close">✕</button></div>
    <div class="mgrid">
      <div>
        <div class="sec"><h4>Description</h4><textarea id="cDesc" rows="5" placeholder="Add more details…">${esc(c.desc || '')}</textarea></div>
        <div class="sec"><h4>Checklist ${cl.length ? `(${done}/${cl.length})` : ''}</h4>
          ${cl.length ? `<div class="bar"><i style="width:${Math.round(done / cl.length * 100)}%"></i></div>` : ''}
          ${cl.map(i => `<div class="cl ${i.d ? 'done' : ''}"><input type="checkbox" data-m="cl-toggle" data-k="${i.k}" ${i.d ? 'checked' : ''}><span>${esc(i.t)}</span><button class="iconbtn x" data-m="cl-del" data-k="${i.k}">✕</button></div>`).join('')}
          <div class="inline" style="margin-top:6px"><input id="clNew" placeholder="Add an item…"><button class="btn sm" data-m="cl-add">Add</button></div>
        </div>
        <div class="sec"><h4>Comments</h4>
          <div class="inline"><textarea id="cmNew" rows="2" placeholder="Write a comment…"></textarea><button class="btn primary sm" data-m="cm-add" style="align-self:flex-start">Post</button></div>
          ${cms.map(m => `<div class="cmt">${m.by && member(m.by) ? avatar(m.by, true) : '<span class="av big" style="background:#475569">?</span>'}
            <div class="body"><small><b>${esc(member(m.by) ? member(m.by).n : 'Someone')}</b> · ${ago(m.at)}${m.by === ME ? ` · <a href="#" data-m="cm-del" data-k="${m.k}" style="color:var(--muted)">delete</a>` : ''}</small><div class="txt">${esc(m.t)}</div></div></div>`).join('')}
        </div>
      </div>
      <div class="side">
        <div class="sec"><h4>List</h4><select id="cList">${lists().map(l => `<option value="${l.id}" ${l.id === c.list ? 'selected' : ''}>${esc(l.t)}</option>`).join('')}</select></div>
        <div class="sec"><h4>Assigned</h4><div class="toggles">${Object.entries(S.members || {}).map(([mid, m]) => `<button class="tog ${c.as && c.as[mid] ? 'on' : ''}" style="${c.as && c.as[mid] ? `background:${m.c}` : ''}" data-m="as" data-k="${mid}">${avatar(mid)}${esc(m.n)}</button>`).join('') || '<span class="hint">No team members yet — add them under “Team”.</span>'}</div></div>
        <div class="sec"><h4>Tags</h4><div class="toggles">${Object.entries(S.tags || {}).map(([tid, t]) => `<button class="tog ${c.tags && c.tags[tid] ? 'on' : ''}" style="${c.tags && c.tags[tid] ? `background:${t.c}` : `border-color:${t.c}`}" data-m="tag" data-k="${tid}">${esc(t.n)}</button>`).join('') || '<span class="hint">No tags yet — add them under “Tags”.</span>'}</div></div>
        <div class="sec"><h4>Due date</h4><input type="date" id="cDue" value="${esc(c.due || '')}"></div>
        <button class="btn danger" data-m="del-card">Delete card</button>
      </div>
    </div>`);
  const mb = $('.mbg'); if (mb) mb.scrollTop = keepScroll;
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
});
$('#modal').addEventListener('click', e => {
  const b = e.target.closest('[data-m]'); if (!b) return;
  const id = openCardId, m = b.dataset.m, k = b.dataset.k;
  if (m === 'close') return closeModal();
  if (!id || !S.cards || !S.cards[id]) return;
  const c = S.cards[id];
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
  W(`cards/${openCardId}/cm/${uid()}`, { t, by: ME || null, at: Date.now() });
  renderCardModal();
}

/* ───────── team / tags / identity dialogs ───────── */
function pickIdentity() {
  const ms = Object.entries(S.members || {});
  showModal(`<h3 style="margin-top:0">Who are you?</h3>
    <p class="hint">Pick your name so comments and assignments know who you are. This is remembered for 14 days.</p>
    <div class="toggles" style="margin-bottom:12px">${ms.map(([id, m]) => `<button class="tog" data-who="${id}">${avatar(id)}${esc(m.n)}</button>`).join('') || '<span class="hint">No one yet — add yourself below.</span>'}</div>
    <div class="inline"><input id="newMe" placeholder="Or add your name…"><button class="btn primary sm" data-who="new">Add me</button></div>
    <div style="margin-top:12px;text-align:right"><button class="btn ghost sm" data-who="skip">Skip</button></div>`, 'narrow');
}
function setMe(id) { ME = id; if (id) setCookie('umb_me', id, CFG.SESSION_DAYS); else setCookie('umb_me_skip', '1', CFG.SESSION_DAYS); }
$('#modal').addEventListener('click', e => {
  const b = e.target.closest('[data-who]'); if (!b) return;
  const v = b.dataset.who;
  if (v === 'skip') { setMe(null); }
  else if (v === 'new') {
    const n = $('#newMe').value.trim(); if (!n) return;
    const id = 'm_' + uid(); W('members/' + id, { n, c: PALETTE[keys(S.members).length % PALETTE.length] }); setMe(id);
  } else setMe(v);
  refreshFilters(); closeModal();
});
$('#modal').addEventListener('keydown', e => { if (e.target.id === 'newMe' && e.key === 'Enter') $('[data-who=new]').click(); });

function teamDialog() {
  const ms = Object.entries(S.members || {});
  showModal(`<div class="mhead"><h3 style="margin:0;flex:1">Team</h3><button class="iconbtn" data-m="close">✕</button></div>
    ${ms.map(([id, m]) => `<div class="rowline">${avatar(id, true)}<input value="${esc(m.n)}" data-t="m-name" data-k="${id}"><button class="swatch" style="background:${m.c}" data-t="m-color" data-k="${id}" title="Change colour"></button><button class="iconbtn" data-t="m-del" data-k="${id}" title="Remove">✕</button></div>`).join('') || '<p class="hint">No members yet.</p>'}
    <div class="inline" style="margin-top:12px"><input id="newMember" placeholder="Add a team member…"><button class="btn primary sm" data-t="m-add">Add</button></div>`, 'narrow');
}
function tagsDialog() {
  const ts = Object.entries(S.tags || {});
  showModal(`<div class="mhead"><h3 style="margin:0;flex:1">Tags</h3><button class="iconbtn" data-m="close">✕</button></div>
    ${ts.map(([id, t]) => `<div class="rowline"><input value="${esc(t.n)}" data-t="t-name" data-k="${id}"><button class="swatch" style="background:${t.c}" data-t="t-color" data-k="${id}" title="Change colour"></button><button class="iconbtn" data-t="t-del" data-k="${id}" title="Delete">✕</button></div>`).join('') || '<p class="hint">No tags yet.</p>'}
    <div class="inline" style="margin-top:12px"><input id="newTag" placeholder="New tag…"><button class="btn primary sm" data-t="t-add">Add</button></div>`, 'narrow');
}
function nextColor(c) { return PALETTE[(PALETTE.indexOf(c) + 1) % PALETTE.length]; }
$('#modal').addEventListener('click', e => {
  const b = e.target.closest('[data-t]'); if (!b) return;
  const t = b.dataset.t, k = b.dataset.k;
  if (t === 'm-add') { const n = $('#newMember').value.trim(); if (!n) return; W('members/m_' + uid(), { n, c: PALETTE[keys(S.members).length % PALETTE.length] }); refreshFilters(); return teamDialog(); }
  if (t === 'm-color') { W(`members/${k}/c`, nextColor(S.members[k].c)); return teamDialog(); }
  if (t === 'm-del') {
    if (!confirm(`Remove ${S.members[k].n} from the team?`)) return;
    Object.entries(S.cards || {}).forEach(([cid, c]) => { if (c.as && c.as[k]) W(`cards/${cid}/as/${k}`, null); });
    W('members/' + k, null); if (ME === k) { ME = null; delCookie('umb_me'); } refreshFilters(); return teamDialog();
  }
  if (t === 't-add') { const n = $('#newTag').value.trim(); if (!n) return; W('tags/t_' + uid(), { n, c: PALETTE[keys(S.tags).length % PALETTE.length] }); refreshFilters(); return tagsDialog(); }
  if (t === 't-color') { W(`tags/${k}/c`, nextColor(S.tags[k].c)); return tagsDialog(); }
  if (t === 't-del') {
    if (!confirm(`Delete tag "${S.tags[k].n}"? It will be removed from all cards.`)) return;
    Object.entries(S.cards || {}).forEach(([cid, c]) => { if (c.tags && c.tags[k]) W(`cards/${cid}/tags/${k}`, null); });
    W('tags/' + k, null); refreshFilters(); return tagsDialog();
  }
});
$('#modal').addEventListener('change', e => {
  const t = e.target.dataset.t, k = e.target.dataset.k, v = e.target.value.trim();
  if (t === 'm-name' && v) { W(`members/${k}/n`, v); refreshFilters(); }
  if (t === 't-name' && v) { W(`tags/${k}/n`, v); refreshFilters(); }
});
$('#modal').addEventListener('keydown', e => {
  if (e.key !== 'Enter') return;
  if (e.target.id === 'newMember') $('[data-t=m-add]').click();
  if (e.target.id === 'newTag') $('[data-t=t-add]').click();
});

/* ───────── top bar ───────── */
$('#fSearch').addEventListener('input', e => { filters.q = e.target.value; render(); });
$('#fWho').addEventListener('change', e => { filters.who = e.target.value; render(); });
$('#fTag').addEventListener('change', e => { filters.tag = e.target.value; render(); });
$('.top').addEventListener('click', e => {
  const a = e.target.closest('[data-act]'); if (!a) return;
  const act = a.dataset.act;
  if (act === 'team') teamDialog();
  if (act === 'tags') tagsDialog();
  if (act === 'me') pickIdentity();
  if (act === 'lock') { if (confirm('Lock the board on this browser? You will need the access code again.')) { delCookie('umb_session'); delCookie('umb_me'); location.reload(); } }
  if (act === 'export') {
    const blob = new Blob([JSON.stringify(S, null, 2)], { type: 'application/json' });
    const el = document.createElement('a'); el.href = URL.createObjectURL(blob);
    el.download = `ultmacroboard-${new Date().toISOString().slice(0, 10)}.json`; el.click(); URL.revokeObjectURL(el.href);
  }
  if (act === 'import') $('#importFile').click();
});
$('#importFile').addEventListener('change', async e => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  try {
    const d = JSON.parse(await f.text());
    if (typeof d !== 'object' || !d.lists) throw new Error('bad file');
    if (!confirm('Replace the whole board with this backup? Current data will be overwritten.')) return;
    seq++; await Store.replace(d); S = d; refreshFilters(); render(); toast('Backup restored');
  } catch { toast('That file is not a valid board backup'); }
});

boot();
})();
