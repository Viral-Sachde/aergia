// Drives a real Chrome (temporary profile, headless) through Aergia on a folder of photos.
// The web app from site/ is served locally; the folder is the browser's private file system,
// which is a real directory handle, filled with photos made by fixtures.py.
// Usage: node tests/e2e/local.mjs [folder for screenshots]
import fs from 'node:fs'; import os from 'node:os'; import path from 'node:path'; import http from 'node:http';
import {spawn, execFileSync} from 'node:child_process';

const ROOT = path.resolve(import.meta.dirname, '../..'), D = fs.mkdtempSync(os.tmpdir() + '/aergia-local-'), SHOTS = process.argv[2];
const sleep = t => new Promise(r => setTimeout(r, t));
let failed = 0; const ok = (m, v) => { console.log(v ? 'PASS' : 'FAIL', m); failed += !v; };
const CHROME = process.env.CHROME || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

execFileSync(ROOT + '/.venv/bin/python', ['-I', ROOT + '/tests/e2e/fixtures.py', D + '/fx'], {stdio: 'ignore'});
const files = execFileSync('find', ['.', '-type', 'f'], {cwd: D + '/fx'}).toString().trim().split('\n').map(f => f.slice(2));
const TYPES = {'.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css', '.wasm': 'application/wasm', '.svg': 'image/svg+xml', '.woff2': 'font/woff2', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp'};
const server = http.createServer((q, r) => {
  const u = decodeURIComponent(new URL(q.url, 'http://x').pathname);
  let f = u.startsWith('/fx/') ? path.join(D, u) : path.join(ROOT, 'site', u);
  if (fs.existsSync(f) && fs.statSync(f).isDirectory()) f = path.join(f, 'index.html');
  if (!fs.existsSync(f)) { r.writeHead(404); return r.end(); }
  r.writeHead(200, {'content-type': TYPES[path.extname(f)] || 'application/octet-stream'}); fs.createReadStream(f).pipe(r);
}).listen(0, '127.0.0.1');
await new Promise(r => server.once('listening', r));
const BASE = `http://localhost:${server.address().port}`;

const chrome = spawn(CHROME, ['--headless=new', '--remote-debugging-port=0', `--user-data-dir=${D}/prof`, '--no-first-run', '--no-default-browser-check', '--window-size=1500,950', 'about:blank'], {stdio: ['ignore', 'ignore', 'pipe']});
const quit = c => { chrome.kill(); server.close(); setTimeout(() => { fs.rmSync(D, {recursive: true, force: true}); process.exit(c); }, 800); };
setTimeout(() => { console.log('TIMEOUT'); quit(1); }, 300000).unref();

try {
  const port = await new Promise((y, n) => { let e = ''; chrome.stderr.on('data', d => { e += d; const m = /DevTools listening on ws:\/\/[^:]+:(\d+)/.exec(e); if (m) y(m[1]); }); chrome.on('exit', () => n(Error('Chrome quit: ' + e.slice(0, 300)))); });
  const page = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page');
  const ws = new WebSocket(page.webSocketDebuggerUrl); await new Promise(r => ws.onopen = r);
  let n = 0; const wait = {}, errors = [];
  ws.onmessage = m => { const d = JSON.parse(m.data); if (d.id) wait[d.id]?.(d); else if (d.method === 'Runtime.exceptionThrown') errors.push(d.params.exceptionDetails.exception?.description || d.params.exceptionDetails.text); else if (d.method === 'Runtime.consoleAPICalled' && d.params.type === 'error') errors.push(d.params.args.map(a => a.value ?? a.description).join(' ')); };
  const cmd = (method, params = {}) => new Promise((y, no) => { const id = ++n; wait[id] = d => d.error ? no(Error(method + ': ' + d.error.message)) : y(d.result); ws.send(JSON.stringify({id, method, params})); });
  await cmd('Runtime.enable'); await cmd('Page.enable');
  const ev = async x => { const r = await cmd('Runtime.evaluate', {expression: x, awaitPromise: true, returnByValue: true}); if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text); return r.result.value; };
  const go = async url => { await cmd('Page.navigate', {url}); for (let i = 0; i < 100 && !await ev('!!window.aergia').catch(() => false); i++) await sleep(100); };
  const shot = async (f, full) => {
    if (!SHOTS) return; await sleep(700);
    const clip = full ? {x: 0, y: 0, width: 1500, height: await ev('document.documentElement.scrollHeight'), scale: .5} : undefined;
    if (full) { await ev("document.querySelectorAll('.rv,#race').forEach(e=>e.classList.add('on'))"); await sleep(1300); }
    fs.writeFileSync(`${SHOTS}/local-${f}.png`, Buffer.from((await cmd('Page.captureScreenshot', full ? {clip, captureBeyondViewport: true} : {})).data, 'base64'));
  };
  const S = x => ev(`(()=>{const S=aergia.state;return ${x}})()`);
  const idle = async () => { await sleep(200); while (await ev('aergia.state.working')) await sleep(100); };
  const err = () => ev("document.getElementById('error').textContent");
  const click = (t, scope = 'body') => ev(`(()=>{const b=[...document.querySelectorAll('${scope} button')].find(b=>b.textContent.trim().startsWith(${JSON.stringify(t)})&&!b.disabled&&b.offsetParent!==null);if(!b)throw Error('no button '+${JSON.stringify(t)});b.click()})()`);
  const press = (k, t) => ev(`(()=>{const o=[...document.querySelectorAll('.tile')].find(t=>t.querySelector('img')?.item?.key===${JSON.stringify(k)});if(!o)throw Error('no tile ${k}');const b=[...o.querySelectorAll('.cap button,.corner')].find(b=>(b.title||b.textContent).startsWith(${JSON.stringify(t)}));if(!b)throw Error('no ${t} on ${k}');b.click()})()`);
  // The folder: OPFS/pics. Files are fetched from the test server and written in.
  const folder = `(async()=>{const o=await navigator.storage.getDirectory();return o.getDirectoryHandle('pics',{create:true})})()`;
  const exists = p => ev(`(async()=>{let d=await ${folder};const parts=${JSON.stringify(p)}.split('/'),f=parts.pop();try{for(const x of parts)d=await d.getDirectoryHandle(x);await d.getFileHandle(f);return true}catch(e){return false}})()`);
  const fileSize = p => ev(`(async()=>{let d=await ${folder};const parts=${JSON.stringify(p)}.split('/'),f=parts.pop();for(const x of parts)d=await d.getDirectoryHandle(x);return (await (await d.getFileHandle(f)).getFile()).size})()`);
  const open = () => ev(`(async()=>{window.confirm=()=>true;await aergia.useFolder(await ${folder})})()`).then(idle);

  // ---- the landing page ----
  await go(BASE + '/'); await sleep(500);
  ok('landing page loads with its download links', await ev(`document.title.includes('Aergia') && !!document.querySelector('a[href*="aergia-chrome.zip"]') && !!document.querySelector('a[href*="aergia-firefox.zip"]') && !!document.querySelector('a[href="app/"]')`));
  await sleep(1500); ok('landing page fingerprints its photos live: ' + await ev(`[document.querySelectorAll('#hbits i').length, document.getElementById('vsame').textContent, document.getElementById('vdiff').textContent].join()`), await ev(`document.querySelectorAll('#hbits i').length === 256 && +document.getElementById('vsame').textContent <= 22 && +document.getElementById('vdiff').textContent > 70`));
  await shot('landing'); await ev("document.getElementById('speed').scrollIntoView()"); await sleep(1500); await shot('speed'); await ev("document.getElementById('privacy').scrollIntoView()"); await sleep(1200); await shot('privacy'); await ev('scrollTo(0,0)'); await shot('landing-full', true);

  // ---- the web app on a folder ----
  // Choices saved in this browser before 1.0, under the old name, are carried over.
  await ev(`new Promise(ok=>{const r=indexedDB.open('photosweep',1);r.onupgradeneeded=()=>{r.result.createObjectStore('print');r.result.createObjectStore('kv')};r.onsuccess=()=>{const t=r.result.transaction('kv','readwrite');t.objectStore('kv').put('yes','probe');t.oncomplete=()=>{r.result.close();ok()}}})`);
  await go(BASE + '/app/');
  ok('choices saved before 1.0 move to the new name', await ev(`new Promise(ok=>{const r=indexedDB.open('aergia');r.onsuccess=()=>{const q=r.result.transaction('kv').objectStore('kv').get('probe');q.onsuccess=async()=>{r.result.close();ok(q.result==='yes'&&!(await indexedDB.databases()).some(d=>d.name==='photosweep'))}}})`));
  ok('start screen offers a folder, and Google Photos only with the extension', await ev(`[...document.querySelectorAll('.source button')].map(b=>b.textContent).join()==='Open a folder' && /extension/.test(document.querySelector('.source').textContent)`));
  ok('Google Photos comes first, then the folder', await ev(`(()=>{const s=[...document.querySelectorAll('.source')];return s.length===2&&s[0].classList.contains('first')&&/google photos/.test(s[0].textContent)&&/this computer/.test(s[1].textContent)})()`));
  await ev(`document.querySelector('.themes button[value=lime]').click()`); await sleep(800);
  ok('a colour can be chosen, and is kept', await ev(`document.documentElement.dataset.theme==='lime'&&localStorage['aergia:theme']==='lime'&&getComputedStyle(document.body).backgroundColor==='rgb(220, 247, 160)'`));
  await go(BASE + '/app/'); ok('the colour is there after a reload', await ev(`document.documentElement.dataset.theme==='lime'`));
  await ev(`document.querySelector('.themes button[value=paper]').click()`);
  await shot('start');
  await ev(`(async()=>{const root=await ${folder};const put=async(p,b)=>{let d=root;const parts=p.split('/'),f=parts.pop();for(const x of parts)d=await d.getDirectoryHandle(x,{create:true});const w=await (await d.getFileHandle(f,{create:true})).createWritable();await w.write(b);await w.close()};for(const f of ${JSON.stringify(files)})await put(f,await (await fetch('/fx/'+f)).blob())})()`);
  let t = Date.now(); await open(); const first = Date.now() - t;
  ok('Rust engine runs in the page', await S('S.rust'));
  ok('scan reads photos and videos in subfolders, and skips what cannot be shown: ' + await S('[...S.lib.keys()].sort().join()') + ' ' + await err(),
    await S('S.ready') && await S('S.lib.size') === 10 && await S("S.g.skipped") === 1 && !await S("S.lib.has('notes.txt')") && !await err());
  ok('dates come from the camera, sizes are shown upright', await S("S.lib.get('a.jpg').t") === Date.UTC(2023, 6, 22, 10) && await S("S.lib.get('big.jpg').w===4000&&S.lib.get('big.jpg').h===6000") && await S("S.lib.get('trip/clip.mp4').dur>2000"));
  const sets = JSON.parse(await S('JSON.stringify(S.open().map(x=>x.list.map(i=>i.key)))'));
  ok('groups similar photos across folders: ' + JSON.stringify(sets), JSON.stringify(sets) === '[["b.jpg","trip/day2/b-copy.jpg"],["trip/a-other.jpg","a.jpg","trip/a-small.jpg"]]');
  ok('true copies are found', await S("S.sets.flatMap(x=>[...x.same].map(p=>p.join('>'))).sort().join()") === 'trip/a-small.jpg>a.jpg,trip/day2/b-copy.jpg>b.jpg');
  ok('blurry and screenshots', await S("S.poor().map(i=>i.key).join()") === 'blur.jpg' && await S("S.screens().map(i=>i.key).join()") === 'Screenshot_20240101.png');
  await shot('similar');
  ok('the limit is also the target, unless something else is chosen', await S('S.quality') === 'fit'); await ev("aergia.aim('best');0");

  // Delete, undo.
  await press('trip/a-small.jpg', 'Delete'); await click('Delete 1', '#dock'); await idle();
  ok('delete moves the file into the trash folder', !await exists('trip/a-small.jpg') && await exists('.aergia-trash/trip/a-small.jpg') && !await S("S.lib.has('trip/a-small.jpg')") && !await err());
  await shot('deleted');
  await click('Undo', '#toast'); await idle();
  ok('undo puts it back', await exists('trip/a-small.jpg') && !await exists('.aergia-trash/trip/a-small.jpg') && await S("S.lib.has('trip/a-small.jpg')"));
  await ev("[...document.querySelectorAll('.group')][1].querySelectorAll('.mark').forEach(b=>b.click())"); ok('cannot delete a whole group', await S('S.drop.size') === 2); await click('Clear', '#dock');

  // Viewer: side by side, zoom together.
  await ev("[...document.querySelectorAll('.group')][1].querySelector('.tile .open').click()"); await sleep(600); await click('Side by side', '#vtop'); await sleep(800);
  await ev("(()=>{const l=document.querySelector('.lens'),r=l.getBoundingClientRect();l.dispatchEvent(new WheelEvent('wheel',{deltaY:-700,clientX:r.left+r.width*.45,clientY:r.top+r.height*.5,bubbles:true,cancelable:true}))})()");
  ok('zoom moves all photos together', await ev("(()=>{const t=[...document.querySelectorAll('#stage img')].map(i=>i.style.transform);return t.length===3&&new Set(t).size===1&&/scale\\([2-9]/.test(t[0])})()"));
  ok('no Google link for folders', !await ev("[...document.querySelectorAll('#vtop a')].length")); await shot('compare'); await click('Close', '#vtop');

  // Decisions: kept group, ignored photo, marked photo. They survive a refresh, and losing the browser's own copy.
  await ev("[...document.querySelectorAll('.group')][0].querySelectorAll('.ghead button')[2].click()");
  await press('trip/a-other.jpg', 'Delete'); await click('Blurry', '#nav'); await press('blur.jpg', 'Ignore');
  const same = async () => await S('S.ready') && await S('S.open().length') === 1 && await S('S.poor().length') === 0 && await S('[...S.drop].join()') === 'trip/a-other.jpg' && !await err();
  await sleep(600); ok('choices are written into the folder', /blur\.jpg/.test(await ev(`(async()=>await (await (await (await ${folder}).getFileHandle('.aergia.json')).getFile()).text())()`)));
  await go(BASE + '/app/'); await open(); ok('a refresh keeps kept, ignored and marked photos', await same());
  await ev("(async()=>{const d=await new Promise(r=>{const q=indexedDB.open('aergia',1);q.onsuccess=()=>r(q.result)});const t=d.transaction(['kv','print'],'readwrite');t.objectStore('kv').clear();t.objectStore('print').clear();await new Promise(r=>t.oncomplete=r);d.close()})()");
  await go(BASE + '/app/'); await open(); ok('and so does clearing the browser data: the folder remembers', await same());
  t = Date.now(); await click('Rescan'); await idle(); const again = Date.now() - t;
  ok(`second scan is quick: first ${first} ms, again ${again} ms`, again < first);
  ok('an ignored group stays away after a rescan too', await same()); await click('Similar', '#nav'); await shot('ignore-similar');
  await click('Show 2 ignored'); await click('Stop ignoring all'); await click('Back to the list'); await click('Clear', '#dock');

  // Compress: smaller copy in place, original in the trash, undo.
  await click('Compress', '#nav');
  ok('compress list: ' + await S("S.big().map(i=>i.key).join()"), await S("S.big().some(i=>i.key==='big.jpg')"));
  await shot('compress');
  const before = await fileSize('big.jpg');
  await ev("(()=>{const i=aergia.state.big().findIndex(i=>i.key==='big.jpg');document.querySelectorAll('#biglist .tile')[i].querySelector('.corner').click()})()");
  await click('Compress and replace', '#dock'); await sleep(150);
  const steps = new Set(); while (await ev('aergia.state.working')) { steps.add(await ev("document.querySelector('#job .now')?.textContent.split(' ')[0]||''")); await sleep(60); }
  await shot('compressed');
  // Nothing over the limit is missing without a word.
  await ev('scrollTo(0,0);0'); const told = () => ev("document.querySelector('.aside')?.textContent||''"), shownNow = () => ev("document.querySelectorAll('#biglist .tile').length");
  const over = await S("[...S.lib.values()].filter(i=>(i.space||i.size)>=S.limit*1048576).length"), offered = await S('S.big().length'), out = await S('S.others().length');
  ok(`every file over the limit is listed or explained: ${over} = ${offered} + ${out}. ${await told()}`, over === offered + out && out >= 2 && /already compressed/.test(await told()) && /not a JPEG/.test(await told()));
  const tries = await ev(`(()=>{const S=aergia.state,i=S.big().find(i=>i.w*i.h<17e6),big={...i,key:'x48',w:8000,h:6000,size:11.6*1048576,space:11.6*1048576};S.tried.add('x48');const a=[S.leftOut(big,'best'),S.leftOut(big,'small')];S.tight.add('x48');a.push(S.leftOut(big,'small'));const c={...big,key:'x12',w:4000,h:3000};S.tight.add('x12');a.push(S.leftOut(c,'small'));S.tried.delete('x48');S.tight.delete('x48');S.tight.delete('x12');return a.join('|')})()`);
  ok('a 48 megapixel photo that best quality cannot help is still offered with smaller files: ' + tries, tries === 'Saves little at best quality|||Already compressed');
  await shot('left-out-line'); await click('Show them'); ok('the ones left out can be seen, each with its reason', await shownNow() === out && await ev("[...document.querySelectorAll('#biglist .tile')].every(t=>t.querySelector('.note')?.textContent&&!t.querySelector('.corner'))")); await shot('left-out'); await click('Back to the list'); ok('and back', await shownNow() === offered);
  const after = await fileSize('big.jpg');
  ok(`compressed in place: ${(before / 1e6).toFixed(1)} MB to ${(after / 1e6).toFixed(1)} MB, steps ${[...steps].filter(Boolean).join(' > ')}`, after < before * .8 && await fileSize('.aergia-trash/big.jpg') === before && !await err() && steps.has('Checking'));
  ok('the copy is upright, the same size, and not offered again', await S("S.lib.get('big.jpg').w===4000&&S.lib.get('big.jpg').h===6000&&!S.big().some(i=>i.key==='big.jpg')&&S.tight.has('big.jpg')"));
  await click('Undo', '#toast'); await idle();
  ok('undo brings the original back, and keeps the copy in the trash', await fileSize('big.jpg') === before && await exists('.aergia-trash/big~2.jpg') && await S("S.big().some(i=>i.key==='big.jpg')") && !await err());

  // Trash: restore and empty.
  await click('Similar', '#nav'); await press('trip/a-other.jpg', 'Delete'); await click('Delete 1', '#dock'); await idle();
  await click('Trash', '#nav'); await sleep(800); await shot('trash');
  ok('trash lists what was deleted: ' + await ev("document.querySelectorAll('.tile').length"), await ev("document.querySelectorAll('.tile').length") === 2);
  await ev("[...document.querySelectorAll('.tile')].find(t=>t.querySelector('img').item.key.endsWith('a-other.jpg')).querySelector('.corner').click()");
  await click('Restore 1', '#dock'); await idle();
  ok('restore from the trash', await exists('trip/a-other.jpg') && !await exists('.aergia-trash/trip/a-other.jpg') && !await err());
  await click('Trash', '#nav'); await sleep(500); await click('Empty the trash'); await idle();
  ok('empty the trash', !await exists('.aergia-trash/big~2.jpg') && await exists('big.jpg') && await exists('trip/a-other.jpg'));

  // The queue: several at once, more added while one runs, stop, continue, take out.
  await click('Rescan'); await idle(); await click('Compress', '#nav'); await ev('aergia.oneByOne();0'); // as on a first run, so the rest have to wait
  const mark = k => press(k, 'Select'), q = () => S("[S.running.join('+'),...S.queue.list.map(q=>q.key)].join()"), until = async (f, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await sleep(20)) if (await f()) return true; return false; };
  await mark('big.jpg'); await click('Compress and replace', '#dock'); await until(() => S("S.running[0]==='big.jpg'"));
  await mark('b.jpg'); await mark('a.jpg'); ok('more can be picked while one is compressed', await ev("document.getElementById('dock').textContent").then(t => /^2 items.*Add to queue/.test(t))); await click('Add to queue', '#dock');
  ok('they wait in a visible queue: ' + await q(), await q() === 'big.jpg,b.jpg,a.jpg' && await ev("(()=>{const e=document.getElementById('queue');return !e.hidden&&e.querySelectorAll('.strip button').length===2&&/2 waiting/.test(e.textContent)})()") && await S('S.pick.size') === 0);
  await click('Stop after this one', '#queue'); await shot('queue'); await idle();
  ok('stop leaves the rest waiting: ' + await q(), await q() === ',b.jpg,a.jpg' && await S("S.tight.has('big.jpg')&&!S.tight.has('b.jpg')") && await ev("/Paused: 2 waiting/.test(document.getElementById('queue').textContent)"));
  await press('a.jpg', 'Unqueue'); ok('one can be taken out', await q() === ',b.jpg'); await click('Undo', '#toast'); await idle(); ok('undo works while the queue is paused', await q() === ',b.jpg' && !await S("S.tight.has('big.jpg')") && !await err()); await mark('a.jpg'); await mark('big.jpg'); await click('Add to queue', '#dock');
  let most = 0; const order = []; await until(async () => { const k = JSON.parse(await S('JSON.stringify(S.running)')); k.forEach(x => order.includes(x) || order.push(x)); most = Math.max(most, k.length); return !await S('S.working'); }, 60000);
  ok('the queue then starts in order, several at once, to the end: ' + order.join() + ', ' + await ev("document.getElementById('toast').textContent"), order.join() === 'b.jpg,a.jpg,big.jpg' && most > 1 && await S("S.tight.has('b.jpg')&&S.tight.has('big.jpg')&&/much smaller/.test(S.bad.get('a.jpg'))&&!S.queue.list.length") && await ev("document.getElementById('queue').hidden") && /^2 items compressed.*1 not compressed/.test(await ev("document.getElementById('toast').textContent")) && !await err());
  await click('Undo', '#toast'); await idle(); ok('undo covers the whole run', await S("!S.tight.has('big.jpg')&&!S.tight.has('b.jpg')") && !await err());

  // One step of JPEG quality can change these noisy pictures by 18%, so that much room is allowed.
  // Just under the limit: never far below it, never above it, and nothing that fits loses pixels it did not have to.
  await ev("aergia.aim('fit');0"); const todo = JSON.parse(await S('JSON.stringify(S.big().map(i=>[i.key,i.w,i.h,i.size]))')), cap = await S('S.limit*1048576'); await shot('fit');
  await click('Select all'); await click('Compress and replace', '#dock'); await idle(); const made = [];
  for (const [from, w, h, was] of todo) { const k = from.replace(/png$/, 'jpg'), n = await fileSize(k), [W, H] = JSON.parse(await S(`JSON.stringify([S.lib.get('${k}').w,S.lib.get('${k}').h])`)); made.push({k, was, n, full: w * h === W * H, px: `${w}x${h} to ${W}x${H}`}); }
  ok(`just under ${(cap / 1048576)} MB: ` + made.map(f => `${f.k} ${(f.was / 1048576).toFixed(2)} to ${(f.n / 1048576).toFixed(2)} (${f.px})`).join(', '), made.length >= 2 && made.every(f => f.n < cap && (f.n > cap * .8 || /Screenshot/.test(f.k))) && !await err());
  ok('nothing that can be compressed is left over the limit', await S('S.big().length') === 0); await shot('fit-done');
  const shotAt = "Screenshot_20240101", dayWas = await S(`S.lib.get('${shotAt}.jpg').t`), dayNow = await ev(`(async()=>{const g=aergia.state.g;return (await g.item('${shotAt}.jpg',await g.handle('${shotAt}.jpg'))).t})()`);
  // Dates inside photos are the clock on the wall, file dates are a moment in time.
  ok(`a PNG becomes a JPEG with the right name and keeps its date: ${dayWas} ${dayNow}`, await exists(shotAt + '.jpg') && !await exists(shotAt + '.png') && await exists(`.aergia-trash/${shotAt}.png`) && Math.abs(dayWas - new Date(dayWas).getTimezoneOffset() * 60000 - dayNow) < 1001);
  await click('Undo', '#toast'); await idle(); ok('undo gives the PNG its place back', await exists(shotAt + '.png') && !await exists(shotAt + '.jpg') && await S(`S.lib.has('${shotAt}.png')&&!S.lib.has('${shotAt}.jpg')`)); ok('undo after that', (await Promise.all(todo.map(([k]) => fileSize(k)))).every((n, i) => n === todo[i][3]) && !await err()); await ev("aergia.aim('best');0");

  // The same from Similar, next to the delete marks.
  await click('Similar', '#nav'); await mark('big.jpg').then(() => ok('a photo that is not in a group is not here', false), () => {});
  await mark('b.jpg'); await press('trip/a-small.jpg', 'Delete');
  ok('Similar: picks and delete marks side by side: ' + await ev("document.getElementById('dock').textContent"), await ev("/^1 item, saves about.*Compress and replace.*Delete 1/.test(document.getElementById('dock').textContent)")); await shot('similar-pick');
  const zoomTo = v => ev(`(()=>{const r=document.querySelector('.head input[type=range]');r.value=${v};r.dispatchEvent(new Event('input',{bubbles:true}))})()`), fits = () => ev("[...document.querySelectorAll('.tile')].every(t=>{const o=t.getBoundingClientRect();return [...t.querySelectorAll('.cap button,.cap span,.corner')].every(b=>{const r=b.getBoundingClientRect();return r.left>=o.left&&r.right<=o.right&&(b.className==='corner'||b.scrollWidth<=b.clientWidth+1)})})");
  await zoomTo(180); await sleep(300); ok('the smallest photos: nothing under them is cut off', await fits()); await shot('small-similar');
  await ev("(()=>{const s=document.createElement('style');s.id='narrow';s.textContent='.row .tile img{width:135px!important}';document.head.append(s)})()"); await sleep(200); ok('nor under a small portrait photo', await fits()); await shot('small-portrait'); await ev("document.getElementById('narrow').remove()");
  await ev("[...document.querySelectorAll('nav button')].find(b=>/Compress/.test(b.textContent)).click()"); await sleep(300); ok('and the same on Compress', await fits()); await shot('small-compress');
  await ev("[...document.querySelectorAll('nav button')].find(b=>/Similar/.test(b.textContent)).click()"); await zoomTo(340); await mark('b.jpg').catch(() => {}); if (!await S("S.pick.has('b.jpg')")) await mark('b.jpg');
  await press('b.jpg', 'Delete'); ok('marking for deletion takes it out of the picks', await S('S.pick.size') === 0 && await S("S.drop.has('b.jpg')")); await press('b.jpg', 'Will be deleted');
  const able = await ev("+[...document.querySelectorAll('.head button')].find(b=>/to compress$/.test(b.textContent)).textContent.split(' ')[1]"); await click('Select ' + able + ' to compress'); const picked = JSON.parse(await S('JSON.stringify([...S.pick])'));
  await click('Compress and replace', '#dock'); await idle();
  ok('Similar: all picked photos went through the queue, the delete mark stayed: ' + picked.join(), picked.length === able && able >= 1 && picked.includes('b.jpg') && await S("S.tight.has('b.jpg')&&!S.queue.list.length&&S.pick.size===0&&[...S.drop].join()==='trip/a-small.jpg'") && !await err());
  await click('Undo', '#toast'); await idle(); await press('trip/a-small.jpg', 'Will be deleted');
  await click('Compress', '#nav'); await mark('big.jpg'); await click('Compress and replace', '#dock'); await until(() => S("S.running[0]==='big.jpg'")); await click('Similar', '#nav'); await mark('b.jpg'); await click('Add to queue', '#dock');
  ok('Similar: more can be added while one is compressed: ' + await q(), await q() === 'big.jpg+b.jpg'); await shot('similar-queue'); await idle(); ok('and both finish', await S("S.tight.has('big.jpg')&&S.tight.has('b.jpg')") && !await err());

  // A folder swept before 1.0, when Aergia was FotoSweep: its trash and choices move to the new names.
  await ev(`(async()=>{const o=await navigator.storage.getDirectory();const d=await o.getDirectoryHandle('old',{create:true});const b=await (await d.getDirectoryHandle('.fotosweep-trash',{create:true})).getDirectoryHandle('trip',{create:true});let w=await (await b.getFileHandle('gone.jpg',{create:true})).createWritable();await w.write(await (await fetch('/fx/a.jpg')).blob());await w.close();w=await (await d.getFileHandle('.fotosweep.json',{create:true})).createWritable();await w.write('{"kept":"yes"}');await w.close();await aergia.useFolder(d)})()`); await idle();
  ok('a folder from before 1.0 keeps its trash and choices under the new names', await ev(`(async()=>{const d=await (await navigator.storage.getDirectory()).getDirectoryHandle('old');const has=async(...p)=>{let x=d;const f=p.pop();try{for(const q of p)x=await x.getDirectoryHandle(q);await x.getFileHandle(f);return true}catch(e){return false}};let oldBin=true;try{await d.getDirectoryHandle('.fotosweep-trash')}catch(e){oldBin=false}return await has('.aergia-trash','trip','gone.jpg')&&!oldBin&&!await has('.fotosweep.json')&&JSON.parse(await (await (await d.getFileHandle('.aergia.json')).getFile()).text()).kept==='yes'})()`));

  // Speed: a folder of 400 photos.
  await ev(`(async()=>{const o=await navigator.storage.getDirectory();const d=await o.getDirectoryHandle('many',{create:true});const srcs=['a.jpg','b.jpg','blur.jpg','single.webp'];const bl=await Promise.all(srcs.map(async f=>(await fetch('/fx/'+f)).blob()));for(let i=0;i<400;i++){const w=await (await d.getFileHandle('p'+i+(i%4===3?'.webp':'.jpg'),{create:true})).createWritable();await w.write(bl[i%4]);await w.close()}})()`);
  t = Date.now(); await ev(`(async()=>{const o=await navigator.storage.getDirectory();await aergia.useFolder(await o.getDirectoryHandle('many'))})()`); await idle(); const cold = Date.now() - t;
  t = Date.now(); await click('Rescan'); await idle(); const warm = Date.now() - t;
  console.log(`      400 photos: first scan ${(cold / 1000).toFixed(1)} s, rescan ${(warm / 1000).toFixed(1)} s`);
  ok('400 photos scanned and grouped', await S('S.lib.size') === 400 && await S('S.open().length') >= 2 && !await err());
  // Every list at every photo size: in a row of photos the words and buttons line up, and no button drops to a line alone.
  const neat = () => ev(`(()=>{const wrong=[],lines=new Map(),top=e=>Math.round(e.getBoundingClientRect().top);
    for(const t of document.querySelectorAll('.tile')){const o=t.getBoundingClientRect(),c=t.querySelector('.cap'),b=[...c.querySelectorAll('button')],r=b.map(x=>x.getBoundingClientRect()),name=t.querySelector('img').item.key,k=t.querySelector('.corner');
      for(const x of [...b,c.firstElementChild,...(k?[k]:[])]){const q=x.getBoundingClientRect();if(q.left<o.left-.5||q.right>o.right+.5||x!==k&&x.scrollWidth>x.clientWidth+1)wrong.push(name+' cut off')}
      {const by={};r.forEach(q=>(by[Math.round(q.top)]??=[]).push(q.width));if(Object.keys(by).length>1&&Object.values(by).some(w=>w.reduce((a,b)=>a+b+8,-8)<c.clientWidth-30))wrong.push(name+' button alone')}
      if(k){const q=k.getBoundingClientRect();if(Math.round(q.width)!==24||Math.round(q.height)!==24||Math.round(o.right-q.right)!==12||Math.round(q.top-o.top)!==12)wrong.push(name+' corner')}
      if(t.closest('.grid')){const at=top(t),mine=[top(c.firstElementChild)-at,...b.map(x=>top(x)-at)].join();if(!lines.has(at))lines.set(at,mine);else if(lines.get(at)!==mine)wrong.push(name+' out of line')}}
    return [...new Set(wrong)].slice(0,5).join('; ')})()`);
  for (const t of ['Compress', 'Blurry', 'Screenshots', 'Similar']) {
    const bad = []; await click(t, '#nav');
    for (const v of [180, 200, 260, 340, 420, 560, 700]) { await zoomTo(v); await sleep(150); const w = await neat(); if (w) bad.push(v + ': ' + w); if ([200, 340].includes(v)) { await ev("document.querySelector('.tile .corner')?.click();0"); await ev("document.querySelector('.tile')?.scrollIntoView({block:'center'});0"); await shot('neat-' + t + '-' + v); await ev("document.querySelector('.tile .corner[aria-pressed=true]')?.click();0"); } }
    ok(`${t}: everything lines up at every photo size ${bad.join(' | ')}`, !bad.length);
  }
  await zoomTo(340);
  // Real mouse clicks: the line under a photo selects it, the picture opens it.
  await click('Compress', '#nav'); await ev("document.querySelector('.tile').scrollIntoView({block:'center'});0"); await sleep(300);
  const hit = async sel => { const [x, y] = await ev(`(()=>{const r=document.querySelector('.tile ${sel}').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`); for (const type of ['mousePressed', 'mouseReleased']) await cmd('Input.dispatchMouseEvent', {type, x, y, button: 'left', clickCount: 1}); await sleep(300); };
  const isOpen = () => ev("document.getElementById('view').open"), picked1 = () => S('S.pick.size');
  await hit('.cap>span'); ok('clicking the size line selects', await picked1() === 1 && !await isOpen()); await hit('.cap>span'); ok('clicking it again takes it back', await picked1() === 0);
  await hit('.open'); ok('clicking the picture opens it and selects nothing', await isOpen() && await picked1() === 0); await ev("document.getElementById('view').close();0"); await sleep(200);

  await click('Compress', '#nav'); await click('Select 40 shown'); const n40 = await picked1(); await shot('select-shown'); await click('Show more'); await click('Select 80 shown'); const n80 = await picked1(); await click('Select all'); const nAll = await picked1();
  ok(`select only what is shown, or all: ${n40}, ${n80}, ${nAll}`, n40 === 40 && n80 === 80 && nAll === await S('S.big().length') && nAll > 80); await click('Clear', '#dock');
  // Two photos out of a big group: they leave, the rest stay together, and a rescan does not bring them back.
  await click('Similar', '#nav'); const g0 = () => ev("document.querySelector('.group h2').textContent"), two = JSON.parse(await S('JSON.stringify(S.open()[0].list.slice(1,3).map(i=>i.key))')), was = await S('S.open()[0].list.length');
  for (const k of two) await press(k, 'Ignore');
  const left = () => S(`S.open().some(x=>x.list.length===${was - 2})&&!S.open().some(x=>x.list.some(i=>${JSON.stringify(two)}.includes(i.key)))`);
  ok(`ignoring 2 of ${was} leaves the other ${was - 2} together: ${await g0()}`, await left()); await shot('ignore-two');
  await click('Rescan'); await idle(); ok('and they stay away after a rescan', await left());
  await click('Show 2 ignored'); ok('the two can be seen', await ev("document.querySelectorAll('.tile').length") === 2); await press(two[0], 'Stop ignoring'); await click('Back to the list'); ok('and brought back one by one', await S(`S.open().some(x=>x.list.length===${was - 1})`));
  await click('Show 1 ignored'); await click('Stop ignoring all'); await click('Back to the list'); ok('or all at once', await S('S.open()[0].list.length') === was || await S(`S.open().some(x=>x.list.length===${was})`));
  // A long queue: one slim line, opened by hovering, never wider than the header, and the page stays put.
  await ev("scrollTo(0,0)"); await click('Compress', '#nav'); await click('Select all'); await click('Compress and replace', '#dock'); await until(() => ev("!document.getElementById('job').hidden"));
  const point = (x, y) => cmd('Input.dispatchMouseEvent', {type: 'mouseMoved', x, y}), look = async () => { await sleep(450); return ev("(()=>{const r=id=>document.getElementById(id).getBoundingClientRect(),s=document.querySelector('#queue .strip');return {h:r('panel').height,top:r('top').height,main:r('main').top,right:r('panel').right<=r('top').right&&r('queue').right<=r('panel').right&&s.getBoundingClientRect().right<=r('panel').right,wide:s.scrollWidth>s.clientWidth,page:document.documentElement.scrollWidth<=innerWidth,cut:r('queue').bottom>r('panel').bottom+1}})()"); };
  await point(700, 800); const slim = await look(); await shot('slim'); const mid = await ev("(()=>{const r=document.getElementById('work').getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()"); await point(...mid); const wide = await look(); await shot('hover');
  ok('a long queue is one slim line until hovered: ' + JSON.stringify([slim, wide]), slim.h === 44 && wide.h > 120 && !wide.cut && wide.main === slim.main && wide.top === slim.top);
  ok('and scrolls inside the header', wide.wide && wide.right && wide.page); await click('Clear queue', '#queue'); await idle();
  ok('no errors in the page: ' + errors.join(' | ').slice(0, 300), !errors.length);
} catch (e) { console.log('ERROR', e.message); failed++; }
console.log(failed ? failed + ' FAILED' : 'ALL PASSED'); quit(failed ? 1 : 0);
