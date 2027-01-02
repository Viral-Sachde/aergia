// A folder on this computer, with the same answers as Google (see google.js), so every
// screen works the same. Needs the File System Access API: Chrome, Edge, Brave, Opera.
//
// Nothing is ever destroyed here. "Delete" moves a file into .aergia-trash inside the
// folder, compressing keeps the original there too, and "Empty trash" is the only way out.
import {engine} from './engine.js?v=46051c22';
import {GoogleError} from './google.js?v=46051c22';
import {print} from './look.js?v=46051c22';
import {Input, BlobSource, ALL_FORMATS} from './vendor/mediabunny.min.mjs';
import {openDb} from './carry.js?v=46051c22';

const PICS = /\.(jpe?g|png|webp|gif|bmp|avif)$/i, VIDS = /\.(mp4|m4v|mov|webm)$/i;
export const BIN = '.aergia-trash', NOTE = '.aergia.json';
// What FotoSweep, the name before Aergia 1.0, kept in a folder. Moved to the names above on opening.
const OLD_BIN = '.fotosweep-trash', OLD_NOTE = '.fotosweep.json';
const THUMB = 720; // every small picture is made once at this size and kept

// Workers that make small pictures, one per spare core. Without workers, the same work runs here.
const LANES = Math.max(2, Math.min(8, (navigator.hardwareConcurrency || 4) - 1));
let workers = null, jobId = 0;
const waiting = new Map(), queue = [];
function work(job) {
  if (workers === null) {
    try { workers = Array.from({length: LANES}, () => { const w = new Worker(new URL('./thumbs.js?v=46051c22', import.meta.url), {type: 'module'}); w.busy = false; w.onmessage = e => { w.busy = false; const p = waiting.get(e.data.id); if (!p) return; clearTimeout(p.timer); waiting.delete(e.data.id); e.data.error ? p.no(new Error(e.data.error)) : p.ok(e.data); next(); }; w.onerror = e => broken(e); return w; }); } catch (e) { workers = []; }
  }
  if (!workers.length) return inline(job);
  return new Promise((ok, no) => { queue.push({...job, id: ++jobId, ok, no}); next(); });
}
// If workers cannot run here, everything waiting is done on this thread instead.
function broken(e) {
  console.warn('Aergia: picture workers stopped, working on the main thread.', e?.message || e);
  (workers || []).forEach(w => w.terminate()); workers = [];
  const jobs = [...queue.splice(0)];
  for (const [id, p] of waiting) clearTimeout(p.timer), jobs.push({...p.job, ok: p.ok, no: p.no}), waiting.delete(id);
  for (const {ok, no, id, ...job} of jobs) inline(job).then(ok, no);
}
function next() {
  for (const w of workers || []) {
    if (w.busy || !queue.length) continue;
    const {ok, no, ...job} = queue.shift(); w.busy = true; waiting.set(job.id, {ok, no, job, timer: setTimeout(() => broken(new Error('no answer')), 60000)}); w.postMessage(job);
  }
}
async function inline({blob, px, small, fingerprint}) {
  let out = small;
  if (!out) { const b = await createImageBitmap(blob); try { out = await Local.prototype.shrink(b, b.width, b.height, px); } finally { b.close(); } }
  return {blob: out, print: fingerprint ? await print(out) : null};
}

const idb = (() => {
  let db;
  return async () => db ??= await openDb('aergia-local', ['kv', 'thumb'], 'fotosweep-local');
})();
const req = r => new Promise((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const kv = async (store, k, v) => { const t = (await idb()).transaction(store, v === undefined ? 'readonly' : 'readwrite').objectStore(store); return req(v === undefined ? t.get(k) : t.put(v, k)); };

export const canOpenFolders = () => typeof globalThis.showDirectoryPicker === 'function';
export async function savedFolder() { return kv('kv', 'root').catch(() => null); }

// Runs `work` over `list`, `lanes` at a time.
async function pool(list, lanes, work) {
  let at = 0;
  await Promise.all(Array.from({length: Math.min(lanes, list.length)}, async () => { while (at < list.length) { const i = at++; await work(list[i], i); } }));
}

export class Local {
  local = true;
  user = '';
  constructor(root = null) { this.root = root; this.email = root ? 'Folder: ' + root.name : ''; this.binOf = new Map(); }

  // how: 'pick' shows the folder picker, 'again' asks for permission on the folder from last
  // time (both need a click), and anything else only uses what is already allowed.
  async connect(how = false) {
    if (how === 'pick' || !this.root && !(this.root = await savedFolder())) {
      if (!how) throw new GoogleError('Choose the folder again: press Open a folder.');
      if (!canOpenFolders()) throw new GoogleError('This browser cannot open folders. Use Chrome, Edge or Brave.');
      try { this.root = await showDirectoryPicker({id: 'aergia', mode: 'readwrite', startIn: 'pictures'}); } catch (e) { throw new GoogleError(e.name === 'AbortError' ? 'No folder was chosen.' : 'That folder could not be opened.'); }
    }
    const mode = {mode: 'readwrite'};
    if (this.root.queryPermission && await this.root.queryPermission(mode) !== 'granted') {
      let ok = false;
      try { ok = await this.root.requestPermission(mode) === 'granted'; } catch (e) { /* needs a click */ }
      if (!ok) throw new GoogleError(`Aergia needs permission to change files in "${this.root.name}". Press Open a folder.`);
    }
    await kv('kv', 'root', this.root).catch(() => {});
    await this.carryOver();
    this.email = 'Folder: ' + this.root.name;
    return {email: this.email};
  }

  // A folder swept before 1.0 keeps its trash and its choices, under the new names.
  async carryOver() {
    let old; try { old = await this.root.getDirectoryHandle(OLD_BIN); } catch (e) { old = null; }
    if (old) {
      const files = [], walk = async (d, at) => { for await (const [name, h] of d.entries()) { const p = at + '/' + name; if (h.kind === 'directory') await walk(h, p); else files.push(p); } };
      await walk(old, OLD_BIN);
      for (const p of files) await this.move(p, await this.binPath(p.slice(OLD_BIN.length + 1)));
      await this.root.removeEntry(OLD_BIN, {recursive: true}).catch(() => {});
    }
    if (!await this.exists(NOTE) && await this.exists(OLD_NOTE)) {
      const text = await (await this.file(OLD_NOTE)).text(), w = await (await this.root.getFileHandle(NOTE, {create: true})).createWritable();
      await w.write(text); await w.close();
      await this.root.removeEntry(OLD_NOTE).catch(() => {});
    }
  }

  // ---- paths ----
  async dir(parts, create = false) { let d = this.root; for (const p of parts) d = await d.getDirectoryHandle(p, {create}); return d; }
  async place(path, create = false) { const parts = path.split('/'), name = parts.pop(); return [await this.dir(parts, create), name]; }
  async handle(path) { const [d, name] = await this.place(path); return d.getFileHandle(name); }
  async file(path) { return (await this.handle(path)).getFile(); }
  async exists(path) { try { await this.handle(path); return true; } catch (e) { return false; } }

  async *walk(d = this.root, at = '') {
    for await (const [name, h] of d.entries()) {
      if (name.startsWith('.')) continue; // hidden files, and our own trash
      const path = at ? at + '/' + name : name;
      if (h.kind === 'directory') yield* this.walk(h, path); else if (PICS.test(name) || VIDS.test(name)) yield [path, h];
    }
  }

  // Size, rotation and date, from the first bytes when possible.
  async measure(f, isVideo) {
    if (isVideo) {
      const input = new Input({source: new BlobSource(f), formats: ALL_FORMATS}), t = await input.getPrimaryVideoTrack();
      if (!t) return null;
      return {w: await t.getDisplayWidth(), h: await t.getDisplayHeight(), dur: Math.round(await input.computeDuration() * 1000) || 1, taken: 0};
    }
    for (const n of [65536, 1048576]) {
      const h = engine ? engine.header(new Uint8Array(await f.slice(0, n).arrayBuffer())) : {kind: 0};
      if (h.w && h.h) return {w: h.w, h: h.h, taken: h.taken};
      if (h.kind !== 1 || f.size <= n) break; // only a JPEG can need a longer look
    }
    try { const b = await createImageBitmap(f); const r = {w: b.width, h: b.height, taken: 0}; b.close(); return r; } catch (e) { return null; }
  }

  async item(path, h, inBin = false) {
    const f = await h.getFile(), isVideo = VIDS.test(path), m = await this.measure(f, isVideo).catch(() => null);
    if (!m || !m.w) return null; // this browser cannot show it
    const name = path.split('/').pop();
    return {key: path, dedup: path, name, path, w: m.w, h: m.h, t: m.taken || f.lastModified, tz: 0, dur: m.dur || 0, size: f.size, space: f.size,
      mtime: f.lastModified, owned: true, fav: false, live: false, archived: false, stack: null, inBin};
  }

  async library(progress) {
    const found = [];
    for await (const x of this.walk()) { found.push(x); if (found.length % 500 === 0) progress(found.length); }
    const all = new Map(); let n = 0;
    this.skipped = 0;
    await pool(found, 24, async ([path, h]) => {
      const i = await this.item(path, h).catch(() => null);
      if (i) all.set(path, i); else this.skipped++;
      if (++n % 200 === 0) progress(n);
    });
    progress(all.size);
    if (!all.size && !found.length) throw new GoogleError(`No photos or videos were found in "${this.root.name}".`);
    return all;
  }
  async details(keys) { return new Map(); }
  async quota() { return null; }
  async stack() { return []; }

  // ---- pictures ----
  async frame(f, px) {
    const v = document.createElement('video'), u = URL.createObjectURL(f);
    try {
      v.muted = true; v.preload = 'auto'; v.src = u;
      await new Promise((ok, no) => { v.onloadeddata = ok; v.onerror = () => no(new GoogleError('This video could not be read.')); });
      v.currentTime = Math.min(1, v.duration / 2 || 0);
      await new Promise(ok => { v.onseeked = ok; setTimeout(ok, 3000); });
      return await this.shrink(v, v.videoWidth, v.videoHeight, px);
    } finally { URL.revokeObjectURL(u); v.removeAttribute('src'); v.load(); }
  }
  async shrink(src, W, H, px) {
    const k = Math.min(1, px / Math.max(W, H)), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
    let s = src, sw = W, sh = H;
    while (sw > w * 2 && sh > h * 2) { const c = new OffscreenCanvas(sw >> 1, sh >> 1); c.getContext('2d').drawImage(s, 0, 0, sw >> 1, sh >> 1); s = c; sw >>= 1; sh >>= 1; }
    const c = new OffscreenCanvas(w, h), x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(s, 0, 0, w, h);
    return c.convertToBlob({type: 'image/jpeg', quality: 0.86});
  }
  // Small pictures are made once and kept; large ones are the file itself.
  async picture(i, px) {
    const f = await this.file(i.key);
    if (px > 1000 && !i.dur) return f;
    return (await this.small(i, f, false)).blob;
  }
  // The small picture, and with `fingerprint` also what look.js print() gives, decoding the photo only once.
  async fingerprint(i) { return this.small(i, await this.file(i.key), true); }
  async small(i, f, fingerprint) {
    const id = `${this.root.name}/${i.key}|${f.size}|${f.lastModified}`, kept = await kv('thumb', id).catch(() => null);
    if (kept && !fingerprint) return {blob: kept};
    let r;
    if (i.dur) { const blob = kept || await this.frame(f, THUMB); r = {blob, print: fingerprint ? await print(blob) : null}; }
    else r = await work({blob: f, px: THUMB, small: kept, fingerprint});
    if (!kept) kv('thumb', id, r.blob).catch(() => {});
    return r;
  }
  async original(i) { return this.file(i.key); }
  async blob() { throw new GoogleError('Not available for folders.'); }

  async info(key) {
    const f = await this.file(key).catch(() => null), name = key.split('/').pop();
    return {key, dedup: key, name, text: '', t: f?.lastModified || 0, tz: 0, size: f?.size || 0, space: f?.size || 0, albums: [], fav: false, live: false, archived: false, trashed: !f};
  }
  async alive(key) { return this.exists(key); }

  // ---- moving files ----
  async move(from, to) {
    const src = await this.handle(from), [dir, name] = await this.place(to, true);
    if (await this.exists(to)) throw new GoogleError(`"${to}" already exists, so nothing was moved.`);
    if (src.move) { try { await src.move(dir, name); return; } catch (e) { /* not on this kind of disk: copy instead */ } }
    const f = await src.getFile(), out = await dir.getFileHandle(name, {create: true}), w = await out.createWritable();
    await w.write(f); await w.close();
    if ((await out.getFile()).size !== f.size) { await dir.removeEntry(name).catch(() => {}); throw new GoogleError(`Could not copy "${from}". Nothing was moved.`); }
    const [d, n] = await this.place(from); await d.removeEntry(n);
  }
  // A place in the trash that is not taken: photo.jpg, then photo~2.jpg and so on.
  async binPath(path) {
    const dot = path.lastIndexOf('.'), stem = dot > path.lastIndexOf('/') ? path.slice(0, dot) : path, ext = path.slice(stem.length);
    for (let n = 1; ; n++) { const p = `${BIN}/${stem}${n > 1 ? '~' + n : ''}${ext}`; if (!await this.exists(p)) return p; }
  }
  static home(binPath) { return binPath.slice(BIN.length + 1).replace(/~\d+(\.[^./]*)?$/, '$1'); }

  async trash(paths) {
    for (const p of paths) { const b = await this.binPath(p); await this.move(p, b); this.binOf.set(p, b); }
  }
  // Takes paths in the trash, or paths that were just deleted. Whatever is in the way goes to the trash first.
  async restore(paths) {
    for (const p of paths) {
      const from = p.startsWith(BIN + '/') ? p : this.binOf.get(p);
      if (!from || !await this.exists(from)) throw new GoogleError(`"${p}" is no longer in the Aergia trash.`);
      const home = Local.home(from);
      if (await this.exists(home)) await this.trash([home]);
      await this.move(from, home);
    }
  }
  async trashed() {
    let d; try { d = await this.dir([BIN]); } catch (e) { return []; }
    const out = [];
    const walk = async (d, at) => { for await (const [name, h] of d.entries()) { const p = at + '/' + name; if (h.kind === 'directory') await walk(h, p); else if (PICS.test(name) || VIDS.test(name)) { const i = await this.item(p, h, true).catch(() => null); if (i) { i.dedup = p; i.name = Local.home(p).split('/').pop(); out.push(i); } } } };
    await walk(d, BIN);
    return out.sort((a, b) => b.mtime - a.mtime);
  }
  async emptyTrash() { await this.root.removeEntry(BIN, {recursive: true}).catch(e => { if (e.name !== 'NotFoundError') throw e; }); }

  // Puts the smaller copy in place of the original. The original goes to the trash first,
  // and comes straight back if the copy cannot be written.
  // A compressed PNG becomes a JPEG, so its name has to say so. Never the name of a file that is already there.
  async jpegPath(path) {
    if (/\.jpe?g$/i.test(path)) return path;
    const stem = path.replace(/\.[^./]*$/, '');
    for (let n = 1; ; n++) { const p = `${stem}${n > 1 ? ' ' + n : ''}.jpg`; if (!await this.exists(p)) return p; }
  }
  async replace(i, made, say) {
    say('Uploading');
    const kept = await this.binPath(i.key);
    await this.move(i.key, kept);
    this.binOf.set(i.key, kept);
    const to = i.dur ? i.key : await this.jpegPath(i.key);
    try {
      const [dir, name] = await this.place(to), h = await dir.getFileHandle(name, {create: true}), w = await h.createWritable();
      await w.write(made.blob); await w.close();
      say('Checking');
      const f = await h.getFile();
      if (f.size !== made.blob.size) throw new GoogleError('The smaller copy was not written completely.');
      if (!i.dur) { const b = await createImageBitmap(f); const ok = b.width === made.w && b.height === made.h; b.close(); if (!ok) throw new GoogleError('The smaller copy could not be read back.'); }
      say('Finishing');
      return {key: to, dedup: to, name, w: made.w, h: made.h, size: f.size, space: f.size, mtime: f.lastModified};
    } catch (e) {
      const [dir, name] = await this.place(to); await dir.removeEntry(name).catch(() => {});
      await this.move(kept, i.key).catch(() => {});
      throw e instanceof GoogleError ? e : new GoogleError(`Could not save the smaller copy (${e.message}). The original is back in place.`);
    }
  }

  // Decisions live in the folder itself, so they travel with it.
  async note(key, value = null) {
    try {
      let all = {};
      try { all = JSON.parse(await (await this.file(NOTE)).text()) || {}; } catch (e) { /* none yet */ }
      if (value != null) {
        all[key] = value;
        const w = await (await this.root.getFileHandle(NOTE, {create: true})).createWritable();
        await w.write(JSON.stringify(all, null, 1)); await w.close();
      }
      return all[key] ?? null;
    } catch (e) { return null; }
  }
  link() { return null; }
  trashLink() { return null; }
}
