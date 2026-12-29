# Draws the statusboard icons: one lit push-button in a black bezel on a hospital green steel
# panel (the 1980s control room look, 29/12/26). Green stays this app's own icon colour, so it is
# still told apart by colour first, and the lit square is the shape. Maskable keeps everything
# inside the 80 % safe zone. The sizes Windows shows (16 to 64 px in the taskbar, Start menu,
# window and browser tab) are each drawn for that size, on whole pixels: no screws, no rim, a
# bigger button.
#   python3 tools/icons.py icons                    the app's own files
#   python3 tools/icons.py icons statusboard.ico    also one Windows .ico for a shortcut
import io
import struct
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
def small(size):
    # frame and bezel in whole pixels, so the edges stay sharp on a taskbar
    frame, bezel = {16: (2, 1), 24: (3, 2), 32: (4, 3), 48: (6, 5), 64: (8, 6)}[size]
    k = 8
    S = size * k
    im = Image.new('RGBA', (S, S), (0, 0, 0, 0))
    d = ImageDraw.Draw(im)
    d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * .16), fill=PANEL)
    a = frame * k
    d.rounded_rectangle([a, a, S - a - 1, S - a - 1], radius=int(S * .08), fill=BLACK)
    m = (frame + bezel) * k
    n = S - 2 * m
    cap = Image.new('L', (n, n), 0)
    ImageDraw.Draw(cap).rounded_rectangle([0, 0, n - 1, n - 1], radius=int(n * .08), fill=255)
    im.paste(glow(n), (m, m), cap)
    return im.resize((size, size), Image.BOX)
def ico(path):
    # 16 to 64 px as plain bitmaps, which every Windows dialog reads, and 256 px as PNG
    parts = []
    for size in (16, 24, 32, 48, 64):
        im = small(size)
        rows = b''.join(im.crop((0, y, size, y + 1)).tobytes('raw', 'BGRA') for y in range(size - 1, -1, -1))
        mask = bytes(((size + 31) // 32) * 4 * size)
        parts.append((size, struct.pack('<IiiHHIIiiII', 40, size, size * 2, 1, 32, 0, len(rows) + len(mask), 0, 0, 0, 0) + rows + mask))
    png = io.BytesIO()
    draw(256, 0.17, True).save(png, 'PNG')
    parts.append((256, png.getvalue()))
    at = 6 + 16 * len(parts)
    head = struct.pack('<HHH', 0, 1, len(parts))
    for size, data in parts:
        head += struct.pack('<BBBBHHII', size % 256, size % 256, 0, 0, 1, 32, len(data), at)
        at += len(data)
    with open(path, 'wb') as f: f.write(head + b''.join(data for _, data in parts))
if __name__ == '__main__':
    out = sys.argv[1]
    for size in (16, 24, 32, 48, 64): small(size).save(f'{out}/icon-panel-{size}.png')
    for size in (96, 128, 192, 256, 512): draw(size, 0.17, True).save(f'{out}/icon-panel-{size}.png')
    draw(512, 0.25, False).save(f'{out}/icon-panel-maskable-512.png')
    draw(180, 0.18, False).convert('RGB').save(f'{out}/apple-touch-icon-panel.png')
    if len(sys.argv) > 2: ico(sys.argv[2])
