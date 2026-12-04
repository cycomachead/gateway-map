import type { Building, Space } from '../data/types';
import type { RouteRequest, Store } from '../state';
import { findPlace, NEAREST, otherPlaces, type Place } from '../wayfinding/places';
import { markup } from '../markup/store';
import { planRoute } from '../wayfinding/plan';
import type { Route, RouteLeg } from '../wayfinding/route';
import { announce } from './announce';
import { esc } from './html';
import { occupantNames } from './names';
import { mountSearchBox } from './search';

type End = 'from' | 'to';

/** "about 150 ft": distances are estimates off the plan, so they are rounded to match. */
export function feet(metres: number): string {
  const ft = metres * 3.281;
  if (ft < 15) return 'a few steps';
  return `about ${Math.round(ft / (ft < 100 ? 5 : 10)) * (ft < 100 ? 5 : 10)} ft`;
}

const minutes = (m: number) => (m < 1 ? 'under a minute' : `about ${Math.round(m)} min`);

/** "the Northeast elevators" for any car of the bank; a stair keeps its name. */
const connectorName = (kind: 'stairs' | 'elevator', name: string) =>
  kind === 'elevator' ? `the ${name.replace(/ Elevator \d+$/, '')} elevators` : `the ${name}`;

const placeName = (place: Place) => {
  const who = place.space ? occupantNames(place.space) : '';
  return who ? `${place.name} (${who})` : place.name;
};

export interface Step {
  /** The floor the step is shown on. */
  floorId: string;
  text: string;
}

/** The route as sentences, one walk or one stair/elevator ride each. */
export function describe(route: Route, floorLabel: (id: string) => string, levelOf: (id: string) => number): Step[] {
  const steps: Step[] = [];
  route.legs.forEach((leg: RouteLeg, i) => {
    const start = i === 0 ? `From ${placeName(route.from)}, walk` : 'Walk';
    const via = (leg.outdoors ? ', going outside and back in through two sets of doors,' : '') + (leg.through.length ? ` through ${leg.through.slice(0, 2).join(' and ')}` : '');
    const dest = leg.then.kind === 'arrive' ? placeName(route.to) : connectorName(leg.then.kind, leg.then.name);
    if (leg.metres >= 1 || leg.then.kind === 'arrive') {
      steps.push({ floorId: leg.floorId, text: `${start} ${feet(leg.metres)}${via} to ${dest}.` });
    }
    if (leg.then.kind !== 'arrive') {
      const up = levelOf(leg.then.toFloorId) > levelOf(leg.floorId);
      const floors = Math.abs(levelOf(leg.then.toFloorId) - levelOf(leg.floorId));
      const to = floorLabel(leg.then.toFloorId) === 'LL' ? 'the Lower Level' : `Floor ${floorLabel(leg.then.toFloorId)}`;
      steps.push({
        floorId: leg.then.toFloorId,
        text:
          leg.then.kind === 'elevator'
            ? `Take the elevator ${up ? 'up' : 'down'} to ${to}.`
            : `Take the stairs ${up ? 'up' : 'down'} ${floors === 1 ? 'one floor' : `${floors} floors`} to ${to}.`,
      });
    }
  });
  return steps;
}

export interface DirectionsOptions {
  building: Building;
  store: Store;
  floorLabel: (floorId: string) => string;
}

/**
 * The directions panel: a From and a To field (type a room number or a name, or click a room on
 * the map to fill the highlighted one), a step-free switch, and the route as a list of steps
 * that double as floor buttons. Shown in place of the room panel while `state.route` is set.
 */
export function mountDirections(root: HTMLElement, { building, store, floorLabel }: DirectionsOptions) {
  const levelOf = (id: string) => building.floors.find((f) => f.id === id)?.level ?? 0;
  // Entrances, marked amenities and "the nearest ..." join the rooms in the two fields' search,
  // as stand-in spaces. Rebuilt when the markup changes (the array is shared with the fields).
  const rooms = building.spaces.filter((s) => s.name !== 'Room');
  const searchable: Space[] = [];
  const refreshSearchable = () => {
    const others: Space[] = otherPlaces(building, floorLabel).map((p) => ({
      id: p.id,
      name: p.name,
      floorId: p.floorId,
      category: 'circulation',
      polygon: [],
      tags: ['entrance', 'exit', 'door', 'water', 'fountain', 'bottle', 'trash', 'recycling', 'compost', 'restroom', 'nearest'].filter((t) => p.name.toLowerCase().includes(t) || (t === 'door' && /entrance/i.test(p.name))),
    }));
    searchable.splice(0, searchable.length, ...others, ...rooms);
  };
  refreshSearchable();

  root.innerHTML = `
    <div class="panel__eyebrow">Directions</div>
    <h2 class="panel__title" id="directions-title" tabindex="-1"></h2>
    <div class="route-form">
      <div class="route-field" data-end="from"><span class="route-field__badge" aria-hidden="true">A</span><div class="route-field__box"></div></div>
      <div class="route-field" data-end="to"><span class="route-field__badge" aria-hidden="true">B</span><div class="route-field__box"></div></div>
      <button type="button" class="ctl route-swap" data-action="swap" aria-label="Swap start and destination" title="Swap start and destination">⇅</button>
    </div>
    <p class="route-hint"></p>
    <div class="route-nearest" role="group" aria-label="Go to the nearest">
      <span>Nearest:</span>
      <button type="button" class="btn btn--toggle" data-nearest="nearest-water">Water</button>
      <button type="button" class="btn btn--toggle" data-nearest="nearest-trash">Trash / recycling</button>
      <button type="button" class="btn btn--toggle" data-nearest="nearest-restroom">Restroom</button>
    </div>
    <label class="route-option"><input type="checkbox" data-action="step-free" /> Avoid stairs (elevators only)</label>
    <label class="route-option"><input type="checkbox" data-action="card" /> I have a key card (fare gates)</label>
    <div class="route-result"></div>
    <button type="button" class="btn" data-action="close">Close directions</button>
  `;
  const title = root.querySelector<HTMLElement>('#directions-title')!;
  const hint = root.querySelector<HTMLElement>('.route-hint')!;
  const result = root.querySelector<HTMLElement>('.route-result')!;
  const stepFree = root.querySelector<HTMLInputElement>('[data-action="step-free"]')!;
  const card = root.querySelector<HTMLInputElement>('[data-action="card"]')!;
  /** The end a click on the map fills: the start, until the destination's field is focused. */
  let active: End = 'from';

  const update = (patch: Partial<RouteRequest>) => {
    const s = store.get();
    if (!s.route) return;
    const route = { ...s.route, ...patch };
    // Stay on the floor being looked at when the new route touches it; else show where it starts.
    const planned = planRoute(building, route);
    const onRoute = planned?.legs.some((l) => l.floorId === s.floorId);
    const start = findPlace(building, route.from);
    store.set({ route, ...(onRoute || !start ? {} : { floorId: start.floorId }) });
  };

  const setEnd = (end: End, id: string) => {
    const route = store.get().route;
    if (!route) return;
    const other = end === 'from' ? route.to : route.from;
    // Picking the other end's place swaps the two, so the route never runs from a room to itself.
    if (id === other) update({ from: route.to, to: route.from });
    else update({ [end]: id });
  };

  const inputs = {} as Record<End, HTMLInputElement>;
  for (const end of ['from', 'to'] as End[]) {
    const field = root.querySelector<HTMLElement>(`.route-field[data-end="${end}"]`)!;
    const box = mountSearchBox(field.querySelector<HTMLElement>('.route-field__box')!, {
      spaces: searchable,
      floorLabel,
      label: end === 'from' ? 'Start' : 'Destination',
      placeholder: end === 'from' ? 'From: room, person or entrance' : 'To: room or person',
      onPick: (space) => setEnd(end, space.id),
    });
    inputs[end] = box.input;
    box.input.addEventListener('focus', () => {
      active = end;
      box.input.select();
      syncActive();
    });
    // Leaving a field without picking puts its place's name back.
    box.input.addEventListener('blur', () => {
      const route = store.get().route;
      const place = route && findPlace(building, route[end]);
      if (place) box.input.value = place.name;
    });
  }

  function syncActive() {
    for (const end of ['from', 'to'] as End[]) {
      root.querySelector(`.route-field[data-end="${end}"]`)!.classList.toggle('is-active', end === active);
    }
    hint.innerHTML = `Click a room on the map to set the <strong>${active === 'from' ? 'start' : 'destination'}</strong>, or type a room number or a name above.`;
  }

  root.addEventListener('click', (e) => {
    const t = (e.target as HTMLElement).closest<HTMLElement>('[data-action],[data-floor-id],[data-nearest]');
    if (!t) return;
    const route = store.get().route;
    if (t.dataset.nearest) {
      if (findPlace(building, t.dataset.nearest)) setEnd('to', t.dataset.nearest);
      else announce(`No ${NEAREST[t.dataset.nearest as keyof typeof NEAREST].replace('Nearest ', '')} is marked on the map yet.`);
      return;
    }
    if (t.dataset.action === 'close') store.set({ route: null });
    else if (t.dataset.action === 'swap' && route) update({ from: route.to, to: route.from });
    else if (t.dataset.floorId) store.set({ floorId: t.dataset.floorId });
  });
  stepFree.addEventListener('change', () => update({ stepFree: stepFree.checked }));
  card.addEventListener('change', () => update({ card: card.checked }));

  function renderResult(request: RouteRequest, floorId: string) {
    const from = findPlace(building, request.from);
    const to = findPlace(building, request.to);
    const planned = planRoute(building, request);
    // "Nearest restroom" names the one the route found.
    const dest = planned?.to ?? to;
    title.textContent = dest ? `To ${dest.name}` : 'Directions';
    for (const chip of root.querySelectorAll<HTMLElement>('[data-nearest]')) {
      chip.setAttribute('aria-pressed', String(chip.dataset.nearest === request.to));
      chip.toggleAttribute('disabled', !findPlace(building, chip.dataset.nearest));
    }
    card.checked = request.card;
    inputs.from.value = from?.name ?? '';
    inputs.to.value = to?.name ?? '';
    stepFree.checked = request.stepFree;
    const route = planned;
    if (!route) {
      result.innerHTML = `<p class="route-none">No route found${request.stepFree ? ' without stairs' : ''}${request.card ? '' : ' without a key card'} between these two places on the plans.</p>`;
      return null;
    }
    const steps = describe(route, floorLabel, levelOf);
    const floors = [...new Set(route.legs.map((l) => l.floorId))].map((id) => floorLabel(id));
    result.innerHTML = `
      <p class="route-summary"><strong>${esc(minutes(route.minutes))}</strong> · ${esc(feet(route.metres))}${
        floors.length > 1 ? ` · Floor ${esc(floors[0])} to ${esc(floors[floors.length - 1])}` : ` · Floor ${esc(floors[0])}`
      }</p>
      <ol class="route-steps">${steps
        .map(
          (s) => `<li><button type="button" class="route-step" data-floor-id="${esc(s.floorId)}"${s.floorId === floorId ? ' aria-current="true"' : ''}>
            <span class="route-step__floor">${esc(floorLabel(s.floorId))}</span><span>${esc(s.text)}</span></button></li>`,
        )
        .join('')}</ol>
      ${route.notes.map((n) => `<p class="route-note">${esc(n)}</p>`).join('')}
      <p class="route-note">Routes are worked out from the floor plans and have not been walked: doors may be locked and distances are estimates.</p>
    `;
    return { route, steps };
  }

  store.subscribe((s, prev) => {
    root.hidden = !s.route;
    if (!s.route) return;
    const opened = !prev.route || prev === s;
    if (opened) {
      active = 'from';
      syncActive();
    }
    if (!opened && s.route === prev.route && s.floorId === prev.floorId) return;
    const shown = renderResult(s.route, s.floorId);
    if (s.route !== prev.route || opened) {
      announce(shown ? `Directions to ${shown.route.to.name}: ${minutes(shown.route.minutes)}, ${shown.steps.length} steps.` : 'No route found.');
    }
    // Opened from a room's Directions button: the panel it sat in is gone, so move focus here.
    if (opened && prev !== s) title.focus();
  });

  // The markup changes routes and what can be searched for: show the open route afresh.
  markup.subscribe(() => {
    refreshSearchable();
    const s = store.get();
    if (s.route) renderResult(s.route, s.floorId);
  });

  return {
    /** A place picked on the map (a marked water fountain) becomes the highlighted end. */
    pickPlace(id: string): boolean {
      if (!store.get().route) return false;
      setEnd(active, id);
      return true;
    },
    /** A room clicked on the map while directions are open becomes the highlighted end. */
    pick(space: Space): boolean {
      if (!store.get().route) return false;
      setEnd(active, space.id);
      return true;
    },
  };
}
