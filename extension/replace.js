// Replaces one item with a smaller copy. The original is trashed last, and only
// after the copy is confirmed to look right and to carry everything over.
import {samePicture} from './look.js?v=46051c22';
import {photo, video, target, typeOf, Skip} from './shrink.js?v=46051c22';
import {sleep, patient, SlowDown} from './google.js?v=46051c22';

export async function make(g, i, say, level) {
  const o = await g.info(i.key);
  if (o.trashed) throw new Skip('This item is already in the trash.');
  if (o.live || i.live) throw new Skip('This is a live photo. Compressing would lose the moving part.');
  if (o.albums.some(a => a.shared)) throw new Skip('This is in a shared album, so it was left alone.');
  say('Downloading');
  const got = await g.original(i, o, p => say('Downloading', p));
  const src = i.dur ? got : new Blob([got], {type: typeOf(new Uint8Array(await got.slice(0, 16).arrayBuffer())) || 'image/jpeg'}); // downloads can arrive without a picture type
  say('Compressing');
  const r = await (i.dur ? video(src, p => say('Compressing', p), level) : photo(src, level, g.local ? i.t : 0));
  if (r.blob.size > o.size * (!i.dur && target(level) ? 0.98 : 0.8)) throw Object.assign(new Skip('It cannot get much smaller at this quality, so it was left as it is.'), {small: true});
  return {...r, before: o, src: r.shown || src};
}

export async function replace(g, i, made, job, say, keep = []) {
  const o = made.before;
  if (!job.key) {
    say('Waiting to upload');
    const name = o.name.replace(/\.[^.]*$/, '') + (i.dur ? '.mp4' : '.jpg');
    const key = await g.upload(made.blob, name, o.t, p => say('Uploading', p));
    if (key === i.key) throw new Error('Google treated the copy as the same item. Nothing was changed.');
    job.key = key;
    say('Checking'); // the next photo starts uploading right now
    await job.save(key);
  }
  say('Checking');
  const before = patient(() => g.picture(i, 512)); before.catch(() => {});
  let n = await g.info(job.key);
  if (n.dedup === o.dedup) throw new Error('Google treated the copy as the same item. Nothing was changed.');
  // All at once. Every one of these is checked below before the original is touched.
  await Promise.all([
    (Math.abs(n.t - o.t) > 999 || n.tz !== o.tz) && g.setDate(n.dedup, o.t, o.tz),
    o.text && n.text !== o.text && g.setText(n.dedup, o.text),
    o.fav && !n.fav && g.setFav(n.dedup),
    o.archived && !n.archived && g.setArchived(n.dedup),
  ]);
  for (const a of o.albums) if (!n.albums.some(b => b.key === a.key)) await g.addToAlbum(job.key, a.key);
  const old = await before;
  let wrong = '';
  for (let k = 0, end = Date.now() + (i.dur ? 300000 : 60000); ; k++) {
    const asked = Date.now(); let now; [n, now] = await Promise.all([g.info(job.key), patient(() => g.picture(n, 512)).catch(e => { if (e instanceof SlowDown) throw e; return null; })]);
    end += Math.max(0, Date.now() - asked - 5000); // time Google was busy does not count
    const has = new Set(n.albums.map(a => a.key));
    wrong = n.trashed ? 'it is not in your library' : Math.abs(n.t - o.t) > 999 ? 'the date is different' : n.text !== o.text ? 'the caption is missing'
      : o.fav && !n.fav ? 'the favorite mark is missing' : o.archived && !n.archived ? 'it is not archived' : o.albums.some(a => !has.has(a.key)) ? 'an album is missing'
      : !(n.size > 0 && n.size <= made.blob.size * 1.02) ? 'the size is unexpected' : '';
    if (!wrong) {
      if (now && await samePicture(old, now, 8, 22).catch(() => false)) break;
      wrong = 'it does not look the same yet';
    }
    if (Date.now() > end) throw new Error(`The new copy was uploaded, but ${wrong}. The original was kept.`);
    await sleep(Math.min(3000, 400 + k * 400));
  }
  say('Finishing');
  await g.trash([o.dedup], keep);
  return n;
}
