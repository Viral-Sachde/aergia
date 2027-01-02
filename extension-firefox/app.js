import {Google, GoogleError, SlowDown, sleep} from './google.js?v=46051c22';
import {print, groups, samePicture, better, predict, useRust, apart, blurry, PRINT} from './look.js?v=46051c22';
import {Skip} from './shrink.js?v=46051c22';
import {make, replace} from './replace.js?v=46051c22';
import {Local, canOpenFolders, savedFolder} from './local.js?v=46051c22';
import {openDb} from './carry.js?v=46051c22';

const $ = id => document.getElementById(id);
const el = (tag, o = {}, ...kids) => {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(o)) if (v != null && v !== false) k in e && k !== 'list' ? (e[k] = v) : e.setAttribute(k, v === true ? '' : v);
  e.append(...kids.flat().filter(k => k != null && k !== false));
  return e;
};
const btn = (text, onclick, className = '', more = {}) => el('button', {type: 'button', onclick, className, ...more}, text);
// Counted the way Google does: 1 GB is 1024 MB.
const MB = 1048576;
const size = n => { if (!n) return '0 MB'; for (const u of ['B', 'KB', 'MB', 'GB']) { if (n < 1024) return n.toFixed(u === 'B' || u === 'KB' ? 0 : 1) + ' ' + u; n /= 1024; } return n.toFixed(2) + ' TB'; };
const day = i => new Date(i.t + (i.tz || 0)).toLocaleDateString(undefined, {timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric'});
const count = (n, one, many = one + 's') => `${n.toLocaleString()} ${n === 1 ? one : many}`;

// ---------- saved on this computer ----------
const db = await openDb('aergia', ['print', 'kv'], 'photosweep');
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const get = (s, k) => req(db.transaction(s).objectStore(s).get(k));
const put = (s, k, v) => req(db.transaction(s, 'readwrite').objectStore(s).put(v, k));

// ---------- state ----------
// Two sources with the same answers: Google Photos (needs the extension) or a folder on this computer.
const inExtension = !!(globalThis.browser ?? globalThis.chrome)?.scripting;
const google = () => new Google(Number(new URLSearchParams(location.search).get('tab')) || null);
let g = inExtension && localStorage.source !== 'folder' ? google() : new Local();
const where = () => g.local ? 'the Aergia trash in this folder' : 'the Google Photos trash';
// Fingerprints of folder photos are filed under the folder, and made again when a file changes.
const pk = k => g.local ? g.email + '/' + k : k;
let lib = new Map(), sets = [], tab = 'similar', loose = false, ready = false, working = false;
let drop = new Set(), pick = new Set(), keepAll = [], jobs = {}, proven = false, quota = null, bin = null, shown = 40, freed = 0;
let stacks = [], ignored = new Set(), tight = new Set(), tried = new Set(), showIgnored = false, aside = false, limit = 1.5, kind = 'all', quality = 'fit'; // quality: fit (just under the limit), best or small. limit: compress photos bigger than this many MB. tight: already compressed, not offered again. tried: best quality did not help, smaller files still can
// Photos waiting to be compressed. A few run at once, and more can join while they run.
const TOGETHER = 5;
let REST = 30000; // the first break when Google is busy. Each one after it is twice as long, up to five minutes
const Q = {list: [], now: new Map(), on: false, stop: false, n: 0, saved: 0}; // list: {key, level}. now: key to {i, step, part}, oldest first. n: started in this run
const inQueue = k => Q.now.has(k) ? 'now' : Q.list.some(q => q.key === k) ? 'waiting' : '';
const bad = new Map(), mine = k => g.email + ':' + k;
// Decisions are saved twice: here, and next to the Google Photos site data. Firefox clears
// this first place when a temporary add-on goes away.
// One save at a time, so an older one can never land on top of a newer one.
let saving = Promise.resolve();
const save = () => { const to = g, at = mine('state'); return saving = saving.catch(() => {}).then(() => write(to, at)); };
const write = async (to, at) => {
  const all = {keepAll, jobs, proven, limit, kind, aim: quality, ignored: [...ignored], tight: [...tight], tried: [...tried], drop: [...drop], at: Date.now()};
  await put('kv', at, all); await to.note(at, JSON.stringify(all));
};
async function recall() {
  const a = await get('kv', mine('state')) || {}; let b = {};
  try { b = JSON.parse(await g.note(mine('state'))) || {}; } catch (e) { /* nothing saved there */ }
  return (b.at || 0) > (a.at || 0) ? b : a;
}
let keepTimer;
const keep = () => { clearTimeout(keepTimer); keepTimer = setTimeout(() => ready && save().catch(console.error), 150); };
// A compressed copy takes the place of its original everywhere.
function swap(a, b) {
  const f = q => q === a ? b : q;
  for (const s of [...sets, ...stacks]) { s.keys = s.keys.map(f); if (s.same) s.same = new Map([...s.same].map(p => p.map(f))); }
  keepAll = keepAll.map(k => k.map(f));
  if (ignored.delete(a)) ignored.add(b);
}
// The other photos in the same stacks, which have to survive a delete.
const mates = gone => [...new Set(stacks.filter(s => s.keys.some(k => gone.has(k))).flatMap(s => s.keys))].filter(k => !gone.has(k) && lib.has(k)).map(k => lib.get(k).dedup);

function fail(e) { $('error').replaceChildren(...(e ? [el('span', {}, e.message || String(e)), btn('Dismiss', () => fail())] : [])); $('error').hidden = !e; if (e && !(e instanceof GoogleError)) console.error(e); }
function busy(text, part) { $('busy').hidden = !text; $('busytext').textContent = text || ''; part == null ? $('bar').removeAttribute('value') : ($('bar').value = part); }
// Compression progress. It sits in the header, so it stays in view while scrolling.
const STEPS = ['Downloading', 'Compressing', 'Uploading', 'Checking', 'Finishing'];
const SHARE = [0, 0.3, 0.45, 0.8, 0.95, 1]; // how far along each step starts
const WAIT = 'Waiting to upload'; // only one photo uploads at a time, the others stand here
const stepAt = s => s === WAIT ? 2 : Math.max(0, STEPS.indexOf(s));
const called = s => g.local ? {Downloading: 'Reading', Uploading: 'Saving'}[s] || s : s;
const status = x => (called(x.step) || 'Starting') + (x.part != null ? ` ${Math.round(x.part * 100)}%` : '');
// How far along one photo is, 0 to 1. Never runs backwards, and steps that cannot be measured creep forward.
function along(x) {
  const at = stepAt(x.step), p = x.step === WAIT || !x.step ? 0 : x.part ?? 0.9 * (1 - Math.exp(-(performance.now() - x.began) / 8000));
  return x.mine = Math.max(x.mine || 0, SHARE[at] + (SHARE[at + 1] - SHARE[at]) * p);
}
// One line for each photo being worked on.
function rows() {
  const all = [...Q.now.values()];
  J.list.className = 'each';
  if (all.some(x => !x.row) || J.list.children.length !== all.length || all.some((x, n) => J.list.children[n] !== x.row)) {
    for (const x of all) if (!x.row) {
      const m = el('img', {alt: ''}); picture(x.i, 800).then(u => { m.src = u; }, () => {});
      x.bar = el('progress', {max: 1, 'aria-label': `Progress of ${x.i.name}`}); x.text = el('span', {className: 'state'}); x.row = el('li', {}, m, el('span', {className: 'name'}, x.i.name), x.bar, x.text);
    }
    J.list.replaceChildren(...all.map(x => x.row));
  }
  for (const x of all) { x.bar.value = along(x); x.text.textContent = status(x); x.row.dataset.step = x.step; }
}
// The label on the photo itself, in the lists.
function badges(x) { document.querySelectorAll('.tile .open img').forEach(m => { const b = m.item === x.i && m.closest('.tile').querySelector('.badge:not(.r)'); if (b && b.dataset.live) b.textContent = called(x.step) || 'Starting'; }); }
let J = null;
function title() {
  if (!J) return;
  const total = Q.n + Q.list.length, many = Q.now.size;
  if (J.only || many < 2) { J.name.textContent = (J.only ? 'Preview of ' : total > 1 ? `${Q.n} of ${total}: ` : '') + J.text; return; }
  const steps = new Map(); for (const x of Q.now.values()) { const s = (called(x.step) || 'Starting').toLowerCase(); steps.set(s, (steps.get(s) || 0) + 1); }
  J.name.textContent = `${Q.n - many + 1} to ${Q.n} of ${total}: ` + [...steps].map(([s, n]) => `${n} ${s}`).join(', ');
}
function job(i, step, part, only = false) {
  if (!i) { clearInterval(J?.timer); J = null; $('job').hidden = true; return; }
  busy();
  const steps = only ? STEPS.slice(0, 2) : STEPS, at = Math.min(stepAt(step), steps.length - 1), end = only ? SHARE[2] : 1;
  if (!J || J.key !== i.key) {
    clearInterval(J?.timer);
    const m = el('img', {alt: ''}); picture(i, 800).then(u => { m.src = u; }, () => {});
    J = {key: i.key, text: i.name, only, mine: 0, name: el('strong'), pct: el('span'), bar: el('progress', {max: 1, 'aria-label': 'Compression progress'}), list: el('ol', {className: 'steps'})};
    $('job').replaceChildren(m, el('div', {className: 'what'}, el('div', {className: 'line'}, J.name, J.pct), J.bar, J.list));
  }
  // With one photo the bar is for that photo. With more it is for the whole run, and each photo has its own line below.
  const draw = () => {
    if (!J) return;
    const p = part ?? 0.9 * (1 - Math.exp(-(performance.now() - began) / 8000));
    const total = Q.n + Q.list.length, live = [...Q.now.values()];
    J.mine = !only && total > 1 ? (Q.n - live.length + live.reduce((n, x) => n + along(x), 0)) / total : Math.max(J.mine, (SHARE[at] + (SHARE[at + 1] - SHARE[at]) * (step === WAIT ? 0 : p)) / end);
    if (!only && live.length > 1) rows();
    J.pct.textContent = `${Math.round(J.mine * 100)}%${Q.saved > 0 && !only ? `, ${size(Q.saved)} saved so far` : ''}`;
    J.bar.value = J.mine;
  };
  const began = performance.now();
  clearInterval(J.timer);
  if (part == null || Q.now.size > 1) J.timer = setInterval(draw, 250);
  draw();
  title();
  if (only || Q.now.size < 2) J.list.className = 'steps', J.list.replaceChildren(...steps.map((s, k) => el('li', {className: k < at ? 'ok' : k === at ? 'now' : '', 'aria-current': k === at ? 'step' : null}, (k < at ? '\u2713 ' : '') + (k === at && step === WAIT ? WAIT : called(s)) + (k === at && part != null ? ` ${Math.round(part * 100)}%` : ''))));
  $('job').hidden = false;
}
let toastTimer;
function toast(text, undo) {
  $('toast').replaceChildren(el('span', {}, text), ...(undo ? [btn('Undo', () => { $('toast').hidden = true; undo(); })] : []));
  $('toast').hidden = false; clearTimeout(toastTimer); toastTimer = setTimeout(() => { $('toast').hidden = true; }, 15000);
}
// One change at a time, and the screen always shows what Google confirmed.
async function change(text, work) {
  if (working) return; working = true; fail(); busy(text); dock();
  try { await work(); } catch (e) { fail(e); } finally { working = false; busy(); job(); draw(); }
}

// ---------- pictures ----------
const urls = new Map(); let seenAs = '';
function picture(i, px) {
  const k = i.key + px;
  if (!urls.has(k)) {
    urls.set(k, g.picture(i, px).then(b => URL.createObjectURL(b)).catch(e => { urls.delete(k); throw e; }));
    if (urls.size > 600) { const [old, u] = urls.entries().next().value; urls.delete(old); u.then(URL.revokeObjectURL, () => {}); }
  }
  return urls.get(k);
}
const eye = new IntersectionObserver(list => list.forEach(x => {
  if (!x.isIntersecting) return;
  eye.unobserve(x.target);
  picture(x.target.item, 800).then(u => { x.target.src = u; }, () => { x.target.alt = 'Could not load this picture'; });
}), {rootMargin: '600px'});
function img(i) { const m = el('img', {alt: `${i.name || 'Photo'}, ${day(i)}`}); m.item = i; if (i.w) m.style.aspectRatio = i.w + '/' + i.h; eye.observe(m); return m; }

// ---------- scan ----------
async function scan(ask = false) {
  await change(g.local ? 'Opening the folder' : 'Connecting to Google Photos', async () => {
    await g.connect(ask);
    if (g.email !== seenAs) { urls.forEach(u => u.then(URL.revokeObjectURL, () => {})); urls.clear(); seenAs = g.email; }
    clearTimeout(keepTimer); if (ready) await save();
    const s = await recall(); keepAll = s.keepAll || []; jobs = s.jobs || {}; proven = !!s.proven; limit = s.limit || 1.5; ignored = new Set(s.ignored || []); tight = new Set(s.tight || []); tried = new Set(s.tried || []); kind = s.kind || 'all'; quality = s.aim || 'fit';
    ready = false; drop.clear(); pick.clear(); bad.clear(); Q.list = []; bin = null; draw();
    const [all, q] = [await g.library(n => busy(`Reading ${g.local ? 'the folder' : 'your library'}: ${count(n, 'item')}`)), await g.quota().catch(() => null)];
    quota = q;
    lib = new Map([...all].filter(([, i]) => i.owned));
    busy('Reading sizes');
    const d = await g.details([...lib.keys()]), piles = new Map();
    for (const i of lib.values()) { const id = i.stack || d.get(i.key)?.stack; if (id) piles.set(id, i.key); }
    stacks = []; let shut = 0;
    if (piles.size) await inParallel([...piles], async ([id, top]) => {
      const all = (await g.stack(id)).filter(i => i.owned);
      if (!all.some(i => i.key === top)) throw new GoogleError('Unexpected stack');
      stacks.push({id, keys: all.map(i => i.key)});
      all.forEach(i => lib.has(i.key) || lib.set(i.key, i));
    }, (n, lost) => { shut = lost; busy(`Opening stacks: ${n} of ${piles.size}`, n / piles.size); }, 8);
    const inside = [...lib.keys()].filter(k => !d.has(k));
    if (inside.length) for (const [k, v] of await g.details(inside)) d.set(k, v);
    for (const i of lib.values()) { if (!g.local) { const x = d.get(i.key) || {}; i.name = x.name || ''; i.size = x.size || 0; i.space = x.space ?? i.size; } i.screen = /screen[ _-]?(shot|rec|cap)/i.test(i.name) || /\.png$/i.test(i.name) && Math.max(i.w, i.h) / Math.min(i.w, i.h) > 1.7; }
    const list = [...lib.values()], old = await new Promise((ok, no) => {
      const m = new Map(), r = db.transaction('print').objectStore('print').openCursor();
      r.onsuccess = () => { const c = r.result; if (!c) return ok(m); m.set(c.key, c.value); c.continue(); }; r.onerror = () => no(r.error);
    });
    let n = 0, missed = 0;
    const todo = list.filter(i => { const p = old.get(pk(i.key)), fits = p?.v === PRINT && (!g.local || p.size === i.size && p.mtime === i.mtime); if (p && (fits || !g.local)) Object.assign(i, p); return !fits; }), total = todo.length;
    if (total) await inParallel(todo, async i => {
      const p = g.fingerprint ? (await g.fingerprint(i)).print : await print(await g.picture(i, 512)); Object.assign(i, p); put('print', pk(i.key), g.local ? {...p, size: i.size, mtime: i.mtime} : p);
    }, (done, lost, left) => { n = done; missed = lost; busy(`Looking at your photos: ${(list.length - total + n).toLocaleString()} of ${list.length.toLocaleString()}${left ? `, ${left} left` : ''}. Next time this is quick.`, n / total); });
    if (total && missed > total / 2) throw new GoogleError('Most pictures could not be loaded. Wait a few minutes, then press Rescan.');
    await group();
    (s.drop || []).forEach(k => lib.has(k) && drop.add(k));
    ready = true; localStorage.scanned = 1;
    if (shut) toast(`${count(shut, 'stack')} could not be opened, so only the top photo is shown.`);
    if (g.local && g.skipped) toast(`${count(g.skipped, 'file')} could not be read by this browser and ${g.skipped === 1 ? 'was' : 'were'} left out.`);
  });
}
// Downloads are the slow part, so many run at once. If Google pushes back, it eases off and retries.
const LANES = 32;
async function inParallel(todo, work, report, most = LANES) {
  const queue = todo.map(i => [i, 0]), total = todo.length, marks = [[performance.now(), 0]];
  let done = 0, lost = 0, lanes = most, active = 0, calm = 0, eased = 0, finish;
  const left = () => {
    const now = performance.now(), [t, d] = marks[0], rate = (done - d) / (now - t);
    if (now - marks.at(-1)[0] > 1000) { marks.push([now, done]); if (marks.length > 20) marks.shift(); }
    if (now - marks[0][0] < 3000 || !rate) return '';
    const s = (total - done) / rate / 1000;
    return s < 60 ? 'under a minute' : 'about ' + count(Math.round(s / 60), 'minute');
  };
  const next = () => {
    while (active < lanes && queue.length) {
      const job = queue.shift(); active++;
      work(job[0]).then(() => { done++; if (++calm > 20 && lanes < most) { lanes += 4; calm = 0; } }, async e => {
        const busyNow = e instanceof SlowDown;
        if (busyNow) {
          // A burst of refusals counts once.
          if (performance.now() > eased) { lanes = Math.max(6, lanes >> 1); eased = performance.now() + 5000; }
          await sleep(1000 * 2 ** job[1]);
        }
        if (++job[1] < (busyNow ? 5 : 2)) queue.push(job); else { done++; lost++; }
      }).finally(() => { active--; report(done, lost, left()); active || queue.length ? next() : finish(); });
    }
  };
  await new Promise(ok => { finish = ok; next(); });
}
async function group() {
  busy('Grouping similar photos', 0);
  sets = (await groups([...lib.values()], loose, p => busy('Grouping similar photos', p))).map(s => ({keys: s.map(i => i.key), same: new Map()}));
  // Google's own stacks belong here too, even when the photos look different.
  for (const {keys} of stacks) {
    const there = keys.filter(k => lib.has(k)); if (there.length < 2) continue;
    const hit = sets.filter(s => s.keys.some(k => there.includes(k)));
    sets = sets.filter(s => !hit.includes(s));
    sets.push({keys: [...new Set([...hit.flatMap(s => s.keys), ...there])].sort((a, b) => better(lib.get(a), lib.get(b))), same: new Map(), stack: true});
  }
  sets.sort((a, b) => lib.get(b.keys[0]).t - lib.get(a.keys[0]).t);
  const still = sets.filter(s => !lib.get(s.keys[0]).dur);
  if (still.length) await inParallel(still, async s => {
    // Only photos with nearly the same fingerprint can be the same picture, so only those are loaded.
    const m = s.keys.slice(0, 40).map(k => lib.get(k)), got = new Map(), pic = i => got.get(i) || got.set(i, g.picture(i, 512)).get(i);
    const near = (a, b) => m[a].hash && m[b].hash && apart(m[a].hash, m[b].hash) <= 40;
    // Remember which photo it is a copy of. If that one goes, this one is no longer a spare.
    for (let b = 1; b < m.length; b++) for (let a = 0; a < b; a++) if (near(a, b) && await samePicture(await pic(m[a]), await pic(m[b]))) { s.same.set(m[b].key, m[a].key); break; }
  }, n => busy('Checking which photos are the same picture', n / still.length));
}
const living = s => s.keys.filter(k => lib.has(k)).map(k => lib.get(k)).sort(better);
const copyOf = (s, i) => { const a = s.same.get(i.key); return a && lib.has(a) && !drop.has(a) ? lib.get(a) : null; };
// Ignored photos leave their group. What is left still shows while there are two or more to compare.
const keepers = () => new Set(keepAll.flat());
const open = () => { const k = keepers(), back = tab === 'similar' && showIgnored; return sets.map(s => ({s, list: living(s).filter(i => k.has(i.key) === back)})).filter(x => x.list.length > (back ? 0 : 1)); };
function ignoreSimilar(keys, back = false) {
  const before = keepAll, go = new Set(keys);
  keepAll = back ? keepAll.map(q => q.filter(x => !go.has(x))).filter(q => q.length) : [...keepAll, keys];
  if (!back) keys.forEach(q => { drop.delete(q); pick.delete(q); });
  const show = () => { save(); draw(); if ($('view').open) paint(); };
  show(); toast(back ? `${count(keys.length, 'photo')} back in the list` : `${count(keys.length, 'photo')} ignored, and will not come up again`, () => { keepAll = before; show(); });
}
function shrinks(i) {
  i.after = guess(i); i.saves = i.after ? i.space - i.after : 0;
  return !leftOut(i);
}
// Why something is not offered for compressing, in words for the person. Empty when it is offered.
// "Cannot get smaller" was said about the old quality and limit, so a new choice gets a new try.
const retry = () => bad.forEach((m, k) => /^It cannot get/.test(m) && bad.delete(k));
// What to ask the compressor for. A video cannot be squeezed under a photo's limit, so it gets best quality.
const how = (i, level = quality) => level !== 'fit' ? level : i.dur ? 'best' : `fit:${limit}`;
const guess = (i, level = quality) => level === 'fit' && !i.dur ? Math.round(Math.min(limit * MB * 0.96, /\.png$/i.test(i.name) ? i.w * i.h * 0.45 : Infinity)) : predict(i, how(i, level));
function leftOut(i, level = quality) {
  const fit = level === 'fit' && !i.dur;
  // "Smaller files" never leaves more than 16 megapixels, so a bigger photo has not been through it yet.
  if (!fit && tight.has(i.key) && !(level === 'small' && !i.dur && i.w * i.h > 17e6)) return 'Already compressed';
  if (!(i.space > 0)) return 'Takes none of your storage';
  if (i.live) return 'Live photo';
  if (!i.dur && !/\.(jpe?g|png|hei[cf])$/i.test(i.name)) return 'Not a JPEG, PNG or HEIC';
  if (fit) return i.space < limit * MB ? `Already under ${limit} MB` : tried.has(`${i.key}@${how(i)}`) ? 'Cannot get that small and look good' : '';
  if (i.dur && level === 'fit') level = 'best';
  const after = predict(i, level), little = n => !(i.space - n > (i.dur ? 1e7 : 2e5) && i.space - n > i.space * 0.2);
  if (!after || little(after) || level === 'best' && tried.has(i.key)) return level === 'best' && !little(predict(i, 'small')) ? 'Saves little at best quality' : 'Cannot get much smaller';
  return '';
}
// Everything over the size limit that the Compress list leaves out.
const others = () => [...lib.values()].filter(i => (kind === 'all' || (kind === 'video') === !!i.dur) && (i.space || i.size) >= limit * MB && leftOut(i) && !inQueue(i.key)).sort((a, b) => (b.space || b.size) - (a.space || a.size));
const over = i => i.space >= limit * MB;
const big = () => [...lib.values()].filter(i => (kind === 'all' || (kind === 'video') === !!i.dur) && shrinks(i) && over(i)).sort((a, b) => b.saves - a.saves);
const shownHere = i => ignored.has(i.key) === showIgnored;
const poor = () => [...lib.values()].filter(i => shownHere(i) && !i.dur && !i.fav && !i.screen && i.std != null && (i.std < 4 || i.mean < 12 && i.std < 14 || blurry(i, localStorage.soft || 'clear'))).sort((a, b) => (a.detail ?? 0) - (b.detail ?? 0) || (a.sharp || 0) - (b.sharp || 0));
const screens = () => [...lib.values()].filter(i => shownHere(i) && i.screen && !i.fav).sort((a, b) => b.t - a.t);

// ---------- delete and undo ----------
async function remove(keys) {
  const list = keys.map(k => lib.get(k)).filter(Boolean), gone = new Set(list.map(i => i.key)), twin = new Set([...lib.values()].filter(i => !gone.has(i.key)).map(i => i.dedup));
  if (!list.length) return;
  if (list.some(i => twin.has(i.dedup))) return fail('Google stores one of these together with a copy you are keeping, so nothing was deleted.');
  await change(`Moving ${count(list.length, 'item')} to trash`, async () => {
    // For every group touched, make sure a photo being kept is really there right now.
    for (const s of sets) if (tab === 'similar' && s.keys.some(k => gone.has(k))) {
      const stay = living(s).filter(i => !gone.has(i.key));
      if (!stay.length) throw new GoogleError('At least one photo of each group has to stay. Nothing was deleted.');
      if (!await g.alive(stay[0].key)) throw new GoogleError('The photo to keep is no longer in your library. Press Rescan. Nothing was deleted.');
    }
    const ok = [];
    try { for (let n = 0; n < list.length; n += 50) { const part = list.slice(n, n + 50); await g.trash(part.map(i => i.dedup), mates(gone)); ok.push(...part); busy(`Moving ${count(list.length, 'item')} to trash`, ok.length / list.length); } } finally {
      ok.forEach(i => { lib.delete(i.key); drop.delete(i.key); pick.delete(i.key); }); bin = null;
      const n = ok.reduce((a, i) => a + i.space, 0); freed += n;
      if (ok.length) toast(`${count(ok.length, 'item')} moved to trash`, () => change('Restoring', async () => { await g.restore(ok.map(i => i.dedup)); ok.forEach(i => lib.set(i.key, i)); freed -= n; bin = null; toast('Restored'); }));
    }
  });
}

// ---------- compress ----------
let made = null;
// The header follows the photo that started first. When it is done, the next one takes over where it is.
function follow() { const x = Q.now.values().next().value; if (x?.step) job(x.i, x.step, x.part); }
async function prepare(i, say, level) { if (made?.key !== i.key || made.level !== level) made = {key: i.key, level, ...await make(g, i, say, level)}; return made; }
// Puts photos in the queue, and starts it if it is not running.
function compress(keys) {
  if (working && !Q.on) return;
  for (const k of keys) { pick.delete(k); if (lib.has(k) && !inQueue(k)) { bad.delete(k); drop.delete(k); Q.list.push({key: k, level: how(lib.get(k))}); } }
  if (!Q.on) return runQueue();
  Q.fill?.(); refresh();
}
function unqueue(keys) { Q.list = Q.list.filter(q => !keys.includes(q.key)); if (Q.rest) Q.fill?.(); refresh(); }
async function runQueue() {
  if (working || !Q.list.length) return;
  await change('Starting', async () => {
    const done = [], lost = []; let row = 0, broke = null, filming = null; // row: failures in a row. filming: the video being made smaller
    Object.assign(Q, {on: true, stop: false, n: 0, saved: 0}); draw();
    const one = async (i, level) => {
      const k = i.key, me = {i, step: '', part: null, began: performance.now()}; let step = 'Starting';
      Q.now.set(k, me); Q.n++; if (i.dur) filming = k; refresh(); title();
      const say = (t, part) => {
        const moved = step !== t; step = t; if (moved) me.began = performance.now(); Object.assign(me, {step: t, part});
        if (filming === k && !['Downloading', 'Compressing'].includes(t)) { filming = null; fill(); } // the next video can start while this one uploads
        if (moved) { badges(me); title(); }
        if (Q.now.values().next().value === me) follow();
      };
      try {
        const m = made?.key === k && made.level === level ? made : await make(g, i, say, level);
        const at = `${k}@${level}`, x = g.local ? await g.replace(i, m, say) : await replace(g, i, m, {key: jobs[at], save: key => { jobs[at] = key; return save(); }}, say, mates(new Set([k])));
        const won = i.space - (x.space ?? x.size); Q.saved += won; freed += won; delete jobs[at]; proven = true; await save();
        const fresh = {...i, key: x.key, dedup: x.dedup, thumb: x.thumb, w: x.w, h: x.h, size: x.size, space: x.space ?? x.size, name: x.name};
        lib.delete(k); lib.set(fresh.key, fresh); swap(k, fresh.key); drop.delete(k); tight.add(fresh.key); row = breaks = 0; done.push([i, fresh]); await save();
        const {v, hash, color, grid, mean, std, sharp, detail} = fresh; if (hash) await put('print', pk(fresh.key), {v, hash, color, grid, mean, std, sharp, detail, size: fresh.size, mtime: fresh.mtime});
      } catch (e) {
        // Google is still busy after several tries. The photo goes back in the queue, and after a break it carries on where it was.
        if (e instanceof SlowDown) { Q.list.unshift({key: k, level}); Q.n--; rest(); } else {
        lost.push(k); bad.set(k, e.message.split(' Details:')[0]);
        if (e.small) { level.startsWith('fit:') ? tried.add(`${k}@${level}`) : (level === 'best' ? tried : tight).add(k); await save().catch(console.error); }
        // One photo that cannot be read is passed over. Three in a row means something is wrong, and
        // until one photo has worked, so does any failure. Then the rest wait in the queue.
        const passed = proven && Q.n + Q.list.length > 1 && ['Downloading', 'Compressing'].includes(step) && ++row < 3;
        if (!(e instanceof Skip) && !passed) { console.error(e); broke ??= new GoogleError(`Stopped at ${i.name} while ${step.toLowerCase()}: ${e.message || e.name}`); }
        }
      }
      if (made?.key === k) made = null;
      bin = null; pick.delete(k); Q.now.delete(k); if (filming === k) filming = null;
      if (Q.now.size) { refresh(); follow(); }
    };
    // Starts as many as fit. Until one photo has gone all the way through, they go one at a time. Only one video is
    // made smaller at a time, and never two photos of one stack: the delete of one is checked against the others.
    let finish, trouble = null;
    const clash = k => stacks.some(s => s.keys.includes(k) && s.keys.some(o => Q.now.has(o)));
    let breaks = 0, clock = 0;
    const rest = () => {
      if (Q.rest) return; // several photos can be refused at once
      Q.rest = Date.now() + Math.min(300000, REST * 2 ** breaks++);
      clock = setInterval(() => { if (Date.now() >= Q.rest) { clearInterval(clock); Q.rest = 0; fill(); } showQueue(); }, 1000);
    };
    const fill = () => {
      if (Q.rest) {
        if (Q.now.size) return;
        job(); refresh();
        if (Q.stop || broke || trouble || !Q.list.length) { clearInterval(clock); Q.rest = 0; finish(); }
        return;
      }
      while (!Q.stop && !broke && !trouble && Q.now.size < (proven ? TOGETHER : 1)) {
        Q.list = Q.list.filter(q => lib.has(q.key));
        const n = Q.list.findIndex(q => !(filming && lib.get(q.key).dur) && !clash(q.key)); if (n < 0) break;
        const [{key, level}] = Q.list.splice(n, 1);
        one(lib.get(key), level).catch(e => { trouble ??= e; Q.now.delete(key); }).finally(fill);
      }
      if (!Q.now.size) finish();
    };
    Q.fill = fill; await new Promise(ok => { finish = ok; fill(); }); Q.fill = null;
    Q.now.clear(); made = null; broke ??= trouble;
    const saved = Q.saved; Q.on = Q.stop = false;
    if (done.length || !broke) toast(!done.length && lost.length === 1 ? `Not compressed. ${bad.get(lost[0])}` : `${count(done.length, 'item')} compressed, ${size(saved)} saved${lost.length ? `. ${lost.length} not compressed, see the notes under them` : ''}`, done.length ? () => change('Bringing the originals back', async () => {
      if (g.local) { await g.restore(done.map(([o]) => o.dedup)); const made = done.filter(([o, f]) => f.key !== o.key); await g.trash(made.map(([, f]) => f.key)); made.forEach(([o, f]) => { lib.delete(f.key); tight.delete(f.key); swap(f.key, o.key); }); done.forEach(([o]) => { lib.set(o.key, o); tight.delete(o.key); }); await save(); } else {
      await g.restore(done.map(([o]) => o.dedup)); done.forEach(([o]) => lib.set(o.key, o));
      await g.trash(done.map(([, f]) => f.dedup)); done.forEach(([o, f]) => { lib.delete(f.key); swap(f.key, o.key); }); await save(); } freed -= saved; bin = null; toast('Originals restored');
    }) : null);
    if (broke) throw broke;
  });
}
// The queue, under the progress in the header. Paused after a stop or an error, until Continue.
function showQueue() {
  Q.list = Q.list.filter(q => lib.has(q.key)); title();
  const n = Q.list.length; $('queue').hidden = !ready || !n; if ($('queue').hidden) return $('queue').replaceChildren();
  const at = $('queue').querySelector('.strip')?.scrollLeft || 0;
  const strip = el('div', {className: 'strip'}, ...Q.list.slice(0, 40).map(({key}) => { const i = lib.get(key), m = el('img', {alt: ''}); picture(i, 800).then(u => { m.src = u; }, () => {}); return btn(m, () => unqueue([key]), '', {title: `Take ${i.name} out of the queue`, 'aria-label': `Take ${i.name} out of the queue`}); }), n > 40 ? el('span', {}, `and ${(n - 40).toLocaleString()} more`) : null);
  $('queue').replaceChildren(el('span', {className: 'label'}, Q.rest ? `Google Photos is busy. Trying again in ${count(Math.max(1, Math.ceil((Q.rest - Date.now()) / 1000)), 'second')}. ${n.toLocaleString()} waiting` : `${Q.on ? 'Up next' : 'Paused'}: ${n.toLocaleString()} waiting`), strip,
    Q.on ? btn(Q.stop ? 'Keep going' : Q.rest && !Q.now.size ? 'Stop' : Q.now.size > 1 ? `Stop after these ${Q.now.size}` : 'Stop after this one', () => { Q.stop = !Q.stop; Q.fill?.(); showQueue(); }) : btn('Continue', runQueue, 'go', {disabled: working}),
    btn('Clear queue', () => unqueue(Q.list.map(q => q.key)), 'plain'));
  strip.scrollLeft = at;
}
// Shows a change in the queue without taking the size slider out of the hand, or loading the trash again.
function refresh() {
  if (!ready) return;
  if (tab === 'compress' && $('biglist')) { shrinkView(true); if ($('view').open) paint(); } else if (tab === 'trash') menu(); else return draw();
  showQueue();
}

// ---------- screens ----------
const TABS = {similar: ['Similar', () => open().length], compress: ['Compress', () => big().length], poor: ['Blurry and dark', () => poor().length], screens: ['Screenshots', () => screens().length], trash: ['Trash', () => null]};
function menu() {
  $('nav').replaceChildren(...(ready ? Object.entries(TABS).map(([k, [t, n]]) => { const c = n(); return btn([t, c != null && el('small', {}, c.toLocaleString())], () => { tab = k; if (!working) fail(); pick.clear(); shown = 40; aside = false; showIgnored = false; draw(); scrollTo(0, 0); }, '', {'aria-current': String(k === tab)}); }) : []));
}
function draw() {
  if (ready) keep();
  menu();
  $('who').replaceChildren(...(g.email ? [el('div', {}, g.email, quota?.total ? el('div', {className: 'mute'}, `${size(quota.used)} of ${size(quota.total)} used`) : null), ready && quota?.total ? el('progress', {max: quota.total, value: quota.used, 'aria-label': 'Storage used'}) : null, btn('Rescan', () => scan(), '', {disabled: working}), btn('Switch', () => { ready = false; localStorage.removeItem('scanned'); fail(); draw(); }, 'plain', {disabled: working})].filter(Boolean) : []));
  if (!ready) { if (!working) start(); else $('main').replaceChildren(); } else ({similar, compress: () => shrinkView(), poor: () => review(poor(), 'Blurry and dark', 'Soft focus, fog and night shots can land here too. Pick what you want to delete.'), screens: () => review(screens(), 'Screenshots', 'Check for tickets, receipts and chats before deleting.'), trash: trashView})[tab]();
  dock(); showQueue(); if ($('view').open) paint();
}
// The choice of source. Google Photos first, a folder second.
const ICON = {
  cloud: '<svg viewBox="0 0 46 46" fill="none" stroke="currentColor" stroke-width="2"><path d="M14 33h18a7 7 0 0 0 .8-13.9A10 10 0 0 0 13.6 21 6 6 0 0 0 14 33z"/></svg>',
  folder: '<svg viewBox="0 0 46 46" fill="none" stroke="currentColor" stroke-width="2"><path d="M6 13h12l4 4h18v19H6z"/></svg>',
};
const svg = s => { const t = document.createElement('template'); t.innerHTML = s; return t.content.firstChild; };
const THEMES = [['paper', '#f4f1ea'], ['cyan', '#bdeefa'], ['lime', '#dcf7a0'], ['lilac', '#d4c6f7']];
function theme(name) { localStorage['aergia:theme'] = name; document.documentElement.dataset.theme = name; document.querySelectorAll('.themes button').forEach(b => b.setAttribute('aria-pressed', String(b.value === name))); }
function start() {
  const last = localStorage.source;
  const pickGoogle = () => { localStorage.source = 'google'; if (!g || g.local) g = google(); scan(); };
  const pickFolder = fresh => { localStorage.source = 'folder'; if (!g.local) g = new Local(); scan(fresh ? 'pick' : 'again'); };
  const folderHere = canOpenFolders(), again = g.local && g.root || last === 'folder' && savedLabel, now = localStorage['aergia:theme'] || 'paper';
  const people = el('p', {className: 'people px', hidden: !people_n}, el('i'), people_n ? `${people_n.toLocaleString('en-US')} people sweeping` : '');
  $('main').replaceChildren(el('div', {className: 'start'},
    el('img', {className: 'cloud', src: 'cloud.png', alt: ''}),
    el('div', {className: 'hello'},
      el('img', {className: 'app', src: 'mark.svg', alt: ''}),
      el('h1', {}, 'Keep the one', el('br'), 'that matters.'),
      el('p', {className: 'lede'}, 'Aergia finds ', el('b', {}, 'similar shots, blurry frames and screenshots'), ', lets you compare them up close, and frees up space. All on this computer.'),
      people),
    el('div', {className: 'sources'},
      el('section', {className: 'source first' + (inExtension ? '' : ' off')}, svg(ICON.cloud), el('span', {className: 'kicker'}, el('b', {}, '1'), 'google photos'), el('h2', {}, 'Your live library.'),
        el('p', {}, inExtension ? 'Reads Google Photos through your own signed in tab, so it always matches. Deletes go to the Google Photos trash.' : 'Needs the Aergia extension for Chrome or Firefox, because it works through your signed in Google Photos tab.'),
        inExtension ? btn('Scan Google Photos', pickGoogle, 'go') : el('a', {className: 'getit', href: SITE + '/#download', target: '_blank', rel: 'noopener'}, el('span', {}, 'Get the extension'), el('i', {}, svg('<svg width="16" height="16" viewBox="0 0 20 20"><path d="M10 2v16M2 10h16" stroke="currentColor" stroke-width="2.2" fill="none"/></svg>')))),
      el('section', {className: 'source' + (folderHere ? '' : ' off')}, svg(ICON.folder), el('span', {className: 'kicker'}, el('b', {}, '2'), 'this computer'), el('h2', {}, 'A folder of photos.'),
        el('p', {}, folderHere ? 'Any folder, subfolders included. Deleted files wait in a trash folder inside it, so Undo always works. Your choices are saved there too.' : 'This browser cannot open folders. Use Chrome, Edge or Brave on a computer.'),
        folderHere ? el('div', {className: 'tools'}, again ? btn(`Open "${(g.root || {}).name || savedLabel}" again`, () => pickFolder(false), inExtension ? '' : 'go') : null, btn('Open a folder', () => pickFolder(true), again || inExtension ? '' : 'go')) : null)),
    el('div', {className: 'themes', role: 'group', 'aria-label': 'Colour'}, el('span', {className: 'px'}, 'colour'), ...THEMES.map(([n, c]) => el('button', {type: 'button', value: n, title: n, 'aria-label': n, 'aria-pressed': String(n === now), style: `background:${c}`, onclick: () => theme(n)}))),
    el('p', {className: 'fine'}, 'Your photos are yours. Nothing is uploaded or copied, and we never see them. A Rust engine compares them right in this tab.')));
}
// How many people use Aergia. Each browser sends one random id, never anything about photos or accounts.
const SITE = 'https://aergia-app.vercel.app';
let people_n = 0;
// Firefox asks about this when Aergia is installed, and in its settings. Without a yes, nothing is sent.
async function mayCount() {
  const api = globalThis.browser ?? globalThis.chrome;
  if (!api?.runtime?.getManifest?.().browser_specific_settings) return true;
  return !!(await api.permissions.getAll()).data_collection?.includes('technicalAndInteraction');
}
(async () => {
  const here = /^https?:$/.test(location.protocol), local = /^(localhost|127\.|\[::1\])/.test(location.hostname);
  if (navigator.webdriver || here && local) return;
  try {
    if (!await mayCount()) return;
    const id = localStorage['aergia:id'] ||= [...crypto.getRandomValues(new Uint8Array(12))].map(b => b.toString(36).padStart(2, '0')).join('');
    const r = await fetch((here ? '' : SITE) + '/api/count/', {method: 'POST', headers: {'content-type': 'text/plain'}, body: JSON.stringify({kind: 'use', id})});
    if (r.ok) { people_n = (await r.json()).users; if (!ready && !working) draw(); }
  } catch { /* the count is a nicety */ }
})();
let savedLabel = '';
function head(title, text, ...tools) { const r = el('input', {type: 'range', min: 180, max: 700, step: 20, value: localStorage.pic || 340, 'aria-label': 'Photo size', oninput: e => { localStorage.pic = e.target.value; sizePics(); }}); return el('div', {className: 'head'}, el('div', {}, el('h1', {}, title), el('p', {className: 'mute'}, text)), el('div', {className: 'tools'}, ...tools, el('label', {}, 'Photo size ', r))); }
const sizePics = () => document.documentElement.style.setProperty('--pic', (localStorage.pic || 340) + 'px');
const more = n => n > shown ? el('p', {}, btn(`Show more (${(n - shown).toLocaleString()} left)`, () => { shown += 40; draw(); })) : null;
const empty = t => el('p', {className: 'empty mute'}, t);
function mark(list, k) {
  if (drop.has(k)) drop.delete(k); else { if (list.every(i => i.key === k || drop.has(i.key))) return toast('One photo in each group has to stay.'); drop.add(k); pick.delete(k); Q.list = Q.list.filter(q => q.key !== k); }
  draw();
}
// The round check button on a photo. It sits in the corner, so it stays in place however small the photo is.
const corner = (i, why) => { const on = pick.has(i.key); return btn('', () => flip(i.key), 'corner', {'aria-pressed': String(on), 'aria-label': `${why} ${i.name || 'photo'}`, title: on ? 'Selected' : why}); };
const live = (b, on) => { if (on) b.dataset.live = 1; return b; };
function tile(i, o) {
  return el('div', {className: 'tile ' + (o.cls || '')}, btn(img(i), o.open, 'open', {'aria-label': `View ${i.name}`}), o.badge ? live(el('span', {className: 'badge'}, o.badge), o.live) : null, o.pick ? corner(i, o.pick) : null, i.dur ? el('span', {className: 'badge r'}, `${Math.floor(i.dur / 60000)}:${String(Math.round(i.dur / 1000) % 60).padStart(2, '0')}`) : null,
    // The picture opens the photo. Anywhere under it that is not a button selects it, like the corner.
    el('div', o.pick ? {className: 'cap pick', onclick: e => e.target.closest('button') || flip(i.key)} : {className: 'cap'}, el('span', {}, o.text), ...o.buttons, o.note ? el('span', {className: 'note'}, o.note) : null, bad.has(i.key) ? el('span', {className: 'err'}, bad.get(i.key)) : null));
}
function similar() {
  const here = showIgnored, all = open(), k = keepers(); showIgnored = !here; const other = open().reduce((n, x) => n + x.list.length, 0); showIgnored = here;
  const same = all.flatMap(x => x.list.filter(i => copyOf(x.s, i) && !i.fav && !k.has(i.key)).map(i => i.key));
  // Photos can be picked for compressing here too. One that is marked for deletion cannot, and nothing hidden stays picked.
  const can = new Set(all.flatMap(x => x.list).filter(i => !drop.has(i.key) && !inQueue(i.key) && shrinks(i)).map(i => i.key));
  pick.forEach(q => can.has(q) || pick.delete(q));
  const some = all.slice(0, shown).flatMap(x => x.list).map(i => i.key).filter(k => can.has(k));
  $('main').replaceChildren(head(here ? 'Similar photos: ignored' : 'Similar photos', here ? 'You chose to keep these. They are not suggested again.' : 'Click a photo to zoom in and compare. Mark what you do not want, then delete. Ignore what you want to keep and not see again.',
    here || other ? btn(here ? 'Back to the list' : `Show ${other.toLocaleString()} ignored`, () => { showIgnored = !here; shown = 40; draw(); scrollTo(0, 0); }) : null,
    el('label', {}, 'Match ', el('select', {onchange: e => { loose = e.target.value === '1'; drop.clear(); change('Grouping', group); }}, el('option', {value: '0', selected: !loose}, 'close'), el('option', {value: '1', selected: loose}, 'loose, same scene'))),
    same.length ? btn(`Mark ${count(same.length, 'exact copy', 'exact copies')}`, () => { same.forEach(k => drop.add(k)); draw(); }) : null,
    some.length && some.length < can.size ? btn(`Select ${some.length.toLocaleString()} shown`, () => { some.forEach(q => pick.add(q)); draw(); }, '', {title: 'Only the photos on this page, up to Show more'}) : null,
    can.size ? btn(`Select ${can.size.toLocaleString()} to compress`, () => { can.forEach(q => pick.add(q)); draw(); }) : null),
  ...all.slice(0, shown).map(({s, list}) => el('section', {className: 'group'},
    el('div', {className: 'ghead'}, el('h2', {}, `${count(list.length, 'photo')}, ${day(list[0])}`, s.stack ? el('small', {className: 'mute'}, ', stacked in Google Photos') : null), btn('Compare', () => view(list, 0, true)),
      here ? null : btn('Mark all but the best', () => { list.forEach((i, n) => n && !i.fav && !k.has(i.key) ? drop.add(i.key) : drop.delete(i.key)); draw(); }),
      btn(here ? 'Stop ignoring all' : 'Ignore all', () => ignoreSimilar(list.map(i => i.key), here), '', {title: here ? 'Suggest these again' : 'Keep all of these and do not show them again'})),
    el('div', {className: 'row'}, ...list.map((i, n) => tile(i, {cls: drop.has(i.key) ? 'off' : pick.has(i.key) ? 'sel' : inQueue(i.key) ? 'wait' : '', badge: n === 0 && list.length > 1 ? 'Best' : copyOf(s, i) ? 'Same picture' : '', open: () => view(list, n, false),
      pick: can.has(i.key) && 'Select to compress', text: `${size(i.size)}, ${i.w} x ${i.h}`, note: !inQueue(i.key) && (i.space || i.size) >= limit * MB && leftOut(i) ? `Not in Compress: ${leftOut(i).replace(/^[A-Z](?=[a-z])/, c => c.toLowerCase())}` : '', buttons: [queueButton(i) || (!drop.has(i.key) && shrinks(i) ? btn(`Compress to ${size(i.after)}`, () => compress([i.key]), '', {disabled: working && !Q.on}) : null), btn(here ? 'Stop ignoring' : 'Ignore', () => ignoreSimilar([i.key], here)), btn(drop.has(i.key) ? 'Will be deleted' : 'Delete', () => mark(list, i.key), 'mark kill', {'aria-pressed': String(drop.has(i.key))})]}))))),
  ...[all.length ? more(all.length) : empty('No similar photos left.')].filter(Boolean));
}
// What a photo that is in the queue shows in place of its usual button.
const queueButton = i => ({now: () => btn('Compressing', null, 'mark', {disabled: true}), waiting: () => btn('Unqueue', () => unqueue([i.key]), 'mark')})[inQueue(i.key)]?.();
const flip = k => { pick.has(k) ? pick.delete(k) : pick.add(k); draw(); };
function shrinkView(live = false) {
  const all = big(), lost = all.filter(i => bad.has(i.key)), todo = all.filter(i => !bad.has(i.key) && !inQueue(i.key)), any = new Set(all.filter(i => !inQueue(i.key)).map(i => i.key));
  pick.forEach(k => any.has(k) || pick.delete(k)); // nothing hidden stays selected
  const page = new Set(all.slice(0, shown)), some = todo.filter(i => page.has(i)); // on the page now, up to Show more
  const redo = () => { retry(); pick.clear(); made = null; draw(); };
  const top = head('Compress', 'The smaller copy keeps the date, caption, favorite mark and albums. The original goes to the trash only after the copy is checked.',
    el('label', {}, 'Show ', el('select', {onchange: e => { kind = e.target.value; redo(); }}, ...[['all', 'photos and videos'], ['photo', 'photos only'], ['video', 'videos only']].map(([v, t]) => el('option', {value: v, selected: kind === v}, t)))),
    el('label', {}, 'Quality ', el('select', {id: 'quality', onchange: e => { quality = e.target.value; redo(); }}, ...[['fit', `just under ${limit} MB`], ['best', 'best quality, any size'], ['small', 'smallest files, less sharp']].map(([v, t]) => el('option', {value: v, selected: quality === v}, t)))),
    !aside && some.length && some.length < todo.length ? btn(`Select ${some.length.toLocaleString()} shown`, () => { pick.clear(); some.forEach(i => pick.add(i.key)); draw(); }, '', {title: 'Only the photos on this page, up to Show more'}) : null,
    !aside && todo.length ? btn(`Select all ${todo.length.toLocaleString()}`, () => { pick.clear(); todo.forEach(i => pick.add(i.key)); draw(); }) : null,
    !aside && lost.length ? btn(`Select ${lost.length.toLocaleString()} failed`, () => { pick.clear(); lost.forEach(i => pick.add(i.key)); draw(); }) : null);
  // Nothing over the limit is hidden without a word: how many are left out, why, and a way to see them.
  const rest = others(), why = new Map(); rest.forEach(i => why.set(leftOut(i), (why.get(leftOut(i)) || 0) + 1));
  if (!rest.length) aside = false;
  const could = quality === 'fit' ? 0 : rest.filter(i => !leftOut(i, 'fit')).length;
  const words = [...why].sort((a, b) => b[1] - a[1]).map(([w, n]) => `${n.toLocaleString()} ${w.toLowerCase().replace('jpeg, png or heic', 'JPEG, PNG or HEIC')}`).join(', ');
  const line = rest.length ? el('div', {className: 'aside'}, el('p', {}, el('strong', {}, `${rest.length.toLocaleString()} more of ${limit} MB or more ${rest.length === 1 ? 'is' : 'are'} not offered: `), `${words}.${could ? ` ${could.toLocaleString()} of them can be made just under ${limit} MB.` : ''}`),
    could ? btn(`Make them just under ${limit} MB`, () => { quality = 'fit'; aside = false; shown = 40; redo(); }) : null, btn(aside ? 'Back to the list' : 'Show them', () => { aside = !aside; shown = 40; pick.clear(); draw(); })) : null;
  const list = aside ? el('div', {id: 'biglist'}, line, el('div', {className: 'grid'}, ...rest.slice(0, shown).map((i, n) => tile(i, {open: () => view(rest, n, false), text: size(i.space || i.size), note: leftOut(i), buttons: []}))), ...[more(rest.length)].filter(Boolean))
  : el('div', {id: 'biglist'}, ...[line].filter(Boolean), el('div', {className: 'grid'}, ...all.slice(0, shown).map((i, n) => tile(i, {cls: pick.has(i.key) ? 'sel' : inQueue(i.key) ? 'wait' : '', live: inQueue(i.key) === 'now', badge: inQueue(i.key) === 'now' ? called(Q.now.get(i.key).step) || 'Starting' : inQueue(i.key) ? 'In queue' : '', open: () => view(all, n, false), text: `${size(i.space)} to ${size(i.after)}`,
    buttons: [btn('Preview', () => preview(i), '', {disabled: working}), queueButton(i) || null], pick: !inQueue(i.key) && 'Select to compress'}))),
  ...[all.length ? more(all.length) : empty(`Nothing of ${limit} MB or more is worth compressing.`)].filter(Boolean));
  // While the limit is being moved, only the list changes, so the slider stays in hand.
  if (live && $('biglist')) { $('main').firstElementChild.replaceWith(top); $('biglist').replaceWith(list); menu(); dock(); keep(); } else $('main').replaceChildren(top, room(), list);
}
// What the size limit means for storage. Photos only.
function room() {
  const photos = [...lib.values()].filter(i => !i.dur && i.space > 0), fit = photos.filter(shrinks), all = quota?.total || 15 * 1024 * MB;
  if (!photos.length) return el('p');
  const now = photos.reduce((n, i) => n + i.space, 0), about = n => Number(n.toPrecision(2)).toLocaleString(), holds = n => g.local ? size(n) : `${size(all).replace('.0 ', ' ')} holds about ${about(all / (n / photos.length))} photos`;
  const box = el('div', {className: 'sums'});
  const show = () => {
    const hit = fit.filter(over), then = now - hit.reduce((n, i) => n + i.saves, 0);
    const card = (title, n) => el('div', {}, el('span', {className: 'mute'}, title), el('strong', {}, holds(n)), el('span', {}, `${size(n / photos.length)} per photo on average, ${size(n)} in all`));
    box.replaceChildren(card(`Now, ${count(photos.length, 'photo')}`, now), card(`After compressing ${count(hit.length, 'photo')}`, then), el('div', {}, el('span', {className: 'mute'}, 'Space freed'), el('strong', {}, `about ${size(now - then)}`), el('span', {}, 'once the trash is emptied')));
  };
  const set = (v, twin) => { v = Number(v); if (!(v > 0)) return; limit = v; retry(); $(twin).value = v; shown = 40; show(); shrinkView(true); };
  show();
  return el('section', {className: 'room', 'aria-label': 'Storage calculator'}, el('div', {className: 'limit'}, el('label', {htmlFor: 'limit'}, 'Only show files of'), el('input', {type: 'range', id: 'limit', min: 0.5, max: 20, step: 0.5, value: limit, oninput: e => set(e.target.value, 'limitbox')}),
    el('input', {type: 'number', id: 'limitbox', min: 0.1, max: 1000, step: 0.1, value: limit, 'aria-label': 'Smallest size in MB', oninput: e => set(e.target.value, 'limit')}), el('strong', {}, 'MB or more')), box,
    el('p', {className: 'mute'}, g.local ? 'An estimate. Space is freed once the Aergia trash is emptied.' : 'An estimate, as if the whole space held only photos like yours. Videos, Gmail and Drive share the same space.'));
}
// Ignored items stay in Google Photos and leave these lists for good.
function ignore(keys) {
  const back = showIgnored, flipAll = hide => { keys.forEach(k => { hide ? ignored.add(k) : ignored.delete(k); pick.delete(k); }); save(); draw(); };
  flipAll(!back); toast(`${count(keys.length, 'photo')} ${back ? 'back in the list' : 'ignored'}`, () => flipAll(back));
}
function review(all, title, text) {
  const here = showIgnored; showIgnored = !here; const other = (tab === 'poor' ? poor : screens)().length; showIgnored = here;
  $('main').replaceChildren(head(here ? `${title}: ignored` : title, here ? 'You chose to keep these. They are not suggested again.' : text,
    tab === 'poor' ? el('label', {}, 'Find ', el('select', {id: 'soft', onchange: e => { localStorage.soft = e.target.value; pick.clear(); shown = 40; draw(); }}, ...[['clear', 'clearly blurry'], ['slight', 'slightly soft too']].map(([v, t]) => el('option', {value: v, selected: (localStorage.soft || 'clear') === v}, t)))) : null, here || other ? btn(here ? 'Back to the list' : `Show ${other.toLocaleString()} ignored`, () => { showIgnored = !here; pick.clear(); shown = 40; draw(); }) : null), el('div', {className: 'grid'}, ...all.slice(0, shown).map((i, n) => tile(i, {cls: pick.has(i.key) ? 'off' : '', open: () => view(all, n, false), text: `${day(i)}, ${size(i.size)}`,
    buttons: [btn(showIgnored ? 'Stop ignoring' : 'Ignore', () => ignore([i.key])), btn(pick.has(i.key) ? 'Will be deleted' : 'Delete', () => flip(i.key), 'mark', {'aria-pressed': String(pick.has(i.key))})]}))), ...[all.length ? more(all.length) : empty('Nothing here.')].filter(Boolean));
}
async function trashView() {
  const h = g.local ? head('Trash', 'Files you delete wait in .aergia-trash inside the folder. Space is freed when the trash is emptied.', btn('Empty the trash', () => { if (confirm('Delete everything in the Aergia trash for good? This cannot be undone.')) change('Emptying the trash', async () => { await g.emptyTrash(); bin = null; pick.clear(); toast('The trash is empty'); }); }, 'del'))
    : head('Trash', 'Google deletes these for good after a while. Space is freed when the trash is emptied.', el('a', {href: g.trashLink(), target: '_blank', rel: 'noopener'}, 'Empty it in Google Photos'));
  $('main').replaceChildren(h, empty('Loading'));
  try { bin ??= await g.trashed(4); } catch (e) { return fail(e); }
  if (tab !== 'trash') return;
  $('main').replaceChildren(h, el('div', {className: 'grid'}, ...bin.slice(0, shown).map((i, n) => tile(i, {cls: pick.has(i.key) ? 'sel' : '', open: () => view(bin, n, false), text: day(i), pick: 'Select', buttons: []}))), ...[bin.length ? more(bin.length) : empty('The trash is empty.')].filter(Boolean));
}
function dock() {
  const d = $('dock'), more = tab === 'similar' ? [...pick].map(k => lib.get(k)).filter(Boolean) : []; // picked for compressing, next to the delete marks
  if (ready && more.length && (!working || Q.on)) {
    const gone = Q.on ? [] : [...drop].filter(k => lib.has(k));
    d.hidden = false;
    return d.replaceChildren(el('span', {}, `${count(more.length, 'item')}, saves about ${size(more.reduce((n, i) => n + i.saves, 0))}`), btn(Q.on || Q.list.length ? 'Add to queue' : 'Compress and replace', () => compress(more.map(i => i.key)), 'go'),
      ...(gone.length ? [btn(`Delete ${gone.length}`, () => { if (gone.length < 20 || confirm(`Move ${gone.length} items to ${where()}?`)) remove(gone); }, 'del')] : []), btn('Clear', () => { pick.clear(); if (!Q.on) drop.clear(); draw(); }, 'plain'));
  }
  const keys = [...(tab === 'similar' ? drop : pick)], list = keys.map(k => lib.get(k) || bin?.find(i => i.key === k)).filter(Boolean);
  d.hidden = !ready || !list.length || working && !(Q.on && tab === 'compress'); // while compressing, more can be added
  if (d.hidden) return;
  const sum = f => size(list.reduce((n, i) => n + (f(i) || 0), 0)), clear = btn('Clear', () => { drop.clear(); pick.clear(); draw(); }, 'plain');
  if (tab === 'compress' && list.every(i => bad.has(i.key))) return d.replaceChildren(el('span', {}, `${count(list.length, 'failed item')}, ${sum(i => i.space)}`), btn('Try again', () => compress(keys), 'go'), btn(`Delete ${list.length}`, () => { if (list.length < 5 || confirm(`These are not copies of anything. Move ${list.length} items to ${where()}?`)) remove(keys); }, 'del', {disabled: working}), clear);
  if (tab === 'compress') return d.replaceChildren(el('span', {}, `${count(list.length, 'item')}, saves about ${sum(i => i.saves)}`), btn(Q.on || Q.list.length ? 'Add to queue' : 'Compress and replace', () => compress(keys), 'go'), clear);
  if (tab === 'trash') return d.replaceChildren(btn(`Restore ${count(list.length, 'item')}`, () => change('Restoring', async () => { await g.restore(list.map(i => i.dedup)); pick.clear(); bin = null; ready = true; toast('Restored. Press Rescan to see them in the lists.'); }), 'go'), clear);
  d.replaceChildren(el('span', {}, `${count(list.length, 'item')}, ${sum(i => i.space)}`), btn(`Delete ${list.length}`, () => { if (list.length < 20 || confirm(`Move ${list.length} items to ${where()}?`)) remove(keys); }, 'del'), tab === 'similar' ? null : btn(showIgnored ? 'Stop ignoring' : `Ignore ${list.length}`, () => ignore(keys)), clear);
  [...d.childNodes].forEach(c => c.nodeType === 3 && c.remove());
}

// ---------- viewer: scroll or pinch to zoom, drag to move, all panes move together ----------
let V = null, z = {k: 1, x: 0, y: 0};
function view(list, n, many) { V = {list, n, many, tab}; z = {k: 1, x: 0, y: 0}; if (!$('view').open) $('view').showModal(); paint(true); }
async function preview(i) {
  scrollTo(0, 0);
  await change('Making a preview', async () => { try { const m = await prepare(i, (t, part) => job(i, t, part, true), how(i)); V = {list: [i], n: 0, tab, pair: m}; z = {k: 1, x: 0, y: 0}; $('view').showModal(); paint(true); } catch (e) { if (!(e instanceof Skip)) throw e; bad.set(i.key, e.message); } });
  if (!V && bad.has(i.key)) toast(bad.get(i.key));
}
function move() { document.querySelectorAll('#stage img').forEach(m => { m.style.transform = `translate(${z.x}px,${z.y}px) scale(${z.k})`; }); $('zoom') && ($('zoom').textContent = Math.round(z.k * 100) + '%'); if (z.k > 1.4) sharpen(); }
function sharpen() { document.querySelectorAll('#stage img').forEach(m => { if (m.item && !m.full) { m.full = true; picture(m.item, Math.min(8000, Math.max(m.item.w, m.item.h))).then(u => { m.src = u; }, () => {}); } }); }
function zoom(f, cx, cy) { const k = Math.min(16, Math.max(1, z.k * f)), r = k / z.k; z = k === 1 ? {k, x: 0, y: 0} : {k, x: cx - (cx - z.x) * r, y: cy - (cy - z.y) * r}; move(); }
function lens(child) {
  const l = el('div', {className: 'lens'}, child), at = e => { const b = l.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; }, p = new Map(); let far = 0;
  if (child.tagName === 'VIDEO') return l;
  l.onwheel = e => { e.preventDefault(); zoom(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002) * (e.deltaMode ? 16 : 1)), ...at(e)); };
  l.ondblclick = e => zoom(z.k > 1 ? 0.0001 : 3, ...at(e));
  l.onpointerdown = e => { e.preventDefault(); l.setPointerCapture(e.pointerId); p.set(e.pointerId, e); far = 0; };
  l.onpointermove = e => { const o = p.get(e.pointerId); if (!o) return; p.set(e.pointerId, e);
    if (p.size === 1 && z.k > 1) { z.x += e.clientX - o.clientX; z.y += e.clientY - o.clientY; move(); }
    if (p.size === 2) { const [a, b] = [...p.values()], d = Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY), q = l.getBoundingClientRect(); if (far) zoom(d / far, (a.clientX + b.clientX) / 2 - q.left, (a.clientY + b.clientY) / 2 - q.top); far = d; } };
  l.onpointerup = l.onpointercancel = e => { p.delete(e.pointerId); far = 0; };
  return l;
}
function pane(i, text, src) {
  let m;
  if (i.dur && !src) { m = el('video', {controls: true}); picture(i, 800).then(u => { m.poster = u; }, () => {}); (g.local ? g.original(i) : g.info(i.key).then(o => g.blob(o.original || o.download))).then(b => { m.src = URL.createObjectURL(b); }, () => { m.replaceWith(el('p', {className: 'empty'}, g.local ? 'This browser cannot play this video.' : 'Could not load this video. Open it in Google Photos.')); }); } else if (src && i.dur) m = el('video', {controls: true, src: URL.createObjectURL(src)});
  else { m = el('img', {alt: i.name, draggable: false}); if (src) m.src = URL.createObjectURL(src); else { m.item = i; picture(i, 800).then(u => { if (!m.full && !m.mid) m.src = u; }, () => {}); picture(i, 2400).then(u => { if (!m.full || !m.src) { m.mid = true; m.src = u; } }, () => {}); } }
  const own = V.tab === 'similar' ? drop : pick, on = own.has(i.key), b = src || V.pair || V.tab === 'compress' || V.tab === 'trash' ? null : btn(on ? 'Will be deleted' : 'Delete', () => { V.tab === 'similar' ? mark(V.list.filter(x => lib.has(x.key)), i.key) : flip(i.key); }, on ? 'del' : '');
  const c = el('div', {className: 'pane' + (on && b ? ' off' : '')}, lens(m), el('div', {className: 'cap'}, el('span', {}, text), b)); c.key = i.key; c.text = text; return c;
}
function paint(fresh) {
  if (!V) return;
  if (!V.pair) { V.list = V.list.filter(i => V.tab === 'trash' || lib.has(i.key) && (V.tab !== 'poor' && V.tab !== 'screens' || shownHere(i)) && (V.tab !== 'similar' || keepers().has(i.key) === showIgnored)); if (!V.list.length) return $('view').close(); V.n = Math.min(V.n, V.list.length - 1); }
  const one = V.list[V.n], set = V.tab === 'similar', text = i => `${set && i === [...V.list].sort(better)[0] ? 'Best: ' : ''}${size(i.size)}, ${i.w} x ${i.h}`;
  $('vtop').replaceChildren(...[el('span', {}, `${one.name}, ${day(one)}`), V.list.length > 1 ? btn(V.many ? 'One at a time' : 'Side by side', () => { V.many = !V.many; z = {k: 1, x: 0, y: 0}; paint(true); }) : null, btn('-', () => zoom(1 / 1.5, innerWidth / 4, innerHeight / 3), '', {'aria-label': 'Zoom out'}), el('span', {id: 'zoom'}, '100%'), btn('+', () => zoom(1.5, innerWidth / 4, innerHeight / 3), '', {'aria-label': 'Zoom in'}), g.link(one.key) ? el('a', {href: g.link(one.key), target: '_blank', rel: 'noopener'}, 'Open in Google Photos') : null, btn('Close', () => $('view').close())].filter(Boolean));
  // Side by side shows up to four at once, starting from the current one.
  const from = V.many ? Math.min(V.n, Math.max(0, V.list.length - 4)) : V.n, list = V.many ? V.list.slice(from, from + 4) : [one];
  const want = V.pair ? null : list.map(i => i.key).join(), have = [...$('stage').children].map(c => c.key).join();
  if (fresh || want !== have) $('stage').replaceChildren(...(V.pair ? [pane(one, `Original: ${size(V.pair.before.size)}, ${one.w} x ${one.h}`, V.pair.src), pane(one, `Smaller: ${size(V.pair.blob.size)}, ${V.pair.w} x ${V.pair.h}`, V.pair.blob)] : list.map(i => pane(i, text(i)))));
  else [...$('stage').children].forEach(c => { const on = (set ? drop : pick).has(c.key), b = c.querySelector('.cap button'); if (b) { c.classList.toggle('off', on); b.textContent = on ? 'Will be deleted' : 'Delete'; b.className = on ? 'del' : ''; } });
  const picked = set ? V.list.filter(i => drop.has(i.key)) : V.list.filter(i => pick.has(i.key)), a = [];
  if (V.pair) a.push(btn('Compress and replace', () => { $('view').close(); compress([one.key]); }, 'go'));
  else if (V.list.length > 1) a.push(btn('Previous', () => turn(-1)), el('div', {className: 'strip'}, ...V.list.slice(Math.max(0, V.n - 12), V.n + 13).map(i => { const m = el('img', {alt: ''}); picture(i, 800).then(u => { m.src = u; }, () => {}); return btn(m, () => { V.n = V.list.indexOf(i); paint(true); }, picked.includes(i) ? 'x' : '', {'aria-current': String(i === one), 'aria-label': i.name}); })), btn('Next', () => turn(1)));
  if (set && picked.length) a.push(btn(`Delete ${picked.length}, keep ${V.list.length - picked.length}`, () => remove(picked.map(i => i.key)), 'del', {disabled: working}));
  if (set && !V.many && (inQueue(one.key) || shrinks(one))) a.push(queueButton(one) || btn(`Compress to ${size(one.after)}`, () => { $('view').close(); compress([one.key]); }, '', {disabled: working && !Q.on}));
  if (set && !V.many) a.push(btn(showIgnored ? 'Stop ignoring' : 'Ignore', () => ignoreSimilar([one.key], showIgnored)));
  if (V.tab === 'poor' || V.tab === 'screens') a.push(btn(showIgnored ? 'Stop ignoring' : 'Ignore', () => ignore([one.key])));
  if (V.tab === 'compress' && !V.pair && shrinks(one)) a.push(btn('Preview smaller copy', () => { $('view').close(); preview(one); }, 'go', {disabled: working}));
  $('vbar').replaceChildren(...a); move();
}
function turn(n) { V.n = (V.n + n + V.list.length) % V.list.length; paint(!V.many); }
$('view').onclose = () => { V = null; $('stage').replaceChildren(); draw(); };
$('view').onkeydown = e => {
  if (!V || V.pair || e.target.tagName === 'VIDEO') return;
  if (e.key === 'ArrowRight') turn(1); else if (e.key === 'ArrowLeft') turn(-1);
  else if (e.key.toLowerCase() === 'i' && (V.tab === 'poor' || V.tab === 'screens')) ignore([V.list[V.n].key]);
  else if (e.key.toLowerCase() === 'x' || e.key === 'Delete') { const k = V.list[V.n].key; if (V.tab === 'similar') mark(V.list, k); else if (V.tab === 'poor' || V.tab === 'screens') flip(k); }
};
addEventListener('beforeunload', e => { if (working) e.preventDefault(); });
globalThis.aergia = {get state() { return {lib, sets, drop, pick, jobs, bad, ready, working, proven, open, big, poor, screens, stacks, others, ignored, limit, quality, g, tight, tried, leftOut, queue: Q, running: [...Q.now.keys()], rust: useRust.on}; }, V: () => V, compress, oneByOne() { proven = false; }, aim(q) { quality = q; retry(); draw(); }, restFor(ms) { REST = ms; },
  useFolder(root) { localStorage.source = 'folder'; g = new Local(root); return scan(); }}; // for tests: any directory handle, such as the private one from navigator.storage
sizePics();
// After a refresh, carry on where it was. A folder needs its permission still in place.
if (g.local) {
  const r = await savedFolder();
  savedLabel = r?.name || '';
  draw();
  if (r && localStorage.scanned && await r.queryPermission?.({mode: 'readwrite'}) === 'granted') scan();
} else { draw(); if (localStorage.scanned) scan(); }
