"""The colour pass in the emitter: piazzas and the outline from the website plans.

`tools/trace_colour/trace.py` reads the website floor plans by their fills and writes, per
floor, `tools/trace_colour/shapes/floor-<label>.json` in the sheet's PDF points: the regions
of the piazzas' gold as smooth polygons (straight edges and arcs, the furniture ignored) and,
where the picture is cut out along the building, its footprint. The CAD sheets draw no line
around a piazza (it is a patch of floor, not a room), so `emit_ts.py` takes these shapes:

* `plan` pairs every gold region with the room of the CAD trace it lies on. A room the plan
  names a piazza or open study space takes the region as its shape, unless floors.py draws
  it by hand (the Lower Level's study ovals are fitted to their walls). A region no such room
  claims and no other room already covers (the Flexible Work Area on Floor 1 is shaded gold
  too, and has walls) becomes a piazza of its own, without a number.
* `place` fits a region among the finished rooms: it stays `GAP` clear of every room, of the
  atrium's rail and stairs and of the outline; a sliver left between it and a wall it stands
  against (narrower than twice `SNAP`: a row of benches the colours gave away) is filled, so
  its wall sides are the CAD's walls and its open sides the picture's; and it is fitted with
  arcs again where that changed it.
* `outline` takes the traced footprint for the floor's outline when it agrees with the CAD's
  (they overlap by `OUTLINE_IOU` at least; where they part, the report says by how much).
  The rooms keep the walls the CAD gave them and are only clipped to it.

A floor without a shapes file is emitted from the CAD trace alone, as before.
"""
import json
import os
import sys

from shapely.geometry import MultiPolygon, Point, Polygon
from shapely.ops import unary_union

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..', 'trace_colour'))
import curves  # noqa: E402
from legend import STUDENT_FILLS as SWEPT_FILLS  # noqa: E402  (the fills traced into open areas: the piazzas' gold)

SHAPES = os.path.join(HERE, '..', 'trace_colour', 'shapes')

SWEPT_NAMES = ('PIAZZA', 'OPEN STUDY')  # plan names of the rooms drawn from them
MATCH = 0.2        # a region is a room's when they share this much of the smaller of the two
COVERED = 0.5      # a region this much inside rooms that keep their shape is not a piazza of its own
GAP = 6.0          # pt; a piazza stays this clear of the rooms around it (a lab's wall, the atrium's rail) and of the
                   # outline: about a wall's thickness, enough to show as a gap on the map at any zoom
SNAP = 6.0         # pt; slivers narrower than twice this between a piazza and a wall it stands against are filled
MIN_AREA = 400.0   # pt²; what is left of a region once the rooms are cut out of it must be this big
OUTLINE_IOU = 0.98  # the traced footprint is the outline when it overlaps the CAD's this well
REFIT = dict(tol=1.0, step=1.0, sigma=2.0, corner=30.0, window=8.0, min_len=3.0)


def load(fid, label):
    """The shapes file of a floor, or None."""
    path = os.path.join(SHAPES, f'floor-{label.lower()}.json')
    if not os.path.exists(path):
        return None
    with open(path) as f:
        return json.load(f)


def geom(poly, holes=()):
    return Polygon(curves.flatten(poly), [curves.flatten(h) for h in holes]).buffer(0)


def biggest(g):
    return max(g.geoms, key=lambda q: q.area) if isinstance(g, MultiPolygon) else g


def is_swept(room, cfg):
    """A room of the trace whose shape comes from the colours: a piazza or an open study space
    by name, not drawn by hand."""
    return any(n in room['name'].upper() for n in SWEPT_NAMES) and room['id'] not in cfg['hand']


def plan(shapes, rooms, cfg):
    """({room id: region polygon} for the rooms drawn from a region, [region polygon] for the
    regions that are piazzas of their own, a line of text for the log)."""
    regions = [a for a in shapes['areas'] if a['fill'] in SWEPT_FILLS]
    G = [geom(a['polygon']) for a in regions]
    drawn = [r for r in rooms if r.get('polygon') and len(r['polygon']) >= 3]
    R = {r['id']: geom(r['polygon'], r.get('holes', [])) for r in drawn}
    swept = [r['id'] for r in drawn if is_swept(r, cfg)]
    share = lambda g, r: g.intersection(r).area / max(min(g.area, r.area), 1e-9)
    taken, by_room = set(), {}
    # the best pairs first, each room and each region once
    pairs = sorted(((share(G[i], R[rid]), rid, i) for rid in swept for i in range(len(G))), reverse=True)
    for s, rid, i in pairs:
        if s < MATCH or rid in by_room or i in taken:
            continue
        by_room[rid] = regions[i]['polygon']
        taken.add(i)
    kept = unary_union([R[rid] for rid in R if rid not in by_room]) if len(R) > len(by_room) else Polygon()
    own, covered = [], 0
    for i, g in enumerate(G):
        if i in taken:
            continue
        if g.intersection(kept).area >= COVERED * g.area:
            covered += 1
            continue
        own.append((regions[i]['at'], regions[i]['polygon']))
    own = [p for _, p in sorted(own, key=lambda t: t[0])]
    unmatched = [rid for rid in swept if rid not in by_room]
    note = (f"{len(by_room)} of {len(swept)} piazzas drawn from the plan's colours ({', '.join(sorted(by_room)) or 'none'}), "
            f"{len(own)} more without a number, {covered} gold regions left to the rooms that cover them"
            + (f"; no region for {', '.join(unmatched)}: drawn from the CAD patch" if unmatched else ''))
    return by_room, own, note


def place(poly, blocked, inside, unit=1.0):
    """(polygon, holes) of a traced region fitted among the finished rooms (`blocked`: their
    union) inside the building (`inside`), or None when nothing of it is left. `unit` is the
    length of a point of the upper floors' sheets in this sheet's points."""
    g = geom(poly)
    gap, snap = GAP * unit, SNAP * unit
    reach = g.buffer(3 * snap)
    # what the area may stand against: the rooms and the outside, near it
    against = unary_union([blocked.intersection(reach), reach.difference(inside)])
    # closing the area together with them fills the slivers between; only next to the area
    filled = g.union(against).buffer(snap).buffer(-snap).difference(against).intersection(g.buffer(snap))
    grown = g.union(filled)
    out = biggest(grown.intersection(inside.buffer(-gap)).difference(blocked.buffer(gap)).buffer(0))
    if out.is_empty or out.geom_type != 'Polygon' or out.area < MIN_AREA * unit * unit:
        return None
    holes = [[[round(x, 1), round(y, 1)] for x, y in h.coords[:-1]] for h in out.interiors if Polygon(h).area >= 20 * unit * unit]
    if out.symmetric_difference(g).area <= unit * unit:
        return [list(p) for p in poly], holes  # untouched: as traced
    how = {k: (v * unit if k in ('tol', 'step', 'sigma', 'window', 'min_len') else v) for k, v in REFIT.items()}
    fit = curves.fit_closed(list(out.exterior.coords)[:-1], **how)
    # fitting may not push the area back over a room: keep the cut shape's own vertices then
    f = geom(fit)
    if len(fit) < 3 or not f.is_valid or f.intersection(blocked).area > 0.5 * unit * unit or f.difference(inside).area > 0.5 * unit * unit:
        fit = [[round(x, 1), round(y, 1)] for x, y in out.simplify(0.3 * unit).exterior.coords[:-1]]
    return fit, holes


def outline(shapes, cad_outlines):
    """(the traced footprint or None, a line of text for the log). The footprint stands for the
    largest outline of the CAD trace when the two overlap by OUTLINE_IOU at least."""
    traced = shapes.get('outline')
    if not traced or not cad_outlines:
        return None, None
    t, c = geom(traced), geom(cad_outlines[0])
    iou = t.intersection(c).area / t.union(c).area
    def reach(ring, other):
        """How far one outline runs outside the other."""
        pts = curves.resample(list(ring.exterior.coords)[:-1], 2.0)
        return max((other.exterior.distance(Point(p)) for p in pts if not other.contains(Point(p))), default=0.0)
    note = (f"traced footprint ({len(traced)} vertices, {sum(len(p) > 2 for p in traced)} arcs) against the CAD outline ({len(cad_outlines[0])} vertices): "
            f"IoU {iou:.4f}, up to {reach(t, c):.1f} pt outside it and {reach(c, t):.1f} pt inside")
    if iou < OUTLINE_IOU:
        return None, note + f': below {OUTLINE_IOU}, the CAD outline is kept'
    return traced, note + ': taken as the outline'
