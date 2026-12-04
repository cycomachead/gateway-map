"""The map's data files (`data/*.yaml`) for the Python tools.

The site is built from YAML that people edit by hand (see `data/README.md`):

    data/building.yaml              floors, frame, wings, departments, streets
    data/rooms/floor-<label>.yaml   what each room is: name, type, icon, occupants ...
    data/shapes/floor-<label>.yaml  where it is: outline, room polygons, doors, desks

Every script that reads or changes those files goes through this module, so the scripts
themselves only have to work out *what the source says* (a directory page, a PDF, a trace).

Two rules keep a script from undoing what a person did:

1. A script changes only the lines it means to change. `RoomsFile` edits the text in place
   (comments, blank lines and the order of rooms stay as they are) and then parses the result
   again to make sure it says exactly what was intended.
2. A script remembers what its source said last time, in `tools/notes/<source>.json`, and
   only passes on what *changed* in the source since then. A name the directory still lists
   but somebody removed from a room stays removed; a shape somebody redrew stays redrawn.
   The notes are the scripts' own memory: nothing in the site reads them.

Requires `ruamel.yaml` (`pip install ruamel.yaml`).
"""
import hashlib
import json
import math
import os
import re
import unicodedata

from ruamel.yaml import YAML

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))
DATA = os.path.join(ROOT, 'data')
NOTES = os.path.join(HERE, 'notes')

# The fields of a room, in the order the files list them (as in src/data/compile.ts).
FIELDS = ['name', 'type', 'icon', 'label', 'caption', 'wing', 'department', 'occupants', 'tags', 'capacity', 'description']
FLOW_LISTS = {'tags'}  # written on one line, [a, b]; other lists get a line per entry
ROOM_NUMBER = re.compile(r'^[A-Z]?\d+[A-Z]?$')  # a number printed on the plans: 4123, B1040C


# ---------------------------------------------------------------------------
# Reading
# ---------------------------------------------------------------------------
def _load(path, positions=False):
    yaml = YAML(typ='rt' if positions else 'safe', pure=True)
    with open(path, encoding='utf-8') as f:
        return yaml.load(f)


def _read(path):
    with open(path, encoding='utf-8') as f:
        return f.read()


def _plain(v):
    """ruamel's containers and scalars as plain dicts, lists and values (keys as text)."""
    if isinstance(v, dict):
        return {str(k): _plain(x) for k, x in v.items()}
    if isinstance(v, (list, tuple)):
        return [_plain(x) for x in v]
    if isinstance(v, bool) or v is None:
        return v
    if isinstance(v, int):
        return int(v)
    if isinstance(v, float):
        return float(v)
    return str(v)


def floors(data=DATA):
    """[(floor id, label)] bottom floor first, from building.yaml."""
    return [(str(f['id']), str(f['label'])) for f in _load(os.path.join(data, 'building.yaml'))['floors']]


def floor_label(fid, data=DATA):
    for i, label in floors(data):
        if i == str(fid):
            return label
    raise SystemExit(f'floor {fid!r} is not in {os.path.join(data, "building.yaml")}')


def floor_title(fid, data=DATA):
    label = floor_label(fid, data)
    return 'Lower Level' if label.upper() == 'LL' else f'Floor {label}'


def rooms_path(fid, data=DATA):
    return os.path.join(data, 'rooms', f'floor-{floor_label(fid, data).lower()}.yaml')


def shapes_path(fid, data=DATA):
    return os.path.join(data, 'shapes', f'floor-{floor_label(fid, data).lower()}.yaml')


def read_frame(data=DATA):
    """(x0, y0, width, height): the sheet point at the frame's origin and the frame's size."""
    frame = _load(os.path.join(data, 'building.yaml')).get('frame')
    if not frame or 'origin' not in frame:
        raise SystemExit(f'{data}/building.yaml has no frame with an origin; trace every floor to define one')
    return float(frame['origin'][0]), float(frame['origin'][1]), float(frame['width']), float(frame['height'])


def read_origin(data=DATA):
    return read_frame(data)[:2]


def write_frame(x0, y0, width, height, data=DATA):
    """Replace the `frame:` line of building.yaml (the rest of the file is left as it is)."""
    path = os.path.join(data, 'building.yaml')
    line = f'frame: {{ width: {width:.0f}, height: {height:.0f}, origin: [{x0:.0f}, {y0:.0f}] }}'
    lines = _read(path).split('\n') if os.path.exists(path) else []
    at = [i for i, l in enumerate(lines) if re.match(r'frame\s*:', l)]
    if not at:
        raise SystemExit(f'{path} has no "frame:" line to update')
    end = at[0] + 1
    while end < len(lines) and lines[end].startswith((' ', '\t')) and lines[end].strip():
        end += 1  # a frame written over several lines
    lines[at[0]:end] = [line]
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))


def read_shapes(fid, data=DATA):
    """A floor's shapes: {'outline', 'islands', 'rooms': {key: {'polygon'[, 'holes', 'arrow']}},
    'doors', 'pois', 'desks', 'swings'} in frame coordinates, or None when the floor has no shapes file."""
    path = shapes_path(fid, data)
    if not os.path.exists(path):
        return None
    raw = _plain(_load(path) or {})
    rooms = {k: ({'polygon': v} if isinstance(v, list) else v) for k, v in (raw.get('rooms') or {}).items()}
    return {'outline': raw.get('outline') or [], 'islands': raw.get('islands') or [], 'rooms': rooms,
            'doors': raw.get('doors') or [], 'pois': raw.get('pois') or [], 'desks': raw.get('desks') or [],
            'swings': raw.get('swings') or []}


def read_room_info(fid, data=DATA):
    """{key: {field: value}} as written in the floor's rooms file ({} when there is none)."""
    path = rooms_path(fid, data)
    if not os.path.exists(path):
        return {}
    return {k: (v or {}) for k, v in _plain(_load(path) or {}).items()}


def display_name(key, info):
    """The name the site shows: "Office 4123", "Northeast Stair", or "Room" when nobody named it."""
    name = info.get('name')
    if ROOM_NUMBER.match(key):
        return f'{name or "Room"} {key}'
    return name or 'Room'


def read_rooms(fid, data=DATA):
    """Every drawn room of a floor, shape and description joined:
    [{'id', 'category', 'name', 'tags', 'polygon', 'holes', 'info'}] in frame coordinates."""
    shapes = read_shapes(fid, data) or {'rooms': {}}
    info = read_room_info(fid, data)
    out = []
    for key, shape in shapes['rooms'].items():
        room = info.get(key, {})
        out.append({'id': key, 'category': room.get('type'), 'name': display_name(key, room), 'tags': room.get('tags') or [],
                    'polygon': shape['polygon'], 'holes': shape.get('holes') or [], 'info': room})
    return out


FLATTEN_SAG = 0.5  # how far a flattened arc may stand from the arc itself (as in geometry.ts)


def flatten(poly, max_angle=math.pi / 12):
    """Polygon vertices with every bulged edge replaced by points along its arc (the same
    construction as src/map/geometry.ts: positive bulge bows to the right of travel, y down;
    pieces of at most `max_angle` that bow at most FLATTEN_SAG from their chords, so a
    facade's long shallow arc is not cut down to its chord)."""
    out = []
    n = len(poly)
    for i in range(n):
        p, q = poly[i], poly[(i + 1) % n]
        ax, ay, bx, by = p[0], p[1], q[0], q[1]
        bulge = p[2] if len(p) > 2 else 0
        out.append((ax, ay))
        if not bulge:
            continue
        dx, dy = bx - ax, by - ay
        chord = math.hypot(dx, dy)
        if chord < 1e-9:
            continue
        theta = 4 * math.atan(abs(bulge))
        r = chord / (2 * math.sin(theta / 2))
        sagitta = abs(bulge) * chord / 2
        sign = 1 if bulge > 0 else -1
        nx, ny = (-dy / chord) * sign, (dx / chord) * sign
        mx, my = (ax + bx) / 2, (ay + by) / 2
        cx, cy = mx - nx * (r - sagitta), my - ny * (r - sagitta)
        a0 = math.atan2(ay - cy, ax - cx)
        a_mid = math.atan2(my + ny * sagitta - cy, mx + nx * sagitta - cx)
        d = a_mid - a0
        while d <= -math.pi:
            d += 2 * math.pi
        while d > math.pi:
            d -= 2 * math.pi
        sweep = math.copysign(theta, d) if d else theta
        by_sag = abs(sweep) / (2 * math.acos(1 - FLATTEN_SAG / r)) if r > FLATTEN_SAG else 1
        steps = max(1, math.ceil(abs(sweep) / max_angle), math.ceil(by_sag - 1e-9))
        for k in range(1, steps):
            ang = a0 + sweep * k / steps
            out.append((cx + r * math.cos(ang), cy + r * math.sin(ang)))
    return out


# ---------------------------------------------------------------------------
# Writing YAML text
# ---------------------------------------------------------------------------
_RESOLVES = re.compile(r'^(true|false|null|yes|no|on|off|~|[-+]?(\d[\d_]*)?\.?\d*([eE][-+]?\d+)?|0x[0-9a-fA-F]+|0o[0-7]+|[-+]?\.(inf|nan))$', re.I)


def scalar(v, flow=False):
    """A value as YAML: bare when that is safe, else in double quotes."""
    if isinstance(v, bool):
        return 'true' if v else 'false'
    if isinstance(v, (int, float)):
        return repr(v)
    s = str(v)
    plain = (s != '' and s == s.strip() and not re.search(r'[\n\t\\]', s) and not re.match(r'[-?:,\[\]{}#&*!|>\'"%@`]', s)
             and not re.search(r': |:$| #', s) and not _RESOLVES.match(s) and not (flow and re.search(r'[,\[\]{}]', s)))
    return s if plain else json.dumps(s, ensure_ascii=False)


def fmt_key(key):
    return key if re.fullmatch(r'[A-Za-z0-9-]+', key) else json.dumps(key, ensure_ascii=False)


def fmt_point(p):
    bulge = round(p[2], 4) if len(p) > 2 and p[2] else 0  # an arc too flat to write is a straight edge
    return f'[{p[0]:.1f}, {p[1]:.1f}, {bulge:.4f}]' if bulge else f'[{p[0]:.1f}, {p[1]:.1f}]'


def fmt_poly(poly):
    return '[' + ', '.join(fmt_point(p) for p in poly) + ']'


def fmt_shape(shape):
    """A room's shape on one line: the polygon alone, or { polygon, holes, arrow } when it has them."""
    holes, arrow = shape.get('holes') or [], shape.get('arrow') or []
    if not holes and not arrow:
        return fmt_poly(shape['polygon'])
    parts = [f'polygon: {fmt_poly(shape["polygon"])}']
    if holes:
        parts.append(f'holes: [{", ".join(fmt_poly(h) for h in holes)}]')
    if arrow:
        parts.append(f'arrow: {fmt_poly(arrow)}')
    return '{ ' + ', '.join(parts) + ' }'


def fmt_door(d):
    parts = [f'a: {fmt_point(d["a"][:2])}', f'b: {fmt_point(d["b"][:2])}', f'open: {fmt_point(d["open"][:2])}']
    if d.get('leaves', 1) == 2:
        parts.append('leaves: 2')
    if d.get('shown'):
        parts.append('shown: true')
    if d.get('name'):
        parts.append(f'name: {scalar(d["name"], flow=True)}')
    return '{ ' + ', '.join(parts) + ' }'


def fmt_poi(p):
    parts = [f'id: {fmt_key(str(p["id"]))}', f'name: {scalar(p["name"], flow=True)}', f'kind: {p["kind"]}', f'at: {fmt_point(p["at"][:2])}']
    if p.get('description'):
        parts.append(f'description: {scalar(p["description"], flow=True)}')
    return '{ ' + ', '.join(parts) + ' }'


def natural(key):
    """Sort key that puts 1110A after 1110 and before 1120."""
    return [int(t) if t.isdigit() else t for t in re.split(r'(\d+)', key)]


def room_order(keys):
    """Numbered rooms first, by room number; the rest in the order given."""
    keys = list(keys)
    return sorted((k for k in keys if ROOM_NUMBER.match(k)), key=natural) + [k for k in keys if not ROOM_NUMBER.match(k)]


# ---------------------------------------------------------------------------
# Notes: what each script's source said last time
# ---------------------------------------------------------------------------
def read_notes(name, notes=NOTES):
    path = os.path.join(notes, f'{name}.json')
    if not os.path.exists(path):
        return {}
    with open(path, encoding='utf-8') as f:
        return json.load(f)


def write_notes(name, value, notes=NOTES):
    os.makedirs(notes, exist_ok=True)
    with open(os.path.join(notes, f'{name}.json'), 'w', encoding='utf-8') as f:
        json.dump(value, f, indent=1, ensure_ascii=False, sort_keys=True)
        f.write('\n')


# ---------------------------------------------------------------------------
# Shapes
# ---------------------------------------------------------------------------
SHAPE_SECTIONS = {  # section -> how one of its values is written
    'outline': fmt_poly,
    'islands': lambda v: '[' + ', '.join(fmt_poly(p) for p in v) + ']',
    'doors': lambda v: '[' + ', '.join(fmt_door(d) for d in v) + ']',
    'pois': lambda v: '[' + ', '.join(fmt_poi(p) for p in v) + ']',
    'desks': lambda v: '[' + ', '.join(fmt_poly(p) for p in v) + ']',
    'swings': lambda v: '[' + ', '.join(fmt_poly(p) for p in v) + ']',
}
TRACE_NOTES = 'traced-shapes'


def fingerprint(text):
    return hashlib.sha1(text.encode('utf-8')).hexdigest()[:12]


def shape_fingerprints(shapes):
    """{'outline': ..., 'rooms': {key: ...}, ...}: a short hash of every part of a floor's shapes."""
    out = {name: fingerprint(fmt(shapes.get(name) or [])) for name, fmt in SHAPE_SECTIONS.items()}
    out['rooms'] = {key: fingerprint(fmt_shape(shape)) for key, shape in shapes['rooms'].items()}
    return out


def shapes_text(fid, shapes, data=DATA):
    """The shapes file of a floor: one line per shape."""
    lines = [
        f'# {floor_title(fid, data)}: where everything is. One line per shape, as lists of [x, y] points in the',
        '# shared floor frame (see ../building.yaml); a third number on a point bends the edge that',
        '# starts there into an arc. What the rooms are is in ../rooms/, under the same keys.',
        '#',
        '# Written by tools/trace_cad/emit.py from the CAD plans. A shape edited here by hand is',
        '# kept when the plans are traced again; comments in this file are not. See data/README.md.',
        f'outline: {fmt_poly(shapes["outline"])}',
    ]
    if shapes.get('islands'):
        lines += ['islands:'] + [f'  - {fmt_poly(p)}' for p in shapes['islands']]
    lines += ['rooms:'] + [f'  {fmt_key(k)}: {fmt_shape(v)}' for k, v in shapes['rooms'].items()]
    if shapes.get('doors'):
        lines += ['doors:'] + [f'  - {fmt_door(d)}' for d in shapes['doors']]
    if shapes.get('pois'):
        lines += ['pois:'] + [f'  - {fmt_poi(p)}' for p in shapes['pois']]
    if shapes.get('desks'):
        lines += ['desks:'] + [f'  - {fmt_poly(p)}' for p in shapes['desks']]
    if shapes.get('swings'):
        lines += ['swings:'] + [f'  - {fmt_poly(p)}' for p in shapes['swings']]
    return '\n'.join(lines) + '\n'


def write_shapes(fid, traced, data=DATA, notes=NOTES, overwrite_edited=False):
    """Write a floor's freshly traced shapes, keeping what was edited by hand.

    The notes hold a fingerprint of every shape as the tracer last produced it. A shape in the
    file that no longer matches its fingerprint was changed by a person (or added by one) and
    is kept; one that still matches is replaced by the new trace, or dropped when the trace no
    longer has it. `notes=None` writes the trace as it is and keeps no notes (a scratch
    directory); `overwrite_edited` takes the trace everywhere.

    Returns {'kept': [...], 'dropped': [...]}: what was kept as edited, and room keys removed.
    """
    have = read_shapes(fid, data)
    record = (read_notes(TRACE_NOTES, notes).get(str(fid)) or {}) if notes else {}
    before = shape_fingerprints(have) if have else {'rooms': {}}
    keep = have is not None and notes is not None and not overwrite_edited
    out = {'rooms': {}}
    kept, dropped = [], []
    for name in SHAPE_SECTIONS:
        edited = keep and bool(have.get(name)) and before[name] != record.get(name)
        out[name] = have[name] if edited else traced.get(name) or []
        if edited:
            kept.append(name)
    order = room_order(traced['rooms'])
    for key in order:
        edited = keep and key in have['rooms'] and before['rooms'][key] != (record.get('rooms') or {}).get(key)
        out['rooms'][key] = have['rooms'][key] if edited else traced['rooms'][key]
        if edited:
            kept.append(key)
    for key, shape in (have['rooms'].items() if have else []):
        if key in out['rooms']:
            continue
        if keep and before['rooms'][key] != (record.get('rooms') or {}).get(key):
            out['rooms'][key] = shape  # drawn by hand: not the tracer's to remove
            kept.append(key)
        else:
            dropped.append(key)
    os.makedirs(os.path.dirname(shapes_path(fid, data)), exist_ok=True)
    with open(shapes_path(fid, data), 'w', encoding='utf-8') as f:
        f.write(shapes_text(fid, out, data))
    if notes:
        all_notes = read_notes(TRACE_NOTES, notes)
        all_notes[str(fid)] = shape_fingerprints(traced)
        write_notes(TRACE_NOTES, all_notes, notes)
    return {'kept': kept, 'dropped': dropped}


# ---------------------------------------------------------------------------
# Rooms files: edited in place
# ---------------------------------------------------------------------------
def _is_blank(line):
    return not line.strip()


def _is_comment(line):
    return line.lstrip().startswith('#')


class RoomsFile:
    """A floor's rooms file, changed without disturbing what the script does not touch.

        rooms = RoomsFile(path)
        rooms.data['4123']['occupants']            # as written, plain values
        rooms.set('4123', 'occupants', ['A', 'B']) # None removes the field
        rooms.add('room-12', {'type': 'service'})
        rooms.remove('room-7')
        rooms.save()                               # False when nothing changed

    `save` works on the text: it replaces the lines of the fields that changed, adds and
    removes whole room blocks, and leaves every other line (comments included) exactly as it
    was. It then parses the result and refuses to write unless it says what was asked for.
    """

    def __init__(self, path):
        self.path = path
        self.text = _read(path) if os.path.exists(path) else ''
        self.doc = (_load(path, positions=True) if self.text.strip() else None) or {}
        self.data = {k: (v or {}) for k, v in _plain(self.doc).items()}
        self.want = json.loads(json.dumps(self.data))

    def __contains__(self, key):
        return key in self.want

    def keys(self):
        return list(self.want)

    def get(self, key, field, default=None):
        return self.want.get(key, {}).get(field, default)

    def set(self, key, field, value):
        if value is None or value == []:
            self.want[key].pop(field, None)
        else:
            self.want[key][field] = value

    def add(self, key, fields):
        if key in self.want:
            raise KeyError(f'{key} is already in {self.path}')
        self.want[key] = {f: fields[f] for f in FIELDS if fields.get(f) not in (None, [])}

    def remove(self, key):
        del self.want[key]

    # -- where things are in the text -------------------------------------
    def _blocks(self, lines):
        """{key: (first line, line after the last line of the room's own text)}."""
        starts = [(self.doc.lc.data[k][0], str(k)) for k in self.doc]
        out = {}
        for i, (start, key) in enumerate(starts):
            end = starts[i + 1][0] if i + 1 < len(starts) else len(lines)
            while end - 1 > start and (_is_blank(lines[end - 1]) or _is_comment(lines[end - 1])):
                end -= 1  # the gap and the comments before the next room are not this room's
            out[key] = (start, end)
        return out

    def _node(self, key):
        for k in self.doc:
            if str(k) == key:
                return self.doc[k]
        return None

    def _field_extents(self, key, block, lines):
        """{field: (first line, line after its last line)} for a room written as a block."""
        node = self._node(key)
        if not hasattr(node, 'lc') or any(node.lc.data[f][0] <= block[0] for f in node):
            return None  # empty, or written on its key's line ({ type: office }): rewritten whole
        starts = sorted((node.lc.data[f][0], str(f)) for f in node)
        out = {}
        for i, (start, field) in enumerate(starts):
            end = starts[i + 1][0] if i + 1 < len(starts) else block[1]
            while end - 1 > start and (_is_blank(lines[end - 1]) or _is_comment(lines[end - 1])):
                end -= 1
            out[field] = (start, end)
        return out

    # -- writing ----------------------------------------------------------
    @staticmethod
    def _field_lines(field, value, indent='  ', item_prefix=None, flow=None):
        if isinstance(value, list):
            if flow if flow is not None else field in FLOW_LISTS:
                return [f'{indent}{field}: [{", ".join(scalar(v, flow=True) for v in value)}]']
            prefix = item_prefix or f'{indent}  - '
            return [f'{indent}{field}:'] + [f'{prefix}{scalar(v)}' for v in value]
        return [f'{indent}{field}: {scalar(value)}']

    @classmethod
    def _room_lines(cls, key, fields):
        ordered = [f for f in FIELDS if f in fields] + [f for f in fields if f not in FIELDS]
        return [f'{fmt_key(key)}:'] + [line for f in ordered for line in cls._field_lines(f, fields[f])]

    def _change_room(self, key, block, lines):
        """Splices [(start, end, new lines, rank)] that turn a room's text into what is wanted
        (the rank orders what is inserted at one line: more names for a list before a new field)."""
        old, new = self.data[key], self.want[key]
        extents = self._field_extents(key, block, lines)
        if extents is None or not new:
            comment = re.search(r'\s+#.*$', lines[block[0]])
            room = self._room_lines(key, new) if new else [f'{fmt_key(key)}: {{}}']
            return [(block[0], block[1], [room[0] + (comment.group(0) if comment else '')] + room[1:], 0)]
        node = self._node(key)
        indent = re.match(r'\s*', lines[min(s for s, _ in extents.values())]).group(0)
        splices = []
        for field in old:
            if field not in new:
                splices.append((*extents[field], [], 0))
        for field, value in new.items():
            if field in old and old[field] == value:
                continue
            if field not in old:
                # after the nearest field that comes before it in the usual order, else first
                before = [f for f in FIELDS[:FIELDS.index(field)] if f in extents] if field in FIELDS else list(extents)
                at = extents[before[-1]][1] if before else block[0] + 1
                splices.append((at, at, self._field_lines(field, value, indent), 1 + (FIELDS.index(field) if field in FIELDS else len(FIELDS))))
                continue
            start, end = extents[field]
            seq = node[field] if hasattr(node[field], 'lc') and isinstance(old[field], list) else None
            block_list = seq is not None and not seq.fa.flow_style() and len(seq) > 0
            if block_list and isinstance(value, list):
                # entries removed and entries added at the end: touch only those lines, so a
                # comment beside a name that stays is kept
                stay = [v for v in old[field] if v in value]
                if value[:len(stay)] == stay and len(set(old[field])) == len(old[field]):
                    rows = [seq.lc.data[i][0] for i in range(len(seq))] + [end]
                    prefix = lines[rows[0]][:seq.lc.data[0][1]]
                    for i, v in enumerate(old[field]):
                        if v not in value:
                            splices.append((rows[i], rows[i + 1], [], 0))
                    if value[len(stay):]:
                        splices.append((end, end, [f'{prefix}{scalar(v)}' for v in value[len(stay):]], 0))
                    continue
            flow = seq.fa.flow_style() if seq is not None and isinstance(value, list) else None
            splices.append((start, end, self._field_lines(field, value, indent, flow=flow), 0))
        return splices

    def save(self, dry_run=False):
        """Write the changes; returns whether there were any."""
        if self.want == self.data:
            return False
        lines = self.text.split('\n')
        if lines and lines[-1] == '':
            lines.pop()
        blocks = self._blocks(lines) if self.data else {}
        spaced = sum(1 for s, _ in blocks.values() if s > 0 and _is_blank(lines[s - 1])) * 2 >= len(blocks)
        splices = []
        for key in self.data:
            start, end = blocks[key]
            if key not in self.want:
                while start > 0 and _is_comment(lines[start - 1]):
                    start -= 1  # a comment standing directly on the room goes with it
                if end < len(lines) and _is_blank(lines[end]) and (start == 0 or _is_blank(lines[start - 1])):
                    end += 1  # one blank line goes too, so the gap does not double
                elif end == len(lines) and start > 0 and _is_blank(lines[start - 1]):
                    start -= 1
                splices.append((start, end, [], 0))
            elif self.want[key] != self.data[key]:
                splices += self._change_room(key, blocks[key], lines)
        # New rooms: a numbered one goes after the room it follows in number order; one with a
        # name but no number after the last room that has a name or a number (so ahead of the
        # rooms nobody has named, at the end of the file); an unnamed one last.
        kept = [k for k in self.data if k in self.want]
        numbered = sorted((k for k in kept if ROOM_NUMBER.match(k)), key=natural)
        known = [k for k in kept if ROOM_NUMBER.match(k) or self.want[k].get('name')]
        gap = [''] if spaced else []
        for key in room_order(k for k in self.want if k not in self.data):
            room = self._room_lines(key, self.want[key])
            smaller = [k for k in numbered if natural(k) < natural(key)] if ROOM_NUMBER.match(key) else []
            if smaller or (kept and not (ROOM_NUMBER.match(key) and numbered)):
                last = known[-1] if known and self.want[key].get('name') else kept[-1]
                at = blocks[smaller[-1] if smaller else last][1]
                splices.append((at, at, gap + room, 100))
            elif kept:  # in front of the first numbered room, above a comment standing on it
                at = blocks[numbered[0]][0]
                while at > 0 and _is_comment(lines[at - 1]):
                    at -= 1
                splices.append((at, at, room + gap, 100))
            else:  # the file has no rooms yet
                splices.append((len(lines), len(lines), (gap if lines and not _is_blank(lines[-1]) else []) + room, 100))
        # What is inserted at one line goes in as one piece, in rank order (new rooms keep the
        # order they were given in); then splices are applied from the bottom up, so the line
        # numbers above stay true.
        merged, inserts = [], {}
        for start, end, new, rank in splices:
            if start == end:
                inserts.setdefault(start, []).append((rank, len(inserts.get(start, [])), new))
            else:
                merged.append((start, end, new))
        for at, parts in inserts.items():
            merged.append((at, at, [line for _, _, new in sorted(parts) for line in new]))
        for start, end, new in sorted(merged, key=lambda m: (m[0], m[1]), reverse=True):
            lines[start:end] = new
        text = '\n'.join(lines) + '\n'
        # make sure the text says what was asked for before anything is written
        check = YAML(typ='safe', pure=True).load(text) or {}
        got = {k: (v or {}) for k, v in _plain(check).items()}
        if got != self.want:
            wrong = sorted(k for k in set(got) | set(self.want) if got.get(k) != self.want.get(k))
            raise RuntimeError(f'{self.path}: the edit did not come out as intended for {", ".join(wrong[:8])}; nothing was written')
        if not dry_run:
            os.makedirs(os.path.dirname(self.path), exist_ok=True)
            with open(self.path, 'w', encoding='utf-8') as f:
                f.write(text)
        return True


def rooms_header(fid, data=DATA):
    label = floor_label(fid, data).lower()
    return '\n'.join([
        f'# {floor_title(fid, data)}: what each room is and who sits in it.',
        '#',
        '# One entry per room, under its room number (or the id the tracing scripts gave a room',
        '# that has no number). Fields: name, type, icon, label, caption, wing, department,',
        '# occupants, tags, capacity, description. Only `type` is required; data/README.md',
        f"# explains each. The rooms' shapes are in ../shapes/floor-{label}.yaml under the same keys.",
        '# Check your edits with `npm run data:check`.',
        '',
    ])


def open_rooms(fid, data=DATA):
    """The floor's RoomsFile, started with its header when the floor is new."""
    path = rooms_path(fid, data)
    if not os.path.exists(path):
        os.makedirs(os.path.dirname(path), exist_ok=True)
        with open(path, 'w', encoding='utf-8') as f:
            f.write(rooms_header(fid, data))
    return RoomsFile(path)


def add_traced_rooms(fid, proposals, data=DATA):
    """Give every newly traced room an entry, and tidy up after rooms that are gone.

    `proposals` is {key: fields} for every room the trace drew. A room that already has an
    entry is left alone, whatever the trace would call it: once a room exists, its entry is
    the people's. A room whose shape is gone loses its entry only when nobody has put anything
    in it (an unnamed room with just a type); any other is reported, since the site will not
    build until its entry is removed or its shape drawn.

    Returns {'added': [...], 'removed': [...], 'orphans': [...]}.
    """
    rooms = open_rooms(fid, data)
    drawn = set((read_shapes(fid, data) or {'rooms': {}})['rooms'])
    report = {'added': [], 'removed': [], 'orphans': []}
    for key in rooms.keys():
        if key in drawn:
            continue
        if set(rooms.want[key]) <= {'type'} and not ROOM_NUMBER.match(key):
            rooms.remove(key)
            report['removed'].append(key)
        else:
            report['orphans'].append(key)
    for key, fields in proposals.items():
        if key not in rooms and key in drawn:
            rooms.add(key, fields)
            report['added'].append(key)
    rooms.save()
    return report


# ---------------------------------------------------------------------------
# People: the same name written two ways
# ---------------------------------------------------------------------------
def name_key(name):
    """"Krste Asanović" and "krste asanovic" compare equal: letters only, accents stripped, lower case."""
    return re.sub(r'[^a-z]', '', unicodedata.normalize('NFKD', name), flags=re.I).lower()


def _almost_same(a, b):
    """Within one typo (a letter added, dropped or changed) of each other."""
    if a == b:
        return True
    if abs(len(a) - len(b)) > 1:
        return False
    i = 0
    while i < len(a) and i < len(b) and a[i] == b[i]:
        i += 1
    tail_a = a[i + 1 if len(a) > len(b) else i:]
    tail_b = b[i + 1 if len(b) > len(a) else i:]
    return tail_a[1:] == tail_b[1:] if len(a) == len(b) else tail_a == tail_b


def same_person(a, b):
    """The same person written twice: equal but for case, accents and punctuation, a one-letter
    typo, the same surname with the same first initial ("Venkat" for "Venkatesan"), or the same
    first name with surnames that agree for six letters ("Parameswararan" for "Parameswaran")."""
    if _almost_same(name_key(a), name_key(b)):
        return True
    wa, wb = a.split(), b.split()
    if len(wa) < 2 or len(wb) < 2:
        return False
    first_a, last_a, first_b, last_b = name_key(wa[0]), name_key(wa[-1]), name_key(wb[0]), name_key(wb[-1])
    if last_a == last_b and first_a[:1] == first_b[:1]:
        return True
    return first_a == first_b and len(last_a) >= 6 and last_a[:6] == last_b[:6]


# ---------------------------------------------------------------------------
# Passing on what changed in a source
# ---------------------------------------------------------------------------
def all_rooms(data=DATA):
    """{floor id: RoomsFile} for every floor that has a rooms file."""
    return {fid: RoomsFile(rooms_path(fid, data)) for fid, _ in floors(data) if os.path.exists(rooms_path(fid, data))}


def sync_occupants(source, said, prefer_spelling=False, data=DATA, notes=NOTES, dry_run=False):
    """Pass on what changed in a source of occupants since its last import.

    `said` is {room number: [names]} as the source gives it now; the notes hold what it gave
    last time. Only the difference is applied to the rooms files:

    - a name the source has added goes into the room, unless that person is already there;
    - a name the source has dropped is taken out, if it is still there;
    - a name the source spells differently now is respelled, if it is still spelled the old way.

    Everything else is left as it is: a name the source still lists but someone removed stays
    removed, and names typed in by hand are never touched. With `prefer_spelling`, a person the
    source adds who is already there under another import's spelling takes this source's.

    Returns the lines of a report; the notes are updated unless `dry_run`.
    """
    last = (read_notes(source, notes).get('occupants') or {})
    others = {}  # room -> names other imports put there (their spelling may be replaced)
    for name in sorted(os.listdir(notes)) if os.path.isdir(notes) else []:
        if name.endswith('.json') and name[:-5] != source:
            for room, names in (read_notes(name[:-5], notes).get('occupants') or {}).items():
                others.setdefault(room, []).extend(names)
    files = all_rooms(data)
    where = {key.upper(): (rooms, key) for rooms in files.values() for key in rooms.keys()}
    report, unplaced, by_hand = [], [], []
    for room in sorted(set(last) | set(said), key=natural):
        before, now = last.get(room, []), said.get(room, [])
        if room.upper() not in where:
            if now:
                unplaced.append(room)
            continue
        rooms, key = where[room.upper()]
        current = list(rooms.get(key, 'occupants', []))
        people = list(current)
        for old in before:
            again = next((n for n in now if same_person(old, n)), None)
            held = old if old in people else None
            if again is None:  # the source no longer lists them here
                held = held or next((p for p in people if same_person(p, old)), None)
                if held:
                    people.remove(held)
            elif again != old and held:  # the source respelled them
                people[people.index(held)] = again
        for new in now:
            if any(same_person(new, old) for old in before):
                if not any(same_person(new, p) for p in people):
                    by_hand.append(f'{room}: {new} (removed by hand)')
                continue
            there = next((p for p in people if same_person(p, new)), None)
            if there is None:
                people.append(new)
            elif prefer_spelling and there != new and there in others.get(room, []):
                people[people.index(there)] = new
        if people != current:
            rooms.set(key, 'occupants', people)
            gone = [p for p in current if p not in people]
            came = [p for p in people if p not in current]
            report.append(f'  {room}: ' + '; '.join(filter(None, [f'+ {", ".join(came)}' if came else '', f'- {", ".join(gone)}' if gone else ''])))
    changed = [rooms.save(dry_run) for rooms in files.values()]
    if not dry_run:
        all_notes = read_notes(source, notes)
        all_notes['occupants'] = {room: names for room, names in said.items() if names}
        write_notes(source, all_notes, notes)
    out = [f'{len(report)} room(s) changed' + (' (dry run, nothing written)' if dry_run and any(changed) else '') + (':' if report else '')] + report
    if by_hand:
        out += [f'{len(by_hand)} name(s) the source lists were left off, as edited by hand:'] + [f'  {l}' for l in by_hand]
    if unplaced:
        out += [f'rooms the source names that are not on the map: {", ".join(unplaced)}']
    return out


def sync_values(source, field, said, data=DATA, notes=NOTES, dry_run=False, note_key=None):
    """Pass on what changed in a source of one value per room (its department).

    `said` is {floor id: {room key: value}}. A room's field is set to the source's new value
    only while it still holds the source's last one (or nothing, if the source gave nothing
    before); a value someone changed by hand since is left alone and reported.
    """
    note_key = note_key or field
    last = read_notes(source, notes).get(note_key) or {}
    files = all_rooms(data)
    report, by_hand, unplaced = [], [], []
    for fid in sorted(set(last) | set(said)):
        rooms = files.get(fid)
        for key in sorted(set(last.get(fid, {})) | set(said.get(fid, {})), key=natural):
            before, now = last.get(fid, {}).get(key), said.get(fid, {}).get(key)
            if rooms is None or key not in rooms:
                if now is not None:
                    unplaced.append(f'{fid}/{key}')
                continue
            current = rooms.get(key, field)
            if now == before:
                if current != now:
                    by_hand.append(f'{floor_title(fid, data)} {key}: {current or "none"} (the source says {now})')
                continue
            if current == before:
                rooms.set(key, field, now)
                report.append(f'  {floor_title(fid, data)} {key}: {before or "none"} -> {now or "none"}')
            elif current != now:
                by_hand.append(f'{floor_title(fid, data)} {key}: {current or "none"} (the source now says {now or "none"}, was {before or "none"})')
    changed = [rooms.save(dry_run) for rooms in files.values()]
    if not dry_run:
        all_notes = read_notes(source, notes)
        all_notes[note_key] = {fid: rooms for fid, rooms in said.items() if rooms}
        write_notes(source, all_notes, notes)
    out = [f'{field}: {len(report)} room(s) changed' + (' (dry run, nothing written)' if dry_run and any(changed) else '') + (':' if report else '')] + report
    if by_hand:
        out += [f'{len(by_hand)} room(s) left as edited by hand:'] + [f'  {l}' for l in by_hand]
    if unplaced:
        out += [f'rooms the source names that are not on the map: {", ".join(unplaced)}']
    return out


def sync_tag(source, tag, said, data=DATA, notes=NOTES, dry_run=False):
    """Pass on which rooms a source marks with a tag (`reservable`): {floor id: [room keys]}.
    A room gains the tag when the source starts marking it and loses it when the source stops;
    a tag someone added or removed by hand is left alone."""
    last = read_notes(source, notes).get(tag) or {}
    files = all_rooms(data)
    report = []
    for fid in sorted(set(last) | set(said)):
        rooms = files.get(fid)
        before, now = set(last.get(fid, [])), set(said.get(fid, []))
        for key in sorted(before ^ now, key=natural):
            if rooms is None or key not in rooms:
                continue
            tags = list(rooms.get(key, 'tags', []))
            if key in now and tag not in tags:
                rooms.set(key, 'tags', tags + [tag])
                report.append(f'  {floor_title(fid, data)} {key}: + {tag}')
            elif key not in now and tag in tags:
                rooms.set(key, 'tags', [t for t in tags if t != tag])
                report.append(f'  {floor_title(fid, data)} {key}: - {tag}')
    for rooms in files.values():
        rooms.save(dry_run)
    if not dry_run:
        all_notes = read_notes(source, notes)
        all_notes[tag] = {fid: sorted(keys, key=natural) for fid, keys in said.items() if keys}
        write_notes(source, all_notes, notes)
    return [f'{tag}: {len(report)} room(s) changed' + (':' if report else '')] + report


def add_departments(names, data=DATA):
    """Add departments the building does not list yet to `departments:` in building.yaml (a
    room's department must be one of them), as entries with nothing under them: the full
    name and the website are for a person to fill in. Returns the names added."""
    path = os.path.join(data, 'building.yaml')
    doc = _load(path, positions=True)
    listed = doc.get('departments')
    have = [str(d) for d in (listed or {})]
    new = [n for n in dict.fromkeys(names) if n not in have]
    if not new:
        return []
    if not hasattr(listed, 'keys') or not len(listed) or listed.fa.flow_style():
        raise SystemExit(f'{path}: add these to "departments:" by hand: {", ".join(new)}')
    lines = _read(path).split('\n')
    # the block runs to the next top-level key; the gap and comments before that key are not its own
    tops = sorted(doc.lc.data[k][0] for k in doc)
    start = doc.lc.data['departments'][0]
    end = next((line for line in tops if line > start), len(lines))
    while end - 1 > start and (_is_blank(lines[end - 1]) or _is_comment(lines[end - 1])):
        end -= 1
    indent = ' ' * listed.lc.data[next(iter(listed))][1]
    lines[end:end] = [f'{indent}{scalar(n)}:' for n in new]
    with open(path, 'w', encoding='utf-8') as f:
        f.write('\n'.join(lines))
    return new
