#!/usr/bin/env python3
"""Bring faculty office assignments in from the EECS faculty directory.

    python3 tools/faculty/import_faculty.py [faculty.html | URL] [--dry-run]
    npm run occupants          # the live page

Reads https://www2.eecs.berkeley.edu/Faculty/Lists/faculty.html (or a saved copy of it), keeps
every faculty member whose office is in Gateway, and updates `occupants:` of those rooms in
data/rooms/floor-*.yaml.

Only what changed in the directory since the last import is passed on
(tools/notes/eecs-directory.json remembers what it said): somebody new in a room is added,
somebody who left it is taken out, and a name the directory spells differently now is
respelled. Names somebody typed in, removed or corrected by hand in the YAML are left as they
are, and the ones the directory still lists but the map does not are printed. Where the
space-assignment sheets already put the same person in the room under another spelling, the
directory's spelling replaces it. `--dry-run` prints what would change and writes nothing.
Needs ruamel.yaml (through tools/mapdata.py).

Each person on the directory page is one entry: an <h3> holding a link to their homepage
under /Faculty/Homepages/, then a paragraph whose first line is the office and contact
details ("4193 Gateway Building, 510-642-7034; pabbeel@cs.berkeley.edu"). Office hours
later in the entry mention Gateway classrooms, so only that contact line is searched for a
room; it may read "4193 Gateway Building", "Gateway Building 4193", "Gateway 4193" or
"Gateway Building, Room 4193". People with no Gateway office are skipped.
"""
from __future__ import annotations

import html
import os
import re
import sys
import urllib.request
from collections import defaultdict

sys.path.insert(0, os.path.join(os.path.dirname(os.path.abspath(__file__)), '..'))
import mapdata  # noqa: E402

SOURCE_URL = 'https://www2.eecs.berkeley.edu/Faculty/Lists/faculty.html'
SOURCE = 'eecs-directory'  # the name of this import's notes

ROOM = r'([A-Z]?\d{3,4}[A-Z]?)'
OFFICE_PATTERNS = [
    re.compile(r'\b' + ROOM + r'\s+Gateway\b', re.I),
    re.compile(r'\bGateway(?:\s+Building)?(?:\s*,)?\s*(?:Room|Rm\.?|#)?\s*' + ROOM + r'\b', re.I),
]

# One directory entry: the name link in its heading, then the paragraph of details.
ENTRY = re.compile(
    r'<h3>.*?<a\s+href="[^"]*/Faculty/Homepages/[^"]*"[^>]*>(?P<name>[^<]+)</a>.*?</h3>\s*<p>(?P<body>.*?)</p>',
    re.S | re.I,
)
# The contact line: after the title (the first <strong>…</strong>), up to the next labelled line.
CONTACT = re.compile(r'(?:<strong>.*?</strong>)?\s*(?:<br\s*/?>)?\s*(?P<line>.*?)(?=<br\s*/?>\s*<strong>|$)', re.S | re.I)


def text(fragment: str) -> str:
    return re.sub(r'\s+', ' ', html.unescape(re.sub(r'<[^>]+>', ' ', fragment))).strip()


def tidy_name(name: str) -> str:
    """The directory shows "First Last"; turn a "Last, First" entry around if one appears."""
    if ',' in name:
        last, first = (part.strip() for part in name.split(',', 1))
        if first and last:
            return f'{first} {last}'
    return name


def gateway_room(contact_line: str) -> str | None:
    for pattern in OFFICE_PATTERNS:
        m = pattern.search(contact_line)
        if m:
            return m.group(1).upper()
    return None


def read(source: str) -> str:
    if re.match(r'https?://', source):
        req = urllib.request.Request(source, headers={'User-Agent': 'gateway-map occupants importer'})
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.read().decode(resp.headers.get_content_charset() or 'utf-8', 'replace')
    with open(source, encoding='utf-8', errors='replace') as f:
        return f.read()


def parse(page: str) -> dict[str, list[str]]:
    rooms: dict[str, list[str]] = defaultdict(list)
    entries = 0
    for entry in ENTRY.finditer(page):
        entries += 1
        name = tidy_name(text(entry.group('name')))
        contact = CONTACT.match(entry.group('body'))
        room = gateway_room(text(contact.group('line'))) if contact else None
        if room and name and name not in rooms[room]:
            rooms[room].append(name)
    if not entries:
        sys.exit('No faculty entries found; has the directory page changed its layout?')
    print(f'{entries} faculty on the page', file=sys.stderr)
    return dict(sorted(rooms.items()))


def main(argv: list[str]) -> None:
    if len(argv) > 1 and argv[1] in ('-h', '--help'):
        sys.exit(__doc__)
    args = [a for a in argv[1:] if a != '--dry-run']
    rooms = parse(read(args[0] if args else SOURCE_URL))
    people = sum(len(n) for n in rooms.values())
    print(f'{people} faculty in {len(rooms)} Gateway rooms in the directory')
    print('\n'.join(mapdata.sync_occupants(SOURCE, rooms, prefer_spelling=True, dry_run='--dry-run' in argv)))


if __name__ == '__main__':
    main(sys.argv)
