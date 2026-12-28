/* 小手机溯源 · 二传 二改 二贩扫描
 * MIT License · https://github.com/pluie733/xsj-suyuan
 * 所有比对都在浏览器本地完成；/api/fetch 只负责读取公开网页上的文件。
 */
(function () {
'use strict';
const $ = (s, r = document) => r.querySelector(s);
const $$ = (s, r = document) => [...r.querySelectorAll(s)];
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const LIMIT = { files: 120, bytes: 40 * 1024 * 1024, tokens: 1500000 };
const TEXT_EXT = /\.(html?|m?js|css|less|scss|json|txt|md|svg|webmanifest|yaml|yml)$/i;
const IMG_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|ico)$/i;
// 常见公共库：两边都用同一个库不算搬运
const LIB_RE = /(jquery|vue(\.global|\.runtime)?(\.prod)?(\.min)?\.js|react(-dom)?(\.production)?|lodash|three(\.module)?(\.min)?\.js|chart(\.umd)?(\.min)?\.js|swiper|howler|peerjs|jszip|marked|katex|highlight|dayjs|moment|axios|gsap|anime(\.min)?\.js|tailwind|bootstrap|font-?awesome|html2canvas|qrcode|crypto-js|localforage|dexie|pako|sortable|hammer|animate\.css|normalize\.css|leaflet|echarts|socket\.io|firebase|supabase)/i;
const CDN_RE = /(cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|cdn\.bootcdn\.net|cdn\.staticfile|lib\.baomitu|fonts\.googleapis|fonts\.gstatic|code\.jquery|cdn\.tailwindcss|esm\.sh|ajax\.googleapis)/i;

/* ---------------- 读取：链接 ---------------- */
async function proxied(u) {
  const r = await fetch('/api/fetch?u=' + encodeURIComponent(u));
  if (!r.ok) { const t = (await r.text()).slice(0, 200); const msg = r.status === 404 ? '网站已经下线或删掉了（404）' : r.status === 401 || r.status === 403 ? '网站挡住了外部访问，或者要登录（' + r.status + '）' : r.status === 410 ? '网站已经删掉了（410）' : r.status >= 500 ? '对方服务器出错（' + r.status + '）' : /^</.test(t) ? '打不开（' + r.status + '）' : (t.slice(0, 80) || 'HTTP ' + r.status); const e = new Error(msg); e.status = r.status; throw e; }
  return { buf: await r.arrayBuffer(), type: r.headers.get('content-type') || '', final: r.headers.get('x-final-url') || u };
}
const dec = b => new TextDecoder('utf-8').decode(b);

async function crawl(start, tick) {
  const files = []; const seen = new Set(); let bytes = 0; const libs = [];
  const queue = [{ u: start, kind: 'page' }];
  while (queue.length && files.length < LIMIT.files && bytes < LIMIT.bytes) {
    const { u, kind } = queue.shift();
    let key; try { key = new URL(u).href.split('#')[0]; } catch { continue; }
    if (seen.has(key)) continue; seen.add(key);
    const name = key;
    if ((LIB_RE.test(key) || CDN_RE.test(key)) && kind !== 'page') { libs.push(key); continue; }
    tick('读取 ' + short(key));
    let got; try { got = await proxied(key); } catch (e) { if (kind === 'page') throw new Error('打不开这个链接：' + e.message); continue; }
    bytes += got.buf.byteLength;
    const isImg = /^image\//.test(got.type) && !/svg/.test(got.type) || IMG_EXT.test(key);
    if (isImg) { files.push({ name, buf: got.buf, img: true }); continue; }
    const text = dec(got.buf);
    files.push({ name, text });
    const base = got.final || key;
    for (const ref of refs(text, base, kind === 'page' || /html/.test(got.type))) {
      if (!seen.has(ref)) queue.push({ u: ref, kind: 'res' });
    }
  }
  return { files, libs };
}
function refs(text, base, isHtml) {
  const out = new Set(); const add = s => { try { if (!s || /^(data:|blob:|javascript:|mailto:|#)/i.test(s)) return; out.add(new URL(s, base).href.split('#')[0]); } catch {} };
  if (isHtml) {
    const d = new DOMParser().parseFromString(text, 'text/html');
    d.querySelectorAll('script[src]').forEach(e => add(e.getAttribute('src')));
    d.querySelectorAll('link[href]').forEach(e => { const rel = (e.getAttribute('rel') || '').toLowerCase(); if (/stylesheet|icon|manifest|preload|modulepreload|apple-touch/.test(rel)) add(e.getAttribute('href')); });
    d.querySelectorAll('img[src],source[src],video[poster]').forEach(e => add(e.getAttribute('src') || e.getAttribute('poster')));
    d.querySelectorAll('iframe[src]').forEach(e => add(e.getAttribute('src')));
  }
  // CSS url()、JS 里的 import 和资源路径
  for (const m of text.matchAll(/url\(\s*['"]?([^'")]+)['"]?\s*\)/g)) add(m[1]);
  for (const m of text.matchAll(/(?:import\s*(?:[\w*{}\s,]+from\s*)?|import\()\s*['"]([^'"]+\.m?js)['"]/g)) add(m[1]);
  for (const m of text.matchAll(/['"`]((?:\.{0,2}\/)?[\w\-./]+\.(?:png|jpe?g|webp|gif|m?js|css|json))['"`]/gi)) add(m[1]);
  return [...out].filter(u => /^https?:/.test(u)).slice(0, 200);
}
const short = u => { try { const x = new URL(u); return x.host + x.pathname; } catch { return u; } };

/* ---------------- 读取：文件 / zip ---------------- */
async function readLocal(list, tick) {
  const files = []; const libs = []; const meta = [];
  for (const f of list) {
    tick('读取 ' + f.name);
    const buf = await f.arrayBuffer();
    if (/\.zip$/i.test(f.name)) { const zs = await unzip(buf); zipMeta(zs, f.name, meta); for (const z of zs) { if (/^docProps\/core\.xml$/.test(z.name)) docMeta(dec(z.buf), f.name, meta); if (/\.docx$/i.test(z.name)) files.push({ name: z.name, text: await docxText(z.buf), prose: true }); else push(z.name, z.buf); } }
    else if (/\.docx$/i.test(f.name)) { files.push({ name: f.name, text: await docxText(buf), prose: true }); try { const zs = await unzip(buf); const c = zs.find(z => z.name === 'docProps/core.xml'); if (c) docMeta(dec(c.buf), f.name, meta); } catch {} }
    else push(f.name, buf);
  }
  function push(name, buf) {
    if (files.length >= LIMIT.files) return;
    if (/(^|\/)(__MACOSX|\.git|node_modules)\//.test(name)) return;
    if (LIB_RE.test(name.split('/').pop())) { libs.push(name); return; }
    if (IMG_EXT.test(name)) files.push({ name, buf, img: true });
    else if (TEXT_EXT.test(name)) files.push({ name, text: dec(buf) });
  }
  return { files, libs, meta };
}
function zipMeta(zs, name, meta) {
  if (zs.comment) meta.push({ kind: 'zip 备注', val: zs.comment.slice(0, 80), file: name });
  const ts = (zs.times || []).filter(d => d.getFullYear() > 1990).sort((a, b) => b - a);
  if (ts.length) { const fmt = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`; meta.push({ kind: '压缩包里最后改动的时间', val: fmt(ts[0]), ctx: '最早 ' + fmt(ts[ts.length - 1]) + '，按打包那台电脑的时钟', file: name }); }
}
function docMeta(xml, name, meta) {
  for (const [tag, kind] of [['dc:creator', '文档作者'], ['cp:lastModifiedBy', '最后修改人'], ['dcterms:modified', '文档修改时间']]) { const m = xml.match(new RegExp('<' + tag + '[^>]*>([^<]{1,80})</' + tag + '>')); if (m) meta.push({ kind, val: m[1], file: name }); }
}
async function unzip(buf) {
  const v = new DataView(buf); const u8 = new Uint8Array(buf); const out = [];
  let e = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('zip 读不出来');
  const n = v.getUint16(e + 10, true); let p = v.getUint32(e + 16, true);
  const cmLen = v.getUint16(e + 20, true); out.comment = cmLen ? new TextDecoder().decode(u8.subarray(e + 22, e + 22 + cmLen)) : ''; out.times = [];
  for (let k = 0; k < n; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
    const dt = v.getUint16(p + 12, true), dd = v.getUint16(p + 14, true);
    out.times.push(new Date(1980 + (dd >> 9), ((dd >> 5) & 15) - 1, dd & 31, dt >> 11, (dt >> 5) & 63, (dt & 31) * 2));
    const nl = v.getUint16(p + 28, true), xl = v.getUint16(p + 30, true), cl = v.getUint16(p + 32, true), lo = v.getUint32(p + 42, true);
    const name = new TextDecoder().decode(u8.subarray(p + 46, p + 46 + nl));
    p += 46 + nl + xl + cl;
    if (name.endsWith('/')) continue;
    const ln = v.getUint16(lo + 26, true), lx = v.getUint16(lo + 28, true);
    const data = u8.subarray(lo + 30 + ln + lx, lo + 30 + ln + lx + csize);
    let raw;
    if (method === 0) raw = data.slice().buffer;
    else if (method === 8) {
      if (typeof DecompressionStream === 'undefined') throw new Error('这个浏览器不能解压 zip，请换新版 Safari / Chrome，或者直接传解压后的文件');
      raw = await new Response(new Blob([data]).stream().pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
    } else continue;
    out.push({ name, buf: raw });
  }
  return out;
}

/* ---------------- 代码指纹 ---------------- */
const KW = new Set('break case catch class const continue debugger default delete do else export extends finally for function if import in instanceof let new return super switch this throw try typeof var void while with yield async await of null true false undefined NaN Infinity document window localStorage sessionStorage console JSON Math Date Array Object String Number Promise fetch setTimeout setInterval requestAnimationFrame addEventListener querySelector querySelectorAll getElementById innerHTML textContent style classList length push map filter forEach'.split(' '));
const TOK = /[A-Za-z_$][\w$]*|\d+(?:\.\d+)?|"(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`(?:[^`\\]|\\.)*`|[\u3400-\u9fff]+|[^\s\w\u3400-\u9fff]/g;
function stripComments(t, name) {
  if (/\.css$/i.test(name)) return t.replace(/\/\*[\s\S]*?\*\//g, ' ');
  t = t.replace(/<!--[\s\S]*?-->/g, ' ');
  return t.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:\\'"`\w])\/\/[^\n]*/g, '$1');
}
function tokenize(file) {
  const src = stripComments(file.text, file.name);
  const toks = [], norm = [], pos = [];
  for (const m of src.matchAll(TOK)) {
    const s = m[0]; toks.push(s); pos.push(m.index);
    const c = s.charCodeAt(0);
    if (/^[A-Za-z_$]/.test(s)) norm.push(KW.has(s) ? s : 'V');
    else if (c === 34 || c === 39 || c === 96) norm.push('S');
    else if (c >= 48 && c <= 57) norm.push('N');
    else if (c >= 0x3400) norm.push('C');
    else norm.push(s);
  }
  return { toks, norm, pos, src };
}
function idsOf(arr, dict) { const o = new Int32Array(arr.length); for (let i = 0; i < arr.length; i++) { let v = dict.get(arr[i]); if (v === undefined) { v = dict.size + 1; dict.set(arr[i], v); } o[i] = v; } return o; }
function kgrams(ids, k) {
  const n = ids.length - k + 1; if (n <= 0) return new Uint32Array(0);
  const out = new Uint32Array(n); const P = 1000003; let pk = 1; for (let i = 0; i < k - 1; i++) pk = Math.imul(pk, P);
  let h = 0; for (let i = 0; i < k; i++) h = (Math.imul(h, P) + ids[i]) | 0;
  out[0] = h >>> 0;
  for (let i = 1; i < n; i++) { h = (h - Math.imul(ids[i - 1], pk)) | 0; h = (Math.imul(h, P) + ids[i + k - 1]) | 0; out[i] = h >>> 0; }
  return out;
}
function codeCompare(A, B, mode, k, dict) {
  const setB = new Set(); let totalB = 0;
  for (const f of B) { const g = kgrams(idsOf(f.tk[mode], dict), k); totalB += g.length; for (const h of g) setB.add(h); }
  const setA = new Set(); let hitA = 0, totA = 0; const regions = [];
  for (const f of A) {
    const g = kgrams(idsOf(f.tk[mode], dict), k); totA += g.length;
    const cov = new Uint8Array(f.tk.toks.length);
    for (let i = 0; i < g.length; i++) { setA.add(g[i]); if (setB.has(g[i])) { hitA++; cov.fill(1, i, i + k); } }
    // 合并连续命中区域
    let s = -1;
    for (let i = 0; i <= cov.length; i++) {
      if (i < cov.length && cov[i]) { if (s < 0) s = i; }
      else if (s >= 0) { regions.push({ file: f.name, a: f.tk.pos[s], b: f.tk.pos[i - 1] + f.tk.toks[i - 1].length, n: i - s, src: f.tk.src }); s = -1; }
    }
  }
  let hitB = 0; for (const h of setB) if (setA.has(h)) hitB++;
  return { inB: totA ? hitA / totA : 0, ofB: setB.size ? hitB / setB.size : 0, regions: regions.sort((x, y) => y.n - x.n), totA, totalB };
}

/* ---------------- 文案 / 字符串 ---------------- */
function phrases(files) {
  const s = new Map();
  for (const f of files) {
    const t = f.text;
    for (const m of t.matchAll(/[\u3400-\u9fff][\u3400-\u9fff\u3000-\u303f\uff00-\uffef0-9A-Za-z ·…—~～]{5,}/g)) {
      const p = m[0].trim(); if ((p.match(/[\u3400-\u9fff]/g) || []).length >= 6) s.set(p, f.name);
    }
    for (const m of t.matchAll(/["'`]([^"'`\n\\]{12,200})["'`]/g)) { const p = m[1].trim(); if (/[a-z]/i.test(p) && !/^[\w\-./:?=&%#]+$/.test(p)) s.set(p, f.name); }
  }
  return s;
}
function markers(files) {
  const s = new Map(); const take = (x, why) => { if (x && x.length >= 5 && !s.has(x)) s.set(x, why); };
  for (const f of files) {
    const t = f.text;
    for (const m of t.matchAll(/(?:localStorage|sessionStorage)\.(?:getItem|setItem|removeItem)\(\s*['"`]([^'"`]+)['"`]/g)) take(m[1], '存储键');
    for (const m of t.matchAll(/(?:indexedDB\.open|caches\.open)\(\s*['"`]([^'"`]+)['"`]/g)) take(m[1], '数据库名');
    for (const m of t.matchAll(/(?:function\s+|(?:const|let|var)\s+)([A-Za-z_$][\w$]{6,})/g)) take(m[1], '函数/变量');
    for (const m of t.matchAll(/--([\w-]{5,})\s*:/g)) take('--' + m[1], 'CSS 变量');
    for (const m of t.matchAll(/(?:class|id)=["']([^"']+)["']/g)) for (const c of m[1].split(/\s+/)) if (/^[a-z][\w-]{5,}$/i.test(c)) take(c, '类名/ID');
    for (const m of t.matchAll(/\.([a-z][\w-]{5,})\s*[{,:]/gi)) take(m[1], '类名');
  }
  const COMMON = /^(container|wrapper|button|header|footer|content|active|hidden|visible|disabled|selected|loading|display|position|transform|transition|opacity|function|return|default|undefined|document|onclick|onload|innerHTML|textContent|addEventListener|setTimeout|preventDefault|stopPropagation|navigator|location|response|request|message|messages|settings|setting|wrapper|toggle|overlay|modal|dialog|close|status|avatar|title|input|images?|player|playing|current|section|item|items|list|main|page|pages|screen|update|render|result|value|values|index|options?|config|data|state|handle\w*|click\w*|show\w*|hide\w*|init\w*|get\w*|set\w*|load\w*|save\w*|create\w*|remove\w*|delete\w*|format\w*|parse\w*|update\w*|open\w*|close\w*|toggle\w*)$/i;
  for (const k of [...s.keys()]) if (COMMON.test(k)) s.delete(k);
  return s;
}
function authorLines(files) {
  const out = new Set();
  for (const f of files) for (const m of f.text.matchAll(/[^\n<>]{0,24}(?:作者|原作|原创|署名|版权|©|copyright|@author|made by|designed by|by\s*[@：:])[^\n<>]{0,40}/gi)) {
    const p = m[0].replace(/\s+/g, ' ').trim(); if (p.length >= 4 && p.length < 90) out.add(p);
  }
  return out;
}
const SALE = [
  ['卡密', /卡密/g], ['激活码', /激活码/g], ['授权码', /授权码/g], ['兑换码', /兑换码/g], ['购买', /购买/g], ['付费', /付费/g], ['收费', /收费/g],
  ['售价/价格', /(售价|价格|定价|原价|特价)/g], ['金额', /[¥￥]\s?\d+|\d+(\.\d+)?\s?(元|块)(?![\u4e00-\u9fff]{0,1}素)/g],
  ['闲鱼', /闲鱼|xianyu/gi], ['淘宝', /淘宝|taobao/gi], ['拼多多', /拼多多/g], ['微店', /微店/g], ['发卡网', /发卡/g], ['爱发电', /爱发电|afdian/gi],
  ['加QQ', /(加|➕|\+)\s?(q|Q|扣|企鹅)|QQ\s?[:：]?\s?\d{6,11}/g], ['加微信', /(加|➕|\+)\s?(v|V|vx|VX|微信|wx|WX)|(vx|VX|wx|微信号)\s?[:：]\s?[\w-]{5,}/g],
  ['收款', /收款|付款码|支付宝|微信支付/g], ['售后', /售后|退款/g], ['代理', /代理价|招代理|分销/g]
];
function saleSignals(files) {
  const m = new Map();
  for (const f of files) for (const [k, re] of SALE) for (const x of f.text.matchAll(re)) {
    const i = x.index; const near = f.text.slice(Math.max(0, i - 24), i + x[0].length + 24); if (/免费|不收|别信|是假的|骗子|禁止|严禁|不要|不得|二卖|倒卖|二传|二改/.test(near)) continue; const ctx = f.text.slice(Math.max(0, i - 18), i + x[0].length + 18).replace(/\s+/g, ' ');
    if (!m.has(k)) m.set(k, []); const a = m.get(k); const key = ctx.replace(/[^\u3400-\u9fff\w]/g, '').slice(4, 24); if (a.length < 3 && !a.some(y => y.key === key)) a.push({ file: f.name, ctx, key });
  }
  return m;
}

/* ---------------- 图片 ---------------- */
async function sha(buf) { const h = await crypto.subtle.digest('SHA-256', buf); return [...new Uint8Array(h)].map(b => b.toString(16).padStart(2, '0')).join(''); }
async function imgInfo(f) {
  const out = { name: f.name, sha: await sha(f.buf), d: null, thumb: null };
  try {
    const bmp = await createImageBitmap(new Blob([f.buf]));
    const c = document.createElement('canvas'); c.width = 9; c.height = 8; const x = c.getContext('2d', { willReadFrequently: true });
    x.drawImage(bmp, 0, 0, 9, 8); const p = x.getImageData(0, 0, 9, 8).data;
    const g = []; for (let i = 0; i < 72; i++) g.push(p[i * 4] * .3 + p[i * 4 + 1] * .59 + p[i * 4 + 2] * .11);
    let bits = []; for (let y = 0; y < 8; y++) for (let xx = 0; xx < 8; xx++) bits.push(g[y * 9 + xx] > g[y * 9 + xx + 1] ? 1 : 0);
    // 太单调的图（纯色、透明）不参与相似判断
    const sd = Math.sqrt(g.reduce((s, v, _, a) => s + (v - a.reduce((q, w) => q + w, 0) / a.length) ** 2, 0) / g.length);
    out.d = sd > 6 ? bits : null;
    const t = document.createElement('canvas'); const r = Math.min(1, 160 / Math.max(bmp.width, bmp.height)); t.width = Math.max(1, bmp.width * r | 0); t.height = Math.max(1, bmp.height * r | 0);
    t.getContext('2d').drawImage(bmp, 0, 0, t.width, t.height); out.thumb = t.toDataURL('image/jpeg', .7);
    out.w = bmp.width; out.h = bmp.height; bmp.close && bmp.close();
  } catch {}
  return out;
}
const ham = (a, b) => { let n = 0; for (let i = 0; i < 64; i++) n += a[i] !== b[i]; return n; };


/* ---------------- 世界书 / 人设 / 美化 / 文字 ---------------- */
function b64buf(s) { const bin = atob(s.replace(/\s+/g, '')); const u = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i); return u.buffer; }
function utf8b64(s) { try { return new TextDecoder().decode(new Uint8Array(b64buf(s))); } catch { return ''; } }
// PNG 角色卡：tEXt / iTXt 里的 chara、ccv3
function pngCard(buf) {
  const u = new Uint8Array(buf); if (u.length < 16 || u[0] !== 0x89 || u[1] !== 0x50) return null;
  const v = new DataView(buf); let p = 8; let found = null;
  while (p + 8 < u.length) {
    const len = v.getUint32(p); const type = String.fromCharCode(u[p + 4], u[p + 5], u[p + 6], u[p + 7]);
    if (type === 'tEXt' || type === 'iTXt') {
      const d = u.subarray(p + 8, p + 8 + len); const z = d.indexOf(0); const key = new TextDecoder('latin1').decode(d.subarray(0, z));
      if (/^(chara|ccv3)$/i.test(key)) {
        let txt;
        if (type === 'tEXt') txt = new TextDecoder('latin1').decode(d.subarray(z + 1));
        else { let q = z + 3; q = d.indexOf(0, q) + 1; q = d.indexOf(0, q) + 1; txt = new TextDecoder().decode(d.subarray(q)); }
        const js = utf8b64(txt.trim()); if (js) { found = js; if (/ccv3/i.test(key)) break; }
      }
    }
    if (type === 'IEND') break; p += 12 + len;
  }
  return found;
}
const CHAR_FIELDS = { name: '名字', description: '描述', personality: '性格', scenario: '场景', first_mes: '开场白', mes_example: '对话示例', system_prompt: '系统提示词', post_history_instructions: '后置指令', alternate_greetings: '备选开场白', creator_notes: '作者备注', tags: '标签' };
// 把 JSON 拆成：文字、世界书条目、人设字段、内嵌图片
function expandJSON(f, out) {
  let j; try { j = JSON.parse(f.text); } catch { return; }
  const prose = []; let imgs = 0;
  const walk = (x, k, depth) => {
    if (depth > 40) return;
    if (typeof x === 'string') {
      const m = x.match(/^data:image\/(png|jpe?g|webp|gif);base64,(.+)$/s);
      if (m && imgs < 60) { try { out.extraImgs.push({ name: f.name + ' › ' + (k || '图片') + ' #' + (++imgs), buf: b64buf(m[2]), img: true }); } catch {} return; }
      if (x.length >= 4 && /[\u3400-\u9fff]|[a-z]{3,}\s[a-z]{3,}/i.test(x) && !/^https?:\/\//.test(x)) prose.push(x);
      return;
    }
    if (Array.isArray(x)) { x.forEach((y, i) => walk(y, k, depth + 1)); return; }
    if (x && typeof x === 'object') {
      // 世界书条目
      const keys = x.key || x.keys || x.keywords || x.primary_keys;
      const content = x.content ?? x.entry ?? x.text;
      if (keys !== undefined && typeof content === 'string') {
        out.entries.push({ id: String(x.uid ?? x.id ?? x.displayIndex ?? out.entries.length), name: x.comment || x.name || x.title || '', keys: (Array.isArray(keys) ? keys : String(keys).split(/[,，、]/)).map(s => String(s).trim()).filter(Boolean), content, file: f.name });
      }
      // 人设卡
      const c = x.data && typeof x.data === 'object' && (x.data.first_mes !== undefined || x.data.description !== undefined) ? x.data : x;
      if (c === x && (x.first_mes !== undefined || (x.description !== undefined && (x.personality !== undefined || x.scenario !== undefined)))) {
        for (const fk in CHAR_FIELDS) if (c[fk] !== undefined && c[fk] !== '') { const v = Array.isArray(c[fk]) ? c[fk].join('\n') : String(c[fk]); if (!out.fields[fk]) out.fields[fk] = v; }
        if (c.creator) out.ids.push({ kind: '角色卡作者', id: String(c.creator), ctx: 'creator: ' + c.creator, file: f.name });
      }
      for (const kk in x) walk(x[kk], kk, depth + 1);
    }
  };
  walk(j, '', 0);
  if (prose.length) out.extraText.push({ name: f.name + ' › 文字', text: prose.join('\n'), prose: true });
}
function docxText(buf) { return unzip(buf).then(zs => { const d = zs.find(z => z.name === 'word/document.xml'); if (!d) return ''; return dec(d.buf).replace(/<\/w:p>/g, '\n').replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').replace(/&quot;/g, '"'); }); }

async function enrich(side) {
  const out = { entries: [], fields: {}, ids: [], extraText: [], extraImgs: [] };
  for (const f of side.files) {
    if (f.img && /png/i.test(f.name.split('?')[0].split('.').pop() || 'png')) {
      const js = pngCard(f.buf); if (js) { const jf = { name: f.name + ' › 角色卡', text: js }; out.extraText.push(jf); expandJSON(jf, out); }
    } else if (!f.img && (/\.json$/i.test(f.name) || /^\s*[\[{]/.test(f.text) && /\.(txt|md)$/i.test(f.name))) expandJSON(f, out);
  }
  side.files.push(...out.extraText, ...out.extraImgs);
  side.entries = out.entries; side.fields = out.fields; side.ids0 = out.ids;
  const kinds = new Set();
  if (side.files.some(f => !f.img && /\.(html?|m?js)$/i.test(f.name.split('?')[0]) || /^https?:/.test(f.name) && !f.img && !/\.(css|json|txt|md)(\?|$)/i.test(f.name))) kinds.add('小手机');
  if (out.entries.length) kinds.add('世界书');
  if (Object.keys(out.fields).length) kinds.add('人设卡');
  if (side.files.some(f => !f.img && /\.css$/i.test(f.name)) || (colors(side.files).size >= 8 && !kinds.has('小手机'))) kinds.add('美化');
  if (side.files.some(f => f.prose || /\.(txt|md|docx)$/i.test(f.name)) && !kinds.size) kinds.add('文字');
  if (!kinds.size && side.files.every(f => f.img)) kinds.add('图片');
  side.kinds = [...kinds];
}

// 文字：去掉标点空格后按字切片，能认出洗稿
const clean = t => t.replace(/[^\u3400-\u9fffA-Za-z0-9]/g, '').toLowerCase();
function proseText(files) {
  const parts = [];
  for (const f of files) {
    if (f.img) continue;
    if (f.prose || /\.(txt|md|docx)$/i.test(f.name) || /›/.test(f.name)) parts.push(f.text);
    else for (const m of f.text.matchAll(/[\u3400-\u9fff][^<>{}\n"'`]{5,}/g)) if ((m[0].match(/[\u3400-\u9fff]/g) || []).length >= 6) parts.push(m[0]);
  }
  return parts.join('\n');
}
function grams(s, n) { const g = new Set(); for (let i = 0; i + n <= s.length; i++) g.add(s.slice(i, i + n)); return g; }
function contain(a, b) { if (!a.size) return 0; let h = 0; for (const x of a) if (b.has(x)) h++; return h / a.size; }
function paras(t) {
  const out = [];
  for (const line of t.split(/\n+/)) {
    const L = line.trim(); if (clean(L).length < 12) continue;
    if (L.length <= 220) out.push(L); else for (const s of L.match(/[^。！？!?；;]+[。！？!?；;]?/g) || [L]) if (clean(s).length >= 12) out.push(s.trim());
  }
  return out.slice(0, 4000);
}
function proseCompare(tA, tB) {
  const cA = clean(tA), cB = clean(tB);
  const g8A = grams(cA, 8), g8B = grams(cB, 8);
  const exact = contain(g8A, g8B), ofB = contain(g8B, g8A);
  const g4A = grams(cA, 4), g4B = grams(cB, 4);
  const loose = contain(g4A, g4B), looseB = contain(g4B, g4A);
  // 段落对段落
  const pA = paras(tA), pB = paras(tB); const idx = new Map();
  const szB = pB.map(p => grams(clean(p), 3).size);
  pB.forEach((p, j) => { for (const g of grams(clean(p), 3)) { let a = idx.get(g); if (!a) idx.set(g, a = []); if (a.length < 80) a.push(j); } });
  const pairs = [];
  for (const p of pA) {
    const ga = grams(clean(p), 3); if (ga.size < 6) continue; const cnt = new Map();
    for (const g of ga) for (const j of idx.get(g) || []) cnt.set(j, (cnt.get(j) || 0) + 1);
    let best = -1, bs = 0; for (const [j, c] of cnt) { if (szB[j] < 6) continue; const sc = c / Math.min(ga.size, szB[j]); if (sc > bs) { bs = sc; best = j; } }
    if (best < 0) continue; const s = bs;
    if (s >= .45) pairs.push({ a: p, b: pB[best], s, same: clean(p) === clean(pB[best]) });
  }
  return { len: cA.length, lenB: cB.length, exact, ofB, loose, looseB, pairs: pairs.sort((x, y) => (x.same - y.same) || (y.a.length * y.s - x.a.length * x.s)), rewritten: pairs.filter(x => !x.same).length, same: pairs.filter(x => x.same).length, paraA: pA.length };
}
function entryCompare(EA, EB) {
  const gB = EB.map(e => grams(clean(e.content), 3)); const res = [];
  for (const a of EA) {
    const ga = grams(clean(a.content), 3); let best = null;
    EB.forEach((b, j) => { const s = contain(ga, gB[j]); const kk = a.keys.filter(k => b.keys.includes(k)).length; const sc = s + (kk ? .15 : 0); if (!best || sc > best.sc) best = { b, s, kk, sc }; });
    if (best && (best.s >= .35 || (best.kk && best.s >= .15))) res.push({ a, b: best.b, s: best.s, kk: best.kk });
  }
  return res;
}
function fieldCompare(FA, FB, proseB) {
  const res = []; const gAll = grams(clean(proseB), 3);
  for (const k in FA) {
    if (k === 'name' || k === 'tags') continue;
    const ga = grams(clean(FA[k]), 3); if (ga.size < 4) continue;
    const s = Math.max(FB[k] ? contain(ga, grams(clean(FB[k]), 3)) : 0, contain(ga, gAll));
    res.push({ k, label: CHAR_FIELDS[k], s });
  }
  return res.sort((a, b) => b.s - a.s);
}
function colors(files) {
  const s = new Set();
  for (const f of files) if (!f.img) for (const m of f.text.matchAll(/#(?:[0-9a-f]{6}|[0-9a-f]{3})\b|rgba?\(\s*\d+\s*,\s*\d+\s*,\s*\d+/gi)) {
    let c = m[0].toLowerCase(); if (/^#[0-9a-f]{3}$/.test(c)) c = '#' + c.slice(1).split('').map(x => x + x).join('');
    if (c.startsWith('rgb')) { const n = c.match(/\d+/g).map(Number); c = '#' + n.map(x => x.toString(16).padStart(2, '0')).join(''); }
    if (!/^#(000000|ffffff)$/.test(c)) s.add(c);
  }
  return s;
}

// ID 线索：QQ、微信、小红书、抖音、B站、微博、闲鱼、邮箱、作者名
const ID_RULES = [
  ['QQ', /(?:QQ|qq|扣扣|企鹅|q号|Q号|群号|QQ群|q群)\s*(?:号|群)?\s*[:：=\s]?\s*([1-9]\d{4,10})/g],
  ['微信', /(?:微信|V信|薇信|(?<![\\w.$])(?:wx|WX|vx|VX|weixin))\s*(?:号)?\s*[:：=\s]\s*([a-zA-Z][\w-]{5,19})/g],
  ['小红书', /(?:小红书|红薯|(?<![\\w.$])(?:xhs|XHS))\s*(?:号|id|ID)\s*[:：=]\s*([\w-]{5,20})|(?:小红书|红薯)\s*[:：]\s*([\w-]{5,20})/g],
  ['小红书', /xiaohongshu\.com\/user\/profile\/([0-9a-f]{24})/g],
  ['抖音', /(?:抖音|(?<![\\w.$])(?:dy|DY))\s*(?:号|id|ID)\s*[:：=]\s*([\w-]{4,20})|抖音\s*[:：]\s*([\w-]{4,20})/g],
  ['B站', /(?:B站|b站|bilibili|哔哩哔哩)\s*(?:UID|uid|号)?\s*[:：=\s]\s*(\d{3,12})/g],
  ['B站', /space\.bilibili\.com\/(\d{3,12})/g],
  ['微博', /weibo\.com\/(?:u\/)?(\w{4,20})/g],
  ['闲鱼', /(?:闲鱼|咸鱼)\s*(?:号|id|ID|店铺|昵称)?\s*[:：=\s]\s*([^\s<>"'，。,]{2,20})/g],
  ['淘宝', /(?:淘宝|(?<![\\w.$])tb)\s*(?:店|店铺|号|id)\s*[:：=\s]\s*([^\s<>"'，。,]{2,20})/g],
  ['邮箱', /([\w.+-]{2,40}@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,10})(?![\w.])/gi],
  ['作者', /(?:作者|原作者|制作|制作者|署名|画师|(?<![\\w.$])(?:by|BY|By))\s*[:：@]\s*([^\s<>"'`，。,；;、|]{2,20})/g],
  ['作者', /(?:@author|creator["']?\s*:)\s*["']?([^\s<>"'`,，]{2,30})/g],
  ['GitHub', /github\.com\/([\w-]{2,39})(?=[/"'\s?#)]|$)/g]
];
const ID_SKIP = /^(example|test|demo|null|undefined|user|admin|xxx+|123456|1234567|12345678|10000|function|return|true|false|github|pages|anonymous|unknown|session|attachment|body|current|content|string|number|object|default)$/i;
function findIds(files, extra) {
  const m = new Map();
  for (const f of files) {
    if (f.img) continue;
    for (const [kind, re] of ID_RULES) for (const x of f.text.matchAll(re)) {
      const id = x[1] || x[2]; if (!id || ID_SKIP.test(id) || /[.(){}\[\]=+*&|!?;]/.test(id) || /^[A-Za-z]{1,3}$/.test(id) || (/^(作者|GitHub)$/.test(kind) && /^[a-z]+[A-Z]\w*$/.test(id)) || /^(com|cn|net|png|jpg|js|css)$/i.test(id)) continue;
      if (kind === '邮箱' && /(example|sentry|w3\.org|noreply|schema)/i.test(id)) continue;
      const key = kind + '|' + id; if (m.has(key)) continue;
      const i = x.index; m.set(key, { kind, id, ctx: f.text.slice(Math.max(0, i - 16), i + x[0].length + 16).replace(/\s+/g, ' '), file: f.name });
    }
  }
  for (const e of extra || []) { const key = e.kind + '|' + e.id; if (!m.has(key)) m.set(key, e); }
  return [...m.values()].slice(0, 80);
}


/* ---------------- 扒痕迹 ---------------- */
const PLAT = [[/\.edgeone\.(dev|app|site)$|edgeone/i, '腾讯云 EdgeOne'], [/\.pages\.dev$/i, 'Cloudflare Pages'], [/\.workers\.dev$/i, 'Cloudflare Workers'], [/\.github\.io$/i, 'GitHub Pages'], [/\.gitee\.io$/i, 'Gitee Pages'], [/\.netlify\.app$/i, 'Netlify'], [/\.vercel\.app$/i, 'Vercel'], [/\.tcloudbaseapp\.com$/i, '腾讯云开发'], [/\.onrender\.com$/i, 'Render'], [/\.surge\.sh$/i, 'Surge'], [/\.glitch\.me$/i, 'Glitch'], [/\.(web|firebaseapp)\.(app|com)$/i, 'Firebase']];
const platOf = h => { for (const [re, n] of PLAT) if (re.test(h)) return n; return '自己的域名'; };
const HOST_RULES = [
  [/([a-z0-9-]+)\.github\.io/gi, 'GitHub Pages 账号'], [/github\.com\/([\w-]{2,39})\/([\w.-]+)/gi, 'GitHub 仓库'],
  [/raw\.githubusercontent\.com\/([\w-]{2,39})\/([\w.-]+)/gi, 'GitHub 仓库'], [/cdn\.jsdelivr\.net\/gh\/([\w-]{2,39})\/([\w.-]+)/gi, 'GitHub 仓库'],
  [/([a-z0-9-]+)\.gitee\.io/gi, 'Gitee 账号'], [/gitee\.com\/([\w-]{2,39})\/([\w.-]+)/gi, 'Gitee 仓库'],
  [/([a-z0-9-]+)\.pages\.dev/gi, 'Cloudflare Pages 项目'], [/([a-z0-9-]+)\.([a-z0-9-]+)\.workers\.dev/gi, 'Cloudflare Workers 账号'],
  [/([a-z0-9-]+)\.netlify\.app/gi, 'Netlify 项目'], [/([a-z0-9-]+)\.vercel\.app/gi, 'Vercel 项目'],
  [/([a-z0-9-]+)\.surge\.sh/gi, 'Surge 项目'], [/([a-z0-9-]+)\.glitch\.me/gi, 'Glitch 项目'], [/([a-z0-9-]+)\.onrender\.com/gi, 'Render 项目'],
  [/([a-z0-9-]+)\.supabase\.co/gi, 'Supabase 项目'], [/([a-z0-9-]+)\.firebaseapp\.com/gi, 'Firebase 项目'], [/([a-z0-9-]+)\.web\.app/gi, 'Firebase 项目'],
  [/([a-z0-9-]+)\.tcloudbaseapp\.com/gi, '腾讯云开发'], [/([a-z0-9-]+)\.vip\.cpolar\.cn/gi, 'cpolar 内网穿透']
];
const STAT_RULES = [
  [/gtag\(\s*['"]config['"]\s*,\s*['"](G-[A-Z0-9]{6,12}|UA-\d+-\d+)['"]/g, 'Google 统计'], [/googletagmanager\.com\/gtag\/js\?id=([\w-]+)/g, 'Google 统计'],
  [/hm\.baidu\.com\/hm\.js\?([0-9a-f]{32})/g, '百度统计'], [/(?:cnzz|umeng)\.com\/[^"']*?(?:web_id|id)=(\d{6,})/g, 'CNZZ 统计'],
  [/js\.users\.51\.la\/(\d+)\.js|LA\.init\(\{\s*id\s*:\s*["']([\w]+)["']/g, '51la 统计'], [/data-website-id=["']([0-9a-f-]{36})["']/g, 'Umami 统计'],
  [/clarity\.ms\/tag\/([a-z0-9]+)/g, 'Clarity 统计'], [/plausible\.io\/js[^"']*["'][^>]*data-domain=["']([^"']+)/g, 'Plausible 统计']
];
const KEY_RULES = [[/\bsk-[A-Za-z0-9_-]{20,}/g, 'AI 接口密钥'], [/\bAIza[0-9A-Za-z_-]{30,}/g, 'Google 密钥'], [/\bghp_[A-Za-z0-9]{30,}/g, 'GitHub 令牌'], [/\bxox[bpa]-[A-Za-z0-9-]{20,}/g, 'Slack 令牌']];
const COMMON_HOST = /(^|\.)(googleapis|gstatic|google|jsdelivr|unpkg|cdnjs|cloudflare|bootcdn|staticfile|baomitu|w3|w3c|schema|mozilla|apple|github|githubusercontent|openai|anthropic|deepseek|moonshot|bigmodel|dashscope|aliyuncs|volces|siliconflow|openrouter|x\.ai|groq|mistral|qq|weixin|qpic|bilibili|hdslb|music\.163|126\.net|163|kugou|kuwo|xiaohongshu|xhscdn|weibo|sinaimg|douyin|example|localhost|fonts|unsplash|picsum|placeholder|wikipedia|tailwindcss|jquery|baidu)\.?/i;
const AI_HOST = /(openai|anthropic|deepseek|moonshot|bigmodel|dashscope|volces|siliconflow|openrouter|x\.ai|groq|mistral|gemini|generativelanguage)/i;
const LIB_OWNER = /^(settings|orgs|login|features|apps|marketplace|sponsors|topics|search|about|pricing|new|notifications|issues|pulls|explore|site|contact|security|enterprise|stuk|nodeca|jedwatson|natescarlet|twbs|jquery|vuejs|facebook|mrdoob|highlightjs|katex|mozilla|google|googlechrome|microsoft|npm|nodejs|sindresorhus|lodash|axios|chartjs|d3|mathjax|markedjs|cure53|developit|preactjs|sveltejs|tailwindlabs|fortawesome|feathericons|lucide-icons|tabler|iconify|webpack|vitejs|babel|rollup|evanw|zloirock|mholt|eligrey|niklasvh|bubkoo|ffmpegwasm|xenova|huggingface|openai|anthropics|vercel|cloudflare|github|whatwg|w3c|unicode-org|emscripten-core|pmndrs|greensock|juliangarnier|ai|user|username|your-?name|example|sully-n|bifang)$/i;
const maskKey = k => k.slice(0, 6) + '…' + k.slice(-4);
function exifInfo(buf) {
  const u = new Uint8Array(buf); const out = {}; if (u[0] !== 0xFF || u[1] !== 0xD8) return out;
  let p = 2;
  while (p + 4 < u.length && u[p] === 0xFF) {
    const mk = u[p + 1], len = (u[p + 2] << 8) | u[p + 3];
    if (mk === 0xFE) out['注释'] = new TextDecoder().decode(u.subarray(p + 4, p + 2 + len)).slice(0, 80);
    if (mk === 0xE1 && String.fromCharCode(...u.subarray(p + 4, p + 8)) === 'Exif') {
      const t = p + 10; const le = u[t] === 0x49; const v = new DataView(buf, t);
      const g16 = o => v.getUint16(o, le), g32 = o => v.getUint32(o, le);
      try {
        const ifd = g32(4); const n = g16(ifd); const TAG = { 0x010F: '相机品牌', 0x0110: '机型', 0x0131: '软件', 0x0132: '修改时间', 0x013B: '作者', 0x8298: '版权' };
        for (let i = 0; i < n; i++) { const e = ifd + 2 + i * 12; const tag = g16(e), type = g16(e + 2), cnt = g32(e + 4); if (TAG[tag] && type === 2) { const off = cnt > 4 ? g32(e + 8) : e + 8; out[TAG[tag]] = new TextDecoder().decode(new Uint8Array(buf, t + off, Math.min(cnt, 80))).replace(/\0+$/, ''); } }
      } catch {}
    }
    if (mk === 0xDA) break; p += 2 + len;
  }
  return out;
}
function pngInfo(buf) {
  const u = new Uint8Array(buf); const out = {}; if (u[0] !== 0x89 || u[1] !== 0x50) return out;
  const v = new DataView(buf); let p = 8;
  while (p + 8 < u.length) { const len = v.getUint32(p); const type = String.fromCharCode(u[p + 4], u[p + 5], u[p + 6], u[p + 7]);
    if (type === 'tEXt' || type === 'iTXt') { const d = u.subarray(p + 8, p + 8 + len); const z = d.indexOf(0); const k = new TextDecoder('latin1').decode(d.subarray(0, z)); if (!/^(chara|ccv3)$/i.test(k)) { let t = type === 'tEXt' ? new TextDecoder('latin1').decode(d.subarray(z + 1)) : new TextDecoder().decode(d.subarray(z + 1)).replace(/^[\0-\x1f]+/, ''); if (/^(Author|Software|Comment|Copyright|Title|Description|Source|Creation Time|XML:com\.adobe\.xmp)$/i.test(k)) { if (/xmp/i.test(k)) { const m = t.match(/<(?:xmp:CreatorTool|dc:creator)[^>]*>([\s\S]{1,80}?)<\//); if (m) out['制作软件/作者'] = m[1].replace(/<[^>]+>/g, '').trim(); } else out[k] = t.slice(0, 80); } } }
    if (type === 'IEND') break; p += 12 + len; }
  return out;
}
function traces(side, other) {
  const T = []; const seen = new Set(); const add = (kind, val, ctx, file) => { const k = kind + '|' + val; if (seen.has(k)) return; seen.add(k); T.push({ kind, val, ctx: ctx || '', file: file || '' }); };
  const oText = other ? other.files.filter(f => !f.img).map(f => f.text).join('\n') : '';
  // 来源链接本身
  if (/^https?:/.test(side.src || '')) { for (const [re, kind] of HOST_RULES) for (const m of (side.src).matchAll(new RegExp(re.source, 'gi'))) add(kind, m.slice(1).filter(Boolean).join('/'), '链接地址', side.src); }
  for (const f of side.files) {
    if (f.img) {
      const info = /\.png(\?|$)/i.test(f.name) || new Uint8Array(f.buf)[0] === 0x89 ? pngInfo(f.buf) : exifInfo(f.buf);
      for (const k in info) if (info[k]) add('图片信息 · ' + k, info[k], '', f.name);
      continue;
    }
    const t = f.text;
    for (const [re, kind] of HOST_RULES) for (const m of t.matchAll(re)) { const v = m.slice(1).filter(Boolean).join('/'); if (!/^(www|cdn|api|raw|gist|user|username|example|your-?name|xxx)$/i.test(m[1]) && !LIB_OWNER.test(m[1]) && !(other && oText.includes(v))) add(kind, v, '', f.name); }
    for (const [re, kind] of STAT_RULES) for (const m of t.matchAll(re)) { const v = m.slice(1).filter(Boolean)[0]; if (v && !(other && oText.includes(v))) add(kind, v, '同一个统计 ID 说明这些网站属于同一个人', f.name); }
    for (const [re, kind] of KEY_RULES) for (const m of t.matchAll(re)) add(kind, maskKey(m[0]), '已打码；能看出这份是谁的接口在付钱', f.name);
    for (const m of t.matchAll(/(?:[A-Za-z]:\\\\?(?:Users|Documents and Settings)\\\\?|\/Users\/|\/home\/)([^\\/\s"'<>]{2,30})/g)) if (!/^(runner|user|admin|public|shared|default|guest|ubuntu|node|root|vsts)$/i.test(m[1])) add('电脑用户名', m[1], m[0].slice(0, 60), f.name);
    for (const m of t.matchAll(/sourceMappingURL=([^\s*'"]+)/g)) add('源码映射文件', m[1].slice(0, 80), '可能带着原始文件路径', f.name);
    for (const m of t.matchAll(/(?:fetch|axios(?:\.\w+)?|new\s+WebSocket|open)\s*\(\s*[`'"](https?:\/\/|wss?:\/\/)([a-z0-9.-]+\.[a-z]{2,})/gi)) {
      const host = m[2].toLowerCase(); if (COMMON_HOST.test(host) && !AI_HOST.test(host)) continue;
      const isNew = other && !oText.includes(host);
      if (AI_HOST.test(host)) { if (isNew) add('新接的 AI 接口', host, '原作里没有', f.name); continue; }
      add(isNew ? '新接的服务器（原作没有）' : '连接的服务器', host, '', f.name);
    }
    for (const m of t.matchAll(/(?:api_?base|base_?url|endpoint|server|host)\s*[:=]\s*[`'"](https?:\/\/[a-z0-9.-]+\.[a-z]{2,})/gi)) { const host = m[1].replace(/^https?:\/\//, ''); if (!COMMON_HOST.test(host)) add(other && !oText.includes(host) ? '新接的服务器（原作没有）' : '连接的服务器', host, '', f.name); }
  }
  for (const m of side.meta || []) add(m.kind, m.val, m.ctx || '', m.file || '');
  return T;
}

/* ---------------- 指纹（登记和一键查共用） ---------------- */
function fnv(s) { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return h >>> 0; }
async function fingerprint(side, tick) {
  await enrich(side);
  const tf = side.files.filter(f => !f.img);
  const P = new Set(), C = new Set(), I = new Set();
  const pt = clean(proseText(tf));
  for (let i = 0; i + 8 <= pt.length; i++) { const h = fnv(pt.slice(i, i + 8)); if (h % 4 === 0) P.add(h); if (P.size >= 30000) break; }
  tick && tick('计算代码指纹');
  const code = tf.filter(f => !f.prose && !/›/.test(f.name) && !/\.(txt|md|docx)$/i.test(f.name));
  for (const f of code) {
    const tk = tokenize(f); const ids = new Int32Array(tk.toks.length); for (let i = 0; i < ids.length; i++) ids[i] = fnv(tk.toks[i]) | 0;
    for (const h of kgrams(ids, 18)) { if (h % 16 === 0) C.add(h); if (C.size >= 30000) break; }
    await idle();
  }
  tick && tick('计算图片指纹');
  for (const f of side.files.filter(f => f.img).slice(0, 200)) {
    const x = await imgInfo(f); I.add(parseInt(x.sha.slice(0, 8), 16));
    if (x.d) { let a = 0; for (let i = 0; i < 32; i++) a = (a << 1) | x.d[i]; let b = 0; for (let i = 32; i < 64; i++) b = (b << 1) | x.d[i]; I.add(((a ^ Math.imul(b, 2654435761)) >>> 0) | 1); }
  }
  return { p: [...P], c: [...C], i: [...I] };
}

/* ---------------- 分析 ---------------- */
async function analyse(A, B, tick) {
  tick('识别类型', .5);
  await enrich(A); await enrich(B);
  const tA = A.files.filter(f => !f.img), tB = B.files.filter(f => !f.img);
  const iA = A.files.filter(f => f.img), iB = B.files.filter(f => f.img);
  const codeA = tA.filter(f => !f.prose && !/›/.test(f.name) && !/\.(txt|md|docx)$/i.test(f.name));
  const codeB = tB.filter(f => !f.prose && !/›/.test(f.name) && !/\.(txt|md|docx)$/i.test(f.name));
  tick('切分代码', .55);
  for (const side of [codeA, codeB]) {
    let budget = LIMIT.tokens; // 每一边单独计算上限
    for (const f of side) { f.tk = tokenize(f); if (f.tk.toks.length > budget) { f.tk.toks.length = f.tk.norm.length = f.tk.pos.length = Math.max(0, budget); } budget -= f.tk.toks.length; }
  }
  await idle();
  tick('比对原样代码', .6);
  const exact = codeCompare(codeA, codeB, 'toks', 18, new Map()); await idle();
  tick('比对改名后的结构', .66);
  const struct = codeCompare(codeA, codeB, 'norm', 32, new Map()); await idle();
  tick('比对文字（含洗稿）', .72);
  const prose = proseCompare(proseText(tA), proseText(tB)); await idle();
  const pA = phrases(tA), pB = phrases(tB);
  const sharedP = [...pA.keys()].filter(p => pB.has(p));
  tick('比对世界书和人设', .78);
  const entries = entryCompare(A.entries, B.entries);
  const fields = fieldCompare(A.fields, B.fields, proseText(tB));
  const nameA = (A.fields.name || '').trim(), nameB = (B.fields.name || '').trim();
  const mA = markers(codeA), mB = markers(codeB);
  const sharedM = [...mA.keys()].filter(k => mB.has(k));
  const cA = colors(tA), cB = colors(tB); const sharedC = [...cA].filter(c => cB.has(c));
  const auA = authorLines(tA), auB = authorLines(tB);
  const lostAuthor = [...auA].filter(x => !auB.has(x)).slice(0, 8);
  const newAuthor = [...auB].filter(x => !auA.has(x)).slice(0, 8);
  const sA = saleSignals(tA), sB = saleSignals(tB);
  const newSale = [...sB.entries()].filter(([k]) => !sA.has(k));
  const idsA = findIds(tA, A.ids0), idsB = findIds(tB, B.ids0);
  const trB = traces(B, A);
  const keyA = new Set(idsA.map(x => x.kind + '|' + x.id));
  idsB.forEach(x => x.onlyB = !keyA.has(x.kind + '|' + x.id));
  tick('比对图片', .85);
  const IA = [], IB = [];
  for (const f of iA) IA.push(await imgInfo(f));
  for (const f of iB) IB.push(await imgInfo(f));
  const imgPairs = []; const used = new Set();
  for (const a of IA) {
    let best = null;
    for (const b of IB) {
      if (a.sha === b.sha) { best = { a, b, same: true, d: 0 }; break; }
      if (a.d && b.d) { const d = ham(a.d, b.d); if (d <= 6 && (!best || d < best.d)) best = { a, b, same: false, d }; }
    }
    if (best && !used.has(best.a.sha)) { used.add(best.a.sha); imgPairs.push(best); }
  }
  const r = {
    kindsA: A.kinds, kindsB: B.kinds,
    exact, struct, prose,
    phr: { a: pA.size, shared: sharedP, rate: pA.size ? sharedP.length / pA.size : 0 },
    entries: { a: A.entries.length, b: B.entries.length, pairs: entries, rate: A.entries.length ? entries.length / A.entries.length : 0 },
    fields: { list: fields, nameA, nameB, hit: fields.filter(x => x.s >= .5).length },
    mark: { a: mA.size, shared: sharedM.map(k => [k, mA.get(k)]), rate: mA.size ? sharedM.length / mA.size : 0 },
    color: { a: cA.size, shared: sharedC, rate: cA.size ? sharedC.length / cA.size : 0 },
    img: { a: IA.length, b: IB.length, pairs: imgPairs, rate: IA.length ? imgPairs.length / IA.length : 0 },
    idsA, idsB, trB, lostAuthor, newAuthor, newSale,
    libsA: A.libs, libsB: B.libs, nA: A.files.length, nB: B.files.length
  };
  r.verdict = judge(r);
  return r;
}
const idle = () => new Promise(r => setTimeout(r, 0));

function judge(r) {
  const hasCode = r.exact.totA >= 1500, hasProse = r.prose.len >= 120, hasImg = r.img.a > 0, hasEnt = r.entries.a > 0, hasCol = r.color.a >= 6, hasMark = r.mark.a >= 15;
  const code = Math.max(r.exact.inB, r.struct.inB * .9);
  const text = Math.max(r.prose.exact, r.prose.loose * .85, r.phr.rate, r.prose.lenB >= 60 ? r.prose.looseB * .8 : 0);
  const parts = [];
  if (hasCode) parts.push([code, .4]);
  if (hasProse) parts.push([text, hasCode ? .25 : .5]);
  if (hasEnt) parts.push([r.entries.rate, .3]);
  if (hasImg) parts.push([r.img.rate, hasCode || hasProse ? .15 : .6]);
  if (hasMark) parts.push([r.mark.rate, .1]);
  if (hasCol) parts.push([r.color.rate, hasCode ? .05 : .2]);
  let w = 0, s = 0; for (const [v, k] of parts) { s += v * k; w += k; }
  const score = Math.round(100 * (w ? s / w : 0));
  const reasons = []; let level, cls = 'red', desc;
  const nearCopyCode = hasCode && r.exact.inB >= .85 && r.exact.ofB >= .8;
  const nearCopyText = !hasCode && hasProse && r.prose.exact >= .85 && r.prose.ofB >= .75;
  const nearCopyImg = !hasCode && !hasProse && hasImg && r.img.rate >= .9 && r.img.pairs.filter(p => p.same).length / Math.max(1, r.img.b) >= .8;
  if (nearCopyCode || nearCopyText || nearCopyImg || (score >= 88 && (code >= .7 || text >= .8))) {
    level = '二传'; desc = '原作几乎原样出现在疑似版本里，改动很少。';
  } else if (score >= 35 || r.exact.inB >= .3 || r.struct.inB >= .45 || r.prose.loose >= .45 || (r.prose.lenB >= 60 && r.prose.looseB >= .6) || r.prose.rewritten >= 8 || r.entries.pairs.length >= 3 || r.fields.hit >= 2 || r.img.pairs.length >= 5 || r.phr.shared.length >= 20) {
    level = '二改'; desc = '疑似版本大量沿用了原作的内容，并做了修改或洗稿。';
  } else if (score >= 15 || r.exact.inB >= .1 || r.prose.rewritten >= 2 || (r.prose.lenB >= 40 && r.prose.looseB >= .35) || r.entries.pairs.length >= 1 || r.img.pairs.length >= 2) {
    level = '部分借用'; cls = ''; desc = '有一部分内容和原作相同或相近，需要看下面的具体片段再判断。';
  } else { level = '未见明显搬运'; cls = ''; desc = '两边重合很少。'; }
  const bad = level === '二传' || level === '二改';
  const sale = bad && r.newSale.length >= 1;
  if (sale) reasons.push('疑似二贩');
  if (bad && r.prose.rewritten >= 3) reasons.push('有洗稿改写');
  if (bad && r.lostAuthor.length && !(r.kindsB.length === 1 && r.kindsB[0] === '文字')) reasons.push('原作者署名被删');
  if (bad && r.newAuthor.length) reasons.push('出现新的署名');
  if (bad && r.fields.nameA && r.fields.nameB && r.fields.nameA !== r.fields.nameB) reasons.push('角色改了名');
  if (bad && hasCode && r.exact.inB < .3 && r.struct.inB >= .45) reasons.push('改过名字的结构搬运');
  if (bad && r.idsB.some(x => x.onlyB)) reasons.push('B 里有新的账号 ID');
  return { level, cls, desc, score, sale, reasons, hasCode, hasProse, hasImg, hasEnt, hasCol };
}

/* ---------------- 界面 ---------------- */

function traceBlock(T, who) {
  if (!T || !T.length) return '';
  const order = k => /新接|账号|仓库|项目|统计|用户名|作者|修改人/.test(k) ? 0 : 1;
  const L = [...T].sort((a, b) => order(a.kind) - order(b.kind));
  return `<div class="blk"><h3>扒到的痕迹 <small>${esc(who)}里藏着的线索</small></h3><ul class="lst">${L.slice(0, 40).map(x => `<li><em>${esc(x.kind)}</em> · <b style="font-weight:600">${esc(x.val)}</b>${x.ctx ? `<br><small>${esc(x.ctx)}</small>` : ''}${x.file ? `<br><small>${esc(short(x.file))}</small>` : ''}</li>`).join('')}</ul><p class="note">这些都是从文件本身读出来的：托管账号、统计 ID、服务器域名可以直接拿去向对应平台举报，平台能查到背后的人。</p></div>`;
}
const pct = v => Math.round(v * 100);
function meter(k, v, note) { return `<div class="mt"><div class="k">${k}</div><div class="v">${pct(v)}<small>%</small></div><div class="t"><i style="width:${pct(v)}%"></i></div>${note ? `<div class="k" style="margin-top:4px">${note}</div>` : ''}</div>`; }
const cut = (t, n) => t.length > n ? t.slice(0, n) + '…' : t;
function render(r, srcA, srcB) {
  const v = r.verdict;
  const ms = [];
  if (v.hasCode) { ms.push(meter('代码原样', r.exact.inB, '原作有这么多被原样搬过去')); ms.push(meter('改名后的结构', r.struct.inB, '抹掉名字只看骨架')); }
  if (v.hasProse) { ms.push(meter('文字原样', r.prose.exact, `${r.prose.same} 段一字不差`)); ms.push(meter('文字相近（含洗稿）', r.prose.loose, `${r.prose.rewritten} 段改写过`)); }
  if (v.hasEnt) ms.push(meter('世界书条目', r.entries.rate, `${r.entries.pairs.length} / ${r.entries.a} 条被沿用`));
  if (r.fields.list.length) ms.push(meter('人设字段', r.fields.list.length ? r.fields.hit / r.fields.list.length : 0, `${r.fields.hit} / ${r.fields.list.length} 项相同或相近`));
  if (v.hasImg) ms.push(meter('图片', r.img.rate, `${r.img.pairs.length} / ${r.img.a} 张相同或相似`));
  if (v.hasCol) ms.push(meter('配色', r.color.rate, `${r.color.shared.length} / ${r.color.a} 种颜色相同`));
  if (ms.length % 2) ms.push(meter('文案 / 提示词', r.phr.rate, `${r.phr.shared.length} / ${r.phr.a} 句相同`));
  const kinds = [...new Set([...r.kindsA, ...r.kindsB])].join(' · ') || '文件';
  let h = `<div class="verdict"><div class="score"><b>${v.score}</b><span>相似度指数</span></div>
    <div class="k" style="font-size:11px;color:var(--mute);letter-spacing:2px">结论 · ${esc(kinds)}</div>
    <div class="lv ${v.cls}">${esc(v.level)}${v.sale ? ' · 疑似二贩' : ''}</div><div class="ds">${esc(v.desc)}</div>
    ${v.reasons.length ? `<div class="chips">${v.reasons.map(x => `<span class="chip r">${esc(x)}</span>`).join('')}</div>` : ''}
    <div class="meters">${ms.join('')}</div>
    <div class="ds" style="margin-top:10px;font-size:11px">A 读到 ${r.nA} 个文件，B 读到 ${r.nB} 个文件${v.hasCode ? ` · 疑似版本里约 ${pct(1 - r.exact.ofB)}% 的代码不来自原作` : ''}${r.libsA.length || r.libsB.length ? ` · 已跳过公共库 ${new Set([...r.libsA, ...r.libsB].map(x => x.split('/').pop())).size} 个` : ''}</div>
  </div>`;
  h += traceBlock(r.trB, '疑似版本');
  // ID 线索
  const idB = r.idsB, idA = r.idsA;
  if (idA.length || idB.length) {
    const row = x => `<li><em>${esc(x.kind)}</em> · <b style="font-weight:600">${esc(x.id)}</b>${x.onlyB ? ' <span class="chip r" style="font-size:10px;padding:0 6px">只在 B</span>' : ''}<br><small>…${esc(x.ctx)}… · ${esc(short(x.file))}</small></li>`;
    h += `<div class="blk"><h3>ID 线索 <small>两边出现的账号</small></h3>`;
    if (idB.length) h += `<div class="k" style="font-size:11px;color:var(--mute);margin:4px 0">疑似版本 B</div><ul class="lst">${[...idB].sort((a, b) => b.onlyB - a.onlyB).slice(0, 30).map(row).join('')}</ul>`;
    if (idA.length) h += `<div class="k" style="font-size:11px;color:var(--mute);margin:10px 0 4px">原作 A</div><ul class="lst">${idA.slice(0, 20).map(row).join('')}</ul>`;
    h += `<p class="note">ID 是从文件里的文字找出来的，只说明这个号码或名字出现在作品里，不能证明就是这个人做的。</p></div>`;
  }
  if (r.newSale.length) h += `<div class="blk"><h3>二贩迹象 <small>B 里新出现、A 里没有</small></h3><ul class="lst">${r.newSale.map(([k, a]) => `<li><em>${esc(k)}</em> · ${a.map(x => `…${esc(x.ctx)}… <small>${esc(short(x.file))}</small>`).join('<br>')}</li>`).join('')}</ul></div>`;
  if ((r.lostAuthor.length || r.newAuthor.length) && /二传|二改/.test(v.level)) h += `<div class="blk"><h3>署名 <small>作者信息的变化</small></h3><ul class="lst">${r.lostAuthor.map(x => `<li><em>B 里不见了</em> · ${esc(x)}</li>`).join('')}${r.newAuthor.map(x => `<li><em>B 里新出现</em> · ${esc(x)}</li>`).join('')}</ul></div>`;
  if (r.fields.list.length) h += `<div class="blk"><h3>人设对比 <small>${r.fields.nameA ? esc(r.fields.nameA) : 'A'} → ${r.fields.nameB ? esc(r.fields.nameB) : 'B'}</small></h3><ul class="lst">${r.fields.list.map(x => `<li>${esc(x.label)} <span style="float:right;${x.s >= .5 ? 'color:var(--red)' : 'color:var(--mute)'}">${pct(x.s)}%</span></li>`).join('')}</ul></div>`;
  if (r.entries.pairs.length) h += `<div class="blk"><h3>沿用的世界书条目 <small>${r.entries.pairs.length} / ${r.entries.a} 条</small></h3>${r.entries.pairs.slice(0, 20).map(p => `<div class="snip"><div class="fn">A #${esc(p.a.id)} ${esc(p.a.name || p.a.keys.slice(0, 4).join('、'))} → B #${esc(p.b.id)} ${esc(p.b.name || p.b.keys.slice(0, 4).join('、'))} · 相近 ${pct(p.s)}%${p.kk ? ` · 关键词相同 ${p.kk} 个` : ''}</div><pre>A：${esc(cut(p.a.content, 220))}\n\nB：${esc(cut(p.b.content, 220))}</pre></div>`).join('')}</div>`;
  const rew = r.prose.pairs.filter(p => !p.same).slice(0, 12);
  if (rew.length) h += `<div class="blk"><h3>改写过的段落（洗稿） <small>${r.prose.rewritten} 段，列前 ${rew.length}</small></h3>${rew.map(p => `<div class="snip"><div class="fn">相近 ${pct(p.s)}%</div><pre>A：${esc(cut(p.a, 260))}\n\nB：${esc(cut(p.b, 260))}</pre></div>`).join('')}</div>`;
  const snips = v.hasCode ? r.exact.regions.filter(x => x.n >= 30).slice(0, 6) : [];
  if (snips.length && /二传|二改|部分/.test(v.level)) h += `<div class="blk"><h3>原样搬运的代码 <small>最长的 ${snips.length} 段</small></h3>${snips.map(s => { const t = s.src.slice(s.a, s.b); return `<div class="snip"><div class="fn">${esc(short(s.file))} · ${s.n} 个记号 · ${t.length} 字符</div><pre>${esc(t.length > 1400 ? t.slice(0, 1400) + '\n…（后面还有 ' + (t.length - 1400) + ' 字符相同）' : t)}</pre></div>`; }).join('')}</div>`;
  const same = r.prose.pairs.filter(p => p.same);
  const sharedTxt = same.length ? same.map(p => p.a) : r.phr.shared;
  if (sharedTxt.length) { const top = [...sharedTxt].sort((a, b) => b.length - a.length).slice(0, 30); h += `<div class="blk"><h3>一字不差的文字 <small>${sharedTxt.length} 句/段，按长度列前 ${top.length}</small></h3><ul class="lst">${top.map(x => `<li>${esc(cut(x, 160))}</li>`).join('')}</ul></div>`; }
  if (r.img.pairs.length) h += `<div class="blk"><h3>相同或相似的图片 <small>左 A · 右 B</small></h3><div class="imgs">${r.img.pairs.slice(0, 24).map(p => `<div class="ip"><div class="two"><img src="${p.a.thumb || ''}" alt=""><img src="${p.b.thumb || ''}" alt=""></div>${p.same ? '完全相同' : '看起来一样（差 ' + p.d + '/64）'}<br>${esc(short(p.b.name).split('/').pop())}</div>`).join('')}</div></div>`;
  if (r.color.shared.length && v.hasCol) h += `<div class="blk"><h3>相同的配色 <small>${r.color.shared.length} / ${r.color.a} 种</small></h3><div style="display:flex;flex-wrap:wrap;gap:6px">${r.color.shared.slice(0, 48).map(c => `<span title="${c}" style="width:26px;height:26px;border-radius:50%;background:${c};box-shadow:0 0 0 1px #d4d2d7"></span>`).join('')}</div></div>`;
  if (r.mark.shared.length) h += `<div class="blk"><h3>相同的作者特征 <small>${r.mark.shared.length} / ${r.mark.a} 个独特命名</small></h3><ul class="lst">${r.mark.shared.slice(0, 40).map(([k, w]) => `<li>${esc(k)} <small>${esc(w)}</small></li>`).join('')}</ul></div>`;
  h += `<div class="acts"><button id="dl" class="dark">下载证据报告</button><button id="cp">复制结论</button></div>
    <p class="note">生成时间 ${new Date().toLocaleString('zh-CN', { hour12: false })} · 结果只是参考证据，不是法律结论。</p>`;
  const out = $('#out'); out.innerHTML = h; out.classList.remove('hide');
  out.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const nb = r.idsB.filter(x => x.onlyB).slice(0, 6).map(x => x.kind + ' ' + x.id).join('、');
  const summary = `【小手机溯源 扫描结论】${v.level}${v.sale ? ' · 疑似二贩' : ''}（相似度指数 ${v.score}，${kinds}）\n原作 A：${srcA}\n疑似 B：${srcB}\n` +
    [v.hasCode && `代码原样 ${pct(r.exact.inB)}% · 改名后结构 ${pct(r.struct.inB)}%`, v.hasProse && `文字原样 ${pct(r.prose.exact)}% · 相近 ${pct(r.prose.loose)}%（改写 ${r.prose.rewritten} 段）`, v.hasEnt && `世界书 ${r.entries.pairs.length}/${r.entries.a} 条`, r.fields.list.length && `人设 ${r.fields.hit}/${r.fields.list.length} 项`, v.hasImg && `图片 ${r.img.pairs.length}/${r.img.a} 张`].filter(Boolean).join(' · ') +
    (v.reasons.length ? '\n' + v.reasons.join('、') : '') + (nb ? '\nB 里的 ID：' + nb : '') + `\n${new Date().toLocaleString('zh-CN', { hour12: false })} · 仅供参考`;
  $('#cp').onclick = async () => { try { await navigator.clipboard.writeText(summary); $('#cp').textContent = '已复制'; } catch { prompt('复制下面这段', summary); } };
  $('#dl').onclick = () => {
    const css = [...document.styleSheets].map(s => { try { return [...s.cssRules].map(x => x.cssText).join('\n'); } catch { return ''; } }).join('\n');
    const html = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>溯源报告 · ${esc(v.level)}</title><style>${css}#out{display:block!important}.acts{display:none}</style></head><body><main id="app"><header class="hd"><div class="mark">溯</div><div><h1>溯源报告</h1><p class="sub">小手机溯源 · 二传 二改 二贩扫描</p></div></header><p class="lead">原作 A：${esc(srcA)}<br>疑似 B：${esc(srcB)}</p><section id="out">${out.innerHTML}</section></main></body></html>`;
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    a.download = `溯源报告-${v.level}-${new Date().toISOString().slice(0, 10)}.html`; a.click();
  };
}

/* ---------------- 交互 ---------------- */
for (const side of $$('.side')) {
  if (!$('.tabs', side)) continue;
  side.mode = 'url';
  $$('.tabs button', side).forEach(b => b.onclick = () => {
    side.mode = b.dataset.m; $$('.tabs button', side).forEach(x => x.classList.toggle('on', x === b));
    $('.in-url', side).classList.toggle('hide', side.mode !== 'url'); $('.in-file', side).classList.toggle('hide', side.mode !== 'file'); $('.in-text', side).classList.toggle('hide', side.mode !== 'text');
  });
  $('input[type=file]', side).onchange = e => { const fs = [...e.target.files]; $('.picked', side).textContent = fs.length ? fs.map(f => f.name).join('、') : ''; };
}
async function load(side, tick) {
  const nm = side.dataset.nm || (side.id === 'sideA' ? '原作' : '疑似版本');
  if (side.mode === 'url') {
    let u = $('input[type=url]', side).value.trim(); if (!u) throw new Error('请填' + nm + '的链接');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return { ...(await crawl(u, tick)), src: u };
  }
  if (side.mode === 'text') {
    const t = $('textarea', side).value; if (!t.trim()) throw new Error('请粘贴' + nm + '的文字');
    const f = { name: '粘贴的文字.txt', text: t, prose: !/^\s*[\[{]/.test(t) };
    if (/^\s*[\[{]/.test(t)) f.name = '粘贴的内容.json';
    return { files: [f], libs: [], src: '粘贴的文字（' + t.length + ' 字）' };
  }
  const fs = [...$('input[type=file]', side).files]; if (!fs.length) throw new Error('请选择' + nm + '的文件');
  return { ...(await readLocal(fs, tick)), src: fs.map(f => f.name).join('、') };
}
$('#go').onclick = async () => {
  const go = $('#go'), pr = $('#prog'), bar = $('.bar i', pr), msg = $('p', pr);
  go.disabled = true; pr.classList.remove('hide'); $('#out').classList.add('hide');
  const tick = (t, p) => { msg.textContent = t; if (p != null) bar.style.width = (p * 100) + '%'; };
  try {
    tick('读取原作', .05);
    const A = await load($('#sideA'), t => tick('原作 · ' + t));
    tick('读取疑似版本', .3);
    const B = await load($('#sideB'), t => tick('疑似 · ' + t));
    if (!A.files.length || !B.files.length) throw new Error('有一边没有读到可以比对的文件');
    const r = await analyse(A, B, tick);
    tick('完成', 1);
    render(r, A.src, B.src);
    setTimeout(() => pr.classList.add('hide'), 600);
  } catch (e) {
    tick('出错了：' + e.message, 0);
  } finally { go.disabled = false; }
};

/* ---------------- 一键查 / 登记 ---------------- */
$$('#modes button').forEach(b => b.onclick = () => { $$('#modes button').forEach(x => x.classList.toggle('on', x === b)); $$('.mode').forEach(m => m.classList.toggle('hide', m.id !== 'mode-' + b.dataset.m)); });
const lvOf = s => s >= .9 ? '二传' : s >= .3 ? '二改' : s >= .1 ? '部分借用' : '少量重合';
function progress(box) { const pr = $('.prog', box), bar = $('.bar i', pr), msg = $('p', pr); pr.classList.remove('hide'); return (t, p) => { msg.textContent = t; if (p != null) bar.style.width = (p * 100) + '%'; }; }
$('#goQ').onclick = async () => {
  const box = $('#mode-q'), go = $('#goQ'), out = $('#outQ'); go.disabled = true; out.classList.add('hide'); const tick = progress(box);
  try {
    tick('读取疑似版本', .1);
    const B = await load($('#sideQ'), t => tick(t));
    if (!B.files.length) throw new Error('没有读到可以检查的内容');
    tick('计算指纹', .4);
    const fp = await fingerprint(B, t => tick(t, .55));
    tick('在登记过的原作里找', .7);
    const r = await fetch('/api/lookup', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ fp }) }).then(x => x.json());
    if (r.error) throw new Error(r.error);
    tick('扒痕迹', .85);
    const tf = B.files.filter(f => !f.img);
    const T = traces(B, null), ids = findIds(tf, B.ids0), sale = [...saleSignals(tf).entries()];
    let h = '';
    if (r.results.length) {
      const top = r.results[0];
      h += `<div class="verdict"><div class="score"><b>${pct(top.score)}</b><span>和原作重合</span></div><div class="k" style="font-size:11px;color:var(--mute);letter-spacing:2px">认出来了</div><div class="lv red">${esc(lvOf(top.score))}${sale.length && top.score >= .3 ? ' · 疑似二贩' : ''}</div><div class="ds">这份很可能来自《${esc(top.name)}》，作者 ${esc(top.author)}${top.contact ? '（' + esc(top.contact) + '）' : ''}，${new Date(top.created).toLocaleDateString('zh-CN')} 登记。</div>
      <div class="meters">${top.np ? meter('文字', top.prose, `${top.mp} / ${top.np}`) : ''}${top.nc >= 5 ? meter('代码', top.code, `${top.mc} / ${top.nc}`) : ''}${top.ni >= 1 ? meter('图片', top.img, `${top.mi} / ${top.ni}`) : ''}${meter('这份里来自原作', top.ofB, '占疑似版本的比例')}</div></div>`;
      if (r.results.length > 1) h += `<div class="blk"><h3>其他可能的原作</h3><ul class="lst">${r.results.slice(1).map(x => `<li>《${esc(x.name)}》 · ${esc(x.author)} <span style="float:right;color:var(--red)">${pct(x.score)}%</span></li>`).join('')}</ul></div>`;
    } else h += `<div class="verdict"><div class="lv">没认出来</div><div class="ds">在已经登记的 ${r.registered} 份原作里，没有找到明显重合。原作还没登记的话，请作者先到「登记原作」登记一次。</div></div>`;
    h += traceBlock(T, '这份');
    if (ids.length) h += `<div class="blk"><h3>ID 线索 <small>这份里出现的账号</small></h3><ul class="lst">${ids.slice(0, 30).map(x => `<li><em>${esc(x.kind)}</em> · <b style="font-weight:600">${esc(x.id)}</b><br><small>…${esc(x.ctx)}… · ${esc(short(x.file))}</small></li>`).join('')}</ul></div>`;
    if (sale.length) h += `<div class="blk"><h3>二贩迹象</h3><ul class="lst">${sale.map(([k, a]) => `<li><em>${esc(k)}</em> · ${a.map(x => `…${esc(x.ctx)}…`).join('<br>')}</li>`).join('')}</ul></div>`;
    if (!T.length && !ids.length) h += `<p class="note">这份里没有扒到账号线索。可以试试贴贩子的网站链接，或者传他发的整包文件，线索会多很多。</p>`;
    h += `<p class="note">想要逐段对照的证据，去「比对两份」放原作和这份。</p>`;
    out.innerHTML = h; out.classList.remove('hide'); tick('完成', 1); out.scrollIntoView({ behavior: 'smooth', block: 'start' });
  } catch (e) { tick('出错了：' + e.message, 0); } finally { go.disabled = false; }
};
const MY = () => { try { return JSON.parse(localStorage.getItem('xsj_my') || '[]'); } catch { return []; } };
function renderMy() {
  const L = MY(); const el = $('#myList'); if (!el) return;
  el.innerHTML = L.length ? `<h3 style="font:600 14px var(--serif);margin:18px 0 6px">这台手机登记过的</h3><ul class="lst">${L.map((x, i) => `<li>《${esc(x.name)}》 · ${new Date(x.t).toLocaleDateString('zh-CN')} <button class="mini" data-i="${i}">撤销登记</button><br><small>管理口令 ${esc(x.admin)}（换手机前记下来）</small></li>`).join('')}</ul>` : '';
  $$('.mini', el).forEach(b => b.onclick = async () => { const x = MY()[+b.dataset.i]; if (!confirm('撤销《' + x.name + '》的登记？')) return; const r = await fetch('/api/unregister', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id: x.id, admin: x.admin }) }).then(r => r.json()); if (r.ok) { const L2 = MY(); L2.splice(+b.dataset.i, 1); localStorage.setItem('xsj_my', JSON.stringify(L2)); renderMy(); } else alert(r.error || '没成功'); });
}
$('#goR').onclick = async () => {
  const box = $('#mode-r'), go = $('#goR'), out = $('#outR'); go.disabled = true; out.classList.add('hide'); const tick = progress(box);
  try {
    const name = $('#rName').value.trim(), author = $('#rAuthor').value.trim(), contact = $('#rContact').value.trim();
    if (!name || !author) throw new Error('请填作品名和作者');
    if (!$('#rOk').checked) throw new Error('请先勾选：这是我自己的原创作品');
    tick('读取原作', .1);
    const A = await load($('#sideR'), t => tick(t));
    tick('计算指纹', .4);
    const fp = await fingerprint(A, t => tick(t, .6));
    tick('登记中', .85);
    const r = await fetch('/api/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name, author, contact, kinds: (A.kinds || []).join(' '), fp }) }).then(x => x.json());
    if (r.error) throw new Error(r.error);
    const L = MY(); L.unshift({ id: r.id, admin: r.admin, name, t: Date.now() }); localStorage.setItem('xsj_my', JSON.stringify(L));
    out.innerHTML = `<div class="verdict"><div class="lv">登记好了</div><div class="ds">《${esc(name)}》已经登记，只存了指纹，没有存文件。以后任何人在「一键查」里放贩子卖的那份，都能认出是你的。</div><div class="ds" style="margin-top:8px">管理口令：<b>${esc(r.admin)}</b>（撤销登记用，请记下来）</div></div>`;
    out.classList.remove('hide'); tick('完成', 1); renderMy();
  } catch (e) { tick('出错了：' + e.message, 0); } finally { go.disabled = false; }
};
renderMy();
fetch('/api/stats').then(r => r.json()).then(s => { if (s.registered != null) $('#regCount').textContent = s.registered; }).catch(() => {});


/* ---------------- 原链接扒贩子 ---------------- */
$('#goH').onclick = async () => {
  const box = $('#mode-h'), go = $('#goH'), out = $('#outH'); go.disabled = true; out.classList.add('hide'); const tick = progress(box);
  try {
    let u = $('#hUrl').value.trim(); if (!u) throw new Error('请贴你的原作链接'); if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    tick('读取原作，算出它的文件指纹', .08);
    const H = await fetch('/api/hunt?u=' + encodeURIComponent(u)).then(x => x.json()); if (H.error) throw new Error(H.error);
    const cands = H.candidates.filter(c => c.url);
    let h = `<div class="verdict"><div class="k" style="font-size:11px;color:var(--mute);letter-spacing:2px">全网找到</div><div class="lv ${cands.length ? 'red' : ''}">${cands.length ? cands.length + ' 个疑似副本' : '暂时没找到副本'}</div><div class="ds">${cands.length ? '这些网站用了和你一模一样的文件，或者标题一样。下面逐个自动比对和扒痕迹。' : '公开索引里还没有别的网站用你的文件。贩子的链接被人打开、被收录以后才找得到，过几天可以再查一次。'}</div></div><div id="hList"></div>`;
    out.innerHTML = h; out.classList.remove('hide');
    if (!cands.length) { tick('完成', 1); return; }
    tick('读取原作内容', .15);
    const A = { ...(await crawl(H.origin, t => tick('读取原作：' + t))), src: H.origin }; await enrich(A);
    const list = $('#hList'); const check = cands.slice(0, 8);
    for (let i = 0; i < check.length; i++) {
      const c = check[i]; tick(`扒第 ${i + 1} / ${check.length} 个：${c.host}`, .2 + .75 * i / check.length);
      const card = document.createElement('div'); card.className = 'blk'; card.innerHTML = `<h3>${esc(c.host)} <small>${esc(c.why.join(' · '))}</small></h3><p class="note">正在扒…</p>`; list.appendChild(card);
      try {
        const B = { ...(await crawl(c.url, () => {})), src: c.url };
        if (!B.files.length) throw new Error('打不开或者需要登录');
        const r = await analyse(A, B, () => {}); const v0 = judge(r); const sc = v0.score; const v = { score: sc, cls: sc >= 35 ? 'red' : '', level: sc >= 70 ? '高度相似' : sc >= 35 ? '明显相似' : sc >= 15 ? '部分相似' : '不像同一份', reasons: sc >= 35 ? v0.reasons : [] };
        if (v.score < 15) { card.innerHTML = `<h3>${esc(c.host)} <small>${esc(c.why.join(' · '))}</small></h3><p class="note">${esc(v.level)} · ${v.score}，只是${c.strong ? '用了同一份公共文件' : '标题一样'}，内容对不上，跳过。</p>`; card.classList.add('weak'); continue; }
        // 只留贩子这边的：原作里出现过的一律不算
        const srv = (r.trB || []).filter(x => /新接|账号|仓库|项目|云开发|穿透|统计/.test(x.kind));
        const ids = r.idsB.filter(x => x.onlyB);
        card.innerHTML = `<h3>${esc(c.host)} <small>${esc(c.why.join(' · '))}</small></h3>
          <p><span class="chip ${v.cls === 'red' ? 'r' : ''}">${esc(v.level)} · ${v.score}</span> ${v.reasons.map(x => `<span class="chip">${esc(x)}</span>`).join(' ')}</p>
          <ul class="lst"><li><em>贩子的网站</em> · <b style="font-weight:600">${esc(c.host)}</b><br><small>托管在 ${esc(platOf(c.host))}${c.last ? ' · 最近一次被收录 ' + new Date(c.last).toLocaleDateString('zh-CN') : ''} · <a href="${esc(c.url)}" target="_blank" rel="noopener">打开</a></small></li>
          ${srv.length ? srv.slice(0, 12).map(x => `<li><em>贩子的${esc(x.kind.replace('（原作没有）', '').replace(/^新接的/, ''))}</em> · <b style="font-weight:600">${esc(x.val)}</b><br><small>原作里没有，是贩子加的</small></li>`).join('') : `<li><em>贩子自己的服务器</em> · 没有发现<br><small>没接新的服务器，只是原样挂在上面的网站上</small></li>`}
          ${ids.slice(0, 8).map(x => `<li><em>${esc(x.kind)}</em> · <b style="font-weight:600">${esc(x.id)}</b> <span class="chip r" style="font-size:10px;padding:0 6px">原作没有</span><br><small>…${esc(x.ctx)}…</small></li>`).join('')}</ul>`;
      } catch (e) { card.innerHTML = `<h3>${esc(c.host)} <small>${esc(c.why.join(' · '))}</small></h3><ul class="lst"><li><em>贩子的网站</em> · <b style="font-weight:600">${esc(c.host)}</b><br><small>托管在 ${esc(platOf(c.host))}${c.last ? ' · 最近一次被收录 ' + new Date(c.last).toLocaleDateString('zh-CN') : ''}</small></li><li><em>现在</em> · ${esc(e.message)}<br><small>内容读不到，没法比对；${c.strong ? '它用过你一模一样的文件' : '只知道标题一样'}</small></li></ul>`; if (!c.strong) card.classList.add('weak'); }
    }
    [...list.querySelectorAll('.blk.weak')].forEach(x => list.appendChild(x));
    if (cands.length > check.length) { const more = document.createElement('div'); more.className = 'blk'; more.innerHTML = `<h3>还有 ${cands.length - check.length} 个</h3><ul class="lst">${cands.slice(check.length).map(c => `<li><a href="${esc(c.url)}" target="_blank" rel="noopener">${esc(c.host)}</a> <small>${esc(c.why.join(' · '))}</small></li>`).join('')}</ul>`; list.appendChild(more); }
    tick('完成', 1);
  } catch (e) { tick('出错了：' + e.message, 0); } finally { go.disabled = false; }
};

window.__suyuan = { tokenize, codeCompare, phrases, markers, saleSignals, judge, unzip, pngCard, expandJSON, proseCompare, findIds };
})();
