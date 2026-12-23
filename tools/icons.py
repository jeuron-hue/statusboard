# Draws the statusboard icons: a forest green tile with a 2 x 2 board of cards, three cream
# and one amber (the card that needs you). Green and the card grid were picked on 21/12/26 so the
# icon no longer looks like the navy or teal list-line icons beside it on Gary's taskbar (Claude
# rig, Market list). Each app keeps its own icon colour (version-release skill). Maskable keeps
# everything inside the 80 % safe zone.
import sys
from PIL import Image, ImageDraw
out = sys.argv[1]
GROUND = (0x2E, 0x7D, 0x4F)   # forest green, Lab Book's green
CARD = (0xF7, 0xF3, 0xE6)     # cream
KEY = (0xF2, 0xB2, 0x1B)      # amber, the one card that needs you
def draw(size, inset, rounded):
    S = size * 4
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if rounded: d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.18), fill=GROUND)
    else: d.rectangle([0, 0, S, S], fill=GROUND)
    x0 = S * inset; w = S - 2 * x0
    gap = w * 0.12; c = (w - gap) / 2
    for row in range(2):
        for col in range(2):
            x = x0 + col * (c + gap); y = x0 + row * (c + gap)
            d.rounded_rectangle([x, y, x + c, y + c], radius=int(c * 0.16), fill=KEY if (row, col) == (0, 0) else CARD)
    return im.resize((size, size), Image.LANCZOS)
draw(192, 0.22, True).save(f'{out}/icon-green-192.png')
draw(512, 0.22, True).save(f'{out}/icon-green-512.png')
draw(512, 0.28, False).save(f'{out}/icon-green-maskable-512.png')
draw(180, 0.22, False).convert('RGB').save(f'{out}/apple-touch-icon-green.png')
