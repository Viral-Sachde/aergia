// Compares pictures. Runs on this computer only. The heavy loops run in the Rust engine
// (engine.wasm) when it is available; the JavaScript here is the fallback and the reference.
import {engine} from './engine.js';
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
  const full = down(w, h), small = down(17, 16), tiny = down(4, 4);
  b.close();
  const hash = new Uint32Array(8);
  for (let y = 0, n = 0; y < 16; y++) for (let x = 0; x < 16; x++, n++)
    if (grey(small, (y * 17 + x + 1) * 4) > grey(small, (y * 17 + x) * 4)) hash[n >> 5] |= 1 << (n & 31);
  const color = [];
  for (let i = 0; i < 64; i++) if (i % 4 !== 3) color.push(tiny[i]);
  return {hash, color, ...stats(full, w, h)};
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

const bits = x => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return Math.imul((x + (x >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24; };
const apart = (a, b) => { let n = 0; for (let i = 0; i < 8; i++) n += bits(a[i] ^ b[i]); return n; };
const shade = (a, b) => { let n = 0; for (let i = 0; i < 48; i++) n += Math.abs(a[i] - b[i]); return n / 48; };

export const better = (a, b) => (b.fav - a.fav) || (b.w * b.h - a.w * a.h) || ((b.sharp || 0) - (a.sharp || 0)) || (b.size - a.size) || (a.t - b.t);

// Every photo is compared with the best photo of a group, never through a chain.
export async function groups(items, loose, tick) {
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
  const px = i.w * i.h;
  if (best) return Math.round(Math.exp(-1.156 + 0.263 * Math.log(i.size / px)) * px);
  return Math.round(Math.exp(-1.693 + 0.435 * Math.log(i.size / px)) * Math.min(px, 16e6));
}
