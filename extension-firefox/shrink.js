// Makes a smaller copy on this computer and checks it.
import {samePicture} from './look.js?v=7c90450b';
import {Input, Output, Conversion, BlobSource, BufferTarget, Mp4OutputFormat, ALL_FORMATS} from './vendor/mediabunny.min.mjs';

export class Skip extends Error {}
// best: every pixel kept, fine detail kept. small: what used to be the only setting.
export const LEVELS = {best: {jpeg: 0.92, pixels: Infinity, side: Infinity, rate: 10e6}, small: {jpeg: 0.82, pixels: 16e6, side: 1080, rate: 5e6}};

// Camera, date and location live in this block. The rotation is reset because the new pixels are already upright.
function exifOf(b) {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (v.getUint16(0) !== 0xffd8) return null;
  for (let i = 2; i + 4 < b.length;) {
    const m = v.getUint16(i), n = v.getUint16(i + 2);
    if ((m & 0xff00) !== 0xff00 || m === 0xffda) return null;
    if (m === 0xffe1 && v.getUint32(i + 4) === 0x45786966 && i + 2 + n <= b.length) {
      const out = b.slice(i, i + 2 + n), o = new DataView(out.buffer), t = 10, le = o.getUint16(t) === 0x4949;
      const ifd = t + o.getUint32(t + 4, le);
      if (ifd + 2 <= out.length) for (let k = 0, c = o.getUint16(ifd, le); k < c; k++) {
        const e = ifd + 2 + k * 12;
        if (e + 12 <= out.length && o.getUint16(e, le) === 0x0112) o.setUint16(e + 8, 1, le);
      }
      return out;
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

export async function photo(blob, level = 'best') {
  const aim = target(level), L = LEVELS[aim ? 'best' : level];
  const bytes = new Uint8Array(await blob.arrayBuffer());
  if (bytes[0] !== 0xff || bytes[1] !== 0xd8) throw new Skip('Only JPEG photos are compressed. This one is in another format.');
  const text = new TextDecoder('latin1').decode(bytes.subarray(0, 300000));
  if (/MotionPhoto="1"|MicroVideo="1"|MotionPhoto>1/.test(text)) throw new Skip('This is a motion photo. Compressing would lose the moving part.');
  if (/hdrgm:|ts:21496/.test(text)) throw new Skip('This is an HDR photo. Compressing would lose the HDR part.');
  // With a profile, the colour numbers are kept as they are and the profile is carried over.
  const exif = exifOf(bytes), icc = colours(bytes), b = await createImageBitmap(blob, {imageOrientation: 'from-image', ...(icc.length ? {colorSpaceConversion: 'none'} : {})});
  const extra = [exif, ...icc].filter(Boolean), room = extra.reduce((n, p) => n + p.length, 0);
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
  } finally { b.close(); }
  if (room) {
    // One continuous block: Firefox cannot decode a picture blob joined from pieces.
    const plain = new Uint8Array(await out.arrayBuffer()), all = new Uint8Array(plain.length + room);
    all.set(plain.subarray(0, 2));
    let at = 2;
    for (const p of extra) { all.set(p, at); at += p.length; }
    all.set(plain.subarray(2), at);
    out = new Blob([all], {type: 'image/jpeg'});
  }
  if (!await samePicture(blob, out)) throw new Skip('The smaller copy did not look the same, so it was thrown away.');
  return {blob: out, w, h};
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
