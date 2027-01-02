// Makes a smaller copy on this computer and checks it.
import {samePicture} from './look.js?v=46051c22';
import {Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat, ALL_FORMATS} from './vendor/mediabunny.min.mjs';

export class Skip extends Error {}
// best: every pixel kept, fine detail kept. small: what used to be the only setting.
export const LEVELS = {best: {jpeg: 0.92, pixels: Infinity, side: Infinity, rate: 10e6}, small: {jpeg: 0.82, pixels: 16e6, side: 1080, rate: 5e6}};

// The rotation is reset because the new pixels are already upright.
function upright(out) {
  const o = new DataView(out.buffer), t = 10, le = o.getUint16(t) === 0x4949, ifd = t + o.getUint32(t + 4, le);
  if (ifd + 2 <= out.length) for (let k = 0, c = o.getUint16(ifd, le); k < c; k++) {
    const e = ifd + 2 + k * 12;
    if (e + 12 <= out.length && o.getUint16(e, le) === 0x0112) o.setUint16(e + 8, 1, le);
  }
  return out;
}
// One labelled block of a JPEG.
function block(mark, label, data) {
  const out = new Uint8Array(4 + label.length + data.length), v = new DataView(out.buffer);
  v.setUint16(0, mark); v.setUint16(2, out.length - 2);
  for (let k = 0; k < label.length; k++) out[4 + k] = label.charCodeAt(k);
  out.set(data, 4 + label.length); return out;
}
// Camera data and colours that came out of a HEIC or PNG, packed the way a JPEG wants them.
function camera(tiff) {
  if (!tiff || tiff.length < 14) return null;
  if (tiff.length > 65000) throw new Skip('Its camera data is too big for a JPEG, so it was left as it is.');
  return upright(block(0xffe1, 'Exif\0\0', tiff));
}
function profile(icc) {
  const out = [], of = Math.ceil((icc?.length || 0) / 65000);
  for (let n = 0; n < of; n++) out.push(block(0xffe2, `ICC_PROFILE\0${String.fromCharCode(n + 1, of)}`, icc.subarray(n * 65000, (n + 1) * 65000)));
  return out;
}
// Just the date, for a picture in a folder that had it only as its file date.
function dated(ms) {
  const d = new Date(ms), p = n => String(n).padStart(2, '0'), v = new DataView(new ArrayBuffer(64)), out = new Uint8Array(v.buffer);
  const field = (at, tag, type, n, value) => { v.setUint16(at, tag); v.setUint16(at + 2, type); v.setUint32(at + 4, n); v.setUint32(at + 8, value); };
  v.setUint32(0, 0x4d4d002a); v.setUint32(4, 8); v.setUint16(8, 1); field(10, 0x8769, 4, 1, 26);
  v.setUint16(26, 1); field(28, 0x9003, 2, 20, 44);
  [...`${d.getFullYear()}:${p(d.getMonth() + 1)}:${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`].forEach((c, k) => { out[44 + k] = c.charCodeAt(0); });
  return out;
}

const SEE = 'Part of this picture is see-through, and a JPEG cannot keep that. It was left as it is.', HDR = 'This is an HDR photo. Compressing would lose the HDR part.';
const same = (b, at, text) => [...text].every((c, k) => b[at + k] === c.charCodeAt(0));
export const typeOf = b => b[0] === 0xff && b[1] === 0xd8 ? 'image/jpeg' : same(b, 1, 'PNG\r\n') ? 'image/png' : same(b, 4, 'ftyp') && /^(hei[cxms]|mif1|msf1)/.test(String.fromCharCode(...b.subarray(8, 12))) ? 'image/heic' : '';

function still(bytes) {
  const text = new TextDecoder('latin1').decode(bytes.subarray(0, 300000));
  if (/MotionPhoto="1"|MicroVideo="1"|MotionPhoto>1/.test(text)) throw new Skip('This is a motion photo. Compressing would lose the moving part.');
  return text;
}

async function openPng(blob, bytes) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); let icc = null, tiff = null, holes = [4, 6].includes(bytes[25]);
  for (let i = 8; i + 12 <= bytes.length;) {
    const n = v.getUint32(i), is = t => same(bytes, i + 4, t), data = () => bytes.slice(i + 8, i + 8 + n);
    if (is('acTL')) throw new Skip('This picture moves. Compressing would keep only the first frame.');
    if (is('cICP') && [16, 18].includes(bytes[i + 9])) throw new Skip(HDR);
    if (is('tRNS')) holes = true;
    if (is('eXIf')) tiff = data();
    if (is('iCCP')) { const d = data(), z = d.indexOf(0) + 2; icc = new Uint8Array(await new Response(new Blob([d.subarray(z)]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer().catch(() => new ArrayBuffer(0))); }
    i += 12 + n;
  }
  if (icc && !same(icc, 16, 'RGB ')) icc = null; // a grey profile does not fit a colour picture: the browser converts it
  const b = await createImageBitmap(blob, icc ? {colorSpaceConversion: 'none'} : {});
  if (holes) { // may be see-through: look
    const c = new OffscreenCanvas(b.width, Math.min(512, b.height)), x = c.getContext('2d', {willReadFrequently: true});
    for (let y = 0; y < b.height; y += c.height) {
      x.clearRect(0, 0, c.width, c.height); x.drawImage(b, 0, -y);
      const d = x.getImageData(0, 0, c.width, Math.min(c.height, b.height - y)).data;
      for (let k = 3; k < d.length; k += 4) if (d[k] !== 255) { b.close(); throw new Skip(SEE); }
    }
  }
  return {b, exif: camera(tiff), icc: profile(icc), like: blob};
}

// One at a time, each in a worker that is closed afterwards, so the memory it needed is given back.
let busy = Promise.resolve();
function openHeic(bytes) {
  still(bytes);
  const run = busy.then(() => new Promise((ok, no) => {
    const w = new Worker(new URL('./heic.js?v=46051c22', import.meta.url), {type: 'module'}), end = f => x => { clearTimeout(late); w.terminate(); f(x); };
    const late = setTimeout(() => end(no)(new Error('Reading this HEIC photo took too long.')), 120000);
    w.onmessage = e => e.data.error ? end(no)(new Skip(e.data.error + '.')) : end(ok)(e.data);
    w.onerror = e => end(no)(new Error(`HEIC photos cannot be read here (${e.message || 'the reader did not start'}).`));
    w.postMessage(bytes);
  }));
  busy = run.catch(() => {});
  return run.then(async r => {
    if (r.clear) throw new Skip(SEE);
    if (r.odd || r.icc && !same(r.icc, 16, 'RGB ')) throw new Skip('This photo uses unusual colours that could come out wrong, so it was left as it is.');
    const b = await createImageBitmap(new ImageData(r.data, r.w, r.h)), exif = camera(r.exif), icc = profile(r.icc);
    const c = new OffscreenCanvas(b.width, b.height); c.getContext('2d').drawImage(b, 0, 0);
    return {b, exif, icc, like: null, shown: await dress(await c.convertToBlob({type: 'image/jpeg', quality: 0.95}), icc)};
  });
}

async function openJpeg(blob, bytes) {
  const text = still(bytes);
  if (/hdrgm:|ts:21496/.test(text)) throw new Skip(HDR);
  // With a profile, the colour numbers are kept as they are and the profile is carried over.
  const exif = exifOf(bytes), icc = colours(bytes), b = await createImageBitmap(blob, {imageOrientation: 'from-image', ...(icc.length ? {colorSpaceConversion: 'none'} : {})});
  return {b, exif, icc, like: blob};
}

// Puts the camera data and colours into a fresh JPEG.
async function dress(out, extra) {
  if (!extra.length) return out;
  // One continuous block: Firefox cannot decode a picture blob joined from pieces.
  const plain = new Uint8Array(await out.arrayBuffer()), all = new Uint8Array(plain.length + extra.reduce((n, p) => n + p.length, 0));
  all.set(plain.subarray(0, 2));
  let at = 2;
  for (const p of extra) { all.set(p, at); at += p.length; }
  all.set(plain.subarray(2), at);
  return new Blob([all], {type: 'image/jpeg'});
}

// Camera, date and location live in this block.
function exifOf(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint16(0) !== 0xffd8) return null;
  for (let i = 2; i + 4 < b.length;) {
    const m = v.getUint16(i), n = v.getUint16(i + 2);
    if ((m & 0xff00) !== 0xff00 || m === 0xffda) return null;
    if (m === 0xffe1 && v.getUint32(i + 4) === 0x45786966 && i + 2 + n <= b.length) {
      return upright(b.slice(i, i + 2 + n));
    }
    i += 2 + n;
  }
  return null;
}

// The colour profile. Without it, wide-colour photos would look washed out.
function colours(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength), out = [];
  for (let i = 2; i + 4 < b.length;) {
    const m = v.getUint16(i), n = v.getUint16(i + 2);
    if ((m & 0xff00) !== 0xff00 || m === 0xffda) break;
    if (m === 0xffe2 && String.fromCharCode(...b.subarray(i + 4, i + 15)) === 'ICC_PROFILE') out.push(b.slice(i, i + 2 + n));
    i += 2 + n;
  }
  return out;
}

// 'fit:3' means: as good as it can be while staying just under 3 MB.
export const target = level => level.startsWith('fit:') ? Math.floor(Number(level.slice(4)) * 1048576 * 0.97) : 0;

// date: written into the copy when the original has none inside. shown: for an original the browser cannot show.
export async function photo(blob, level = 'best', date = 0) {
  const aim = target(level), L = LEVELS[aim ? 'best' : level];
  const bytes = new Uint8Array(await blob.arrayBuffer()), type = typeOf(bytes);
  if (!type) throw new Skip('Only JPEG, PNG and HEIC photos are compressed. This one is in another format.');
  const o = await (type === 'image/heic' ? openHeic(bytes) : type === 'image/png' ? openPng(blob, bytes) : openJpeg(blob, bytes)), b = o.b;
  const extra = [o.exif || (date && type !== 'image/jpeg' ? camera(dated(date)) : null), ...o.icc].filter(Boolean), room = extra.reduce((n, p) => n + p.length, 0);
  let w, h, c, out;
  const paint = k => {
    w = Math.floor(b.width * k); h = Math.floor(b.height * k);
    c = new OffscreenCanvas(w, h); const x = c.getContext('2d');
    x.imageSmoothingQuality = 'high'; x.drawImage(b, 0, 0, w, h);
  };
  const press = quality => c.convertToBlob({type: 'image/jpeg', quality});
  try {
    let k = Math.min(1, Math.sqrt(L.pixels / (b.width * b.height)));
    paint(k);
    if (!aim) out = await press(L.jpeg);
    else {
      // Every pixel is kept when 80% quality fits. Otherwise fewer pixels look better than a rougher picture.
      const most = aim - room; let low = 0.8, high = 0.98;
      out = await press(low);
      for (let n = 0; out.size > most && n < 4; n++) {
        k *= Math.sqrt(most / out.size) * 0.98;
        if (!(k * k * b.width * b.height >= 1e6)) break;
        paint(k); out = await press(low);
      }
      if (out.size > most) throw Object.assign(new Skip('It cannot get that small and still look good, so it was left as it is.'), {small: true});
      // Then the highest quality that still fits.
      for (let n = 0; n < 6 && out.size < most * 0.97; n++) {
        const q = (low + high) / 2, next = await press(q);
        if (next.size <= most) { low = q; out = next; } else high = q;
      }
    }
    // A HEIC cannot be compared as a file, so its pixels are, before the colours are labelled.
    const like = o.like || b, plain = out; out = await dress(out, extra);
    if (!await samePicture(like, o.like ? out : plain)) throw new Skip('The smaller copy did not look the same, so it was thrown away.');
  } finally { b.close(); }
  return {blob: out, w, h, shown: o.shown};
}

export async function video(blob, progress, level = 'best') {
  const L = LEVELS[level] || LEVELS.best;
  if (!globalThis.VideoEncoder) throw new Skip('This browser cannot compress videos. Update it and try again.');
  if (blob.size > 1.5e9) throw new Skip('Videos over 1.5 GB are too big to compress in the browser.');
  const input = new Input({source: new BlobSource(blob), formats: ALL_FORMATS}), t = await input.getPrimaryVideoTrack();
  if (!t) throw new Skip('This video could not be read.');
  if (await t.hasHighDynamicRange()) throw new Skip('This is an HDR video. Compressing would spoil its colours.');
  const W = await t.getDisplayWidth(), H = await t.getDisplayHeight(), k = Math.min(1, L.side / Math.min(W, H));
  const w = Math.round(W * k / 2) * 2, h = Math.round(H * k / 2) * 2, sound = await input.getPrimaryAudioTrack();
  const output = new Output({format: new Mp4OutputFormat({fastStart: 'in-memory'}), target: new BufferTarget()});
  const job = await Conversion.init({input, output, tracks: 'primary', showWarnings: false,
    video: {width: w, height: h, fit: 'fill', codec: 'avc', bitrate: Math.round(L.rate * (w * h / 2073600) ** 0.75)}});
  if (!job.isValid || job.discardedTracks.length) throw new Skip('This browser cannot convert this kind of video.');
  job.onProgress = progress;
  await job.execute();
  const out = new Blob([output.target.buffer], {type: 'video/mp4'}), check = new Input({source: new BlobSource(out), formats: ALL_FORMATS});
  const [a, b] = [await input.computeDuration(), await check.computeDuration()];
  if (Math.abs(a - b) > 0.7 || !sound !== !await check.getPrimaryAudioTrack()) throw new Skip('The smaller video did not match the original, so it was thrown away.');
  return {blob: out, w, h};
}
