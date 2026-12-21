// Checks a deployed site in headless Chrome: the landing page and the web app load without
// errors, the Rust engine runs, and the live counts answer. Usage: node tests/e2e/smoke.mjs https://aergia-app.vercel.app
import fs from 'node:fs'; import os from 'node:os'; import {spawn} from 'node:child_process';
const SITE = (process.argv[2] || 'https://aergia-app.vercel.app').replace(/\/$/, ''), D = fs.mkdtempSync(os.tmpdir() + '/aergia-smoke-');
let failed = 0; const ok = (m, v) => { console.log(v ? 'PASS' : 'FAIL', m); failed += !v; }, sleep = t => new Promise(r => setTimeout(r, t));
const c = spawn(process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome', ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${D}`, '--no-first-run', 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
try {
  const port = await new Promise(y => { let e = ''; c.stderr.on('data', d => { e += d; const m = /ws:\/\/[^:]+:(\d+)/.exec(e); if (m) y(m[1]); }); });
  const p = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(p.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const w = {}, errors = [];
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) w[d.id]?.(d); else if (d.method === 'Runtime.exceptionThrown' || d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error' || d.method === 'Log.entryAdded' && d.params.entry.level === 'error') errors.push(JSON.stringify(d.params).slice(0, 200)); };
  const cmd = (method, params = {}) => new Promise(y => { const id = ++n; w[id] = d => y(d.result); ws.send(JSON.stringify({id, method, params})); });
  const ev = async x => (await cmd('Runtime.evaluate', {expression: x, awaitPromise: true, returnByValue: true})).result?.value;
  await cmd('Runtime.enable'); await cmd('Log.enable');
  await cmd('Page.navigate', {url: SITE + '/'}); for (let i = 0; i < 60 && !await ev(`document.querySelectorAll('#hbits i').length === 256 && document.getElementById('vsame').textContent !== '0'`); i++) await sleep(250);
  ok(`landing page ${SITE}/`, await ev(`document.title.startsWith('Aergia') && !!document.querySelector('#download') && document.querySelectorAll('#hbits i').length === 256 && /^\\d+$/.test(document.getElementById('vsame').textContent)`));
  await cmd('Page.navigate', {url: SITE + '/app/'}); for (let i = 0; i < 100 && !await ev('window.aergia?.state.rust === true && !!document.querySelector(".source button")'); i++) await sleep(100);
  ok('web app starts, Rust engine on', await ev('!!window.aergia && aergia.state.rust === true && !!document.querySelector(".source button")'));
  ok('downloads are linked to the latest release', await (async () => { await cmd('Page.navigate', {url: SITE + '/'}); await sleep(1500); return ev(`[...document.querySelectorAll('a[href*="releases/latest/download/"]')].length === 2`); })());
  const t = await (await fetch(SITE + '/api/count/', {cache: 'no-store'})).json();
  ok(`live counts: ${t.visits} visits, ${t.visitors} unique visitors, ${t.users} people sweeping`, [t.visits, t.visitors, t.users].every(Number.isInteger) && t.visits >= t.visitors);
  ok(`daily counts: ${t.today.visits} visits today, ${t.days.length} days`, t.days.length === 14 && t.days.at(-1).day === new Date().toISOString().slice(0, 10) && t.today.visits <= t.visits && t.days.every(d => d.visits >= d.visitors));
  const bad = await fetch(SITE + '/api/count/', {method: 'POST', body: JSON.stringify({kind: 'visit', id: 'x'})});
  ok('the counter refuses a malformed id', bad.status === 400);
  for (let i = 0; i < 40 && !await ev(`'n' in document.getElementById('visits').dataset`); i++) { await ev(`document.getElementById('count').scrollIntoView()`); await sleep(250); }
  ok('landing page shows the counts', await ev(`/^[\\d,]+$/.test(document.getElementById('visits').textContent) && 'n' in document.getElementById('visits').dataset`));
  ok('landing page shows today and 14 day bars', await ev(`'n' in document.getElementById('visits-today').dataset && document.querySelectorAll('#bars i').length === 14`));
  const badge = await (await fetch(SITE + '/api/badge/?show=visitors')).json();
  ok(`README badge: ${badge.label} ${badge.message}`, badge.schemaVersion === 1 && badge.label === 'unique visitors');
  ok('no errors: ' + errors.join(' | '), !errors.length);
} catch (e) { console.log('ERROR', e.message); failed++; }
c.kill(); setTimeout(() => { fs.rmSync(D, {recursive: true, force: true}); console.log(failed ? failed + ' FAILED' : 'ALL PASSED'); process.exit(failed ? 1 : 0); }, 500);
