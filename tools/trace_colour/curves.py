"""A traced contour as a few straight edges and circular arcs.

The map draws a polygon edge as a straight line or, when its first vertex carries a third
value (a DXF-style bulge, the tangent of a quarter of the arc's included angle, positive when
the arc bows to the right of the direction of travel on a y-down screen), as a circular arc.
`fit_closed` turns a dense closed contour into such a polygon:

1. the contour is resampled evenly and its corners are found (a vertex where the direction
   changes by at least `corner` degrees over `window` on either side: a crescent's tip, a
   building's corner; a curve turns less than that over the same stretch);
2. each stretch between two corners is smoothed along its length with its ends held (so the
   bumps a chair or a mullion leaves go and the tips stay where they are);
3. a stretch that stays within `tol` of its chord is one straight edge; one that stays within
   `tol` of a circular arc through its ends is that arc; otherwise it is fitted with a biarc
   (two arcs that leave its ends along the curve's own tangents and meet with a common
   tangent), or split in two and fitted again while the curve strays more than `tol`. Edges
   that meet inside a stretch keep to the curve's tangent there, so they join smoothly: only
   the corners are corners;
4. a corner between two straight edges is put back on the crossing of the lines fitted to
   them (tracing and smoothing round a corner off).

Needs numpy only.
"""
import math

import numpy as np

EPS = 1e-9
KINK = 4.0  # degrees; edges meeting inside a stretch may differ in direction by this much at most


# ---------------------------------------------------------------------------------------
# polylines
# ---------------------------------------------------------------------------------------
def resample(points, step, closed=True):
    """Points every `step` along a polyline (closed: the last point is joined to the first)."""
    P = np.asarray(points, float)
    if closed:
        P = np.vstack([P, P[:1]])
    seg = np.linalg.norm(np.diff(P, axis=0), axis=1)
    keep = np.concatenate([[True], seg > EPS])
    P = P[keep]
    s = np.concatenate([[0.0], np.cumsum(np.linalg.norm(np.diff(P, axis=0), axis=1))])
    total = s[-1]
    n = max(int(round(total / step)), 8 if closed else 2)
    t = np.linspace(0.0, total, n, endpoint=not closed)
    return np.column_stack([np.interp(t, s, P[:, 0]), np.interp(t, s, P[:, 1])])


def _kernel(sigma, limit):
    r = max(1, min(int(math.ceil(3 * sigma)), limit))
    k = np.exp(-0.5 * (np.arange(-r, r + 1) / sigma) ** 2)
    return k / k.sum(), r


def _blur_closed(P, sigma):
    k, r = _kernel(sigma, len(P) // 2)
    Q = np.vstack([P[-r:], P, P[:r]])
    return np.column_stack([np.convolve(Q[:, 0], k, 'valid'), np.convolve(Q[:, 1], k, 'valid')])


def _blur_open(P, sigma):
    """Both ends held: the run is continued past each end by its mirror image through that end."""
    k, r = _kernel(sigma, len(P) - 1)
    Q = np.vstack([2 * P[0] - P[r:0:-1], P, 2 * P[-1] - P[-2:-r - 2:-1]])
    S = np.column_stack([np.convolve(Q[:, 0], k, 'valid'), np.convolve(Q[:, 1], k, 'valid')])
    S[0], S[-1] = P[0], P[-1]
    return S


def _smooth(P, sigma, blur):
    """A run of evenly spaced points, low-pass filtered along its length (`sigma` in points of
    the run). A plain blur pulls every curve towards its centre; twice the blur less the blur
    of the blur passes the long sweeps unchanged and still drops the ripples."""
    if sigma <= 0 or len(P) < 5:
        return P.copy()
    once = blur(P, sigma)
    return 2 * once - blur(once, sigma)


def smooth_closed(P, sigma):
    return _smooth(P, sigma, _blur_closed)


def smooth_open(P, sigma):
    return _smooth(P, sigma, _blur_open)


def turning(P, k):
    """Degrees by which a closed run of points changes direction at each point, measured
    between the chords to the points `k` before and `k` after it."""
    a = P - np.roll(P, k, axis=0)
    b = np.roll(P, -k, axis=0) - P
    cross = a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0]
    dot = (a * b).sum(1)
    return np.degrees(np.arctan2(cross, dot))


def find_corners(P, k, min_turn):
    """Indices of the corners of a closed run of evenly spaced points: the points where the
    direction changes most, by at least `min_turn` degrees, no two within `k` of each other."""
    t = np.abs(turning(P, k))
    n = len(P)
    order = np.argsort(-t)
    taken = np.zeros(n, bool)
    out = []
    for i in order:
        if t[i] < min_turn:
            break
        if taken[i]:
            continue
        out.append(int(i))
        idx = np.arange(i - k, i + k + 1) % n
        taken[idx] = True
    return sorted(out)


# ---------------------------------------------------------------------------------------
# arcs
# ---------------------------------------------------------------------------------------
def bulge_of(a, b, tangent):
    """Bulge of the arc from a to b that leaves a along `tangent`."""
    d = np.asarray(b, float) - np.asarray(a, float)
    chord = np.linalg.norm(d)
    if chord < EPS:
        return 0.0
    c = d / chord
    t = np.asarray(tangent, float)
    t = t / (np.linalg.norm(t) or 1.0)
    # the angle from the chord to the tangent; the arc's included angle is twice that
    alpha = math.atan2(c[0] * t[1] - c[1] * t[0], float(np.dot(c, t)))
    # the arc bows to the side its tangent leaves the chord on: (-dy, dx), the right of travel
    # on a y-down screen, when `alpha` is positive
    return math.tan(alpha / 2)


def arc_points(a, b, bulge, step_deg=2.0):
    """Points along the edge from a to b (both included): the chord, or the arc of that bulge."""
    a, b = np.asarray(a, float), np.asarray(b, float)
    d = b - a
    chord = np.linalg.norm(d)
    if abs(bulge) < 1e-6 or chord < EPS:
        return np.array([a, b])
    theta = 4 * math.atan(abs(bulge))
    r = chord / (2 * math.sin(theta / 2))
    sag = abs(bulge) * chord / 2
    sign = 1.0 if bulge > 0 else -1.0
    n = np.array([-d[1], d[0]]) / chord * sign
    centre = (a + b) / 2 - n * (r - sag)
    a0 = math.atan2(a[1] - centre[1], a[0] - centre[0])
    mid = (a + b) / 2 + n * sag
    am = math.atan2(mid[1] - centre[1], mid[0] - centre[0])
    dm = (am - a0 + math.pi) % (2 * math.pi) - math.pi
    sweep = math.copysign(theta, dm)
    steps = max(2, int(math.ceil(abs(math.degrees(sweep)) / step_deg)))
    t = a0 + sweep * np.linspace(0.0, 1.0, steps + 1)
    pts = np.column_stack([centre[0] + r * np.cos(t), centre[1] + r * np.sin(t)])
    pts[0], pts[-1] = a, b
    return pts


def flatten(poly, step_deg=2.0, closed=True):
    """The vertices of a polygon with every arc edge replaced by points along it."""
    out = []
    n = len(poly)
    for i in range(n if closed else n - 1):
        p, q = poly[i], poly[(i + 1) % n]
        b = p[2] if len(p) > 2 else 0.0
        out.extend(arc_points(p[:2], q[:2], b, step_deg)[:-1].tolist())
    if not closed:
        out.append([float(poly[-1][0]), float(poly[-1][1])])
    return out


def biarc(p0, t0, p1, t1):
    """The junction of the biarc from p0 (leaving along the unit tangent t0) to p1 (arriving
    along t1): the two arcs meet there with a common tangent, each the same distance `d` from
    its end's tangent line crossing. None when no such junction exists ahead of p0."""
    v = p1 - p0
    t = t0 + t1
    vv, vt, tt = float(v @ v), float(v @ t), float(t0 @ t1)
    den = 2.0 * (1.0 - tt)
    if den < 1e-9:  # parallel tangents
        vt1 = float(v @ t1)
        if abs(vt1) < 1e-9:
            return None
        d = vv / (4.0 * vt1)
    else:
        disc = vt * vt + den * vv
        d = (-vt + math.sqrt(disc)) / den
    if not np.isfinite(d) or d <= 0:
        return None
    return (p0 + p1 + d * (t0 - t1)) / 2.0


def _dist_to_polyline(P, L):
    """Distance from each point of P to the polyline L."""
    a, b = L[:-1], L[1:]
    ab = b - a
    den = (ab * ab).sum(1)
    den[den < EPS] = EPS
    ap = P[:, None, :] - a[None, :, :]
    t = np.clip((ap * ab[None]).sum(2) / den[None], 0.0, 1.0)
    q = a[None] + t[..., None] * ab[None]
    return np.sqrt(((P[:, None, :] - q) ** 2).sum(2)).min(1)


def _unit(v):
    n = np.linalg.norm(v)
    return v / n if n > EPS else None


def _angle(u, v):
    """Degrees between two unit vectors."""
    return math.degrees(math.acos(max(-1.0, min(1.0, float(u @ v)))))


def _arc_through(P):
    """(bulge, tangent leaving P[0], tangent reaching P[-1]) of the circular arc from P[0] to
    P[-1] that lies closest to the points between, or None when they call for no arc (they are
    straight, or wind more than a half-turn)."""
    a, b = P[0], P[-1]
    d = b - a
    chord = np.linalg.norm(d)
    if chord < EPS or len(P) < 3:
        return None
    mid = (a + b) / 2
    right = np.array([-d[1], d[0]]) / chord
    Q = P[1:-1] - mid
    B = Q @ right
    A = (Q * Q).sum(1) - (chord / 2) ** 2
    den = float((B * B).sum())
    if den < EPS:
        return None
    lam = float((A * B).sum()) / (2 * den)   # the centre is mid + lam * right
    side = 1.0 if B.sum() > 0 else -1.0      # the side of the chord the points bow to
    if lam * side > 0:                       # centre on the points' side: more than a half-turn
        return None
    r = math.hypot(chord / 2, lam)
    bulge = side * (r - abs(lam)) / (chord / 2)
    half = 2 * math.atan(abs(bulge))         # the angle between the chord and the arc's end tangents
    c, s = math.cos(half), math.sin(half) * side
    u = d / chord
    t0 = np.array([u[0] * c - u[1] * s, u[0] * s + u[1] * c])
    t1 = np.array([u[0] * c + u[1] * s, -u[0] * s + u[1] * c])
    return bulge, t0, t1


def _candidate(P, t0, t1, free0, free1, tol, line_tol):
    """The single edge (its bulge; 0 for a straight one) that may stand for the run of points
    P, or None: it must stay within tolerance of the run and, at an end that is not free,
    leave along that end's tangent to within KINK degrees."""
    a, b = P[0], P[-1]
    chord = np.linalg.norm(b - a)
    if chord < EPS:
        return None
    u = (b - a) / chord
    held = lambda c0, c1: ((free0 or t0 is None or _angle(c0, t0) <= KINK) and (free1 or t1 is None or _angle(c1, t1) <= KINK))
    if _dist_to_polyline(P, np.array([a, b])).max() <= line_tol and held(u, u):
        return 0.0
    arc = _arc_through(P)
    if arc is not None and abs(arc[0]) < 1.0 and held(arc[1], arc[2]):
        curve = arc_points(a, b, arc[0])
        if _dist_to_polyline(P, curve).max() <= tol and _dist_to_polyline(curve, P).max() <= tol:
            return arc[0]
    return None


def _fit_stretch(S, i0, i1, t0, t1, tol, line_tol, reach, free0=False, free1=False, depth=0):
    """Edges for the points S[i0..i1] as [start point, bulge, i0, i1] (the last point is the
    next edge's start). The run leaves S[i0] along t0 and reaches S[i1] along t1; an end that
    is `free` (a corner) may leave in any direction, the others keep to their tangent, so
    edges meeting inside a stretch join smoothly."""
    P = S[i0:i1 + 1]
    a, b = P[0], P[-1]
    if len(P) < 3 or np.linalg.norm(b - a) < EPS:
        return [[a, 0.0, i0, i1]]
    one = _candidate(P, t0, t1, free0, free1, tol, line_tol)
    if one is not None:
        return [[a, one, i0, i1]]
    if len(P) >= 4 and t0 is not None and t1 is not None:
        j = biarc(a, t0, b, t1)
        if j is not None and np.linalg.norm(j - a) > EPS and np.linalg.norm(b - j) > EPS:
            b0 = bulge_of(a, j, t0)
            b1 = -bulge_of(b, j, -t1)
            if abs(b0) < 1.0 and abs(b1) < 1.0:  # an arc of less than a half-turn each
                curve = np.vstack([arc_points(a, j, b0)[:-1], arc_points(j, b, b1)])
                if _dist_to_polyline(P, curve).max() <= tol and _dist_to_polyline(curve, P).max() <= tol:
                    m = i0 + int(np.argmin(((P - j) ** 2).sum(1)))
                    m = min(max(m, i0 + 1), i1 - 1)
                    return [[a, b0, i0, m], [j, b1, m, i1]]
    if len(P) < 6 or depth > 12:
        return [[S[i], 0.0, i, i + 1] for i in range(i0, i1)]
    m = (i0 + i1) // 2
    w = max(1, min(reach, m - i0, i1 - m))
    tm = _unit(S[m + w] - S[m - w])
    return (_fit_stretch(S, i0, m, t0, tm, tol, line_tol, reach, free0, False, depth + 1)
            + _fit_stretch(S, m, i1, tm, t1, tol, line_tol, reach, False, free1, depth + 1))


def _edge_tangents(a, b, bulge):
    """Unit tangents at the start and the end of the edge from a to b."""
    d = b - a
    chord = np.linalg.norm(d)
    u = d / chord if chord > EPS else np.array([1.0, 0.0])
    half = 2 * math.atan(bulge)
    c, s = math.cos(half), math.sin(half)
    return np.array([u[0] * c - u[1] * s, u[0] * s + u[1] * c]), np.array([u[0] * c + u[1] * s, -u[0] * s + u[1] * c])


def _merge(S, edges, end, t0, t1, free0, free1, tol, line_tol):
    """Neighbouring edges of one stretch joined wherever a single edge can stand for both (the
    stretch was split in halves, not where its shape changes). `end` is the stretch's last point."""
    edges = [list(e) for e in edges]
    changed = True
    while changed and len(edges) > 1:
        changed = False
        for k in range(len(edges) - 1):
            a = edges[k][0]
            b = edges[k + 2][0] if k + 2 < len(edges) else end
            P = np.vstack([a, S[edges[k][2] + 1:edges[k + 1][3]], b])
            if k == 0:
                ta, fa = t0, free0
            else:
                ta, fa = _edge_tangents(edges[k - 1][0], a, edges[k - 1][1])[1], False
            if k + 2 >= len(edges):
                tb, fb = t1, free1
            else:
                after = edges[k + 3][0] if k + 3 < len(edges) else end
                tb, fb = _edge_tangents(b, after, edges[k + 2][1])[0], False
            one = _candidate(P, ta, tb, fa, fb, tol, line_tol)
            if one is not None:
                edges[k:k + 2] = [[a, one, edges[k][2], edges[k + 1][3]]]
                changed = True
                break
    return edges


def _end_tangents(S, reach):
    """Unit tangents at the two ends of an open run: the run's direction between `reach` and
    twice `reach` points in from each end, past the stretch a traced corner is rounded over."""
    r = max(1, min(reach, (len(S) - 1) // 4))
    return _unit(S[2 * r] - S[r]), _unit(S[-1 - r] - S[-1 - 2 * r])


def _fit_line(P):
    """(point, unit direction) of the least-squares line through points."""
    c = P.mean(0)
    _, _, vt = np.linalg.svd(P - c)
    return c, vt[0]


def _cross_lines(l1, l2):
    (p, u), (q, v) = l1, l2
    den = u[0] * v[1] - u[1] * v[0]
    if abs(den) < 1e-6:
        return None
    w = q - p
    s = (w[0] * v[1] - w[1] * v[0]) / den
    return p + s * u


def fit_closed(points, tol=1.5, step=1.0, sigma=4.0, corner=40.0, window=10.0, line_tol=None, sharpen=6.0, min_len=3.0):
    """A closed contour as a polygon of straight edges and arcs: [[x, y] or [x, y, bulge], ...].

    `tol`      how far the result may stray from the smoothed contour;
    `step`     spacing the contour is resampled at;
    `sigma`    how hard each stretch is smoothed along its length (a distance);
    `corner`   a change of direction of at least this many degrees ...
    `window`   ... over this distance on either side is a corner, kept sharp;
    `line_tol` a stretch within this of its chord is a straight edge (default: `tol`);
    `sharpen`  a corner between two straight edges moves at most this far onto their crossing;
    `min_len`  edges shorter than this are dropped (a blunted tip becomes one vertex).
    """
    line_tol = tol if line_tol is None else line_tol
    P = resample(points, step)
    n = len(P)
    k = max(2, int(round(window / step)))
    if n < 4 * k:
        k = max(2, n // 8)
    sig = sigma / step
    reach = max(2, k)  # points on either side a tangent inside a stretch is measured over
    # corners are looked for on a lightly smoothed copy, so pixel steps do not count as turns
    C = find_corners(smooth_closed(P, max(1.0, sig / 3)), k, corner)
    edges = []      # [x, y, bulge]
    runs = []       # per stretch: (index of its first edge, raw points)

    def stretch(S, t0, t1, free0, free1):
        got = _fit_stretch(S, 0, len(S) - 1, t0, t1, tol, line_tol, reach, free0, free1)
        got = _merge(S, got, S[-1], t0, t1, free0, free1, tol, line_tol)
        return [[float(p[0]), float(p[1]), float(b)] for p, b, _, _ in got]

    if not C:
        S = smooth_closed(P, sig)
        S = np.vstack([S, S[:1]])
        w = min(reach, (len(S) - 1) // 4)
        t = _unit(S[w] - S[-1 - w])
        h = len(S) // 2
        tm = _unit(S[h + w] - S[h - w])
        edges = stretch(S[:h + 1], t, tm, False, False) + stretch(S[h:], tm, t, False, False)
    else:
        for a, b in zip(C, C[1:] + [C[0] + n]):
            idx = np.arange(a, b + 1) % n
            raw = P[idx]
            S = smooth_open(raw, sig)
            t0, t1 = _end_tangents(S, max(2, k // 2))
            runs.append((len(edges), raw))
            if len(C) == 1:  # a single corner (a teardrop): the stretch comes back to its start, so it is fitted in two halves
                h = len(S) // 2
                w = min(reach, h // 2)
                tm = _unit(S[h + w] - S[h - w])
                edges += stretch(S[:h + 1], t0, tm, True, False) + stretch(S[h:], tm, t1, False, True)
            else:
                edges += stretch(S, t0, t1, True, True)
        runs.append((len(edges), None))
        # a corner between two straight stretches: the crossing of the lines through them
        m = len(runs) - 1
        for i in range(m):
            j = (i - 1) % m
            e0, e1 = runs[i][0], runs[i + 1][0]
            p0, p1 = runs[j][0], runs[j + 1][0]
            one_line = lambda s, e: e - s == 1 and abs(edges[s][2]) < 1e-9
            if not (one_line(e0, e1) and one_line(p0, p1)):
                continue
            trim = lambda R: R[len(R) // 8:len(R) - len(R) // 8] if len(R) >= 16 else R
            x = _cross_lines(_fit_line(trim(runs[j][1])), _fit_line(trim(runs[i][1])))
            if x is not None and np.linalg.norm(x - np.array(edges[e0][:2])) <= sharpen:
                edges[e0][0], edges[e0][1] = float(x[0]), float(x[1])
    return at_least(tidy(edges, min_len=min_len), 3)


def tidy(edges, min_sag=0.3, min_len=0.5, digits=1):
    """Rounded vertices; an arc bowing less than `min_sag` becomes straight, a run of edges
    shorter than `min_len` shrinks to one vertex at its middle, and straight edges in one line
    are joined."""
    pts = [[float(e[0]), float(e[1]), float(e[2]) if len(e) > 2 else 0.0] for e in edges]
    changed = True
    while changed and len(pts) > 3:
        changed = False
        for i in range(len(pts)):
            p, q = pts[i], pts[(i + 1) % len(pts)]
            if math.hypot(q[0] - p[0], q[1] - p[1]) < min_len:
                # the short edge's two ends become their midpoint, which the edge before now reaches
                mid = [(p[0] + q[0]) / 2, (p[1] + q[1]) / 2, q[2]]
                j = (i + 1) % len(pts)
                pts[j] = mid
                del pts[i]
                changed = True
                break
    out = []
    for i, e in enumerate(pts):
        q = pts[(i + 1) % len(pts)]
        chord = math.hypot(q[0] - e[0], q[1] - e[1])
        out.append([e[0], e[1], 0.0 if abs(e[2]) * chord / 2 < min_sag else e[2]])
    changed = True
    while changed and len(out) > 3:
        changed = False
        for i in range(len(out)):
            a, b, c = out[i - 1], out[i], out[(i + 1) % len(out)]
            if a[2] or b[2]:
                continue
            u = np.array([b[0] - a[0], b[1] - a[1]])
            v = np.array([c[0] - b[0], c[1] - b[1]])
            lu, lv = np.linalg.norm(u), np.linalg.norm(v)
            if lu < EPS or lv < EPS:
                del out[i]
                changed = True
                break
            off = abs(u[0] * v[1] - u[1] * v[0]) / np.linalg.norm(u + v) if np.linalg.norm(u + v) > EPS else 1e9
            if (u @ v) > 0 and off < 0.15:
                del out[i]
                changed = True
                break
    return [[round(x, digits), round(y, digits)] + ([round(b, 4)] if b else []) for x, y, b in out]


def at_least(poly, n):
    """A polygon of at least `n` vertices: while it has fewer, its longest arc is cut in two
    at its middle (two tips joined by two arcs make a shape, but not a polygon to most code)."""
    poly = [list(p) for p in poly]
    while 0 < len(poly) < n:
        arcs = [i for i, p in enumerate(poly) if len(p) > 2 and p[2]]
        if not arcs:
            break
        length = lambda i: abs(poly[i][2]) * math.hypot(poly[(i + 1) % len(poly)][0] - poly[i][0], poly[(i + 1) % len(poly)][1] - poly[i][1])
        i = max(arcs, key=length)
        p, q = poly[i], poly[(i + 1) % len(poly)]
        pts = arc_points(p[:2], q[:2], p[2], step_deg=0.25)
        m = pts[len(pts) // 2]
        half = round(math.tan(math.atan(p[2]) / 2), 4)  # half the included angle on either side
        poly[i:i + 1] = [[p[0], p[1], half], [round(float(m[0]), 1), round(float(m[1]), 1), half]]
    return poly


def max_deviation(poly, points):
    """How far the contour `points` strays from the polygon and the polygon from the contour."""
    L = np.array(flatten(poly) + [list(poly[0][:2])], float)
    P = np.asarray(points, float)
    Pc = np.vstack([P, P[:1]])
    return float(max(_dist_to_polyline(P, L).max(), _dist_to_polyline(L, Pc).max()))
