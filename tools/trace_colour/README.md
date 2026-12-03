# trace_colour — floor shapes from the website plans' colours

The website floor plans (`floorplans/architect-pdfs/lowres-website-images/*.png`) are the CAD
drawing shaded by use: every kind of space has its own fill, under the line work and the
furniture. The CAD sheets `tools/trace_cad` traces have no layers and no fills, so they
cannot say where a piazza ends: it is a patch of floor, not a room. This pass reads the
pictures by colour and writes, per floor, `shapes/floor-<label>.json`:

* `areas` — the **piazzas** (the gold fill): each region as a few straight edges and
  smoothly joined arcs, with no trace of its chairs and tables;
* `outline` — the floor's **general shape**, where the picture is cut out along the building
  (floors 2–4): straight facades, the curved bays as arcs, corners on the crossings of the
  facades.

`tools/trace_cad/emit.py` reads these files (see `tools/trace_cad/colour.py`): the plan's
piazzas (`x002`, `x004`, `x005`, `x007`, Floor 1's `1004`) take the gold region they lie on, the
gold regions the sheets leave unlabelled become piazzas of their own (`piazza-1`, ...), and the
traced footprint is the outline when it agrees with the CAD's. Everything with walls stays
as the CAD trace has it.

```sh
python3 -m venv .venv && .venv/bin/pip install -r ../trace_cad/requirements.txt   # the tracer's packages
.venv/bin/python trace.py                      # every floor -> shapes/floor-*.json   (npm run shapes)
.venv/bin/python trace.py 3 --preview <dir>    # one floor, with pictures to check it by eye
.venv/bin/python ../trace_cad/emit.py <workdir>   # then write data/shapes (and add new piazzas to data/rooms)
.venv/bin/python -m unittest -v                # the tests
```

`trace.py` needs only the pictures and `registration.json`; it runs in seconds and is
deterministic, so the shapes files are committed and a rerun without a change leaves them as
they are. `--preview` writes `<label>-fills.png` (every region in the legend's colours: the
boundaries of all the rooms and open areas as the colours give them) and `<label>-traced.png`
(the traced shapes over the plan, a dot on every vertex).

## Which pictures

`lowres-website-images/*.png`, not the JPEG copies of the same pictures that also circulate.
Both are 1620 × 800 and show the same drawing, but the PNGs

* are flat: about 250 colours a picture, every fill one colour (or a short gradient), against
  some 60 000 in a JPEG, whose compression rings around every line and smears the fills the
  classification depends on;
* carry an alpha channel that is exactly the floor's footprint on floors 2–4, which is where
  the outline comes from. The JPEGs have a white surround, the same white as the atrium's
  opening and the furniture.

## The pass

1. **Fills** (`legend.py`, `segment.classify`). A pixel is named by its hue and saturation:
   gold (piazzas, open study), amber (lecture halls, classrooms), tan (flexible work areas),
   blue (offices), pale blue (meeting rooms), green (labs), pink and pale pink (kitchens and
   lounges), lavender (the recording studio), grey (cores), cream (the piazza's circulation),
   hall (the wings' hallways, the roof terrace) and white. Line work, furniture outlines and
   the mixed pixels along them are `neutral`; the transparent surround is `outside`.
2. **Furniture** (`segment.fill`). White pieces below 600 px (tables, chairs, desks) and specks
   of any fill become neutral, and every neutral pixel is given to the nearest fill. A wall is
   thereby shared down its middle by the rooms on either side, a chair becomes part of the
   floor it stands on, and what is left is solid regions whose edges are the boundaries of
   the rooms and open areas.
3. **Piazzas** (`trace.sweeping_regions`). Nearest-fill is fair where a piazza meets the
   lobby around it (a chair on the edge is cut along the edge) but wrong at a wall: a
   banquette standing against it is split between the piazza and whatever lies behind the
   wall, and the edge sags into every bench. Against any fill but the lobby's (cream, white)
   the piazza therefore takes the furniture up to six times further from itself than from
   that fill, within 14 px, so its edge stays on the wall. Of what it takes that way it keeps
   only what it can see (none of the other fill shows on the way) and what is at least 12 px
   wide or links two parts of it: a stool standing against the far side of a partition
   looks the same in the picture as a bench on the near side, but sticks out of the piazza
   as a tooth, where a row of benches is a band along it.
4. **Edges** (`trace.edge`). A region's mask is blurred by a pixel and its half-height
   contour taken: the boundary to a fraction of a pixel.
5. **Registration** (`register.py`, `registration.json`). The contour is mapped onto the CAD
   sheet by a similarity per canvas: floors 1–5 are cut to one canvas (their cores stand on
   the same pixels), the Lower Level to another. Each is fitted by laying the picture's
   footprint on the CAD outline (iterated closest points, pairs further apart than a closing
   gate dropped); floors 2–4, whose pictures are cut out along the exterior wall, pool into
   the upper canvas's fit, and their footprints land on the CAD outline to within a point
   over most of their length. The pictures are upright and about 1.95 pt (Lower Level: 2.0
   pt) to the pixel. `register.py <trace_cad workdir>` refits; it reads the CAD outlines from
   the tracer's `<pdf>_rooms.json`, never the map's own data files, so nothing this pass
   produces feeds back into it.
6. **Curves** (`curves.fit_closed`). The contour is resampled every point, its corners found
   (a change of direction of 50° over 12 pt either way for a piazza's tip, 14° for a
   building's corner), and each stretch between corners smoothed along its length with its
   ends held. The rows of chairs along a piazza's edge leave ripples a few points high and
   some fifty long, so a piazza is smoothed by a fiftieth of its boundary's length, between
   6 and 18 pt, with a filter that passes the long sweeps unchanged (twice the blur less the
   blur of the blur: a plain blur would pull every curve towards its centre). A stretch is
   then one straight edge if it stays within tolerance of its chord (2.5 pt for a piazza, 2
   pt for a facade), one arc if it stays within tolerance of a circle through its ends, else
   a biarc (two arcs leaving its ends along the curve's own tangents and meeting with a
   common tangent) or two halves fitted the same way; neighbouring edges are joined wherever
   one edge can stand for both. Edges meeting inside a stretch keep to the curve's tangent,
   so they join smoothly and only the corners are corners. A corner between two straight
   facades is put on the crossing of the lines fitted to them, and a run of edges under 6 pt
   (a blunted tip) becomes one vertex.

The result is in the sheet's PDF points, like `tools/trace_cad/patches`, so it does not move
when the map's frame is recomputed. A vertex's third value is the bulge of the edge that
starts there (see `src/data/types.ts`).

## In the emitter

`tools/trace_cad/colour.py` fits the regions among the finished rooms:

* a region is paired with the piazza or open study space of the CAD trace it lies on; rooms
  drawn by hand in `floors.py` keep their shape (the Lower Level's study ovals are ellipses
  fitted to their walls, which the gold confirms), and so does every room with walls (Floor
  1's Flexible Work Area 1305 is shaded gold too);
* it stays 6 pt clear of every room, of the atrium's rail and stairs and of the outline
  (`GAP`: about a wall's thickness, so a piazza and the lab behind it read as two shapes on
  the map); a sliver under 12 pt wide left between it and a wall it stands against is filled
  first, so a piazza's wall sides run parallel to the CAD's walls and its open sides are the
  picture's; where that changed it, it is fitted with arcs again;
* an unnumbered "room" lying on a region (a dais the sheet draws as a closed line) goes;
* the traced footprint replaces the CAD outline when the two overlap by 98% (the log says
  where they part: on Floor 4 the CAD trace flattens the bowed west facade into one chord,
  20 pt outside the wall). The rooms keep the walls the CAD gave them; they are only clipped
  to the drawn outline (the West Stair, whose box ran past the curved bay).

Floors 1 and 5 and the Lower Level keep their CAD outline: Floor 1's picture takes in the
site around the building, Floor 5's the roof edge, and the Lower Level's follows an areaway.
Floor 5 has no gold.

## Tracing another fill

`AREAS` in `trace.py` lists the fills traced and how each is fitted (`STUDENT_FILLS` in
`legend.py`, as sweeping shapes); add a fill with `WALLED` (tighter smoothing, corners from
25°) to get the regions of, say, the pale pink lounges into the shapes files. `STUDENT_FILLS`
and `SWEPT_NAMES` in `tools/trace_cad/colour.py` decide which regions the emitter draws, and
for which of the plan's rooms. The fills of rooms with walls are best used as a check: the CAD
trace places their walls to a fraction of a point, the pictures to a pixel (2 pt).
