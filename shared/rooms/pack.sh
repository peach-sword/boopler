#!/usr/bin/env bash
# Makes the pictures in pictures/ from the ones in originals/. Without names, it's all rooms: ./pack.sh kitchen kids
# It needs ImageMagick (magick) and libavif (avifenc).
set -euo pipefail
cd "$(dirname "$0")"

avif() { avifenc -y 420 -s 4 "${@:2}" --stdin --input-format png -o "pictures/$1.avif" >/dev/null; }
small=(-filter Lanczos -resize 360x)
# How bright a place is becomes how much one sees of his color there. The darkest greys count as no light at all.
light=(-colorspace Gray -level "3%,100%" "(" +clone -fill black -colorize 100% ")" +swap -alpha off -compose CopyOpacity -composite)

pack() {
  for time in day evening; do
    # Ten bits, so the smooth walls get no steps, also not under his light.
    magick "originals/$1-$time.png" png:- | avif "$1-$time" -q 56 -d 10
    magick "originals/$1-$time.png" "${small[@]}" png:- | avif "$1-$time-small" -q 63 -d 8
  done
  magick "originals/$1-his-light.png" "${light[@]}" png32:- | avif "$1-his-light" -q 40 --qalpha 64 -d 8
  magick "originals/$1-his-light.png" "${light[@]}" -resize 360x png32:- | avif "$1-his-light-small" -q 40 --qalpha 64 -d 8
}

if [ $# -eq 0 ]; then
  for file in originals/*-day.png; do set -- "$@" "$(basename "$file" -day.png)"; done
fi
for room; do pack "$room" & done
wait
du -ch pictures/*.avif | tail -1
