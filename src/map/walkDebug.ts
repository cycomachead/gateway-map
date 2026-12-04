import type { Building, Floor } from '../data/types';
import { CELL } from '../wayfinding/grid';
import { gridFor } from '../wayfinding/route';

const SVG_NS = 'http://www.w3.org/2000/svg';

/**
 * `?debug=walk`: what directions take to be walkable on a floor, painted over the map. Green is
 * free floor, dark is wall, blue marks the plan's door swings, and a red ring is a doorway that
 * was guessed because the plan draws no swing for the room.
 */
export function renderWalkDebug(building: Building, floor: Floor): SVGGElement {
  const grid = gridFor(building, floor.id);
  const g = document.createElementNS(SVG_NS, 'g');
  g.setAttribute('class', 'walk-debug');
  g.setAttribute('aria-hidden', 'true');
  g.setAttribute('pointer-events', 'none');
  const canvas = document.createElement('canvas');
  canvas.width = grid.cols;
  canvas.height = grid.rows;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(grid.cols, grid.rows);
  for (let c = 0; c < grid.free.length; c++) {
    const [r, gr, b, a] = grid.wall[c] ? [30, 30, 40, 200] : grid.free[c] ? (grid.main[c] ? [40, 180, 90, 70] : [230, 140, 20, 150]) : [0, 0, 0, 0];
    img.data.set([r, gr, b, a], c * 4);
  }
  ctx.putImageData(img, 0, 0);
  const image = document.createElementNS(SVG_NS, 'image');
  image.setAttribute('href', canvas.toDataURL());
  image.setAttribute('width', String(grid.cols * CELL));
  image.setAttribute('height', String(grid.rows * CELL));
  image.setAttribute('style', 'image-rendering: pixelated');
  g.appendChild(image);
  const dot = (x: number, y: number, attrs: Record<string, string>) => {
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('cx', String(x));
    c.setAttribute('cy', String(y));
    for (const [k, v] of Object.entries(attrs)) c.setAttribute(k, v);
    g.appendChild(c);
  };
  for (const d of floor.swings ?? []) dot((d.a.x + d.b.x) / 2, (d.a.y + d.b.y) / 2, { r: '3', fill: '#2563eb' });
  for (const d of grid.guessed) dot(d.at.x, d.at.y, { r: '6', fill: 'none', stroke: '#dc2626', 'stroke-width': '2' });
  return g;
}
