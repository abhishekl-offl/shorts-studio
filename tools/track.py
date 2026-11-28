"""Follow one point of a video through time (for the editor's "Follow this person" arrows).

    python3 tools/track.py <ffmpeg> <video> <t_from> <t_to> <x> <y> <src_w> <src_h> [fps]

Reads the video between t_from and t_to (seconds; t_to may be smaller than t_from to go backwards in time),
small and grey, and follows the patch around (x, y) (source pixels) by normalised cross-correlation, searching
near where it was in the frame before. Prints JSON: {"points": [[t, x, y, score], ...], "lost": t or null}.
Needs numpy only.
"""
import json
import subprocess
import sys

import numpy as np
from numpy.lib.stride_tricks import sliding_window_view

ff, video, t_from, t_to, x, y, src_w, src_h = sys.argv[1], sys.argv[2], *map(float, sys.argv[3:9])
fps = float(sys.argv[9]) if len(sys.argv) > 9 else 15.0
backwards = t_to < t_from
a, b = (t_to, t_from) if backwards else (t_from, t_to)
W = 360
H = int(round(src_h * W / src_w / 2) * 2)
scale = W / src_w

raw = subprocess.run(
    [ff, '-v', 'error', '-ss', f'{a:.3f}', '-t', f'{max(0.05, b - a):.3f}', '-i', video, '-vf', f'fps={fps},scale={W}:{H},format=gray', '-f', 'rawvideo', '-'],
    capture_output=True, check=True,
).stdout
n = len(raw) // (W * H)
frames = np.frombuffer(raw[: n * W * H], np.uint8).reshape(n, H, W).astype(np.float32)
times = [a + k / fps for k in range(n)]
order = list(range(n))[::-1] if backwards else list(range(n))

T = 31  # template size, in the small picture
R = 22  # how far it may move between two samples
half = T // 2


def patch(img, cx, cy):
    x0, y0 = int(round(cx)) - half, int(round(cy)) - half
    if x0 < 0 or y0 < 0 or x0 + T > W or y0 + T > H:
        return None
    return img[y0 : y0 + T, x0 : x0 + T].copy()


def search(img, tmpl, cx, cy):
    x0, y0 = max(0, int(cx) - R - half), max(0, int(cy) - R - half)
    x1, y1 = min(W, int(cx) + R + half + 1), min(H, int(cy) + R + half + 1)
    win = img[y0:y1, x0:x1]
    if win.shape[0] < T or win.shape[1] < T:
        return None
    view = sliding_window_view(win, (T, T))
    t = tmpl - tmpl.mean()
    tn = np.sqrt((t * t).sum()) + 1e-6
    v = view - view.mean(axis=(2, 3), keepdims=True)
    score = (v * t).sum(axis=(2, 3)) / (np.sqrt((v * v).sum(axis=(2, 3))) * tn + 1e-6)
    iy, ix = np.unravel_index(int(np.argmax(score)), score.shape)
    return x0 + ix + half, y0 + iy + half, float(score[iy, ix])


cx, cy = x * scale, y * scale
cx, cy = min(max(cx, half), W - half - 1), min(max(cy, half), H - half - 1)
points, lost = [], None
tmpl = None
for k in order:
    img = frames[k]
    if tmpl is None:
        tmpl = patch(img, cx, cy)
        if tmpl is None:
            lost = times[k]
            break
        points.append([round(times[k], 3), round(cx / scale, 1), round(cy / scale, 1), 1.0])
        continue
    found = search(img, tmpl, cx, cy)
    if not found or found[2] < 0.35:
        lost = times[k]
        break
    cx, cy, score = found
    points.append([round(times[k], 3), round(cx / scale, 1), round(cy / scale, 1), round(score, 3)])
    fresh = patch(img, cx, cy)
    if fresh is not None:
        tmpl = 0.85 * tmpl + 0.15 * fresh  # follow slow changes of look without drifting off

print(json.dumps({"points": points, "lost": lost}))
