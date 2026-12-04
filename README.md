# gateway-map

An interactive, data-driven map website for the Gateway building. Static site built with
Vite + TypeScript; the floor plan is rendered as inline SVG from the YAML files in
[`data/`](./data/README.md): what each room is, who sits in it, and where it is.

See [PLAN.md](./PLAN.md) for the roadmap and current status.

## Develop

```sh
npm install
npm run dev        # http://localhost:5173
npm run typecheck
npm run build      # outputs to dist/
npm run preview    # serve the production build
npm run data:check # check the YAML in data/ (file and line of every problem)
npm test           # Playwright end-to-end + axe accessibility tests (builds first)
npm run test:a11y  # just the axe accessibility scans
npm run test:tools # unit tests of the Python import tools (needs ruamel.yaml)
npm run occupants    # bring in faculty office assignments from the EECS directory
npm run departments  # bring in department assignments from the colour space-assignment sheets
npm run names        # bring in the names written in offices on the colour sheets
npm run shapes       # re-trace the piazzas and outlines from the website plans' colours
```

## CI and deployment

- `.github/workflows/ci.yml` runs on every push and pull request: the data check, the import
  tools' unit tests, typecheck, build, then Playwright end-to-end tests including axe-core accessibility scans (WCAG 2.1 AA + best
  practices). Any axe violation fails the build; the report is uploaded as an artifact.
- `.github/workflows/deploy.yml` builds on pushes to `main` and publishes `dist/` to
  GitHub Pages at `https://mball.co/gateway-map/`. The user site carries the custom
  domain and project sites inherit it, so the build still sets `BASE_PATH` to
  `/gateway-map/` for asset URLs. No `CNAME` file is needed in this repo.
- One-time setup: in the repository settings, under **Pages**, set **Source** to
  **GitHub Actions**.

## Floor and room URLs

- Each floor has a path: `/floor-1` through `/floor-5`, plus `/floor-0` for the
  Lower Level. Opening the site root selects `/floor-1`.
- Selecting a room adds its space ID as a query parameter, for example
  `/floor-4?room=4-4161`. Shared links and reloads restore the room selection;
  browser Back and Forward restore previous floor and room selections.
- Unknown rooms or rooms on a different floor are cleared from the URL. When
  served by an SPA host, unknown floor paths fall back to Floor 1; static hosts
  serve their usual 404 for paths that were not generated.
- URLs respect the deployment base path: on GitHub Pages the example becomes
  `/gateway-map/floor-4?room=4-4161`. The build emits an `index.html` for each floor
  so these links also work when opened directly on a static host.

## Directions

A room's panel has a **Directions** button: it opens a route to that room from the main
entrance. The start and the destination are two search fields (a room number, a room name, an
occupant or an entrance), and with directions open a click on a room on the map fills the
highlighted field. **Avoid stairs** keeps to the elevators. The route is drawn floor by floor;
each step in the list is a button that shows its floor, and floors on the route carry a dot
in the floor switcher. `Esc` or **Close directions** leaves.

- Links: `/floor-1?to=4-4161`, with `from=` (a room id, a bare room number, or an entrance id
  such as `1-entrance-5`; the main entrance when absent) and `stepfree=1`.
- How it works (`src/wayfinding/`): each floor is rasterised into 4-unit cells from the map
  data; the enclosed rooms' outlines are walls and the plans' door swings (`swings` in
  `level*.ts`, exported by `tools/trace_cad/emit_ts.py`) cut the doorways. A room with no swing
  on the plan gets a doorway guessed on its corridor side. Stairs and elevators with the same
  id on several floors join them. One A* search runs over all floors; a flight of stairs or an
  elevator ride costs a fixed stretch of walking (the constants at the top of `route.ts`).
  On Floor 1 the ground outside is walkable between entrances, which is how the detached
  Southwest block is reached.
- `?debug=walk` paints what the router takes to be walkable: free floor green, walls dark,
  plan door swings as blue dots, guessed doorways as red rings.
- **I have a key card** opens what is marked as needing one (the fare gates); `card=1` in a link.
- **Nearest: Water / Trash / Restroom** routes to whichever is closest (`to=nearest-water`,
  `nearest-trash`, `nearest-restroom`). Kitchens count as water; the rest comes from the markup.
- The main entrance is every entrance marked *Main entrance* in the markup (below).

## Markup

**Open the markup tools**, at the foot of the Corrections panel, opens the tools for telling
the map what the plans do not say and correcting what it has wrong. While a tool is in hand the panel has the whole sidebar.
Everything marked takes effect on the map and in directions at once, in that browser.

- **Architect's plan under the map**: the slider lays the CAD sheet of the floor exactly under
  the map, to mark from; over it the map is drawn in its light colours whatever the theme.
  (`python3 tools/underlays/render.py` regenerates the images in `public/underlays/` and
  `src/data/underlays.ts`.)
- **Undo** (`Ctrl`+`Z`, `⌘Z`) takes back the last thing marked and **Redo** (`Ctrl`+`Shift`+`Z`
  or `Ctrl`+`Y`) makes it again, for everything done since the page was opened.
- **Right-click the map** for a menu of what can be done there: tick what is true of the room,
  door or entrance under the pointer, delete a mark, add or remove a corner of an outline, or
  add a door, fountain, waste station, entrance, landing, wall or measured length at that spot.
- The **Add** tools place one thing and hand back to Select, so stray clicks do not scatter
  marks; tick **Keep placing** to put down several in a row.
- **Checklist: what directions still need to know** counts what has been confirmed in the
  building: the main entrance; every entrance, elevator and stair (*Next* goes to the next one
  not yet checked, asks what to tick, and *Mark as checked* moves on); rooms with no door on
  the floor; a measured length for the scale; a water fountain and a waste station per floor.
  *Has a step or stairs* on a door or entrance, and *Steps inside* on a room, keep step-free
  routes away from it.
- **Building outline**: the corners of the floor's outline (and of its detached blocks) are
  dragged, added and removed like a room's.
- **Select and edit**: click a room, a door (blue dot: from the plan), an entrance (green
  ring) or a mark.
  - A room takes a **name**, **occupants**, a **kind of room**, and attributes to tick: *open
    floor (no walls)*, *hole in the floor*, *key card only*, *not for getting around*, *has a
    water fountain*, *has trash / recycling*, *leave off the map*.
  - A room's **outline** shows a handle on every corner: drag one to move it, click a **+** on
    an edge to add a corner, pick a corner and *Remove picked corner* to drop it. The map
    follows as you drag; *Back to the traced outline* undoes the reshaping.
  - A door or entrance: *needs a key card*, *opens automatically*, *not a door*; an entrance
    also its name, *main entrance*, *never open*.
- **New room**: click each corner in turn and click the first corner again (or press `Enter`)
  to close it; `Backspace` takes back a corner, `Esc` gives up. Corners snap to corners already
  on the floor. The room is then named and described like any other.
- **Corners and edges** of a room's or the building's outline, by right click: *Make this a
  right angle* moves a corner to the nearest point where its two edges meet at 90°; *Make this
  edge a smooth curve* turns an edge into an arc, bent by dragging its purple handle, and *Make
  this edge straight* turns it back.
- **Door**: click where a door is (it snaps to the nearest wall). The panel lists the rooms
  of the floor that have no door on the plan; directions guess a doorway for those (red rings).
- **Wall or barrier**: two clicks for a wall, railing or planting nobody walks through.
- **Water fountain**, **Trash / recycling / compost**: they show on the map for everyone and
  can be routed to.
- **Entrance**, **Stair or elevator landing**: an entrance or a landing the map lacks; landings
  with one name on several floors are joined into one stair or elevator.
- **Measured length**: two clicks and the real length in feet; routes then use that scale.
- **Try the map** pauses marking, to open rooms and get directions against what is marked.
- **Send as a GitHub issue** opens a new issue with the markup in it (the *Map markup*
  template in `.github/ISSUE_TEMPLATE/`); markup too long for a link is copied to the
  clipboard to paste. **Send as email** opens a prefilled email with the same JSON
  (the address and subject are in `src/ui/issue.ts`). **Export / import** gives the same JSON. The working copy lives in the
  browser's local storage.
- **Publishing it**: `npm run markup -- exported.json` (`tools/markup/apply.py`, needs
  `ruamel.yaml`) applies an export to the repository. Corrections to the map itself (a room's
  name, type, occupants and outline, a room drawn by hand, a room to leave off, a floor's
  outline) are written into the YAML in `data/rooms/` and `data/shapes/`, where every other
  fact about the rooms lives; what only directions need (doors and what opens them,
  entrances, walls, fountains, waste stations, measured lengths, and the facts ticked for a
  room) is written to `data/markup.json`, which the site reads. `--dry-run` lists what would
  change. `src/markup/store.ts` documents the format; `src/markup/apply.ts` lays a working
  copy's room corrections over the map in the browser.

## Keyboard shortcuts

Press `?` (or the **? Help** button in the header) for the full list. In short: `Ctrl`+`/` or
`Ctrl`+`F` (`⌘` on a Mac) jumps to the search box, `+` and `−` zoom, `1`–`5` and `B` switch
floors (`B` or `L` is the Lower Level), the arrow keys move keyboard focus to the next room in that
direction and pan to keep it in view, `Enter` opens the focused room, and `Esc` goes back to
the floor. The shortcuts dialog has a *Require Shift for single-letter shortcuts* preference
(saved in `localStorage`) for people whose screen reader uses single letters to move around
the page; with it on, `B` alone does nothing and `Shift`+`B` goes to the Lower Level. Every
shortcut either moves focus to the control it acted on (floor button, search box, room) or
reports what happened through the polite live region `#announcer`. The **About** button
credits the author and the language models that helped build the site.

## Corrections

The blue **Corrections** button at the lower left of the map opens a panel for notes to the people maintaining the
map: **Pick a room** then click rooms on the map, or **Mark a point** (the pencil) and click
where something is; write what should change and, when a name is involved, whose. **Copy all**
puts the list on the clipboard (and in a text box) as one line per note, with the floor, the
room id or the map coordinates, ready for an issue or an LLM. **Send as a GitHub issue** opens
a new issue with that list in it (the *Map correction* template in `.github/ISSUE_TEMPLATE/`).
**Send as email** opens a prefilled email with the list instead.
The list lives in the browser's local storage until it is cleared.

## Help and About

The **? Help** button in the header (or the `?` key) lists the keyboard shortcuts and, under
them, `HELP.md` from the repository root: how to use the map. The **About** button shows who
made the site and `INFO.md`: what is worth knowing about the building (room-numbering
conventions and the like). Edit either file and its dialog follows (Vite inlines them at
build time). `src/ui/markdown.ts` renders them with a small Markdown subset: `#` headings (the
first `# Title` is left out, `##` sections become headings), lists, `**bold**`, `*italic*`,
`` `code` ``, links and `<kbd>`.

## Editing the map

**The map's content is the YAML in [`data/`](./data/README.md)**, and that README is the guide
to editing it. In short:

- `data/rooms/floor-<label>.yaml` says what each room is, under its room number: `name`,
  `type`, `icon`, `occupants`, `department` and a few more. Moving a person, renaming a room or
  naming one of the plans' unnumbered rooms is an edit to this file and nothing else.
- `data/shapes/floor-<label>.yaml` says where each room is: one line of `[x, y]` points per
  room, under the same keys, plus the floor's outline, doors and desks.
- `data/building.yaml` lists the floors, the wings, the departments, and the street (Hearst
  Avenue, hand-placed and drawn on every floor for orientation).

`npm run data:check` checks all of it and reports each problem with its file and line (an
unknown `type` or `icon`, a misspelt field, a department that is not listed, a room without a
shape or a shape without a room). The same check runs in `npm run dev` and `npm run build`:
the YAML is compiled into the JavaScript bundle at build time (`src/data/compile.ts`, through
the Vite plugin in `tools/site-data/`), so the browser makes no request for data and a site
is never built from data with problems. `npm run dev` reloads when a YAML file is saved.

### Where the data comes from

The scripts under `tools/` fill the YAML in from the building's documents. They only pass on
what has changed in their source since their last run, so anything edited by hand in `data/`
stays as it was edited; what each script's source said last time is kept in
[`tools/notes/`](./tools/notes/README.md), not in the site.

- **Shapes** are traced from the CAD plan-view PDFs (`floorplan_floor-*_2025-10-02.pdf`
  in `floorplans/architect-pdfs/floorplans/`, the One Workplace furniture plans) by
  `tools/trace_cad/`: each room is the face of free space holding its label on the plan, open
  areas are the furnished zones of their labels (the desk clusters and lounge groups, so the
  hallways between them stay blank, as on the wayfinding signs), desks in the open areas are
  exported as plain rectangles, and the outline is the exterior wall. Corridor and lobby
  labels are not drawn. Doorways count as part of their room, walls are straightened, curves
  are circular arcs (a third value on a vertex is the edge's bulge), and spaces are reconciled
  so they touch without overlapping. All floors are drawn in one coordinate frame (the PDF
  point grid of the upper-floor sheets; the Lower Level sheet is registered onto it via the
  elevator shafts), so walls and cores line up exactly when switching floors. To retrace:
  `python3 gen2.py <pdf dir> <workdir> && python3 emit.py <workdir>` (see
  [`tools/trace_cad/README.md`](./tools/trace_cad/README.md)); a single floor can be traced
  on its own. A shape edited by hand in `data/shapes/` is kept by the next trace.
- **The piazzas and the outlines of floors 2–4 come from the website floor plans**
  (`floorplans/architect-pdfs/lowres-website-images/*.png`), which shade every kind of space
  in its own colour: `tools/trace_colour/` reads them by colour, gives the furniture drawn
  on a fill to that fill, and traces each gold region (a piazza) and each floor's footprint
  as a few straight edges and smoothly joined arcs, registered onto the CAD sheets
  (`npm run shapes` writes `tools/trace_colour/shapes/floor-*.json`). The emitter
  (`tools/trace_cad/emit.py`) draws the plan's piazzas (`x002`, `x004`, `x005`, `x007`,
  `1004`) from them, adds the gold regions the sheets leave unlabelled as unnumbered piazzas
  (`piazza-1`, ...), keeps them clear of the rooms, and takes the traced footprint as the
  outline where it agrees with the CAD's. The CAD sheets have no fills, so a piazza (a patch
  of floor without walls) cannot be traced from them; rooms with walls stay as the CAD trace
  has them. See [`tools/trace_colour/README.md`](./tools/trace_colour/README.md).
- **Rooms the plan does not number** (stairs, elevators, restrooms, the atrium, the lecture
  hall) are found from points given in `tools/trace_cad/floors.py`, which also says what the
  plan's room names mean (a category and a display name) for a room traced for the first
  time. After that, a room's name, type and icon are edited in `data/rooms/`. Every office is
  an "Office" on the map, whatever the plan calls it. The multi-stall restrooms of the
  Northeast core are the men's and those of the Southwest core the women's (the plans do not
  say; the Lower Level's are labelled gender inclusive and single-user), the small
  single-occupancy rooms beside them are gender neutral, and Floor 5's four restrooms stand in
  its south bar. Restrooms carry the standing man / woman pictograms (`icon`, drawn above the
  label), and a multi-line label is wrapped small under it, so a small restroom gets its sign
  and name. Each elevator bank is three equal squares side by side (the Lower Level sheet
  draws its shafts smaller, so its squares are too).
- **Who sits where** (`occupants`) comes from two places. `npm run occupants` reads the EECS
  faculty directory (<https://www2.eecs.berkeley.edu/Faculty/Lists/faculty.html>), keeping
  faculty with a Gateway office; the *Refresh faculty occupants* workflow does the same monthly
  or on demand and opens a pull request. See [`tools/faculty/README.md`](./tools/faculty/README.md).
  `npm run names` (`tools/departments/import_names.py`) reads the names written across offices
  on the colour space-assignment sheets (staff, lecturers, and faculty outside EECS). A person
  named by both is listed once, as the directory spells them. A room with occupants shows
  their names under its number on the map, in the floor list, in the tooltip and in the room
  details, and the search box finds the room by any part of a name. Corrections (a room that
  is vacant, a person who moved) are made in `data/rooms/` like any other edit.
- **Which department a room belongs to** (`department`) comes from the colour
  space-assignment sheets (`floorplans/architect-pdfs/floorplans/space-assignments_floor-*_2026-06-21.pdf`),
  in which each department's rooms are shaded and a legend names the colours: `npm run
  departments` tags a room with the department whose shading covers at least half of it, and
  the Level 1 rooms the sheet marks reservable with the `reservable` tag. See
  [`tools/departments/README.md`](./tools/departments/README.md). The department shows in the
  room details, under the room in the floor list and in search results, and search finds rooms
  by department name. The sheets' line work is identical to the plans the map is traced from,
  so they add no wall geometry.
- [`floorplans/README.md`](./floorplans/README.md) inventories all source PDFs, website images
  and wayfinding-sign photos, with extracted lower-level room numbers from the teaching PDF.
  Photos live in `floorplans/builsding-signs/`. The signs and the website plans in
  `floorplans/architect-pdfs/lowres-website-images/` show where the hallways run and how the
  open offices are blocked out, which is what the traced open areas are checked against
  (the website plans are also what the piazzas and the outlines of floors 2–4 are traced
  from, see above); the photos are also a handy cross-check for room names.

### On the site

- The side panel lists the current floor's rooms in room-number order; **All floors**
  switches it to every floor at once, grouped by floor, and picking a room from another floor
  opens that floor. Rooms the plan leaves unnumbered and nobody has named yet (`room-7`) are
  drawn but not listed.
