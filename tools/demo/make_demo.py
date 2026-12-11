"""Scripted ThumbMaster demo: drives the real app in headless Chromium at iPhone width,
composes each step onto a 1080x1920 frame with cartoon speech bubbles and tap markers,
and writes frames + an ffmpeg concat list (file, duration). See tools/demo/README.md."""
import asyncio, io, os, sys, base64
from pathlib import Path
from playwright.async_api import async_playwright
from PIL import Image, ImageDraw, ImageFont

REPO = Path(__file__).resolve().parents[2]
WORK = Path(os.environ.get('DEMO_WORK', '/tmp/tm-demo'))
OUT = str(WORK / 'frames')
SAMPLE = str(REPO / 'samples' / 'IMG_2536.JPEG')
URL = os.environ.get('DEMO_URL', 'http://localhost:8765/index.html')
VW, VH, DPR = 390, 790, 2.4          # app viewport (css px); screenshot = 936 x 1896
FW, FH = 1080, 1920                  # output frame
OX, OY = (FW - round(VW * DPR)) // 2, (FH - round(VH * DPR)) // 2
BG = (17, 17, 17)
FONT = ImageFont.truetype(str(REPO / 'fonts' / 'Montserrat-Bold.woff'), 50)
FONT_BIG = ImageFont.truetype(str(REPO / 'fonts' / 'Montserrat-Black.woff'), 92)
FONT_MID = ImageFont.truetype(str(REPO / 'fonts' / 'Montserrat-Bold.woff'), 54)

os.makedirs(OUT, exist_ok=True)
frames = []  # (path, seconds)
ONLY = set(sys.argv[1:])  # optional: only save these frame indexes (for previews)


def fx(x): return OX + x * DPR
def fy(y): return OY + y * DPR


def wrap(draw, text, font, maxw):
    lines = []
    for para in text.split('\n'):
        cur = ''
        for w in para.split(' '):
            t = (cur + ' ' + w).strip()
            if draw.textlength(t, font=font) <= maxw: cur = t
            else:
                if cur: lines.append(cur)
                cur = w
        lines.append(cur)
    return lines


def bubble(img, text, target, prefer='below'):
    """Speech bubble with a tail pointing at target=(x0,y0,x1,y1) in frame px."""
    d = ImageDraw.Draw(img)
    pad, lh, maxw = 34, 64, 820
    lines = wrap(d, text, FONT, maxw)
    tw = max(d.textlength(l, font=FONT) for l in lines)
    bw, bh = int(tw + 2 * pad), int(len(lines) * lh + 2 * pad - 8)
    tx0, ty0, tx1, ty1 = target
    cx = (tx0 + tx1) / 2
    gap = 70
    below_y = ty1 + gap
    above_y = ty0 - gap - bh
    if prefer == 'below' and below_y + bh < FH - 10: by, side = below_y, 'below'
    elif above_y > 10: by, side = above_y, 'above'
    else: by, side = below_y, 'below'
    bx = min(max(cx - bw / 2, 24), FW - 24 - bw)
    # tail
    tip_x = min(max(cx, tx0 + 10), tx1 - 10)
    base_x = min(max(tip_x, bx + 60), bx + bw - 60)
    if side == 'below':
        tip = (tip_x, ty1 + 8); b1 = (base_x - 26, by + 4); b2 = (base_x + 26, by + 4)
    else:
        tip = (tip_x, ty0 - 8); b1 = (base_x - 26, by + bh - 4); b2 = (base_x + 26, by + bh - 4)
    # shadow
    sh = Image.new('RGBA', img.size, (0, 0, 0, 0))
    ImageDraw.Draw(sh).rounded_rectangle((bx + 8, by + 10, bx + bw + 8, by + bh + 10), 36, fill=(0, 0, 0, 110))
    img.alpha_composite(sh)
    d = ImageDraw.Draw(img)
    # box first, then the tail: white wedge that overlaps into the box (hides the box outline
    # between the base points, so no seam), then only the two slanted edges in black.
    d.rounded_rectangle((bx, by, bx + bw, by + bh), 36, fill='white', outline='black', width=6)
    if side == 'below':
        e1, e2, inner = (b1[0], by + 3), (b2[0], by + 3), by + 12
    else:
        e1, e2, inner = (b1[0], by + bh - 3), (b2[0], by + bh - 3), by + bh - 12
    d.polygon([(b1[0] + 3, inner), tip, (b2[0] - 3, inner)], fill='white')
    d.polygon([(e1[0] + 3, e1[1]), tip, (e2[0] - 3, e2[1])], fill='white')
    d.line([e1, tip], fill='black', width=6, joint='curve')
    d.line([e2, tip], fill='black', width=6, joint='curve')
    for p in (e1, e2, tip):
        d.ellipse((p[0] - 3, p[1] - 3, p[0] + 3, p[1] + 3), fill='black')
    for i, l in enumerate(lines):
        w = d.textlength(l, font=FONT)
        d.text((bx + (bw - w) / 2, by + pad + i * lh - 4), l, font=FONT, fill='black')


def tap_mark(img, x, y, r=40):
    ov = Image.new('RGBA', img.size, (0, 0, 0, 0))
    od = ImageDraw.Draw(ov)
    od.ellipse((x - r, y - r, x + r, y + r), fill=(255, 214, 10, 110), outline=(255, 214, 10, 255), width=6)
    od.ellipse((x - 10, y - 10, x + 10, y + 10), fill=(255, 214, 10, 255))
    img.alpha_composite(ov)


class Demo:
    def __init__(self, page):
        self.pg = page
        self.n = 0

    async def rect(self, sel):
        b = await self.pg.locator(sel).first.bounding_box()
        return (fx(b['x']), fy(b['y']), fx(b['x'] + b['width']), fy(b['y'] + b['height']))

    async def shot(self, dur, say=None, at=None, prefer='below', tap=None, overlay=None):
        idx = self.n; self.n += 1
        path = f'{OUT}/f{idx:04d}.jpg'
        if ONLY and str(idx) not in ONLY:
            frames.append((path, dur)); return
        png = await self.pg.screenshot(type='jpeg', quality=92)
        app = Image.open(io.BytesIO(png)).convert('RGBA')
        img = Image.new('RGBA', (FW, FH), BG + (255,))
        img.alpha_composite(app, (OX, OY))
        if overlay: overlay(img)
        if tap: tap_mark(img, *tap)
        if say:
            tgt = at if isinstance(at, tuple) else await self.rect(at)
            bubble(img, say, tgt, prefer)
        img.convert('RGB').save(path, quality=92)
        frames.append((path, dur))

    async def center(self, sel):
        b = await self.pg.locator(sel).first.bounding_box()
        return b['x'] + b['width'] / 2, b['y'] + b['height'] / 2

    async def tap(self, sel, say=None, hold=1.2, prefer='below', at=None):
        x, y = await self.center(sel)
        await self.shot(0.6, say, at or sel, prefer, tap=(fx(x), fy(y)))
        await self.pg.mouse.click(x, y)
        await self.pg.wait_for_timeout(150)
        await self.shot(hold, say, at or sel, prefer)

    async def type(self, text, say=None, at=None, prefer='below'):
        for i in range(1, len(text) + 1):
            await self.pg.keyboard.type(text[i - 1])
            await self.pg.wait_for_timeout(15)
            await self.shot(0.09, say, at, prefer)
        await self.shot(0.8, say, at, prefer)

    async def block_box(self, i):
        """Client-css rect of text block i (from the app's last preview render)."""
        return await self.pg.evaluate("""(i) => {
          const c = document.getElementById('stage'), r = c.getBoundingClientRect(), k = r.width / c.width;
          const bb = __tm.state.blocks[i].bbox;
          return { x: r.left + bb.x * k, y: r.top + bb.y * k, w: bb.w * k, h: bb.h * k };
        }""", i)

    async def tap_block(self, i, say=None, hold=1.0, prefer='below'):
        bb = await self.block_box(i)
        x, y = bb['x'] + bb['w'] / 2, bb['y'] + bb['h'] / 2
        tgt = (fx(bb['x']), fy(bb['y']), fx(bb['x'] + bb['w']), fy(bb['y'] + bb['h']))
        await self.shot(0.6, say, tgt, prefer, tap=(fx(x), fy(y)))
        await self.pg.mouse.click(x, y)
        await self.pg.wait_for_timeout(150)
        await self.shot(hold, say, tgt, prefer)

    async def drag(self, x0, y0, x1, y1, steps=14, say=None, at=None, prefer='below'):
        await self.pg.mouse.move(x0, y0)
        await self.pg.mouse.down()
        await self.shot(0.35, say, at, prefer, tap=(fx(x0), fy(y0)))
        for s in range(1, steps + 1):
            x = x0 + (x1 - x0) * s / steps; y = y0 + (y1 - y0) * s / steps
            await self.pg.mouse.move(x, y)
            await self.pg.wait_for_timeout(10)
            await self.shot(0.05, say, at, prefer, tap=(fx(x), fy(y)))
        await self.pg.mouse.up()
        await self.pg.wait_for_timeout(100)
        await self.shot(0.9, say, at, prefer)


def title_card(text1, text2, path, dur, bg_img=None):
    img = Image.new('RGB', (FW, FH), BG)
    if bg_img:
        b = bg_img.copy(); b.thumbnail((FW, FW)); img.paste(b, (0, (FH - b.height) // 2 - 200))
    d = ImageDraw.Draw(img)
    y = FH // 2 + (260 if bg_img else -120)
    for t, f, fill in ((text1, FONT_BIG, (255, 242, 0)), (text2, FONT_MID, 'white')):
        w = d.textlength(t, font=f)
        d.text(((FW - w) / 2, y), t, font=f, fill=fill, stroke_width=6 if f is FONT_BIG else 0, stroke_fill='black')
        y += 140
    img.save(path, quality=92)
    frames.append((path, dur))


async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': VW, 'height': VH}, device_scale_factor=DPR)
        pg = await ctx.new_page()
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))  # Start over confirm
        await pg.goto(URL)
        await pg.wait_for_timeout(800)
        D = Demo(pg)

        title_card('ThumbMaster', 'YouTube thumbnails on your phone', f'{OUT}/intro.jpg', 2.4); D.n += 0

        # 1. open photo: the empty canvas is the button
        x, y = await D.center('.empty-open')
        await D.shot(1.6, 'Tap to open a photo or a video', '.empty-open')
        await D.shot(0.5, 'Tap to open a photo or a video', '.empty-open', tap=(fx(x), fy(y)))
        await pg.set_input_files('#file', SAMPLE)
        await pg.wait_for_timeout(900)
        await D.shot(3.2, 'Your photo fills the frame. Drag to pan, pinch to zoom', '#stage')

        # 2. title: tap to select, tap again to type
        await D.tap_block(0, 'Tap text to select it')
        await D.tap_block(0, 'Tap again to type', hold=0.6)
        await D.type('Alpine Morning', 'Type your title', '#textInput')

        # 3. subtitle
        await D.tap_block(1, 'Same for the subtitle', hold=0.4)
        await D.tap_block(1, 'Same for the subtitle', hold=0.4)
        await D.type('Demo Ride', 'Same for the subtitle', '#textInput')

        # 4. third item
        await D.tap('#addText', 'Need a third line? + Text')
        await D.tap_block(2, 'Tap it again to type', hold=0.4)
        await D.type('June 14, 2026', 'Type the date', '#textInput')

        # 5. resize date with corner dot
        bb = await D.block_box(2)
        hx, hy = bb['x'] + bb['w'], bb['y'] + bb['h']
        tgt = (fx(bb['x']), fy(bb['y']), fx(hx), fy(hy))
        await D.drag(hx, hy, hx - 38, hy - 10, steps=10, say='Drag the corner dot to resize', at=tgt)

        # 6. select all, align left
        await D.tap('#selectAll', 'Select all…')
        await D.tap('#alignSeg [data-align=left]', '…and align left', prefer='below')
        await D.tap('#selectAll', 'Tap again for none', hold=0.6)

        # 7. drag subtitle under title, date to bottom
        bb = await D.block_box(1)
        sx, sy = bb['x'] + bb['w'] / 2, bb['y'] + bb['h'] / 2
        tb = await D.block_box(0)
        ty = tb['y'] + tb['h'] + bb['h'] / 2 + 4
        await D.drag(sx, sy, sx, ty, steps=14, say='Drag to move. Snaps to the other lines', at='#stage', prefer='below')
        bb = await D.block_box(2)
        dx, dy = bb['x'] + bb['w'] / 2, bb['y'] + bb['h'] / 2
        cv = await pg.locator('#stage').bounding_box()
        await D.drag(dx, dy, dx, cv['y'] + cv['height'] - bb['h'] / 2 - 10, steps=12, say='Date goes to the bottom', at='#stage')

        # 8. theme for subtitle
        await D.tap_block(1, 'Pick a color theme')
        await D.tap('.theme >> nth=1', 'Pick a color theme', prefer='above')
        await pg.wait_for_timeout(600)
        await D.tap('#undoBtn', 'Changed your mind? Undo')
        await D.tap('#redoBtn', '…or redo', hold=1.0)

        # 9. weight + outline on all
        await D.tap('#selectAll', 'Bold or Heavy, for all at once')
        await D.tap('#weightSeg [data-weight="700"]', 'Bold or Heavy, for all at once', hold=0.9, prefer='above', at='#weightSeg')
        await D.tap('#weightSeg [data-weight="900"]', 'Bold or Heavy, for all at once', hold=0.9, prefer='above', at='#weightSeg')
        sl = await pg.locator('#strokeWidth').bounding_box()
        x0 = sl['x'] + sl['width'] * 6 / 16; x1 = sl['x'] + sl['width'] * 8 / 16; yy = sl['y'] + sl['height'] / 2
        await D.drag(x0, yy, x1, yy, steps=8, say='Outline width, in pixels', at='#strokeWidth', prefer='above')
        await D.tap('#selectAll', 'Outline width, in pixels', hold=0.3, prefer='above', at='#strokeWidth')

        # 10. export
        await D.tap('#exportBtn', 'Export: 1280×720 JPEG, ready for YouTube')
        await pg.wait_for_selector('#exportDialog[open]')
        await pg.wait_for_timeout(400)
        await D.shot(2.2, 'Save to Photos, or Download on desktop', '#exportPreview', prefer='below')
        src = await pg.get_attribute('#exportPreview', 'src')
        data = await pg.evaluate("async (u)=>{const r=await fetch(u);const b=new Uint8Array(await r.arrayBuffer());let s='';b.forEach(x=>s+=String.fromCharCode(x));return btoa(s)}", src)
        (WORK / 'export.jpg').write_bytes(base64.b64decode(data))

        # 11. start over for the next one
        await pg.click('#closeExport')
        await pg.wait_for_timeout(300)
        await D.tap('#startOver', 'Next video? Start over', hold=0.4, prefer='above')
        await pg.wait_for_timeout(400)
        await D.shot(1.6, 'Fresh and ready for the next photo', '.empty-open')

        # outro: the exported image itself
        thumb = Image.open(WORK / 'export.jpg').convert('RGB')
        title_card('tm.frm.to', 'Free. Nothing leaves your phone.', f'{OUT}/outro.jpg', 3.2, bg_img=thumb)
        await b.close()

    # intro first
    intro = [f for f in frames if f[0].endswith('intro.jpg')]
    rest = [f for f in frames if not f[0].endswith('intro.jpg')]
    seq = intro + rest
    with open(WORK / 'list.txt', 'w') as fh:
        for pth, dur in seq:
            fh.write(f"file '{pth}'\nduration {dur:.3f}\n")
        fh.write(f"file '{seq[-1][0]}'\n")
    print('frames', len(seq), 'seconds', round(sum(d for _, d in seq), 1))

asyncio.run(main())
