import type { Building, Point, Space } from '../data/types';
import { labelPoint } from '../map/geometry';
import { buildGrid, CELL, cellCentre, OUTDOORS, cellInSpace, cellOf, isElevator, isOpenSpace, isVoid, nearestFreeCell, unitsPerMetre, type FloorGrid } from './grid';
import { markup } from '../markup/store';
import type { Place } from './places';

/**
 * Routes between two places, across floors.
 *
 * Each floor is a grid of walkable cells (see `grid.ts`); stairs and elevators join a cell on one
 * floor to the cell above or below it. One A* search runs over all of it: walking costs its
 * length, a flight of stairs or an elevator ride costs the walk it is worth (below), and the
 * straight-line distance in the shared floor frame is the estimate of what is left.
 */
export interface RouteOptions {
  /** No stairs: elevators only between floors. */
  stepFree?: boolean;
  /** The visitor has a key card: carded doors and the fare gates are open to them. */
  card?: boolean;
}

/** What a flight of stairs or an elevator ride is worth, in metres of walking. Placeholders to tune. */
const STAIRS_PER_FLOOR = 15;
const ELEVATOR_RIDE = 30;
const ELEVATOR_PER_FLOOR = 3;

/** A stair or an elevator: the cells it joins, one per floor it serves. */
export interface Connector {
  id: string;
  kind: 'stairs' | 'elevator';
  name: string;
  /** `space`: the stair or elevator room on that floor, when the map has one. */
  stops: { floorId: string; level: number; space?: Space; at: Point }[];
}

export interface RouteLeg {
  floorId: string;
  /** The walk on this floor, in floor coordinates. */
  points: Point[];
  /** Its length in metres. */
  metres: number;
  /** Open areas and lobbies the walk crosses, in order (for the step text). */
  through: string[];
  /** Part of the walk is outside the building (between two entrances). */
  outdoors: boolean;
  /** How this leg ends: at the destination, or at a stair or elevator to another floor. */
  /** The walk passes something only a key card opens. */
  card: boolean;
  then: { kind: 'arrive' } | { kind: 'stairs' | 'elevator'; name: string; toFloorId: string };
}

export interface Route {
  from: Place;
  to: Place;
  legs: RouteLeg[];
  metres: number;
  /** A rough walking time, waits for elevators included. */
  minutes: number;
  /** Things the visitor should know: a doorway that was guessed, a room with no way in on the plan. */
  notes: string[];
}

const grids = new Map<string, FloorGrid>();
let connectorCache: Connector[] | null = null;

/** Forget everything worked out from the map: the markup changed. */
export function invalidateRoutes() {
  grids.clear();
  connectorCache = null;
}

export function gridFor(building: Building, floorId: string): FloorGrid {
  let grid = grids.get(floorId);
  if (!grid) {
    grid = buildGrid(building, building.floors.find((f) => f.id === floorId)!);
    grids.set(floorId, grid);
  }
  return grid;
}

/** `ne-elevator-2` of `3-ne-elevator-2`: the same stair or elevator carries one key on every floor. */
const shaftKey = (space: Space) => space.id.slice(space.floorId.length + 1);

/**
 * The stairs and elevators, from the spaces tagged as such: the same id on several floors is one
 * shaft. The Lower Level's main stair comes up in the Floor 1 atrium, which is not a stair of
 * its own, so that pair is joined by position.
 */
export function connectors(building: Building): Connector[] {
  if (connectorCache) return connectorCache;
  const level = (floorId: string) => building.floors.find((f) => f.id === floorId)!.level;
  const byKey = new Map<string, Connector>();
  for (const space of building.spaces) {
    const tags = space.tags ?? [];
    if (space.category !== 'circulation') continue;
    const kind = isElevator(space) ? 'elevator' : tags.includes('stairs') ? 'stairs' : null;
    if (!kind || space.id.endsWith('-atrium')) continue;
    const mark = markup.get(space.id);
    if (mark?.kind === 'space' && (mark.closed || mark.hole)) continue; // not for getting around
    const key = shaftKey(space);
    let c = byKey.get(key);
    if (!c) byKey.set(key, (c = { id: key, kind, name: space.name.replace(/ (up|down) to Floor \w+$/, ''), stops: [] }));
    c.stops.push({ floorId: space.floorId, level: level(space.floorId), space, at: labelPoint(space.polygon) });
  }
  const main = byKey.get('main-stair');
  const atrium = building.spaces.find((s) => s.id === '1-atrium');
  if (main && atrium && main.stops.length === 1) {
    main.stops.push({ floorId: '1', level: level('1'), space: atrium, at: main.stops[0].at });
  }
  // Stops marked by hand: one name on several floors is one stair or elevator.
  for (const m of markup.all()) {
    if (m.kind !== 'stop' || !m.name.trim()) continue;
    const key = `marked:${m.name.trim().toLowerCase()}`;
    let c = byKey.get(key);
    if (!c) byKey.set(key, (c = { id: key, kind: m.lift ? 'elevator' : 'stairs', name: m.name.trim(), stops: [] }));
    c.stops.push({ floorId: m.floorId, level: level(m.floorId), at: m.at });
  }
  connectorCache = [...byKey.values()].filter((c) => c.stops.length > 1);
  for (const c of connectorCache) c.stops.sort((a, b) => a.level - b.level);
  return connectorCache;
}

/** A binary min-heap of (priority, node) pairs. */
class Heap {
  private keys: number[] = [];
  private vals: number[] = [];
  get size() {
    return this.keys.length;
  }
  push(key: number, val: number) {
    const { keys, vals } = this;
    let i = keys.length;
    keys.push(key);
    vals.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (keys[p] <= key) break;
      keys[i] = keys[p];
      vals[i] = vals[p];
      i = p;
    }
    keys[i] = key;
    vals[i] = val;
  }
  pop(): number {
    const { keys, vals } = this;
    const top = vals[0];
    const key = keys.pop()!;
    const val = vals.pop()!;
    const n = keys.length;
    if (n) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= n) break;
        if (c + 1 < n && keys[c + 1] < keys[c]) c++;
        if (keys[c] >= key) break;
        keys[i] = keys[c];
        vals[i] = vals[c];
        i = c;
      }
      keys[i] = key;
      vals[i] = val;
    }
    return top;
  }
}

/** The cells a route may start from or end at: all of a room (so it ends at the door), or an entrance's doorway. */
function cellsOf(grid: FloorGrid, place: Place): number[] {
  if (!place.space) {
    return (place.ats ?? []).map((at) => nearestFreeCell(grid, at, 60, true)).filter((c) => c >= 0);
  }
  const idx = grid.spaces.indexOf(place.space);
  const cells: number[] = [];
  for (let c = 0; c < grid.free.length; c++) if (grid.owner[c] === idx && grid.free[c] && grid.main[c]) cells.push(c);
  if (cells.length) return cells;
  // A room with no way in on the plan: stop at the reachable cell nearest its middle.
  const cell = nearestFreeCell(grid, labelPoint(place.space.polygon), 200);
  return cell >= 0 ? [cell] : [];
}

const placePoint = (place: Place): Point => (place.space ? labelPoint(place.space.polygon) : place.ats![0]);

/** Whether a straight walk between two points stays on free cells, with a little room to either side. */
function clear(grid: FloorGrid, a: Point, b: Point): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1e-6) return true;
  const nx = (-dy / len) * 3;
  const ny = (dx / len) * 3;
  const steps = Math.ceil(len / 2);
  for (let i = 0; i <= steps; i++) {
    const x = a.x + (dx * i) / steps;
    const y = a.y + (dy * i) / steps;
    if (!grid.free[cellOf(grid, { x, y })]) return false;
    // the ends stand in doorways and against walls; only the stretch between keeps its distance
    if (i > 2 && i < steps - 2 && (!grid.free[cellOf(grid, { x: x + nx, y: y + ny })] || !grid.free[cellOf(grid, { x: x - nx, y: y - ny })])) return false;
  }
  return true;
}

/** The cell path pulled taut: corners only where the walk has to turn. */
function straighten(grid: FloorGrid, cells: number[]): Point[] {
  const pts = cells.map((c) => cellCentre(grid, c));
  if (pts.length <= 2) return pts;
  const out = [pts[0]];
  let anchor = 0;
  for (let i = 2; i < pts.length; i++) {
    if (!clear(grid, pts[anchor], pts[i])) {
      out.push(pts[i - 1]);
      anchor = i - 1;
    }
  }
  out.push(pts[pts.length - 1]);
  return out;
}

const pathLength = (pts: Point[]) => pts.reduce((sum, p, i) => (i ? sum + Math.hypot(p.x - pts[i - 1].x, p.y - pts[i - 1].y) : 0), 0);

/**
 * The route from one place to another; when the destination is "the nearest of these"
 * (`to.options`), to whichever of them is cheapest to reach.
 */
export function findRoute(building: Building, from: Place, dest: Place, options: RouteOptions = {}): Route | null {
  const floors = [...building.floors].sort((a, b) => a.level - b.level);
  const floorIndex = new Map(floors.map((f, i) => [f.id, i]));
  const fromGrid = gridFor(building, from.floorId);
  const n = fromGrid.cols * fromGrid.rows; // every floor shares one frame, so one cell count
  const cols = fromGrid.cols;

  const starts = cellsOf(fromGrid, from);
  if (!starts.length) return null;
  // The goals: per floor, which destination (1-based) each cell belongs to.
  const candidates = (dest.options ?? [dest]).filter((p) => p.id !== from.id);
  const goalOf = new Map<number, Uint16Array>();
  const targets: { x: number; y: number; reach: number }[] = [];
  candidates.forEach((place, i) => {
    const grid = gridFor(building, place.floorId);
    const cells = cellsOf(grid, place);
    if (!cells.length) return;
    const f = floorIndex.get(place.floorId)!;
    let marks = goalOf.get(f);
    if (!marks) goalOf.set(f, (marks = new Uint16Array(n)));
    for (const c of cells) marks[c] = i + 1;
    const target = placePoint(place);
    // a goal may be a whole room: the estimate stops short by the room's reach, so it never overshoots
    const reach = Math.max(...cells.map((c) => { const p = cellCentre(grid, c); return Math.hypot(p.x - target.x, p.y - target.y); }));
    targets.push({ x: target.x, y: target.y, reach });
  });
  if (!targets.length) return null;
  const estimate = (cell: number) => {
    const x = ((cell % cols) + 0.5) * CELL;
    const y = (Math.floor(cell / cols) + 0.5) * CELL;
    let best = Infinity;
    for (const t of targets) best = Math.min(best, Math.hypot(x - t.x, y - t.y) - t.reach);
    return Math.max(0, best);
  };

  // Stairs and elevators: from a stop's cell to the cells of the stops it reaches, with a cost.
  const hops = new Map<number, { node: number; cost: number; connector: Connector }[]>();
  for (const c of connectors(building)) {
    if (c.kind === 'stairs' && options.stepFree) continue;
    const cells = c.stops.map((s) => {
      const grid = gridFor(building, s.floorId);
      const cell = !s.space || isOpenSpace(s.space) || isVoid(s.space) ? nearestFreeCell(grid, s.at, 160) : cellInSpace(grid, s.space, s.at);
      return cell >= 0 && grid.main[cell] ? floorIndex.get(s.floorId)! * n + cell : -1;
    });
    c.stops.forEach((a, i) => {
      c.stops.forEach((b, j) => {
        if (i === j || cells[i] < 0 || cells[j] < 0) return;
        const rise = Math.abs(a.level - b.level);
        if (c.kind === 'stairs' && Math.abs(i - j) !== 1) return; // a stair is climbed a floor at a time
        const metres = c.kind === 'stairs' ? STAIRS_PER_FLOOR * rise : ELEVATOR_RIDE + ELEVATOR_PER_FLOOR * rise;
        let list = hops.get(cells[i]);
        if (!list) hops.set(cells[i], (list = []));
        list.push({ node: cells[j], cost: metres * unitsPerMetre(), connector: c });
      });
    });
  }

  const dist = new Map<number, Float64Array>();
  const prev = new Map<number, Int32Array>();
  const done = new Map<number, Uint8Array>();
  const state = (f: number) => {
    let d = dist.get(f);
    if (!d) {
      dist.set(f, (d = new Float64Array(n).fill(Infinity)));
      done.set(f, new Uint8Array(n));
      prev.set(f, new Int32Array(n).fill(-1));
    }
    return { d, p: prev.get(f)! };
  };

  const heap = new Heap();
  const startFloor = floorIndex.get(from.floorId)!;
  {
    const { d } = state(startFloor);
    for (const c of starts) {
      d[c] = 0;
      heap.push(estimate(c), startFloor * n + c);
    }
  }
  let end = -1;
  let to = dest;
  while (heap.size) {
    const node = heap.pop();
    const f = Math.floor(node / n);
    const cell = node - f * n;
    const { d, p } = state(f);
    const g = d[cell];
    const closed = done.get(f)!;
    if (closed[cell]) continue; // an older, longer entry for a cell already settled
    closed[cell] = 1;
    const won = goalOf.get(f)?.[cell];
    if (won) {
      end = node;
      to = candidates[won - 1];
      break;
    }
    const grid = gridFor(building, floors[f].id);
    const col = cell % cols;
    const row = (cell - col) / cols;
    for (let dr = -1; dr <= 1; dr++) {
      for (let dc = -1; dc <= 1; dc++) {
        if (!dr && !dc) continue;
        const cc = col + dc;
        const rr = row + dr;
        if (cc < 0 || rr < 0 || cc >= cols || rr >= grid.rows) continue;
        const next = rr * cols + cc;
        if (!grid.free[next] || (grid.card[next] && !options.card) || (grid.steps[next] && options.stepFree)) continue;
        // no cutting a corner between two walls
        if (dr && dc && (!grid.free[row * cols + cc] || !grid.free[rr * cols + col])) continue;
        const ng = g + (dr && dc ? CELL * Math.SQRT2 : CELL) * grid.cost[next];
        if (ng < d[next]) {
          d[next] = ng;
          p[next] = node;
          heap.push(ng + estimate(next), f * n + next);
        }
      }
    }
    for (const hop of hops.get(node) ?? []) {
      const hf = Math.floor(hop.node / n);
      const hc = hop.node - hf * n;
      const s = state(hf);
      if (g + hop.cost < s.d[hc]) {
        s.d[hc] = g + hop.cost;
        s.p[hc] = node;
        heap.push(g + hop.cost + estimate(hc), hop.node);
      }
    }
  }
  if (end < 0) return null;

  // Walk the chain back, cutting it where the floor changes.
  const runs: { f: number; cells: number[] }[] = [];
  for (let node = end; node >= 0; ) {
    const f = Math.floor(node / n);
    const cell = node - f * n;
    if (!runs.length || runs[runs.length - 1].f !== f) runs.push({ f, cells: [] });
    runs[runs.length - 1].cells.push(cell);
    node = prev.get(f)![cell];
  }
  runs.reverse();
  for (const run of runs) run.cells.reverse();

  const legs: RouteLeg[] = [];
  let rides = 0;
  let flights = 0;
  for (let i = 0; i < runs.length; i++) {
    const run = runs[i];
    const floorId = floors[run.f].id;
    const grid = gridFor(building, floorId);
    const points = straighten(grid, run.cells);
    const through: string[] = [];
    let outdoors = false;
    let card = false;
    for (const c of run.cells) {
      if (grid.card[c]) card = true;
      if (grid.owner[c] === OUTDOORS) {
        outdoors = true;
        continue;
      }
      const space = grid.owner[c] >= 0 ? grid.spaces[grid.owner[c]] : null;
      if (!space || !isOpenSpace(space) || space === from.space || space === to.space) continue;
      if (space.category === 'circulation' && space.id !== '1-atrium') continue;
      if (through[through.length - 1] !== space.name && !through.includes(space.name)) through.push(space.name);
    }
    let then: RouteLeg['then'] = { kind: 'arrive' };
    const nextRun = runs[i + 1];
    if (nextRun) {
      const last = run.f * n + run.cells[run.cells.length - 1];
      const hop = (hops.get(last) ?? []).find((h) => h.node === nextRun.f * n + nextRun.cells[0])!;
      then = { kind: hop.connector.kind, name: hop.connector.name, toFloorId: floors[nextRun.f].id };
      if (hop.connector.kind === 'elevator') rides++;
      else flights += Math.abs(floors[nextRun.f].level - floors[run.f].level);
    }
    legs.push({ floorId, points, metres: pathLength(points) / unitsPerMetre(), through, outdoors, card, then });
  }
  // A stair passed straight through (up two floors by the same stair) leaves a leg with no walk: fold it in.
  const merged: RouteLeg[] = [];
  for (const leg of legs) {
    const before = merged[merged.length - 1];
    if (before && before.then.kind !== 'arrive' && leg.then.kind === before.then.kind && leg.then.name === before.then.name && leg.metres < 1) {
      before.then = { ...before.then, toFloorId: leg.then.toFloorId };
    } else {
      merged.push(leg);
    }
  }

  const metres = merged.reduce((sum, l) => sum + l.metres, 0);
  const notes: string[] = [];
  if (merged.some((l) => l.card)) notes.push('This route passes the fare gates or a locked door: it needs a key card.');
  for (const place of [from, to]) {
    if (!place.space) continue;
    const grid = gridFor(building, place.floorId);
    if (grid.sealed.has(place.space.id)) notes.push(`The plan shows no way into ${place.space.name}; the route stops beside it.`);
    else if (grid.guessed.some((d) => d.spaceId === place.space!.id)) notes.push(`The plan shows no door for ${place.space.name}; where the route meets it is a guess.`);
  }
  // 1.3 m/s on the flat, 20 s a flight of stairs, 45 s to call and ride an elevator
  const minutes = (metres / 1.3 + flights * 20 + rides * 45) / 60;
  return { from, to, legs: merged, metres, minutes, notes };
}
