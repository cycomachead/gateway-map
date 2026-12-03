# notes — what the import scripts remember

The map's data is the YAML in [`data/`](../../data/README.md), edited by people. The scripts
that import into it keep their own memory here, so that none of it has to live in the site:

| File | Written by | Holds |
| --- | --- | --- |
| `eecs-directory.json` | `tools/faculty/import_faculty.py` | room → names, as the EECS directory listed them at the last import |
| `space-assignment-names.json` | `tools/departments/import_names.py` | room → names, as written on the space-assignment sheets |
| `space-assignment-departments.json` | `tools/departments/import_departments.py` | floor → room → department as shaded on the sheets, and the rooms marked reservable |
| `traced-shapes.json` | `tools/trace_cad/emit.py` | a fingerprint of every shape as the tracer last produced it |

They exist for one reason: **so a script does not undo what somebody did by hand.** An
import compares what its source says now with what it said last time (the note) and passes
on only the difference. A name that is in the note and still in the source is old news: if
it is no longer in the room, somebody took it out, and it stays out. A shape whose
fingerprint no longer matches the file was redrawn by hand, and is kept. `tools/mapdata.py`
has the rules (`sync_occupants`, `sync_values`, `sync_tag`, `write_shapes`).

So the files are not something to edit: change the YAML instead, and commit the notes along
with whatever an import changes. Nothing in the site reads them.

If a note is lost, the next import treats everything its source says as new: names missing
from a room are added back, including ones removed by hand, and existing departments and
edited shapes are left as they are. Review that import's diff with care.
