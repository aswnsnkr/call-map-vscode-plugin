"""Encodes the frames written by test/record.js into an animated GIF.

Usage: python -I test/encode_gif.py <framesdir> <out.gif> [--fps 12] [--width 1000]

<framesdir> holds the PNG frames and timeline.json, [{"file": ..., "t": ms}, ...], as record.js writes them.
Frames are sampled on a fixed grid (--fps, default 12): each grid tick shows the newest frame captured at or before it,
so the GIF keeps the real timing of the scripted demo. Consecutive identical frames are merged into one GIF frame.
Colours: one shared adaptive palette, built from a sample of the frames, with no dithering so the UI stays crisp.
Stdlib and Pillow only.
"""
import argparse
import hashlib
import json
import os
import sys

from PIL import Image


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('framesdir')
    ap.add_argument('out')
    ap.add_argument('--fps', type=float, default=12.0)
    ap.add_argument('--width', type=int, default=1000)
    ap.add_argument('--last-hold', type=int, default=1500, help='ms the final frame stays on screen')
    args = ap.parse_args()

    timeline = json.load(open(os.path.join(args.framesdir, 'timeline.json'), encoding='utf-8'))
    if not timeline:
        sys.exit('no frames in ' + args.framesdir)

    # Load each distinct picture once. Identical pictures (holds) share one index.
    pics = []        # RGB images, resized to the target width
    keys = {}        # picture hash -> index in pics
    index = []       # per timeline entry: index into pics
    for entry in timeline:
        im = Image.open(os.path.join(args.framesdir, entry['file'])).convert('RGB')
        if im.width != args.width:
            im = im.resize((args.width, round(im.height * args.width / im.width)), Image.LANCZOS)
        h = hashlib.sha1(im.tobytes()).hexdigest()
        if h not in keys:
            keys[h] = len(pics)
            pics.append(im)
        else:
            im.close()
        index.append(keys[h])

    # Sample the timeline on a fixed grid. The newest captured frame at or before each tick is shown.
    step = 1000.0 / args.fps
    end = timeline[-1]['t'] + args.last_hold
    shown = []       # per grid tick: index into pics
    j = 0
    k = 0
    while True:
        tick = k * step
        if tick >= end:
            break
        while j + 1 < len(timeline) and timeline[j + 1]['t'] <= tick:
            j += 1
        if timeline[j]['t'] <= tick:
            shown.append(index[j])
        else:
            shown.append(None)
        k += 1
    # Merge runs of the same picture into one GIF frame with the summed duration.
    runs = []        # [pic index, start tick, end tick]
    for k, p in enumerate(shown):
        if p is None:
            continue
        if runs and runs[-1][0] == p and runs[-1][2] == k:
            runs[-1][2] = k + 1
        else:
            runs.append([p, k, k + 1])
    durations = []
    seq = []
    for p, a, b in runs:
        durations.append(max(20, round(b * step) - round(a * step)))
        seq.append(p)
    # The final picture stays for --last-hold ms.
    durations[-1] = args.last_hold

    # One palette for the whole animation, from an evenly spaced sample of the distinct pictures.
    order = list(dict.fromkeys(seq))                 # distinct pictures, in the order they appear
    n = min(12, len(order))
    pos = sorted({round(i * (len(order) - 1) / max(1, n - 1)) for i in range(n)})
    sample = [pics[order[i]] for i in pos]
    cols = 4
    rows = (len(sample) + cols - 1) // cols
    w, h = sample[0].size
    grid = Image.new('RGB', (w * cols, h * rows))
    for i, im in enumerate(sample):
        grid.paste(im, ((i % cols) * w, (i // cols) * h))
    palette = grid.quantize(colors=256, method=Image.Quantize.MEDIANCUT)
    grid.close()

    quantized = {}
    frames = []
    for p in seq:
        if p not in quantized:
            quantized[p] = pics[p].quantize(palette=palette, dither=Image.Dither.NONE)
        frames.append(quantized[p])

    frames[0].save(
        args.out, save_all=True, append_images=frames[1:], duration=durations,
        loop=0, optimize=True, disposal=1,
    )
    size = os.path.getsize(args.out)
    total = sum(durations)
    print(f'{args.out}: {frames[0].width}x{frames[0].height} px, {len(frames)} frames, '
          f'{total / 1000:.1f} s, {size / 1048576:.2f} MB')


if __name__ == '__main__':
    main()
