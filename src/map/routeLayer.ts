import type { Point } from '../data/types';
import type { Route } from '../wayfinding/route';
import type { BBox } from './geometry';

const SVG_NS = 'http://www.w3.org/2000/svg';

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

const fmt = (n: number) => String(Math.round(n * 10) / 10);

/** The walk as a path with its corners rounded off (a quadratic curve through each corner). */
function roundedPath(pts: Point[], radius = 10): string {
  if (pts.length < 2) return '';
  let d = `M${fmt(pts[0].x)} ${fmt(pts[0].y)}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const a = pts[i - 1];
    const b = pts[i + 1];
    const la = Math.hypot(a.x - p.x, a.y - p.y) || 1;
    const lb = Math.hypot(b.x - p.x, b.y - p.y) || 1;
    const ra = Math.min(radius, la / 2);
    const rb = Math.min(radius, lb / 2);
    d += ` L${fmt(p.x + ((a.x - p.x) / la) * ra)} ${fmt(p.y + ((a.y - p.y) / la) * ra)}`;
    d += ` Q${fmt(p.x)} ${fmt(p.y)} ${fmt(p.x + ((b.x - p.x) / lb) * rb)} ${fmt(p.y + ((b.y - p.y) / lb) * rb)}`;
  }
  const end = pts[pts.length - 1];
  return `${d} L${fmt(end.x)} ${fmt(end.y)}`;
}

function badge(at: Point, text: string, cls: string): SVGGElement {
  const g = el('g', { class: `route__badge ${cls}`, transform: `translate(${fmt(at.x)} ${fmt(at.y)}) scale(1.4)` });
  const width = Math.max(22, text.length * 7.5 + 12);
  g.appendChild(el('rect', { x: -width / 2, y: -11, width, height: 22, rx: 11 }));
  const t = el('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' });
  t.textContent = text;
  g.appendChild(t);
  return g;
}

/** The legs of a route that run on one floor. */
export const legsOn = (route: Route, floorId: string) => route.legs.filter((l) => l.floorId === floorId);

/** The box around a route's walk on one floor; null when the route does not touch the floor. */
export function routeBox(route: Route, floorId: string): BBox | null {
  const pts = legsOn(route, floorId).flatMap((l) => l.points);
  if (!pts.length) return null;
  const xs = pts.map((p) => p.x);
  const ys = pts.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/**
 * The part of a route on one floor, drawn over the map: the walk, A and B at its two ends, and
 * a badge where it leaves for or arrives from another floor. Decorative: the step list in the
 * panel is the readable version.
 */
export function renderRoute(route: Route, floorId: string, floorLabel: (id: string) => string): SVGGElement {
  const g = el('g', { class: 'route', 'aria-hidden': 'true' });
  const level = (id: string) => Number(id);
  route.legs.forEach((leg) => {
    if (leg.floorId !== floorId) return;
    const d = roundedPath(leg.points);
    g.appendChild(el('path', { d, class: 'route__halo' }));
    g.appendChild(el('path', { d, class: 'route__line' }));
  });
  // Badges go on top of every line.
  route.legs.forEach((leg, i) => {
    if (leg.floorId !== floorId) return;
    const first = leg.points[0];
    const last = leg.points[leg.points.length - 1];
    const before = route.legs[i - 1];
    if (i === 0) g.appendChild(badge(first, 'A', 'route__badge--end'));
    else if (before && leg.points.length > 1) g.appendChild(badge(first, `from ${floorLabel(before.floorId)}`, 'route__badge--hop'));
    if (leg.then.kind === 'arrive') g.appendChild(badge(last, 'B', 'route__badge--end'));
    else g.appendChild(badge(last, `${level(leg.then.toFloorId) > level(floorId) ? '↑' : '↓'} ${floorLabel(leg.then.toFloorId)}`, 'route__badge--hop'));
  });
  return g;
}
