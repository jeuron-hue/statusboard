# Draws the statusboard icons: one lit push-button in a black bezel on a hospital green steel
# panel (the 1980s control room look, 29/12/26). Green stays this app's own icon colour, so it is
# still told apart by colour first, and the lit square is the shape. The bezel and button are the
# whole picture at 48 px; the four screws only show at large sizes. Maskable keeps everything
# inside the 80 % safe zone.
import sys
from PIL import Image, ImageDraw
PANEL = (0x4E, 0x9A, 0x76)    # hospital green, a shade stronger than the page's wall
EDGE_HI, EDGE_LO = (0x86, 0xC4, 0xA4), (0x2C, 0x66, 0x4B)
BLACK = (0x15, 0x18, 0x13)
HOT, LIT, RIM = (0xFF, 0xFB, 0xE2), (0xFF, 0xD8, 0x4D), (0xF0, 0xA0, 0x1C)
SCREW, SLOT = (0xD6, 0xDC, 0xC8), (0x2C, 0x4A, 0x3A)
def mix(a, b, t): return tuple(round(x + (y - x) * t) for x, y in zip(a, b))
def glow(n):
    # light from behind the cap: hot centre, amber rim
    small = 128
    im = Image.new('RGB', (small, small))
    px = im.load()
    for y in range(small):
        for x in range(small):
            dx, dy = (x + .5) / small * 2 - 1, (y + .5) / small * 2 - 1
            r = min(1, ((abs(dx) ** 3 + abs(dy) ** 3) ** (1 / 3)))
            px[x, y] = mix(HOT, LIT, r / .6) if r < .6 else mix(LIT, RIM, (r - .6) / .4)
    return im.resize((n, n), Image.BICUBIC)
def draw(size, inset, rounded):
    S = size * 4
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    if rounded:
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.18), fill=EDGE_LO)
        d.rounded_rectangle([0, 0, S - 1, int(S * 0.975)], radius=int(S * 0.18), fill=EDGE_HI)
        d.rounded_rectangle([int(S * .02), int(S * .025), int(S * .98), int(S * .965)], radius=int(S * 0.165), fill=PANEL)
    else: d.rectangle([0, 0, S, S], fill=PANEL)
    a, b = S * inset, S * (1 - inset)
    w = b - a
    if rounded:
        for x in (.1, .9):
            for y in (.1, .9):
                r = S * .03
                d.ellipse([S * x - r, S * y - r, S * x + r, S * y + r], fill=SCREW)
                d.line([S * x - r * .7, S * y + r * .45, S * x + r * .7, S * y - r * .45], fill=SLOT, width=int(S * .012))
    d.rounded_rectangle([a, a, b, b], radius=int(w * .16), fill=BLACK)
    m = w * .125
    n = int(w - 2 * m)
    cap = Image.new('L', (n, n), 0)
    ImageDraw.Draw(cap).rounded_rectangle([0, 0, n - 1, n - 1], radius=int(n * .1), fill=255)
    im.paste(glow(n), (int(a + m), int(a + m)), cap)
    return im.resize((size, size), Image.LANCZOS)
if __name__ == '__main__':
    out = sys.argv[1]
    draw(192, 0.17, True).save(f'{out}/icon-panel-192.png')
    draw(512, 0.17, True).save(f'{out}/icon-panel-512.png')
    draw(512, 0.25, False).save(f'{out}/icon-panel-maskable-512.png')
    draw(180, 0.18, False).convert('RGB').save(f'{out}/apple-touch-icon-panel.png')
