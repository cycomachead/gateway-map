#!/usr/bin/env python3
"""Fold what the Markup panel says about rooms into the map's data.

Usage: python3 tools/markup/apply.py <markup.json> [--dry-run]      (npm run markup -- <file>)

The Markup panel (see the README) exports everything marked as JSON. Two kinds of thing are
in it:

  * corrections to the map itself: a room's name, type, occupants and outline, a room drawn by
    hand, a room to leave off the map, a floor's outline. These belong in data/rooms/ and
    data/shapes/, with every other fact about the rooms, and this script writes them there;
  * what directions need and the plans do not say: doors and what opens them, entrances,
    walls, water fountains, waste stations, measured lengths, and the facts ticked for a room
    (open floor, hole, key card, steps...). These stay markup, and are written to
    data/markup.json, which the site reads.

So an export is applied once, and afterwards the rooms files say what the map shows. A shape
written here counts as edited by hand: the tracer keeps it (see data/README.md).

Requires ruamel.yaml.
"""
import json
import os
import re
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.join(HERE, '..'))
import mapdata  # noqa: E402

OUT = os.path.join(mapdata.DATA, 'markup.json')
# What of a room mark is a correction to the map (the rest are facts for directions).
MAP_FIELDS = ('name', 'occupants', 'category', 'polygon', 'hidden', 'added')
TYPES = ('classroom', 'lab', 'office', 'meeting', 'focus', 'open', 'study', 'amenity', 'restroom', 'service', 'copy', 'circulation')


def points(polygon):
    """The markup's {x, y, bulge} corners as the shapes files' [x, y(, bulge)]."""
    return [[round(p['x'], 1), round(p['y'], 1)] + ([round(p['bulge'], 4)] if p.get('bulge') else []) for p in polygon]


def tidy(text):
    return re.sub(r'\s+', ' ', text).strip()


def apply(marks, dry_run=False):
    """Returns (the marks that stay markup, what was done as lines of text)."""
    log, keep = [], []
    floors = {}

    def floor(fid):
        if fid not in floors:
            floors[fid] = {'shapes': mapdata.read_shapes(fid), 'rooms': mapdata.open_rooms(fid), 'touched': False}
        return floors[fid]

    for mark in marks:
        kind, fid = mark.get('kind'), str(mark.get('floorId'))
        if kind == 'outline' and mark.get('polygon'):
            f = floor(fid)
            ring = int(mark.get('ring', 0))
            if ring == 0:
                f['shapes']['outline'] = points(mark['polygon'])
            else:
                f['shapes']['islands'][ring - 1] = points(mark['polygon'])
            f['touched'] = True
            log.append(f'floor {mapdata.floor_label(fid)}: outline {ring} redrawn')
            continue
        if kind != 'space' or not any(mark.get(k) for k in MAP_FIELDS):
            keep.append(mark)
            continue
        f = floor(fid)
        shapes, rooms = f['shapes']['rooms'], f['rooms']
        tail = mark['id'][len(fid) + 1:]
        key = next((k for k in shapes if str(k).lower() == tail.lower()), None)
        where = f'floor {mapdata.floor_label(fid)} room {key or tail}'
        if mark.get('added') and key is None:
            if not mark.get('polygon'):
                log.append(f'{where}: SKIPPED, a room drawn by hand with no outline')
                continue
            key = tail
            shapes[key] = {'polygon': points(mark['polygon'])}
            fields = {'type': mark.get('category') if mark.get('category') in TYPES else 'service'}
            if mark.get('name'):
                fields = {'name': tidy(mark['name']), **fields}
            if mark.get('occupants'):
                fields['occupants'] = mark['occupants']
            rooms.add(key, fields)
            f['touched'] = True
            log.append(f'{where}: added ({fields.get("name", "no name")}, {fields["type"]})')
        elif key is None:
            log.append(f'{where}: SKIPPED, no such room in data/shapes (was it renamed or removed?)')
            keep.append(mark)
            continue
        elif mark.get('hidden'):
            del shapes[key]
            rooms.remove(key)
            f['touched'] = True
            log.append(f'{where}: removed from the map')
            continue
        else:
            did = []
            if mark.get('polygon'):
                shapes[key] = {**shapes[key], 'polygon': points(mark['polygon'])}
                f['touched'] = True
                did.append(f'outline redrawn ({len(mark["polygon"])} corners)')
            if mark.get('name'):
                rooms.set(key, 'name', tidy(mark['name']))
                did.append(f'named "{tidy(mark["name"])}"')
            if mark.get('category'):
                if mark['category'] in TYPES:
                    rooms.set(key, 'type', mark['category'])
                    did.append(f'type {mark["category"]}')
                else:
                    did.append(f'type "{mark["category"]}" NOT KNOWN, left as it was')
            if 'occupants' in mark:
                rooms.set(key, 'occupants', mark['occupants'] or None)
                did.append(f'occupants: {", ".join(mark["occupants"]) or "none"}')
            log.append(f'{where}: ' + ', '.join(did))
        # what is left of the mark is for directions; a note alone went with the correction it explained
        rest = {k: v for k, v in mark.items() if k not in MAP_FIELDS}
        if mark.get('added'):
            rest['id'] = f'{fid}-{str(key).lower()}'
        if any(k not in ('id', 'kind', 'floorId', 'note') for k in rest):
            keep.append(rest)

    if not dry_run:
        for fid, f in floors.items():
            if f['touched']:
                with open(mapdata.shapes_path(fid), 'w', encoding='utf-8') as out:
                    out.write(mapdata.shapes_text(fid, f['shapes']))
            f['rooms'].save()
    return keep, log


def markup_text(marks):
    """data/markup.json: one mark per line."""
    return '{ "marks": [\n' + ',\n'.join('  ' + json.dumps(m, ensure_ascii=False) for m in marks) + '\n] }\n'


def main(argv):
    args = [a for a in argv if not a.startswith('--')]
    dry_run = '--dry-run' in argv
    if len(args) != 1:
        print(__doc__)
        return 2
    marks = json.load(open(args[0], encoding='utf-8'))['marks']
    keep, log = apply(marks, dry_run)
    print('\n'.join(log) or 'No corrections to rooms in this markup.')
    print(f'{len(keep)} of {len(marks)} marks stay markup (doors, entrances, facts for directions)' + (' (dry run: nothing written)' if dry_run else f': written to {os.path.relpath(OUT)}'))
    if not dry_run:
        with open(OUT, 'w', encoding='utf-8') as f:
            f.write(markup_text(keep))
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
