import { expect, test } from '@playwright/test';
import { compileBuilding, formatProblems } from '../../src/data/compile.ts';
import { readBuildingData } from '../../tools/site-data/read.ts';

// The map is built from the YAML in data/ (see data/README.md). These tests cover the check
// that stands between an edit and the site: `npm run data:check`, and the same check in the build.

const BUILDING = `
name: Test Hall
floors:
  - { id: "0", label: LL }
  - { id: "4", label: "4" }
default_floor: "4"
wings:
  Northeast: [1, 2]
  Southwest: [3, 4]
departments:
  EECS:
    name: Department of Electrical Engineering and Computer Sciences
    url: https://eecs.berkeley.edu
  STAT:
    name: Department of Statistics
  Vacant:
frame: { width: 100, height: 50, origin: [5, 7] }
streets:
  - { id: main, name: Main Street, width: 10, path: [[0, 0, 0.1], [100, 0]] }
`;
const SQUARE = '[[0, 0], [10, 0], [10, 10], [0, 10]]';
const OUTLINE = 'outline: [[0, 0], [100, 0], [100, 50], [0, 50]]\n';

function sources(rooms4: string, shapes4 = `${OUTLINE}rooms:\n  4111: ${SQUARE}\n  4301: ${SQUARE}\n  ne-stair: ${SQUARE}\n  room-1: ${SQUARE}\n`) {
  return {
    'building.yaml': BUILDING,
    'rooms/floor-ll.yaml': 'B1040C:\n  name: Office Hours\n  type: study\n',
    'shapes/floor-ll.yaml': `${OUTLINE}rooms:\n  B1040C: ${SQUARE}\n`,
    'rooms/floor-4.yaml': rooms4,
    'shapes/floor-4.yaml': shapes4,
  };
}

const GOOD = `# Floor 4
4111:
  name: Office
  type: office
  department: EECS
  occupants:
    - Ada Lovelace
    - Floriberto "Javier" Garcia
  tags: [faculty]

4301:
  name: Drone Lab
  type: lab
  caption: true

ne-stair:
  name: Northeast Stair
  type: circulation
  icon: stairs
  label: Stair
  wing: Northeast
  tags: [stairs]

room-1:
  type: service
`;

test('the data in the repository has no problems', () => {
  const result = readBuildingData();
  expect(formatProblems(result.problems)).toBe('');
  expect(result.data!.spaces.length).toBeGreaterThan(500);
  // every room is drawn and every floor has rooms
  for (const floor of result.data!.floors) expect(result.data!.spaces.some((s) => s.floorId === floor.id), floor.id).toBe(true);
});

test('rooms are joined with their shapes, and what can be worked out is', () => {
  const { data, problems } = compileBuilding(sources(GOOD));
  expect(problems).toEqual([]);
  const byId = Object.fromEntries(data!.spaces.map((s) => [s.id, s]));
  expect(Object.keys(byId)).toEqual(['0-b1040c', '4-4111', '4-4301', '4-ne-stair', '4-room-1']);

  // a numbered room: the number is added to the name, is the label, and gives the wing
  expect(byId['4-4111']).toMatchObject({
    name: 'Office 4111', label: '4111', category: 'office', wing: 'Northeast', floorId: '4', department: 'EECS',
    occupants: ['Ada Lovelace', 'Floriberto "Javier" Garcia'], tags: ['northeast', '4111', 'faculty'],
    polygon: [[0, 0], [10, 0], [10, 10], [0, 10]],
  });
  expect(byId['4-4301']).toMatchObject({ name: 'Drone Lab 4301', caption: 'Drone Lab', wing: 'Southwest' });
  // Lower Level rooms are in neither wing
  expect(byId['0-b1040c']).toMatchObject({ name: 'Office Hours B1040C', label: 'B1040C', tags: ['B1040C'] });
  expect(byId['0-b1040c'].wing).toBeUndefined();
  // a room without a number says its wing and label itself
  expect(byId['4-ne-stair']).toMatchObject({ name: 'Northeast Stair', label: 'Stair', icon: 'stairs', wing: 'Northeast', tags: ['northeast', 'stairs'] });
  // a room nobody has named: drawn, unlabelled, kept out of the lists by its name
  expect(byId['4-room-1']).toMatchObject({ name: 'Room', label: '', tags: ['unnumbered'] });

  expect(data!.floors.map((f) => [f.id, f.label, f.level])).toEqual([['0', 'LL', 0], ['4', '4', 1]]);
  expect(data!.defaultFloorId).toBe('4');
  expect(data!.streets[0].path).toEqual([[0, 0, 0.1], [100, 0]]);
  // departments keep their full name and website, where they have them
  expect(data!.departments).toEqual({
    EECS: { name: 'Department of Electrical Engineering and Computer Sciences', url: 'https://eecs.berkeley.edu' },
    STAT: { name: 'Department of Statistics' },
    Vacant: {},
  });
});

const problemsOf = (rooms4: string, shapes4?: string) => formatProblems(compileBuilding(sources(rooms4, shapes4)).problems);

test('a room type that is not known is reported with its line and a suggestion', () => {
  const out = problemsOf(GOOD.replace('type: office', 'type: ofice'));
  expect(out).toBe('data/rooms/floor-4.yaml:4  room 4111: type "ofice" is not known (did you mean "office"?). Use one of: classroom, lab, office, meeting, focus, open, study, amenity, restroom, service, copy, circulation');
});

test('a room must have a type', () => {
  expect(problemsOf(GOOD.replace('room-1:\n  type: service\n', 'room-1:\n  name: Mail Room\n'))).toContain('rooms/floor-4.yaml:24  room room-1 has no type');
});

test('misspelt fields, icons, wings and departments are caught', () => {
  expect(problemsOf(GOOD.replace('occupants:', 'ocupants:'))).toContain('floor-4.yaml:6  room 4111: unknown field "ocupants" (did you mean "occupants"?)');
  expect(problemsOf(GOOD.replace('icon: stairs', 'icon: stair'))).toContain('floor-4.yaml:19  room ne-stair: icon "stair" is not known (did you mean "stairs"?). Use one of: man, woman, all-gender, stairs, printer, computer');
  expect(problemsOf(GOOD.replace('wing: Northeast', 'wing: North'))).toContain('room ne-stair: wing "North" is not known');
  expect(problemsOf(GOOD.replace('department: EECS', 'department: EESC'))).toContain('floor-4.yaml:5  room 4111: department "EESC" is not known (did you mean "EECS"?). Use one of: EECS, STAT, Vacant');
});

test('values of the wrong kind are caught', () => {
  expect(problemsOf(GOOD.replace('name: Drone Lab', 'name: 1984'))).toContain('room 4301: name must be text (put quotes around 1984)');
  expect(problemsOf(GOOD.replace('    - Ada Lovelace\n', '    - Ada Lovelace\n    - Ada Lovelace\n'))).toContain('room 4111: occupants: "Ada Lovelace" is listed twice');
  expect(problemsOf(GOOD.replace('type: lab\n', 'type: lab\n  capacity: lots\n'))).toContain('room 4301: capacity must be a number');
  expect(problemsOf(GOOD.replace('room-1:\n  type: service\n', 'room-1:\n  type: service\n  caption: true\n'))).toContain('"caption: true" shows the room\'s name, but the room has none');
});

test('a department is its short name with an optional full name and website', () => {
  const building = (departments: string) => formatProblems(compileBuilding({ ...sources(GOOD), 'building.yaml': BUILDING.replace(/departments:[^]*?\nframe:/, `departments:\n${departments}frame:`) }).problems);
  expect(building('  EECS:\n    name: Electrical Engineering and Computer Sciences\n')).toBe('');
  expect(building('  EECS:\n    url: eecs.berkeley.edu\n')).toBe('data/building.yaml:12  department EECS: url must be a web address starting with https:// (or http://)');
  expect(building('  EECS:\n    url: "javascript:alert(1)"\n')).toContain('department EECS: url must be a web address');
  expect(building('  EECS:\n    website: https://eecs.berkeley.edu\n')).toContain('department EECS: unknown field "website". Fields are: name, url');
  expect(building('  - EECS\n')).toContain('departments must be entries of their own');
});

test('every room needs a shape and every shape a room', () => {
  expect(problemsOf(GOOD + '\n4999:\n  name: Office\n  type: office\n')).toBe(
    'data/rooms/floor-4.yaml:27  room 4999 has no shape in shapes/floor-4.yaml (delete the room here, or draw it there)',
  );
  expect(problemsOf(GOOD.replace('room-1:\n  type: service\n', ''))).toBe(
    'data/shapes/floor-4.yaml:6  room room-1 is drawn here but is not in rooms/floor-4.yaml (add it there with at least a type, or delete this shape)',
  );
  expect(problemsOf(GOOD, `${OUTLINE}rooms:\n  4111: [[0, 0], [10, 0]]\n  4301: ${SQUARE}\n  ne-stair: ${SQUARE}\n  room-1: ${SQUARE}\n`)).toContain(
    'shapes/floor-4.yaml:3  the shape of room 4111 needs at least 3 points (or 2 joined by arcs)',
  );
});

test('a room listed twice, broken YAML and a missing file are reported', () => {
  expect(problemsOf(GOOD + '\n4111:\n  type: office\n')).toContain('floor-4.yaml:27');
  expect(problemsOf(GOOD.replace('  tags: [faculty]', '  tags: [faculty'))).toContain('data/rooms/floor-4.yaml');
  const missing = sources(GOOD) as Record<string, string | undefined>;
  delete missing['shapes/floor-4.yaml'];
  expect(formatProblems(compileBuilding(missing).problems)).toContain('data/shapes/floor-4.yaml  the file is missing');
  expect(formatProblems(compileBuilding({ ...sources(GOOD), 'rooms/floor-9.yaml': '' }).problems)).toContain('rooms/floor-9.yaml  no floor in building.yaml uses this file');
});
