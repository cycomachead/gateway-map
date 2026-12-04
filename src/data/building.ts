import data from 'virtual:building-data';
import type { Building, Point, XY } from './types';

/**
 * Gateway building (UC Berkeley College of Computing, Data Science, and Society).
 *
 * Everything here comes from the YAML in `data/`: what each room is and who sits in it from
 * `data/rooms/`, where it is from `data/shapes/` (traced from the CAD plan-view PDFs by
 * `tools/trace_cad/`, every level in one coordinate frame so walls and cores line up when
 * switching floors), the floors and the street from `data/building.yaml`. The build checks
 * and bundles it (`src/data/compile.ts`); this module only unpacks the terse [x, y] lists.
 */
const pts = (xy: XY[]): Point[] => xy.map(([x, y, bulge]) => (bulge ? { x, y, bulge } : { x, y }));
const pt = ([x, y]: XY): Point => ({ x, y });

/** The floor shown on load: the street-level entrance floor. */
export const DEFAULT_FLOOR_ID = data.defaultFloorId;

export const building: Building = {
  name: data.name,
  floors: data.floors.map((f) => ({
    ...f,
    width: data.frame.width,
    height: data.frame.height,
    outline: pts(f.outline),
    islands: f.islands?.map(pts),
    desks: f.desks?.map(pts),
    doors: f.doors?.map((d) => ({ ...d, a: pt(d.a), b: pt(d.b), open: pt(d.open) })),
    swings: f.swings?.map(([a, b, open]) => ({ a: pt(a), b: pt(b), open: pt(open), leaves: 1 as const })),
  })),
  spaces: data.spaces.map((s) => ({ ...s, polygon: pts(s.polygon), holes: s.holes?.map(pts), arrow: s.arrow && pts(s.arrow) })),
  pois: data.pois.map((p) => ({ ...p, at: pt(p.at) })),
  streets: data.streets.map((s) => ({ ...s, path: pts(s.path) })),
  departments: data.departments,
};
