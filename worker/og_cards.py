"""Draws worker/public/brand/og/<page>.png, the picture a link to a page shows when somebody shares it.

    pip install pillow fonttools brotli
    python worker/og_cards.py

The words are the page's own og:title and the start of its og:description, or `card` in cause.json,
so run it again after changing one of them. The site's fonts have no Chinese: a page in Chinese is drawn
with Microsoft JhengHei, and left as it is on a computer without that font. tests/test_front.mjs checks that every page has its picture.
"""
import glob
import html
import io
import json
import os
import re

from fontTools.ttLib import TTFont
from PIL import Image, ImageDraw, ImageFont

HERE = os.path.dirname(os.path.abspath(__file__))
PUBLIC = os.path.join(HERE, "public")
WIDTH, HEIGHT, PAD = 1200, 630, 76
NAVY, SOFT, BLUE = "#0b2545", "#c5d4ea", "#4aa8ec"
CHINESE = [os.path.join(os.environ.get("WINDIR", ""), "Fonts", name) for name in ("msjhbd.ttc", "msjh.ttc")]


def face(file, weight):
    plain = io.BytesIO()
    font = TTFont(os.path.join(PUBLIC, "brand", "fonts", file))
    font.flavor = None
    font.save(plain)

    def at(size):
        plain.seek(0)
        made = ImageFont.truetype(io.BytesIO(plain.read()), size)
        made.set_variation_by_axes([weight])
        return made
    return at


def wrap(text, font, width):
    if re.search("[\u4e00-\u9fff]", text):  # breaks between any two characters, but not before a mark or inside a number or word
        lines = [""]
        for part in re.findall(r"(?:[\w-]*[A-Za-z0-9][A-Za-z0-9-]*|.)[，。：、！？）]*", text, re.A):
            if lines[-1] and font.getlength(lines[-1] + part) > width:
                lines.append("")
            lines[-1] += part if lines[-1] else part.lstrip()
        return lines
    lines = [""]
    for word in text.split():
        longer = (lines[-1] + " " + word).strip()
        if lines[-1] and font.getlength(longer) > width:
            lines.append(word)
        else:
            lines[-1] = longer
    return lines


def words(page):
    with open(os.path.join(PUBLIC, page + ".html"), encoding="utf-8") as f:
        text = f.read()
    title, about = (html.unescape(re.search(r'property="og:%s" content="([^"]*)"' % key, text)[1]) for key in ("title", "description"))
    cause = os.path.join(HERE, "..", "causes", page, "cause.json")
    if os.path.exists(cause):
        with open(cause, encoding="utf-8") as f:
            about = json.load(f).get("card") or about
    return title, about


def sentences(text, font, width, most):
    """As many whole sentences as fit; the first one is cut if it is too long by itself."""
    kept = ""
    for part in re.split(r"(?<=[.?!]) (?=[A-Z])", text):
        longer = (kept + " " + part).strip()
        if len(wrap(longer, font, width)) > most:
            break
        kept = longer
    if kept:
        return wrap(kept, font, width)
    lines = wrap(text, font, width)[:most]
    while font.getlength(lines[-1] + "...") > width:
        lines[-1] = lines[-1].rsplit(" ", 1)[0]
    lines[-1] = lines[-1].rstrip(",;:") + "..."
    return lines


def main():
    head, body = face("space-grotesk-v22.woff2", 700), face("inter-v21.woff2", 500)
    logo = Image.open(os.path.join(PUBLIC, "brand", "logo-dark.png")).convert("RGBA")
    logo = logo.resize((264, 70), Image.LANCZOS)
    os.makedirs(os.path.join(PUBLIC, "brand", "og"), exist_ok=True)
    width = WIDTH - 2 * PAD
    for path in sorted(glob.glob(os.path.join(PUBLIC, "*.html"))):
        page = os.path.basename(path)[:-5]
        if page in ("old-blue", "how-many-founders", "privacy"):  # these keep a picture of their own, or the logo
            continue
        title, about = words(page)
        big, plain = head, body
        if re.search("[\u4e00-\u9fff]", title):
            if not all(map(os.path.exists, CHINESE)):
                print(page, "left as it is: no Chinese font")
                continue
            big, plain = (lambda size, file=file: ImageFont.truetype(file, size) for file in CHINESE)
        image = Image.new("RGB", (WIDTH, HEIGHT), NAVY)
        image.paste(logo, (PAD, 60), logo)
        draw = ImageDraw.Draw(image)
        for size in range(88, 51, -4):
            font = big(size)
            lines = wrap(title, font, width)
            if len(lines) <= 2:
                break
        small = plain(34)
        rest = sentences(about, small, width, 3)
        step = round(size * 1.12)
        y = HEIGHT - 70 - 48 * len(rest) - 34 - step * len(lines)
        for line in lines:
            draw.text((PAD, y), line, font=font, fill="white")
            y += step
        y += 34
        for line in rest:
            draw.text((PAD, y), line, font=small, fill=SOFT)
            y += 48
        draw.rectangle((0, HEIGHT - 12, WIDTH, HEIGHT), fill=BLUE)
        image.quantize(64).save(os.path.join(PUBLIC, "brand", "og", page + ".png"), optimize=True)
        print(page)


if __name__ == "__main__":
    main()
