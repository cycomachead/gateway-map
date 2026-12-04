import type { Point } from '../data/types';
import published from '../../data/markup.json';

/**
 * Markup: what the plans do not say, marked on the map by someone who knows the building.
 *
 * Doors (with whether they need a key card and whether they open by themselves), walls and
 * barriers, water fountains and waste stations, facts about entrances, rooms, stairs and
 * elevators, and measured lengths. Directions read it on top of the traced plans.
 *
 * `data/markup.json` is the published copy. The Markup panel edits a working copy
 * in the browser (localStorage) and exports it as JSON to replace that file.
 */
export type XYPoint = { x: number; y: number };

interface Base {
  id: string;
  floorId: string;
  note?: string;
  /** Someone has looked at this in the building and what is marked for it is right (the panel's checklist). */
  checked?: boolean;
}

/** A door added by hand, at a point on a wall. */
export interface DoorMark extends Base {
  kind: 'door';
  at: XYPoint;
  card?: boolean;
  auto?: boolean;
  /** There is a step or a stair at it: step-free routes do not use it. */
  steps?: boolean;
}
/** Facts about a door the plans already draw (its id is `swingId`), or that it is not a door at all. */
export interface SwingMark extends Base {
  kind: 'swing';
  at: XYPoint;
  card?: boolean;
  auto?: boolean;
  steps?: boolean;
  removed?: boolean;
}
/** Facts about an entrance the plans found (its id is the POI's), or a new entrance placed by hand (`at`). */
export interface EntranceMark extends Base {
  kind: 'entrance';
  at?: XYPoint;
  name?: string;
  main?: boolean;
  card?: boolean;
  auto?: boolean;
  steps?: boolean;
  closed?: boolean;
}
/** A line nobody walks through: a wall the map lacks, a railing, planting outside. */
export interface WallMark extends Base {
  kind: 'wall';
  a: XYPoint;
  b: XYPoint;
}
/** Something to find: a water fountain or bottle filler, a trash / recycling / compost station. */
export interface AmenityMark extends Base {
  kind: 'water' | 'trash';
  at: XYPoint;
}
/** Facts about a room, stair or elevator (its id is the space's), and corrections to how the map draws it. */
export interface SpaceMark extends Base {
  kind: 'space';
  /** The room's name, when the map has it wrong or has none. */
  name?: string;
  /** Who sits here, replacing the map's list. */
  occupants?: string[];
  /** The kind of room (a `SpaceCategory`). */
  category?: string;
  /** A room drawn by hand that the traced map lacks: `polygon` is its outline. */
  added?: boolean;
  /** Leave the room off the map. */
  hidden?: boolean;
  /** There are steps to take inside it (a tiered hall, a sunken floor): step-free routes go round. */
  steps?: boolean;
  /** There is a water fountain / a trash, recycling and compost station in the room. */
  water?: boolean;
  trash?: boolean;
  /** The room's outline redrawn by hand (a vertex's `bulge` makes the edge after it an arc). */
  polygon?: { x: number; y: number; bulge?: number }[];
  /** Only with a key card (the fare gates). */
  card?: boolean;
  /** A hole in the floor: nobody walks here (the atrium). */
  hole?: boolean;
  /** No walls: walk straight through (a lobby the plans drew as a room). */
  open?: boolean;
  /** Not for getting around: an exit-only stair, a service elevator, a locked room. */
  closed?: boolean;
}
/** A landing of a stair or an elevator the map lacks; stops with one name on several floors are one shaft. */
export interface StopMark extends Base {
  kind: 'stop';
  at: XYPoint;
  name: string;
  lift?: boolean;
}
/** A length measured in the building, to check the plans' scale. */
export interface MeasureMark extends Base {
  kind: 'measure';
  a: XYPoint;
  b: XYPoint;
  feet?: number;
}

/**
 * The outline of a floor redrawn by hand: the building's footprint (`ring` 0) or one of the
 * floor's detached blocks (`ring` n is `islands[n - 1]`). Its id is `outlineId(floorId, ring)`.
 */
export interface OutlineMark extends Base {
  kind: 'outline';
  ring: number;
  polygon?: { x: number; y: number; bulge?: number }[];
}
export const outlineId = (floorId: string, ring: number) => `outline-${floorId}-${ring}`;

export type Mark = DoorMark | SwingMark | EntranceMark | WallMark | AmenityMark | SpaceMark | StopMark | MeasureMark | OutlineMark;
export type MarkKind = Mark['kind'];

export const AMENITY_LABELS: Record<AmenityMark['kind'], string> = {
  water: 'Water fountain',
  trash: 'Trash / recycling / compost',
};

/** The id that stands for a door swing of the plans: its floor and where its doorway is. */
export const swingId = (floorId: string, a: Point, b: Point) => `${floorId}@${Math.round((a.x + b.x) / 2)},${Math.round((a.y + b.y) / 2)}`;

const KEY = 'gateway-map:markup';
const valid = (m: unknown): m is Mark => !!m && typeof (m as Mark).id === 'string' && typeof (m as Mark).kind === 'string' && typeof (m as Mark).floorId === 'string';
const clean = (list: unknown): Mark[] => (Array.isArray(list) ? list.filter(valid) : []);

const publishedMarks = clean((published as { marks: unknown }).marks);

function loadLocal(): Mark[] | null {
  try {
    const raw = localStorage.getItem(KEY);
    return raw ? clean((JSON.parse(raw) as { marks: unknown }).marks) : null;
  } catch {
    return null;
  }
}

let local = typeof localStorage === 'undefined' ? null : loadLocal();
let marks: Mark[] = local ?? publishedMarks;
const listeners = new Set<() => void>();

/** What the marks were before each change of this visit, and what Undo took back (for Redo). */
const undone: Mark[][] = [];
const history: Mark[][] = [];
const HISTORY = 200;

function commit(next: Mark[], remember = true) {
  if (remember) {
    history.push(marks);
    if (history.length > HISTORY) history.shift();
    undone.length = 0;
  }
  marks = next;
  local = next;
  try {
    localStorage.setItem(KEY, JSON.stringify({ marks: next }));
  } catch {
    /* private window or storage blocked: the working copy lives for the session only */
  }
  for (const l of listeners) l();
}

export const markup = {
  all: (): readonly Mark[] => marks,
  on: (floorId: string) => marks.filter((m) => m.floorId === floorId),
  get: (id: string) => marks.find((m) => m.id === id),
  /** Whether the browser holds a working copy that differs from the published file. */
  edited: () => local !== null && JSON.stringify(local) !== JSON.stringify(publishedMarks),
  /** Add a mark, or replace the one with its id. */
  put(mark: Mark) {
    commit(marks.some((m) => m.id === mark.id) ? marks.map((m) => (m.id === mark.id ? mark : m)) : [...marks, mark]);
  },
  remove(id: string) {
    commit(marks.filter((m) => m.id !== id));
  },
  /** Replace the working copy (an import). */
  replace(next: unknown) {
    commit(clean(next));
  },
  /** Drop the working copy: back to the published file. */
  reset() {
    try {
      localStorage.removeItem(KEY);
    } catch {
      /* nothing stored */
    }
    history.push(marks);
    undone.length = 0;
    local = null;
    marks = publishedMarks;
    for (const l of listeners) l();
  },
  canUndo: () => history.length > 0,
  canRedo: () => undone.length > 0,
  /** Take back the last change made on this visit; false when there is none. */
  undo() {
    const before = history.pop();
    if (!before) return false;
    undone.push(marks);
    commit(before, false);
    return true;
  },
  /** Make again the change Undo last took back. */
  redo() {
    const again = undone.pop();
    if (!again) return false;
    history.push(marks);
    commit(again, false);
    return true;
  },
  /** The working copy as the JSON that replaces `data/markup.json`. */
  export: () => JSON.stringify({ marks }, null, 1) + '\n',
  subscribe(l: () => void) {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  newId: (kind: MarkKind) => `${kind}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`,
};
