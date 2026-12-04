/**
 * `data/*.yaml` → the building the site draws.
 *
 * The map's content is kept as YAML that people edit (see `data/README.md`):
 *
 *   building.yaml              floors, the frame they are drawn in, wings, departments, streets
 *   rooms/floor-<label>.yaml   what each room is: name, type, icon, occupants, department ...
 *   shapes/floor-<label>.yaml  where it is: the outline, each room's polygon, doors, desks
 *
 * `compileBuilding` checks all of it (every problem carries its file and line, so a typo in
 * a room's type stops the build with a message that says where) and joins the two halves of
 * each room by its key, the room number. It runs at build time only (the Vite plugin in
 * `tools/site-data/` bundles the result, so the browser makes no request for data) and has
 * no file access of its own: it is handed the files' text.
 */
import { isMap, isScalar, isSeq, LineCounter, parseDocument } from 'yaml';
import type { Document, Node, Scalar } from 'yaml';
import { POI_KINDS, SPACE_CATEGORIES, SPACE_ICONS } from './types.ts';
import type { BuildingData, Department, DoorData, FloorData, PoiData, PoiKind, SpaceCategory, SpaceData, SpaceIcon, StreetData, XY } from './types.ts';

export interface Problem {
  /** Path of the file inside the data directory, e.g. `rooms/floor-4.yaml`. */
  file: string;
  line?: number;
  message: string;
}

export interface Compiled {
  /** Null when there are problems. */
  data: BuildingData | null;
  problems: Problem[];
}

/** What a room in `rooms/floor-*.yaml` may say about itself, in the order the files list them. */
export const ROOM_FIELDS = ['name', 'type', 'icon', 'label', 'caption', 'wing', 'department', 'occupants', 'tags', 'capacity', 'description'] as const;

/** A room number as printed on the plans: `4123`, `B1040C`. Any other key is an id a script (or a person) made up. */
const ROOM_NUMBER = /^[A-Z]?\d+[A-Z]?$/;
const ROOM_KEY = /^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/;

export const roomsFile = (label: string) => `rooms/floor-${label.toLowerCase()}.yaml`;
export const shapesFile = (label: string) => `shapes/floor-${label.toLowerCase()}.yaml`;

// ---- Reading YAML with line numbers ---------------------------------------------------

interface Source {
  path: string;
  doc: Document.Parsed;
  /** Report a problem at a node (or at the top of the file). */
  err(at: unknown, message: string): void;
}

interface Entry {
  key: string;
  at: Node;
  value: Node | null;
}

type Sources = Record<string, string | undefined>;

function open(path: string, sources: Sources, problems: Problem[]): Source | null {
  const text = sources[path];
  if (text === undefined) {
    problems.push({ file: path, message: 'the file is missing' });
    return null;
  }
  const lines = new LineCounter();
  // a key written twice is reported below, by name, along with everything else in the file
  const doc = parseDocument(text, { lineCounter: lines, uniqueKeys: false });
  if (doc.errors.length) {
    for (const e of doc.errors) {
      const message = e.message.split('\n')[0].replace(/ at line \d+, column \d+:?$/, '');
      problems.push({ file: path, line: e.linePos?.[0].line, message: `not valid YAML: ${message}` });
    }
    return null;
  }
  const lineOf = (at: unknown): number | undefined => {
    const range = (at as Node | null)?.range;
    return range ? lines.linePos(range[0]).line : undefined;
  };
  return { path, doc, err: (at, message) => problems.push({ file: path, line: lineOf(at), message }) };
}

/** The `key: value` lines of a mapping, keys as written (a room number stays text, zeros and all). */
function entries(src: Source, node: unknown, what: string, twice = (key: string) => `${what}: "${key}" is listed twice`): Entry[] | undefined {
  if (node === null || node === undefined) return [];
  if (!isMap(node)) {
    src.err(node, `${what} must be "key: value" lines`);
    return undefined;
  }
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const pair of node.items) {
    const k = pair.key as Scalar;
    if (!isScalar(k) || k.value === null || typeof k.value === 'object') {
      src.err(k ?? node, `${what}: a key must be plain text`);
      continue;
    }
    const key = typeof k.value === 'string' ? k.value : (k.source ?? String(k.value));
    if (seen.has(key)) {
      src.err(k, twice(key));
      continue; // the first one stands
    }
    seen.add(key);
    out.push({ key, at: k, value: (pair.value as Node | null) ?? null });
  }
  return out;
}

/** The fields of a mapping, complaining about any that are not in `known`. */
function fields<K extends string>(src: Source, node: unknown, what: string, known: readonly K[]): Partial<Record<K, Entry>> | undefined {
  const list = entries(src, node, what);
  if (!list) return undefined;
  const out: Partial<Record<K, Entry>> = {};
  for (const e of list) {
    if ((known as readonly string[]).includes(e.key)) out[e.key as K] = e;
    else src.err(e.at, `${what}: unknown field "${e.key}"${hint(e.key, known)}. Fields are: ${known.join(', ')}`);
  }
  return out;
}

function text(src: Source, e: Entry | undefined, what: string): string | undefined {
  if (!e) return undefined;
  const v = isScalar(e.value) ? e.value.value : undefined;
  if (typeof v === 'string' && v.trim()) return v;
  const shown = isScalar(e.value) && v !== null && v !== undefined && v !== '' ? ` (put quotes around ${String(e.value.source ?? v)})` : '';
  src.err(e.value ?? e.at, `${what} must be text${shown}`);
  return undefined;
}

function number(src: Source, e: Entry | undefined, what: string): number | undefined {
  if (!e) return undefined;
  const v = isScalar(e.value) ? e.value.value : undefined;
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  src.err(e.value ?? e.at, `${what} must be a number`);
  return undefined;
}

/** A field that must be there: the entry, or a stand-in at `at` that reads as missing. */
const need = (e: Entry | undefined, at: unknown): Entry => e ?? { key: '', at: at as Node, value: null };

/** A list of texts; one text alone counts as a list of one. */
function textList(src: Source, e: Entry | undefined, what: string): string[] | undefined {
  if (!e) return undefined;
  if (isScalar(e.value) && typeof e.value.value === 'string') return [e.value.value];
  if (!isSeq(e.value)) {
    src.err(e.value ?? e.at, `${what} must be a list`);
    return undefined;
  }
  const out: string[] = [];
  for (const item of e.value.items) {
    const v = isScalar(item) ? item.value : undefined;
    if (typeof v !== 'string' || !v.trim()) src.err(item ?? e.at, `${what}: every entry must be text`);
    else if (out.includes(v)) src.err(item, `${what}: "${v}" is listed twice`);
    else out.push(v);
  }
  return out;
}

function choice<T extends string>(src: Source, e: Entry | undefined, what: string, allowed: readonly T[]): T | undefined {
  if (!e) return undefined;
  const v = isScalar(e.value) ? e.value.value : undefined;
  const shown = typeof v === 'string' || typeof v === 'number' ? String(v) : undefined;
  if (shown !== undefined && (allowed as readonly string[]).includes(shown)) return shown as T;
  src.err(e.value ?? e.at, `${what} ${shown === undefined ? 'is missing or not text' : `"${shown}" is not known`}${shown ? hint(shown, allowed) : ''}. Use one of: ${allowed.join(', ')}`);
  return undefined;
}

/** ` (did you mean "office"?)` when a word is a slip away from an allowed one. */
function hint(word: string, allowed: readonly string[]): string {
  const w = word.toLowerCase();
  let best: string | undefined;
  let bestDistance = Math.max(2, Math.floor(w.length / 3)) + 1;
  for (const a of allowed) {
    const d = editDistance(w, a.toLowerCase());
    if (d < bestDistance) [best, bestDistance] = [a, d];
  }
  return best ? ` (did you mean "${best}"?)` : '';
}

function editDistance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++) {
      next[j] = Math.min(row[j] + 1, next[j - 1] + 1, row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    row = next;
  }
  return row[b.length];
}

// ---- Shapes ---------------------------------------------------------------------------

const isXY = (v: unknown): v is XY =>
  Array.isArray(v) && (v.length === 2 || v.length === 3) && v.every((n) => typeof n === 'number' && Number.isFinite(n));

/** Two points with arcs can close a shape (a circle); otherwise it takes three. */
const closes = (pts: XY[]) => pts.length >= 3 || (pts.length === 2 && pts.some((p) => p[2]));

function plain(src: Source, node: Node | null | undefined): unknown {
  return node ? node.toJS(src.doc) : undefined;
}

function point(src: Source, e: Entry | undefined, what: string): XY | undefined {
  const v = plain(src, e?.value);
  if (isXY(v) && v.length === 2) return v;
  src.err(e?.value ?? e?.at, `${what} must be a point, [x, y]`);
  return undefined;
}

/** A list of [x, y] points (a third value is the bulge of the edge that starts there). */
function points(src: Source, node: Node | null | undefined, at: unknown, what: string, closed = true): XY[] | undefined {
  const v = plain(src, node);
  if (!Array.isArray(v) || !v.every(isXY)) {
    src.err(node ?? at, `${what} must be a list of [x, y] points`);
    return undefined;
  }
  if (closed ? !closes(v) : v.length < 2) {
    src.err(node ?? at, `${what} needs ${closed ? 'at least 3 points (or 2 joined by arcs)' : 'at least 2 points'}`);
    return undefined;
  }
  return v;
}

function shapes(src: Source, e: Entry | undefined, what: string): XY[][] | undefined {
  if (!e || e.value === null) return undefined;
  if (!isSeq(e.value)) {
    src.err(e.value, `${what} must be a list of shapes`);
    return undefined;
  }
  const out: XY[][] = [];
  e.value.items.forEach((item, i) => {
    const p = points(src, item as Node, e.at, `${what} ${i + 1}`);
    if (p) out.push(p);
  });
  return out;
}

interface RoomShape {
  at: Node;
  polygon: XY[];
  holes?: XY[][];
  arrow?: XY[];
}

interface FloorShapes {
  outline: XY[];
  islands: XY[][];
  desks: XY[][];
  doors: DoorData[];
  swings: [XY, XY, XY][];
  pois: Omit<PoiData, 'floorId'>[];
  rooms: Map<string, RoomShape>;
}

function readShapes(src: Source): FloorShapes | undefined {
  const top = fields(src, src.doc.contents, 'the shapes file', ['outline', 'islands', 'rooms', 'doors', 'desks', 'pois', 'swings'] as const);
  if (!top) return undefined;
  const outline = top.outline ? points(src, top.outline.value, top.outline.at, 'the floor outline') : undefined;
  if (!top.outline) src.err(null, 'the floor has no outline');

  const rooms = new Map<string, RoomShape>();
  for (const e of entries(src, top.rooms?.value, 'rooms', (key) => `the shape of room ${key} is given twice`) ?? []) {
    const what = `the shape of room ${e.key}`;
    if (isMap(e.value)) {
      const f = fields(src, e.value, what, ['polygon', 'holes', 'arrow'] as const);
      if (!f) continue;
      if (!f.polygon) src.err(e.at, `${what} has no polygon`);
      const polygon = f.polygon && points(src, f.polygon.value, f.polygon.at, what);
      const holes = shapes(src, f.holes, `${what}: hole`);
      const arrow = f.arrow && points(src, f.arrow.value, f.arrow.at, `${what}: the arrow`, false);
      if (polygon) rooms.set(e.key, { at: e.at, polygon, ...(holes?.length ? { holes } : {}), ...(arrow ? { arrow } : {}) });
    } else {
      const polygon = points(src, e.value, e.at, what);
      if (polygon) rooms.set(e.key, { at: e.at, polygon });
    }
  }

  const doors: DoorData[] = [];
  if (top.doors?.value && !isSeq(top.doors.value)) src.err(top.doors.value, 'doors must be a list');
  for (const item of isSeq(top.doors?.value) ? top.doors.value.items : []) {
    const f = fields(src, item, 'a door', ['a', 'b', 'open', 'leaves', 'shown', 'name'] as const);
    if (!f) continue;
    const a = point(src, need(f.a, item), 'a door: a');
    const b = point(src, need(f.b, item), 'a door: b');
    const o = point(src, need(f.open, item), 'a door: open');
    const leaves = f.leaves ? number(src, f.leaves, 'a door: leaves') : 1;
    if (leaves !== undefined && leaves !== 1 && leaves !== 2) src.err(f.leaves!.value, 'a door has 1 or 2 leaves');
    const shown = f.shown ? plain(src, f.shown.value) : false;
    if (typeof shown !== 'boolean') src.err(f.shown!.value, 'a door: shown must be true or false');
    const name = text(src, f.name, "a door's name");
    if (a && b && o) doors.push({ a, b, open: o, leaves: leaves === 2 ? 2 : 1, ...(shown === true ? { shown: true } : {}), ...(name ? { name } : {}) });
  }

  const pois: Omit<PoiData, 'floorId'>[] = [];
  const poiIds = new Set<string>();
  if (top.pois?.value && !isSeq(top.pois.value)) src.err(top.pois.value, 'pois must be a list');
  for (const item of isSeq(top.pois?.value) ? top.pois.value.items : []) {
    const f = fields(src, item, 'a point of interest', ['id', 'name', 'kind', 'at', 'description'] as const);
    if (!f) continue;
    const id = idText(src, f.id, item as Node, "a point of interest's id");
    const name = text(src, need(f.name, item), `the name of point of interest ${id ?? ''}`);
    const kind = choice<PoiKind>(src, need(f.kind, item), `point of interest ${id ?? ''}: kind`, POI_KINDS);
    const at = point(src, need(f.at, item), `point of interest ${id ?? ''}: at`);
    const description = text(src, f.description, `point of interest ${id ?? ''}: description`);
    if (id && poiIds.has(id)) src.err(f.id!.value, `point of interest "${id}" is listed twice`);
    if (id) poiIds.add(id);
    if (id && name && kind && at) pois.push({ id, name, kind, at, ...(description ? { description } : {}) });
  }

  // Every door swing the plans draw: hinge, strike, where the leaf stands open.
  const swings: [XY, XY, XY][] = [];
  for (const s of shapes(src, top.swings, 'door swing') ?? []) {
    if (s.length === 3) swings.push([s[0], s[1], s[2]]);
    else src.err(top.swings!.value, 'a door swing is three points: the hinge, the strike, and where the leaf stands open');
  }

  if (!outline) return undefined;
  return { swings, outline, islands: shapes(src, top.islands, 'island') ?? [], desks: shapes(src, top.desks, 'desk') ?? [], doors, pois, rooms };
}

/** An id: text or a number, kept as written. */
function idText(src: Source, e: Entry | undefined, at: Node, what: string): string | undefined {
  const v = isScalar(e?.value) ? e.value.value : undefined;
  if (typeof v === 'string' && v.trim()) return v;
  if (typeof v === 'number') return (e!.value as Scalar).source ?? String(v);
  src.err(e?.value ?? e?.at ?? at, `${what} is missing`);
  return undefined;
}

// ---- The building ---------------------------------------------------------------------

interface Settings {
  name: string;
  defaultFloorId: string;
  frame: { width: number; height: number };
  floors: { id: string; label: string; level: number; at: Node }[];
  /** Wing name → the hundreds digits of its room numbers. */
  wings: Map<string, string[]>;
  /** Short name → full name and website, in the order listed. */
  departments: Map<string, Department>;
  streets: StreetData[];
}

/** `https://…` or `http://…`, so a link on the site can only ever be a web address. */
function webAddress(src: Source, e: Entry | undefined, what: string): string | undefined {
  const value = text(src, e, what);
  if (value === undefined) return undefined;
  let ok = false;
  try {
    ok = /^https?:$/.test(new URL(value).protocol) && !/\s/.test(value);
  } catch {
    ok = false;
  }
  if (!ok) src.err(e!.value, `${what} must be a web address starting with https:// (or http://)`);
  return ok ? value : undefined;
}

function readSettings(src: Source): Settings | undefined {
  const top = fields(src, src.doc.contents, 'building.yaml', ['name', 'default_floor', 'frame', 'floors', 'wings', 'departments', 'streets'] as const);
  if (!top) return undefined;
  const missing = (key: string) => src.err(null, `"${key}" is missing`);
  const name = top.name ? text(src, top.name, 'name') : (missing('name'), undefined);

  const frameFields = top.frame ? fields(src, top.frame.value, 'frame', ['width', 'height', 'origin'] as const) : (missing('frame'), undefined);
  const width = frameFields && number(src, need(frameFields.width, top.frame!.at), 'frame: width');
  const height = frameFields && number(src, need(frameFields.height, top.frame!.at), 'frame: height');
  if (frameFields?.origin) point(src, frameFields.origin, 'frame: origin'); // used by the tracing tools only

  const floors: Settings['floors'] = [];
  if (!top.floors) missing('floors');
  else if (!isSeq(top.floors.value) || !top.floors.value.items.length) src.err(top.floors.value ?? top.floors.at, 'floors must be a list, bottom floor first');
  else {
    top.floors.value.items.forEach((item, level) => {
      const f = fields(src, item, 'a floor', ['id', 'label'] as const);
      if (!f) return;
      const id = idText(src, f.id, item as Node, "a floor's id");
      const label = idText(src, f.label, item as Node, "a floor's label");
      if (id && !/^[a-z0-9]+$/.test(id)) src.err(f.id!.value, `floor id "${id}" must be lower-case letters and digits (it is part of the page address)`);
      if (id && floors.some((o) => o.id === id)) src.err(f.id!.value, `floor "${id}" is listed twice`);
      if (label && floors.some((o) => o.label.toLowerCase() === label.toLowerCase())) src.err(f.label!.value, `floor label "${label}" is used twice`);
      if (id && label) floors.push({ id, label, level, at: item as Node });
    });
  }

  const defaultFloorId = top.default_floor ? idText(src, top.default_floor, top.default_floor.at, 'default_floor') : floors[0]?.id;
  if (defaultFloorId && floors.length && !floors.some((f) => f.id === defaultFloorId)) {
    src.err(top.default_floor?.value, `default_floor "${defaultFloorId}" is not one of the floors (${floors.map((f) => f.id).join(', ')})`);
  }

  const wings = new Map<string, string[]>();
  for (const e of entries(src, top.wings?.value, 'wings') ?? []) {
    const digits = plain(src, e.value);
    if (!Array.isArray(digits) || !digits.every((d) => typeof d === 'number' && Number.isInteger(d) && d >= 0 && d <= 9)) {
      src.err(e.value ?? e.at, `wings: ${e.key} must list the hundreds digits of its room numbers, e.g. [1, 2]`);
      continue;
    }
    wings.set(e.key, digits.map(String));
  }

  const streets: StreetData[] = [];
  if (top.streets?.value && !isSeq(top.streets.value)) src.err(top.streets.value, 'streets must be a list');
  for (const item of isSeq(top.streets?.value) ? top.streets.value.items : []) {
    const f = fields(src, item, 'a street', ['id', 'name', 'width', 'path'] as const);
    if (!f) continue;
    const id = idText(src, f.id, item as Node, "a street's id");
    const streetName = text(src, need(f.name, item), `street ${id ?? ''}: name`);
    const streetWidth = number(src, need(f.width, item), `street ${id ?? ''}: width`);
    const path = points(src, f.path?.value, item, `street ${id ?? ''}: path`, false);
    if (id && streetName && streetWidth && path) streets.push({ id, name: streetName, path, width: streetWidth });
  }

  const departments = new Map<string, Department>();
  if (isSeq(top.departments?.value)) {
    src.err(top.departments.value, 'departments must be entries of their own, "EECS:" with "name:" and "url:" under it, not a list');
  } else {
    for (const e of entries(src, top.departments?.value, 'departments', (key) => `department "${key}" is listed twice`) ?? []) {
      // a department may stand alone ("Vacant:"), with nothing known about it but its short name
      const f = e.value === null || (isScalar(e.value) && e.value.value === null) ? {} : fields(src, e.value, `department ${e.key}`, ['name', 'url'] as const);
      if (!f) continue;
      const fullName = text(src, f.name, `department ${e.key}: name`);
      const url = webAddress(src, f.url, `department ${e.key}: url`);
      departments.set(e.key, { ...(fullName ? { name: fullName } : {}), ...(url ? { url } : {}) });
    }
  }
  if (!name || !width || !height || !floors.length || !defaultFloorId) return undefined;
  return { name, defaultFloorId, frame: { width, height }, floors, wings, departments, streets };
}

function wingOf(roomNumber: string | undefined, wings: Settings['wings']): string | undefined {
  // Lower Level rooms (B1040) are below both wings; the wings start at Floor 1.
  if (!roomNumber || !/^\d/.test(roomNumber)) return undefined;
  const digits = roomNumber.replace(/\D/g, '');
  if (digits.length < 4) return undefined;
  for (const [wing, hundreds] of wings) if (hundreds.includes(digits[1])) return wing;
  return undefined;
}

/** The floor's rooms joined with their shapes, and every key in the file (lower case) whether or not its room was sound. */
function readRooms(src: Source, floorId: string, shapes: FloorShapes | undefined, settings: Settings): { spaces: SpaceData[]; keys: Set<string> } {
  const spaces: SpaceData[] = [];
  const seen = new Set<string>();
  const wingNames = [...settings.wings.keys()];
  for (const room of entries(src, src.doc.contents, 'the rooms file', (key) => `room ${key} is listed twice`) ?? []) {
    const what = `room ${room.key}`;
    if (!ROOM_KEY.test(room.key)) {
      src.err(room.at, `"${room.key}" cannot be a room's key: use the room number, or letters, digits and dashes (west-stair)`);
      continue;
    }
    const id = `${floorId}-${room.key.toLowerCase()}`;
    if (seen.has(room.key.toLowerCase())) {
      src.err(room.at, `${what} is listed twice (the keys differ only in capitals)`);
      continue;
    }
    seen.add(room.key.toLowerCase());
    const f = fields(src, room.value, what, ROOM_FIELDS);
    if (!f) continue;

    const roomNumber = ROOM_NUMBER.test(room.key) ? room.key : undefined;
    const name = text(src, f.name, `${what}: name`);
    if (!f.type) src.err(room.at, `${what} has no type. Use one of: ${SPACE_CATEGORIES.join(', ')}`);
    const category = choice<SpaceCategory>(src, f.type, `${what}: type`, SPACE_CATEGORIES);
    const icon = choice<SpaceIcon>(src, f.icon, `${what}: icon`, SPACE_ICONS);
    const wing = f.wing ? choice(src, f.wing, `${what}: wing`, wingNames) : wingOf(roomNumber, settings.wings);
    const department = f.department ? choice(src, f.department, `${what}: department`, [...settings.departments.keys()]) : undefined;
    const occupants = textList(src, f.occupants, `${what}: occupants`);
    const tags = textList(src, f.tags, `${what}: tags`) ?? [];
    const description = text(src, f.description, `${what}: description`);
    const capacity = number(src, f.capacity, `${what}: capacity`);
    if (capacity !== undefined && (!Number.isInteger(capacity) || capacity < 1)) src.err(f.capacity!.value, `${what}: capacity must be a whole number of people`);

    // The text on the map: `label` if given (it may be empty), else the room number, else the name.
    const labelValue = f.label && isScalar(f.label.value) ? f.label.value.value : undefined;
    if (f.label && typeof labelValue !== 'string') src.err(f.label.value ?? f.label.at, `${what}: label must be text (put quotes around it; "" hides it)`);
    const label = typeof labelValue === 'string' ? labelValue : undefined;

    // `caption: true` draws the room's name under its number; text draws that instead.
    const captionValue = f.caption && isScalar(f.caption.value) ? f.caption.value.value : undefined;
    let caption: string | undefined;
    if (captionValue === true) {
      if (name) caption = name;
      else src.err(f.caption!.value, `${what}: "caption: true" shows the room's name, but the room has none`);
    } else if (typeof captionValue === 'string' && captionValue.trim()) caption = captionValue;
    else if (f.caption && captionValue !== false) src.err(f.caption.value ?? f.caption.at, `${what}: caption must be true (show the name) or text`);

    const shape = shapes?.rooms.get(room.key);
    if (shapes && !shape) {
      src.err(room.at, `${what} has no shape in ${shapesFileOf(src.path)} (delete the room here, or draw it there)`);
    }
    if (!category || !shape) continue;

    // A room nobody has named or numbered yet: drawn, but kept out of the lists.
    const anonymous = !name && !roomNumber;
    spaces.push({
      id,
      name: anonymous ? 'Room' : [name ?? 'Room', roomNumber].filter(Boolean).join(' '),
      label: label ?? (anonymous ? '' : (roomNumber ?? name)),
      ...(icon ? { icon } : {}),
      ...(caption ? { caption } : {}),
      floorId,
      category,
      ...(wing ? { wing } : {}),
      polygon: shape.polygon,
      ...(shape.holes ? { holes: shape.holes } : {}),
      ...(shape.arrow ? { arrow: shape.arrow } : {}),
      tags: [...(wing ? [wing.toLowerCase()] : []), ...(roomNumber ? [roomNumber] : []), ...tags, ...(anonymous ? ['unnumbered'] : [])],
      ...(description ? { description } : {}),
      ...(capacity ? { capacity } : {}),
      ...(occupants?.length ? { occupants } : {}),
      ...(department ? { department } : {}),
    });
  }
  return { spaces, keys: seen };
}

const shapesFileOf = (roomsPath: string) => roomsPath.replace(/^rooms\//, 'shapes/');

/**
 * Check and join the data files. `sources` maps each file's path inside the data directory
 * (`building.yaml`, `rooms/floor-1.yaml` ...) to its text.
 */
export function compileBuilding(sources: Sources): Compiled {
  const problems: Problem[] = [];
  const failed = (): Compiled => ({ data: null, problems });

  const settingsSrc = open('building.yaml', sources, problems);
  const settings = settingsSrc && readSettings(settingsSrc);
  if (!settings) return failed();

  const floors: FloorData[] = [];
  const spaces: SpaceData[] = [];
  const pois: PoiData[] = [];
  const expected = new Set(['building.yaml']);
  for (const floor of settings.floors) {
    const shapesPath = shapesFile(floor.label);
    const roomsPath = roomsFile(floor.label);
    expected.add(shapesPath).add(roomsPath);
    const shapesSrc = open(shapesPath, sources, problems);
    const shapes = shapesSrc ? readShapes(shapesSrc) : undefined;
    const roomsSrc = open(roomsPath, sources, problems);
    const rooms = roomsSrc ? readRooms(roomsSrc, floor.id, shapes, settings) : undefined;
    if (shapesSrc && shapes && rooms) {
      for (const [key, shape] of shapes.rooms) {
        if (!rooms.keys.has(key.toLowerCase())) {
          shapesSrc.err(shape.at, `room ${key} is drawn here but is not in ${roomsPath} (add it there with at least a type, or delete this shape)`);
        }
      }
    }
    if (shapes) {
      floors.push({
        id: floor.id,
        label: floor.label,
        level: floor.level,
        outline: shapes.outline,
        ...(shapes.islands.length ? { islands: shapes.islands } : {}),
        ...(shapes.desks.length ? { desks: shapes.desks } : {}),
        ...(shapes.doors.length ? { doors: shapes.doors } : {}),
        ...(shapes.swings.length ? { swings: shapes.swings } : {}),
      });
      pois.push(...shapes.pois.map((p) => ({ ...p, id: `${floor.id}-${p.id}`, floorId: floor.id })));
    }
    if (rooms) spaces.push(...rooms.spaces);
  }
  for (const path of Object.keys(sources)) {
    if (/^(rooms|shapes)\/.*\.ya?ml$/.test(path) && !expected.has(path)) {
      problems.push({ file: path, message: `no floor in building.yaml uses this file (floors are: ${settings.floors.map((f) => f.label).join(', ')})` });
    }
  }
  if (problems.length) {
    problems.sort((a, b) => a.file.localeCompare(b.file) || (a.line ?? 0) - (b.line ?? 0));
    return failed();
  }
  return {
    data: {
      name: settings.name,
      defaultFloorId: settings.defaultFloorId,
      frame: settings.frame,
      floors,
      spaces,
      pois,
      streets: settings.streets,
      departments: Object.fromEntries(settings.departments),
    },
    problems,
  };
}

/** `rooms/floor-4.yaml:120  room 4161: type "ofice" is not known ...`, one problem per line. */
export function formatProblems(problems: Problem[], dir = 'data'): string {
  return problems.map((p) => `${dir}/${p.file}${p.line ? `:${p.line}` : ''}  ${p.message}`).join('\n');
}
