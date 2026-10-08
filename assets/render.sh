#!/bin/sh
# Renders the Roberto mark (roberto-mark.svg) to the PNG sizes the three
# directories need, then copies them into each package. Requires rsvg-convert
# (librsvg2-tools). Output is committed; re-run after editing the SVG.
set -eu
cd "$(dirname "$0")"
for size in 48 64 128 256 512 1024; do
  rsvg-convert --width "$size" --height "$size" --format png roberto-mark.svg --output "png/roberto-mark-$size.png"
done
# ChatGPT: logo (512) and composer icon (128), referenced as ./assets/... in plugin.json
cp png/roberto-mark-512.png ../chatgpt/plugin/assets/logo.png
cp png/roberto-mark-128.png ../chatgpt/plugin/assets/composer-icon.png
# Cursor Marketplace / Grok Bot: SVG logo referenced by relative path, PNG fallback
cp roberto-mark.svg ../cursor-grok-bot/plugin/assets/logo.svg
cp png/roberto-mark-512.png ../cursor-grok-bot/plugin/assets/logo.png
# Meta Muse Connector Platform: 512x512 icon (PNG or SVG)
cp png/roberto-mark-512.png ../meta-muse/assets/icon-512.png
cp roberto-mark.svg ../meta-muse/assets/icon.svg
echo "rendered: $(ls png | tr '\n' ' ')"
