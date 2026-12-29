#!/bin/bash
# Rebuilds everything in media/ from the page in docs/: video, subtitles, cover, gallery images, logo.
# Needs Node.js 22, Playwright with Chromium, Python 3 with Pillow, and ffmpeg. Takes about 6 minutes.
set -euo pipefail
cd "$(dirname "$0")/.."
export NODE_PATH="${NODE_PATH:-$(npm root -g)}"
FRAMES="$(mktemp -d)"
trap 'rm -rf "$FRAMES"' EXIT
nice node media/stills.mjs
nice node media/record.mjs "$FRAMES"
nice python3 media/compose.py "$FRAMES" media/private-invoice-demo.mp4
