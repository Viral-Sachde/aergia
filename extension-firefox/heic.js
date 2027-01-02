// Opens one HEIC photo (the iPhone format), which browsers cannot do. Runs as a worker, see openHeic in shrink.js.
// Answers with the upright pixels as stored, the colour profile, and the camera, date and location block.
import libheif from './vendor/libheif.min.mjs';

const RGB = 1, RGBA = 11, INTERLEAVED = 10, SRGB = [1, 2]; // from heif.h. 1 and 2: ordinary colours, or not stated

export function read(bytes) {
  const l = libheif(), u32 = p => l.HEAPU32[p >> 2], err = l._malloc(64), out = l._malloc(16);
  const check = what => { if (u32(err)) throw new Error(`${what} (${u32(err)}.${u32(err + 4)})`); };
  const copy = (p, n) => l.HEAPU8.slice(p, p + n);
  const src = l._malloc(bytes.length); l.HEAPU8.set(bytes, src);
  const ctx = l._heif_context_alloc();
  l._heif_context_read_from_memory(err, ctx, src, bytes.length, 0); check('This HEIC photo could not be opened');
  l._free(src);
  l._heif_context_get_primary_image_handle(err, ctx, out); check('This HEIC photo has no main picture');
  const main = u32(out), r = {icc: null, exif: null, clear: !!l._heif_image_handle_has_alpha_channel(main), odd: false};
  const n = l._heif_image_handle_get_raw_color_profile_size(main);
  if (n) { const p = l._malloc(n); l._heif_image_handle_get_raw_color_profile(err, main, p); check('The colours could not be read'); r.icc = copy(p, n); l._free(p); }
  else {
    l._heif_image_handle_get_nclx_color_profile(err, main, out);
    if (!u32(err) && u32(out)) r.odd = !SRGB.includes(u32(u32(out) + 4)); // its second field: which colours are meant
  }
  const kind = l._malloc(5); l.HEAPU8.set([69, 120, 105, 102, 0], kind); // "Exif"
  if (l._heif_image_handle_get_number_of_metadata_blocks(main, kind) > 0) {
    l._heif_image_handle_get_list_of_metadata_block_IDs(main, kind, out, 1);
    const id = u32(out), size = l._heif_image_handle_get_metadata_size(main, id), p = l._malloc(size);
    l._heif_image_handle_get_metadata(err, main, id, p); check('The camera data could not be read');
    const all = copy(p, size), skip = 4 + new DataView(all.buffer).getUint32(0); // starts with how far away the data is
    if (skip < size) r.exif = all.slice(skip);
  }
  l._heif_decode_image(err, main, out, RGB, RGBA, 0); check('This HEIC photo could not be read');
  const image = u32(out); r.w = l._heif_image_get_width(image, INTERLEAVED); r.h = l._heif_image_get_height(image, INTERLEAVED);
  const from = l._heif_image_get_plane_readonly(image, INTERLEAVED, out), row = u32(out), wide = r.w * 4;
  r.data = new Uint8ClampedArray(wide * r.h);
  for (let y = 0; y < r.h; y++) r.data.set(l.HEAPU8.subarray(from + y * row, from + y * row + wide), y * wide);
  return r;
}

if (typeof WorkerGlobalScope !== 'undefined' && globalThis instanceof WorkerGlobalScope) onmessage = e => {
  try { const r = read(e.data); postMessage(r, [r.data.buffer]); } catch (x) { postMessage({error: x.message || String(x)}); }
};
