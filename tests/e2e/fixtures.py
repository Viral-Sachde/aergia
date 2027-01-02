"""Makes a folder of test photos for local.mjs. Usage: python fixtures.py <folder>"""
import os, subprocess, sys
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

D = sys.argv[1]
os.makedirs(D + "/trip/day2", exist_ok=True)


def scene(seed, w=3000, h=2000):
    r = np.random.default_rng(seed)
    im = Image.fromarray(r.integers(30, 225, (5, 7, 3), dtype=np.uint8)).resize((w, h), Image.BICUBIC)
    d = ImageDraw.Draw(im)
    for _ in range(40):
        x, y, s = r.integers(0, w), r.integers(0, h), r.integers(40, 400)
        d.ellipse([x, y, x + s, y + s], fill=tuple(int(v) for v in r.integers(0, 255, 3)))
    n = r.integers(-14, 14, (h, w, 1))
    return Image.fromarray(np.clip(np.asarray(im).astype(int) + n, 0, 255).astype(np.uint8))


def when(s):
    e = Image.Exif(); e[0x8769] = {36867: s}; return e


a = scene(1)
a.save(D + "/a.jpg", quality=90, exif=when("2023:07:22 10:00:00").tobytes())
a.resize((1500, 1000)).save(D + "/trip/a-small.jpg", quality=80, exif=when("2023:07:22 10:00:01").tobytes())
b = a.copy(); ImageDraw.Draw(b).ellipse([1300, 800, 1500, 1000], fill=(255, 255, 255))
b.save(D + "/trip/a-other.jpg", quality=85, exif=when("2023:07:22 10:00:02").tobytes())
c = scene(2); c.save(D + "/b.jpg", quality=98); c.resize((1500, 1000)).save(D + "/trip/day2/b-copy.jpg", quality=90)
scene(3).filter(ImageFilter.GaussianBlur(45)).save(D + "/blur.jpg", quality=90)
scene(4, 1080, 2340).save(D + "/Screenshot_20240101.png")
e = Image.Exif(); e[274] = 6; e[0x8769] = {36867: "2022:01:02 03:04:05"}
scene(5, 6000, 4000).save(D + "/big.jpg", quality=98, exif=e.tobytes())  # stored sideways, shown upright
scene(6, 1600, 1200).save(D + "/single.webp", lossless=True, method=0)  # big, and not a format that is compressed
open(D + "/broken.jpg", "wb").write(b"\xff\xd8\xff\xe0 this is not a picture")
open(D + "/notes.txt", "w").write("not a photo")
subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1280x720:r=30", "-f", "lavfi", "-i", "sine", "-t", "3",
                "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", D + "/trip/clip.mp4"], check=True)
print("\n".join(sorted(os.path.relpath(os.path.join(r, f), D) for r, _, fs in os.walk(D) for f in fs)))
