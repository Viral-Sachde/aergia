// Renders tools/cover.html at 2x into docs/aergia-cover.png (README and the GitHub social preview, 1280 by 640)
// and site/img/og.png (link previews, 1200 by 630). Usage: node tools/cover.mjs
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import {spawn} from 'node:child_process';
const ROOT = path.resolve(import.meta.dirname, '..'), sleep = t => new Promise(r => setTimeout(r, t));
const T = {'.html': 'text/html', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.webp': 'image/webp', '.png': 'image/png'};
const server = http.createServer((q, r) => { const f = path.join(ROOT, decodeURIComponent(new URL(q.url, 'http://x').pathname)); if (!f.startsWith(ROOT) || !fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, {'content-type': T[path.extname(f)] || 'application/octet-stream'}); fs.createReadStream(f).pipe(r); }).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const D = fs.mkdtempSync(os.tmpdir() + '/aergia-cover-');
const c = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${D}`, '--no-first-run', '--hide-scrollbars', 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
try {
  const port = await new Promise(y => { let e = ''; c.stderr.on('data', d => { e += d; const m = /ws:\/\/[^:]+:(\d+)/.exec(e); if (m) y(m[1]); }); });
  const p = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const w = {}; ws.onmessage = m => { const d = JSON.parse(m.data); w[d.id]?.(d); };
  const cmd = (method, params = {}) => new Promise((y, no) => { const id = ++n; w[id] = d => d.error ? no(Error(d.error.message)) : y(d.result); ws.send(JSON.stringify({id, method, params})); });
  await cmd('Emulation.setDeviceMetricsOverride', {width: 1280, height: 640, deviceScaleFactor: 2, mobile: false});
  await cmd('Page.navigate', {url: `http://127.0.0.1:${server.address().port}/tools/cover.html`}); await sleep(1500);
  await cmd('Runtime.evaluate', {expression: 'document.fonts.ready', awaitPromise: true}); await sleep(300);
  fs.writeFileSync(path.join(ROOT, 'docs/aergia-cover.png'), Buffer.from((await cmd('Page.captureScreenshot', {format: 'png'})).data, 'base64'));
  // Link previews: the same picture scaled to 630 high and trimmed to 1200 wide.
  await cmd('Emulation.setDeviceMetricsOverride', {width: 1280, height: 640, deviceScaleFactor: 1, mobile: false}); await sleep(300);
  const k = 630 / 640, cw = 1200 / k;
  fs.writeFileSync(path.join(ROOT, 'site/img/og.png'), Buffer.from((await cmd('Page.captureScreenshot', {format: 'png', clip: {x: (1280 - cw) / 2, y: 0, width: cw, height: 640, scale: k}})).data, 'base64'));
  console.log('docs/aergia-cover.png and site/img/og.png written');
} finally { c.kill(); server.close(); }
