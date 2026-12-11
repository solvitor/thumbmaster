"""Touch-emulated interaction matrix for ThumbMaster (Chromium mobile emulation, not real iOS).
Serve the repo first:  python3 -m http.server --directory . 8765   then: python3 tools/test/touch_matrix.py"""
import asyncio
from playwright.async_api import async_playwright

results = []
def check(name, cond, info=''):
    results.append((('PASS' if cond else 'FAIL'), name, info))

async def main():
    async with async_playwright() as p:
        b = await p.chromium.launch()
        ctx = await b.new_context(viewport={'width': 390, 'height': 844}, device_scale_factor=3, is_mobile=True, has_touch=True)
        pg = await ctx.new_page()
        errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.on('dialog', lambda d: asyncio.ensure_future(d.accept()))
        cdp = await ctx.new_cdp_session(pg)
        await pg.goto('http://localhost:8765/index.html'); await pg.wait_for_timeout(600)

        async def ev(js): return await pg.evaluate(js)
        async def focused(): return await ev("document.activeElement && document.activeElement.id")
        async def sel(): return await ev("[...__tm.state.selected]")
        async def texts(): return await ev("__tm.state.blocks.map(b=>b.text)")
        async def box(i):
            return await ev(f"""(()=>{{const c=document.getElementById('stage'),r=c.getBoundingClientRect(),k=r.width/c.width,bb=__tm.state.blocks[{i}].bbox;
              return {{x:r.left+bb.x*k,y:r.top+bb.y*k,w:bb.w*k,h:bb.h*k}}}})()""")
        async def tap_block(i, fx=0.5, fy=0.5):
            bb = await box(i); await pg.touchscreen.tap(bb['x'] + bb['w'] * fx, bb['y'] + bb['h'] * fy); await pg.wait_for_timeout(120)
        async def tap_sel(selector):
            bb = await pg.locator(selector).first.bounding_box()
            await pg.touchscreen.tap(bb['x'] + bb['width'] / 2, bb['y'] + bb['height'] / 2); await pg.wait_for_timeout(120)
        async def jitter_tap(i, d=7):
            bb = await box(i); x, y = bb['x'] + bb['w'] / 2, bb['y'] + bb['h'] / 2
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x + d, 'y': y + 3}]})
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
            await pg.wait_for_timeout(150)
        async def drag(i, dx, dy):
            bb = await box(i); x, y = bb['x'] + bb['w'] / 2, bb['y'] + bb['h'] / 2
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchStart', 'touchPoints': [{'x': x, 'y': y}]})
            for s in range(1, 9):
                await cdp.send('Input.dispatchTouchEvent', {'type': 'touchMove', 'touchPoints': [{'x': x + dx * s / 8, 'y': y + dy * s / 8}]})
            await cdp.send('Input.dispatchTouchEvent', {'type': 'touchEnd', 'touchPoints': []})
            await pg.wait_for_timeout(150)
        async def blur():
            await ev("document.activeElement && document.activeElement.blur()"); await pg.wait_for_timeout(80)

        # empty state
        check('empty: open prompt visible', await pg.is_visible('.empty-open'))
        check('empty: edit UI hidden', await pg.is_hidden('#textPanel') and await pg.is_hidden('#addText'))
        await tap_sel('#trySample'); await pg.wait_for_timeout(1200)
        check('sample loaded', (await ev("__tm.state.bgW")) == 2364)

        # A/B/C: tap once selects, tap again edits, typing replaces
        await tap_block(0)
        check('1st tap selects title', await sel() == [0])
        check('1st tap: text box shown, not focused', await pg.is_visible('#textPanel') and await focused() != 'textInput')
        await tap_block(0)
        check('2nd tap focuses text box', await focused() == 'textInput')
        rng = await ev("[textInput.selectionStart, textInput.selectionEnd, textInput.value.length]")
        check('2nd tap selects all text', rng[0] == 0 and rng[1] == rng[2], rng)
        await pg.keyboard.type('Alpine Morning')
        check('typing replaces title', (await texts())[0] == 'Alpine Morning')

        # D/E: while editing title, tap subtitle once then again
        await tap_block(1)
        check('tap other text while editing: selects it', await sel() == [1])
        check('…and leaves edit mode', await focused() != 'textInput')
        check('…text box shows its text', await ev("textInput.value") == 'Subtitle')
        await tap_block(1)
        check('2nd tap on subtitle focuses', await focused() == 'textInput')
        await pg.keyboard.type('Demo Ride'); await blur()
        check('subtitle typed', (await texts())[1] == 'Demo Ride')

        # F: second tap on the resize-dot corner of short text
        await tap_block(1)  # selected already -> this is a 2nd tap -> edit
        await blur()
        await tap_block(1, 0.97, 0.9)
        check('tap on resize-dot area of selected text edits', await focused() == 'textInput')
        size0 = await ev("__tm.state.blocks[1].size")
        await blur()
        check('…without resizing', abs(await ev("__tm.state.blocks[1].size") - size0) < 1e-9)

        # G: jittery second tap still edits and does not move the text
        await blur(); await tap_block(0)
        x0 = await ev("__tm.state.blocks[0].x")
        await jitter_tap(0, 7)
        check('jittery (7px) 2nd tap edits', await focused() == 'textInput')
        check('…and does not move text', abs(await ev("__tm.state.blocks[0].x") - x0) < 1e-9)

        # O: a real drag moves, doesn't edit
        await blur(); await tap_block(0)
        y0 = await ev("__tm.state.blocks[0].y")
        await drag(0, 0, 40)
        check('drag moves text', await ev("__tm.state.blocks[0].y") > y0 + 0.02)
        check('drag does not open editing', await focused() != 'textInput')

        # H: + Text, then tap it twice
        await tap_sel('#addText')
        n = len(await texts())
        check('+Text adds and selects new element', n == 3 and await sel() == [2])
        await blur()
        await tap_block(2)
        check('tap on new (selected) element edits', await focused() == 'textInput')
        await pg.keyboard.type('June 14, 2026'); await blur()
        check('new element typed', (await texts())[2] == 'June 14, 2026')

        # I: Duplicate, then tap the copy twice
        await tap_sel('#dupText')
        check('Duplicate adds a selected copy', len(await texts()) == 4 and await sel() == [3])
        await tap_block(3)
        check('tap on copy (already selected) edits copy', await focused() == 'textInput' and await sel() == [3])
        await pg.keyboard.type('Copy'); await blur()
        check('copy edited, original intact', (await texts())[2:4] == ['June 14, 2026', 'Copy'])

        # J: chips multi-select, then canvas taps
        await tap_sel('.layer >> nth=0'); await tap_sel('.layer >> nth=1')
        s = await sel()
        check('chips toggle into multi-select', len(s) >= 2, s)
        check('multi: text box hidden', await pg.is_hidden('#textPanel'))
        await tap_block(0)
        check('tap member of multi selects only it', await sel() == [0])
        check('…without editing yet', await focused() != 'textInput')
        await tap_block(0)
        check('…tap again edits', await focused() == 'textInput')
        await blur()

        # K: All/None then canvas
        await tap_sel('#selectAll')
        check('All selects all', len(await sel()) == 4)
        await tap_block(1)
        check('tap after All selects only that one', await sel() == [1])
        await tap_block(1)
        check('…tap again edits', await focused() == 'textInput')
        await blur()
        await tap_sel('#selectAll'); await tap_sel('#selectAll')
        check('All then None clears', await sel() == [])

        # chip tap then canvas second tap
        await tap_sel('.layer >> nth=0')
        check('chip selects single', await sel() == [0])
        await tap_block(0)
        check('chip-selected element: canvas tap edits', await focused() == 'textInput')
        await blur()

        # L/M: delete + undo
        await tap_block(3); await blur()
        await tap_sel('#delText')
        check('Delete removes selected', len(await texts()) == 3 and await pg.is_hidden('#textPanel'))
        await tap_sel('#undoBtn')
        check('Undo restores it', len(await texts()) == 4 and (await texts())[3] == 'Copy')

        # N: tap empty canvas deselects & leaves edit
        await tap_block(0); await tap_block(0)
        pt = await ev("""(()=>{const c=document.getElementById('stage'),r=c.getBoundingClientRect(),k=r.width/c.width;
          for(let fy=0.1;fy<0.95;fy+=0.05) for(let fx=0.05;fx<0.95;fx+=0.05){const x=fx*c.width,y=fy*c.height;
            if(!__tm.state.blocks.some(b=>b.bbox&&x>=b.bbox.x-30&&x<=b.bbox.x+b.bbox.w+30&&y>=b.bbox.y-30&&y<=b.bbox.y+b.bbox.h+30)) return [r.left+x*k, r.top+y*k];}})()""")
        await pg.touchscreen.tap(pt[0], pt[1]); await pg.wait_for_timeout(120)
        check('tap empty canvas deselects', await sel() == [] and await focused() != 'textInput')

        # Q: empty text + leave box deletes element
        await tap_block(3); await tap_block(3)
        await pg.keyboard.press('Control+A'); await pg.keyboard.press('Backspace'); await blur()
        check('emptied text element removed on leave', len(await texts()) == 3)

        # buttons while editing: typing then tapping a button
        await tap_block(0); await tap_block(0)
        await pg.keyboard.type('X')
        await tap_sel('#alignSeg [data-align=right]')
        check('align button works right after typing', await ev("__tm.state.blocks[0].align") == 'right')
        await tap_sel('.theme >> nth=1')
        check('theme button works after typing', await ev("__tm.state.blocks[0].fill") == '#ffffff')

        # P: Start over
        await tap_sel('#startOver'); await pg.wait_for_timeout(300)
        check('Start over: empty state', await pg.is_visible('.empty-open') and await ev("__tm.state.bg") is None)
        check('Start over: default text', await texts() == ['Title', 'Subtitle'])
        check('Start over: undo empty', await pg.is_disabled('#undoBtn'))
        await pg.reload(); await pg.wait_for_timeout(1200)
        check('Start over persists after reload (no photo)', await pg.is_visible('.empty-open') and await texts() == ['Title', 'Subtitle'])

        for r in results: print(*r)
        print('FAILS', sum(1 for r in results if r[0] == 'FAIL'), 'of', len(results), 'errors', errs)
        await b.close()

asyncio.run(main())
