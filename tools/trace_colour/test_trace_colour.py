"""Tests for the colour pass. Run from this directory: `python3 -m unittest -v`.

The curve fitter and the segmentation are tested on shapes drawn here; the committed shapes
files and the registration are checked against the pictures and the map's level files.
"""
import json
import math
import os
import sys
import unittest

import numpy as np

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)
sys.path.insert(0, os.path.join(HERE, '..', 'departments'))
import curves  # noqa: E402
import register  # noqa: E402
import segment  # noqa: E402
import trace  # noqa: E402
from legend import FILLS, INDEX  # noqa: E402
from levels import flatten as map_flatten  # noqa: E402  (the construction src/map/geometry.ts draws arcs with)


def area(points):
    P = np.asarray(points, float)
    return abs(float(np.dot(P[:, 0], np.roll(P[:, 1], -1)) - np.dot(P[:, 1], np.roll(P[:, 0], -1)))) / 2


def crescent():
    """Two arcs between two sharp tips."""
    a = np.linspace(-1.0, 1.0, 120)
    outer = np.column_stack([100 * np.sin(a), 100 * np.cos(a)])
    inner = np.column_stack([100 * np.sin(a[::-1]), 100 * np.cos(1.0) + (100 * np.cos(a[::-1]) - 100 * np.cos(1.0)) * 0.35])
    return np.vstack([outer, inner[1:-1]])


class Curves(unittest.TestCase):
    def test_a_circle_is_a_few_arcs(self):
        t = np.linspace(0, 2 * np.pi, 400, endpoint=False)
        circle = np.column_stack([100 + 50 * np.cos(t), 100 + 50 * np.sin(t)])
        poly = curves.fit_closed(circle)
        self.assertLessEqual(len(poly), 4)
        self.assertTrue(all(len(p) == 3 for p in poly))
        self.assertLess(curves.max_deviation(poly, circle), 0.5)

    def test_a_crescent_keeps_its_tips(self):
        pts = crescent()
        poly = curves.fit_closed(pts)
        self.assertLessEqual(len(poly), 6)
        tips = [pts[0], pts[119]]
        for tip in tips:
            self.assertLess(min(math.dist(tip, p[:2]) for p in poly), 1.5)
        self.assertLess(curves.max_deviation(poly, curves.resample(pts, 1.0)), 1.5)

    def test_a_teardrop_with_one_tip_is_fitted(self):
        t = np.linspace(0, np.pi, 200)
        # the tip at the origin, where the curve leaves and comes back at a right angle
        pts = np.column_stack([120 * np.sin(t) * np.cos(t - np.pi / 4), 120 * np.sin(t) * np.sin(t - np.pi / 4)])[:-1]
        poly = curves.fit_closed(pts, corner=50.0)
        self.assertGreaterEqual(len(poly), 3)
        self.assertLess(min(math.hypot(*p[:2]) for p in poly), 1.5)
        self.assertLess(curves.max_deviation(poly, curves.resample(pts, 1.0)), 2.0)

    def test_noisy_straight_walls_are_straight_and_corners_sharp(self):
        rect = np.array([[0, 0], [400, 0], [400, 200], [0, 200]], float)
        noisy = curves.resample(rect, 1.0) + np.random.default_rng(0).normal(0, 0.3, (1200, 2))
        poly = curves.fit_closed(noisy, corner=14.0)
        self.assertEqual(len(poly), 4)
        self.assertTrue(all(len(p) == 2 for p in poly))
        for corner in rect:
            self.assertLess(min(math.dist(corner, p) for p in poly), 0.5)

    def test_a_bay_between_straight_facades_is_one_arc(self):
        bay = np.column_stack([200 + 100 * np.cos(np.linspace(np.pi, 0, 80)), 300 - 100 * np.sin(np.linspace(np.pi, 0, 80))])
        pts = np.vstack([[0, 0], [600, -40], [640, 300], [300, 300], bay[::-1][1:-1], [100, 300], [0, 300]])
        poly = curves.fit_closed(pts, corner=14.0)
        self.assertEqual(len(poly), 6)
        self.assertEqual(sum(len(p) == 3 for p in poly), 1)

    def test_arcs_bow_the_way_the_map_draws_them(self):
        # the same polygon flattened here and by the map's construction covers the same ground
        for pts in (crescent(), crescent()[::-1]):
            poly = curves.fit_closed(pts)
            self.assertAlmostEqual(area(curves.flatten(poly)), area(map_flatten(poly)), delta=0.01 * area(pts))
            self.assertAlmostEqual(area(curves.flatten(poly)), area(pts), delta=0.03 * area(pts))

    def test_edges_inside_a_stretch_join_smoothly(self):
        t = np.linspace(0, 2 * np.pi, 600, endpoint=False)
        ell = np.column_stack([300 + 160 * np.cos(t), 200 + 60 * np.sin(t)])
        poly = curves.fit_closed(ell)
        n = len(poly)
        for i in range(n):
            a, b, c = poly[i - 1], poly[i], poly[(i + 1) % n]
            end = curves._edge_tangents(np.array(a[:2]), np.array(b[:2]), a[2] if len(a) > 2 else 0.0)[1]
            start = curves._edge_tangents(np.array(b[:2]), np.array(c[:2]), b[2] if len(b) > 2 else 0.0)[0]
            self.assertLess(curves._angle(end, start), 2 * curves.KINK)

    def test_a_shape_of_two_arcs_still_has_three_vertices(self):
        self.assertEqual(len(curves.at_least([[0, 0, 0.5], [100, 0, 0.5]], 3)), 3)


class Segment(unittest.TestCase):
    def picture(self):
        """A gold piazza on cream circulation next to a blue room behind a black wall, with
        white chairs outlined in black on the gold and across its edge."""
        rgb = {f.name: f.show for f in FILLS}
        im = np.zeros((120, 200, 4), np.uint8)
        im[..., 3] = 255
        im[..., :3] = (253, 247, 223)                    # cream
        im[30:90, 40:120, :3] = (230, 218, 149)          # gold
        im[:, 150:, :3] = (179, 215, 237)                # blue
        im[:, 148:150, :3] = 0                           # the wall
        for cx, cy in ((60, 50), (90, 70), (118, 60), (40, 60)):  # chairs: two inside, two on the edge
            im[cy - 4:cy + 5, cx - 4:cx + 5, :3] = 0
            im[cy - 3:cy + 4, cx - 3:cx + 4, :3] = 255
        im[:, :10, 3] = 0                                # the transparent surround
        return im, rgb

    def test_fills_are_told_apart_by_hue(self):
        im, _ = self.picture()
        c = segment.classify(im)
        self.assertEqual(c[100, 100], INDEX['cream'])
        self.assertEqual(c[35, 100], INDEX['gold'])
        self.assertEqual(c[60, 180], INDEX['blue'])
        self.assertEqual(c[60, 149], INDEX['neutral'])
        self.assertEqual(c[60, 5], INDEX['outside'])
        self.assertEqual(c[50, 60], INDEX['white'])

    def test_the_real_fills_of_the_website_plans(self):
        px = lambda *rgb: np.array([[list(rgb) + [255]]], np.uint8)
        for rgb, name in (((230, 218, 149), 'gold'), ((233, 217, 133), 'gold'), ((242, 204, 118), 'amber'), ((227, 193, 138), 'tan'),
                          ((253, 247, 223), 'cream'), ((255, 254, 247), 'hall'), ((179, 215, 237), 'blue'), ((237, 248, 254), 'paleblue'),
                          ((216, 230, 192), 'green'), ((222, 167, 194), 'pink'), ((245, 227, 235), 'palepink'), ((234, 233, 244), 'lavender'),
                          ((190, 190, 190), 'grey'), ((255, 255, 255), 'white'), ((0, 0, 0), 'neutral'), ((151, 111, 131), 'neutral')):
            self.assertEqual(segment.classify(px(*rgb))[0, 0], INDEX[name], f'{rgb} should be {name}')

    def test_furniture_and_lines_join_the_fill_they_stand_on(self):
        im, _ = self.picture()
        f = segment.fill(segment.classify(im))
        self.assertNotIn(INDEX['neutral'], f)
        self.assertNotIn(INDEX['white'], f)
        gold = f == INDEX['gold']
        self.assertTrue(gold[50, 60] and gold[70, 90])          # the chairs inside
        self.assertAlmostEqual(gold.sum(), 60 * 80, delta=120)   # the chairs on the edge are cut along it
        self.assertEqual(f[60, 5], INDEX['outside'])

    def test_a_piazza_is_one_smooth_region_without_its_chairs(self):
        im, _ = self.picture()
        classes = segment.classify(im)
        regions = trace.sweeping_regions(classes, segment.fill(classes), 'gold')
        self.assertEqual(len(regions), 1)
        poly = curves.fit_closed(trace.edge(regions[0]), sigma=3.0, corner=50.0)
        self.assertLessEqual(len(poly), 8)
        self.assertAlmostEqual(area(curves.flatten(poly)), 60 * 80, delta=200)


class Registration(unittest.TestCase):
    def test_similarities_compose_and_invert(self):
        t = [1.945, 6.9, 72.7, 442.1]
        back = register.compose(register.inverse(t), t)
        for got, want in zip(back, [1.0, 0.0, 0.0, 0.0]):
            self.assertAlmostEqual(got, want, places=6)
        pts = np.array([[10.0, 20.0], [300.0, -5.0]])
        np.testing.assert_allclose(register.apply(register.inverse(t), register.apply(t, pts)), pts, atol=1e-9)

    def test_least_squares_recovers_a_similarity(self):
        t = [2.0, 3.0, -8.4, 347.7]
        P = np.random.default_rng(1).uniform(0, 1000, (50, 2))
        got = register.least_squares(P, register.apply(t, P))
        for a, b in zip(got, t):
            self.assertAlmostEqual(a, b, places=6)

    def test_every_floor_is_registered_upright_at_about_two_points_a_pixel(self):
        from floors import FLOORS
        regs = register.load()
        self.assertEqual(sorted(regs), sorted(register.IMAGE))
        for fid, t in regs.items():
            own = FLOORS[fid]['transform']
            shared = register.compose(list(own), t) if own else t
            self.assertAlmostEqual(shared[0], 1.97, delta=0.06, msg=f'floor {fid} scale')
            self.assertAlmostEqual(shared[1], 0.0, delta=0.1, msg=f'floor {fid} is upright')
        # floors 1-5 are cut to one canvas
        self.assertEqual(len({tuple(regs[f]) for f in '12345'}), 1)


class Shapes(unittest.TestCase):
    """The committed shapes files: what trace.py found in the pictures."""

    GOLD = {'0': 2, '1': 5, '2': 6, '3': 6, '4': 6, '5': 0}

    def shapes(self, fid):
        with open(trace.path_for(fid)) as f:
            return json.load(f)

    def test_the_gold_regions_of_every_floor(self):
        for fid, n in self.GOLD.items():
            areas = self.shapes(fid)['areas']
            self.assertEqual(sum(a['fill'] == 'gold' for a in areas), n, f'floor {fid}')
            for a in areas:
                poly = a['polygon']
                self.assertGreaterEqual(len(poly), 3)
                self.assertLessEqual(len(poly), 40, f"floor {fid} at {a['at']}: a piazza is a few curves")
                self.assertGreaterEqual(sum(len(p) == 3 for p in poly), 3)
                self.assertAlmostEqual(area(curves.flatten(poly)), a['area'], delta=2 + 0.001 * a['area'])

    def test_outlines_only_where_the_picture_is_cut_out_along_the_building(self):
        for fid in self.GOLD:
            shape = self.shapes(fid)
            self.assertEqual('outline' in shape, fid in trace.OUTLINE)
            if 'outline' in shape:
                o = shape['outline']
                self.assertLess(len(o), 70)
                self.assertGreater(sum(len(p) == 3 for p in o), 20)
                self.assertGreater(area(curves.flatten(o)), 2.4e6)

    def test_the_shapes_files_are_what_trace_writes(self):
        # tracing floor 3 again gives the committed file back
        shape, _, _ = trace.trace_floor('3', register.load()['3'])
        self.assertEqual(json.loads(json.dumps(shape)), self.shapes('3'))


if __name__ == '__main__':
    unittest.main()
