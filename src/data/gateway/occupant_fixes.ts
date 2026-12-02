import type { OccupantFix } from '../occupants';

/**
 * Hand corrections to the room occupants the directory and the space-assignment sheets give
 * (`occupants.ts`, `sheet_occupants.ts` are generated; this file is kept by hand). Keyed by
 * plan room number: `vacant` empties the room, `remove` drops the people named (matched the
 * way duplicates are, so a spelling off by a letter still matches), and `add` lists people
 * to add after that. A person who moved needs a `remove` in the old room and an `add` in
 * the new one.
 */
export const OCCUPANT_FIXES: Record<string, OccupantFix> = {
  '4115': { vacant: true },
  '4128': { remove: ['Ari Edmundson', 'Ramesh Sridharan'] },
  // CDSS staff, floor 1 (GitHub issue #20).
  '1143': { remove: ['Kira Chong'] },
  '1145': { remove: ['Ada Fraser'], add: ['Amanda Dillon'] },
  '1153': { remove: ['Amanda Dillon'] },
  '1155': { remove: ['Miguel Rios'], add: ['Ami Zins'] },
};
