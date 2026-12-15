# Draws the statusboard icons: a navy tile with four status bars (needs you, blocked,
# on track, idle) in the Signal colours. Maskable keeps everything inside the 80 % safe zone.
import sys
from PIL import Image, ImageDraw
out = sys.argv[1]
BAND = (0x1F, 0x3A, 0x5F); EDGE = (0x8A, 0xB4, 0xF8)
BARS = [((0x8A, 0xB4, 0xF8), 0.86), ((0xF6, 0xAD, 0x55), 0.62), ((0x4A, 0xDE, 0x80), 0.74), ((0xAA, 0xB2, 0xBD), 0.46)]
def draw(size, inset, rounded):
    S = size * 4
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if rounded: d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.18), fill=BAND)
    else: d.rectangle([0, 0, S, S], fill=BAND)
    x0 = S * inset; w = S - 2 * x0
    top = S * inset; h = S - 2 * top
    bh = h / 4 * 0.58; gap = (h - 4 * bh) / 3
    for i, (col, frac) in enumerate(BARS):
        y = top + i * (bh + gap)
        d.rounded_rectangle([x0, y, x0 + bh * 0.55, y + bh], radius=int(bh * 0.18), fill=EDGE if i == 0 else col)
        d.rounded_rectangle([x0 + bh * 0.85, y, x0 + bh * 0.85 + (w - bh * 0.85) * frac, y + bh], radius=int(bh * 0.18), fill=col)
    return im.resize((size, size), Image.LANCZOS)
draw(192, 0.2, True).save(f'{out}/icon-192.png')
draw(512, 0.2, True).save(f'{out}/icon-512.png')
draw(512, 0.27, False).save(f'{out}/icon-maskable-512.png')
draw(180, 0.2, False).convert('RGB').save(f'{out}/apple-touch-icon.png')
