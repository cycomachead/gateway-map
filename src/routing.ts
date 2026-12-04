import { building, DEFAULT_FLOOR_ID } from './data/building';
import type { AppState, Store } from './state';
import { findPlace, MAIN_ENTRANCE_ID } from './wayfinding/places';

type Route = Pick<AppState, 'floorId' | 'selectedSpaceId' | 'route'>;

const base = import.meta.env.BASE_URL;
const floorPath = (floorId: string) => `${base}floor-${floorId}`;

/**
 * Only accept rooms belonging to the floor in the path. `room` is the space id (`3-3346`) or
 * just the room number as people type it (`3346`); the written URL carries the id.
 *
 * Directions are `?to=4-4123`, with `from` (the main entrance when absent), `stepfree=1` and
 * `card=1` (the visitor has a key card);
 * either end may be a room on any floor (a bare room number works) or an entrance's id. The
 * floor in the path is still the one being looked at.
 */
export function readRoute(): Route {
  const url = new URL(window.location.href);
  const path = url.pathname.replace(/\/$/, '');
  const floor = building.floors.find((f) => floorPath(f.id) === path);
  const floorId = floor?.id ?? DEFAULT_FLOOR_ID;
  const roomId = url.searchParams.get('room');
  const room =
    roomId &&
    building.spaces.find(
      (s) => s.floorId === floorId && (s.id === roomId || s.id === `${floorId}-${roomId}` || s.id === `${floorId}-${roomId.toLowerCase()}`),
    );
  const to = findPlace(building, url.searchParams.get('to'));
  const from = findPlace(building, url.searchParams.get('from')) ?? findPlace(building, MAIN_ENTRANCE_ID);
  const route = to && from && to.id !== from.id ? { from: from.id, to: to.id, stepFree: url.searchParams.get('stepfree') === '1', card: url.searchParams.get('card') === '1' } : null;
  return { floorId, selectedSpaceId: room && !route ? room.id : null, route };
}

/** Keep shareable URLs and browser history in sync with every selection control. */
export function mountRouting(store: Store) {
  function writeRoute(route: Route, replace = false) {
    const url = new URL(window.location.href);
    url.pathname = floorPath(route.floorId);
    if (route.selectedSpaceId) url.searchParams.set('room', route.selectedSpaceId);
    else url.searchParams.delete('room');
    for (const key of ['from', 'to', 'stepfree', 'card']) url.searchParams.delete(key);
    if (route.route) {
      if (route.route.from !== MAIN_ENTRANCE_ID) url.searchParams.set('from', route.route.from);
      url.searchParams.set('to', route.route.to);
      if (route.route.stepFree) url.searchParams.set('stepfree', '1');
      if (route.route.card) url.searchParams.set('card', '1');
    }
    if (url.href !== window.location.href) {
      if (replace) window.history.replaceState(null, '', url);
      else window.history.pushState(null, '', url);
    }
  }

  // Normalize the root, trailing slashes, and invalid selections without adding history.
  writeRoute(store.get(), true);
  store.subscribe((state, prev) => {
    if (state.floorId !== prev.floorId || state.selectedSpaceId !== prev.selectedSpaceId || state.route !== prev.route) {
      writeRoute(state);
    }
  });
  window.addEventListener('popstate', () => {
    const route = readRoute();
    writeRoute(route, true);
    // The URL already matches, so the subscription won't add a history entry.
    store.set({ ...route, hoveredSpaceId: null });
  });
}
