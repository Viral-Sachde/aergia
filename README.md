<p align="center">
  <a href="https://aergia-app.vercel.app"><img src="docs/aergia-cover.png" alt="Aergia: clean up your photo library. Keep the one that matters." width="100%"></a>
</p>

<p align="center">
  <a href="https://aergia-app.vercel.app"><img alt="visits" src="https://img.shields.io/endpoint?url=https%3A%2F%2Faergia-app.vercel.app%2Fapi%2Fbadge%2F%3Fshow%3Dvisits&style=flat-square"></a>
  <a href="https://aergia-app.vercel.app"><img alt="unique visitors" src="https://img.shields.io/endpoint?url=https%3A%2F%2Faergia-app.vercel.app%2Fapi%2Fbadge%2F%3Fshow%3Dvisitors&style=flat-square"></a>
  <a href="https://aergia-app.vercel.app/app/"><img alt="people sweeping" src="https://img.shields.io/endpoint?url=https%3A%2F%2Faergia-app.vercel.app%2Fapi%2Fbadge%2F%3Fshow%3Dusers&style=flat-square"></a>
  <a href="https://aergia-app.vercel.app"><img alt="visits today" src="https://img.shields.io/endpoint?url=https%3A%2F%2Faergia-app.vercel.app%2Fapi%2Fbadge%2F%3Fshow%3Dtoday&style=flat-square"></a>
  <a href="https://github.com/Viral-Sachde/aergia/releases/latest"><img alt="latest release" src="https://img.shields.io/github/v/release/Viral-Sachde/aergia?style=flat-square&color=dcf7a0&labelColor=1a1a1a"></a>
</p>

<h3 align="center">Your photo library sorts itself while you do nothing.</h3>

<p align="center">
  <a href="https://aergia-app.vercel.app"><b>Website</b></a> &nbsp;|&nbsp;
  <a href="https://aergia-app.vercel.app/app/"><b>Try it on a folder</b></a> &nbsp;|&nbsp;
  <a href="https://github.com/Viral-Sachde/aergia/releases/latest"><b>Download</b></a>
</p>

Aergia finds **similar shots, blurry frames and screenshots** in **Google Photos** first, and in any
**folder on your computer** next. You compare them up close, keep the best, and the rest go to a
trash you can always restore from. Every photo is read and compared in your own browser by a small
Rust engine. Nothing is uploaded.

Named for Aergia, the Greek spirit of rest.

## What it does

| | |
|---|---|
| ![Similar photos, the best one first](site/img/shot-similar-tall.webp) | ![Compare up close, zoomed in together](site/img/shot-compare.webp) |
| **Similar.** Groups of similar photos, best first. Includes the stacks Google Photos makes. Exact copies marked in one click. | **Compare.** Side by side, with zoom that moves every photo together, down to the pixel. |
| ![Big photos made smaller](site/img/shot-compress.webp) | ![Pick a source and a colour](site/img/shot-start.webp) |
| **Compress.** Smaller copies of big photos and videos, swapped in. Every pixel, the colour profile and the camera data kept. | **Your colours.** Paper, cyan, lime or lilac. Picked on the start screen, saved for next time. |

Also: **Blurry and dark** and **Screenshots** to review, delete or ignore, and a **Trash** where
every delete can be undone.

## Two sources, in this order

| | 1. Google Photos | 2. A folder on this computer |
|---|---|---|
| Where | the extension | the extension, or the [web app](https://aergia-app.vercel.app/app/) |
| Browsers | Chrome, Edge, Brave 120+, Firefox 140+ | Chrome, Edge, Brave (File System Access API) |
| Delete goes to | the Google Photos trash | `.aergia-trash/` inside the folder |
| Choices saved in | this browser, and next to the Google Photos site data | this browser, and `.aergia.json` in the folder |

The folder files keep their earlier names so choices made before the rename are not lost.

## Install

Download the zips from [Releases](https://github.com/Viral-Sachde/aergia/releases/latest).

**Chrome, Edge or Brave:** unzip `aergia-chrome.zip`, open `chrome://extensions`, turn on
Developer mode, click Load unpacked and choose the unzipped folder.

**Firefox 140 or newer:** unzip `aergia-firefox.zip`, open `about:debugging#/runtime/this-firefox`,
click Load Temporary Add-on and choose `manifest.json`. Firefox removes it when it quits; your
choices are kept.

For Google Photos, open it in the account you want, then click Aergia in the toolbar and keep that
tab open. For a folder, click Open a folder and allow Aergia to edit files there.

## How it sees a photo

1. **Look.** Each photo is decoded once, in parallel workers, one per processor core.
2. **Shrink.** Down to 17 by 16 shades of grey. The detail goes; the shape stays.
3. **Fingerprint.** Each pixel against its neighbour: 256 dots, light or dark.
4. **Compare.** Photos 22 or fewer dots apart, with similar colours, are grouped.
5. **Retakes.** Photos taken within 10 minutes of each other are also laid over each other, 24 by 24
   greys with the light evened out, and moved a little to find the best fit. So a retake still
   counts when the camera moved. Match "loose" accepts more, within 30 minutes.

Blur is measured in an 8 by 8 grid of tiles, by comparing fine detail with coarse detail in four
directions. Contrast does not matter, camera shake shows up as one weak direction, and the sharpest
tiles decide, so a crisp face on a soft background stays out of the blurry pile. The
[website](https://aergia-app.vercel.app/#how) runs this live on its own artwork.

## How it is fast

- `engine/` is Rust, compiled to WebAssembly (35 KB): grouping, sharpness and brightness, the
  pixel by pixel "same picture" test, and reading size, rotation and date from image headers.
  Grouping 20,000 photos: 373 ms, against 1,677 ms for the JavaScript it replaces
  (`tests/engine.test.mjs`).
- Folder photos are decoded once, in parallel workers (`src/thumbs.js`); small pictures and
  fingerprints are kept, so a rescan of 400 photos takes 0.2 s.
- If WebAssembly is not allowed, the same JavaScript runs instead and gives the same answers.

## Safety

- Nothing is deleted for good by Aergia. Google Photos deletes go to its trash, and count only
  after Google lists them there. Folder deletes are moved into `.aergia-trash/`; only "Empty the
  trash" removes them.
- One photo of every similar group always stays, and is checked to exist first.
- Compressing in Google Photos uploads the smaller copy, carries over date, caption, favourite mark
  and albums, compares the picture, and trashes the original last. In a folder, the original goes to
  the trash first and comes straight back if the copy cannot be written and read back.
- Photos to compress wait in a queue and up to five are worked on at once, with one upload and one video at a time.
  If Google asks to slow down, it waits and tries again. More can be
  added, or taken out, while it runs. Until one has worked, they go one by one and any failure stops the queue, and the rest wait for Continue.
- Deleting one photo of a stack checks that the others stay, and restores them if not.
- Compress makes photos just under the chosen size limit by default, with the highest quality that fits. Very
  large photos get fewer pixels instead of a rougher picture. Best quality and smallest files are still there.
- iPhone photos (HEIC) and PNGs become JPEGs, with the date, place, camera and colours kept. An iPhone photo loses
  its extra HDR brightness. HEIC works for Google Photos, not yet for folders, because browsers cannot show it.
  HEIC is read by libheif (LGPL 3, `src/vendor/libheif-LICENSE`, from the unchanged npm package libheif-js 1.23.7).
- Compress says how many files over the size limit it does not offer and why, and can show them.
- Ignored photos are remembered and stay away, also after a rescan: one photo, a few of a group, or the whole
  group. Show ignored brings them back.
- Left alone: live and motion photos, HDR photos and videos, items in shared albums, see-through or
  moving PNGs, formats other than JPEG, PNG and HEIC, and items that do not use your storage.
- If Google changes its answers, Aergia stops instead of guessing. It uses requests that the Google
  Photos website makes itself; Google does not document or support them.

## Privacy and the counts

Your photos are yours. We do not own your data, we do not copy it and we do not look at it. Photos never leave your computer, except to Google Photos itself when that is the library you are
cleaning. The website and the app count visits and people with a random id made in your browser
(`site/api/`): visits are counted every time, unique visitors and people once each, in total and per day (UTC), using
HyperLogLog, so no list of ids is kept. No photos, names, accounts or addresses are stored. Automated
browsers are not counted. In Firefox, the extension sends the id only if you allow technical and
interaction data, which Firefox asks about when you install it.

## Develop

    python3 build.py --engine          # build engine.wasm (needs Rust + wasm32-unknown-unknown), then everything
    python3 build.py                   # extension/, extension-firefox/, site/app/, dist/*.zip

Edit `src/`, never the built folders. Tests:

    cd engine && cargo test            # Rust
    node tests/engine.test.mjs         # Rust gives the same answers as the JavaScript, and is faster
    node tests/e2e/run.mjs             # real Firefox, temporary profile, fake Google Photos
    node tests/e2e/local.mjs           # real Chrome: the web app on a folder, and the landing page
    node tests/e2e/smoke.mjs           # the live site, its counts and badges
    .venv/bin/python -m unittest       # the built folders match src/

The website is `site/` (`site/app/` is built from `src/`, the counts are `site/api/`):
`python3 build.py && vercel deploy site --prod`. Product shots: `node tools/shoot.mjs <folder> <out>`.

## Credits

Artwork from [The Metropolitan Museum of Art](https://www.metmuseum.org/about-the-met/policies-and-documents/open-access)
Open Access collection, public domain, treated for Aergia. Type: Erode and Switzer from
[Fontshare](https://www.fontshare.com), [Departure Mono](https://departuremono.com) by Helena Zhang.
Aergia is not affiliated with Google. Google Photos is a trademark of Google LLC.
