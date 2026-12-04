import './style.css';
import { building } from './data/building';
import type { Floor, Space, SpaceCategory } from './data/types';
import { bbox, centroid, pad, streetBox, unionBox } from './map/geometry';
import { nearestInDirection, nearestTo, type Direction } from './map/navigate';
import { attachPanZoom } from './map/panzoom';
import { renderFloor, spaceIdFromEvent } from './map/render';
import { renderRoute, routeBox } from './map/routeLayer';
import { renderWalkDebug } from './map/walkDebug';
import { planRoute } from './wayfinding/plan';
import { mountDirections } from './ui/directions';
import { mountMarkup } from './ui/markup';
import { applyMarkup } from './markup/apply';
import { markup } from './markup/store';
import { findPlace, MAIN_ENTRANCE_ID } from './wayfinding/places';
import { createStore, isFilteredOut } from './state';
import { mountRouting, readRoute } from './routing';
import { announce } from './ui/announce';
import { openDialog, setupDialog } from './ui/dialog';
import { mountFilters } from './ui/filters';
import { mountFloorSwitcher } from './ui/floors';
import { renderMarkdown } from './ui/markdown';
import { mountPanel } from './ui/panel';
import { spaceTitle } from './ui/names';
import { mountSearchBox } from './ui/search';
import { mountShortcuts, mountShortcutsDialog } from './ui/shortcuts';
import { mountCorrections } from './ui/corrections';
import infoMarkdown from '../INFO.md?raw';
import helpMarkdown from '../HELP.md?raw';

// Rooms renamed, reshaped or left off the map in the markup, laid over the map's own.
applyMarkup(building);

const $ = <T extends HTMLElement>(sel: string) => document.querySelector<T>(sel)!;

const svg = $<HTMLElement>('#map') as unknown as SVGSVGElement;

const store = createStore({
  ...readRoute(),
  hoveredSpaceId: null,
  query: '',
  categories: new Set(),
  allFloors: false,
});
mountRouting(store);

const floorLabel = (id: string) => building.floors.find((f) => f.id === id)?.label ?? id;
const panzoom = attachPanZoom(svg);
// eslint-disable-next-line prefer-const
let corrections: ReturnType<typeof mountCorrections> | undefined;
// eslint-disable-next-line prefer-const
let directions: ReturnType<typeof mountDirections> | undefined;
// eslint-disable-next-line prefer-const
let markupPanel: ReturnType<typeof mountMarkup> | undefined;

// ---- Map ------------------------------------------------------------------
let mountedFloorId: string | null = null;

function mountFloor(floorId: string, fit = true) {
  const floor = building.floors.find((f) => f.id === floorId);
  if (!floor) return;
  svg.replaceChildren(renderFloor(building, floor));
  if (fit) fitFloor(floor);
  mountedFloorId = floorId;
  corrections?.drawMarks();
  markupPanel?.draw();
  // `?debug=walk` shows what directions take to be walkable: free floor, walls and doorways.
  if (debugWalk) svg.firstElementChild!.appendChild(renderWalkDebug(building, floor));
}

const debugWalk = new URLSearchParams(window.location.search).get('debug') === 'walk';

/** Draw the current route's walk on the mounted floor (replacing the last one drawn). */
function drawRoute() {
  svg.querySelector('.route')?.remove();
  const request = store.get().route;
  const route = request && planRoute(building, request);
  if (route && mountedFloorId) svg.firstElementChild?.appendChild(renderRoute(route, mountedFloorId, floorLabel));
  return route ?? null;
}

function fitFloor(floor: Floor) {
  // Fit the whole footprint, including detached blocks (e.g. Level 1's Southwest block),
  // and the stretch of street in front of it (its name is drawn there).
  const footprint = bbox([floor.outline, ...(floor.islands ?? [])].flat());
  panzoom.fit(pad(unionBox(footprint, ...building.streets?.map((s) => streetBox(s, footprint)) ?? []), 24));
}

function syncSpaceClasses(selectedId: string | null, categories: Set<SpaceCategory>, ends: string[]) {
  svg.querySelectorAll<SVGGElement>('[data-space-id]').forEach((g) => {
    const id = g.dataset.spaceId!;
    const space = building.spaces.find((s) => s.id === id)!;
    g.classList.toggle('is-selected', id === selectedId);
    g.classList.toggle('is-route-end', ends.includes(id));
    g.classList.toggle('is-dimmed', isFilteredOut(space, categories));
  });
}

svg.addEventListener('click', (e) => {
  if (corrections?.handleMapClick(e)) return; // picking a room or a point for a correction
  if (markupPanel?.handleMapClick(e)) return; // a markup tool is in hand
  const placeId = placeIdFromEvent(e);
  if (placeId) return pickPlace(placeId);
  const id = spaceIdFromEvent(e);
  if (id) pickSpace(id);
});

/** The marked place (a water fountain, a waste station) under a click, if any. */
function placeIdFromEvent(e: MouseEvent): string | null {
  let target = e.target as Element | null;
  if (target instanceof SVGSVGElement) target = document.elementFromPoint(e.clientX, e.clientY);
  return target?.closest<SVGElement>('[data-place-id]')?.dataset.placeId ?? null;
}

/** A marked place chosen on the map: an end of the open route, else directions to it from the main entrance. */
function pickPlace(id: string) {
  if (directions?.pickPlace(id)) return;
  const start = findPlace(building, MAIN_ENTRANCE_ID);
  if (start) store.set({ route: { from: start.id, to: id, stepFree: false, card: false }, selectedSpaceId: null });
}

/** A room chosen on the map: an end of the route while directions are open, else the room to show. */
function pickSpace(id: string) {
  const space = building.spaces.find((sp) => sp.id === id);
  if (space && directions?.pick(space)) return;
  store.set({ selectedSpaceId: id });
}
svg.addEventListener('keydown', (e) => {
  if (e.key !== 'Enter' && e.key !== ' ') return;
  const id = spaceIdFromEvent(e);
  if (id) {
    pickSpace(id);
    e.preventDefault();
  }
});
svg.addEventListener('pointerover', (e) => {
  const id = spaceIdFromEvent(e);
  if (id !== store.get().hoveredSpaceId) store.set({ hoveredSpaceId: id });
});
svg.addEventListener('pointerleave', () => store.set({ hoveredSpaceId: null }));

// ---- Tooltip --------------------------------------------------------------
const tooltip = $('#tooltip');
svg.addEventListener('pointermove', (e) => {
  const id = store.get().hoveredSpaceId;
  if (!id) return;
  tooltip.style.transform = `translate(${e.clientX + 14}px, ${e.clientY + 14}px)`;
});

// ---- Controls -------------------------------------------------------------
const floorSwitcher = mountFloorSwitcher($('#floors'), building.floors, store);
mountFilters($('#filters'), store);
mountPanel($('#panel'), building, store);
// Rooms the markup changes are drawn again where they are (before the panels redraw over them).
const roomMarks = () => JSON.stringify(markup.all().filter((m) => m.kind === 'space' || m.kind === 'outline'));
let roomsDrawn = roomMarks();
markup.subscribe(() => {
  const now = roomMarks();
  if (now === roomsDrawn) return;
  roomsDrawn = now;
  applyMarkup(building);
  if (!mountedFloorId) return;
  mountFloor(mountedFloorId, false);
  const s = store.get();
  syncSpaceClasses(s.selectedSpaceId, s.categories, s.route ? [s.route.from, s.route.to] : []);
});
directions = mountDirections($('#directions'), { building, store, floorLabel });
markupPanel = mountMarkup($('#markup'), {
  store,
  building,
  svg,
  floorLabel,
  show: (box) => panzoom.fit(pad(box, 160)),
});
// What is marked changes what is walkable: draw the open route again.
markup.subscribe(() => {
  const route = drawRoute();
  floorSwitcher.markRoute(new Set(route?.legs.map((l) => l.floorId)));
});
corrections = mountCorrections($('#corrections'), {
  button: $<HTMLButtonElement>('#corrections-btn'),
  store,
  building,
  svg,
  floorLabel,
  // the markup tools are reached from the corrections panel, and take its place
  onMarkup: () => markupPanel?.toggle(true),
});
$('#corrections-btn').addEventListener('click', () => markupPanel?.toggle(false));
mountSearchBox($('#search'), {
  spaces: building.spaces.filter((s) => s.category !== 'circulation'),
  floorLabel,
  onPick: (space) => store.set({ floorId: space.floorId, selectedSpaceId: space.id, route: null }),
});

const zoomBy = (factor: number) => {
  panzoom.zoomBy(factor);
  announce(`Zoom ${Math.round(panzoom.zoom() * 100)}%`);
};
$('#zoom-in').addEventListener('click', () => zoomBy(1.4));
$('#zoom-out').addEventListener('click', () => zoomBy(1 / 1.4));
$('#zoom-fit').addEventListener('click', () => {
  if (store.get().selectedSpaceId) store.set({ selectedSpaceId: null });
  else fitFloor(building.floors.find((f) => f.id === store.get().floorId)!);
});

// ---- Dialogs and keyboard shortcuts ----------------------------------------
const aboutDialog = $<HTMLDialogElement>('#about');
const shortcutsDialog = $<HTMLDialogElement>('#shortcuts');
setupDialog(aboutDialog);
setupDialog(shortcutsDialog);
// INFO.md (about the building) is shown in the About dialog and HELP.md (how to use the map)
// under the keyboard shortcuts; both are rendered at build time.
$('#about-info').innerHTML = renderMarkdown(infoMarkdown).html;
const help = mountShortcutsDialog(shortcutsDialog, renderMarkdown(helpMarkdown).html);
$('#shortcuts-btn').addEventListener('click', help.toggle);
$('#about-btn').addEventListener('click', () => openDialog(aboutDialog));
$('#about-shortcuts').addEventListener('click', () => {
  aboutDialog.close();
  help.toggle();
});

const spaceElement = (id: string) => svg.querySelector<SVGGElement>(`[data-space-id="${CSS.escape(id)}"]`);

/** Focus a room on the map, panning just enough to show it; the room's label is read out. */
function focusSpace(space: Space) {
  const g = spaceElement(space.id);
  if (!g) return;
  panzoom.panToInclude(bbox(space.polygon));
  g.focus({ preventScroll: true });
}

/** The room keyboard navigation starts from: the focused room, else the selected one. */
function currentSpace(): Space | null {
  const focused = document.activeElement?.closest<SVGGElement>('[data-space-id]');
  const id = focused && svg.contains(focused) ? focused.dataset.spaceId! : store.get().selectedSpaceId;
  const space = id ? building.spaces.find((sp) => sp.id === id) : null;
  return space && space.floorId === store.get().floorId ? space : null;
}

function moveFocus(dir: Direction) {
  const { floorId, categories } = store.get();
  const current = currentSpace();
  // Rooms only: corridors and the atrium are landmarks to walk across, not stops.
  const candidates = building.spaces
    .filter((sp) => sp.floorId === floorId && sp !== current && sp.category !== 'circulation' && !isFilteredOut(sp, categories))
    .map((sp) => ({ item: sp, box: bbox(sp.polygon), centre: centroid(sp.polygon) }));
  let next: Space | null;
  if (current) {
    next = nearestInDirection(centroid(current.polygon), bbox(current.polygon), candidates, dir);
  } else {
    // Nothing to start from: pick up at the middle of what is on screen.
    const v = panzoom.view();
    next = nearestTo({ x: v.x + v.width / 2, y: v.y + v.height / 2 }, candidates);
  }
  if (!next) {
    announce(current ? `No rooms further ${dir} from ${current.name}` : 'No rooms on this floor match the filters');
    return;
  }
  focusSpace(next);
}

mountShortcuts({
  focusSearch() {
    const input = $<HTMLInputElement>('#search .search__input');
    input.focus();
    input.select();
  },
  zoomIn: () => zoomBy(1.4),
  zoomOut: () => zoomBy(1 / 1.4),
  goToFloor(floorId) {
    if (!building.floors.some((f) => f.id === floorId)) return;
    const s = store.get();
    if (s.floorId !== floorId || s.selectedSpaceId) store.set({ floorId, selectedSpaceId: null, hoveredSpaceId: null });
    // The pressed floor button announces the new floor; the panel reads its summary.
    floorSwitcher.focus(floorId);
  },
  moveFocus,
  clearSelection() {
    if (store.get().route) {
      store.set({ route: null }); // Escape leaves directions
      announce('Directions closed');
      return true;
    }
    const id = store.get().selectedSpaceId;
    if (!id) return false;
    store.set({ selectedSpaceId: null });
    // "Back to floor" leaves the details panel, so hand focus to the room on the map.
    const space = building.spaces.find((sp) => sp.id === id);
    if (space) focusSpace(space);
    return true;
  },
  toggleHelp: help.toggle,
});

// ---- Wire state → view ----------------------------------------------------
store.subscribe((s, prev) => {
  const floorChanged = s.floorId !== mountedFloorId;
  if (floorChanged) mountFloor(s.floorId);

  syncSpaceClasses(s.selectedSpaceId, s.categories, s.route ? [s.route.from, s.route.to] : []);

  const routeChanged = s.route !== prev.route || prev === s;
  if (routeChanged || floorChanged) {
    const route = drawRoute();
    floorSwitcher.markRoute(new Set(route?.legs.map((l) => l.floorId)));
    // Show the route's walk on this floor; a floor it skips (or directions closing) shows the whole floor.
    const box = route && routeBox(route, s.floorId);
    if (box) panzoom.fit(pad(box, 140));
    else if (!floorChanged && !s.selectedSpaceId && prev !== s) fitFloor(building.floors.find((f) => f.id === s.floorId)!);
  }

  if (s.route) {
    // directions own the view
  } else if (s.selectedSpaceId && (floorChanged || s.selectedSpaceId !== prev.selectedSpaceId)) {
    const space = building.spaces.find((sp) => sp.id === s.selectedSpaceId);
    // A room opened from a link (the first run, `prev === s`) is shown with its surroundings,
    // so the highlighted room is recognisable in its wing; a click goes in close.
    if (space) panzoom.fit(pad(bbox(space.polygon), prev === s ? 420 : 120));
  } else if (!s.selectedSpaceId && prev.selectedSpaceId) {
    fitFloor(building.floors.find((f) => f.id === s.floorId)!);
  }

  const hovered = s.hoveredSpaceId ? building.spaces.find((sp) => sp.id === s.hoveredSpaceId) : null;
  tooltip.hidden = !hovered;
  if (hovered) tooltip.textContent = spaceTitle(hovered);
});
