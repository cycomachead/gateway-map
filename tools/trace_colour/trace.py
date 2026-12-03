"""Floor shapes from the website floor plans' colours: `shapes/floor-<label>.json`.

Usage: python3 trace.py [floor id ...] [--preview <dir>]      (0 = Lower Level; default: all)

Per floor (see the README here for the whole pass):

1. the picture's pixels are named by fill and the line work and furniture drawn over the
   fills are given to the nearest fill (segment.py), which leaves solid regions;
2. every region of a traced fill (`AREAS`: the piazzas' gold) is outlined to a fraction of a
   pixel, mapped onto the CAD sheet (registration.json) and fitted with straight edges and
   smoothly joined arcs (curves.py): a piazza comes out as a few arcs between its tips, with
   no trace of its chairs and tables;
3. where the picture is cut out along the building (`OUTLINE`), the same is done for its
   footprint: straight facades, the curved bays as arcs, corners on the crossings of the
   facades. That is the floor's general shape.

The shapes files are written in the sheet's PDF points, like `tools/trace_cad/patches`, and are
read by `tools/trace_cad/emit_ts.py`, which draws the piazzas from them and takes the outline
when it agrees with the CAD's. `--preview` writes two pictures per floor for checking by eye:
`<label>-fills.png`, the regions in the legend's colours, and `<label>-traced.png`, the traced
shapes over the plan.
"""
import json
import math
import os
import sys

import numpy as np
from scipy import ndimage as ndi

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'trace_cad'))
import curves  # noqa: E402
import register  # noqa: E402
import segment  # noqa: E402
from floors import FLOORS  # noqa: E402
from legend import INDEX, NEUTRAL, OUTSIDE, SHOW, STUDENT_FILLS  # noqa: E402

SHAPES = os.path.join(HERE, 'shapes')

# Fills traced into areas, with how each is fitted: `sigma` (pt) smooths a region's boundary
# along its length, a change of direction of `corner` degrees is kept as a corner, and the
# fit stays within `tol` (pt) of the smoothed boundary. The piazzas are free shapes, smoothed
# hard and cornered only at their tips: the rows of chairs along their edges leave ripples a
# few points high and some fifty long, so `sigma` is (least, most, share): a fiftieth of the
# boundary's length, between 6 and 18 pt (a long band is smoothed hard, a small kidney keeps
# its shape). The fills that shade rooms with walls would be fitted as `WALLED`.
SWEEPING = dict(sigma=(6.0, 18.0, 50.0), corner=50.0, window=12.0, tol=2.5)
WALLED = dict(sigma=3.0, corner=25.0, window=10.0, tol=1.5)
AREAS = {name: SWEEPING for name in STUDENT_FILLS}
MIN_AREA = 150      # px; smaller regions of a fill are leftovers (a cushion, a planter)
REACH = 14          # px; how far a furnished area's fill may claim furniture standing against a wall (a banquette is 10 deep) ...
LEAN = 6.0          # ... when the furniture is at most this many times further from it than from the room behind
TOOTH = 6           # px; what it claims that way must be twice this wide (a stool beyond the wall is not)
EDGE_BLUR = 1.0     # px; a region's mask is blurred this much before its edge is taken at half height

# The floors whose picture is cut out along the building's exterior wall: their footprint is
# traced as the outline. (Floor 1's picture takes in the site around it, Floor 5's the roof
# edge, and the Lower Level's an areaway.)
OUTLINE = {'2', '3', '4'}
FACADES = dict(sigma=3.0, corner=14.0, window=12.0, tol=2.0, sharpen=10.0, min_len=6.0)


def edge(mask):
    """The outer boundary of a mask as a closed run of points in picture pixels, placed to a
    fraction of a pixel: the half-height contour of the blurred mask. Holes are ignored."""
    from skimage import measure
    pad = 6
    m = np.pad(ndi.binary_fill_holes(mask), pad).astype(np.float32)
    cs = measure.find_contours(ndi.gaussian_filter(m, EDGE_BLUR), 0.5)
    c = max(cs, key=len)
    # (row, col) of pixel centres -> picture x, y with a pixel's centre at +0.5
    return np.column_stack([c[:-1, 1] - pad + 0.5, c[:-1, 0] - pad + 0.5])


LOBBY = ('cream', 'white')  # the fills a furnished open area lies in (the piazza's circulation, the atrium's opening); any other fill lies behind a wall


def disc(r):
    y, x = np.ogrid[-r:r + 1, -r:r + 1]
    return x * x + y * y <= r * r + 1


def sweeping_regions(classes, filled, name):
    """The regions of a fill that shades a furnished open area, largest first.

    segment.fill gives each piece of furniture to the nearest fill, which is fair where the
    area meets the lobby around it (a chair on the edge is cut along the edge) but wrong at
    a wall: a banquette standing against it is split between the area and whatever lies
    behind the wall, so the edge sags into every bench. Against any fill but the lobby's the
    area therefore takes the furniture up to `LEAN` times further from itself than from that
    fill, within `REACH`: the edge stays on the wall. Of that it keeps what it can see (no
    other fill shows on the way) and what is at least twice `TOOTH` wide or links two parts
    of the area: a stool standing against the far side of the wall looks the same in the
    picture as a bench on the near side, but sticks out of the area as a tooth, where a row
    of benches is a band along it. Pixels another fill shows through are never taken."""
    c = segment.clean(classes)
    lab, n = ndi.label(filled == INDEX[name], structure=np.ones((3, 3), int))
    sizes = np.bincount(lab.ravel(), minlength=n + 1)
    big = sizes >= MIN_AREA
    big[0] = False
    own = (c == INDEX[name]) & big[lab]         # where the fill shows, in regions of some size
    shown = (c != INDEX[NEUTRAL]) & (c != INDEX[OUTSIDE]) & ~own
    walkway = shown & np.isin(c, [INDEX[k] for k in LOBBY])
    far = lambda m: ndi.distance_transform_edt(~m) if m.any() else np.full(m.shape, np.inf)
    d_walk, d_room = far(walkway), far(shown & ~walkway)
    d_own, nearest = ndi.distance_transform_edt(~own, return_indices=True)
    fair = (d_own <= d_walk) & (d_own <= d_room)
    lean = (d_own <= d_walk) & (d_own > d_room) & (d_own <= REACH) & (d_own <= LEAN * d_room)
    # ... but only what the area can see from its nearest point
    lean &= ~shown
    ys, xs = np.nonzero(lean)
    qy, qx = nearest[0][ys, xs], nearest[1][ys, xs]
    hidden = np.zeros(len(ys), bool)
    for k in np.linspace(0.0, 1.0, 2 * REACH + 1)[1:-1]:
        hidden |= shown[np.rint(ys + (qy - ys) * k).astype(int), np.rint(xs + (qx - xs) * k).astype(int)]
    lean[ys[hidden], xs[hidden]] = False
    # ... and not the teeth: what an opening of the whole area leaves of the part leant for,
    # and of the rest the pieces that link two parts of the area (a neck between benches)
    eight = np.ones((3, 3), bool)
    thin = lean & ~ndi.binary_opening(fair | lean, structure=disc(TOOTH))
    parts, _ = ndi.label((fair | lean) & ~thin, structure=eight)
    pieces, _ = ndi.label(thin, structure=eight)
    for i, box in enumerate(ndi.find_objects(pieces), 1):
        grow = tuple(slice(max(s.start - 1, 0), s.stop + 1) for s in box)
        around = ndi.binary_dilation(pieces[grow] == i, structure=eight)
        if len(np.setdiff1d(parts[grow][around], [0])) < 2:
            lean[grow][pieces[grow] == i] = False
    mask = (fair | lean) & ~shown & (classes != INDEX[OUTSIDE])
    lab, n = ndi.label(mask, structure=np.ones((3, 3), int))
    sizes = np.bincount(lab.ravel(), minlength=n + 1)
    return [lab == i for i in np.argsort(-sizes) if i and sizes[i] >= MIN_AREA]


def polygon_area(poly):
    P = np.array(curves.flatten(poly), float)
    x, y = P[:, 0], P[:, 1]
    return abs(float(np.dot(x, np.roll(y, -1)) - np.dot(y, np.roll(x, -1)))) / 2


def trace_floor(fid, reg):
    """The shapes of one floor: {'floor', 'image', 'outline'?, 'areas'}, in the sheet's points."""
    rgba = segment.load(os.path.join(register.IMAGES, register.IMAGE[fid]))
    classes = segment.classify(rgba)
    filled = segment.fill(classes)
    own = FLOORS[fid]['transform']
    # fitted at the upper floors' scale, so the tolerances mean the same on every floor
    to_shared = register.compose(list(own), reg) if own else reg
    back = register.inverse(list(own)) if own else None

    def fitted(mask, how):
        pts = register.apply(to_shared, edge(mask))
        if isinstance(how['sigma'], tuple):
            least, most, share = how['sigma']
            length = float(np.linalg.norm(np.diff(np.vstack([pts, pts[:1]]), axis=0), axis=1).sum())
            how = {**how, 'sigma': min(most, max(least, length / share))}
        poly = curves.fit_closed(pts, **how)
        if back:
            xy = register.apply(back, [p[:2] for p in poly])
            poly = [[round(float(x), 1), round(float(y), 1)] + p[2:] for (x, y), p in zip(xy, poly)]
        return poly

    out = {'floor': fid, 'image': register.IMAGE[fid]}
    if fid in OUTLINE:
        lab, n = ndi.label(segment.footprint(rgba))
        sizes = np.bincount(lab.ravel())[1:]
        out['outline'] = fitted(lab == 1 + int(np.argmax(sizes)), FACADES)
    areas = []
    for name, how in AREAS.items():
        for mask in (sweeping_regions(classes, filled, name) if how is SWEEPING else segment.regions(filled, name, MIN_AREA)):
            poly = fitted(mask, how)
            if len(poly) < 3:
                continue
            ys, xs = np.nonzero(mask)
            k = int(np.argmin((xs - xs.mean()) ** 2 + (ys - ys.mean()) ** 2))  # a point inside, near the middle
            (ax, ay), = register.apply(reg, [[xs[k] + 0.5, ys[k] + 0.5]])
            areas.append({'fill': name, 'at': [round(float(ax), 1), round(float(ay), 1)], 'area': round(polygon_area(poly)), 'polygon': poly})
    out['areas'] = sorted(areas, key=lambda a: (list(AREAS).index(a['fill']), a['at']))
    return out, rgba, filled


def write(shape, path):
    """One vertex list per line: small diffs when a picture or a setting changes."""
    row = lambda poly: '[' + ', '.join(json.dumps(p) for p in poly) + ']'
    lines = ['{', f' "floor": {json.dumps(shape["floor"])},', f' "image": {json.dumps(shape["image"])},']
    if 'outline' in shape:
        lines.append(f' "outline": {row(shape["outline"])},')
    lines.append(' "areas": [')
    for i, a in enumerate(shape['areas']):
        head = ', '.join(f'"{k}": {json.dumps(a[k])}' for k in ('fill', 'at', 'area'))
        lines.append(f'  {{{head}, "polygon": {row(a["polygon"])}}}' + (',' if i < len(shape['areas']) - 1 else ''))
    lines += [' ]', '}']
    with open(path, 'w') as f:
        f.write('\n'.join(lines) + '\n')


def path_for(fid):
    return os.path.join(SHAPES, f"floor-{FLOORS[fid]['label'].lower()}.json")


def preview(shape, rgba, filled, reg, out_dir, zoom=3):
    """`<label>-fills.png` and `<label>-traced.png` in `out_dir`."""
    import cv2
    from PIL import Image
    label = FLOORS[shape['floor']]['label'].lower()
    big = lambda a: np.kron(a, np.ones((zoom, zoom, 1), np.uint8))
    Image.fromarray(big(segment.picture(filled))).save(os.path.join(out_dir, f'{label}-fills.png'))
    alpha = rgba[..., 3:4].astype(np.float32) / 255
    plan = (rgba[..., :3] * alpha + 255 * (1 - alpha)).astype(np.uint8)
    im = cv2.resize(plan, None, fx=zoom, fy=zoom, interpolation=cv2.INTER_CUBIC)
    im = (im * 0.55 + 255 * 0.45).astype(np.uint8)  # faded, so the traced lines read
    inv = register.inverse(reg)
    px = lambda poly: np.round(register.apply(inv, curves.flatten(poly, 1.0)) * zoom).astype(np.int32).reshape(-1, 1, 2)
    for a in shape['areas']:
        colour = tuple(int(c * 0.6) for c in SHOW[a['fill']])
        cv2.polylines(im, [px(a['polygon'])], True, colour, 3, cv2.LINE_AA)
        for p in a['polygon']:
            (x, y), = register.apply(inv, [p[:2]])
            cv2.circle(im, (int(round(x * zoom)), int(round(y * zoom))), 4, (20, 20, 20), -1, cv2.LINE_AA)
    if 'outline' in shape:
        cv2.polylines(im, [px(shape['outline'])], True, (200, 0, 0), 3, cv2.LINE_AA)
        for p in shape['outline']:
            (x, y), = register.apply(inv, [p[:2]])
            cv2.circle(im, (int(round(x * zoom)), int(round(y * zoom))), 5, (120, 0, 0), -1, cv2.LINE_AA)
    Image.fromarray(im).save(os.path.join(out_dir, f'{label}-traced.png'))


def main(argv):
    out_dir = None
    if '--preview' in argv:
        i = argv.index('--preview')
        out_dir = argv[i + 1]
        argv = argv[:i] + argv[i + 2:]
        os.makedirs(out_dir, exist_ok=True)
    regs = register.load()
    os.makedirs(SHAPES, exist_ok=True)
    for fid in argv or sorted(register.IMAGE):
        shape, rgba, filled = trace_floor(fid, regs[fid])
        write(shape, path_for(fid))
        counts = {}
        for a in shape['areas']:
            counts[a['fill']] = counts.get(a['fill'], 0) + 1
        arcs = sum(1 for a in shape['areas'] for p in a['polygon'] if len(p) > 2)
        note = f", outline of {len(shape['outline'])} vertices ({sum(1 for p in shape['outline'] if len(p) > 2)} arcs)" if 'outline' in shape else ''
        print(f"floor {fid}: {', '.join(f'{n} {k}' for k, n in counts.items()) or 'no areas'} ({arcs} arcs){note} -> {os.path.relpath(path_for(fid))}")
        if out_dir:
            preview(shape, rgba, filled, regs[fid], out_dir)


if __name__ == '__main__':
    main(sys.argv[1:])
