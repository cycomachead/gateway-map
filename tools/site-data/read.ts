/**
 * Read the data directory and compile it (see `src/data/compile.ts`). Used by the Vite plugin,
 * `npm run data:check`, and the tests; Node only.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { compileBuilding, type Compiled } from '../../src/data/compile.ts';

/** The repository's `data/` directory. */
export const DATA_DIR = resolve(fileURLToPath(new URL('../../data', import.meta.url)));

/** Every YAML file under `dir`: path inside the directory (forward slashes) → text. */
export function readSources(dir: string): Record<string, string> {
  const sources: Record<string, string> = {};
  const walk = (sub: string) => {
    for (const entry of readdirSync(join(dir, sub), { withFileTypes: true })) {
      const path = sub ? `${sub}/${entry.name}` : entry.name;
      if (entry.isDirectory()) walk(path);
      else if (/\.ya?ml$/.test(entry.name)) sources[path] = readFileSync(join(dir, path), 'utf8');
    }
  };
  walk('');
  return sources;
}

export interface ReadResult extends Compiled {
  dir: string;
  /** Absolute paths of the files read, for the dev server to watch. */
  files: string[];
}

export function readBuildingData(dir: string = DATA_DIR): ReadResult {
  const sources = readSources(dir);
  return { ...compileBuilding(sources), dir, files: Object.keys(sources).map((p) => join(dir, p)) };
}
