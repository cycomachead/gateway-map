/**
 * `npm run data:check` — check the YAML in `data/` without building the site.
 * Prints every problem with its file and line, and exits non-zero if there are any.
 */
import { relative } from 'node:path';
import { formatProblems } from '../../src/data/compile.ts';
import { readBuildingData } from './read.ts';

const result = readBuildingData(process.argv[2]);
const dir = relative(process.cwd(), result.dir) || '.';
if (result.problems.length) {
  console.error(formatProblems(result.problems, dir));
  console.error(`\n${result.problems.length} problem${result.problems.length === 1 ? '' : 's'} in ${dir}/. Nothing is built until they are fixed.`);
  process.exit(1);
}
const data = result.data!;
const people = data.spaces.reduce((n, s) => n + (s.occupants?.length ?? 0), 0);
console.log(`${dir}/ is fine: ${data.spaces.length} rooms on ${data.floors.length} floors, ${people} occupants.`);
