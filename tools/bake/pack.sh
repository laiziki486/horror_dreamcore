#!/bin/sh
# raw RGBA8 layers -> two opaque PNGs that survive browser colour/alpha handling
N=${2:-11}; H=$((512*N)); O=src/assets/bake; mkdir -p $O
convert -size 512x$H -depth 8 rgba:$1 -alpha off -define png:compression-level=9 PNG24:$O/light_rgb.png
convert -size 512x$H -depth 8 rgba:$1 -channel A -separate +channel -define png:compression-level=9 PNG8:$O/light_a.png
ls -la $O
