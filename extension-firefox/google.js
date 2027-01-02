// Talks to Google Photos through the user's own signed-in tab.
// The request formats come from Google Photos Toolkit and upload-gphotos (both MIT).
// Google does not document them, so every answer is checked before it is used.
export const api = globalThis.browser ?? globalThis.chrome;
const HOME = 'https://photos.google.com/';
export const sleep = ms => new Promise(r => setTimeout(r, ms));

export class GoogleError extends Error {}
export class SlowDown extends GoogleError {}
const full = s => s === 429 || s >= 500;
// Google sometimes asks to slow down. This waits, longer each time, and asks again.
export async function patient(work) {
  for (let n = 0; ; n++) try { return await work(); } catch (e) { if (!(e instanceof SlowDown) || n > 4) throw e; await sleep(2000 * 2 ** n); }
}
const changed = what => new GoogleError(`Google Photos answered in a way Aergia does not know (${what}). Nothing was changed.`);

// ---- these functions run inside the Google Photos page ----
async function pageHello() {
  const w = window.WIZ_global_data;
  return w && w.SNlM0e && w.eptZe ? {email: String(w.oPEP7c || ''), path: String(w.eptZe)} : null;
}
async function pageRpc(id, body) {
  const w = window.WIZ_global_data;
  if (!w || !w.SNlM0e) return {error: 'signin'};
  const q = new URLSearchParams({rpcids: id, 'source-path': location.pathname, 'f.sid': w.FdrFJe, bl: w.cfb2h, pageId: 'none', rt: 'c'});
  const form = new URLSearchParams({'f.req': JSON.stringify([[[id, body, null, 'generic']]]), at: w.SNlM0e});
  try {
    const r = await fetch(location.origin + w.eptZe + 'data/batchexecute?' + q, {
      method: 'POST', credentials: 'include', body: form + '&', signal: AbortSignal.timeout(60000),
      headers: {'content-type': 'application/x-www-form-urlencoded;charset=UTF-8'}});
    return {status: r.status, text: await r.text()};
  } catch (e) {
    return {error: String(e && e.message || e)};
  }
}
async function pageUploadStart(name, size, user) {
  const r = await fetch('/_/upload/uploadmedia/interactive' + (user ? '?authuser=' + user : ''), {
    method: 'POST', credentials: 'include', body: '',
    headers: {'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8', 'X-Goog-Upload-Command': 'start',
      'X-Goog-Upload-File-Name': encodeURIComponent(name), 'X-Goog-Upload-Raw-Size': String(size),
      'X-Goog-Upload-Header-Content-Length': String(size), 'X-Goog-Upload-Protocol': 'resumable'}});
  return {status: r.status, url: r.headers.get('x-goog-upload-url')};
}
async function pageUploadPart(url, b64, offset, last, name) {
  const bin = atob(b64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const r = await fetch(url, {method: 'POST', credentials: 'include', body: bytes,
    headers: {'Content-Type': 'application/octet-stream', 'X-Goog-Upload-Command': last ? 'upload, finalize' : 'upload',
      'X-Goog-Upload-File-Name': encodeURIComponent(name), 'X-Goog-Upload-Offset': String(offset)}});
  const out = new Uint8Array(await r.arrayBuffer());
  let s = '';
  for (const b of out) s += String.fromCharCode(b);
  return {status: r.status, state: r.headers.get('x-goog-upload-status'), token: /^[A-Za-z0-9+/=]+$/.test(s) ? s : btoa(s)};
}
async function pageFetch(url, ms, cookies = 'include') {
  const r = await fetch(url, {credentials: cookies, signal: AbortSignal.timeout(ms)});
  if (!r.ok) return r.status;
  const b = await r.blob();
  return await new Promise(ok => { const f = new FileReader(); f.onload = () => ok(f.result); f.readAsDataURL(b); });
}
async function pageNote(key, value, old) {
  try {
    if (value != null) { localStorage.setItem(key, value); localStorage.removeItem(old); }
    let v = localStorage.getItem(key);
    // A note saved before 1.0, under the old name, moves to the new one.
    if (v == null && (v = localStorage.getItem(old)) != null) { localStorage.setItem(key, v); localStorage.removeItem(old); }
    return v;
  } catch (e) { return null; }
}
// -----------------------------------------------------------

const toB64 = blob => new Promise((ok, no) => {
  const f = new FileReader();
  f.onload = () => ok(f.result.slice(f.result.indexOf(',') + 1));
  f.onerror = no;
  f.readAsDataURL(blob);
});

function item(d) {
  const x = d?.at?.(-1);
  return {
    key: d?.[0], thumb: d?.[1]?.[0], w: d?.[1]?.[1], h: d?.[1]?.[2], t: d?.[2], dedup: d?.[3], tz: d?.[4], up: d?.[5],
    archived: !!d?.[13], fav: !!x?.[163238866]?.[0], dur: x?.[76647426]?.[0] || 0, live: !!x?.[146008172],
    stack: typeof x?.[119286562]?.[2] === 'string' ? x[119286562][2] : null,
    owned: Array.isArray(d?.[7]) ? !d[7].some(a => Array.isArray(a) && a.includes(27)) : true,
  };
}
const good = i => typeof i.key === 'string' && typeof i.dedup === 'string' && typeof i.t === 'number' && /^https:\/\//.test(i.thumb || '');

export class Google {
  constructor(tab) { this.tab = tab; }

  async connect() {
    let t = null;
    if (this.tab) t = await api.tabs.get(this.tab).catch(() => null);
    if (!t) {
      const open = await api.tabs.query({url: HOME + '*'});
      t = open.find(x => x.active) || open[0];
    }
    if (!t) {
      const {path} = await api.storage.local.get('path');
      t = await api.tabs.create({url: HOME + (path || ''), active: false});
    }
    this.tab = t.id;
    for (let i = 0; i < 60; i++) {
      const me = await this.run(pageHello).catch(() => null);
      if (me) {
        this.user = (/^\/u\/(\d+)\//.exec(me.path) || [])[1] || '';
        this.email = me.email;
        await api.storage.local.set({path: this.user ? `u/${this.user}/` : ''});
        return me;
      }
      await sleep(500);
    }
    throw new GoogleError('Sign in to Google Photos in the other tab, then try again.');
  }

  async run(func, ...args) {
    const [r] = await api.scripting.executeScript({target: {tabId: this.tab}, world: 'MAIN', func, args});
    if (r?.error) throw new Error(r.error.message || String(r.error));
    return r?.result;
  }

  // Reads are retried. Writes are sent once and checked afterwards.
  async rpc(id, data, write = false) {
    let why = '';
    for (let n = 1; n <= (write ? 1 : 4); n++) {
      let r;
      try {
        r = await this.run(pageRpc, id, JSON.stringify(data));
      } catch (e) {
        if (write) throw new GoogleError('Lost contact with the Google Photos tab.');
        await this.connect();
        continue;
      }
      if (r?.error === 'signin') throw new GoogleError('Sign in to Google Photos again.');
      if (r?.status === 200) {
        const line = r.text.split('\n').find(l => l.includes('"wrb.fr"'));
        let e;
        try { e = JSON.parse(line).find(x => x[0] === 'wrb.fr'); } catch (_) { /* handled below */ }
        if (e?.[2]) return JSON.parse(e[2]);
        const code = Array.isArray(e?.[5]) ? e[5][0] : null;
        if (code) throw new GoogleError(`Google refused this (code ${code}).`);
        if (write && e) return null;
        why = 'empty answer';
      } else why = r?.status ? 'HTTP ' + r.status : r?.error;
      if (r?.status === 429) await sleep(15000 * n);
      else if (n < 4) await sleep(1500 * n);
    }
    if (/HTTP (429|5\d\d)/.test(why)) throw new SlowDown('Google Photos is busy.');
    throw new GoogleError(`Google Photos did not answer (${why}). Try again in a few minutes.`);
  }

  // A small note kept in this browser, next to the Google Photos site data.
  note(key, value = null) { return this.run(pageNote, 'aergia:' + key, value, 'photosweep:' + key).catch(() => null); }

  async quota() {
    const d = await this.rpc('EzwWhf', []);
    return {used: d?.[6]?.[0], total: d?.[6]?.[1], photos: d?.[6]?.[3]};
  }

  async library(progress) {
    const all = new Map();
    let page = null;
    do {
      const d = await this.rpc('lcxiM', [page, null, 500, null, 1, 3]);
      const list = (d?.[0] || []).map(item);
      if (list.some(i => !good(i))) throw changed('library');
      list.forEach(i => all.set(i.key, i));
      const next = d?.[1] || null;
      if (next && next === page) throw changed('paging');
      page = next;
      progress(all.size);
    } while (page);
    return all;
  }

  async details(keys) {
    const out = new Map(), gap = n => Array(n).fill(null);
    for (let i = 0; i < keys.length; i += 500) {
      const ask = keys.slice(i, i + 500).map(k => [k]);
      const d = await this.rpc('EWgK9e', [[[ask], [[...gap(24), [], ...gap(10), []]]]]);
      for (const x of d?.[0]?.[1] || []) {
        const m = x?.[1], s = m?.at?.(-1);
        // Stacked photos carry the name of their stack and how many photos it has.
        const pile = m?.[24], stack = typeof pile?.[0] === 'string' && pile[3] !== 1 ? pile[0] : null;
        out.set(x[0], {stack, name: m?.[3] || '', size: m?.[9] || 0, space: s?.[0] == null ? null : s[0] === 1 ? s[1] ?? m?.[9] : 0});
      }
    }
    return out;
  }

  // The library list holds only the top photo of a stack. This returns all of them.
  async stack(id) {
    const d = await this.rpc('wgZjtc', [id, null, 1, 1]), list = Array.isArray(d?.[2]) ? d[2].map(item) : [];
    if (!list.length || list.some(i => !good(i))) throw changed('stack');
    return list;
  }

  async info(key) {
    const [a, b] = await Promise.all([this.rpc('fDcn4b', [key, 1, null, null, 1]), this.rpc('VrseUb', [key, null, null, null, null])]);
    const e = a?.[0], v = b?.[0];
    if (e?.[0] !== key || v?.[0] !== key || typeof e[11] !== 'string') throw changed('details');
    const x = v.find?.(o => o && typeof o === 'object' && !Array.isArray(o)) || {};
    return {
      key, dedup: e[11], text: e[1] || '', name: e[2] || '', t: e[3], tz: e[4] || 0, size: e[5], w: e[6], h: e[7],
      albums: (e[19] || []).map(l => ({key: l?.[0], title: l?.at?.(-1)?.[72930366]?.[1] || '', shared: !!l?.at?.(-1)?.[72930366]?.[4]})),
      space: e[30]?.[0] == null ? null : e[30][0] === 1 ? e[30][1] : 0, thumb: v[1]?.[0], archived: !!v[13],
      fav: !!x[163238866]?.[0], live: !!x[146008172], trashed: !!x[225032867]?.[0], download: b[1], original: b[7],
    };
  }

  async alive(key) {
    try { return !(await this.info(key)).trashed; } catch (e) { return false; }
  }

  async trashed(pages = 3, want = null) {
    const out = [];
    let page = null;
    for (let n = 0; n < pages; n++) {
      const d = await this.rpc('zy0IHe', [page]);
      const list = (d?.[0] || []).map(item);
      out.push(...list);
      want?.forEach(k => list.some(i => i.dedup === k) && want.delete(k));
      page = d?.[1];
      if (!page || want?.size === 0) break;
    }
    return out;
  }

  // Resolves only after Google lists every item in the trash. `keep` names other photos of
  // the same stacks: if Google takes those along, they are brought straight back.
  async trash(dedups, keep = []) {
    await this.rpc('XwAOJf', [null, 1, dedups, 3], true);
    const want = new Set(dedups);
    for (let n = 0; n < 7 && want.size; n++) {
      await sleep(n < 2 ? 200 : n * 600);
      await this.trashed(6, want);
    }
    if (want.size) throw new GoogleError('Google did not confirm the delete. Press Rescan to see what is really there.');
    if (!keep.length) return;
    const there = new Set((await this.trashed(6)).map(i => i.dedup)), extra = keep.filter(d => there.has(d));
    if (extra.length) await this.restore(extra);
  }

  async restore(dedups) {
    await this.rpc('XwAOJf', [null, 3, dedups, 2], true);
    for (let n = 0; n < 5; n++) {
      await sleep(500 + n * 1000);
      const left = new Set((await this.trashed(6)).map(i => i.dedup));
      if (!dedups.some(d => left.has(d))) return;
    }
    throw new GoogleError('Google did not confirm the restore. Check the trash in Google Photos.');
  }

  // One upload at a time, however many photos are being worked on. The others wait here for their turn.
  upload(...args) {
    const mine = (this.line ??= Promise.resolve()).then(() => this.send(...args));
    this.line = mine.catch(() => {});
    return mine;
  }
  async send(blob, name, taken, progress) {
    progress?.(0);
    const s = await this.run(pageUploadStart, name, blob.size, this.user);
    if (full(s?.status)) throw new SlowDown('Google Photos is busy.');
    if (s?.status !== 200 || !/^https:\/\/([\w-]+\.)*google(apis)?\.com\//.test(s.url || '')) throw new GoogleError('Google did not accept the upload. Nothing was changed.');
    const PART = 8 * 1024 * 1024;
    let r;
    for (let at = 0; at < blob.size; at += PART) {
      const last = at + PART >= blob.size;
      r = await this.run(pageUploadPart, s.url, await toB64(blob.slice(at, at + PART)), at, last, name);
      if (full(r?.status)) throw new SlowDown('Google Photos is busy.');
      if (r?.status !== 200 || r.state !== (last ? 'final' : 'active')) throw new GoogleError('The upload was interrupted. The original is untouched.');
      progress?.(Math.min(1, (at + PART) / blob.size));
    }
    const d = await this.rpc('mdpdU', [[[r.token, name, taken]]], true);
    const key = d?.[0]?.[0]?.[1]?.[0];
    if (typeof key !== 'string') throw changed('upload');
    return key;
  }

  setDate(dedup, t, tz) { return this.rpc('DaSgWe', [[[dedup, Math.floor(t / 1000), Math.floor(tz / 1000)]]], true); }
  setText(dedup, text) { return this.rpc('AQNOFd', [null, text, dedup], true); }
  setFav(dedup) { return this.rpc('Ftfh0', [[[null, dedup]], [1]], true); }
  setArchived(dedup) { return this.rpc('w7TP3c', [[[null, [1], [null, dedup]]], null, 1], true); }
  addToAlbum(key, album) { return this.rpc('E1Cajb', [[key], album], true); }

  async blob(url, ms = 600000) {
    if (!/^https:\/\/[\w.-]+\.(googleusercontent|google|ggpht)\.com\//.test(url || '')) throw changed('picture address');
    // Some browsers only send the sign-in along from the page itself. Remember which way works.
    const host = new URL(url).host, viaPage = (this.viaPage ??= new Set());
    if (!viaPage.has(host)) {
      try {
        const r = await fetch(url, {credentials: 'include', signal: AbortSignal.timeout(ms)});
        if (r.ok) return await r.blob();
        if (r.status === 429 || r.status >= 500) throw new SlowDown('Google Photos is busy.');
      } catch (e) {
        if (e instanceof SlowDown) throw e;
        if (e.name === 'TimeoutError') throw new SlowDown('Google Photos is slow to answer.');
      }
    }
    const d = await this.run(pageFetch, url, ms).catch(() => 0);
    if (typeof d !== 'string') throw d === 404 || d === 403 ? new GoogleError('Could not load this from Google Photos.') : new SlowDown('Google Photos is busy.');
    viaPage.add(host);
    return (await fetch(d)).blob();
  }

  // Downloads the untouched original. Google offers several addresses and not every
  // browser may use each one, so try them all. Only a file of the exact size counts.
  async original(i, o, progress) {
    const host = u => { try { return new URL(u).host; } catch (e) { return ''; } };
    const safe = u => /^https:\/\/[\w.-]+\.(googleusercontent|google|ggpht)\.com\//.test(u || ''), who = this.user ? '?authuser=' + this.user : '';
    const urls = [...new Set([o.download, o.original, ...(i.dur ? [`${i.thumb}=dv${who}`] : [`${i.thumb}=d${who}`, `${i.thumb}=s0-d-I${who}`])])].filter(safe);
    // The way that worked last time goes first, so a blocked address is not tried for every photo.
    const kind = i.dur ? 'video' : 'photo', known = (this.route ??= {})[kind], ways = urls.map((url, n) => ({url, n}));
    if (known) ways.sort((a, b) => (b.n === known.n) - (a.n === known.n));
    const works = (n, page) => { this.route[kind] = {n, page}; };
    const right = b => b && Math.abs(b.size - o.size) <= 16;
    let seen = [];
    for (let round = 0; round < 4; round++) {
      seen = [];
      for (const {url, n} of ways) {
        const note = [];
        const direct = !(round === 0 && known?.n === n && known.page && o.size < 60e6); // only the page itself could load it last time
        if (direct) for (const cookies of ['include', 'omit']) {
          try {
            const r = await fetch(url, {credentials: cookies, signal: AbortSignal.timeout(900000)});
            if (!r.ok) { note.push(r.status); continue; }
            const parts = [], reader = r.body.getReader();
            let got = 0;
            for (;;) { const {done, value} = await reader.read(); if (done) break; parts.push(value); got += value.length; progress?.(Math.min(1, got / o.size)); }
            const b = new Blob(parts);
            if (right(b)) { works(n, false); return new Blob([await b.arrayBuffer()]); }
            note.push(`${b.size} of ${o.size} bytes`);
            break;
          } catch (e) { note.push(e.name === 'TypeError' ? 'blocked' : e.name); }
        }
        if (o.size < 60e6) for (const cookies of ['include', 'omit']) {
          const d = await this.run(pageFetch, url, 300000, cookies).catch(() => 'blocked');
          if (typeof d === 'string' && d.startsWith('data:')) { const b = await (await fetch(d)).blob(); if (right(b)) { works(n, true); return b; } note.push(`page ${b.size} bytes`); break; }
          note.push('page ' + d);
        }
        seen.push(`${host(url)}: ${note.join(', ')}`);
      }
      if (known?.page && round === 0) continue; // try every way before giving up
      if (!/429|50\d/.test(seen.join())) break;
      if (round < 3) await sleep(8000 * 2 ** round);
    }
    if (/429|50\d/.test(seen.join())) throw new SlowDown('Google Photos is busy.');
    throw new GoogleError(`The original could not be downloaded, so nothing was changed. Details: ${seen.join('; ') || 'no address given'}`);
  }

  picture(i, px) { return this.blob(`${i.thumb}=w${px}-h${px}-k-no${this.user ? '?authuser=' + this.user : ''}`, px > 1000 ? 60000 : 20000); }
  link(key) { return HOME + (this.user ? `u/${this.user}/` : '') + 'photo/' + key; }
  trashLink() { return HOME + (this.user ? `u/${this.user}/` : '') + 'trash'; }
}
