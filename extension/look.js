// Compares pictures. Runs on this computer only. The heavy loops run in the Rust engine
// (engine.wasm) when it is available; the JavaScript here is the fallback and the reference.
import {engine} from './engine.js?v=46051c22';
export const useRust = {on: !!engine};
const canvas = (w, h) => new OffscreenCanvas(w, h).getContext('2d', {willReadFrequently: true});

export async function pixels(blob, w, h) {
  const b = await createImageBitmap(blob), c = canvas(w, h);
  c.imageSmoothingQuality = 'high';
  c.drawImage(b, 0, 0, w, h);
  b.close();
  return c.getImageData(0, 0, w, h).data;
}

const grey = (d, i) => 0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2];

// Raised when print() learns something new, so fingerprints saved earlier are made again.
export const PRINT = 2;
const GRID = 24;

export async function print(blob) {
  const b = await createImageBitmap(blob), k = Math.min(1, 512 / Math.max(b.width, b.height));
  const w = Math.max(1, Math.round(b.width * k)), h = Math.max(1, Math.round(b.height * k));
  // Shrink in steps, so fine detail is averaged and not skipped.
  let src = b, sw = b.width, sh = b.height;
  const down = (tw, th) => {
    while (sw > tw * 2 && sh > th * 2) {
      const c = canvas(sw >> 1, sh >> 1);
      c.drawImage(src, 0, 0, sw >> 1, sh >> 1);
      src = c.canvas; sw >>= 1; sh >>= 1;
    }
    const c = canvas(tw, th);
    c.imageSmoothingQuality = 'high';
    c.drawImage(src, 0, 0, tw, th);
    return c.getImageData(0, 0, tw, th).data;
  };
  const full = down(w, h), small = down(17, 16), tiny = down(4, 4), mini = down(GRID, GRID);
  b.close();
  const hash = new Uint32Array(8);
  for (let y = 0, n = 0; y < 16; y++) for (let x = 0; x < 16; x++, n++)
    if (grey(small, (y * 17 + x + 1) * 4) > grey(small, (y * 17 + x) * 4)) hash[n >> 5] |= 1 << (n & 31);
  const color = [];
  for (let i = 0; i < 64; i++) if (i % 4 !== 3) color.push(tiny[i]);
  const grid = new Uint8Array(GRID * GRID);
  for (let i = 0; i < grid.length; i++) grid[i] = grey(mini, i * 4);
  return {v: PRINT, hash, color, grid, ...stats(full, w, h), detail: detail(full, w, h)};
}

export function stats(full, w, h) {
  if (useRust.on) return engine.stats(full, w, h);
  const g = new Float32Array(w * h);
  let sum = 0, sq = 0;
  for (let i = 0; i < g.length; i++) { g[i] = grey(full, i * 4); sum += g[i]; sq += g[i] * g[i]; }
  const mean = sum / g.length, std = Math.sqrt(Math.max(0, sq / g.length - mean * mean));
  return {mean, std, sharp: w > 60 && h > 60 ? sharpness(g, w, h) : null};
}

// Looks at the sharpest areas, so a crisp face on a soft background is not "blurry".
function sharpness(g, w, h) {
  const out = [], N = 6;
  for (let ty = 0; ty < N; ty++) for (let tx = 0; tx < N; tx++) {
    let s = 0, q = 0, n = 0;
    for (let y = 1 + Math.floor((h - 2) * ty / N); y < 1 + Math.floor((h - 2) * (ty + 1) / N); y++)
      for (let x = 1 + Math.floor((w - 2) * tx / N); x < 1 + Math.floor((w - 2) * (tx + 1) / N); x++) {
        const i = y * w + x, v = g[i - 1] + g[i + 1] + g[i - w] + g[i + w] - 4 * g[i];
        s += v; q += v * v; n++;
      }
    out.push(q / n - (s / n) ** 2);
  }
  return out.sort((a, b) => a - b)[Math.floor((out.length - 1) * 0.92)];
}

// How much of the detail is fine detail. Edges are measured one pixel and four pixels wide, so the
// answer does not depend on contrast. Each tile counts in its weakest direction, which is what camera
// shake wipes out, and the sharpest tiles decide. Sharp photos give about 0.2, blurry ones under 0.05.
// Null when there is nothing to measure.
export function detail(px, w, h) {
  const N = 8, S = 4, W = w - 2 * S, H = h - 2 * S;
  if (W < 60 || H < 60) return null;
  const g = new Float32Array(w * h), found = [];
  for (let i = 0; i < g.length; i++) g[i] = grey(px, i * 4);
  const steps = [1, w, w + 1, w - 1];
  for (let ty = 0; ty < N; ty++) for (let tx = 0; tx < N; tx++) {
    const x0 = S + Math.floor(W * tx / N), x1 = S + Math.floor(W * (tx + 1) / N), y0 = S + Math.floor(H * ty / N), y1 = S + Math.floor(H * (ty + 1) / N);
    let weakest = Infinity, plain = false;
    for (const d of steps) {
      let fine = 0, wide = 0;
      for (let y = y0; y < y1; y++) for (let i = y * w + x0, end = y * w + x1; i < end; i++) {
        const c = 2 * g[i], a = c - g[i - d] - g[i + d], b = c - g[i - S * d] - g[i + S * d];
        fine += a * a; wide += b * b;
      }
      if (wide < 60 * (x1 - x0) * (y1 - y0)) { plain = true; break; } // sky, a wall: says nothing about focus
      weakest = Math.min(weakest, fine / wide);
    }
    if (!plain) found.push(weakest);
  }
  return found.length < 3 ? null : found.sort((a, b) => a - b)[Math.floor((found.length - 1) * 0.9)];
}
// level: what counts as blurry. Photos without enough edges to measure fall back to plain sharpness.
export const SOFT = {clear: 0.05, slight: 0.09};
export const blurry = (i, level = 'clear') => i.detail == null ? i.sharp != null && i.sharp < 60 : i.detail < SOFT[level];

const bits = x => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };
export const apart = (a, b) => { let n = 0; for (let i = 0; i < 8; i++) n += bits(a[i] ^ b[i]); return n; };
const shade = (a, b) => { let n = 0; for (let i = 0; i < 48; i++) n += Math.abs(a[i] - b[i]); return n / 48; };

export const better = (a, b) => (b.fav - a.fav) || (b.w * b.h - a.w * a.h) || ((b.sharp || 0) - (a.sharp || 0)) || (b.size - a.size) || (a.t - b.t);

// Two ways to belong together: the same picture at any time, or the same scene shot within minutes.
export async function groups(items, loose, tick) {
  const same = await alike(items, loose, p => tick?.(p / 2));
  return join(same, await bursts(items, loose, p => tick?.(0.5 + p / 2)));
}
// Puts groups that share a photo together.
function join(a, b) {
  const at = new Map(), out = new Set();
  for (const g of [...a, ...b]) {
    const all = new Set(g);
    for (const o of new Set(g.map(i => at.get(i)).filter(Boolean))) { o.forEach(i => all.add(i)); out.delete(o); }
    all.forEach(i => at.set(i, all)); out.add(all);
  }
  return [...out].map(g => [...g].sort(better));
}

// A 24 x 24 grey picture with slow changes of light taken out, so exposure does not matter.
function edges(grid) {
  const out = new Float32Array(GRID * GRID);
  for (let y = 0; y < GRID; y++) for (let x = 0; x < GRID; x++) {
    let s = 0, n = 0;
    for (let j = Math.max(0, y - 3); j <= Math.min(GRID - 1, y + 3); j++) for (let i = Math.max(0, x - 3); i <= Math.min(GRID - 1, x + 3); i++) { s += grid[j * GRID + i]; n++; }
    out[y * GRID + x] = grid[y * GRID + x] - s / n;
  }
  return out;
}
function overlap(a, b, dx, dy) {
  let ab = 0, aa = 0, bb = 0;
  const x0 = Math.max(0, dx), x1 = GRID + Math.min(0, dx), y1 = GRID + Math.min(0, dy);
  for (let y = Math.max(0, dy); y < y1; y++) for (let i = y * GRID + x0, k = (y - dy) * GRID + x0 - dx, end = y * GRID + x1; i < end; i++, k++) { const p = a[i], q = b[k]; ab += p * q; aa += p * p; bb += q * q; }
  return ab / (Math.sqrt(aa * bb) + 4 * GRID * GRID);
}
// How well two pictures line up when one may be moved a little, as between two shots by hand. 1 is the same.
export function match(a, b) {
  let best = -1, X = 0, Y = 0;
  const look = (x, y) => { const v = overlap(a, b, x, y); if (v > best) { best = v; X = x; Y = y; } };
  for (let y = -4; y <= 4; y += 2) for (let x = -4; x <= 4; x += 2) look(x, y);
  const cx = X, cy = Y;
  for (let y = cy - 1; y <= cy + 1; y++) for (let x = cx - 1; x <= cx + 1; x++) if (x !== cx || y !== cy) look(x, y);
  return best;
}
// The same scene shot several times. Unrelated photos score under 0.5, so the limits stay above that. A photo
// has to match at least half of the latest shots in a group, so groups do not drift from scene to scene.
export async function bursts(items, loose, tick) {
  const list = items.filter(i => i.grid && !i.dur && !i.screen && i.std > 12).sort((a, b) => a.t - b.t);
  const within = loose ? 1800000 : 600000, need = loose ? 0.54 : 0.65, out = [];
  let near = [], last = performance.now();
  for (let n = 0; n < list.length; n++) {
    const a = list[n], e = edges(a.grid);
    let best = null, top = 0;
    near = near.filter(g => a.t - g.at <= within).slice(-16);
    for (const g of near) {
      if (Math.abs(g.ratio / (a.w / a.h) - 1) > 0.03) continue;
      let sum = 0, hits = 0, seen = 0;
      for (let k = g.shots.length - 1; k >= 0; k--) {
        const v = match(g.shots[k], e); sum += v; seen++; if (v >= need) hits++;
        if (v < need - 0.25) break; // nothing like it
      }
      if (hits && hits * 2 >= g.shots.length && sum / seen > top) { top = sum / seen; best = g; }
    }
    if (best) { best.list.push(a); best.shots.push(e); if (best.shots.length > 4) best.shots.shift(); best.at = a.t; near.splice(near.indexOf(best), 1); near.push(best); }
    else { const g = {list: [a], shots: [e], at: a.t, ratio: a.w / a.h}; near.push(g); out.push(g); }
    if (performance.now() - last > 40) { tick?.(n / list.length); await new Promise(r => setTimeout(r)); last = performance.now(); }
  }
  return out.map(g => g.list).filter(g => g.length > 1);
}

// Every photo is compared with the best photo of a group, never through a chain.
async function alike(items, loose, tick) {
  const list = items.filter(i => i.hash && i.std > 12).sort(better);
  if (useRust.on && list.length) {
    const r = engine.grouper(list, loose), out = [];
    try {
      for (let n = 0; n < list.length; n += 4000) { r.step(n, Math.min(list.length, n + 4000)); tick?.(n / list.length); await new Promise(ok => setTimeout(ok)); }
      r.result().forEach((g, n) => (out[g] ??= []).push(list[n]));
    } finally { r.free(); }
    return out.filter(g => g.length > 1);
  }
  return groupsJs(list, loose, tick);
}
export async function groupsJs(list, loose, tick) {
  const out = [];
  let last = performance.now();
  for (let n = 0; n < list.length; n++) {
    const a = list[n], r = a.w / a.h;
    let best = null, near = 999;
    for (const g of out) {
      const b = g[0];
      if (Math.abs(b.w / b.h / r - 1) > 0.03 || !a.dur !== !b.dur || Math.abs(a.dur - b.dur) > 500) continue;
      const d = apart(a.hash, b.hash), burst = Math.abs(a.t - b.t) < 180000;
      const ok = a.screen || b.screen ? d <= 5 && shade(a.color, b.color) <= 14
        : d <= 22 && shade(a.color, b.color) <= 14 || loose && burst && d <= 60 && shade(a.color, b.color) <= 25;
      if (ok && d < near) { near = d; best = g; }
    }
    if (best) best.push(a); else out.push([a]);
    if (performance.now() - last > 40) { tick?.(n / list.length); await new Promise(r => setTimeout(r)); last = performance.now(); }
  }
  return out.filter(g => g.length > 1);
}

// Strict test: one picture saved twice, not two shots. A blink is enough to fail.
export async function samePicture(a, b, meanMax = 5, tileMax = 11) {
  const ia = await createImageBitmap(a), k = 280 / Math.max(ia.width, ia.height), w = Math.round(ia.width * k), h = Math.round(ia.height * k);
  ia.close();
  const [x, y] = await Promise.all([pixels(a, w, h), pixels(b, w, h)]);
  const t = compare(x, y, w, h);
  return t.tiles > 0 && t.mean <= meanMax && t.worst <= tileMax;
}

export function compare(x, y, w, h) {
  if (useRust.on) return engine.tiles(x, y, w, h);
  let total = 0, worst = 0, tiles = 0;
  for (let ty = 0; ty + 14 <= h; ty += 14) for (let tx = 0; tx + 14 <= w; tx += 14) {
    let s = 0;
    for (let j = ty; j < ty + 14; j++) for (let i = tx; i < tx + 14; i++) {
      const p = (j * w + i) * 4;
      s += (Math.abs(x[p] - y[p]) + Math.abs(x[p + 1] - y[p + 1]) + Math.abs(x[p + 2] - y[p + 2])) / 3;
    }
    s /= 196; total += s; tiles++; worst = Math.max(worst, s);
  }
  return {mean: tiles ? total / tiles : 0, worst, tiles};
}

// Predicts the compressed size. Fitted on real photos: 160 for best, 1,232 for small.
export function predict(i, level = 'best') {
  const best = level === 'best';
  if (!i.size || !i.w) return null;
  if (i.dur) {
    const p = best ? i.w * i.h : Math.min(i.w * i.h, 2073600);
    return Math.round(((best ? 10e6 : 5e6) * (p / 2073600) ** 0.75 + 128000) * i.dur / 8000);
  }
  // A HEIC holds about as much as a JPEG of twice its size. A PNG is big however little is in it.
  const px = i.w * i.h, size = /\.hei[cf]$/i.test(i.name) ? i.size * 1.8 : /\.png$/i.test(i.name) ? Math.min(i.size, px * 0.5) : i.size;
  if (best) return Math.round(Math.exp(-1.156 + 0.263 * Math.log(size / px)) * px);
  return Math.round(Math.exp(-1.693 + 0.435 * Math.log(size / px)) * Math.min(px, 16e6));
}
