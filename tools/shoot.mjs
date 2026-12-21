// Product shots for the website: runs the real web app in headless Chrome on a folder of
// photos and saves screenshots at 2x. Usage: node tools/shoot.mjs <photo folder> <output folder>
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http'; import {spawn, execFileSync} from 'node:child_process';
const ROOT = path.resolve(import.meta.dirname, '..'), [SRC, OUT] = process.argv.slice(2).map(p => path.resolve(p)), D = fs.mkdtempSync(os.tmpdir() + '/aergia-shoot-');
fs.mkdirSync(OUT, {recursive: true});
const sleep = t => new Promise(r => setTimeout(r, t));
const files = execFileSync('find', ['.', '-type', 'f', '!', '-name', '.*'], {cwd: SRC}).toString().trim().split('\n').map(f => f.slice(2));
const T = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2'};
const server = http.createServer((q, r) => { const u = decodeURIComponent(new URL(q.url, 'http://x').pathname); let f = u.startsWith('/src/') ? path.join(SRC, u.slice(5)) : path.join(ROOT, 'site', u); if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html'); if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); } r.writeHead(200, {'content-type': T[path.extname(f)] || 'application/octet-stream'}); fs.createReadStream(f).pipe(r); }).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const BASE = `http://localhost:${server.address().port}`;
const c = spawn('/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${D}/p`, '--no-first-run', '--hide-scrollbars', 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
try {
  const port = await new Promise(y => { let e = ''; c.stderr.on('data', d => { e += d; const m = /ws:\/\/[^:]+:(\d+)/.exec(e); if (m) y(m[1]); }); });
  const p = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const w = {}; ws.onmessage = m => { const d = JSON.parse(m.data); w[d.id]?.(d); };
  const cmd = (method, params = {}) => new Promise((y, no) => { const id = ++n; w[id] = d => d.error ? no(Error(method + ' ' + d.error.message)) : y(d.result); ws.send(JSON.stringify({id, method, params})); });
  const ev = async x => { const r = await cmd('Runtime.evaluate', {expression: x, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description); return r.result.value; };
  const size = (width, height) => cmd('Emulation.setDeviceMetricsOverride', {width, height, deviceScaleFactor: 2, mobile: false});
  const shot = async (name, wait = 900) => { await sleep(wait); fs.writeFileSync(`${OUT}/${name}.png`, Buffer.from((await cmd('Page.captureScreenshot', {format: 'png'})).data, 'base64')); console.log('shot', name); };
  const idle = async () => { await sleep(300); while (await ev('aergia.state.working')) await sleep(150); };
  const click = t => ev(`[...document.querySelectorAll('button')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(t)})&&b.offsetParent).click()`);
  await size(1440, 900);
  await cmd('Page.navigate', {url: BASE + '/app/'}); for (let i = 0; i < 100 && !await ev('!!window.aergia').catch(() => false); i++) await sleep(100);
  await ev(`localStorage['aergia:theme']='lilac'`); await cmd('Page.reload'); await sleep(1500);
  await shot('app-start', 1500);
  await ev(`localStorage['aergia:theme']='paper';document.documentElement.dataset.theme='paper'`);
  await ev(`(async()=>{const root=await (await navigator.storage.getDirectory()).getDirectoryHandle('Photos',{create:true});for(const f of ${JSON.stringify(files)}){let d=root;const parts=f.split('/'),name=parts.pop();for(const x of parts)d=await d.getDirectoryHandle(x,{create:true});const wr=await (await d.getFileHandle(name,{create:true})).createWritable();await wr.write(await (await fetch('/src/'+f.split('/').map(encodeURIComponent).join('/'))).blob());await wr.close()}})()`);
  await ev(`(async()=>{await aergia.useFolder(await (await navigator.storage.getDirectory()).getDirectoryHandle('Photos'))})()`); await idle();
  await ev(`localStorage.pic=210;document.documentElement.style.setProperty('--pic','210px')`);
  await shot('app-similar', 2500);
  await ev(`document.querySelector('.group .ghead button:nth-of-type(2)').click()`); await shot('app-marked', 1200);
  await click('Clear');
  await ev(`document.querySelector('.group .tile .open').click()`); await sleep(800); await click('Side by side'); await sleep(2500);
  await ev(`(()=>{const l=document.querySelector('.lens'),r=l.getBoundingClientRect();l.dispatchEvent(new WheelEvent('wheel',{deltaY:-420,clientX:r.left+r.width*.5,clientY:r.top+r.height*.42,bubbles:true,cancelable:true}))})()`);
  await shot('app-compare', 3000);
  await ev(`document.getElementById('view').close()`);
  await click('Compress'); await shot('app-compress', 2500);
  await click('Blurry'); await shot('app-blurry', 2000);
  await click('Similar'); await size(1440, 1100); await ev('scrollTo(0,0)'); await shot('app-similar-tall', 1500);
} catch (e) { console.log('ERROR', e.message); }
c.kill(); server.close(); setTimeout(() => { fs.rmSync(D, {recursive: true, force: true}); process.exit(0); }, 500);
