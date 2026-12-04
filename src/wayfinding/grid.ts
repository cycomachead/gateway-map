import type { Building, Floor, Point, Space } from '../data/types';
import { flatten, labelPoint } from '../map/geometry';
import { markup, swingId, type Mark, type SpaceMark } from '../markup/store';
import { entrances } from './places';

/**
 * The walkable raster of one floor, built from the map data alone.
 *
 * Every floor is cut into square cells in the shared frame. A cell is free when it lies inside
 * the building and is not a wall, a void (the atrium above Floor 1, the skylight) or a desk.
 * Walls are the outlines of the enclosed rooms; the plan's door swings cut the doorways through
 * them. A room the plan draws no swing for (a focus room, an elevator) gets one doorway guessed
 * on the side that faces the corridor, and is listed in `guessed` so it can be checked.
 *
 * The markup (`src/markup/store.ts`) is laid over all of it: doors and walls added by hand,
 * doors that are not doors, rooms that are holes or open floor, and what needs a key card.
 */
/** Whether a space is an elevator car's shaft (the rooms data names them `…-elevator-N`). */
export const isElevator = (space: Space): boolean =>
  space.category === 'circulation' && (!!space.tags?.includes('elevator') || /(^|-)elevator(-\d+)?$/.test(space.id) || /\belevator\b/i.test(space.name));

export const CELL = 4;
/** Frame units per metre as drawn: the sheets are at 1/16" = 1' (4.5 pt per foot). */
const DRAWN_UNITS_PER_METRE = 14.76;

/**
 * Frame units per metre: the drawn scale, corrected by the lengths measured in the building
 * and marked on the map (the average of plan length over real length), when there are any.
 */
export function unitsPerMetre(): number {
  const ratios = markup.all().flatMap((m) => (m.kind === 'measure' && m.feet ? [Math.hypot(m.b.x - m.a.x, m.b.y - m.a.y) / (m.feet / 3.281)] : []));
  return ratios.length ? ratios.reduce((a, b) => a + b, 0) / ratios.length : DRAWN_UNITS_PER_METRE;
}

/** A length on the plan in feet, at the drawn scale (what a measured length is compared with). */
export const feetOnPlan = (a: Point, b: Point) => (Math.hypot(b.x - a.x, b.y - a.y) / DRAWN_UNITS_PER_METRE) * 3.281;

const WALL_HALF = 3; // a wall this thick has no diagonal leaks on the 8-connected grid
const DOOR_REACH = 11; // how far either side of a doorway the walls are cut (room walls sit a few units apart)

/** `owner` of a cell outside the building (walkable only on the entrance floor). */
export const OUTDOORS = -2;
/** Walking outside costs this much more than a corridor, so a route goes out only when it must. */
const OUTDOOR_COST = 1.5;
/** The floor whose entrances open onto the ground outside. */
const GROUND_FLOOR_ID = '1';

export interface GuessedDoor {
  spaceId: string;
  at: Point;
}

export interface FloorGrid {
  floor: Floor;
  cols: number;
  rows: number;
  /** 1 where a person can stand. */
  free: Uint8Array;
  /** Cost multiplier per cell: above 1 next to a wall, so routes keep to the middle of a corridor. */
  cost: Float32Array;
  /** Index into `spaces` of the room a cell belongs to, -1 in the corridors, `OUTDOORS` outside the building. */
  owner: Int16Array;
  /** The floor's spaces, in the order `owner` indexes them. */
  spaces: Space[];
  /** 1 on wall cells (for the debug overlay). */
  wall: Uint8Array;
  /** 1 where only a key card gets a person through (a carded door, the fare gates). */
  card: Uint8Array;
  /** 1 where there is a step or a stair to take: a step-free route keeps off these. */
  steps: Uint8Array;
  /** Where each of the plan's door swings was taken to be, by `swingId` (for the markup layer). */
  swingAt: Map<string, Point>;
  /** Doorways made up because the plan shows no swing for the room. */
  guessed: GuessedDoor[];
  /** Rooms no doorway could be found or guessed for; a route to one ends at its nearest wall. */
  sealed: Set<string>;
  /** The cells of the large connected free regions: the corridors and everything they reach. */
  main: Uint8Array;
}

const spaceMark = (space: Space): SpaceMark | undefined => {
  const m = markup.get(space.id);
  return m?.kind === 'space' ? m : undefined;
};

/** Spaces without walls: the open-plan areas, the Floor 1 atrium floor and the stairs in the atrium. */
export function isOpenSpace(space: Space): boolean {
  const mark = spaceMark(space);
  if (mark?.open) return true;
  const tags = space.tags ?? [];
  if (tags.includes('open plan')) return true;
  return space.category === 'circulation' && tags.includes('atrium');
}

/** Holes in the floor: the atrium seen from the floors above it, and the skylight. */
export function isVoid(space: Space): boolean {
  const mark = spaceMark(space);
  if (mark?.hole) return true;
  if (mark?.open) return false;
  const tags = space.tags ?? [];
  if (space.category !== 'circulation') return false;
  if (tags.includes('skylight')) return true;
  return tags.includes('open to below') && !tags.includes('stairs');
}

export const cellOf = (grid: { cols: number; rows: number }, p: Point): number => {
  const c = Math.min(grid.cols - 1, Math.max(0, Math.floor(p.x / CELL)));
  const r = Math.min(grid.rows - 1, Math.max(0, Math.floor(p.y / CELL)));
  return r * grid.cols + c;
};

export const cellCentre = (grid: { cols: number }, cell: number): Point => ({
  x: ((cell % grid.cols) + 0.5) * CELL,
  y: (Math.floor(cell / grid.cols) + 0.5) * CELL,
});

/** Calls `visit` for every cell whose centre lies inside the rings (even-odd, so holes cut out). */
function fill(rings: Point[][], cols: number, rows: number, visit: (cell: number) => void) {
  let minY = Infinity;
  let maxY = -Infinity;
  for (const ring of rings) for (const p of ring) {
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  const r0 = Math.max(0, Math.floor(minY / CELL));
  const r1 = Math.min(rows - 1, Math.ceil(maxY / CELL));
  const xs: number[] = [];
  for (let r = r0; r <= r1; r++) {
    const y = (r + 0.5) * CELL;
    xs.length = 0;
    for (const ring of rings) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[i];
        const b = ring[j];
        if (a.y > y !== b.y > y) xs.push(a.x + ((y - a.y) / (b.y - a.y)) * (b.x - a.x));
      }
    }
    xs.sort((p, q) => p - q);
    for (let k = 0; k + 1 < xs.length; k += 2) {
      const c0 = Math.max(0, Math.ceil(xs[k] / CELL - 0.5));
      const c1 = Math.min(cols - 1, Math.floor(xs[k + 1] / CELL - 0.5));
      for (let c = c0; c <= c1; c++) visit(r * cols + c);
    }
  }
}

/** Calls `visit` for every cell whose centre is within `half` of the segment a–b widened by `reach` across. */
function band(a: Point, b: Point, half: number, cols: number, rows: number, visit: (cell: number) => void) {
  const c0 = Math.max(0, Math.floor((Math.min(a.x, b.x) - half) / CELL));
  const c1 = Math.min(cols - 1, Math.floor((Math.max(a.x, b.x) + half) / CELL));
  const r0 = Math.max(0, Math.floor((Math.min(a.y, b.y) - half) / CELL));
  const r1 = Math.min(rows - 1, Math.floor((Math.max(a.y, b.y) + half) / CELL));
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy || 1;
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const px = (c + 0.5) * CELL - a.x;
      const py = (r + 0.5) * CELL - a.y;
      const t = Math.max(0, Math.min(1, (px * dx + py * dy) / len2));
      if (Math.hypot(px - t * dx, py - t * dy) <= half) visit(r * cols + c);
    }
  }
}

/** Cuts a doorway through the walls: the cells along a–b (ends trimmed) and `reach` to either side of it. */
function cutDoor(a: Point, b: Point, reach: number, cols: number, rows: number, wall: Uint8Array, flags: Uint8Array[] = []) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const trim = Math.min(3, len * 0.2);
  const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
  const halfAlong = len / 2 - trim;
  const box = Math.max(halfAlong, reach) + CELL;
  const c0 = Math.max(0, Math.floor((m.x - box) / CELL));
  const c1 = Math.min(cols - 1, Math.floor((m.x + box) / CELL));
  const r0 = Math.max(0, Math.floor((m.y - box) / CELL));
  const r1 = Math.min(rows - 1, Math.floor((m.y + box) / CELL));
  for (let r = r0; r <= r1; r++) {
    for (let c = c0; c <= c1; c++) {
      const px = (c + 0.5) * CELL - m.x;
      const py = (r + 0.5) * CELL - m.y;
      if (Math.abs(px * ux + py * uy) <= halfAlong && Math.abs(px * -uy + py * ux) <= reach && wall[r * cols + c]) {
        wall[r * cols + c] = 0;
        for (const f of flags) f[r * cols + c] = 1;
      }
    }
  }
}

const NEIGHBOURS: ReadonlyArray<readonly [number, number]> = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** A free region with this many corridor cells is somewhere to walk, not a pocket between two walls or a closed room. */
const REGION_MIN = 600;

/**
 * Marks the cells of every connected free region (4-connected) that holds a real stretch of
 * corridor or of the ground outside: the corridors and what they reach.
 */
function reachable(free: Uint8Array, owner: Int16Array, cols: number, rows: number): Uint8Array<ArrayBuffer> {
  const label = new Int32Array(free.length).fill(-1);
  const stack: number[] = [];
  const big: boolean[] = [];
  let next = 0;
  for (let start = 0; start < free.length; start++) {
    if (!free[start] || label[start] !== -1) continue;
    let size = 0;
    label[start] = next;
    stack.push(start);
    while (stack.length) {
      const cell = stack.pop()!;
      if (owner[cell] < 0) size++;
      const c = cell % cols;
      const r = (cell - c) / cols;
      if (c > 0 && free[cell - 1] && label[cell - 1] === -1) { label[cell - 1] = next; stack.push(cell - 1); }
      if (c < cols - 1 && free[cell + 1] && label[cell + 1] === -1) { label[cell + 1] = next; stack.push(cell + 1); }
      if (r > 0 && free[cell - cols] && label[cell - cols] === -1) { label[cell - cols] = next; stack.push(cell - cols); }
      if (r < rows - 1 && free[cell + cols] && label[cell + cols] === -1) { label[cell + cols] = next; stack.push(cell + cols); }
    }
    big[next] = size >= REGION_MIN;
    next++;
  }
  const out = new Uint8Array(free.length);
  for (let c = 0; c < free.length; c++) out[c] = label[c] >= 0 && big[label[c]] ? 1 : 0;
  return out;
}

function area(ring: Point[]): number {
  let a = 0;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) a += ring[j].x * ring[i].y - ring[i].x * ring[j].y;
  return Math.abs(a) / 2;
}

function inside(ring: Point[], p: Point): boolean {
  let hit = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const a = ring[i];
    const b = ring[j];
    if (a.y > p.y !== b.y > p.y && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) hit = !hit;
  }
  return hit;
}

export function buildGrid(building: Building, floor: Floor): FloorGrid {
  const cols = Math.ceil(floor.width / CELL);
  const rows = Math.ceil(floor.height / CELL);
  const n = cols * rows;
  const within = new Uint8Array(n);
  for (const ring of [floor.outline, ...(floor.islands ?? [])]) fill([flatten(ring)], cols, rows, (c) => (within[c] = 1));

  // Rooms: the largest first, so a room standing inside another (a suite's offices) owns its own cells.
  const spaces = building.spaces.filter((s) => s.floorId === floor.id);
  const flat = spaces.map((s) => ({ outer: flatten(s.polygon), holes: (s.holes ?? []).map((h) => flatten(h)) }));
  const order = spaces.map((_, i) => i).sort((a, b) => area(flat[b].outer) - area(flat[a].outer));
  const owner = new Int16Array(n).fill(-1);
  const blocked = new Uint8Array(n);
  const wall = new Uint8Array(n);
  const card = new Uint8Array(n);
  const steps = new Uint8Array(n);
  /** The grids a door, an entrance or a room marks its cells in, from what is ticked for it. */
  const flagged = (m: { card?: boolean; steps?: boolean } | undefined) => [...(m?.card ? [card] : []), ...(m?.steps ? [steps] : [])];
  const marks: Mark[] = markup.on(floor.id);
  const markOf = new Map(marks.map((m) => [m.id, m]));
  for (const i of order) {
    const { outer, holes } = flat[i];
    const solid = isVoid(spaces[i]);
    const carded = spaceMark(spaces[i])?.card ? 1 : 0;
    const stepped = spaceMark(spaces[i])?.steps ? 1 : 0;
    fill([outer, ...holes], cols, rows, (c) => {
      owner[c] = i;
      blocked[c] = solid ? 1 : 0;
      card[c] = carded;
      steps[c] = stepped;
    });
  }
  for (const i of order) {
    if (isOpenSpace(spaces[i]) || isVoid(spaces[i])) continue;
    for (const ring of [flat[i].outer, ...flat[i].holes]) {
      for (let k = 0; k < ring.length; k++) band(ring[k], ring[(k + 1) % ring.length], WALL_HALF, cols, rows, (c) => (wall[c] = 1));
    }
  }
  // The ground floor's entrances lead outside: the ground around the building is walkable, the
  // facade is a wall, and each entrance is a doorway through it. This is how a route reaches a
  // detached block. (A guess: the plans do not show paths, steps or planting outside.)
  const exits = entrances(building).filter((e) => e.floorId === floor.id && !e.closed);
  const outdoors = floor.id === GROUND_FLOOR_ID && exits.length > 0;
  if (outdoors) {
    for (const ring of [floor.outline, ...(floor.islands ?? [])]) {
      const pts = flatten(ring);
      for (let k = 0; k < pts.length; k++) band(pts[k], pts[(k + 1) % pts.length], WALL_HALF, cols, rows, (c) => (wall[c] = 1));
    }
    for (let c = 0; c < n; c++) {
      if (within[c]) continue;
      within[c] = 1;
      owner[c] = OUTDOORS;
    }
  }
  for (const desk of floor.desks ?? []) fill([flatten(desk)], cols, rows, (c) => (blocked[c] = 1));
  const free = new Uint8Array(n);
  const refresh = () => {
    for (let c = 0; c < n; c++) free[c] = within[c] && !wall[c] && !blocked[c] ? 1 : 0;
  };
  refresh();

  // A swing is a hinge and two arc ends: one end is the strike (hinge to strike is the doorway),
  // the other is where the leaf stands open. The plan does not say which is which, so take the
  // chord with a corridor on one side and a room on the other; the tracer's pick breaks a tie.
  const corridor = reachable(free, owner, cols, rows); // before any doorway is cut
  const sideOf = (p: Point): number => {
    const c = cellOf({ cols, rows }, p);
    if (corridor[c] && (owner[c] < 0 || isOpenSpace(spaces[owner[c]]))) return -1; // corridor or open floor
    return owner[c] >= 0 ? owner[c] : -3; // a room, or the gap between two rooms' walls
  };
  const doorwayScore = (a: Point, b: Point): number => {
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const nx = (-(b.y - a.y) / len) * 9;
    const ny = ((b.x - a.x) / len) * 9;
    const m = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const s1 = sideOf({ x: m.x + nx, y: m.y + ny });
    const s2 = sideOf({ x: m.x - nx, y: m.y - ny });
    if (s1 === -3 || s2 === -3 || s1 === s2) return 0;
    return s1 === -1 || s2 === -1 ? 3 : 2;
  };
  const swingAt = new Map<string, Point>();
  for (const door of floor.swings ?? []) {
    const leaf = doorwayScore(door.a, door.open) > doorwayScore(door.a, door.b);
    const b = leaf ? door.open : door.b;
    const id = swingId(floor.id, door.a, door.b);
    swingAt.set(id, { x: (door.a.x + b.x) / 2, y: (door.a.y + b.y) / 2 });
    const mark = markOf.get(id);
    if (mark?.kind === 'swing' && mark.removed) continue; // marked as not a door
    cutDoor(door.a, b, DOOR_REACH, cols, rows, wall, mark?.kind === 'swing' ? flagged(mark) : []);
  }
  for (const door of floor.doors ?? []) cutDoor(door.a, door.b, DOOR_REACH, cols, rows, wall);
  // Marked by hand: walls first, then doors, so a door placed on a marked wall opens it.
  for (const m of marks) if (m.kind === 'wall') band(m.a, m.b, WALL_HALF, cols, rows, (c) => (wall[c] = 1));
  for (const m of marks) {
    if (m.kind !== 'door') continue;
    band(m.at, m.at, 9, cols, rows, (c) => {
      if (!wall[c]) return;
      wall[c] = 0;
      for (const f of flagged(m)) f[c] = 1;
    });
  }
  refresh();

  // Rooms the corridors do not reach have no swing on the plan: guess a doorway on a side that
  // faces somewhere reachable, corridors first. A few passes, for rooms behind such rooms.
  const guessed: GuessedDoor[] = [];
  const sealed = new Set<string>();
  let main = new Uint8Array(n);
  for (let pass = 0; pass < 4; pass++) {
    main = reachable(free, owner, cols, rows);
    const reached = new Uint8Array(spaces.length);
    for (let c = 0; c < n; c++) if (main[c] && owner[c] >= 0) reached[owner[c]] = 1;
    sealed.clear();
    let cut = 0;
    spaces.forEach((space, i) => {
      if (reached[i] || isOpenSpace(space) || isVoid(space)) return;
      const ring = flat[i].outer;
      let best: { a: Point; b: Point; score: number } | null = null;
      for (let k = 0; k < ring.length; k++) {
        const a = ring[k];
        const b = ring[(k + 1) % ring.length];
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        if (len < 10) continue;
        const ux = (b.x - a.x) / len;
        const uy = (b.y - a.y) / len;
        for (const t of [0.5, 0.3, 0.7]) {
          const m = { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t };
          // the side of the edge that is not this room
          const sign = inside(ring, { x: m.x - uy * 2, y: m.y + ux * 2 }) ? -1 : 1;
          for (const reach of [9, 14]) {
            const out = cellOf({ cols, rows }, { x: m.x - uy * reach * sign, y: m.y + ux * reach * sign });
            if (!main[out]) continue;
            // a corridor beats a neighbouring room, the middle of a long wall beats its ends
            if (owner[out] === OUTDOORS) continue; // never straight out through the facade
            const score = (owner[out] === -1 ? 1000 : 0) + Math.min(len, 200) - (t === 0.5 ? 0 : 20) - reach;
            if (!best || score > best.score) {
              best = { a: { x: m.x - ux * 8, y: m.y - uy * 8 }, b: { x: m.x + ux * 8, y: m.y + uy * 8 }, score };
            }
          }
        }
      }
      if (best) {
        cutDoor(best.a, best.b, 15, cols, rows, wall);
        guessed.push({ spaceId: space.id, at: { x: (best.a.x + best.b.x) / 2, y: (best.a.y + best.b.y) / 2 } });
        cut++;
      } else {
        sealed.add(space.id);
      }
    });
    if (!cut) break;
    refresh();
  }

  // The entrances are opened last, so a lobby with a door to the street still had to find its way indoors.
  if (outdoors) {
    for (const exit of exits) {
      // the facade and the wall of the lobby behind it
      for (const at of exit.ats) band(at, at, 16, cols, rows, (c) => {
        if (!wall[c]) return;
        wall[c] = 0;
        for (const f of flagged(exit)) f[c] = 1;
      });
    }
    refresh();
    main = reachable(free, owner, cols, rows);
  }

  // Keep routes off the walls: cells touching a wall cost double, the next ring a little more than open floor.
  const cost = new Float32Array(n).fill(1);
  const near = new Uint8Array(n);
  for (let c = 0; c < n; c++) {
    if (!free[c]) continue;
    const col = c % cols;
    const row = (c - col) / cols;
    for (const [dc, dr] of NEIGHBOURS) {
      const cc = col + dc;
      const rr = row + dr;
      if (cc < 0 || rr < 0 || cc >= cols || rr >= rows || !free[rr * cols + cc]) {
        near[c] = 1;
        cost[c] = 2;
        break;
      }
    }
  }
  for (let c = 0; c < n; c++) {
    if (!free[c] || near[c]) continue;
    const col = c % cols;
    const row = (c - col) / cols;
    for (const [dc, dr] of NEIGHBOURS) {
      const cc = col + dc;
      const rr = row + dr;
      if (cc >= 0 && rr >= 0 && cc < cols && rr < rows && near[rr * cols + cc]) {
        cost[c] = 1.3;
        break;
      }
    }
  }

  if (outdoors) for (let c = 0; c < n; c++) if (owner[c] === OUTDOORS) cost[c] *= OUTDOOR_COST;

  return { floor, cols, rows, free, cost, owner, spaces, wall, card, steps, swingAt, guessed, sealed, main };
}

/** The free cell of a space nearest to a point (its label, by default); -1 when the space has none. */
export function cellInSpace(grid: FloorGrid, space: Space, at: Point = labelPoint(space.polygon)): number {
  const idx = grid.spaces.indexOf(space);
  let best = -1;
  let bestDist = Infinity;
  for (let c = 0; c < grid.free.length; c++) {
    if (grid.owner[c] !== idx || !grid.free[c]) continue;
    const p = cellCentre(grid, c);
    const d = (p.x - at.x) ** 2 + (p.y - at.y) ** 2;
    // cells the corridors reach come first: a room may hold a closed-off pocket
    const penalty = grid.main[c] ? 0 : 1e9;
    if (d + penalty < bestDist) {
      bestDist = d + penalty;
      best = c;
    }
  }
  return best;
}

/** The free cell nearest to a point, within `radius` frame units (`indoors`: not outside the building); -1 when there is none. */
export function nearestFreeCell(grid: FloorGrid, at: Point, radius = 60, indoors = false): number {
  const c0 = Math.floor(at.x / CELL);
  const r0 = Math.floor(at.y / CELL);
  const span = Math.ceil(radius / CELL);
  let best = -1;
  let bestDist = Infinity;
  for (let r = Math.max(0, r0 - span); r <= Math.min(grid.rows - 1, r0 + span); r++) {
    for (let c = Math.max(0, c0 - span); c <= Math.min(grid.cols - 1, c0 + span); c++) {
      const cell = r * grid.cols + c;
      if (!grid.free[cell] || !grid.main[cell] || (indoors && grid.owner[cell] === OUTDOORS)) continue;
      const d = ((c + 0.5) * CELL - at.x) ** 2 + ((r + 0.5) * CELL - at.y) ** 2;
      if (d < bestDist) {
        bestDist = d;
        best = cell;
      }
    }
  }
  return best;
}
