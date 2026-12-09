# Demo video

`render.sh` re-records `gallery/thumbmaster-demo.mp4` (1080×1920, ~50 s) and `gallery/thumbmaster-demo.gif` (README).

- `make_demo.py` drives the real app in headless Chromium at iPhone width (390 css px), using `samples/IMG_2536.JPEG`
  and made-up text ("Alpine Morning" / "Demo Ride" / "June 14, 2026"), and draws cartoon speech bubbles + tap markers.
- The script is the storyboard: when the UI changes, update the steps there (selectors, bubble text), check a few
  frames in `$DEMO_WORK/frames`, then render once.
- Needs python3 with playwright (chromium) and Pillow, plus ffmpeg. Not part of the app; nothing here is cached by the SW.
