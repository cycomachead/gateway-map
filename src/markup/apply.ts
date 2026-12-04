import type { Building, Point, Space, SpaceCategory } from '../data/types';
import { SPACE_CATEGORIES } from '../data/types';
import { markup, outlineId } from './store';

let originals: Space[] | null = null;
/** Each floor's outlines as traced: the footprint first, then its detached blocks. */
const rings = new Map<string, Point[][]>();

/** An outline of a floor as traced: ring 0 is the footprint, ring n the floor's nth detached block. */
export const tracedRing = (floorId: string, ring: number): Point[] | undefined => rings.get(floorId)?.[ring];
export const tracedRingCount = (floorId: string) => rings.get(floorId)?.length ?? 0;


/** Every space as traced, hidden ones included (the markup panel still lists and edits those). */
export const tracedSpaces = (): readonly Space[] => originals ?? [];
/** Rooms drawn by hand, as they stand before their name and kind are laid over them. */
let added = new Map<string, Space>();
export const tracedSpace = (id: string) => originals?.find((s) => s.id === id) ?? added.get(id);

/**
 * Lay the markup's corrections to rooms over the traced map: names, occupants, kinds, redrawn
 * outlines, and rooms left off the map. `building.spaces` is rewritten in place, so everything
 * that reads the building (the map, the lists, search, directions) sees the corrected rooms.
 */
export function applyMarkup(building: Building) {
  originals ??= [...building.spaces];
  for (const floor of building.floors) {
    if (!rings.has(floor.id)) rings.set(floor.id, [floor.outline, ...(floor.islands ?? [])]);
    const drawn = rings.get(floor.id)!.map((traced, ring) => {
      const m = markup.get(outlineId(floor.id, ring));
      return m?.kind === 'outline' && m.polygon && m.polygon.length >= 3 ? m.polygon.map((p) => ({ ...p })) : traced;
    });
    floor.outline = drawn[0];
    if (floor.islands) floor.islands = drawn.slice(1);
  }
  added = new Map();
  for (const m of markup.all()) {
    if (m.kind !== 'space' || !m.added || !m.polygon || m.polygon.length < 3 || originals.some((s) => s.id === m.id)) continue;
    added.set(m.id, { id: m.id, floorId: m.floorId, name: 'Room', category: 'service', polygon: m.polygon.map((p) => ({ ...p })) });
  }
  const next: Space[] = [];
  for (const space of [...originals, ...added.values()]) {
    const m = markup.get(space.id);
    if (m?.kind !== 'space') {
      next.push(space);
      continue;
    }
    if (m.hidden) continue;
    const out: Space = { ...space };
    const name = m.name?.trim();
    if (name) {
      out.name = name;
      // a room the map only numbers keeps its number as the label, with the name under it
      if (!space.label || space.label === space.name) out.label = name;
      else out.caption = name;
    }
    if (m.occupants) out.occupants = m.occupants.length ? [...m.occupants] : undefined;
    if (m.category && (SPACE_CATEGORIES as string[]).includes(m.category)) out.category = m.category as SpaceCategory;
    if (m.polygon && m.polygon.length >= 3) out.polygon = m.polygon.map((p) => ({ ...p }));
    next.push(out);
  }
  building.spaces.splice(0, building.spaces.length, ...next);
}
