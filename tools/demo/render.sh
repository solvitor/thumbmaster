#!/usr/bin/env bash
# Re-record the demo: serves the repo locally, captures frames with Playwright, encodes MP4 + GIF into gallery/.
# Needs: python3 + playwright (chromium) + Pillow, ffmpeg.
set -euo pipefail
REPO="$(cd "$(dirname "$0")/../.." && pwd)"
export DEMO_WORK="${DEMO_WORK:-/tmp/tm-demo}"
rm -rf "$DEMO_WORK"; mkdir -p "$DEMO_WORK"
python3 -m http.server --directory "$REPO" 8765 >/dev/null 2>&1 & SRV=$!
trap 'kill $SRV' EXIT
sleep 1
python3 "$REPO/tools/demo/make_demo.py"
ffmpeg -loglevel error -y -f concat -safe 0 -i "$DEMO_WORK/list.txt" -vf "fps=30,format=yuv420p" \
  -c:v libx264 -crf 20 -preset veryfast -movflags +faststart "$DEMO_WORK/demo_tmp.mp4"
mv "$DEMO_WORK/demo_tmp.mp4" "$REPO/gallery/thumbmaster-demo.mp4"
ffmpeg -loglevel error -y -i "$REPO/gallery/thumbmaster-demo.mp4" \
  -vf "fps=10,scale=360:-1:flags=lanczos,split[a][b];[a]palettegen=max_colors=128[p];[b][p]paletteuse=dither=bayer:bayer_scale=4" \
  "$DEMO_WORK/demo_tmp.gif"
mv "$DEMO_WORK/demo_tmp.gif" "$REPO/gallery/thumbmaster-demo.gif"
ls -la "$REPO/gallery/thumbmaster-demo."*
