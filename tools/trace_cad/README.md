# trace_cad — room shapes from the CAD plan-view PDFs

Writes the map's shapes, `data/shapes/floor-{ll,1..5}.yaml`, from the One Workplace furniture
plans (`floorplan_floor-{lower-level,1,2,3,4,5}_2025-10-02.pdf`, one 48"×36" vector sheet
each, committed in `floorplans/architect-pdfs/floorplans/`), and gives every room it draws for
the first time an entry in `data/rooms/`. Requires `pymupdf`, `numpy`, `opencv-python-headless`,
`scipy`, `scikit-image`, `shapely` and `ruamel.yaml` (`requirements.txt`).

Run from `tools/trace_cad/` with a temporary workdir outside the repository. Only the trace
(`gen2.py`, or the older `gen.py`) is slow; `emit.py` runs in seconds, so tweaks to the
emitter never need a re-trace. The piazzas and the outlines of floors 2–4 come from the website
floor plans by way of `tools/trace_colour/` (see "Colour pass" below), which `emit.py` reads.

```sh
python3 gen2.py ../../floorplans/architect-pdfs/floorplans <workdir>         # trace every floor (~1 min each)
python3 gen2.py ../../floorplans/architect-pdfs/floorplans <workdir> 3       # just floor 3
python3 emit.py <workdir>                             # write data/shapes (--reframe: new frame)
npm run data:check                                    # from the repository root
```

A workdir holding only some floors is fine: `emit.py` then keeps the shared frame recorded in
`data/building.yaml` (`frame:`) instead of recomputing it, so one floor can be traced again
without moving the others.

## What the emitter writes, and what it leaves alone

The data files are edited by people (see [`data/README.md`](../../data/README.md)), so the
emitter is careful with them:

- **Shapes** (`data/shapes/floor-*.yaml`) are rewritten for each traced floor, *except* shapes
  somebody edited by hand since the last trace, which are kept and listed. The emitter tells
  the two apart by the fingerprint of each shape it last wrote, in
  `tools/notes/traced-shapes.json`. `--overwrite-edited` takes the trace everywhere; deleting
  one room's line from the shapes file gets just that room traced again. A shape somebody
  added for a room the trace does not find is kept too.
- **Room entries** (`data/rooms/floor-*.yaml`) are only ever *added*: a room traced for the
  first time gets its name, type, icon, label and tags from the plan (`category` and
  `display_name` in `floors.py`, the `named` and `manual` entries of the floor). An entry
  that exists is not looked at again, so a room renamed or retyped in the YAML stays that
  way. (That is where a room whose use differs from the plan's wording is renamed; the floor
  config no longer carries renames or icons.)
- **Ids.** A numbered room's key is its room number. The rooms the plans leave unnumbered get
  `room-<n>` from the emitter, which matches each against the `room-<n>` shapes already in
  the file by where it lies, so a room keeps its id from one trace to the next and what is
  written about it in `data/rooms/` stays with it; a room that is new takes the next number
  never used on the floor.
- A room that is no longer traced loses its shape. Its entry goes too if it is an unnamed
  `room-<n>` nobody added anything to; any other entry is left and reported, and
  `npm run data:check` will not pass until the entry is deleted or the room is drawn.

`emit.py <workdir> <dir>` writes into another directory holding a copy of `data/building.yaml`:
the plain trace, and a rooms file made from scratch with what the plans call every room.
`difflevels.py <dir>` then diffs that against the committed data.

`<workdir>` gets, per sheet, `<pdf>_geom.json` (cached vector extraction), `<pdf>_rooms.json`
(the result) and `<pdf>_debug.png` (overlay: filled rooms, outlined open areas, red unlabelled
regions with their index, blue desks, orange furniture clusters with the open labels as red
dots and their cells in grey, magenta outline, grey exterior). Extracting a sheet needs ~1.5 GB of
RAM, so floors are processed one at a time.

## Vector tracer (`gen2.py`)

The newer path traces rooms from a wall-only vector drawing instead of a raster flood fill;
see `docs/superpowers/specs/2026-10-29-vector-tracer-design.md`. It needs only the packages in
`requirements.txt`:

```sh
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python gen2.py ../../floorplans/architect-pdfs/floorplans <workdir>      # every floor
.venv/bin/python gen2.py ../../floorplans/architect-pdfs/floorplans <workdir> 3    # one floor
.venv/bin/python emit.py <workdir>
```

Per floor, `gen2.py` runs:

1. `extract.py` (cached in `<pdf>_geom.json`).
2. `walls.py` — the wall strokes (black, unfilled, not furniture, at least 0.5 pt) plus the
   gently turning open polylines (the curved facades and glass fronts, which the extractor's
   furniture rule would hide), the structural columns (circles of column size whose rim meets a wall, kept as discs) and both
   chords of every door swing (one closes the doorway, the other lies along the open leaf).
   Writes `<pdf>_walls.json` and `<pdf>_walls.pdf`, the simplified drawing: walls black,
   columns blue, door closures red, patch lines green, labels grey. Open it to read the
   coordinates for a patch.
3. `faces.py` — paints the strokes 3 pt wide, subtracts them from the plan border and takes
   each piece of free space as a face (holes filled, so furniture never cuts a room). The
   face holding a room number is that room; faces without a label are listed as unlabelled
   regions for `floors.py`'s `named` seeds, each with the direction of the walls drawn
   around it (`axis`, for the emitter to square the cores to); the outside face gives the
   outline. Labels in the corridor network are open-plan areas and come from the patch
   file. A room's shape: slits (a stroke poking in) and column bites filled, a furnished
   pocket (casework behind a single line) absorbed, the minimum rectangle or four fitted
   walls when they cover it, else the simplified face with arcs; walls of neighbouring
   rooms that nearly share a line are put on it. The outline loses the drafting along the
   facade (door chords, mullion boxes, column bumps) before it is simplified and its curves
   fitted with arcs, and a facade's facets a few degrees apart (not part of a curve) become
   one flat wall; an open-plan area's clip is tidied the same way and gets arcs, a piazza is
   rounded hard into a few curves and kept 8 pt off the atrium's rail (so its inner curve is
   the rail's), and an open office is one rectangle, or two at right angles, when that covers
   it well enough (odd angles are the corridor's), or its minimum rectangle when the floor's
   `box` set says so. Desks
   are kept only in the open areas. Elevator shafts are found by their X marks (two strokes
   of one length crossing at their midpoints) and listed as `shafts`; every door between
   corridors and open areas is listed as `doors` (hinge, strike, open end; pairs of leaves as
   one door), with the doors the patch file names marked to be shown. A patch line is painted
   as thick as a wall, so what it closes off is never absorbed as a pocket. Writes
   `<pdf>_rooms.json`, which `emit.py` reads as before.
4. `compare.py` — every numbered room of the committed shapes (`data/shapes`) against the trace, as
   IoU counts at 0.95 / 0.9 / 0.8 and the rooms below 0.8. A change to the tracer may not
   lower the counts on any floor. The piazzas the emitter draws from the website plan's
   colours (below) are listed as such and not scored, and the outline line says when the
   committed one is the traced footprint.

`patches/floor-<label>.json` holds the hand corrections, in the sheet's PDF points:
`lines` are walls the sheet does not draw (a doorway without a swing, a gap at a glass
front), `doors` are points naming the doors to show on the map (the nearest detected swing
gets a marker and the name), and `areas` are polygons for rooms the walls do not enclose (open offices, piazzas,
porches, phone booths), for rooms the walls trace badly (drawn as given, arcs included) and,
keyed by the ids `floors.py` names them, for cores the hatching hides (a restroom with its
stalls). A `terrace` area only bounds the roof deck, which is traced from its paver cells.
Besides these, `emit_ts.py` writes `swings`: every door swing in `<pdf>_walls.json` (hinge, strike,
open end), rooms' own doors included, which the map's directions use as the doorways through
walls. `doors` lists the doors to show (`[x, y, name]`, the detected swing nearest the point; a fourth
value, a room's id, puts the marker on that room's edge). `guides` gives a room three points
along its curved wall, and the room is clipped to the circle through them. `bootstrap_patches.py <workdir> <floor> --write [--emitted <dir>]`
seeds them from the committed shapes: areas for the open-plan rooms, booths and `quad`
rooms, seal lines where a leaked or shared room's committed polygon crosses free space, and
with `--emitted` the named regions whose emitted polygon misses the committed one badly. `preview.py <workdir> <floor> <out.png>`
draws the trace over the simplified drawing, coloured by parity with the committed shapes, and
`difflevels.py <emitted dir>` diffs a freshly emitted data directory against the committed one
(emit into a directory holding a copy of `data/building.yaml` so both share the frame).

## How it works

1. `extract.py` — pulls every stroke, small chained polyline, furniture quad and text line out
   of the PDF with PyMuPDF. The sheets have no layers: walls, furniture and hatching are all
   plain black strokes. Multi-segment paths of furniture size and single closed quads with a
   real short side (desks are one bold quad each) are flagged as furniture; the room polygons
   and the open areas are traced on a raster without them.
2. `rooms.py` — rasterises the black strokes at 1 px per PDF point and flood-fills rooms:
   - Walls are drawn as short pieces, so nearly all strokes are kept (`MIN_LINE`); a 3×3
     morphological closing seals 1–2 px drafting gaps.
   - Room labels are the 4-digit numbers (plus the name lines next to them). They usually sit
     in the corridor just outside the door, so each label is matched one-to-one with the
     nearest door swing (arcs found by fitting circles to the small polylines) and the fill is
     seeded just beyond the arc. Labels without a door are filled from the label itself or
     from a ring of points around it.
   - Two rooms whose shared partition has a gap fill as one region; when a second door seed
     lands in a region another label already owns, the region is split between the two seeds
     by geodesic distance (watershed).
   - A small room whose door is drawn without a swing (focus rooms) leaks through the
     opening; the raster around its label is closed with a growing kernel until the fill is a
     room-sized enclosed region. Phone-booth pods stand with an open front, so they are boxed
     from the medium-length strokes drawn around their label instead.
   - Structural columns are circles of 1 pt strokes (below `MIN_LINE`), so they never reached
     the raster and every wall junction at a column was a gap: rooms leaked into neighbours
     or merged in pairs. Circles of column size whose rim meets a long wall stroke are painted
     as solid discs in both rasters (round chairs and tables are larger and stand clear).
   - Every polygon is then straightened. A room becomes the simplest polygon (4, 5, 6 or 8
     corners) whose edges are least-squares lines through the traced wall pixels and whose
     corners are the intersections of neighbouring walls, accepted when it still covers the
     fill (IoU) and most of the traced wall lies on it (so a curved wall is never faceted).
     Irregular rooms, open areas and the outline get line-fitted straight runs with the
     curved runs traced finely (`straight_runs`), after a round close-then-open (`SMOOTH`)
     that drops the jogs where the fill crept between the two lines of a wall. Rooms in the
     floor's `quad` set are forced to four corners. Polygons are fitted only after every
     room's fill is known, so the furniture-free re-fill never crosses into a neighbour.
   - Rooms may touch but not overlap: the fitted polygons are reconciled with shapely.
     Enclosed rooms keep their shape, then the cores, then the open areas, which also snap to
     their neighbours to close hairline gaps. A room standing inside an open area becomes a
     hole in it (`holes`, drawn with an even-odd fill). Named cores that resolve to one
     region (the three elevator shafts of a bank) are drawn as equal squares side by side
     along the bank's axis (a third of its length each), and restrooms and stairs are
     emitted as boxes aligned with their longest wall.
   - The atrium is the ellipse fitted to its traced outline. Piazzas and porches (and any
     label in the floor's `smooth` set) are drawn as sweeping shapes: their lounge groups are
     joined across the walkways between them (an 81 px closing), thin tails opened away, and
     the outline low-pass filtered along its length (`sweep`), so a crescent of lounge seats
     beside the atrium or a band of them along the curved glass comes out as a smooth curve
     that the arc fitter turns into arcs.
   - Curves become circular arcs: a run of gently turning edges that lies within 1 px of a
     circle (radius at least 40 px, sweep at most 100°) collapses to one edge carrying a
     DXF-style bulge, which the map draws as a true arc; longer curves split into a few arcs.
     A wall that bows consistently away from its chord and lies on a circle (the curved
     facades, the south wall of the social kitchen 4350) is traced as a curve rather than
     straightened; a stepped or zigzag partition does not count. A long such wall refuses the
     corner fit, and a room in the floor's `quad` set keeps the corner fit but gets an arc for
     that wall (a box with a curved wall). Chains of nearly collinear edges on the outline
     and the open areas collapse to one straight edge, so a facade traced as a zigzag of
     mullion ticks is one line with the curved bay as one arc between two straight walls;
     an arc is only collapsed when it bows less than 3 px, so the long facades keep their
     subtle curves. The outline is arc-fitted before the rooms, and a room whose exterior
     wall runs along a curved facade adopts the facade's circle for that wall, so the
     exterior offices follow the curve. The other way round for a bay: where a room has a
     clearly curved exterior wall (the social kitchen 4350), the outline takes that wall's
     circle at the exterior face (`WALL`, 10 px out) between the room's corners, since the
     interior trace measures the bay better than the exterior one. No room may cross the
     outline; the tracer reports any that does.
     Later polygons adopt the arcs of earlier neighbours along a shared curve, and edges next
     to an enclosed room stay straight.
   - The door swing arcs are rasterised as walls so that rooms close, which would leave a
     quarter-circle notch at every door; each swing that opens into a room is added back to
     that room's polygon, so the map treats the doorway as part of the room. Rooms listed in
     the floor's `box` (research labs whose internal lines are benches, not walls) are reduced
     to their minimum-area bounding rectangle. An open area listed in `asis` (drawn as a few
     walls in the patch file, which the free space all but fills) is drawn exactly as its
     patch polygon, since a fitted rectangle would put a corner off the wall it was drawn on.
     An open office in `desk_box` is the rectangle around its desks (the worksurfaces standing
     in its patch area, not those of another area), in the frame of the desks' own direction,
     widened 8 pt for the chairs: it stops short of the next office instead of cutting into it.
     A room standing in the block (a huddle room) is cut out as its box in that frame, 2 pt
     around it, boxes that meet joined into one, so the notch has right angles.
     A room with `guides` in the patch file (three points along its curved wall) is clipped to
     the circle through them. The social kitchens (a `SOCIAL KITCHEN` label on a long trace)
     have their parallel sides pulled in 2 pt and straightened and their curved ends fitted
     as arcs (`kitchen_shape`).
   - A facade drawn in panels has a step of a point or two at every joint; `drop_jogs` replaces
     an edge shorter than 4 pt between two stretches of one wall by its midpoint, which the
     facet merge then drops, so the wall is one line.
   - The stairs winding inside the atrium's rail (floors 2–4, `atrium_stairs` in the floor
     config: side, up or down, to which floor, which end is the top) are traced from their
     treads: the radial strokes 15–90 pt long between the opening and the rail that stand in a
     row of parallel strokes, strokes on one line merged (the handrail cuts a tread in two).
     Sorted around the atrium they fall into flights, a landing being a gap of more than two
     treads. The stair follows the atrium: the band of the ellipse between the treads' median
     inner and outer radii, from the first tread's angle to the last one's, and its centreline
     on the ellipse between them is the arrow the map draws along it, pointing the way the
     stair goes (both stairs rise from their north end to their south end: the west one 2 → 3,
     the east one 3 → 4). Floor 4 traces its atrium from the opening, so `stair_frame` lends it floor
     3's rail ellipse to find the treads in.
   - Labels whose fill still escapes into the corridor network are open areas: the unenclosed
     free space (on the furniture-free raster) is partitioned between them by geodesic
     distance, but each label's open area is only the *furnished* part of its cell, so the
     hallways between the workspaces stay blank, as on the wayfinding signs and the website
     plans. The furniture (every furniture-flagged stroke and curve, and the furniture quads;
     door swings and columns erased) is closed across the aisles between desks (29 px, a
     hallway is wider) into clusters; a cluster belongs to the labels whose cells hold at
     least a fifth of it (one owner takes it whole, several split it along the cell
     boundary). An open office is the block spanned by its desk groups: their convex hull,
     widened 10 px for the chairs, kept inside the free space (so it reaches the walls and a
     room standing in it becomes a hole) and dropped for the largest group alone when it
     would mostly be empty floor. A cluster filling its bounding rectangle is drawn as that
     rectangle, an irregular one as the simplest 4–8 corner fit that covers it. Corridor and
     lobby labels (`xCORRxx`, `x000 PIAZZA CIRCULATION`) are not drawn at all. The desks
     standing in the open areas (bold quads of worksurface size) are exported as `desks`,
     which the map draws as plain rectangles under them.
   - The exterior is the fill from the sheet corner; the outline is the outer contour of the
     non-exterior components that hold labels (Floor 1 has two: the covered plaza between the
     Southwest block and the main building is marked exterior in `floors.py`).
   - Everything enclosed but unlabelled (stairs, elevators, restrooms, mechanical rooms) is
     listed for hand naming. Hatched floors, stair treads and elevator X marks chop those rooms
     into tiny cells; adjacent cells are merged back into one region.
   - Door arcs lying on the outline are exterior doors and become entrance POIs.
   - Most rooms have four walls: when the simplest line-fitted polygon keeps a notch (a
     pilaster, a closet, a door recess), a looser four-corner fit that still covers the room
     (IoU ≥ `QUAD_IOU`) replaces it.
   - Exterior doors swing out, so their swings used to bump the outline and the doorways
     notched it. Swings lying against the exterior are cut out and the opening sealed (only
     there, so planters close to a facade stay outside); the facade runs straight past the
     door and the door becomes an entrance marker at its doorway.
   - No room may cross the outline: after the arcs are fitted, anything that still sticks out
     (a fill that crept into a facade's wall cavity) is cut along the outline.
   - Floors 1–3 have stairs winding down inside the atrium's rail, so the opening never closes
     as one region; the floor's `atrium` ellipse replaces the stair pieces inside it.
   - Floor 5's indoor blocks stand on a paved roof terrace (`terrace` seeds on its pavers and
     walkways). The pavers' hatching chops the deck into cells; the cells joined across their
     strokes are the deck, holes and all (the blocks with their corridors, the skylight), so
     the terrace stops at the blocks' walls. A `terrace` patch area only bounds it; patch
     lines noted `terrace:` fence off the strips behind the blocks that the paving joins to
     the deck. The deck is rounded (6 pt), kept 2 pt off the walls, and the skylight's ellipse
     (grown by a wall) is cut out of it.
   - Plans that number only the furnished rooms (Lower Level, 1, 5) set `unnamed`: every
     other enclosed region of room size is emitted as an unnumbered room (a rectangle when it
     nearly fills one), leaving out strips along the facades, corridors and pockets inside a
     room. A region holding one of the floor's `square` points is drawn as its minimum
     rectangle whatever its trace (a jagged tip, a stepped side wall).
   - Rooms whose fill cannot be traced (a label in the corridor, benches drawn as walls, a
     side open to the neighbouring workspace, the tiered lecture halls) are drawn by hand in
     the floor's `hand`, from wall coordinates read off the sheet.
3. `floors.py` — per-floor configuration: label style, hand seeds, gap-sealing strokes, named
   regions (identified by a point inside them), hand polygons, `manual` rooms drawn whole (a
   storage room the plan leaves blank, a suite's hall, the Southwest core's restrooms, which
   are one shape shared by floors 2–4), boxed rooms, `suites`, and the similarity transform
   that registers the Lower Level sheet (drawn at 1/8" = 1' and rotated) onto the upper-floor
   sheets; it was fitted on the six elevator shafts and has a residual below 0.1 pt. Also maps
   the plan's room names to categories and display names, for the entry a room gets in
   `data/rooms/` the first time it is traced.
4. `emit.py` — writes the shapes. Unnumbered rooms (plans that set `unnamed`) are drawn
   as the ellipse through their outline when that covers them (the oval room on the roof),
   else as their bounding rectangle when they nearly fill it, else rounded (a 9 px close then
   open drops sinks, benches and door recesses) and fitted with the simplest 4–8 corner
   polygon that covers them. Walls of neighbouring rooms are then made parallel
   (`align_walls`): rooms are fitted one by one, so the two faces of a shared partition, or
   the exterior walls of a row of offices along a facade, come out a degree or two apart and
   the gap between them is a wedge. Straight edges of different polygons within 6° of each
   other, within 8 px of each other's line (14 px against the outline, a wall thickness) and
   overlapping along it or stopping within 25 px (a doorway) form a group, and the group is
   turned to one angle, the length-weighted mean of its tilts (the midpoint for two walls of a
   kind), each edge about its own midpoint; a group holding a stretch of the outline takes the
   outline's angle instead. Corners are rebuilt as the intersections of the turned walls (a
   corner that would move more than 6 px, next to an arc or a near-collinear jog, is projected
   onto the turned wall instead). A final pass guarantees rooms never overlap: arcs fitted
   after the reconciliation, boxed cores, ellipses and hand shapes can still bite a neighbour,
   so each polygon gives up what a higher-priority one covers (enclosed rooms, then cores and
   named regions, then open areas, then unnumbered rooms), and a last pass (`resolve_overlaps`)
   cuts whatever is left above half a point, hairlines along shared partitions included
   (between equals the bigger polygon gives way; one with arcs only when the other cannot);
   a four-walled room keeps its four walls, the wall along the overlap moving in instead.
   Finally every room is pulled in by 1 pt (arcs refitted), so neighbours never touch and
   each border shows.
   Elevator banks are drawn from their shafts' X marks (`bank_cells`): a cell per seed, a
   pitch wide and as deep as the marks, side by side; a stair edge within 30 pt of its bank's
   edge is put on one line with it (`align_cores`). After the overlap pass every room is
   clipped to the outline (`clip_entries`), then pulled in by 1 pt. A suite (`suites`: id →
   category, name, tags and a point inside each member room) is a `manual` region drawn
   between or around rooms; the unnumbered rooms whose centre lies in it, or which hold one
   of the points, take its category and name, and the suite carries the `suite` tag, which
   the map draws lighter and dashed. Doors go out as `DoorSpec`s, the ones the patch file
   names flagged to be shown; a door the patch file puts on a room's edge (a fourth value,
   the room's id) is moved to the nearest point of that room's boundary and turned along it
   (`snap_doors`), so a suite's entrances sit on the suite as drawn. A numbered room of
   10 000 pt² or more whose name says more than its colour (not an office, open office or
   piazza) gets `caption: true` in its new entry, so the map draws its name small under the
   number; every new room of the copy category gets a printer icon, whatever the plan calls it. The atrium stairs go out as circulation spaces with an `arrow`
   (the way they go), labelled Up or Down at the arrow's head; the atrium keeps its shape
   under them. Coordinates are PDF points of the upper-floor sheets,
   shifted so the building starts near the origin (`frame:` in `data/building.yaml`); the frame is kept across reruns
   while the building still fits in it (`--reframe` recomputes it).

## Colour pass: piazzas and outlines from the website plans

The sheets draw no line around a piazza and carry no fills, so the tracer only has the patch
areas for them, and its outline follows whatever the sheet draws outermost. The website floor
plans shade every kind of space in its own colour; `tools/trace_colour/` reads them (see
[its README](../trace_colour/README.md)) and commits `tools/trace_colour/shapes/floor-<label>.json`
in the sheet's PDF points: the gold regions (the piazzas) as smooth polygons of straight edges
and arcs, and for floors 2–4 the picture's footprint. `emit.py` takes them through
`colour.py`:

- `plan` pairs each gold region with the room of the trace it lies on. A room the plan names
  a piazza or an open study space takes the region as its shape, unless `floors.py` draws it
  by hand (the Lower Level's study ovals). A region no such room claims, and no room with
  walls covers (the Flexible Work Area 1305 is shaded gold too), is a piazza of its own:
  `piazza-1`, ... from west to east, named like the floor's numbered ones and labelled
  "Piazza" (Floor 1: "Open Study").
- These rooms sit out the emitter's passes (so a patch-area piazza no longer nudges or cuts
  a neighbour) and are placed once the others are final (`place_piazzas`, `colour.place`):
  6 pt (`colour.GAP`, about a wall's thickness: a visible gap on the map) clear of every
  room, of the atrium's rail and stairs and of the outline; slivers under 12 pt wide between
  a piazza and a wall it stands against are filled first, so its wall sides run parallel to
  the CAD's walls and its open sides are the picture's; fitted with arcs again where that
  changed it. An unnumbered room lying on a gold region (a dais drawn as a closed line) is
  left out. The piazzas keep their place in the room list.
- `outline` takes the traced footprint as the drawn outline when it overlaps the CAD's by
  98% at least, and reports how far the two part. The rooms are placed against the CAD
  outline as before (walls turned parallel to it, clipped to it), then clipped to the drawn
  one, cut finely (a facade's long arc turns through a few degrees but stands tens of
  points off its chord). On Floor 4 the CAD trace flattens the bowed west facade into one
  chord 20 pt outside the wall; on Floor 3 it cuts the curved flank of the west bay straight.

The patch areas for the piazzas stay in `patches/`: the tracer still places the labels with
them, and a floor without a shapes file (or a piazza without a gold region) is drawn from
them as before. Rerun `emit.py` after `tools/trace_colour/trace.py`; no re-trace is needed.

## Departments

The colour space-assignment sheets (`space-assignments_floor-*_2026-06-21.pdf`) are the same
line work with each department's rooms shaded; they are not traced. `tools/departments/`
lays their shading over the rooms' shapes and sets each room's `department` in `data/rooms/`
(`npm run departments`), so rerun it after retracing a floor.

## Source inventory and lower-level corrections

See [the reference inventory](../../floorplans/README.md) for every source file and the
room-number/seat-count key extracted from teaching PDF pages 3, 4 and 10.
`LL_TEACHING` in `floors.py` supplies the nine classroom numbers and group-study room B1013
that the CAD furniture plan omits. Its wall polygons omit door swings and furniture notches
while retaining the curved walls. The wayfinding-sign photos in `builsding-signs/` are a
cross-check for room names and for where the hallways run, not an input to the trace.

The storage closets wedged between neighbouring classrooms (and the
one between B1008 and B1009, via the floor's `blank` points) are left off the map, so the
classrooms meet. B1040 is a five-walled room whose doors face B1026 on a straight corner wall.
The two rounded open-study areas are numbered B1030 (west curve) and B1010 (inside the main
stair) and drawn as ellipses fitted to their curved walls; the main stair is the band between
B1010 and the stair's outer wall (`_ellipse` and `_band` in `floors.py`).

The East Stair (Floors 1–4) is a `manual` four-sided shape around its flight and the opening
beside it: the traced region ran out along the corridor by the facade.

On Floor 1 the lecture halls 1210 and 1220 are the red outlines on pages 21 and 18 of the
Teaching Spaces PDF, registered onto the CAD sheet with a similarity fitted on the structural
columns along the halls (residual under 2 pt); 1220 gives way to 1210 where the outlines cross,
and the drone lab 1230 is drawn from its walls below 1220. The hallway along the backs of all
three to the southeast corner is left blank like every other hallway (the storage rooms behind
the halls are unnumbered on the plan and come out as unnumbered rooms where they are enclosed).
