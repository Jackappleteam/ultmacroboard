// Ult Macro Board – Cloudflare Worker + Durable Object backend with Discord OAuth2 login.
//
// Secrets (wrangler secret put <NAME>):
//   DISCORD_CLIENT_ID, DISCORD_CLIENT_SECRET   – from the Discord developer portal
// Vars (wrangler.toml):
//   ADMIN_DISCORD_IDS                           – comma separated Discord IDs; admins can always sign in, manage the allowed-ID list and remove accounts
//
// Everyone can VIEW the board (read-only, no login). Only team members can edit: existing members, admins,
// and anyone whose Discord ID an admin added to the allowed list (Team dialog) once they sign in with Discord.
// Cards marked "Team only" (priv: true) are filtered out on the server for everyone who isn't a team member.

const SITES = ['https://jackappleteam.github.io/ultmacroboard/', 'http://localhost:8000/'];
const ORIGINS = ['https://jackappleteam.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000'];
const COLLECTIONS = ['lists', 'cards', 'tags', 'users', 'allow', 'meta'];
const ID_RE = /^[0-9]{15,25}$/;
const SESSION_MS = 14 * 864e5;
const MAX_BODY = 64 * 1024;
const BAD_SEG = new Set(['__proto__', 'constructor', 'prototype']);
const SEG_RE = /^[A-Za-z0-9_-]{1,64}$/;
const enc = new TextEncoder(), dec = new TextDecoder();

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
    this.state = state; this.docs = new Map(); this.v = 1; this.cache = null;
    state.blockConcurrencyWhile(async () => {
      for (const [k, val] of await state.storage.list()) { if (k === '__v') this.v = val; else this.docs.set(k, val); }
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
        this.docs.set(key, rec); this.v++;
        await this.state.storage.put({ [key]: rec, __v: this.v });
        return Response.json(rec);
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
      }
    }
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
    return Response.json({ v: this.v });
  }
}
