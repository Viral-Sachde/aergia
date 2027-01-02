"""A small stand-in for photos.google.com, for tests. Run by run.mjs."""
import base64, hashlib, io, itertools, json, os, ssl, subprocess, sys, threading, time, urllib.parse
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import numpy as np
from PIL import Image, ImageDraw, ImageFilter

D = sys.argv[1]
MODE, LOG, TRASH, ITEMS, SESS = {}, [], [], {}, {}
T0 = 1690000000000
NEW = itertools.count(1)
UP = {"now": set(), "most": 0, "jam": 0}  # uploads under way, the most at once, and until when pictures are refused
LAG = float(os.environ.get("LAG", 0))  # seconds added to every answer, for speed tests


def scene(seed, w=3000, h=2000):
    r = np.random.default_rng(seed)
    im = Image.fromarray(r.integers(30, 225, (5, 7, 3), dtype=np.uint8)).resize((w, h), Image.BICUBIC)
    d = ImageDraw.Draw(im)
    for _ in range(40):
        x, y, s = r.integers(0, w), r.integers(0, h), r.integers(40, 400)
        d.ellipse([x, y, x + s, y + s], fill=tuple(int(v) for v in r.integers(0, 255, 3)))
    n = r.integers(-14, 14, (h, w, 1))
    return Image.fromarray(np.clip(np.asarray(im).astype(int) + n, 0, 255).astype(np.uint8))


def jpg(im, q=90, **k):
    b = io.BytesIO(); im.save(b, "JPEG", quality=q, **k); return b.getvalue()


def add(key, data, name, dur=0, t=None, shows=None, **k):  # shows: the same picture in a format this script can open
    if dur:
        open(D + "/v.mp4", "wb").write(data)
        fr = subprocess.run(["ffmpeg", "-v", "error", "-i", D + "/v.mp4", "-frames:v", "1", "-f", "image2pipe", "-c:v", "png", "-"], capture_output=True).stdout
        im = Image.open(io.BytesIO(fr))
    else:
        from PIL import ImageOps
        im = ImageOps.exif_transpose(Image.open(io.BytesIO(shows or data)))
    ITEMS[key] = dict(key=key, data=data, im=im.convert("RGB"), name=name, dur=dur, t=t or T0 + len(ITEMS) * 86400000, tz=19800000,
                      dedup="d" + hashlib.sha1(data + key.encode()).hexdigest()[:20], fav=False, text="", albums=[], live=False, owned=True, arch=False, **k)
    return ITEMS[key]


a = scene(1)
add("A1", jpg(a), "a.jpg", t=T0); add("A2", jpg(a.resize((1500, 1000)), 80), "a-small.jpg", t=T0 + 1000)
b = a.copy(); ImageDraw.Draw(b).ellipse([1300, 800, 1500, 1000], fill=(255, 255, 255)); add("A3", jpg(b, 85), "a-other.jpg", t=T0 + 2000)
c = scene(2); add("B1", jpg(c, 98), "b.jpg"); add("B2", jpg(c.resize((1500, 1000))), "b-small.jpg")
add("BLUR", jpg(scene(3).filter(ImageFilter.GaussianBlur(45))), "blur.jpg"); add("SHOT", jpg(scene(4, 1080, 2340)), "Screenshot_1.jpg")
e = Image.Exif(); e[274], e[271] = 6, "Cam"; e[0x8769] = {36867: "2023:07:22 10:00:00"}; e[0x8825] = {1: "N", 2: (10.0, 20.0, 30.0)}
i = add("BIG", jpg(scene(5, 6000, 4000), 98, exif=e.tobytes(), icc_profile=open("/System/Library/ColorSync/Profiles/Display P3.icc", "rb").read()), "big.jpg"); i.update(fav=True, text="Our trip", albums=["AL"])
add("BIG2", jpg(scene(6, 5000, 4000), 98), "big2.jpg"); add("BIG3", jpg(scene(7, 5000, 4000), 98), "big3.jpg")["live"] = True
add("OTHER", jpg(scene(8)), "theirs.jpg")["owned"] = False
subprocess.run(["ffmpeg", "-v", "error", "-y", "-f", "lavfi", "-i", "testsrc2=s=1920x1080:r=30,noise=alls=40:allf=t", "-f", "lavfi", "-i", "sine", "-t", "5",
                "-c:v", "libx264", "-preset", "ultrafast", "-b:v", "50M", "-minrate", "50M", "-maxrate", "50M", "-bufsize", "50M", "-pix_fmt", "yuv420p", "-c:a", "aac", D + "/src.mp4"], check=True)
add("VID", open(D + "/src.mp4", "rb").read(), "v.mp4", dur=5000)

for n in (1, 2, 3):  # a stack of photos that do not look alike; only S1 is in the library list
    add("S%d" % n, jpg(scene(19 + n, 1200, 800)), "s%d.jpg" % n, t=T0 - 5 * 86400000 - n)["stack"] = "st_1"


if os.environ.get("FORMATS"):  # an iPhone photo, a live one, a plain PNG, a see-through PNG, and a format that is left alone
    P3 = open("/System/Library/ColorSync/Profiles/Display P3.icc", "rb").read()
    x = Image.Exif(); x[274], x[271], x[272] = 6, "Apple", "iPhone 12"; x[0x8769] = {36867: "2022:01:02 03:04:05"}; x[0x8825] = {1: "N", 2: (10.0, 20.0, 30.0)}
    def heic(seed):
        j = jpg(scene(seed, 4032, 3024), 97, exif=x.tobytes(), icc_profile=P3); open(D + "/h.jpg", "wb").write(j)
        subprocess.run(["sips", "-s", "format", "heic", "-s", "formatOptions", "90", D + "/h.jpg", "--out", D + "/h.heic"], check=True, capture_output=True)
        return open(D + "/h.heic", "rb").read(), j
    def png(im, **k): b = io.BytesIO(); im.save(b, "PNG", **k); return b.getvalue()
    h, j = heic(41); add("H1", h, "IMG_1.HEIC", shows=j).update(fav=True, text="From the phone", albums=["AL"]); h, j = heic(42); add("H2", h, "IMG_2.HEIC", shows=j)["live"] = True
    add("P1", png(scene(43, 1600, 1200), icc_profile=P3), "drawing.png"); c = scene(44, 1600, 1200).convert("RGBA"); c.putpixel((5, 900), (0, 0, 0, 0)); add("P2", png(c), "cutout.png")
    b = io.BytesIO(); scene(45, 1600, 1200).save(b, "WEBP", lossless=True, method=0); add("W1", b.getvalue(), "web.webp")

for n in range(int(os.environ.get("BULK", 0))):  # speed test: many items sharing a few pictures
    src = ITEMS[["A1", "B1", "BLUR", "SHOT"][n % 4]]
    ITEMS["Z%d" % n] = dict(src, key="Z%d" % n, dedup="z%d" % n, t=T0 - n * 86400000)
THUMBS = {}


def album(k): return [k, None, None, None, None, None, None, {"72930366": [None, "Album " + k, None, 1, MODE.get("shared", False)]}]
def extra(i):
    x = {"1": [1]}
    if i["fav"]: x["163238866"] = [1]
    if i["dur"]: x["76647426"] = [i["dur"]]
    if i["live"]: x["146008172"] = [1, 1500]
    if i.get("stack"): x["119286562"] = [0, False, i["stack"], None, [i["stack"], None, None, 3]]
    if i["key"] in TRASH: x["225032867"] = [123]
    return x
def row(i):
    return [i["key"], ["https://lh3.googleusercontent.com/p/" + i["key"], i["im"].width, i["im"].height], i["t"], i["dedup"], i["tz"], i["t"], None,
            [[1]] if i["owned"] else [[27]], None, None, None, None, None, i["arch"], extra(i)]
def top(i): return not i.get("stack") or i["key"] == min(k for k, j in ITEMS.items() if j.get("stack") == i["stack"] and k not in TRASH)
def listed(i):  # the real list says nothing about stacks; the size request does
    r = row(i); r[-1].pop("119286562", None); return r
live = lambda: sorted((i for i in ITEMS.values() if i["key"] not in TRASH and top(i)), key=lambda i: -i["t"])
by = lambda d: [i for i in ITEMS.values() if i["dedup"] == d]


def rpc(id, q):
    if id == "lcxiM":
        if MODE.get("weird"): return [[["x", 5]]]
        n = int(q[0] or 0); L = live(); return [[listed(i) for i in L[n:n + 6]], str(n + 6) if n + 6 < len(L) else None, "0"]
    if id == "EzwWhf": return [None] * 6 + [[12 * 2 ** 30, 15 * 2 ** 30, None, 11 * 2 ** 30]]
    if id == "EWgK9e":
        return [[None, [[k[0], [None, None, "", ITEMS[k[0]]["name"], None, None, 0, 0, 0, len(ITEMS[k[0]]["data"]), 100] + [None] * 13 + [[ITEMS[k[0]]["stack"], 1, None, 3] if ITEMS[k[0]].get("stack") else None] + [[1, len(ITEMS[k[0]]["data"]), 2]]] for k in q[0][0][0]]]]
    if id == "wgZjtc": return None if MODE.get("nostack") else [None, None, [row(i) for i in ITEMS.values() if i.get("stack") == q[0] and i["key"] not in TRASH], q[0]]
    if id == "fDcn4b":
        i = ITEMS[q[0]]; e = [None] * 32
        e[0], e[1], e[2], e[3], e[4], e[5], e[6], e[7], e[11] = i["key"], i["text"], i["name"], i["t"], i["tz"], len(i["data"]), i["im"].width, i["im"].height, i["dedup"]
        e[12], e[19], e[30] = [], [album(k) for k in i["albums"]], [1, len(i["data"]), 2]; return [e]
    if id == "VrseUb":
        i = ITEMS[q[0]]; u = "https://video-downloads.googleusercontent.com/o/" + i["key"]; return [row(i), u, None, None, None, None, None, u]
    if id == "zy0IHe": return [[row(ITEMS[k]) for k in reversed(TRASH)], None]
    if id == "XwAOJf":
        for d in q[2]:
            for i in ([j for i in by(d) for j in ITEMS.values() if j is i or MODE.get("wholestack") and q[1] == 1 and i.get("stack") and j.get("stack") == i["stack"]]):
                if q[1] == 1 and not MODE.get("notrash"): TRASH.append(i["key"]); LOG.append("trash " + i["key"])
                if q[1] == 3 and i["key"] in TRASH: TRASH.remove(i["key"]); LOG.append("restore " + i["key"])
        return [[]]
    if id == "mdpdU":
        tok, name, ts = q[0][0]; data = SESS.pop(tok); UP["now"].discard(tok);
        if MODE.get("jam"): UP["jam"] = time.time() + 4
        key = "N%d" % next(NEW); dur = 5000 if name.endswith("mp4") else 0
        if MODE.get("wrongpic"): data = jpg(scene(99)); 
        add(key, data, name, dur=dur, t=ts + 7200000); ITEMS[key]["tz"] = 0; LOG.append("upload " + key); return [[[None, row(ITEMS[key])]]]
    one = lambda d: by(d)[0]
    if id == "DaSgWe":
        for d, t, z in q[0]: one(d).update(t=t * 1000 + T0 % 1000, tz=z * 1000)
    elif id == "AQNOFd": one(q[2])["text"] = q[1]
    elif id == "Ftfh0": one(q[0][0][1])["fav"] = True
    elif id == "E1Cajb":
        if MODE.get("noalbum"): return []
        ITEMS[q[0][0]]["albums"].append(q[1])
    else: return None
    return [1]


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): pass
    def send(self, b, kind="text/html", code=200, **h):
        b = b if isinstance(b, bytes) else b.encode()
        self.send_response(code); self.send_header("Content-Type", kind); self.send_header("Content-Length", str(len(b)))
        for k, v in h.items(): self.send_header(k.replace("_", "-"), v)
        self.end_headers(); self.wfile.write(b)
    def do_GET(self):
        p = urllib.parse.urlsplit(self.path).path
        if p == "/log": return self.send(json.dumps(dict(most=UP["most"], log=LOG, trash=TRASH, items={k: dict(name=i["name"], t=i["t"], tz=i["tz"], fav=i["fav"], text=i["text"], albums=i["albums"], size=len(i["data"]), w=i["im"].width, h=i["im"].height) for k, i in ITEMS.items()})))
        if p.startswith("/mode/"): k, v = p[6:].split("="); MODE[k] = v == "1"; return self.send("ok")
        if p.startswith("/raw/"): return self.send(ITEMS[p[5:]]["data"])
        if p.startswith("/p/"):
            if "=d" in p:
                if MODE.get("nobackup"): return self.send("", code=403)
                return self.send(ITEMS[p[3:].split("=")[0]]["data"], "image/jpeg")
            if "=w" not in p: return self.send("", code=403)
            k, _, s = p[3:].partition("=w"); im = ITEMS[k]["im"]; n = int(s.split("-")[0]); time.sleep(float(os.environ.get("DELAY", 0)))
            if time.time() < UP["jam"]: return self.send("", code=429)
            if MODE.get("busy") and np.random.random() < .15: return self.send("", code=429)
            if (id(im), n) not in THUMBS: c = im.copy(); c.thumbnail((n, n)); THUMBS[id(im), n] = jpg(c, 85)
            return self.send(THUMBS[id(im), n], "image/jpeg")
        if p.startswith("/o/") and MODE.get("nodownload"): return self.send("", code=403)
        if p.startswith("/o/"): time.sleep(LAG * 4); return self.send(ITEMS[p[3:]]["data"], "application/octet-stream")
        self.send("<!doctype html><title>Photos</title><script>window.WIZ_global_data=%s</script>" % json.dumps(dict(SNlM0e="at", eptZe="/u/3/_/PhotosUi/", oPEP7c="test@example.com", FdrFJe="1", cfb2h="b")))
    def do_POST(self):
        time.sleep(LAG)
        b = self.rfile.read(int(self.headers.get("Content-Length") or 0)); u = urllib.parse.urlsplit(self.path); c = self.headers.get("X-Goog-Upload-Command", "")
        if c == "start":
            if MODE.get("slow"): time.sleep(3)
            if MODE.get("full"): return self.send("", code=429)
            if MODE.get("noupload"): return self.send("", code=403)
            s = "s_%d" % time.time_ns(); SESS[s] = b""; UP["now"].add(base64.b64encode(s.encode()).decode()); UP["most"] = max(UP["most"], len(UP["now"])); return self.send("", X_Goog_Upload_Url="https://photos.google.com/up/" + s)
        if u.path.startswith("/up/"):
            s = u.path[4:]; assert int(self.headers["X-Goog-Upload-Offset"]) == len(SESS[s]); SESS[s] += b; last = "finalize" in c
            if last: SESS[base64.b64encode(s.encode()).decode()] = SESS.pop(s)
            return self.send(s, X_Goog_Upload_Status="final" if last else "active")
        if not u.path.endswith("batchexecute"): return self.send("", code=404)
        q = urllib.parse.parse_qs(b.decode()); id, body = json.loads(q["f.req"][0])[0][0][:2]
        try: r = rpc(id, json.loads(body))
        except Exception as e: r = None; print('fake', id, body[:120], type(e).__name__, e, file=sys.stderr, flush=True)
        env = ["wrb.fr", id, json.dumps(r) if r is not None else None, None, None, None if r is not None else [5], "generic"]
        self.send(")]}'\n\n123\n" + json.dumps([env]) + "\n25\n[[\"e\",4]]\n", "application/json")


class Quiet(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, address):  # Firefox's own background requests do not trust the test certificate
        if not isinstance(sys.exc_info()[1], (ssl.SSLError, ConnectionError)):
            super().handle_error(request, address)


s = Quiet(("127.0.0.1", 8443 + int(os.environ.get("SLOT", 0))), H)
x = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER); x.load_cert_chain(D + "/c.pem", D + "/k.pem"); s.socket = x.wrap_socket(s.socket, server_side=True)
print("UP", flush=True); s.serve_forever()
