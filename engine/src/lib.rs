//! Aergia's picture engine. Compiled to WebAssembly and called from `src/engine.js`.
//!
//! Every function here mirrors a JavaScript version in `src/look.js`, so the answers are
//! the same whichever one runs. The exported functions take raw pointers into the
//! WebAssembly memory; the safe versions below them are what the tests use.

use std::slice;

// ---------- memory shared with JavaScript ----------

// Aligned to 8, so JavaScript can lay a Float64Array over any block.
fn layout(n: usize) -> std::alloc::Layout {
    std::alloc::Layout::from_size_align(n.max(1), 8).unwrap()
}

#[no_mangle]
pub extern "C" fn alloc(n: usize) -> *mut u8 {
    unsafe { std::alloc::alloc(layout(n)) }
}

/// # Safety
/// `p` and `n` must come from one call to `alloc`.
#[no_mangle]
pub unsafe extern "C" fn dealloc(p: *mut u8, n: usize) {
    std::alloc::dealloc(p, layout(n));
}

// ---------- brightness, contrast and sharpness ----------

/// Mean and spread of brightness, and how sharp the sharpest areas are.
/// `px` is RGBA, `w` x `h`. Sharpness is NaN for pictures of 60 pixels or less on a side.
pub fn stats(px: &[u8], w: usize, h: usize) -> (f64, f64, f64) {
    let n = w * h;
    let mut g = vec![0f32; n];
    let (mut sum, mut sq) = (0f64, 0f64);
    for (i, v) in g.iter_mut().enumerate() {
        let p = i * 4;
        *v = (0.299 * px[p] as f64 + 0.587 * px[p + 1] as f64 + 0.114 * px[p + 2] as f64) as f32;
        let x = *v as f64;
        sum += x;
        sq += x * x;
    }
    let mean = sum / n as f64;
    let std = (sq / n as f64 - mean * mean).max(0.0).sqrt();
    let sharp = if w > 60 && h > 60 { sharpness(&g, w, h) } else { f64::NAN };
    (mean, std, sharp)
}

/// Splits the picture into 6 x 6 tiles and returns a high percentile of their edge
/// strength, so a crisp face on a soft background is not called blurry.
fn sharpness(g: &[f32], w: usize, h: usize) -> f64 {
    const N: usize = 6;
    let mut out = Vec::with_capacity(N * N);
    for ty in 0..N {
        for tx in 0..N {
            let (mut s, mut q, mut n) = (0f64, 0f64, 0f64);
            for y in 1 + (h - 2) * ty / N..1 + (h - 2) * (ty + 1) / N {
                for x in 1 + (w - 2) * tx / N..1 + (w - 2) * (tx + 1) / N {
                    let i = y * w + x;
                    let v = g[i - 1] as f64 + g[i + 1] as f64 + g[i - w] as f64 + g[i + w] as f64 - 4.0 * g[i] as f64;
                    s += v;
                    q += v * v;
                    n += 1.0;
                }
            }
            out.push(q / n - (s / n) * (s / n));
        }
    }
    out.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    out[((out.len() - 1) as f64 * 0.92) as usize]
}

/// # Safety
/// `px` holds `w * h * 4` bytes; `out` has room for 3 numbers.
#[no_mangle]
pub unsafe extern "C" fn stats_rgba(px: *const u8, w: usize, h: usize, out: *mut f64) {
    let (m, s, k) = stats(slice::from_raw_parts(px, w * h * 4), w, h);
    let o = slice::from_raw_parts_mut(out, 3);
    o[0] = m;
    o[1] = s;
    o[2] = k;
}

// ---------- one picture saved twice? ----------

/// Average and worst difference over 14 x 14 tiles of two RGBA pictures of the same size.
pub fn tiles(a: &[u8], b: &[u8], w: usize, h: usize) -> (f64, f64, usize) {
    let (mut total, mut worst, mut count) = (0f64, 0f64, 0usize);
    let mut ty = 0;
    while ty + 14 <= h {
        let mut tx = 0;
        while tx + 14 <= w {
            let mut s = 0f64;
            for j in ty..ty + 14 {
                for i in tx..tx + 14 {
                    let p = (j * w + i) * 4;
                    let d = (a[p] as i32 - b[p] as i32).abs() + (a[p + 1] as i32 - b[p + 1] as i32).abs() + (a[p + 2] as i32 - b[p + 2] as i32).abs();
                    s += d as f64 / 3.0;
                }
            }
            s /= 196.0;
            total += s;
            count += 1;
            if s > worst {
                worst = s;
            }
            tx += 14;
        }
        ty += 14;
    }
    (if count > 0 { total / count as f64 } else { 0.0 }, worst, count)
}

/// # Safety
/// `a` and `b` hold `w * h * 4` bytes each; `out` has room for 3 numbers.
#[no_mangle]
pub unsafe extern "C" fn tiles_rgba(a: *const u8, b: *const u8, w: usize, h: usize, out: *mut f64) {
    let n = w * h * 4;
    let (m, worst, c) = tiles(slice::from_raw_parts(a, n), slice::from_raw_parts(b, n), w, h);
    let o = slice::from_raw_parts_mut(out, 3);
    o[0] = m;
    o[1] = worst;
    o[2] = c as f64;
}

// ---------- grouping similar photos ----------

/// What grouping needs to know about one photo. Photos come best first.
pub struct Item<'a> {
    pub hash: &'a [u32],  // 8 words, 256 bits
    pub color: &'a [u8],  // 48 values: a 4 x 4 RGB thumbnail
    pub ratio: f64,       // width / height
    pub dur: f64,         // video length in ms, 0 for photos
    pub t: f64,           // when it was taken, ms
    pub screen: bool,
}

#[inline]
fn apart(a: &[u32], b: &[u32]) -> u32 {
    a.iter().zip(b).map(|(x, y)| (x ^ y).count_ones()).sum()
}

#[inline]
fn shade(a: &[u8], b: &[u8]) -> f64 {
    a.iter().zip(b).map(|(x, y)| (*x as i32 - *y as i32).unsigned_abs()).sum::<u32>() as f64 / 48.0
}

/// Every photo is compared with the first (best) photo of each group, never through a
/// chain, and joins the closest one. Works on `from..to`, so the caller can show progress;
/// `leaders` and `group` carry the state between calls.
pub fn group_step(items: &[Item], from: usize, to: usize, loose: bool, leaders: &mut Vec<usize>, group: &mut [i32]) {
    for a in from..to {
        let x = &items[a];
        let mut best = -1i32;
        let mut near = 999u32;
        for (gi, &b) in leaders.iter().enumerate() {
            let y = &items[b];
            if (y.ratio / x.ratio - 1.0).abs() > 0.03 || (x.dur == 0.0) != (y.dur == 0.0) || (x.dur - y.dur).abs() > 500.0 {
                continue;
            }
            let d = apart(x.hash, y.hash);
            if d >= near || d > 60 {
                continue; // cannot win
            }
            let burst = (x.t - y.t).abs() < 180000.0;
            let ok = if x.screen || y.screen {
                d <= 5 && shade(x.color, y.color) <= 14.0
            } else {
                let s = shade(x.color, y.color);
                d <= 22 && s <= 14.0 || loose && burst && d <= 60 && s <= 25.0
            };
            if ok {
                near = d;
                best = gi as i32;
            }
        }
        if best >= 0 {
            group[a] = best;
        } else {
            group[a] = leaders.len() as i32;
            leaders.push(a);
        }
    }
}

/// # Safety
/// For `n` photos: `hashes` holds 8n words, `colors` 48n bytes, `meta` 4n numbers
/// (ratio, duration, time, screen), `leaders` and `group` n entries each.
#[no_mangle]
pub unsafe extern "C" fn group_rgba(
    n: usize, hashes: *const u32, colors: *const u8, meta: *const f64,
    from: usize, to: usize, loose: u32, leaders: *mut u32, nleaders: *mut u32, group: *mut i32,
) {
    let h = slice::from_raw_parts(hashes, n * 8);
    let c = slice::from_raw_parts(colors, n * 48);
    let m = slice::from_raw_parts(meta, n * 4);
    let items: Vec<Item> = (0..n)
        .map(|i| Item { hash: &h[i * 8..i * 8 + 8], color: &c[i * 48..i * 48 + 48], ratio: m[i * 4], dur: m[i * 4 + 1], t: m[i * 4 + 2], screen: m[i * 4 + 3] != 0.0 })
        .collect();
    let l = slice::from_raw_parts_mut(leaders, n);
    let mut lead: Vec<usize> = l[..*nleaders as usize].iter().map(|&x| x as usize).collect();
    group_step(&items, from, to, loose != 0, &mut lead, slice::from_raw_parts_mut(group, n));
    for (i, &x) in lead.iter().enumerate() {
        l[i] = x as u32;
    }
    *nleaders = lead.len() as u32;
}

// ---------- size, rotation and date from the start of an image file ----------

#[derive(Debug, Default, PartialEq)]
pub struct Header {
    pub kind: u32, // 1 JPEG, 2 PNG, 3 GIF, 4 WebP, 5 BMP, 0 unknown
    pub w: u32,
    pub h: u32,
    pub orientation: u32,
    pub taken: f64, // ms since 1970, as the camera clock read it; 0 if not known
}

fn be16(b: &[u8], i: usize) -> Option<u32> { Some(u16::from_be_bytes(b.get(i..i + 2)?.try_into().ok()?) as u32) }
fn be32(b: &[u8], i: usize) -> Option<u32> { Some(u32::from_be_bytes(b.get(i..i + 4)?.try_into().ok()?)) }
fn le16(b: &[u8], i: usize) -> Option<u32> { Some(u16::from_le_bytes(b.get(i..i + 2)?.try_into().ok()?) as u32) }
fn le24(b: &[u8], i: usize) -> Option<u32> { Some(le16(b, i)? | (*b.get(i + 2)? as u32) << 16) }
fn le32(b: &[u8], i: usize) -> Option<u32> { Some(u32::from_le_bytes(b.get(i..i + 4)?.try_into().ok()?)) }

/// Days from 1970-01-01 to a calendar date.
fn days(y: i64, m: i64, d: i64) -> i64 {
    let y = if m <= 2 { y - 1 } else { y };
    let era = y.div_euclid(400);
    let yoe = y - era * 400;
    let doy = (153 * (m + if m > 2 { -3 } else { 9 }) + 2) / 5 + d - 1;
    era * 146097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719468
}

/// "2023:07:22 10:00:00" to ms.
fn exif_time(s: &[u8]) -> Option<f64> {
    let t = std::str::from_utf8(s.get(..19)?).ok()?;
    let n = |a: usize, b: usize| t.get(a..b)?.trim().parse::<i64>().ok();
    let (y, mo, d, h, mi, se) = (n(0, 4)?, n(5, 7)?, n(8, 10)?, n(11, 13)?, n(14, 16)?, n(17, 19)?);
    if !(1900..=2200).contains(&y) || !(1..=12).contains(&mo) || !(1..=31).contains(&d) || h > 23 || mi > 59 || se > 60 {
        return None;
    }
    Some(((days(y, mo, d) * 86400 + h * 3600 + mi * 60 + se) * 1000) as f64)
}

/// Reads orientation and the date taken from a TIFF block (the inside of EXIF).
fn tiff(t: &[u8], out: &mut Header) -> Option<()> {
    let le = match t.get(0..2)? { b"II" => true, b"MM" => false, _ => return None };
    let u16_ = |i: usize| if le { le16(t, i) } else { be16(t, i) };
    let u32_ = |i: usize| if le { le32(t, i) } else { be32(t, i) };
    let mut stamp = None;
    let mut sub = None;
    let ifd = u32_(4)? as usize;
    let count = u16_(ifd)? as usize;
    for k in 0..count.min(200) {
        let e = ifd + 2 + k * 12;
        match u16_(e)? {
            0x0112 => out.orientation = u16_(e + 8)?,
            0x0132 => stamp = stamp.or_else(|| exif_time(t.get(u32_(e + 8)? as usize..)?)),
            0x8769 => sub = Some(u32_(e + 8)? as usize),
            _ => {}
        }
    }
    if let Some(s) = sub {
        let count = u16_(s)? as usize;
        for k in 0..count.min(200) {
            let e = s + 2 + k * 12;
            if u16_(e)? == 0x9003 {
                if let Some(v) = exif_time(t.get(u32_(e + 8)? as usize..)?) {
                    stamp = Some(v);
                }
            }
        }
    }
    if let Some(v) = stamp {
        out.taken = v;
    }
    Some(())
}

/// Size, rotation and date from the first bytes of a file. The size is as shown, after rotation.
/// For a JPEG whose size comes after the part that was read, `w` and `h` stay 0.
pub fn header(b: &[u8]) -> Header {
    let mut h = Header::default();
    if b.len() >= 4 && b[0] == 0xff && b[1] == 0xd8 {
        h.kind = 1;
        let mut i = 2;
        while i + 4 <= b.len() {
            if b[i] != 0xff { break; }
            let m = b[i + 1];
            if m == 0xff { i += 1; continue; }
            if m == 0xd8 || (0xd0..=0xd7).contains(&m) || m == 0x01 { i += 2; continue; }
            let Some(n) = be16(b, i + 2) else { break };
            let n = n as usize;
            if m == 0xe1 && b.get(i + 4..i + 10) == Some(b"Exif\0\0") && h.taken == 0.0 && h.orientation == 0 {
                let end = (i + 2 + n).min(b.len());
                let _ = tiff(&b[i + 10..end], &mut h);
            }
            if (0xc0..=0xcf).contains(&m) && m != 0xc4 && m != 0xc8 && m != 0xcc {
                if let (Some(y), Some(x)) = (be16(b, i + 5), be16(b, i + 7)) {
                    h.h = y;
                    h.w = x;
                }
                break;
            }
            if m == 0xda { break; }
            i += 2 + n;
        }
    } else if b.len() >= 24 && b.starts_with(b"\x89PNG\r\n\x1a\n") {
        h.kind = 2;
        h.w = be32(b, 16).unwrap_or(0);
        h.h = be32(b, 20).unwrap_or(0);
    } else if b.len() >= 10 && (b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a")) {
        h.kind = 3;
        h.w = le16(b, 6).unwrap_or(0);
        h.h = le16(b, 8).unwrap_or(0);
    } else if b.len() >= 30 && &b[0..4] == b"RIFF" && &b[8..12] == b"WEBP" {
        h.kind = 4;
        match &b[12..16] {
            b"VP8 " => { h.w = le16(b, 26).unwrap_or(0) & 0x3fff; h.h = le16(b, 28).unwrap_or(0) & 0x3fff; }
            b"VP8L" => {
                let (b0, b1, b2, b3) = (b[21] as u32, b[22] as u32, b[23] as u32, b[24] as u32);
                h.w = 1 + (((b1 & 0x3f) << 8) | b0);
                h.h = 1 + (((b3 & 0xf) << 10) | (b2 << 2) | ((b1 & 0xc0) >> 6));
            }
            b"VP8X" => { h.w = 1 + le24(b, 24).unwrap_or(0); h.h = 1 + le24(b, 27).unwrap_or(0); }
            _ => {}
        }
    } else if b.len() >= 26 && &b[0..2] == b"BM" {
        h.kind = 5;
        h.w = le32(b, 18).unwrap_or(0);
        h.h = (le32(b, 22).unwrap_or(0) as i32).unsigned_abs();
    }
    if (5..=8).contains(&h.orientation) {
        std::mem::swap(&mut h.w, &mut h.h);
    }
    h
}

/// # Safety
/// `b` holds `n` bytes; `out` has room for 5 numbers.
#[no_mangle]
pub unsafe extern "C" fn header_bytes(b: *const u8, n: usize, out: *mut f64) {
    let h = header(slice::from_raw_parts(b, n));
    let o = slice::from_raw_parts_mut(out, 5);
    o[0] = h.kind as f64;
    o[1] = h.w as f64;
    o[2] = h.h as f64;
    o[3] = h.orientation as f64;
    o[4] = h.taken;
}

#[cfg(test)]
mod tests {
    use super::*;

    fn flat(w: usize, h: usize, v: u8) -> Vec<u8> {
        (0..w * h).flat_map(|_| [v, v, v, 255]).collect()
    }

    #[test]
    fn flat_picture_has_no_spread_and_no_edges() {
        let (m, s, k) = stats(&flat(100, 80, 128), 100, 80);
        assert!((m - 128.0).abs() < 0.01 && s < 0.01 && k.abs() < 1e-6);
    }

    #[test]
    fn edges_are_sharp_and_small_pictures_have_no_sharpness() {
        let w = 120;
        let px: Vec<u8> = (0..w * w).flat_map(|i| { let v = if (i % w / 3 + i / w / 3) % 2 == 0 { 0 } else { 255 }; [v, v, v, 255] }).collect();
        let (_, s, k) = stats(&px, w, w);
        assert!(s > 100.0 && k > 1000.0);
        assert!(stats(&flat(50, 50, 9), 50, 50).2.is_nan());
    }

    #[test]
    fn tiles_find_a_changed_area() {
        let a = flat(56, 56, 100);
        let mut b = a.clone();
        assert_eq!(tiles(&a, &b, 56, 56), (0.0, 0.0, 16));
        for y in 0..14 { for x in 0..14 { let p = (y * 56 + x) * 4; b[p] = 160; b[p + 1] = 160; b[p + 2] = 160; } }
        let (m, worst, n) = tiles(&a, &b, 56, 56);
        assert_eq!(n, 16);
        assert!((worst - 60.0).abs() < 1e-9 && (m - 60.0 / 16.0).abs() < 1e-9);
    }

    fn item<'a>(hash: &'a [u32], color: &'a [u8], ratio: f64, t: f64) -> Item<'a> {
        Item { hash, color, ratio, dur: 0.0, t, screen: false }
    }

    #[test]
    fn grouping_joins_close_photos_and_keeps_others_apart() {
        let h0 = [0u32; 8];
        let h1 = [0b1111u32, 0, 0, 0, 0, 0, 0, 0]; // 4 bits apart
        let h2 = [u32::MAX, u32::MAX, 0, 0, 0, 0, 0, 0]; // 64 bits apart
        let c = [100u8; 48];
        let items = [item(&h0, &c, 1.5, 0.0), item(&h1, &c, 1.5, 1.0), item(&h2, &c, 1.5, 2.0), item(&h0, &c, 0.75, 3.0)];
        let mut lead = vec![];
        let mut g = [0i32; 4];
        group_step(&items, 0, 2, false, &mut lead, &mut g);
        group_step(&items, 2, 4, false, &mut lead, &mut g);
        assert_eq!(g, [0, 0, 1, 2]);
        assert_eq!(lead, vec![0, 2, 3]);
    }

    #[test]
    fn loose_joins_bursts_only() {
        let h0 = [0u32; 8];
        let h1 = [u32::MAX, 0b1111_1111, 0, 0, 0, 0, 0, 0]; // 40 bits apart
        let c = [100u8; 48];
        let near = [item(&h0, &c, 1.0, 0.0), item(&h1, &c, 1.0, 60_000.0)];
        let far = [item(&h0, &c, 1.0, 0.0), item(&h1, &c, 1.0, 600_000.0)];
        for (list, loose, want) in [(&near, false, [0, 1]), (&near, true, [0, 0]), (&far, true, [0, 1])] {
            let (mut lead, mut g) = (vec![], [0i32; 2]);
            group_step(list, 0, 2, loose, &mut lead, &mut g);
            assert_eq!(g, want);
        }
    }

    #[test]
    fn screenshots_need_a_near_exact_match() {
        let h0 = [0u32; 8];
        let h1 = [0b11_1111u32, 0, 0, 0, 0, 0, 0, 0]; // 6 bits apart
        let c = [100u8; 48];
        let mut a = item(&h0, &c, 0.5, 0.0);
        a.screen = true;
        let (mut lead, mut g) = (vec![], [0i32; 2]);
        group_step(&[a, item(&h1, &c, 0.5, 1.0)], 0, 2, false, &mut lead, &mut g);
        assert_eq!(g, [0, 1]);
    }

    #[test]
    fn reads_png_gif_webp_bmp_sizes() {
        let mut png = b"\x89PNG\r\n\x1a\n\0\0\0\rIHDR".to_vec();
        png.extend(640u32.to_be_bytes());
        png.extend(480u32.to_be_bytes());
        assert_eq!((header(&png).w, header(&png).h, header(&png).kind), (640, 480, 2));
        let gif = b"GIF89a\x20\x03\x58\x02rest";
        assert_eq!((header(gif).w, header(gif).h), (800, 600));
        let mut webp = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0".to_vec();
        webp.extend([0x7f, 0x07, 0x00, 0x37, 0x04, 0x00]); // 1920 x 1080
        assert_eq!((header(&webp).w, header(&webp).h), (1920, 1080));
        let mut bmp = vec![0u8; 26];
        bmp[0..2].copy_from_slice(b"BM");
        bmp[18..22].copy_from_slice(&100u32.to_le_bytes());
        bmp[22..26].copy_from_slice(&(-50i32).to_le_bytes());
        assert_eq!((header(&bmp).w, header(&bmp).h), (100, 50));
    }

    #[test]
    fn reads_jpeg_size_rotation_and_date() {
        // EXIF: big endian, orientation 6, an Exif sub-block with DateTimeOriginal.
        let mut t = b"MM\0\x2a\0\0\0\x08".to_vec();
        t.extend([0, 2]); // 2 entries
        t.extend([0x01, 0x12, 0, 3, 0, 0, 0, 1, 0, 6, 0, 0]);
        t.extend([0x87, 0x69, 0, 4, 0, 0, 0, 1, 0, 0, 0, 38]);
        t.extend([0, 0, 0, 0]); // next IFD
        assert_eq!(t.len(), 38);
        t.extend([0, 1]);
        t.extend([0x90, 0x03, 0, 2, 0, 0, 0, 20, 0, 0, 0, 56]);
        t.extend([0, 0, 0, 0]);
        assert_eq!(t.len(), 56);
        t.extend(b"2023:07:22 10:00:00\0");
        let mut j = vec![0xff, 0xd8, 0xff, 0xe1];
        j.extend(((t.len() + 8) as u16).to_be_bytes());
        j.extend(b"Exif\0\0");
        j.extend(&t);
        j.extend([0xff, 0xc0, 0, 17, 8, 0x0f, 0xa0, 0x17, 0x70]); // 4000 high, 6000 wide
        let h = header(&j);
        assert_eq!((h.kind, h.w, h.h, h.orientation), (1, 4000, 6000, 6)); // shown upright
        assert_eq!(h.taken, 1690020000000.0); // 2023-07-22 10:00:00
    }

    #[test]
    fn memory_blocks_are_aligned() {
        for n in [1, 3, 17, 4096] {
            let p = alloc(n);
            assert_eq!(p as usize % 8, 0);
            unsafe { dealloc(p, n) };
        }
    }

    #[test]
    fn broken_files_do_not_panic() {
        for b in [&b""[..], b"\xff\xd8", b"\xff\xd8\xff\xe1\xff\xff", b"RIFF\0\0\0\0WEBPVP8L", b"\x89PNG"] {
            let _ = header(b);
        }
        assert_eq!(exif_time(b"0000:00:00 00:00:00"), None);
    }
}
