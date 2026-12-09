// Ult Macro Board – Cloudflare Worker + Durable Object backend with Discord OAuth2 login.
//
// Secrets (wrangler secret put <NAME>):
//   DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET   – from the Discord developer portal
// Vars (wrangler.toml):
//   ADMIN_DISCORD_IDS                           – comma separated Discord IDs; admins can always sign in, manage the allowed-ID list and remove accounts
//
// Everyone can VIEW the board (read-only, no login). Only team members can edit: existing members, admins,
// and anyone whose Discord ID an admin added to the allowed list (Team dialog) once they sign in with Discord.
// Activity log: every create / edit / move / delete is recorded here on the server (log/…), and only team members can read it (/api/log).
// Images: uploaded by members to /api/img (stored in the Durable Object), served publicly from /img/<random id>.
// Cards marked "Team only" (priv: true) are filtered out on the server for everyone who isn't a team member.

const SITES = ['https://jackappleteam.github.io/ultmacroboard/', 'http://localhost:8000/'];
const ORIGINS = ['https://jackappleteam.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000'];
const COLLECTIONS = ['lists', 'cards', 'tags', 'users', 'allow', 'meta'];
const ID_RE = /^[0-9]{15,25}$/;
const SESSION_MS = 14 * 864e5;
const MAX_BODY = 64 * 1024;
const MAX_IMG = 1536 * 1024;                  // per image, after the browser has resized/compressed it (Durable Object values max 2 MB)
const MAX_IMGS_PER_CARD = 20;
const MAX_LOG = 5000;                          // newest activity entries kept
const IMG_ID_RE = /^[a-f0-9]{32}$/;
const BAD_SEG = new Set(['__proto__', 'constructor', 'prototype']);
const SEG_RE = /^[A-Za-z0-9_-]{1,64}$/;
const enc = new TextEncoder(), dec = new TextDecoder();
const trunc = (s, n = 140) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

/* ───────── helpers ───────── */
const corsHeaders = req => {
  const o = req.headers.get('Origin');
  return {
    'Access-Control-Allow-Origin': ORIGINS.includes(o) ? o : ORIGINS[0],
    'Access-Control-Allow-Methods': 'GET,PUT,DELETE,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization,Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin'
  };
};
const json = (req, data, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders(req) } });

const toB64u = bytes => btoa(String.fromCharCode(...new Uint8Array(bytes))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
const fromB64u = s => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), c => c.charCodeAt(0));
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return toB64u(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
const signKey = env => 'umb2:' + env.DISCORD_CLIENT_SECRET;
async function sign(env, obj) {
  const body = toB64u(enc.encode(JSON.stringify(obj)));
  return body + '.' + await hmac(signKey(env), body);
}
async function read(env, token, type) {
  const [body, sig] = String(token || '').split('.');
  if (!body || !sig || !safeEq(sig, await hmac(signKey(env), body))) return null;
  let o; try { o = JSON.parse(dec.decode(fromB64u(body))); } catch { return null; }
  return o && o.t === type && o.exp > Date.now() ? o : null;
}
const isAdmin = (env, id) => String(env.ADMIN_DISCORD_IDS || '').split(',').map(s => s.trim()).filter(Boolean).includes(String(id));
const discordApi = env => (env.DISCORD_API || 'https://discord.com/api').replace(/\/$/, '');
function avatarUrl(u) {
  if (u.avatar) return `https://cdn.discordapp.com/avatars/${u.id}/${u.avatar}.png?size=64`;
  const i = u.discriminator && u.discriminator !== '0' ? Number(u.discriminator) % 5 : Number((BigInt(u.id) >> 22n) % 6n);
  return `https://cdn.discordapp.com/embed/avatars/${i}.png`;
}
const boardStub = env => env.BOARD.get(env.BOARD.idFromName('main'));
async function getUser(env, id) {
  const r = await boardStub(env).fetch('https://do/user/' + id);
  return r.ok ? r.json() : null;
}
async function saveUser(env, p) {
  await boardStub(env).fetch('https://do/user/' + p.id, { method: 'PUT', body: JSON.stringify({ n: p.n, av: p.av }) });
}
async function isAllowed(env, id) {
  const r = await boardStub(env).fetch('https://do/allow/' + id);
  return r.ok;
}
const newSession = async (env, id) => {
  const exp = Date.now() + SESSION_MS;
  return { token: await sign(env, { t: 'session', uid: id, exp }), exp };
};

// only real raster images are stored (type comes from the file's own bytes, never from the client)
function sniffImage(b) {
  if (b.length > 12 && b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'image/png';
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.length > 6 && b[0] === 0x47 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x38) return 'image/gif';
  if (b.length > 12 && b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50) return 'image/webp';
  return null;
}

/* ───────── routes ───────── */
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin');
    const isApi = url.pathname.startsWith('/api/');
    if (isApi && origin && !ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req) });
    if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) {
      return isApi ? json(req, { error: 'Discord secrets are not set on the Worker' }, 500)
        : new Response('DISCORD_CLIENT_ID / DISCORD_CLIENT_SECRET are not set on the Worker.', { status: 500 });
    }
    const redirectUri = url.origin + '/auth/discord/callback';

    // images are served by unguessable id (they only appear in card data the viewer is allowed to see)
    if (url.pathname.startsWith('/img/') && req.method === 'GET') {
      const id = url.pathname.slice(5);
      if (!IMG_ID_RE.test(id)) return new Response('Not found', { status: 404 });
      const r = await boardStub(env).fetch('https://do/img/' + id);
      if (!r.ok) return new Response('Not found', { status: 404 });
      return new Response(r.body, { headers: {
        'Content-Type': r.headers.get('Content-Type') || 'application/octet-stream',
        'Cache-Control': 'public, max-age=31536000, immutable',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; sandbox",
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Access-Control-Allow-Origin': '*'
      } });
    }
    if (url.pathname === '/api/img' && req.method === 'POST') {
      const tok = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
      const s = tok ? await read(env, tok, 'session') : null;
      if (!s) return json(req, { error: 'unauthorized' }, 401);
      if (Number(req.headers.get('Content-Length') || 0) > MAX_IMG) return json(req, { error: 'image too large' }, 413);
      const buf = await req.arrayBuffer();
      if (!buf.byteLength || buf.byteLength > MAX_IMG) return json(req, { error: 'image too large' }, 413);
      const type = sniffImage(new Uint8Array(buf));
      if (!type) return json(req, { error: 'not a supported image (png, jpg, webp, gif)' }, 415);
      const r = await boardStub(env).fetch('https://do/img', { method: 'POST', body: buf, headers: { 'X-Uid': s.uid, 'X-Type': type } });
      return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders(req) } });
    }

    if (url.pathname === '/api/log' && req.method === 'GET') {        // activity log: team members only
      const tok = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
      const s = tok ? await read(env, tok, 'session') : null;
      if (!s) return json(req, { error: 'unauthorized' }, 401);
      const r = await boardStub(env).fetch('https://do/log' + url.search, { headers: { 'X-Uid': s.uid } });
      return new Response(r.body, { status: r.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders(req) } });
    }

    // 1) send the browser to Discord
    if (url.pathname === '/auth/discord/login') {
      const ret = url.searchParams.get('return') || SITES[0];
      if (!SITES.includes(ret)) return new Response('Bad return URL', { status: 400 });
      const state = await sign(env, { t: 'state', ret, exp: Date.now() + 10 * 60e3, n: crypto.randomUUID() });
      const q = new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, response_type: 'code', scope: 'identify', redirect_uri: redirectUri, state, prompt: 'none' });
      return Response.redirect('https://discord.com/oauth2/authorize?' + q, 302);
    }

    // 2) Discord sends the browser back here
    if (url.pathname === '/auth/discord/callback') {
      const st = await read(env, url.searchParams.get('state'), 'state');
      if (!st) return new Response('Login link expired or invalid. Go back to the board and try again.', { status: 400 });
      const back = h => Response.redirect(st.ret + '#' + h, 302);
      const code = url.searchParams.get('code');
      if (!code) return back('error=' + encodeURIComponent('Discord login was cancelled.'));
      try {
        const tr = await fetch(discordApi(env) + '/oauth2/token', {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: 'authorization_code', code, redirect_uri: redirectUri })
        });
        if (!tr.ok) return back('error=' + encodeURIComponent('Discord rejected the login (' + tr.status + ').'));
        const { access_token } = await tr.json();
        const mr = await fetch(discordApi(env) + '/users/@me', { headers: { Authorization: 'Bearer ' + access_token } });
        if (!mr.ok) return back('error=' + encodeURIComponent('Could not read your Discord profile.'));
        const me = await mr.json();
        const profile = { id: String(me.id), n: String(me.global_name || me.username || 'User').slice(0, 64), av: avatarUrl(me) };
        if ((await getUser(env, profile.id)) || isAdmin(env, profile.id) || await isAllowed(env, profile.id)) {
          await saveUser(env, profile);
          return back('session=' + (await newSession(env, profile.id)).token);
        }
        return back('error=' + encodeURIComponent("This Discord account isn't on the team list yet. Ask an admin to add your Discord ID. You can still view the board."));
      } catch (e) {
        return back('error=' + encodeURIComponent('Login failed, please try again.'));
      }
    }

    // 3) the board: anyone can read, only signed-in team members can write
    if (url.pathname === '/api/board') {
      const tok = (req.headers.get('Authorization') || '').replace(/^Bearer /, '');
      const s = tok ? await read(env, tok, 'session') : null;
      if (!s && req.method !== 'GET') return json(req, { error: 'unauthorized' }, 401);
      const res = await boardStub(env).fetch('https://do/board' + url.search, {
        method: req.method,
        body: ['GET', 'DELETE'].includes(req.method) ? undefined : await req.text(),
        headers: { 'X-Uid': s ? s.uid : '', 'X-Admin': s && isAdmin(env, s.uid) ? '1' : '0' }
      });
      return new Response(res.body, { status: res.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders(req) } });
    }
    return json(req, { error: 'not found' }, 404);
  }
};

/* ───────── Durable Object: the board data ───────── */
export class Board {
  constructor(state) {
    this.state = state; this.docs = new Map(); this.v = 1; this.cache = null; this.log = []; this.logN = 0;
    state.blockConcurrencyWhile(async () => {
      const v = await state.storage.get('__v'); if (v) this.v = v;
      // load the board documents only; image blobs (img/…) stay in storage and are read on demand
      for (const p of ['lists/', 'cards/', 'tags/', 'users/', 'allow/', 'meta']) for (const [k, val] of await state.storage.list({ prefix: p })) this.docs.set(k, val);
      for (const [, e] of await state.storage.list({ prefix: 'log/' })) this.log.push(e);
      this.logN = this.log.length ? this.log[this.log.length - 1].i : 0;
    });
  }
  snapshot() {
    if (this.cache && this.cache.v === this.v) return this.cache.data;
    const data = {};
    for (const [k, val] of this.docs) {
      if (k === 'meta') data.meta = val;
      else { const [c, id] = k.split('/'); if (COLLECTIONS.includes(c)) (data[c] ||= {})[id] = val; }
    }
    this.cache = { v: this.v, data };
    return data;
  }
  async fetch(request) {
    const url = new URL(request.url);
    try {
      // internal: account records (only the Worker can reach these)
      if (url.pathname.startsWith('/user/')) {
        const id = url.pathname.slice(6); if (!SEG_RE.test(id)) return new Response('bad', { status: 400 });
        const key = 'users/' + id;
        if (request.method === 'GET') return this.docs.has(key) ? Response.json(this.docs.get(key)) : new Response('none', { status: 404 });
        const p = JSON.parse(await request.text());
        const old = this.docs.get(key) || {};
        const rec = { n: String(p.n).slice(0, 64), av: String(p.av).slice(0, 300), joined: old.joined || Date.now() };
        const isNew = !this.docs.has(key);
        this.docs.set(key, rec); this.v++;
        await this.state.storage.put({ [key]: rec, __v: this.v });
        if (isNew) await this.addLog(id, { a: 'create', w: 'team', d: 'joined the team' });
        return Response.json(rec);
      }
      if (url.pathname === '/log' && request.method === 'GET') {
        const lu = request.headers.get('X-Uid');
        if (!lu || !this.docs.has('users/' + lu)) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const q = url.searchParams;
        const limit = Math.min(200, Math.max(10, Number(q.get('limit')) || 100)), before = Number(q.get('before')) || Infinity;
        const fu = q.get('u'), fa = q.get('a'), fw = q.get('w'), from = Number(q.get('from')) || 0, text = (q.get('q') || '').toLowerCase().trim();
        const items = []; let more = false;
        for (let i = this.log.length - 1; i >= 0; i--) {
          const e = this.log[i];
          if (e.i >= before || (fu && e.u !== fu) || (fa && e.a !== fa) || (fw && e.w !== fw) || (from && e.at < from)) continue;
          if (text && !`${e.un} ${e.d} ${e.ct || ''} ${e.f || ''} ${e.t || ''}`.toLowerCase().includes(text)) continue;
          if (items.length >= limit) { more = true; break; }
          items.push(e);
        }
        const actors = {}; for (const e of this.log) actors[e.u] = e.un;
        return Response.json({ items, more, total: this.log.length, actors: Object.entries(actors).map(([id, n]) => ({ id, n })) });
      }
      if (url.pathname === '/img' && request.method === 'POST') {
        const iu = request.headers.get('X-Uid');
        if (!iu || !this.docs.has('users/' + iu)) return Response.json({ error: 'unauthorized' }, { status: 401 });
        const id = [...crypto.getRandomValues(new Uint8Array(16))].map(b => b.toString(16).padStart(2, '0')).join('');
        await this.state.storage.put('img/' + id, { t: request.headers.get('X-Type'), d: await request.arrayBuffer(), by: iu, at: Date.now() });
        return Response.json({ id });
      }
      if (url.pathname.startsWith('/img/') && request.method === 'GET') {
        const r = await this.state.storage.get('img/' + url.pathname.slice(5));
        return r ? new Response(r.d, { headers: { 'Content-Type': r.t } }) : new Response('none', { status: 404 });
      }
      if (url.pathname.startsWith('/allow/')) {
        const id = url.pathname.slice(7); if (!SEG_RE.test(id)) return new Response('bad', { status: 400 });
        return this.docs.has('allow/' + id) ? new Response('ok') : new Response('none', { status: 404 });
      }
      // board API (Worker already verified the session). Reading is public; writing needs a team member.
      const uid = request.headers.get('X-Uid');
      const member = !!uid && this.docs.has('users/' + uid);
      const admin = member && request.headers.get('X-Admin') === '1';
      const path = url.searchParams.get('path');
      if (request.method === 'GET') {
        const me = member ? { id: uid, admin } : null;
        if (Number(url.searchParams.get('v')) === this.v) return Response.json({ v: this.v, same: true, me });
        let data = this.snapshot();
        if (!admin) { const { allow, ...rest } = data; data = rest; }   // the allowed-ID list is only for admins
        if (!member && data.cards) {                                     // "team only" cards never leave the server for the public
          data = { ...data, cards: Object.fromEntries(Object.entries(data.cards).filter(([, c]) => !(c && c.priv))) };
        }
        return Response.json({ v: this.v, data, me });
      }
      if (!member) return Response.json({ error: 'unauthorized' }, { status: 401 });
      const text = request.method === 'DELETE' ? '' : await request.text();
      if (text.length > MAX_BODY) return Response.json({ error: 'too large' }, { status: 413 });
      if (!path) return Response.json({ error: 'path required' }, { status: 400 });
      return await this.mutate(path, request.method === 'DELETE', request.method === 'DELETE' ? null : JSON.parse(text), uid, admin);
    } catch (e) { return Response.json({ error: 'bad request' }, { status: 400 }); }
  }
  // ── activity log ──
  async addLog(uid, e) {
    const now = Date.now(), u = this.docs.get('users/' + uid);
    const rec = { at: now, u: uid, un: u ? u.n : 'Someone', a: e.a, w: e.w, d: trunc(e.d, 160) };
    if (e.c) { rec.c = e.c; rec.ct = trunc(e.ct, 100); }
    if (e.f != null && e.f !== '') rec.f = trunc(e.f);
    if (e.t != null && e.t !== '') rec.t = trunc(e.t);
    if (e.s) rec.s = e.s;
    if (e.a === 'edit') {                       // the same edit repeated within 2 minutes (typing, toggling) updates one entry
      for (let i = this.log.length - 1; i >= 0 && i >= this.log.length - 15; i--) {
        const p = this.log[i];
        if (now - p.at > 120000) break;
        if (p.u === uid && p.a === 'edit' && p.w === rec.w && p.c === rec.c && p.d === rec.d && (p.s || '') === (rec.s || '')) {
          p.at = now; p.n = (p.n || 1) + 1; if (rec.t !== undefined) p.t = rec.t; else delete p.t;
          await this.state.storage.put('log/' + String(p.i).padStart(9, '0'), p); return;
        }
      }
    }
    rec.i = ++this.logN; this.log.push(rec);
    await this.state.storage.put('log/' + String(rec.i).padStart(9, '0'), rec);
    if (this.log.length > MAX_LOG + 200) {      // keep the newest MAX_LOG
      const drop = this.log.splice(0, this.log.length - MAX_LOG);
      await this.state.storage.delete(drop.map(x => 'log/' + String(x.i).padStart(9, '0')));
    }
  }
  // turn a write into a readable log event (null = not worth logging, e.g. reordering)
  describe(seg, rest, del, val, uid) {
    const col = seg[0], id = seg[1], old = this.docs.get(col + '/' + id);
    const meta = this.docs.get('meta');
    if (!(meta && meta.seeded)) return null;            // the one-time starter lists and tags aren't activity
    const listName = k => { const l = this.docs.get('lists/' + k); return l ? l.t : 'a list'; };
    const userName = k => { const x = this.docs.get('users/' + k); return x ? x.n : 'someone'; };
    const tagName = k => { const x = this.docs.get('tags/' + k); return x ? x.n : 'a tag'; };
    if (col === 'lists') {
      if (!rest.length) return del ? { a: 'delete', w: 'list', d: `deleted the list "${trunc(old && old.t, 60)}"` } : (old ? null : { a: 'create', w: 'list', d: `created the list "${trunc(val && val.t, 60)}"` });
      if (rest[0] === 't' && old) return { a: 'edit', w: 'list', d: 'renamed a list', f: old.t, t: val };
      if (rest[0] === 'pos' && old && typeof val === 'number' && typeof old.pos === 'number') {
        let o = 0, n = 0;
        for (const [k, l] of this.docs) if (k.startsWith('lists/') && k !== 'lists/' + id) { if (l.pos < old.pos) o++; if (l.pos < val) n++; }
        return o === n ? null : { a: 'move', w: 'list', d: `moved the list "${trunc(old.t, 60)}" ${n > o ? 'right' : 'left'}`, f: `position ${o + 1}`, t: `position ${n + 1}` };
      }
      return null;
    }
    if (col === 'tags') {
      if (!rest.length) return del ? { a: 'delete', w: 'tag', d: `deleted the tag "${trunc(old && old.n, 60)}"` } : (old ? null : { a: 'create', w: 'tag', d: `created the tag "${trunc(val && val.n, 60)}"` });
      if (rest[0] === 'n' && old) return { a: 'edit', w: 'tag', d: 'renamed a tag', f: old.n, t: val };
      if (rest[0] === 'c' && old) return { a: 'edit', w: 'tag', d: `changed the colour of "${trunc(old.n, 60)}"`, f: old.c, t: val };
      return null;
    }
    if (col === 'users') return del && old ? { a: 'delete', w: 'team', d: `removed ${old.n} from the team` } : null;
    if (col === 'allow') return del ? { a: 'delete', w: 'team', d: `removed Discord ID ${id} from the allowed list` } : { a: 'create', w: 'team', d: `allowed Discord ID ${id}${val && val.n ? ' (' + val.n + ')' : ''} to join` };
    if (col !== 'cards') return null;
    const b = { w: 'card', c: id, ct: old ? old.t : val && val.t };
    if (!rest.length) {
      if (del) return old ? { ...b, a: 'delete', d: 'deleted the card' } : null;
      return old ? null : { ...b, a: 'create', d: `created the card in "${trunc(listName(val && val.list), 60)}"` };
    }
    if (!old) return null;
    const k = rest[0], item = n => old[n] && old[n][rest[1]];
    switch (k) {
      case 't': return { ...b, a: 'edit', d: 'renamed the card', f: old.t, t: val };
      case 'desc': return { ...b, a: 'edit', d: val ? (old.desc ? 'edited the description' : 'added a description') : 'removed the description' };
      case 'list': return { ...b, a: 'move', d: 'moved the card', f: listName(old.list), t: listName(val) };
      case 'pos': {                                    // reordered inside a list (a move to another list already logged itself)
        if (typeof val !== 'number' || typeof old.pos !== 'number') return null;
        const now = Date.now();
        if (this.log.slice(-12).some(e => e.c === id && e.u === uid && e.d === 'moved the card' && now - e.at < 5000)) return null;
        let o = 0, n = 0;
        for (const [k, c] of this.docs) if (k.startsWith('cards/') && k !== 'cards/' + id && c.list === old.list) { if (c.pos < old.pos) o++; if (c.pos < val) n++; }
        return o === n ? null : { ...b, a: 'move', d: `moved the card ${n > o ? 'down' : 'up'} in "${trunc(listName(old.list), 60)}"`, f: `position ${o + 1}`, t: `position ${n + 1}` };
      }
      case 'due': return { ...b, a: 'edit', d: val ? 'set the due date' : 'removed the due date', f: old.due, t: val };
      case 'priv': return { ...b, a: 'edit', d: val ? 'made the card team only' : 'made the card public' };
      case 'as': return rest.length === 2 ? { ...b, a: 'edit', d: del || !val ? `unassigned ${userName(rest[1])}` : `assigned ${userName(rest[1])}`, s: rest[1] } : null;
      case 'tags': return rest.length === 2 ? { ...b, a: 'edit', d: del || !val ? `removed the tag "${trunc(tagName(rest[1]), 60)}"` : `added the tag "${trunc(tagName(rest[1]), 60)}"`, s: rest[1] } : null;
      case 'cl':
        if (rest.length === 2) {
          const it = item('cl');
          if (del) return it ? { ...b, w: 'checklist', a: 'delete', d: 'removed a checklist item', f: it.t } : null;
          return it ? null : { ...b, w: 'checklist', a: 'create', d: 'added a checklist item', t: val && val.t };
        }
        if (rest.length === 3 && item('cl')) {
          if (rest[2] === 'd') return { ...b, w: 'checklist', a: 'edit', d: val ? 'checked off an item' : 'unchecked an item', t: item('cl').t, s: rest[1] };
          if (rest[2] === 't') return { ...b, w: 'checklist', a: 'edit', d: 'edited a checklist item', f: item('cl').t, t: val, s: rest[1] };
        }
        return null;
      case 'cm':
        if (rest.length === 2) {
          const it = item('cm');
          if (del) return it ? { ...b, w: 'comment', a: 'delete', d: 'deleted a comment', f: it.t } : null;
          return it ? null : { ...b, w: 'comment', a: 'create', d: 'commented', t: val && val.t };
        }
        if (rest.length === 3 && rest[2] === 't' && item('cm')) return { ...b, w: 'comment', a: 'edit', d: 'edited a comment', f: item('cm').t, t: val, s: rest[1] };
        return null;
      case 'img': return rest.length === 2 ? { ...b, w: 'image', a: del ? 'delete' : 'create', d: del ? 'removed an image' : 'added an image' } : null;
      default: return null;
    }
  }
  async mutate(path, del, val, uid, admin) {
    const seg = path.split('/');
    if (!COLLECTIONS.includes(seg[0]) || seg.length > 8 || seg.slice(1).some(s => !SEG_RE.test(s) || BAD_SEG.has(s))) throw new Error('bad path');
    if (seg[0] === 'users') {                      // accounts are server-managed; admins may remove someone else
      if (!(admin && del && seg.length === 2 && seg[1] !== uid)) return Response.json({ error: 'forbidden' }, { status: 403 });
      const ak = 'allow/' + seg[1];                // removing someone also takes them off the allowed list
      if (this.docs.has(ak)) { this.docs.delete(ak); await this.state.storage.delete(ak); }
    }
    if (seg[0] === 'allow') {                      // admins manage which Discord IDs may join
      if (!admin || seg.length !== 2 || !ID_RE.test(seg[1])) return Response.json({ error: 'forbidden' }, { status: 403 });
      if (!del) val = { n: String((val && val.n) || '').slice(0, 64), ts: Date.now(), by: uid };
    }
    const isMeta = seg[0] === 'meta';
    if (!isMeta && seg.length < 2) throw new Error('bad path');
    const key = isMeta ? 'meta' : seg[0] + '/' + seg[1];
    const rest = seg.slice(isMeta ? 1 : 2);
    if (seg[0] === 'cards') {                      // the creator is stamped by the server and can't be changed
      if (rest[0] === 'by') return Response.json({ error: 'forbidden' }, { status: 403 });
      if (!rest.length && !del && val && typeof val === 'object') {
        const old = this.docs.get(key);
        if (old) { if (old.by) val.by = old.by; else delete val.by; }   // existing card: keep the original creator
        else { val.by = uid; val.ts = Date.now(); }
        if (old && old.img) val.img = old.img; else delete val.img;      // images are attached one by one, never in a whole-card write
      }
      if (rest[0] === 'img') {                                          // cards/<id>/img/<imageId>
        if (rest.length !== 2 || !IMG_ID_RE.test(rest[1])) return Response.json({ error: 'forbidden' }, { status: 403 });
        if (!del) {
          const card = this.docs.get(key);
          if (!card) return Response.json({ v: this.v, ignored: true });
          if (!(await this.state.storage.get('img/' + rest[1]))) return Response.json({ error: 'unknown image' }, { status: 400 });
          if (!(card.img && card.img[rest[1]]) && Object.keys(card.img || {}).length >= MAX_IMGS_PER_CARD) return Response.json({ error: 'too many images' }, { status: 403 });
          val = { w: Math.min(9999, Math.max(1, Math.round(Number(val && val.w) || 1))), h: Math.min(9999, Math.max(1, Math.round(Number(val && val.h) || 1))), by: uid, at: Date.now() };
        }
      }
      if (del) {                                                        // removing an image or a card also deletes the stored files
        const old = this.docs.get(key);
        if (!rest.length) for (const iid of Object.keys((old && old.img) || {})) await this.state.storage.delete('img/' + iid);
        else if (rest[0] === 'img' && old && old.img && old.img[rest[1]]) await this.state.storage.delete('img/' + rest[1]);
      }
    }
    const ev = this.describe(seg, rest, del, val, uid);
    const writes = {};
    if (!rest.length) {
      if (del) { this.docs.delete(key); await this.state.storage.delete(key); }
      else { if (!isMeta && (typeof val !== 'object' || val === null || Array.isArray(val))) throw new Error('bad value'); this.docs.set(key, val); writes[key] = val; }
    } else {
      let obj = this.docs.get(key);
      if (!obj || typeof obj !== 'object') { if (!isMeta) return Response.json({ v: this.v, ignored: true }); obj = {}; }
      let c = obj;
      for (let i = 0; i < rest.length - 1; i++) { if (!c[rest[i]] || typeof c[rest[i]] !== 'object') c[rest[i]] = {}; c = c[rest[i]]; }
      if (del) delete c[rest[rest.length - 1]]; else c[rest[rest.length - 1]] = val;
      this.docs.set(key, obj); writes[key] = obj;
    }
    this.v++; writes.__v = this.v;
    await this.state.storage.put(writes);
    if (ev) await this.addLog(uid, ev);
    return Response.json({ v: this.v });
  }
}
