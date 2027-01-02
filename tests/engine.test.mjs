// The Rust engine must give the same answers as the JavaScript it replaces, and be faster.
// Usage: node tests/engine.test.mjs        (no browser needed)
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
// engine.js loads engine.wasm with fetch(); in Node, serve it from disk.
const realFetch = globalThis.fetch;
globalThis.fetch = async u => String(u).startsWith('file:') ? new Response(fs.readFileSync(new URL(u))) : realFetch(u);
const {engine} = await import(ROOT + '/src/engine.js');
const look = await import(ROOT + '/src/look.js');

let failed = 0;
const ok = (m, v) => { console.log(v ? 'PASS' : 'FAIL', m); failed += !v; };
const both = f => { look.useRust.on = false; const js = f(); look.useRust.on = true; const rs = f(); return [js, rs]; };
let seed = 1;
const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

ok('engine loaded', !!engine);

// Pictures with smooth areas, edges and noise.
function picture(w, h, soft) {
  const px = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const p = (y * w + x) * 4, v = 128 + 80 * Math.sin(x / (soft ? 40 : 6)) * Math.cos(y / (soft ? 50 : 9)) + (soft ? 0 : (rnd() - .5) * 40);
    px[p] = v; px[p + 1] = v * .8 + 20; px[p + 2] = 255 - v; px[p + 3] = 255;
  }
  return px;
}
for (const [w, h, soft] of [[512, 384, false], [384, 512, true], [61, 61, false], [40, 300, false]]) {
  const px = picture(w, h, soft), [js, rs] = both(() => look.stats(px, w, h));
  const close = (a, b) => a === b || Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a));
  ok(`stats ${w}x${h}: ${JSON.stringify(rs)}`, close(js.mean, rs.mean) && close(js.std, rs.std) && (js.sharp === null ? rs.sharp === null : close(js.sharp, rs.sharp)));
}
{
  const a = picture(280, 187, false), b = a.slice();
  for (let i = 0; i < 4000; i += 4) b[i] = 255 - b[i];
  const [js, rs] = both(() => look.compare(a, b, 280, 187));
  ok(`same-picture tiles: ${JSON.stringify(rs)}`, Math.abs(js.mean - rs.mean) < 1e-9 && Math.abs(js.worst - rs.worst) < 1e-9 && js.tiles === rs.tiles);
}

// Blur: fine detail against coarse detail, whatever the contrast.
{
  const W = 512, H = 384, base = new Float32Array(W * H);
  for (let n = 0; n < 500; n++) { const x0 = rnd() * W | 0, y0 = rnd() * H | 0, s = 8 + rnd() * 60 | 0, v = rnd() * 255; for (let y = y0; y < Math.min(H, y0 + s); y++) for (let x = x0; x < Math.min(W, x0 + s); x++) base[y * W + x] = v; }
  const smear = (a, r, across, down) => { let o = a; for (const d of [across && 1, down && W].filter(Boolean)) { const q = new Float32Array(o.length); for (let i = 0; i < q.length; i++) { let s = 0; for (let k = -r; k <= r; k++) s += o[Math.min(q.length - 1, Math.max(0, i + k * d))]; q[i] = s / (2 * r + 1); } o = q; } return o; };
  const rgba = (a, k = 1) => { const p = new Uint8ClampedArray(a.length * 4); a.forEach((v, i) => { p[i * 4] = p[i * 4 + 1] = p[i * 4 + 2] = 128 + (v - 128) * k; p[i * 4 + 3] = 255; }); return p; };
  const d = (a, k) => look.detail(rgba(a, k), W, H), sharp = d(base), pale = d(base, .4), soft = d(smear(smear(base, 2, 1, 1), 2, 1, 1)), shaken = d(smear(smear(base, 3, 1, 0), 3, 1, 0));
  ok(`detail: sharp ${sharp.toFixed(3)}, low contrast ${pale.toFixed(3)}, out of focus ${soft.toFixed(3)}, shaken sideways ${shaken.toFixed(3)}`, sharp > .1 && pale > .1 && soft < look.SOFT.clear && shaken < look.SOFT.clear);
  ok('a plain picture has no detail to measure', look.detail(rgba(new Float32Array(W * H).fill(90)), W, H) === null);
}
// Bursts: the same scene moved a little within minutes, and never by time alone.
{
  const scene = () => { const a = new Float32Array(40 * 40); for (let n = 0; n < 40; n++) { const x0 = rnd() * 36 | 0, y0 = rnd() * 36 | 0, s = 3 + rnd() * 8 | 0, v = rnd() * 255; for (let y = y0; y < Math.min(40, y0 + s); y++) for (let x = x0; x < Math.min(40, x0 + s); x++) a[y * 40 + x] = v; } return a; };
  const cut = (a, dx, dy, k = 1) => Uint8Array.from({length: 576}, (_, i) => a[(dy + (i / 24 | 0)) * 40 + dx + i % 24] * k);
  const A = scene(), B = scene(), shot = (key, grid, t, more) => ({key, grid, t, w: 4000, h: 3000, dur: 0, std: 40, size: 1, fav: false, ...more});
  const list = [shot('a1', cut(A, 5, 5), 0), shot('b1', cut(B, 5, 5), 1000), shot('a2', cut(A, 8, 6), 2000), shot('a3', cut(A, 5, 7, .6), 3000), shot('late', cut(A, 5, 5), 9e6), shot('screen', cut(A, 5, 5), 3500, {screen: true})];
  const g = (await look.bursts(list, false)).map(x => x.map(i => i.key).join()); ok('bursts: moved and darker shots join, other scenes, later shots and screenshots do not: ' + g.join(' | '), g.join('|') === 'a1,a2,a3');
}

// A library: clusters of near-identical photos, bursts, screenshots, videos and singles.
function library(n) {
  const out = [];
  for (let k = 0; out.length < n; k++) {
    const base = Uint32Array.from({length: 8}, () => rnd() * 2 ** 32), color = Array.from({length: 48}, () => Math.floor(rnd() * 256));
    const ratio = [[4000, 3000], [3000, 4000], [1080, 2340], [1920, 1080]][k % 4], size = 1 + Math.floor(rnd() * 4), t = 1.6e12 + k * 3.6e6;
    for (let j = 0; j < size && out.length < n; j++) {
      const hash = base.slice(); for (let f = Math.floor(rnd() * (j ? 50 : 0)); f > 0; f--) hash[Math.floor(rnd() * 8)] ^= 1 << Math.floor(rnd() * 32);
      out.push({key: `k${out.length}`, hash, color: color.map(c => Math.max(0, Math.min(255, c + Math.round((rnd() - .5) * 30)))), w: ratio[0], h: ratio[1], t: t + j * 20000,
        dur: k % 9 === 0 ? 5000 + j * 100 : 0, screen: k % 4 === 2, fav: false, sharp: rnd() * 100, size: 1e6 + rnd() * 1e6, std: 20 + rnd() * 30});
    }
  }
  return out;
}
const shape = g => JSON.stringify(g.map(x => x.map(i => i.key)));
for (const loose of [false, true]) {
  const lib = library(3000), sorted = lib.filter(i => i.hash && i.std > 12).sort(look.better);
  look.useRust.on = true; const rs = await look.groups(lib, loose);
  const js = await look.groupsJs(sorted, loose);
  ok(`grouping matches JavaScript (${loose ? 'loose' : 'close'}): ${rs.length} groups of ${lib.length}`, shape(rs) === shape(js) && rs.length > 100);
}

// Speed: the same 20,000-photo library both ways.
const big = library(20000), sorted = big.filter(i => i.std > 12).sort(look.better);
let t = performance.now(); await look.groupsJs(sorted, true); const tjs = performance.now() - t;
look.useRust.on = true; t = performance.now(); await look.groups(big, true); const trs = performance.now() - t;
console.log(`      grouping 20,000 photos: JavaScript ${tjs.toFixed(0)} ms, Rust ${trs.toFixed(0)} ms (${(tjs / trs).toFixed(1)}x)`);
const px = picture(512, 384, false);
t = performance.now(); look.useRust.on = false; for (let k = 0; k < 200; k++) look.stats(px, 512, 384); const sjs = performance.now() - t;
t = performance.now(); look.useRust.on = true; for (let k = 0; k < 200; k++) look.stats(px, 512, 384); const srs = performance.now() - t;
console.log(`      sharpness of 200 pictures: JavaScript ${sjs.toFixed(0)} ms, Rust ${srs.toFixed(0)} ms (${(sjs / srs).toFixed(1)}x)`);
ok('Rust groups faster than JavaScript', trs < tjs);

// File headers, against real files made by Pillow.
const D = fs.mkdtempSync(path.join(process.env.TMPDIR || '/tmp', 'aergia-h-'));
const { execFileSync } = await import('node:child_process');
execFileSync(ROOT + '/.venv/bin/python', ['-I', '-c', `
import sys
from PIL import Image
d = sys.argv[1]
e = Image.Exif(); e[274] = 6; e[0x8769] = {36867: "2021:03:04 05:06:07"}
Image.new("RGB", (640, 480), "red").save(d + "/a.jpg", exif=e.tobytes())
Image.new("RGB", (300, 200)).save(d + "/b.png"); Image.new("RGB", (123, 45)).save(d + "/c.gif")
Image.new("RGB", (1920, 1080)).save(d + "/d.webp"); Image.new("RGB", (77, 66)).save(d + "/e.bmp")
Image.new("RGB", (1000, 700)).save(d + "/f.jpg", progressive=True)
`, D]);
const H = f => engine.header(new Uint8Array(fs.readFileSync(path.join(D, f))));
const want = {'a.jpg': [480, 640, Date.UTC(2021, 2, 4, 5, 6, 7)], 'b.png': [300, 200, 0], 'c.gif': [123, 45, 0], 'd.webp': [1920, 1080, 0], 'e.bmp': [77, 66, 0], 'f.jpg': [1000, 700, 0]};
for (const [f, [w, h, taken]] of Object.entries(want)) { const r = H(f); ok(`header ${f}: ${r.w}x${r.h}${r.taken ? ' ' + new Date(r.taken).toISOString() : ''}`, r.w === w && r.h === h && r.taken === taken); }
fs.rmSync(D, {recursive: true, force: true});

console.log(failed ? failed + ' FAILED' : 'ALL PASSED');
process.exit(failed ? 1 : 0);
