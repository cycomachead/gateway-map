import type { Building, Point, Space } from '../data/types';
import { AMENITY_LABELS, markup } from '../markup/store';

/**
 * Somewhere a route can start or end: a room, an entrance, something marked on the map (a
 * water fountain, a waste station), or "the nearest one of these". The id is what the URL
 * carries: a space id (`4-4123`), an entrance's POI id (`1-entrance-12`), `main-entrance`, a
 * mark's id, or `nearest-water` / `nearest-trash` / `nearest-restroom`.
 */
export interface Place {
  id: string;
  floorId: string;
  name: string;
  /** The room, when the place is one. */
  space?: Space;
  /** The spots that count as being there, when the place is not a room (an entrance's doorways). */
  ats?: Point[];
  /** "The nearest of these": the route goes to whichever is closest. */
  options?: Place[];
}

/** The entrance directions start from unless told otherwise: the doors marked `main` in the markup. */
/** The plan room number of a space id such as `4-4123` or `0-b1342`; undefined for named rooms. */
const roomNumber = (space: Space): string | undefined => /^[^-]+-([a-z]?\d+[a-z]?)$/.exec(space.id)?.[1];

export const MAIN_ENTRANCE_ID = 'main-entrance';

export const NEAREST = {
  'nearest-water': 'Nearest water fountain',
  'nearest-trash': 'Nearest trash / recycling / compost',
  'nearest-restroom': 'Nearest restroom',
} as const;

export interface Entrance {
  id: string;
  floorId: string;
  name: string;
  ats: Point[];
  main: boolean;
  card: boolean;
  auto: boolean;
  closed: boolean;
  /** There is a step or a stair at it: not a step-free way in. */
  steps: boolean;
}

/** The building's entrances: the exterior doors the plans found plus those placed by hand, with what the markup says of each. */
export function entrances(building: Building): Entrance[] {
  const out: Entrance[] = [];
  const seen = new Set<string>();
  for (const p of building.pois) {
    if (p.kind !== 'exit') continue;
    const m = markup.get(p.id);
    const e = m?.kind === 'entrance' ? m : undefined;
    seen.add(p.id);
    out.push({ id: p.id, floorId: p.floorId, name: e?.name?.trim() || p.name, ats: [p.at], main: !!e?.main, card: !!e?.card, auto: !!e?.auto, closed: !!e?.closed, steps: !!e?.steps });
  }
  for (const m of markup.all()) {
    if (m.kind !== 'entrance' || !m.at || seen.has(m.id)) continue;
    out.push({ id: m.id, floorId: m.floorId, name: m.name?.trim() || 'Entrance', ats: [m.at], main: !!m.main, card: !!m.card, auto: !!m.auto, closed: !!m.closed, steps: !!m.steps });
  }
  return out;
}

const isRestroom = (s: Space) => /restroom/i.test(s.name) || s.icon === 'man' || s.icon === 'woman' || s.icon === 'all-gender';
const isKitchen = (s: Space) => /kitchen/i.test(s.name);
const ofSpace = (space: Space): Place => ({ id: space.id, floorId: space.floorId, name: space.name, space });

/** The main entrance: every door marked `main`, as one place (the route takes the handiest). */
function mainEntrance(building: Building): Place | null {
  const doors = entrances(building).filter((e) => e.main && !e.closed);
  if (!doors.length) return null;
  return { id: MAIN_ENTRANCE_ID, floorId: doors[0].floorId, name: 'Main entrance', ats: doors.filter((d) => d.floorId === doors[0].floorId).flatMap((d) => d.ats) };
}

/** Things marked on the map that a route can go to. */
export function amenities(floorLabel?: (id: string) => string): Place[] {
  return markup
    .all()
    .flatMap((m) => (m.kind === 'water' || m.kind === 'trash' ? [m] : []))
    .map((m) => ({
      id: m.id,
      floorId: m.floorId,
      name: `${AMENITY_LABELS[m.kind]}${m.note?.trim() ? ` (${m.note.trim()})` : ''}${floorLabel ? `, Floor ${floorLabel(m.floorId)}` : ''}`,
      ats: [m.at],
    }));
}

function nearest(building: Building, id: keyof typeof NEAREST): Place | null {
  const closed = (s: Space) => {
    const m = markup.get(s.id);
    return m?.kind === 'space' && (m.closed || m.hole);
  };
  let options: Place[];
  if (id === 'nearest-restroom') options = building.spaces.filter((s) => isRestroom(s) && !closed(s)).map(ofSpace);
  else {
    const kind = id === 'nearest-water' ? 'water' : 'trash';
    options = amenities().filter((p) => markup.get(p.id)?.kind === kind);
    // every kitchen has a water fountain; other rooms have one, or a waste station, when marked so
    const has = (s: Space) => {
      const m = markup.get(s.id);
      return (m?.kind === 'space' && !!m[kind]) || (kind === 'water' && isKitchen(s));
    };
    options.push(...building.spaces.filter((s) => has(s) && !closed(s)).map(ofSpace));
  }
  return options.length ? { id, floorId: options[0].floorId, name: NEAREST[id], options } : null;
}

/** Every place that is not a room, for the directions fields' search. */
export function otherPlaces(building: Building, floorLabel: (id: string) => string): Place[] {
  const out: Place[] = [];
  const main = mainEntrance(building);
  if (main) out.push(main);
  for (const id of Object.keys(NEAREST) as (keyof typeof NEAREST)[]) {
    const place = nearest(building, id);
    if (place) out.push(place);
  }
  out.push(...entrances(building).filter((e) => !e.closed).map((e) => ({ id: e.id, floorId: e.floorId, name: e.name, ats: e.ats })));
  out.push(...amenities(floorLabel));
  return out;
}

/** The place with this id; a bare room number (`4123`, `b1040`) is taken as that room. */
export function findPlace(building: Building, id: string | null | undefined): Place | null {
  if (!id) return null;
  const key = id.toLowerCase();
  if (key === MAIN_ENTRANCE_ID) return mainEntrance(building) ?? findPlace(building, entrances(building).find((e) => e.floorId === '1' && !e.closed)?.id);
  if (key in NEAREST) return nearest(building, key as keyof typeof NEAREST);
  const space = building.spaces.find((s) => s.id === key) ?? building.spaces.find((s) => roomNumber(s)?.toLowerCase() === key);
  if (space) return ofSpace(space);
  const door = entrances(building).find((e) => e.id.toLowerCase() === key);
  if (door) return { id: door.id, floorId: door.floorId, name: door.name, ats: door.ats };
  return amenities().find((p) => p.id.toLowerCase() === key) ?? null;
}
