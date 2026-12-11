# ThumbMaster

On-device YouTube thumbnail maker. Static PWA served by GitHub Pages from `main` (root). No build step, no npm, no dependencies, no backend. Nothing leaves the device.

**Start every new chat by reading `HANDOFF.md`** (current state, open items). Before ending a work session, update it and commit it with the work.

## Files
- `tools/test/touch_matrix.py`: 46-check touch-emulated interaction test (taps, 2nd-tap edit, jitter, drag, chips,
  All/None, +Text, Duplicate, Delete, undo, Start over). Run it after any interaction change.
- `tools/demo/`: demo video generator (Playwright + Pillow + ffmpeg); see its README.
- `LICENSE`: MIT, © Solvitor LLC. README notes it was built with Claude (AI), as-is.
- `index.html`, `styles.css`, `app.js`: the whole app (vanilla JS, Canvas 2D).
- `sw.js`: network-first for code, cache-first for fonts/icons. **Bump `VERSION` on every release** (shown in footer as a link to the GitHub README = About; footer "Update" button forces check + reload).
- `manifest.json`: all paths relative. Served at https://tm.frm.to (custom domain, `CNAME` file); keep paths relative anyway.
- `fonts/Montserrat-Bold.woff` (700) and `Montserrat-Black.woff` (900): static instances of Montserrat (SIL OFL, `fonts/OFL.txt`). Per-block `weight`.

## Working rules
- No analytics or tracking, ever (no GA, GoatCounter, Cloudflare beacon, pixels). "Nothing leaves your phone" is a product promise.
  Repo-level GitHub Insights → Traffic is the only stats source.
- After any UI-visible change (layout, labels, flow), ASK the user whether to re-record the demo
  (`gallery/thumbmaster-demo.mp4` + `.gif`, README shows the GIF). Don't re-record automatically: small tweaks
  often come in batches. Re-record with `tools/demo/render.sh` after updating the steps in `tools/demo/make_demo.py`.

## Design rules
- One `render(ctx, W, H, ui)` used for both preview and export. Scene is resolution-independent:
  text `x,y` are normalized centers, `size` is a fraction of `min(W,H)`, background pan is a fraction of W/H.
- Export renders on a fresh canvas at the target size (never upscale the preview). YouTube-only by design: no size/format
  choice; first `EXPORT_SIZES` entry for the aspect (16:9 = 1280×720), JPEG q0.92, lowered stepwise to stay < 2 MB.
  File name = slug of all text elements, Unicode letters/marks/digits kept as typed (any script), everything else → "-",
  max 60 code points, fallback thumb-<timestamp>. Matters mainly for desktop Download / Save to Files (Photos ignores names).
- Text: stroke pass for all lines (with shadow), then fill pass. Stroke is centered (lineWidth = 2 × visible).
  Outline and shadow do NOT scale with text size (user found that too heavy): `strokeW` = visible outline px at a
  720-px short side (= exact px in the 1280×720 export), scaled only by canvas size. Slider shows value in px.
  No style preset buttons (removed as redundant with Bold/Heavy + color pickers); PRESETS[0] is the default style; "Reset" button (style row) reapplies it to the selection. Shadow is tight (offset 2–3, blur 3 at 720); no UI control (user doesn't want it), always off unless re-added.
- Row: +Text / Duplicate / Delete; element chips on their own row below (wrapping). Duplicate copies selected block(s), offset (+0.02, +0.06), selects copies. Chips select blocks; Align row = icon buttons; L/C/R align lines and move the block to the left margin/center/right margin; vertical buttons place top/middle/bottom (multi-select: group moves as a unit, spacing kept); dragging snaps to other blocks' edges/centers. Nudge arrows move 1px@1280 per tap (hold repeats/accelerates). Multi-select: chips toggle (checkbox behavior) into `state.selected`; `state.sel` is the primary (textarea/resize). Canvas tap selects one; dragging a member of a multi-selection moves the group; tapping (no drag, <8px) a member selects just it; tapping the sole selected element again (or its resize dot, without dragging) opens text editing (focus + select all, run from canvas touchend WITH preventDefault (else the emulated mousedown of the same tap steals focus back), click as mouse fallback; tap slop 12 css px; desktop also Enter/double-click, Esc leaves); tapping empty canvas deselects all (snaps to canvas center/margins). Style/align/nudge/delete act on all selected. "All / None" button.
- Undo/redo: ↶ ↷ at the right end of the +Text row (+ Cmd/Ctrl+Z, Shift+Cmd/Ctrl+Z, Ctrl+Y outside the text box).
  Snapshots of blocks/style/customTheme/aspect/zoom/pan taken in saveLocal(): discrete actions commit immediately (one step each);
  typing / outline slider / wheel use saveLocal('soon') (500 ms debounce, flushed on blur/slider change). Max 50,
  in memory only. Background image and selection are not in history. New edits must end in saveLocal() to be undoable.
- Persistence: blocks/style/aspect/zoom/pan in localStorage (`tm.v3`); background in IndexedDB (`thumbmaster`/`kv`/`bg`):
  photo = original file, video = current frame as JPEG 0.95 (debounced after seek). Restored on launch/update.
- Empty state (no photo): canvas is a big "Tap to open a photo or video" (label for #file) + "or try a sample photo"
  (fetches samples/IMG_2536.JPEG); body.no-photo hides all .edit-ui panels, no text drawn, Export disabled.
  User testing: people missed the top-bar Open button.
- Text box lives in its own panel right under the canvas (visible above the iPhone keyboard), shown only when exactly
  one element is selected, with a "Tap the text again to edit it" hint while not focused (toggled with visibility, never display: a layout
  shift on blur made taps on the buttons below land in the wrong place).
- Footer "Feedback" (next to version) opens a dialog: mailto tm@solvitor.com (subject includes version) or GitHub new issue.
  Links only, nothing sent by the app.
- Footer "Start over" (confirm): clears photo (IDB bg), resets text/styles/custom theme/aspect/zoom and history = fresh app.
- Emptying an element's text and leaving the text box (blur) deletes that element.
- Colors: theme chips ("Aa" previews drawn on canvas): Yellow/Black (default), White/Black, Black/White, + one
  Custom slot (dashed). Custom reveals Fill/Outline swatch rows (only while something is selected) (8 colors + rainbow = native picker); edits update
  `state.customTheme` (persisted) and the selection. User found per-color swatches cluttered and the iOS picker confusing.
- Always `await document.fonts.load(...)` before export.
- iOS: video element must be in the DOM, muted + playsinline, primed with play/pause before seeking.
  Canvas max ≈16.7 MP. Save via `navigator.share({files})` → "Save Image".

## Roadmap
- [x] M1–M4: photo/video frame, text blocks, drag/resize/pinch, align, presets, aspect + export
- [ ] M5: font picker (more bundled fonts), saved custom presets
- [x] Undo/redo
- [ ] M6: background adjustments (brightness/contrast/saturation), rotate text
- [ ] Known risk: iPhone HDR (HLG) video frames may look washed out on canvas.
