# Gateway Map — Build Plan

An interactive, browser-based map website. The working assumption is that this maps
**the Gateway building** (floor plans, rooms, labs, classrooms, amenities), but the
architecture is data-driven so the same app can render any building, campus, or
network-of-gateways dataset by swapping the data files.

## Goals

- Fast, static site (no backend) that can be hosted on GitHub Pages.
- Data-driven: floors, rooms, occupants and shapes live in plain YAML files (`data/`),
  so non-developers can update content without touching code. The YAML is checked and
  bundled at build time; the browser makes no request for data.
- Interactive: pan/zoom, hover and click on spaces, floor switching (or every floor's
  rooms listed at once), search, category filters, and shareable deep links.
- Accessible and mobile-friendly.

## Tech choices

| Concern      | Choice                          | Why                                                   |
| ------------ | ------------------------------- | ----------------------------------------------------- |
| Build tool   | Vite + TypeScript               | Zero-config dev server, fast builds, static output.   |
| UI           | Vanilla TS + DOM/SVG            | No framework lock-in; the map is an SVG, not a form.  |
| Map render   | Inline SVG generated from data  | Crisp at any zoom, easily styled, hit-testable.       |
| Styling      | Plain CSS with custom properties| Small surface area, easy theming (light/dark).        |
| Tests        | Vitest (unit) + Playwright (e2e)| Fast unit coverage for data/geometry; e2e for UX.     |
| Hosting      | GitHub Pages via Actions        | Free, matches the static-site constraint.             |

If the UI grows beyond a few panels, migrating to a small framework (Preact/Svelte)
is a contained change because rendering is isolated in `src/map/` and `src/ui/`.

## Milestones

Each step should leave `main` in a working, deployable state.

### 1. Project scaffold  ✅ (prototype)
- Vite + TypeScript app, `.gitignore`, `README` with dev instructions.
- `npm run dev | build | preview | typecheck`.
- Basic page shell: header, map area, side panel.

### 2. Data model  ✅ (prototype)
- `src/data/types.ts`: `Building`, `Floor`, `Space`, `Poi`, `SpaceCategory`.
- `data/`: the content, as YAML (see `data/README.md`): `rooms/` says what each room is
  (name, type, icon, occupants, department), `shapes/` where it is, in a shared coordinate
  system. Outlines are polylines whose edges can be circular arcs (DXF-style `bulge` on a
  vertex), so curved facades and round rooms are first-class.
- `src/data/compile.ts` joins and validates the YAML at build time (types and icons are
  checked, ids are unique, every room has a shape); problems carry their file and line.

### 3. Map rendering  ✅ (prototype)
- `src/map/render.ts`: render a floor as SVG (`<g>` per space, labels, POI markers).
  Shapes are `<path>`s with true arcs; `flatten()` gives a polygon for bbox/centroid math.
- Floor switcher control.
- Category-based colouring via CSS classes.

### 4. Core interaction  ✅ (prototype)
- Hover highlight + tooltip; click selects a space and shows details in the panel.
- Search box with fuzzy-ish matching on names, ids, and tags; results jump to the space.
- Category filter chips that dim non-matching spaces.

### 5. Pan & zoom  ✅ (prototype, basic)
- Wheel / pinch zoom and drag pan on the SVG viewBox.
- "Fit to floor" and "Zoom to selection" helpers.

### 6. Deep links & state
- Encode `floor` and `space` in the URL hash (`#/floor/2/space/210`).
- Restore state on load; update on navigation; support browser back/forward.

### 7. Accessibility & responsive layout
- Keyboard navigation between spaces (tab order, arrow keys), ARIA labels on SVG.
- Reduced-motion support; colour contrast checks.
- Mobile layout: panel becomes a bottom sheet.

### 8. Real content  ✅ (all levels from the CAD plans)
- Every level (Lower Level, 1–5) is generated from the CAD plan-view PDFs by
  `tools/trace_cad/`: rooms are flood-filled from the plan's room labels, open areas are
  partitioned between their labels, the outline is the exterior wall, and all floors share
  one coordinate frame (the Lower Level sheet is registered via the elevator shafts).
- The piazzas and the outlines of floors 2–4 are traced from the website floor plans'
  colours by `tools/trace_colour/` (the CAD sheets have no fills, and a piazza has no walls):
  smooth shapes of a few arcs, the furniture ignored, fitted among the CAD rooms.
- Room names and categories come from the plan (faculty office, focus, huddle, meeting,
  lab, open office, piazza, social kitchen ...) when a room is first traced, and are edited
  in `data/rooms/` from then on; stairs, elevators, restrooms, the atrium and the lecture
  hall are located by hand in `tools/trace_cad/floors.py`.
- Lower-level teaching rooms are numbered from the teaching-spaces PDF (pages 4 and 10),
  with cleaned CAD wall shapes. See `floorplans/README.md` for the source inventory and room key.
- Known gaps: the Lower Level service rooms, Floor 1 and Floor 5 plans only number some rooms (the rest are
  drawn as unnumbered rooms, a few of them irregular where fixtures break up the fill); a few labels whose door could not be matched are stored as open areas; open areas are
  the furnished zones of their labels (desk clusters, lounge groups), not walls, and the
  hallways between them are left blank.
- Departments come from the colour space-assignment sheets (`tools/departments/`); each room
  is tagged with the department shaded over it, and Level 1's reservable meeting rooms are
  tagged too.
- Fill in the remaining room metadata (capacity, hours, photos).

### 9. Quality & delivery
- Vitest unit tests for data validation, search, and geometry helpers.
- Playwright smoke test: load page, switch floor, select a room, use search.
- GitHub Actions: typecheck + test on PR; build + deploy to Pages on `main`.

### 10. Nice-to-haves (later)
- Directions between two spaces: a first version is in (`src/wayfinding/`, see the README);
  door features, card access, named entrances and turn-by-turn text are still to come, see
  [`docs/wayfinding-design.md`](./docs/wayfinding-design.md).
- Embeddable mode (`?embed=1`) for use in other sites.
- Print/export a floor as PNG/PDF.
- Analytics on most-searched spaces.

## Repository layout

```
gateway-map/
  index.html
  package.json
  PLAN.md
  README.md
  data/              the map's content, as YAML people edit
    building.yaml      floors, wings, departments, streets
    rooms/             what each room is (name, type, icon, occupants ...)
    shapes/            where each room is (polygons, outline, doors, desks)
  public/            static assets (favicon, future floor-plan images)
  src/
    main.ts          app entry; wires data → map → ui
    style.css
    data/            types, and the build-time YAML → building compiler
    map/             SVG rendering, pan/zoom, geometry helpers
    ui/              side panel, search, filters, floor switcher
    state.ts         tiny store for selected floor/space/filters
  tools/             scripts that fill data/ in from the building's documents
    site-data/         the Vite plugin and `npm run data:check`
    mapdata.py         reading and editing data/ from Python
    notes/             what each import's source said last time
```
