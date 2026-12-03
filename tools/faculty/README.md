# faculty — who sits in which office

`import_faculty.py` brings faculty office assignments in from the EECS faculty directory
(<https://www2.eecs.berkeley.edu/Faculty/Lists/faculty.html>): it sets `occupants` on the
faculty offices in `data/rooms/floor-*.yaml`, which the site uses to print names next to
office numbers, in the room list and details, and to find an office by searching for a
person. Only faculty whose office is in Gateway are kept.

## Re-querying the directory

```sh
npm run occupants                                        # fetch the live page and update data/rooms
npm run occupants -- --dry-run                           # say what would change, write nothing
python3 tools/faculty/import_faculty.py ~/faculty.html   # from a saved copy
```

Then review `git diff data/ tools/notes/` and commit both. Needs `ruamel.yaml`
(`pip install -r tools/requirements.txt`). The *Refresh faculty occupants* GitHub Actions
workflow (`.github/workflows/refresh-occupants.yml`) does the same on the first of every
month, or on demand from the Actions tab, and opens a pull request when anything changed.

## What an import changes

The rooms files are edited by people, so the import does not rewrite them. It remembers what
the directory said last time (`tools/notes/eecs-directory.json`) and passes on only what has
changed in the directory since:

- someone the directory newly lists in a room is added to it (unless they are already there:
  a missing hyphen, a one-letter typo or "Venkat" for "Venkatesan" still count as the same
  person; if the space-assignment sheets put them there under another spelling, the
  directory's spelling replaces it);
- someone the directory no longer lists in a room is taken out of it;
- a name the directory spells differently now is respelled.

Everything else stays as it is. In particular a faculty member removed from a room by hand
(they have moved, whatever the directory says) is not put back, and people added by hand are
never touched. The import prints the names the directory lists that the map does not, so the
disagreements stay visible, and the rooms it names that are on no floor of the map (a new or
renumbered office).

## How it reads the page

Standard library only for the page itself. Every person on the page is one entry: an `<h3>`
with a link to their homepage under `/Faculty/Homepages/`, then a paragraph whose first line
holds the office and contact details (`4193 Gateway Building, 510-642-7034; …`). Office hours
later in the entry name Gateway classrooms, so only that contact line is searched for a room,
written as `4193 Gateway Building`, `Gateway Building 4193`, `Gateway 4193` or
`Gateway Building, Room 4193`. Names are taken as displayed; a `Last, First` entry is turned
around. If the page's layout changes so that no entries are found, the script stops with an
error instead of changing anything.
