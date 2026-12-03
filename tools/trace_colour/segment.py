"""A website floor plan as a map of fills: which kind of space every pixel belongs to.

1. `classify` names each pixel's fill by hue and saturation (see legend.py). Line work,
   furniture outlines and mixed edge pixels come out `neutral`; the transparent surround is
   `outside`.
2. `fill` hands every neutral pixel to the nearest fill inside the building, so a wall is
   shared down its middle by the rooms on either side and the chairs, tables and desks drawn
   on a fill (white, with black outlines) become part of it. Furniture is told from a blank
   room or the atrium's opening by size: a white piece below `FURNITURE` pixels is furniture.
   Specks of a fill (the dots of a pattern, a mixed pixel that happens to match) go the same way.

The result has no line work left: each fill is a set of solid regions whose edges are the
boundaries of the rooms and open areas shaded in it.
"""
import numpy as np
from PIL import Image
from scipy import ndimage as ndi

from legend import FILLS, INDEX, NAMES, NEUTRAL, OUTSIDE, SHOW

OPAQUE = 128     # alpha at or above this is the plan; below it the transparent surround
FURNITURE = 600  # px; a white piece smaller than this is a table, a chair or a desk
SPECK = 40       # px; a piece of any fill smaller than this is noise


def load(path):
    """The picture as an RGBA array (a palette PNG with transparency included)."""
    return np.array(Image.open(path).convert('RGBA'))


def hsv(rgba):
    """Hue (degrees), saturation and value (0..1) of every pixel."""
    rgb = rgba[..., :3].astype(np.float32) / 255.0
    mx, mn = rgb.max(-1), rgb.min(-1)
    d = mx - mn
    r, g, b = rgb[..., 0], rgb[..., 1], rgb[..., 2]
    safe = np.where(d > 0, d, 1.0)
    h = np.where(mx == r, ((g - b) / safe) % 6.0, np.where(mx == g, (b - r) / safe + 2.0, (r - g) / safe + 4.0)) * 60.0
    h = np.where(d > 0, h, 0.0)
    s = np.where(mx > 0, d / np.where(mx > 0, mx, 1.0), 0.0)
    return h, s, mx


def classify(rgba):
    """Index into legend.NAMES for every pixel."""
    h, s, v = hsv(rgba)
    out = np.full(rgba.shape[:2], INDEX[NEUTRAL], np.uint8)
    opaque = rgba[..., 3] >= OPAQUE
    todo = opaque.copy()
    for f in FILLS:
        m = todo & (s >= f.sat[0]) & (s < f.sat[1]) & (v >= f.val[0]) & (v < f.val[1])
        if f.hue is not None:
            m &= (h >= f.hue[0]) & (h <= f.hue[1])
        out[m] = INDEX[f.name]
        todo &= ~m
    out[~opaque] = INDEX[OUTSIDE]
    return out


def _small(mask, limit):
    """The pieces of a mask smaller than `limit` pixels."""
    lab, n = ndi.label(mask)
    if not n:
        return np.zeros_like(mask)
    area = np.bincount(lab.ravel(), minlength=n + 1)
    small = area < limit
    small[0] = False
    return small[lab]


def clean(classes, furniture=FURNITURE, speck=SPECK):
    """The class map with the furniture (small white pieces) and the specks of every fill made
    neutral: what is left of a fill is where it really shows."""
    c = classes.copy()
    neutral = INDEX[NEUTRAL]
    c[_small(c == INDEX['white'], furniture)] = neutral
    for f in FILLS:
        c[_small(c == INDEX[f.name], speck)] = neutral
    return c


def fill(classes, outside=False):
    """The class map with every neutral pixel given to the nearest fill inside the building
    (`outside`: the surround counts as a fill too, so an exterior wall is split like any other)."""
    c = clean(classes)
    out = c == INDEX[OUTSIDE]
    known = (c != INDEX[NEUTRAL]) & (outside | ~out)
    if not known.any():
        return c
    # nearest fill: the distance transform's index of the closest pixel a fill shows in
    idx = ndi.distance_transform_edt(~known, return_distances=False, return_indices=True)
    filled = c[idx[0], idx[1]]
    filled[out] = INDEX[OUTSIDE]
    return filled


def footprint(rgba):
    """The opaque part of the picture: the floor's footprint where the plan is cut out along it."""
    return rgba[..., 3] >= OPAQUE


def regions(filled, name, min_area=0):
    """Masks of the connected pieces of one fill, largest first."""
    lab, n = ndi.label(filled == INDEX[name], structure=np.ones((3, 3), int))
    if not n:
        return []
    area = np.bincount(lab.ravel(), minlength=n + 1)
    order = [i for i in np.argsort(-area) if i and area[i] >= min_area]
    return [lab == i for i in order]


def picture(classes):
    """An RGB picture of a class map in the legend's preview colours."""
    lut = np.array([SHOW[n] for n in NAMES], np.uint8)
    return lut[classes]
