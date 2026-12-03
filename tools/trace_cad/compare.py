"""Parity of a traced floor against the committed level file.

Usage: python3 compare.py <workdir> <floor id> [--all]

Every numbered room of src/data/gateway/level<id>.ts is matched by id with the room in
<workdir>/<pdf>_rooms.json and their overlap (IoU) reported, in the sheet's coordinates.
Hand-drawn rooms (floors.py `hand`) are listed but not scored, and neither are the piazzas
the emitter draws from the website plan's colours (colour.py; the CAD trace only has their
patch areas). This is the acceptance test for every change to the tracer: a change may not
lower the counts on any floor.
"""
import json
import math
import os
import re
import sys

from shapely.geometry import Polygon

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'departments'))
import colour  # noqa: E402
from floors import FLOORS  # noqa: E402
from levels import flatten, read_origin, read_rooms  # noqa: E402

THRESHOLDS = (0.95, 0.9, 0.8)


def frame_to_sheet(fid):
    """Frame coordinates back to the sheet's PDF points (the Lower Level through the inverse
    of its registration transform)."""
    ox, oy = read_origin()
    t = FLOORS[fid]['transform']
    if not t:
        return lambda x, y: (x + ox, y + oy)
    s, deg, dx, dy = t
    c, si = math.cos(math.radians(deg)), math.sin(math.radians(deg))

    def inv(x, y):
        X, Y = x + ox - dx, y + oy - dy
        return ((c * X + si * Y) / s, (-si * X + c * Y) / s)
    return inv


def report(workdir, fid, show_all=False):
    cfg = FLOORS[fid]
    traced = json.load(open(os.path.join(workdir, f"{cfg['pdf']}_rooms.json")))
    by_id = {r['id']: r for r in traced['rooms']}
    number_re = re.compile(cfg['number_re'])
    to_sheet = frame_to_sheet(fid)
    shapes = colour.load(fid, cfg['label'])
    swept = set(colour.plan(shapes, traced['rooms'], cfg)[0]) if shapes else set()
    rows = []
    for r in read_rooms(fid):
        rid = r['id'].upper()
        if not number_re.match(rid) or rid in cfg['skip']:
            continue
        ref = Polygon([to_sheet(x, y) for x, y in flatten(r['polygon'])]).buffer(0)
        if rid in cfg['hand']:
            rows.append((rid, r['category'], 'hand', None))
            continue
        if rid in swept:
            rows.append((rid, r['category'], 'colour', None))
            continue
        t = by_id.get(rid)
        if t is None:
            rows.append((rid, r['category'], 'missing', None))
            continue
        g = Polygon(flatten(t['polygon']), [flatten(h) for h in t.get('holes', [])]).buffer(0)
        u = g.union(ref).area
        rows.append((rid, r['category'], t['kind'], g.intersection(ref).area / u if u else 0.0))
    scored = [x for x in rows if x[3] is not None]
    enclosed = [x for x in scored if x[1] != 'open']
    print(f"floor {fid}: {len(rows)} numbered rooms in level{fid}.ts: {len(scored)} traced, "
          f"{sum(x[2] == 'missing' for x in rows)} missing, {sum(x[2] == 'hand' for x in rows)} hand-drawn"
          + (f", {len(swept)} drawn from the plan's colours" if swept else ''))
    for thr in THRESHOLDS:
        print(f"  IoU >= {thr}: {sum(x[3] >= thr for x in enclosed)} of {len(enclosed)} enclosed, {sum(x[3] >= thr for x in scored)} of {len(scored)} all")
    cats = {}
    for x in scored:
        cats.setdefault(x[1], []).append(x[3])
    for cat, v in sorted(cats.items()):
        v.sort()
        print(f"  {cat}: n={len(v)} median {v[len(v) // 2]:.2f} below 0.8: {sum(i < 0.8 for i in v)}")
    worst = sorted((x for x in rows if x[3] is None and x[2] == 'missing' or (x[3] is not None and x[3] < 0.8)), key=lambda x: (x[3] is not None, x[3] or 0))
    for x in (rows if show_all else worst):
        print(f"    {x[0]:7} {x[1]:10} {x[2]:8} {'' if x[3] is None else f'{x[3]:.3f}'}")
    # the outline: overlap and the furthest point from the committed one (the facades' arcs
    # are flattened on both sides), with the vertex and arc counts
    committed = read_outline(fid)
    if committed is not None and traced['outlines']:
        ref = Polygon([to_sheet(x, y) for x, y in flatten(committed)]).buffer(0)
        o = traced['outlines'][0]
        g = Polygon(flatten(o)).buffer(0)
        print(f"  outline: IoU {g.intersection(ref).area / g.union(ref).area:.4f}, furthest {g.hausdorff_distance(ref):.1f} pt from the committed one, "
              f"{len(o)} vertices ({sum(len(p) > 2 for p in o)} arcs) vs {len(committed)} ({sum(len(p) > 2 for p in committed)} arcs)"
              + (' (the committed one is the footprint traced from the website plan)' if shapes and colour.outline(shapes, traced['outlines'])[0] else ''))
    return rows


def read_outline(fid):
    """The committed outline of a level, in frame coordinates (vertices may carry a bulge)."""
    import levels
    path = os.path.join(levels.GATEWAY, f'level{fid}.ts')
    if not os.path.exists(path):
        return None
    for line in open(path):
        if line.startswith('export const outline'):
            return json.loads(levels._ts_to_json(line.split('=', 1)[1].rstrip().rstrip(';')))
    return None


if __name__ == '__main__':
    report(sys.argv[1], sys.argv[2], '--all' in sys.argv)
