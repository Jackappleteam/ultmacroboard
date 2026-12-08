// Ult Macro Board – Cloudflare Worker + Durable Object backend.
// Secret required:  ACCESS_CODE   (set with: npx wrangler secret put ACCESS_CODE)

const ORIGINS = ['https://jackappleteam.github.io', 'http://localhost:8000', 'http://127.0.0.1:8000'];
const COLLECTIONS = ['lists', 'cards', 'tags', 'members', 'meta'];
const SESSION_MS = 14 * 864e5;
const MAX_BODY = 64 * 1024;
const BAD_SEG = new Set(['__proto__', 'constructor', 'prototype']);
const SEG_RE = /^[A-Za-z0-9_-]{1,64}$/;
const enc = new TextEncoder();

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

const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
async function hmac(secret, msg) {
  const key = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(msg)));
}
function safeEq(a, b) {
  if (a.length !== b.length) return false;
  let r = 0; for (let i = 0; i < a.length; i++) r |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return r === 0;
}
async function verify(env, token) {
  const [exp, sig] = String(token || '').split('.');
  if (!exp || !sig || !(Number(exp) > Date.now())) return false;
  return safeEq(sig, await hmac('umb:' + env.ACCESS_CODE, 'exp:' + exp));
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const origin = req.headers.get('Origin');
    if (origin && !ORIGINS.includes(origin)) return new Response('Forbidden', { status: 403 });
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req) });
    if (!env.ACCESS_CODE) return json(req, { error: 'ACCESS_CODE secret is not set on the Worker' }, 500);

    if (url.pathname === '/api/login' && req.method === 'POST') {
      let body; try { body = await req.json(); } catch { return json(req, { error: 'bad request' }, 400); }
      const code = String(body.code || '').slice(0, 200);
      const ok = safeEq(await hmac('cmp', code), await hmac('cmp', env.ACCESS_CODE));
      if (!ok) { await new Promise(r => setTimeout(r, 500)); return json(req, { error: 'wrong code' }, 401); }
      const exp = Date.now() + SESSION_MS;
      return json(req, { token: exp + '.' + await hmac('umb:' + env.ACCESS_CODE, 'exp:' + exp), exp });
    }

    if (url.pathname === '/api/board') {
      const auth = req.headers.get('Authorization') || '';
      if (!(await verify(env, auth.replace(/^Bearer /, '')))) return json(req, { error: 'unauthorized' }, 401);
      const stub = env.BOARD.get(env.BOARD.idFromName('main'));
      const res = await stub.fetch(req.url, { method: req.method, body: ['GET', 'DELETE'].includes(req.method) ? undefined : await req.text() });
      return new Response(res.body, { status: res.status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...corsHeaders(req) } });
    }
    return json(req, { error: 'not found' }, 404);
  }
};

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
      else { const [c, id] = k.split('/'); (data[c] ||= {})[id] = val; }
    }
    this.cache = { v: this.v, data };
    return data;
  }
  async fetch(request) {
    const url = new URL(request.url); const path = url.searchParams.get('path');
    try {
      if (request.method === 'GET') {
        if (Number(url.searchParams.get('v')) === this.v) return Response.json({ v: this.v, same: true });
        return Response.json({ v: this.v, data: this.snapshot() });
      }
      const text = request.method === 'DELETE' ? '' : await request.text();
      if (text.length > MAX_BODY) return Response.json({ error: 'too large' }, { status: 413 });
      if (request.method === 'PUT' && !path) return await this.replaceAll(JSON.parse(text));
      if (!path) return Response.json({ error: 'path required' }, { status: 400 });
      return await this.mutate(path, request.method === 'DELETE', request.method === 'DELETE' ? null : JSON.parse(text));
    } catch (e) { return Response.json({ error: 'bad request' }, { status: 400 }); }
  }
  async mutate(path, del, val) {
    const seg = path.split('/');
    if (!COLLECTIONS.includes(seg[0]) || seg.length > 8 || seg.slice(1).some(s => !SEG_RE.test(s) || BAD_SEG.has(s))) throw new Error('bad path');
    const isMeta = seg[0] === 'meta';
    if (!isMeta && seg.length < 2) throw new Error('bad path');
    const key = isMeta ? 'meta' : seg[0] + '/' + seg[1];
    const rest = seg.slice(isMeta ? 1 : 2);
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
  async replaceAll(doc) {
    if (!doc || typeof doc !== 'object') throw new Error('bad doc');
    const entries = {};
    for (const c of Object.keys(doc)) {
      if (!COLLECTIONS.includes(c)) throw new Error('bad doc');
      if (c === 'meta') entries.meta = doc.meta;
      else for (const [id, o] of Object.entries(doc[c] || {})) { if (!SEG_RE.test(id) || BAD_SEG.has(id)) throw new Error('bad id'); entries[c + '/' + id] = o; }
    }
    await this.state.storage.deleteAll();
    this.docs = new Map(Object.entries(entries)); this.v++;
    const all = { ...entries, __v: this.v }; const ks = Object.keys(all);
    for (let i = 0; i < ks.length; i += 100) await this.state.storage.put(Object.fromEntries(ks.slice(i, i + 100).map(k => [k, all[k]])));
    return Response.json({ v: this.v });
  }
}
