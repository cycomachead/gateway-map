"""Where the website floor plans lie on the CAD sheets: `registration.json`.

Usage: python3 register.py <trace_cad workdir> [floor id ...]     (0 = Lower Level)

The website plans are the CAD drawing at about half a pixel per PDF point, upright in the
map's frame. Floors 1–5 are cut to one canvas (their cores stand on the same pixels), the
Lower Level to another. Each canvas gets one similarity, fitted in the upper floors' sheet
points and stored per floor as [scale, degrees, dx, dy] mapping picture pixels (x right, y
down, a pixel's centre at +0.5) onto that floor's own CAD sheet in PDF points: the
coordinates of `tools/trace_cad/patches/*.json` and of the tracer's `<pdf>_rooms.json`, which
is where the CAD side of the fit is read from (run `tools/trace_cad/gen2.py` first). The Lower
Level sheet is drawn at another scale and turned; `transform` in floors.py brings it onto the
others, so its entry carries that turn. Nothing the colour pass itself produces takes part,
and the result only needs refitting when the pictures or the sheets change.

The fit lays the picture's footprint (its opaque part, cut out along the exterior wall) on
the CAD outline by iterated closest points: every point of the footprint's contour is paired
with the nearest point of the outline, pairs further apart than a gate are dropped (the
gate closes from 30 pt to 4 pt, so what the two drawings do not share falls away: the
Lower Level's areaway, a recessed entrance), and the least-squares similarity of the pairs
is taken, until it settles. Only the floors whose picture is cut out along the building take
part (`anchors`): Floor 1's picture includes its site, Floor 5's the roof edge, and both lie
on the same canvas as floors 2–4, which pool into one fit. The traced footprints then land on
the CAD outline to within a point over most of their length.
"""
import json
import math
import os
import sys

import numpy as np
from scipy.spatial import cKDTree

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'trace_cad'))
import curves  # noqa: E402
import segment  # noqa: E402
from floors import FLOORS  # noqa: E402

IMAGES = os.path.normpath(os.path.join(HERE, '..', '..', 'floorplans', 'architect-pdfs', 'lowres-website-images'))
IMAGE = {'0': 'LOWER_LEVEL-2x.png', '1': 'FLAT-1-2x.png', '2': 'FLAT-2-2x.png', '3': 'FLAT-3-2x.png', '4': 'FLAT-4-2x.png', '5': 'FLAT-5-2x.png'}
PATH = os.path.join(HERE, 'registration.json')

# The floors cut to one canvas, and those among them whose footprint is the CAD outline.
CANVASES = [
    {'floors': ['1', '2', '3', '4', '5'], 'anchors': ['2', '3', '4']},
    {'floors': ['0'], 'anchors': ['0']},
]

GATES = (30.0, 12.0, 6.0, 4.0)  # pt; pairs further apart than this are dropped, pass by pass
ROUNDS = 30                     # closest-point rounds per gate
MIN_FOOTPRINT = 2000            # px; smaller opaque pieces are not a building


def similarity(t):
    """The map (x, y) -> (x', y') of a [scale, degrees, dx, dy] similarity; takes arrays too."""
    s, deg, dx, dy = t
    c, si = math.cos(math.radians(deg)) * s, math.sin(math.radians(deg)) * s
    return lambda x, y: (c * x - si * y + dx, si * x + c * y + dy)


def inverse(t):
    s, deg, dx, dy = t
    c, si = math.cos(math.radians(-deg)) / s, math.sin(math.radians(-deg)) / s
    return [1.0 / s, -deg, -(c * dx - si * dy), -(si * dx + c * dy)]


def compose(outer, inner):
    """The similarity that applies `inner`, then `outer`."""
    f, g = similarity(outer), similarity(inner)
    (x0, y0), (x1, y1) = f(*g(0.0, 0.0)), f(*g(1.0, 0.0))
    return [math.hypot(x1 - x0, y1 - y0), math.degrees(math.atan2(y1 - y0, x1 - x0)), x0, y0]


def apply(t, pts):
    """A similarity applied to an (n, 2) array."""
    pts = np.asarray(pts, float)
    x, y = similarity(t)(pts[:, 0], pts[:, 1])
    return np.column_stack([x, y])


def least_squares(P, Q):
    """The [scale, degrees, dx, dy] similarity that best maps the points P onto Q."""
    mp, mq = P.mean(0), Q.mean(0)
    X, Y = P - mp, Q - mq
    n = (X * X).sum()
    c = (X * Y).sum() / n
    s = (X[:, 0] * Y[:, 1] - X[:, 1] * Y[:, 0]).sum() / n
    return [math.hypot(c, s), math.degrees(math.atan2(s, c)), mq[0] - (c * mp[0] - s * mp[1]), mq[1] - (s * mp[0] + c * mp[1])]


def footprint_contours(rgba):
    """The outer contours of the picture's opaque pieces of building size, in picture pixels."""
    import cv2
    mask = segment.footprint(rgba).astype(np.uint8)
    cs, _ = cv2.findContours(mask, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    # the contour runs through the centres of the boundary pixels
    return [c.reshape(-1, 2).astype(float) + 0.5 for c in cs if cv2.contourArea(c) >= MIN_FOOTPRINT]


def cad_outlines(workdir, fid):
    """The CAD trace's outlines as flattened polygons in the upper floors' sheet points (the
    Lower Level sheet brought onto them by its transform, so every picture is fitted upright)."""
    with open(os.path.join(workdir, f"{FLOORS[fid]['pdf']}_rooms.json")) as f:
        d = json.load(f)
    t = FLOORS[fid]['transform'] or [1.0, 0.0, 0.0, 0.0]
    return [apply(t, curves.flatten(o)) for o in d['outlines']]


def own_sheet(fid, t):
    """A picture -> shared sheet similarity as picture -> the floor's own sheet."""
    own = FLOORS[fid]['transform']
    return compose(inverse(list(own)), t) if own else list(t)


def box_guess(src, dst):
    """The upright similarity laying the bounding box of `src` on that of `dst`."""
    s = (np.ptp(dst[:, 0]) / np.ptp(src[:, 0]) + np.ptp(dst[:, 1]) / np.ptp(src[:, 1])) / 2
    mid = lambda a: (a.min(0) + a.max(0)) / 2
    (cx, cy), (mx, my) = mid(dst), mid(src)
    return [s, 0.0, cx - s * mx, cy - s * my]


def fit(workdir, fids):
    """(similarity picture -> shared sheet, {floor: (share of its contour within the last gate,
    median distance of that share from the CAD outline in points)})."""
    pairs = []
    for fid in fids:
        rgba = segment.load(os.path.join(IMAGES, IMAGE[fid]))
        src = np.vstack(footprint_contours(rgba))[::2]
        outline = np.vstack([curves.resample(o, 0.5) for o in cad_outlines(workdir, fid)])
        pairs.append((src, outline, cKDTree(outline)))
    t = box_guess(pairs[0][0], pairs[0][1])
    for gate in GATES:
        for _ in range(ROUNDS):
            P, Q = [], []
            for src, outline, tree in pairs:
                d, i = tree.query(apply(t, src))
                P.append(src[d <= gate])
                Q.append(outline[i[d <= gate]])
            t = least_squares(np.vstack(P), np.vstack(Q))
    stats = {}
    for fid, (src, _, tree) in zip(fids, pairs):
        d = tree.query(apply(t, src))[0]
        stats[fid] = (float((d <= GATES[-1]).mean()), float(np.median(d[d <= GATES[-1]])))
    return t, stats


def load():
    """{floor id: [scale, degrees, dx, dy]} picture pixels -> sheet points, from registration.json."""
    with open(PATH) as f:
        return {k: v['transform'] for k, v in json.load(f).items()}


def main(workdir, floors):
    data = {}
    if os.path.exists(PATH):
        with open(PATH) as f:
            data = json.load(f)
    for canvas in CANVASES:
        if floors and not set(floors) & set(canvas['floors']):
            continue
        t, stats = fit(workdir, canvas['anchors'])
        note = '; '.join(f'floor {f}: {100 * share:.0f}% of the footprint within {GATES[-1]:g} pt of the CAD outline, median {med:.2f} pt' for f, (share, med) in stats.items())
        print(f"floors {', '.join(canvas['floors'])}: x{t[0]:.5f} {t[1]:+.4f}° ({t[2]:.2f}, {t[3]:.2f}) on the upper sheets ({note})")
        for fid in canvas['floors']:
            o = own_sheet(fid, t)
            data[fid] = {'image': IMAGE[fid], 'anchors': canvas['anchors'], 'transform': [round(o[0], 6), round(o[1], 4), round(o[2], 2), round(o[3], 2)]}
    with open(PATH, 'w') as f:
        f.write('{\n' + ',\n'.join(f' {json.dumps(k)}: {json.dumps(v)}' for k, v in sorted(data.items())) + '\n}\n')


if __name__ == '__main__':
    if len(sys.argv) < 2:
        raise SystemExit(__doc__)
    main(sys.argv[1], sys.argv[2:])
