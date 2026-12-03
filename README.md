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

## Keyboard shortcuts

Press `?` (or the **?** button in the header) for the full list. In short: `Ctrl`+`/` or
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

The **Corrections** button in the header opens a panel for notes to the people maintaining the
map: **Pick a room** then click rooms on the map, or **Mark a point** (the pencil) and click
where something is; write what should change and, when a name is involved, whose. **Copy all**
puts the list on the clipboard (and in a text box) as one line per note, with the floor, the
room id or the map coordinates, ready for an issue or an LLM. The list lives in the browser's
local storage until it is cleared.

## Info dialog

The **Info** button in the header shows `INFO.md` from the repository root: room-numbering
conventions, site features, and anything else worth telling a visitor. Edit the file and the
dialog follows (Vite inlines it at build time). `src/ui/markdown.ts` renders it with a small
Markdown subset: `#` headings (the first `# Title` becomes the dialog's title, `##` sections
become its headings), paragraphs, `*`/`-` bullet lists, numbered lists, `---` rules, and the
inline marks `` `code` ``, `**bold**`, `*italic*` and `[links](url)`. Inline HTML such as
`<kbd>?</kbd>` passes straight through.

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
