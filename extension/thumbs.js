// A worker: turns one photo into a small picture and its fingerprint, off the main thread.
// Several run at once, one per spare processor core (see local.js).
// look.js waits for the Rust engine to load. The handler below has to exist before that
// wait, or messages that arrive early are lost, so look.js is loaded on the side.
const look = import('./look.js?v=8864ec1d');

async function shrink(src, W, H, px) {
  const k = Math.min(1, px / Math.max(W, H)), w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  let s = src, sw = W, sh = H;
  while (sw > w * 2 && sh > h * 2) { const c = new OffscreenCanvas(sw >> 1, sh >> 1); c.getContext('2d').drawImage(s, 0, 0, sw >> 1, sh >> 1); s = c; sw >>= 1; sh >>= 1; }
  const c = new OffscreenCanvas(w, h), x = c.getContext('2d');
  x.imageSmoothingQuality = 'high'; x.drawImage(s, 0, 0, w, h);
  return c.convertToBlob({type: 'image/jpeg', quality: 0.86});
}

onmessage = async ({data: {id, blob, px, small, fingerprint}}) => {
  try {
    let out = small;
    if (!out) { const b = await createImageBitmap(blob); try { out = await shrink(b, b.width, b.height, px); } finally { b.close(); } }
    postMessage({id, blob: out, print: fingerprint ? await (await look).print(out) : null});
  } catch (e) { postMessage({id, error: String(e?.message || e)}); }
};
