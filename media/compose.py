"""Turns the frames from record.mjs into the captioned 1920x1080 video.

    python3 media/compose.py FRAMES_DIR OUT.mp4

Adds the camera moves, the mouse pointer and the captions, and writes OUT.srt next to the video.
Needs Pillow and ffmpeg. The caption font is Avenir Next (macOS); set CAPTION_FONT for another one.
"""
import functools
import json
import math
import os
import subprocess
import sys

from PIL import Image, ImageDraw, ImageFont

SRC, OUT = sys.argv[1], sys.argv[2]
W, H = 1920, 1080
PAGE_H = 890  # the page; the caption band fills the rest
INK, WHITE = (23, 32, 74), (255, 255, 255)
FONT = os.environ.get("CAPTION_FONT", "/System/Library/Fonts/Avenir Next.ttc")
SIZE = 46
MAX_TEXT = 1640

data = json.load(open(os.path.join(SRC, "timeline.json")))
FPS = data["fps"]
VW, VH = data["view"]["width"], data["view"]["height"]


def load_font(size):
    if not FONT.endswith(".ttc"):
        return ImageFont.truetype(FONT, size)
    for i in range(20):
        try:
            f = ImageFont.truetype(FONT, size, index=i)
        except OSError:
            break
        if f.getname()[1] == "Demi Bold":
            return f
    raise SystemExit("Avenir Next Demi Bold not found; set CAPTION_FONT")


font = load_font(SIZE)


@functools.lru_cache(maxsize=4)
def page_image(name):
    im = Image.open(os.path.join(SRC, "img", name)).convert("RGB")
    im.load()
    return im


def wrap(text):
    """One line if it fits, otherwise two lines of similar length."""
    if font.getlength(text) <= MAX_TEXT:
        return [text]
    words = text.split()
    splits = [(" ".join(words[:i]), " ".join(words[i:])) for i in range(1, len(words))]
    best = min(splits, key=lambda s: max(font.getlength(s[0]), font.getlength(s[1])))
    if max(map(font.getlength, best)) > MAX_TEXT:
        raise SystemExit(f"caption too long: {text}")
    return list(best)


@functools.lru_cache(maxsize=64)
def band(text):
    im = Image.new("RGB", (W, H - PAGE_H), INK)
    d = ImageDraw.Draw(im)
    lines = wrap(text) if text else []
    step = 62
    y = (H - PAGE_H) / 2 - step * (len(lines) - 1) / 2
    for i, line in enumerate(lines):
        d.text((W / 2, y + i * step), line, font=font, fill=WHITE, anchor="mm")
    return im


def make_pointer(scale=2.0, over=4):
    """A plain arrow, white edge, drawn large and reduced for smooth edges."""
    pts = [(0, 0), (0, 17), (4, 13.2), (6.8, 19.6), (9.6, 18.4), (6.9, 12.2), (12.4, 12.2)]
    k = scale * over
    size = (int(18 * k), int(26 * k))
    im = Image.new("RGBA", size, (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    p = [((x + 2) * k, (y + 2) * k) for x, y in pts]
    d.line(p + [p[0], p[1]], fill=(255, 255, 255, 255), width=int(2.6 * k), joint="curve")
    d.polygon(p, fill=(12, 15, 31, 255))
    return im.resize((size[0] // over, size[1] // over), Image.LANCZOS), 2 * scale


POINTER, TIP = make_pointer()


def render(entry):
    cx, cy, z = entry["cam"]
    im = page_image(entry["img"])
    sx, sy = im.width / VW, im.height / VH
    w, h = VW / z, VH / z
    x0, y0 = min(max(cx - w / 2, 0), VW - w), min(max(cy - h / 2, 0), VH - h)
    box = (x0 * sx, y0 * sy, min((x0 + w) * sx, im.width), min((y0 + h) * sy, im.height))
    view = im.resize((W, PAGE_H), Image.LANCZOS, box=box)
    if entry.get("cur"):
        px, py = (entry["cur"][0] - x0) * W / w, (entry["cur"][1] - y0) * PAGE_H / h
        if "ring" in entry:
            r = 14 + 60 * entry["ring"]
            o = Image.new("RGBA", (200, 200), (0, 0, 0, 0))
            ImageDraw.Draw(o).ellipse((100 - r, 100 - r, 100 + r, 100 + r), outline=(43, 61, 168, 230), width=5)
            view.paste(o, (int(px - 100), int(py - 100)), o)
        view.paste(POINTER, (round(px - TIP), round(py - TIP)), POINTER)
    frame = Image.new("RGB", (W, H), INK)
    frame.paste(view, (0, 0))
    frame.paste(band(entry["cap"]), (0, PAGE_H))
    return frame


# ---------- captions as a subtitle file, with a reading-speed check ----------
cues, at = [], 0
for e in data["timeline"]:
    if e["cap"]:
        if cues and cues[-1][2] == e["cap"] and cues[-1][1] == at:
            cues[-1][1] = at + e["n"]
        else:
            cues.append([at, at + e["n"], e["cap"]])
    at += e["n"]
total = at
if "--captions-only" in sys.argv:
    for a, b, t in cues:
        print(f"{a / FPS:6.1f} {(b - a) / FPS:5.1f}s {len(t) / ((b - a) / FPS):5.1f} chars/s  {t}")
    raise SystemExit(f"total {total / FPS:.1f} s")
slow = [c for c in cues if (c[1] - c[0]) / FPS < max(2.4, len(c[2]) / 15)]
if slow:
    raise SystemExit("too fast to read: " + "; ".join(f"{(b - a) / FPS:.1f}s {t}" for a, b, t in slow))


def stamp(f):
    ms = round(f * 1000 / FPS)
    return f"{ms // 3600000:02}:{ms // 60000 % 60:02}:{ms // 1000 % 60:02},{ms % 1000:03}"


with open(os.path.splitext(OUT)[0] + ".srt", "w") as f:
    for i, (a, b, t) in enumerate(cues, 1):
        f.write(f"{i}\n{stamp(a)} --> {stamp(b)}\n{t}\n\n")

# ---------- video ----------
enc = subprocess.Popen(
    ["ffmpeg", "-y", "-loglevel", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", f"{W}x{H}", "-r", str(FPS), "-i", "-",
     "-f", "lavfi", "-i", "anullsrc=channel_layout=stereo:sample_rate=48000",
     "-vf", "scale=out_color_matrix=bt709:out_range=tv,format=yuv420p",
     "-c:v", "libx264", "-profile:v", "high", "-crf", "17", "-preset", "medium", "-threads", "2", "-g", "60",
     "-colorspace", "bt709", "-color_primaries", "bt709", "-color_trc", "bt709", "-color_range", "tv",
     "-c:a", "aac", "-b:a", "96k", "-shortest", "-movflags", "+faststart", OUT],
    stdin=subprocess.PIPE,
)
last_key, last = None, None
blend_from, blend_left, blend_n = None, 0, 0
done = 0
for e in data["timeline"]:
    if e.get("fade") and last is not None:
        blend_from, blend_left, blend_n = last, e["fade"], e["fade"]
    key = json.dumps({k: v for k, v in e.items() if k not in ("n", "fade")}, sort_keys=True)
    if key != last_key:
        new = render(e)
        last_key = key
        raw = new.tobytes()
    for _ in range(e["n"]):
        if blend_left:
            t = 1 - blend_left / (blend_n + 1)
            t = 0.5 - 0.5 * math.cos(math.pi * t)
            enc.stdin.write(Image.blend(blend_from, new, t).tobytes())
            blend_left -= 1
        else:
            enc.stdin.write(raw)
        done += 1
    last = new
enc.stdin.close()
if enc.wait():
    raise SystemExit("ffmpeg failed")
print(f"{OUT}: {done} frames, {done / FPS:.1f} s")
