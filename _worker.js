// 小手机溯源 · 服务端
// 1) /api/fetch   抓取代理（只读公开网页，比对在浏览器里做）
// 2) 原作登记：只存指纹（数字），不存文件
// 3) 一键查：疑似版本的指纹去所有登记过的原作里找
// 存储：D1，绑定名 DB
const MAX = 8 * 1024 * 1024;
const CORS = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-final-url,content-type,content-disposition', 'access-control-allow-headers': '*', 'access-control-allow-methods': 'GET,POST,OPTIONS' };
const json = (o, s = 200) => new Response(JSON.stringify(o), { status: s, headers: { ...CORS, 'content-type': 'application/json; charset=utf-8' } });
const now = () => Date.now();
async function sha(s) { const h = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(s)); return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join(''); }
const rid = n => { const b = new Uint8Array(n); crypto.getRandomValues(b); return [...b].map(x => x.toString(16).padStart(2, '0')).join(''); };

function bad(host) {
  return /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?$)/i.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local') || host.endsWith('.internal');
}

let ready = false;
async function init(db) {
  if (ready) return;
  await db.batch([
    db.prepare(`CREATE TABLE IF NOT EXISTS works(id TEXT PRIMARY KEY, name TEXT, author TEXT, contact TEXT, kinds TEXT, np INTEGER, nc INTEGER, ni INTEGER, admin TEXT, created INTEGER, hidden INTEGER DEFAULT 0)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS fp(h INTEGER, k TEXT, w TEXT, PRIMARY KEY(k,h,w))`),
    db.prepare(`CREATE INDEX IF NOT EXISTS ix_fp_w ON fp(w)`),
    db.prepare(`CREATE TABLE IF NOT EXISTS rate(k TEXT PRIMARY KEY, n INTEGER, t INTEGER)`)
  ]);
  let ok = true; try { await db.prepare(`ALTER TABLE works ADD COLUMN sk TEXT`).run(); } catch (e) { ok = /duplicate column/i.test(String(e && e.message)); }
  ready = ok;
}
// 每份原作只存一行：每类指纹里取最小的 SK 个做「抽样指纹」，登记只写 1 行，不再按条写指纹表
const SK = 600;
const sketch = a => [...a].sort((x, y) => x - y).slice(0, SK);
const RL = new Map();
async function rate(db, key, max) {
  // 频率限制放在内存里，不写数据库（写数据库会吃掉每天的免费写入额度）
  const k = key + '|' + Math.floor(now() / 3600e3); const n = (RL.get(k) || 0) + 1; RL.set(k, n);
  if (RL.size > 5000) RL.clear();
  if (n > max) throw new Error('操作太频繁了，过一会儿再试');
}

async function api(req, env, p, url) {
  const db = env.DB; if (!db) return json({ error: '服务器还没有绑定数据库' }, 500);
  await init(db);
  const ip = req.headers.get('cf-connecting-ip') || 'x';
  const iph = (await sha('xsj|ip|' + ip)).slice(0, 16);
  try {
    // 登记原作：只存指纹，不存文件
    if (p === '/api/register' && req.method === 'POST') {
      await rate(db, 'reg|' + iph, 20);
      const b = await req.json();
      const name = String(b.name || '').trim().slice(0, 40), author = String(b.author || '').trim().slice(0, 30), contact = String(b.contact || '').trim().slice(0, 60);
      const kinds = String(b.kinds || '').slice(0, 40);
      if (!name || !author) throw new Error('请填作品名和作者');
      const fp = b.fp || {}; const clean = a => [...new Set((Array.isArray(a) ? a : []).map(x => x >>> 0))].slice(0, 30000);
      const P = clean(fp.p), C = clean(fp.c), I = clean(fp.i);
      if (P.length + C.length + I.length < 10) throw new Error('内容太少，登记不了');
      const id = rid(5), admin = rid(9);
      const sk = JSON.stringify({ p: sketch(P), c: sketch(C), i: sketch(I) });
      await db.prepare(`INSERT INTO works(id,name,author,contact,kinds,np,nc,ni,admin,created,sk) VALUES(?,?,?,?,?,?,?,?,?,?,?)`).bind(id, name, author, contact, kinds, P.length, C.length, I.length, await sha('xsj|admin|' + admin), now(), sk).run();
      return json({ id, admin });
    }
    // 一键查：拿疑似版本的指纹去所有登记过的原作里找
    if (p === '/api/lookup' && req.method === 'POST') {
      await rate(db, 'look|' + iph, 200);
      const b = await req.json(); const fp = b.fp || {}; const clean = a => [...new Set((Array.isArray(a) ? a : []).map(x => x >>> 0))].slice(0, 30000);
      const Q = { p: clean(fp.p), c: clean(fp.c), i: clean(fp.i) }; const hits = new Map();
      const QS = { p: new Set(Q.p), c: new Set(Q.c), i: new Set(Q.i) };
      let all; try { all = (await db.prepare(`SELECT id,name,author,contact,kinds,np,nc,ni,created,sk FROM works WHERE hidden=0 ORDER BY created DESC LIMIT 20000`).all()).results; }
      catch (e) { all = (await db.prepare(`SELECT id,name,author,contact,kinds,np,nc,ni,created FROM works WHERE hidden=0 ORDER BY created DESC LIMIT 20000`).all()).results; }
      const legacy = all.filter(x => !x.sk).map(x => x.id);
      // 新登记：用抽样指纹估算原作有多少落在这份里
      for (const x of all) if (x.sk) {
        let S; try { S = JSON.parse(x.sk) } catch (e) { continue }
        const o = {}; for (const k of ['p', 'c', 'i']) { const arr = S[k] || []; const m = arr.filter(h => QS[k].has(h)).length; const n = { p: x.np, c: x.nc, i: x.ni }[k]; o[k] = arr.length ? Math.round(m / arr.length * n) : 0; }
        if (o.p + o.c + o.i) hits.set(x.id, o);
      }
      // 旧登记（改版前的）：还按原来的方法查
      if (legacy.length) for (const k of ['p', 'c', 'i']) for (let i = 0; i < Q[k].length; i += 4000) {
        const rows = (await db.prepare(`SELECT w, COUNT(*) n FROM fp WHERE k=? AND h IN (SELECT value FROM json_each(?)) GROUP BY w`).bind(k, JSON.stringify(Q[k].slice(i, i + 4000))).all()).results;
        for (const r of rows) { const o = hits.get(r.w) || { p: 0, c: 0, i: 0 }; o[k] += r.n; hits.set(r.w, o); }
      }
      const byId = new Map(all.map(x => [x.id, x])); const out = [];
      for (const [w, h] of hits) {
        const x = byId.get(w); if (!x) continue;
        const rate2 = (m, n) => n ? Math.min(1, m / n) : 0;
        const r = { id: x.id, name: x.name, author: x.author, contact: x.contact, kinds: x.kinds, created: x.created,
          prose: rate2(h.p, x.np), code: rate2(h.c, x.nc), img: rate2(h.i, x.ni), mp: h.p, mc: h.c, mi: h.i, np: x.np, nc: x.nc, ni: x.ni,
          ofB: rate2(h.p + h.c + h.i, Q.p.length + Q.c.length + Q.i.length) };
        r.score = Math.max(r.prose, r.code, r.img * .9);
        const m = h.p + h.c + h.i; if ((m >= 6 && (r.score >= .05 || r.ofB >= .2)) || (m >= 3 && r.ofB >= .25)) out.push(r);
      }
      out.sort((a, b) => b.score - a.score || a.created - b.created);
      return json({ results: out.slice(0, 8), registered: all.length });
    }
    // 作者删除自己的登记
    if (p === '/api/unregister' && req.method === 'POST') {
      const b = await req.json(); const w = await db.prepare(`SELECT admin FROM works WHERE id=?`).bind(String(b.id || '')).first();
      if (!w || (await sha('xsj|admin|' + String(b.admin || ''))) !== w.admin) throw new Error('管理口令不对');
      const lg = await db.prepare(`SELECT sk FROM works WHERE id=?`).bind(b.id).first();
      if (lg && !lg.sk) await db.prepare(`DELETE FROM fp WHERE w=?`).bind(b.id).run();
      await db.prepare(`DELETE FROM works WHERE id=?`).bind(b.id).run();
      return json({ ok: true });
    }
    if (p === '/api/stats') { const n = await db.prepare(`SELECT COUNT(*) n FROM works WHERE hidden=0`).first(); return json({ registered: n.n }); }
  } catch (e) { return json({ error: e.message }, 400); }
  return json({ error: 'not found' }, 404);
}


/* ---------------- 原链接扒贩子：用原作的文件指纹去公开索引里找副本 ---------------- */
async function sha256hex(buf) { const h = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join(''); }
async function hunt(u) {
  const base = new URL(u); if (!/^https?:$/.test(base.protocol) || bad(base.hostname)) throw new Error('链接不对');
  const UA = { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 xsj-suyuan/1.0' };
  const r = await fetch(base.toString(), { headers: UA, redirect: 'follow' }); const html = await r.text();
  const origin = new URL(r.url);
  const title = ((html.match(/<title[^>]*>([^<]{2,80})<\/title>/i) || [])[1] || '').trim();
  const srcs = new Set();
  for (const m of html.matchAll(/(?:<(?:script[^>]+src|link[^>]+href)=|["'`])["']?((?:\.?\/)?[\w\/.-]+\.(?:m?js|css)(?:\?[^"'`#\s]*)?)["'`]/gi)) {
    try { const x = new URL(m[1], origin); if (x.hostname === origin.hostname && /\.(m?js|css)(\?|$)/i.test(x.pathname) && !/(vendor|leaflet|react|vue|jquery|bootstrap|polyfill|lodash|katex|highlight|chunk-vendors|runtime|framework|font)/i.test(x.pathname.split('/').pop())) srcs.add(x.toString()); } catch {}
  }
  const files = [];
  for (const s of [...srcs].slice(0, 12)) {
    try { const fr = await fetch(s, { headers: UA }); if (!fr.ok) continue; const b = await fr.arrayBuffer(); if (b.byteLength < 2000) continue; files.push({ url: s, name: new URL(s).pathname.split('/').pop(), sha: await sha256hex(b) }); } catch {}
  }
  files.push({ url: origin.toString(), name: '首页', sha: await sha256hex(new TextEncoder().encode(html)) });
  const own = origin.hostname.replace(/^www\./, '');
  const found = new Map();
  const q = async (query, why) => {
    try {
      const d = await fetch('https://urlscan.io/api/v1/search/?size=100&q=' + encodeURIComponent(query), { headers: { accept: 'application/json' } }).then(x => x.json());
      for (const it of d.results || []) {
        const host = ((it.page && it.page.domain) || '').toLowerCase(); if (!host || host === own || host.endsWith('.' + own)) continue;
        const o = found.get(host) || { host, url: (it.task && it.task.url) || (it.page && it.page.url) || '', last: 0, why: new Set(), n: 0 };
        const t = Date.parse((it.task && it.task.time) || '') || 0; if (t > o.last) { o.last = t; o.url = (it.page && it.page.url) || o.url; }
        o.why.add(why); o.n++; found.set(host, o);
      }
      return (d.results || []).length;
    } catch { return 0; }
  };
  for (const f of files) await q('hash:' + f.sha, '用了同一份 ' + f.name);
  if (title && title.length >= 2) await q('page.title:"' + title.replace(/"/g, '') + '"', '标题一样「' + title + '」');
  const list = [...found.values()].map(o => ({ host: o.host, url: o.url, last: o.last, why: [...o.why], n: o.n, strong: [...o.why].some(w => w.startsWith('用了同一份')) }))
    .sort((a, b) => (b.strong - a.strong) || (b.why.length - a.why.length) || (b.last - a.last)).slice(0, 30);
  return { origin: origin.toString(), title, files: files.map(f => ({ name: f.name, sha: f.sha.slice(0, 12) })), candidates: list };
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url); const p = url.pathname;
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (p === '/api/fetch') {
      let t;
      try { t = new URL(url.searchParams.get('u') || ''); } catch { return new Response('链接不对', { status: 400, headers: CORS }); }
      if (!/^https?:$/.test(t.protocol) || bad(t.hostname)) return new Response('不支持这个地址', { status: 400, headers: CORS });
      try {
        const r = await fetch(t.toString(), { redirect: 'follow', headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 xsj-suyuan/1.0' } });
        const len = +r.headers.get('content-length') || 0; if (len > MAX) return new Response('文件太大', { status: 413, headers: CORS });
        const buf = await r.arrayBuffer(); if (buf.byteLength > MAX) return new Response('文件太大', { status: 413, headers: CORS });
        return new Response(buf, { status: r.status, headers: { ...CORS, 'content-type': r.headers.get('content-type') || 'application/octet-stream', 'x-final-url': r.url, 'cache-control': 'no-store' } });
      } catch (e) { return new Response('抓取失败：' + e.message, { status: 502, headers: CORS }); }
    }
    if (p === '/api/hunt') { try { return json(await hunt(url.searchParams.get('u') || '')); } catch (e) { return json({ error: e.message }, 400); } }
    if (p.startsWith('/api/')) return api(req, env, p, url);
    return env.ASSETS.fetch(req);
  }
};
