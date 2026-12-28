// 小手机溯源 · 抓取代理
// 只做一件事：帮浏览器读取公开网页上的文件（绕开跨域限制）。比对全部在用户自己的浏览器里完成。
const MAX = 8 * 1024 * 1024; // 单个文件最大 8MB

function bad(host) {
  return /^(localhost|127\.|10\.|192\.168\.|169\.254\.|0\.|\[?::1\]?$)/i.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) || host.endsWith('.local') || host.endsWith('.internal');
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    if (url.pathname === '/api/fetch') {
      const cors = { 'access-control-allow-origin': '*', 'access-control-expose-headers': 'x-final-url,content-type' };
      if (req.method === 'OPTIONS') return new Response(null, { headers: { ...cors, 'access-control-allow-headers': '*' } });
      let t;
      try { t = new URL(url.searchParams.get('u') || ''); } catch { return new Response('链接不对', { status: 400, headers: cors }); }
      if (!/^https?:$/.test(t.protocol) || bad(t.hostname)) return new Response('不支持这个地址', { status: 400, headers: cors });
      try {
        const r = await fetch(t.toString(), {
          redirect: 'follow',
          headers: { 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1 xsj-suyuan/1.0' },
          cf: { cacheTtl: 60 }
        });
        const len = +r.headers.get('content-length') || 0;
        if (len > MAX) return new Response('文件太大', { status: 413, headers: cors });
        const buf = await r.arrayBuffer();
        if (buf.byteLength > MAX) return new Response('文件太大', { status: 413, headers: cors });
        return new Response(buf, {
          status: r.status,
          headers: { ...cors, 'content-type': r.headers.get('content-type') || 'application/octet-stream', 'x-final-url': r.url, 'cache-control': 'no-store' }
        });
      } catch (e) {
        return new Response('抓取失败：' + e.message, { status: 502, headers: cors });
      }
    }
    return env.ASSETS.fetch(req);
  }
};
