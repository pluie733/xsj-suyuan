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
const TEXT_EXT = /\.(html?|m?js|css|json|txt|md|svg|webmanifest)$/i;
const IMG_EXT = /\.(png|jpe?g|webp|gif|avif|bmp|ico)$/i;
// 常见公共库：两边都用同一个库不算搬运
const LIB_RE = /(jquery|vue(\.global|\.runtime)?(\.prod)?(\.min)?\.js|react(-dom)?(\.production)?|lodash|three(\.module)?(\.min)?\.js|chart(\.umd)?(\.min)?\.js|swiper|howler|peerjs|jszip|marked|katex|highlight|dayjs|moment|axios|gsap|anime(\.min)?\.js|tailwind|bootstrap|font-?awesome|html2canvas|qrcode|crypto-js|localforage|dexie|pako|sortable|hammer|animate\.css|normalize\.css|leaflet|echarts|socket\.io|firebase|supabase)/i;
const CDN_RE = /(cdn\.jsdelivr\.net|unpkg\.com|cdnjs\.cloudflare\.com|cdn\.bootcdn\.net|cdn\.staticfile|lib\.baomitu|fonts\.googleapis|fonts\.gstatic|code\.jquery|cdn\.tailwindcss|esm\.sh|ajax\.googleapis)/i;

/* ---------------- 读取：链接 ---------------- */
async function proxied(u) {
  const r = await fetch('/api/fetch?u=' + encodeURIComponent(u));
  if (!r.ok) throw new Error((await r.text()).slice(0, 80) || ('HTTP ' + r.status));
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
  const files = []; const libs = [];
  for (const f of list) {
    tick('读取 ' + f.name);
    const buf = await f.arrayBuffer();
    if (/\.zip$/i.test(f.name)) { for (const z of await unzip(buf)) push(z.name, z.buf); }
    else push(f.name, buf);
  }
  function push(name, buf) {
    if (files.length >= LIMIT.files) return;
    if (/(^|\/)(__MACOSX|\.git|node_modules)\//.test(name)) return;
    if (LIB_RE.test(name.split('/').pop())) { libs.push(name); return; }
    if (IMG_EXT.test(name)) files.push({ name, buf, img: true });
    else if (TEXT_EXT.test(name)) files.push({ name, text: dec(buf) });
  }
  return { files, libs };
}
async function unzip(buf) {
  const v = new DataView(buf); const u8 = new Uint8Array(buf); const out = [];
  let e = -1;
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 70000); i--) if (v.getUint32(i, true) === 0x06054b50) { e = i; break; }
  if (e < 0) throw new Error('zip 读不出来');
  const n = v.getUint16(e + 10, true); let p = v.getUint32(e + 16, true);
  for (let k = 0; k < n; k++) {
    if (v.getUint32(p, true) !== 0x02014b50) break;
    const method = v.getUint16(p + 10, true), csize = v.getUint32(p + 20, true);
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
    if (!m.has(k)) m.set(k, []); const a = m.get(k); if (a.length < 3) a.push({ file: f.name, ctx });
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

/* ---------------- 分析 ---------------- */
async function analyse(A, B, tick) {
  const tA = A.files.filter(f => !f.img), tB = B.files.filter(f => !f.img);
  const iA = A.files.filter(f => f.img), iB = B.files.filter(f => f.img);
  tick('切分代码', .55);
  for (const side of [tA, tB]) {
    let budget = LIMIT.tokens; // 每一边单独计算上限
    for (const f of side) { f.tk = tokenize(f); if (f.tk.toks.length > budget) { f.tk.toks.length = f.tk.norm.length = f.tk.pos.length = Math.max(0, budget); } budget -= f.tk.toks.length; }
  }
  await idle();
  tick('比对原样代码', .62);
  const dict = new Map();
  const exact = codeCompare(tA, tB, 'toks', 18, dict); await idle();
  tick('比对改名后的结构', .7);
  const struct = codeCompare(tA, tB, 'norm', 32, new Map()); await idle();
  tick('比对文案和提示词', .78);
  const pA = phrases(tA), pB = phrases(tB);
  const sharedP = [...pA.keys()].filter(p => pB.has(p));
  const mA = markers(tA), mB = markers(tB);
  const sharedM = [...mA.keys()].filter(k => mB.has(k));
  const auA = authorLines(tA), auB = authorLines(tB);
  const lostAuthor = [...auA].filter(x => !auB.has(x)).slice(0, 8);
  const newAuthor = [...auB].filter(x => !auA.has(x)).slice(0, 8);
  const sA = saleSignals(tA), sB = saleSignals(tB);
  const newSale = [...sB.entries()].filter(([k]) => !sA.has(k));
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
    exact, struct,
    phr: { a: pA.size, b: pB.size, shared: sharedP, rate: pA.size ? sharedP.length / pA.size : 0 },
    mark: { a: mA.size, shared: sharedM.map(k => [k, mA.get(k)]), rate: mA.size ? sharedM.length / mA.size : 0 },
    img: { a: IA.length, b: IB.length, pairs: imgPairs, rate: IA.length ? imgPairs.length / IA.length : 0 },
    lostAuthor, newAuthor, newSale,
    libsA: A.libs, libsB: B.libs, nA: A.files.length, nB: B.files.length
  };
  r.verdict = judge(r);
  return r;
}
const idle = () => new Promise(r => setTimeout(r, 0));

function judge(r) {
  const code = Math.max(r.exact.inB, r.struct.inB * .9);
  const parts = [[code, .45], [r.phr.rate, .25], [r.img.rate, .15], [r.mark.rate, .15]];
  let w = 0, s = 0; for (const [v, k] of parts) { if (v === undefined) continue; s += v * k; w += k; }
  // 没有可比的图片时不扣分
  if (!r.img.a) { s -= r.img.rate * .15; w -= .15; }
  if (!r.exact.totA) { s -= code * .45; w -= .45; }
  const score = Math.round(100 * (w ? s / w : 0));
  const extraB = 1 - r.exact.ofB; // 疑似版本里不来自原作的代码占比
  const reasons = [];
  let level, cls = 'red', desc;
  if ((r.exact.inB >= .85 && extraB < .2) || (score >= 85 && r.exact.inB >= .7)) {
    level = '二传'; desc = '原作的代码几乎原样出现在疑似版本里，改动很少。';
  } else if (score >= 35 || r.exact.inB >= .3 || r.struct.inB >= .45 || r.img.pairs.length >= 5 || r.phr.shared.length >= 20) {
    level = '二改'; desc = '疑似版本大量沿用了原作的代码、文案或图片，并做了修改。';
  } else if (score >= 15 || r.exact.inB >= .1 || r.img.pairs.length >= 2) {
    level = '部分借用'; cls = ''; desc = '有一部分内容和原作相同，需要看下面的具体片段再判断。';
  } else { level = '未见明显搬运'; cls = ''; desc = '两边的代码、文案和图片重合很少。'; }
  const sale = r.newSale.length >= 1 && (level === '二传' || level === '二改');
  if (sale) reasons.push('疑似二贩');
  if (r.lostAuthor.length && (level === '二传' || level === '二改')) reasons.push('原作者署名被删');
  if (r.newAuthor.length && (level === '二传' || level === '二改')) reasons.push('出现新的署名');
  if (r.exact.inB < .3 && r.struct.inB >= .45) reasons.push('改过名字的结构搬运');
  return { level, cls, desc, score, sale, reasons };
}

/* ---------------- 界面 ---------------- */
const pct = v => Math.round(v * 100);
function meter(k, v, note) { return `<div class="mt"><div class="k">${k}</div><div class="v">${pct(v)}<small>%</small></div><div class="t"><i style="width:${pct(v)}%"></i></div>${note ? `<div class="k" style="margin-top:4px">${note}</div>` : ''}</div>`; }
function render(r, srcA, srcB) {
  const v = r.verdict;
  const snips = r.exact.regions.filter(x => x.n >= 30).slice(0, 6);
  let h = `<div class="verdict"><div class="score"><b>${v.score}</b><span>相似度指数</span></div>
    <div class="k" style="font-size:11px;color:var(--mute);letter-spacing:2px">结论</div>
    <div class="lv ${v.cls}">${esc(v.level)}${v.sale ? ' · 疑似二贩' : ''}</div><div class="ds">${esc(v.desc)}</div>
    ${v.reasons.length ? `<div class="chips">${v.reasons.map(x => `<span class="chip r">${esc(x)}</span>`).join('')}</div>` : ''}
    <div class="meters">
      ${meter('代码原样', r.exact.inB, `原作有这么多被原样搬过去`)}
      ${meter('改名后的结构', r.struct.inB, '抹掉名字只看骨架')}
      ${meter('文案 / 提示词', r.phr.rate, `${r.phr.shared.length} / ${r.phr.a} 句相同`)}
      ${meter('图片', r.img.rate, `${r.img.pairs.length} / ${r.img.a} 张相同或相似`)}
    </div>
    <div class="ds" style="margin-top:10px;font-size:11px">A 读到 ${r.nA} 个文件，B 读到 ${r.nB} 个文件 · 疑似版本里约 ${pct(1 - r.exact.ofB)}% 的代码不来自原作${r.libsA.length || r.libsB.length ? ` · 已跳过公共库 ${new Set([...r.libsA, ...r.libsB].map(x => x.split('/').pop())).size} 个` : ''}</div>
  </div>`;
  if (r.newSale.length) h += `<div class="blk"><h3>二贩迹象 <small>B 里新出现、A 里没有</small></h3><ul class="lst">${r.newSale.map(([k, a]) => `<li><em>${esc(k)}</em> · ${a.map(x => `…${esc(x.ctx)}… <small>${esc(short(x.file))}</small>`).join('<br>')}</li>`).join('')}</ul></div>`;
  if ((r.lostAuthor.length || r.newAuthor.length) && /二传|二改/.test(v.level)) h += `<div class="blk"><h3>署名 <small>作者信息的变化</small></h3><ul class="lst">${r.lostAuthor.map(x => `<li><em>B 里不见了</em> · ${esc(x)}</li>`).join('')}${r.newAuthor.map(x => `<li><em>B 里新出现</em> · ${esc(x)}</li>`).join('')}</ul></div>`;
  if (snips.length) h += `<div class="blk"><h3>原样搬运的代码 <small>最长的 ${snips.length} 段</small></h3>${snips.map(s => { const t = s.src.slice(s.a, s.b); return `<div class="snip"><div class="fn">${esc(short(s.file))} · ${s.n} 个记号 · ${t.length} 字符</div><pre>${esc(t.length > 1400 ? t.slice(0, 1400) + '\n…（后面还有 ' + (t.length - 1400) + ' 字符相同）' : t)}</pre></div>`; }).join('')}</div>`;
  if (r.phr.shared.length) { const top = [...r.phr.shared].sort((a, b) => b.length - a.length).slice(0, 30); h += `<div class="blk"><h3>相同的文案 / 提示词 <small>${r.phr.shared.length} 句，按长度列前 ${top.length}</small></h3><ul class="lst">${top.map(x => `<li>${esc(x.length > 160 ? x.slice(0, 160) + '…' : x)}</li>`).join('')}</ul></div>`; }
  if (r.img.pairs.length) h += `<div class="blk"><h3>相同或相似的图片 <small>左 A · 右 B</small></h3><div class="imgs">${r.img.pairs.slice(0, 24).map(p => `<div class="ip"><div class="two"><img src="${p.a.thumb || ''}" alt=""><img src="${p.b.thumb || ''}" alt=""></div>${p.same ? '完全相同' : '看起来一样（差 ' + p.d + '/64）'}<br>${esc(short(p.b.name).split('/').pop())}</div>`).join('')}</div></div>`;
  if (r.mark.shared.length) h += `<div class="blk"><h3>相同的作者特征 <small>${r.mark.shared.length} / ${r.mark.a} 个独特命名</small></h3><ul class="lst">${r.mark.shared.slice(0, 40).map(([k, w]) => `<li>${esc(k)} <small>${esc(w)}</small></li>`).join('')}</ul></div>`;
  h += `<div class="acts"><button id="dl" class="dark">下载证据报告</button><button id="cp">复制结论</button></div>
    <p class="note">生成时间 ${new Date().toLocaleString('zh-CN', { hour12: false })} · 结果只是参考证据，不是法律结论。</p>`;
  const out = $('#out'); out.innerHTML = h; out.classList.remove('hide');
  out.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const summary = `【小手机溯源 扫描结论】${v.level}${v.sale ? ' · 疑似二贩' : ''}（相似度指数 ${v.score}）\n原作 A：${srcA}\n疑似 B：${srcB}\n代码原样 ${pct(r.exact.inB)}% · 改名后结构 ${pct(r.struct.inB)}% · 文案 ${r.phr.shared.length}/${r.phr.a} 句相同 · 图片 ${r.img.pairs.length}/${r.img.a} 张相同或相似${v.reasons.length ? '\n' + v.reasons.join('、') : ''}\n${new Date().toLocaleString('zh-CN', { hour12: false })} · 仅供参考`;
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
  side.mode = 'url';
  $$('.tabs button', side).forEach(b => b.onclick = () => {
    side.mode = b.dataset.m; $$('.tabs button', side).forEach(x => x.classList.toggle('on', x === b));
    $('.in-url', side).classList.toggle('hide', side.mode !== 'url'); $('.in-file', side).classList.toggle('hide', side.mode !== 'file');
  });
  $('input[type=file]', side).onchange = e => { const fs = [...e.target.files]; $('.picked', side).textContent = fs.length ? fs.map(f => f.name).join('、') : ''; };
}
async function load(side, tick) {
  if (side.mode === 'url') {
    let u = $('input[type=url]', side).value.trim(); if (!u) throw new Error('请填 ' + (side.id === 'sideA' ? '原作' : '疑似版本') + ' 的链接');
    if (!/^https?:\/\//i.test(u)) u = 'https://' + u;
    return { ...(await crawl(u, tick)), src: u };
  }
  const fs = [...$('input[type=file]', side).files]; if (!fs.length) throw new Error('请选择 ' + (side.id === 'sideA' ? '原作' : '疑似版本') + ' 的文件');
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
window.__suyuan = { tokenize, codeCompare, phrases, markers, saleSignals, judge, unzip };
})();
