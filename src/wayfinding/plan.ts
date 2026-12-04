import type { Building } from '../data/types';
import type { RouteRequest } from '../state';
import { findPlace } from './places';
import { markup } from '../markup/store';
import { findRoute, invalidateRoutes, type Route } from './route';

let last: { request: RouteRequest; route: Route | null } | null = null;

/** The route for a request, worked out once per request (the panel and the map both ask). */
export function planRoute(building: Building, request: RouteRequest): Route | null {
  if (last?.request === request) return last.route;
  const from = findPlace(building, request.from);
  const to = findPlace(building, request.to);
  const route = from && to && from.id !== to.id ? findRoute(building, from, to, { stepFree: request.stepFree, card: request.card }) : null;
  last = { request, route };
  return route;
}

// The markup changes what is walkable: forget the grids and the last route with it. (Registered
// at import, so it runs before any view that redraws on the same change.)
markup.subscribe(() => {
  invalidateRoutes();
  last = null;
});
