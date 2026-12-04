# The map's data

Everything the map shows is in this directory, as YAML you can edit in any text editor (or
on GitHub). Nothing here is generated at build time and nothing else in the repository holds
room data: change a file, and the site changes.

| File | What is in it |
| --- | --- |
| `rooms/floor-<label>.yaml` | **What each room is**: its name, type, icon, occupants, department. This is the file you will usually want. |
| `shapes/floor-<label>.yaml` | **Where each room is**: its outline as a list of points, plus the floor's outline, doors and desks. |
| `building.yaml` | The floors, the wings, the departments (short name, full name, website), the street. |

`<label>` is the floor's button on the map: `floor-ll.yaml` is the Lower Level, `floor-4.yaml`
is Floor 4.

After an edit, run `npm run data:check`. It reads every file and either says the data is
fine or lists what is wrong, with the file and line:

```
data/rooms/floor-4.yaml:66  room 4116: type "ofice" is not known (did you mean "office"?). Use one of: classroom, lab, office, ...
```

`npm run dev` shows your edits as you save, and `npm run build` refuses to build a site from
data with problems, so a typo cannot reach the published map.

## A room

A room is an entry in its floor's rooms file, under its **room number**:

```yaml
4161:
  name: Small Meeting Room
  type: meeting
  caption: true
  department: EECS

4163:
  name: Office
  type: office
  department: EECS
  occupants:
    - Ada Lovelace
    - Alan Turing
  tags: [faculty]
```

| Field | Meaning |
| --- | --- |
| `name` | What the room is: `Office`, `Huddle Room`, `Drone Lab`. Leave the number out; the site adds it ("Office 4163"). |
| `type` | **Required.** Sets the room's colour and which filter it answers to. One of `classroom`, `lab`, `office`, `meeting`, `focus`, `open`, `study`, `amenity`, `restroom`, `service`, `copy`, `circulation`. |
| `occupants` | The people whose room it is, one per line. They are drawn in the room, listed in its details, and found by the search. |
| `department` | Who the room is assigned to, by its short name (`EECS`). Must be one of the `departments` in `building.yaml` (add a new one there first; see below). |
| `icon` | A pictogram drawn above the label: `man`, `woman`, `all-gender`, `stairs`, `printer`, `computer`. |
| `label` | The text drawn on the map, when it should not be the room number (or, for a room without one, the name): `Elev.`, `Stair`. Write `"Gender\nNeutral"` (in double quotes) for two lines, `""` for no text. |
| `caption` | `true` draws the room's name under its number, for a room big enough to carry it. Text draws that text instead. |
| `wing` | `Northeast` or `Southwest`, only for a room without a number. A numbered room's wing comes from its number (see `wings` in `building.yaml`). |
| `tags` | Extra words the search should find the room by (`faculty`, `reservable`, `printer`), also shown in its details. No need to repeat words of the name. One tag means something to the map: `suite` draws the room as a light dashed surround for the rooms inside it. |
| `capacity` | How many people the room holds (a whole number). |
| `description` | A sentence shown in the room's details. |

Only `type` is required. Anything else you leave out is simply not shown.

Things that come up:

- **Someone moves.** Delete their line under `occupants` in the old room and add it in the new
  one. If the old room is now empty, delete the `occupants:` line too.
- **A room changes use.** Change its `name` and, if the colour should change, its `type`.
- **A comment** is anything after a `#`. Say why, when a line would otherwise look like a
  mistake (`# "Project Rm." on the plan`). The import scripts keep comments where they are.
- **Text with punctuation.** Names are fine as they are (`Men's Restroom`, `Floriberto "Javier" Garcia`).
  Put double quotes around text that starts with a symbol, contains `: ` or ` #`, or is only
  digits (`"1984"`).

### Departments

A room names its department by a short name. `building.yaml` lists the short names, each
with the department's full name and website where it has them:

```yaml
departments:
  STAT:
    name: Department of Statistics
    url: https://statistics.berkeley.edu
  Vacant:
```

Both are optional (`Vacant:` stands alone). A room's details show the short name with the
full name under it, as a link to the website. `url` must be a full web address
(`https://...`). To add a department, add its short name here, then use it in the rooms.

### Rooms without a number

Stairs, elevators, restrooms and the like have no room number on the plans. Their key is an
id instead (`ne-stair`, `sw-elevator-2`, `cafe`), and it only has to be unique on its floor:
lower-case words joined by dashes.

The rooms at the end of each file called `room-1`, `room-2`, ... are rooms the plans draw
but neither number nor name (closets, shafts, service rooms). They are drawn on the map but
left out of the room list and the search. **Give one a `name` and it becomes a room like any
other.** Their ids are handed out by the tracing script, which keeps a room's id from one
trace to the next, so what you write about `room-7` stays with that room.

### Ids and links

A room's key is its id. The site's address for a room is the floor and the key in lower
case: `/floor-4?room=4-4161`, `/floor-0?room=0-b1040c`, `/floor-1?room=1-ne-stair`. Renaming
a key breaks links to the room, and the key must match the room's key in the shapes file.

## Shapes

`shapes/floor-<label>.yaml` holds one line per shape, under the same keys as the rooms file:

```yaml
rooms:
  1122: [[1319.0, 425.4], [1250.8, 439.6], [1257.4, 471.2], [1323.8, 450.4]]
```

A shape is the list of its corners, `[x, y]`, going round the room (the last corner joins
back to the first). The numbers are positions in the frame all floors share, x to the right
and y down, so the same point is the same place on every floor. A third number on a corner,
`[x, y, 0.19]`, bends the wall from that corner to the next into an arc (0 is straight, 1 a
half circle, negative bows the other way). A room with a cut-out or a direction arrow is
written `{ polygon: [...], holes: [[...]], arrow: [...] }`.

The file also has the floor's `outline` (and `islands`, separate blocks such as Floor 1's
Southwest block), `doors`, `pois` (the entrance markers), `desks`, and `swings`: every door
the plans draw as `[hinge, strike, where the leaf stands open]`, which is where directions pass
through walls.

`markup.json`, beside these files, holds what directions need and the plans do not say (doors
added by hand, key cards, entrances, water fountains...). It is written by the Markup panel's
export through `npm run markup` (see the main README), not by hand.

The shapes are traced from the architects' CAD plans by `tools/trace_cad/`. You can still
edit one by hand: nudge a corner, redraw a room, add a shape for a room the trace does not
find. **A shape you edit is kept** when the plans are traced again (the tracer notices that
the line is no longer what it wrote and leaves it alone; it says so when it runs). To go back
to the traced shape, delete the room's line and trace again. Comments are the exception:
the tracer rewrites the file, so keep notes about shapes in the rooms file.

Every room needs both halves: a room in the rooms file without a shape, or a shape without a
room, is reported by `npm run data:check`. To add a room by hand, add its shape and an entry
with at least a `type`. To remove one, delete both.

## What the scripts do, and what they leave alone

Three imports can fill in parts of the rooms files (see their READMEs under `tools/`):

| Command | Source | What it fills in |
| --- | --- | --- |
| `npm run occupants` | the EECS faculty directory | `occupants` of faculty offices |
| `npm run names` | names written on the colour space-assignment sheets | `occupants` of the other offices |
| `npm run departments` | the shading on those sheets | `department`, and the `reservable` tag |

and the tracer (`tools/trace_cad/`) writes the shapes and adds an entry for a room it draws
for the first time.

None of them owns the files. Each one remembers what its source said the last time it ran,
in `tools/notes/`, and passes on only what has **changed in the source** since then:

- If the directory starts listing someone in a room, they are added; if it stops, they are
  taken out; if nothing changed, nothing is touched.
- So what you change by hand stays changed. Remove a name the sheets still show, correct a
  spelling, set a different department, rename a room, redraw a shape: the next import leaves
  it as you left it, and lists it so you can see where the map and the source disagree.
- An entry that exists is never renamed or retyped by the tracer. The plan's wording only
  fills in a room the first time it appears.

You never need to edit `tools/notes/`. The site does not read it.
