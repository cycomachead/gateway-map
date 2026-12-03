/**
 * Vite plugin: `data/*.yaml` → the `virtual:building-data` module the site imports.
 *
 * The YAML is checked and joined at build time (`src/data/compile.ts`) and bundled as one
 * JSON literal, so the browser makes no request for data. A problem in the data stops the
 * build (and shows in the dev server's overlay) with its file and line. In dev, saving a
 * YAML file reloads the page. The plugin also writes an `index.html` per floor, so a link to
 * `/floor-3` opens directly on a static host.
 */
import { relative, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';
import { formatProblems } from '../../src/data/compile.ts';
import { DATA_DIR, readBuildingData } from './read.ts';

const VIRTUAL = 'virtual:building-data';
const RESOLVED = '\0' + VIRTUAL;

export function buildingData(dir: string = DATA_DIR): Plugin[] {
  const root = resolve(dir);
  const shown = relative(process.cwd(), root) || '.';
  let floorIds: string[] = [];
  const data: Plugin = {
    name: 'building-data',
    resolveId(id) {
      return id === VIRTUAL ? RESOLVED : undefined;
    },
    load(id) {
      if (id !== RESOLVED) return undefined;
      const result = readBuildingData(root);
      for (const file of result.files) this.addWatchFile(file);
      if (!result.data) {
        this.error(`${result.problems.length} problem(s) in ${shown}/:\n${formatProblems(result.problems, shown)}`);
      }
      floorIds = result.data.floors.map((f) => f.id);
      // JSON.parse of one string is the cheapest way for the browser to take in a big literal.
      return `export default JSON.parse(${JSON.stringify(JSON.stringify(result.data))});`;
    },
    configureServer(server) {
      // Edits, new files and deletions under data/ all rebuild the module and reload the page.
      server.watcher.add(root);
      const refresh = (file: string) => {
        if (!resolve(file).startsWith(root + sep) || !/\.ya?ml$/.test(file)) return;
        const mod = server.moduleGraph.getModuleById(RESOLVED);
        if (mod) server.moduleGraph.invalidateModule(mod);
        server.ws.send({ type: 'full-reload' });
      };
      server.watcher.on('add', refresh).on('change', refresh).on('unlink', refresh);
    },
  };
  const floorPages: Plugin = {
    name: 'static-floor-pages',
    enforce: 'post', // after Vite has put index.html in the bundle
    generateBundle(_options, bundle) {
      const index = bundle['index.html'];
      if (!index || index.type !== 'asset') throw new Error('Missing built index.html');
      // GitHub Pages needs real files for direct links; it has no SPA fallback.
      for (const id of floorIds) {
        this.emitFile({ type: 'asset', fileName: `floor-${id}/index.html`, source: index.source });
      }
    },
  };
  return [data, floorPages];
}
