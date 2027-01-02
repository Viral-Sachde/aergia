// The Rust engine (engine/, compiled to engine.wasm). If WebAssembly is not allowed here,
// `engine` is null and look.js does the same work in JavaScript.
let E = null;
try {
  const bytes = await (await fetch(new URL('./engine.wasm?v=98bc8ae8', import.meta.url))).arrayBuffer();
  E = (await WebAssembly.instantiate(bytes, {})).instance.exports;
} catch (e) { console.warn('Aergia: Rust engine not loaded, using JavaScript.', e); }

// Copies typed arrays into the engine, runs `fn` with their addresses, and frees them.
function call(inputs, outLen, fn) {
  const ptrs = inputs.map(a => { const p = E.alloc(a.byteLength); new Uint8Array(E.memory.buffer, p, a.byteLength).set(new Uint8Array(a.buffer, a.byteOffset, a.byteLength)); return p; });
  const out = E.alloc(outLen * 8);
  try { fn(...ptrs, out); return Array.from(new Float64Array(E.memory.buffer, out, outLen)); } finally { inputs.forEach((a, i) => E.dealloc(ptrs[i], a.byteLength)); E.dealloc(out, outLen * 8); }
}

export const engine = E && {
  // RGBA -> {mean, std, sharp}
  stats(px, w, h) { const [mean, std, sharp] = call([px], 3, (p, o) => E.stats_rgba(p, w, h, o)); return {mean, std, sharp: Number.isNaN(sharp) ? null : sharp}; },
  // Two RGBA pictures of the same size -> {mean, worst, tiles}
  tiles(a, b, w, h) { const [mean, worst, tiles] = call([a, b], 3, (p, q, o) => E.tiles_rgba(p, q, w, h, o)); return {mean, worst, tiles}; },
  // First bytes of a file -> {kind, w, h, orientation, taken}
  header(bytes) { const [kind, w, h, orientation, taken] = call([bytes], 5, (p, o) => E.header_bytes(p, bytes.byteLength, o)); return {kind, w, h, orientation, taken}; },
  // Grouping, in steps so the page stays responsive. Photos must come best first.
  grouper(list, loose) {
    const n = list.length, hashes = new Uint32Array(n * 8), colors = new Uint8Array(n * 48), meta = new Float64Array(n * 4);
    list.forEach((i, k) => { hashes.set(i.hash, k * 8); colors.set(i.color, k * 48); meta.set([i.w / i.h, i.dur || 0, i.t, i.screen ? 1 : 0], k * 4); });
    const size = [hashes.byteLength, colors.byteLength, meta.byteLength, n * 4 || 4, 4, n * 4 || 4];
    const [ph, pc, pm, pl, pn, pg] = size.map(s => E.alloc(s));
    new Uint32Array(E.memory.buffer, ph, n * 8).set(hashes); new Uint8Array(E.memory.buffer, pc, n * 48).set(colors); new Float64Array(E.memory.buffer, pm, n * 4).set(meta);
    new Uint32Array(E.memory.buffer, pn, 1)[0] = 0;
    return {
      step(from, to) { E.group_rgba(n, ph, pc, pm, from, to, loose ? 1 : 0, pl, pn, pg); },
      result() { return Int32Array.from(new Int32Array(E.memory.buffer, pg, n)); },
      free() { [ph, pc, pm, pl, pn, pg].forEach((p, k) => E.dealloc(p, size[k])); },
    };
  },
};
