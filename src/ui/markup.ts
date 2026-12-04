import type { Building, Point, Space } from '../data/types';
import { CATEGORY_LABELS, SPACE_CATEGORIES } from '../data/types';
import { UNDERLAYS } from '../data/underlays';
import { bbox, centroid, flatten, toPath, type BBox } from '../map/geometry';
import { spaceIdFromEvent } from '../map/render';
import { tracedRing, tracedRingCount, tracedSpace } from '../markup/apply';
import { AMENITY_LABELS, markup, outlineId, type Mark, type MarkKind, type OutlineMark, type SpaceMark } from '../markup/store';
import type { Store } from '../state';
import { feetOnPlan, isElevator } from '../wayfinding/grid';
import { entrances } from '../wayfinding/places';
import { connectors, gridFor } from '../wayfinding/route';
import { announce } from './announce';
import { esc } from './html';
import { openEmail, openIssue } from './issue';

type Tool = 'browse' | 'edit' | 'outline' | 'room' | 'door' | 'wall' | 'water' | 'trash' | 'entrance' | 'stop' | 'measure';

/** The tools, as the panel lists them: a swatch like the mark it leaves on the map, a name, and what a click does. */
const TOOLS: { id: Tool; group: 'Use' | 'Add'; label: string; glyph: string; hint: string }[] = [
  { id: 'edit', group: 'Use', label: 'Select and edit', glyph: '↖', hint: 'Click a room, a door, an entrance or a mark to name it, describe it or reshape it.' },
  { id: 'outline', group: 'Use', label: 'Building outline', glyph: '⬠', hint: 'Drag the corners of the building\'s outline on this floor; click a + on an edge to add a corner, right-click a corner to remove it.' },
  { id: 'room', group: 'Add', label: 'New room', glyph: '', hint: 'Click each corner in turn, then click the first corner again (or press Enter) to close the room. Backspace takes back the last corner; Esc gives up.' },
  { id: 'door', group: 'Add', label: 'Door', glyph: '', hint: 'Click where a door is. It snaps to the nearest wall.' },
  { id: 'wall', group: 'Add', label: 'Wall or barrier', glyph: '', hint: 'Click its two ends: a wall, a railing, planting, anything nobody walks through.' },
  { id: 'water', group: 'Add', label: 'Water fountain', glyph: '💧', hint: 'Click where a fountain or bottle filler is. (Kitchens already count as having one.)' },
  { id: 'trash', group: 'Add', label: 'Trash / recycling / compost', glyph: '♻', hint: 'Click where a waste station is.' },
  { id: 'entrance', group: 'Add', label: 'Entrance', glyph: '', hint: 'Click on the outside wall where an entrance the map lacks is.' },
  { id: 'stop', group: 'Add', label: 'Stair or elevator landing', glyph: '≡', hint: 'Click a landing the map lacks and name it; the same name on another floor joins the two.' },
  { id: 'measure', group: 'Add', label: 'Measured length', glyph: '', hint: 'Click the two ends of a length you measured in the building, then enter it in feet.' },
  { id: 'browse', group: 'Use', label: 'Try the map', glyph: '☞', hint: 'Marking is paused: open rooms and get directions against what you have marked.' },
];

const SVG_NS = 'http://www.w3.org/2000/svg';
const UNDERLAY_KEY = 'gateway-map:markup-underlay';

function el<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number> = {}): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

const round = <T extends Point>(p: T): T => ({ ...p, x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 });

/** The things that can be ticked for each kind of mark. */
const FLAGS: Partial<Record<MarkKind, [field: string, label: string][]>> = {
  door: [['card', 'Needs a key card'], ['auto', 'Opens automatically'], ['steps', 'Has a step or stairs']],
  swing: [['card', 'Needs a key card'], ['auto', 'Opens automatically'], ['steps', 'Has a step or stairs'], ['removed', 'Not a door']],
  entrance: [['checked', 'Checked in the building'], ['main', 'Main entrance'], ['card', 'Needs a key card'], ['auto', 'Opens automatically'], ['steps', 'Has a step or stairs'], ['closed', 'Never open']],
  space: [
    ['open', 'Open floor (no walls)'],
    ['hole', 'Hole in the floor'],
    ['card', 'Key card only'],
    ['closed', 'Not for getting around'],
    ['steps', 'Steps inside (not step-free)'],
    ['water', 'Has a water fountain'],
    ['trash', 'Has trash / recycling'],
    ['hidden', 'Leave off the map'],
    ['checked', 'Checked in the building'],
  ],
  stop: [['lift', 'Elevator (not stairs)']],
};

export interface MarkupOptions {
  store: Store;
  building: Building;
  svg: SVGSVGElement;
  floorLabel: (id: string) => string;
  /** Bring a part of the map into view. */
  show: (box: BBox) => void;
}

/**
 * The Markup panel: tools for marking on the map what the plans do not say and correcting what
 * the map has wrong (see `src/markup/store.ts`), with the CAD plan shown underneath to mark
 * from. Everything marked takes effect at once; Export gives the JSON to publish.
 */
export function mountMarkup(root: HTMLElement, opts: MarkupOptions) {
  const { store, building, svg, floorLabel, show } = opts;
  const app = document.querySelector<HTMLElement>('.app');
  let open = false;
  let tool: Tool = 'edit';
  /** What the editor shows: `mark:<id>`, `swing:<id>`, `entrance:<id>` or `space:<id>`. */
  let selected: string | null = null;
  /** The corner of the selected room's outline that is picked (to delete it). */
  let vertex: number | null = null;
  let pending: Point | null = null;
  /** The corners clicked so far of a room being drawn. */
  let drawing: Point[] = [];
  let underlay = Number(localStorage.getItem(UNDERLAY_KEY) ?? 70);
  let exportOpen = false;
  /** The checklist row being worked through with "Next", if any. */
  let guide: string | null = null;
  /** Whether an Add tool stays in hand after placing (to place several), or hands back to Select. */
  let keep = false;
  const menu = document.createElement('div');
  menu.className = 'ctx-menu';
  menu.setAttribute('role', 'menu');
  menu.setAttribute('aria-label', 'Markup actions');
  menu.hidden = true;
  document.body.appendChild(menu);
  /** What the open menu's items do, by index. */
  let menuActions: (() => void)[] = [];

  const floorId = () => store.get().floorId;

  /** The mark behind a selection: the stored one, or a blank one for a plan door, entrance or room not yet marked. */
  function subject(ref: string | null): Mark | null {
    if (!ref) return null;
    const [type, id] = [ref.slice(0, ref.indexOf(':')), ref.slice(ref.indexOf(':') + 1)];
    const stored = markup.get(id);
    if (stored) return stored;
    if (type === 'swing') {
      const fid = id.slice(0, id.indexOf('@'));
      const at = gridFor(building, fid).swingAt.get(id);
      return at ? { id, kind: 'swing', floorId: fid, at: round(at) } : null;
    }
    if (type === 'entrance') {
      const e = entrances(building).find((x) => x.id === id);
      return e ? { id, kind: 'entrance', floorId: e.floorId } : null;
    }
    if (type === 'space') {
      const s = tracedSpace(id);
      return s ? { id, kind: 'space', floorId: s.floorId } : null;
    }
    if (type === 'outline') {
      const m = /^outline-(.+)-(\d+)$/.exec(id);
      return m && tracedRing(m[1], Number(m[2])) ? { id, kind: 'outline', floorId: m[1], ring: Number(m[2]) } : null;
    }
    return null;
  }

  /** Marks that describe something of the map's (a plan door, a room, a plan entrance): cleared, never deleted. */
  const describes = (mark: Mark) => mark.kind === 'swing' || (mark.kind === 'space' && !mark.added) || mark.kind === 'outline' || (mark.kind === 'entrance' && !mark.at);

  /** Store a mark; one that only restates the map (nothing ticked, named or noted) is dropped instead. */
  function put(mark: Mark) {
    const says = Object.entries(mark).some(([k, v]) => !['id', 'kind', 'floorId', 'at', 'ring'].includes(k) && v !== undefined && v !== false && v !== '');
    if (describes(mark) && !says) markup.remove(mark.id);
    else markup.put(mark);
  }

  function title(mark: Mark): string {
    switch (mark.kind) {
      case 'door': return 'Door (added)';
      case 'swing': return 'Door (from the plan)';
      case 'entrance': return entrances(building).find((e) => e.id === mark.id)?.name ?? 'Entrance';
      case 'wall': return 'Wall or barrier';
      case 'water':
      case 'trash': return AMENITY_LABELS[mark.kind];
      case 'space': {
        const s = tracedSpace(mark.id);
        const name = mark.name?.trim() || s?.name || mark.id;
        return name === 'Room' ? (mark.added ? 'New room' : `Unnumbered room (${mark.id})`) : name;
      }
      case 'stop': return mark.name ? `${mark.lift ? 'Elevator' : 'Stair'}: ${mark.name}` : 'Stair or elevator landing';
      case 'measure': return 'Measured length';
      case 'outline': return mark.ring ? `Outline of detached block ${mark.ring}` : 'Building outline';
    }
  }

  function summary(mark: Mark): string {
    const m = mark as unknown as Record<string, unknown>;
    const said = (FLAGS[mark.kind] ?? []).filter(([f]) => m[f]).map(([, label]) => label.toLowerCase());
    if (mark.kind === 'space') {
      if (mark.occupants) said.push(`occupants: ${mark.occupants.join(', ') || 'none'}`);
      if (mark.category) said.push(CATEGORY_LABELS[mark.category as keyof typeof CATEGORY_LABELS] ?? mark.category);
      if (mark.polygon) said.push(mark.added ? 'drawn by hand' : 'reshaped');
    }
    if (mark.kind === 'outline' && mark.polygon) said.push('redrawn');
    if (mark.checked) said.push('checked');
    if (mark.kind === 'measure' && mark.feet) said.push(`${mark.feet} ft`);
    if (mark.note) said.push(mark.note);
    return said.join(' · ');
  }

  /** The outline being edited: the hand-drawn one if there is one, else the traced one. */
  type Shaped = SpaceMark | OutlineMark;
  const isShaped = (mark: Mark | null | undefined): mark is Shaped => mark?.kind === 'space' || mark?.kind === 'outline';
  const outlineOf = (mark: Shaped): Point[] =>
    mark.polygon ?? (mark.kind === 'space' ? tracedSpace(mark.id)?.polygon : tracedRing(mark.floorId, mark.ring)) ?? [];

  function editor(): string {
    const mark = subject(selected);
    if (!mark) {
      return tool === 'edit' ? '<p class="markup__empty">Nothing selected. Click a room, a blue door dot, a green entrance ring or one of your marks on the map.</p>' : '';
    }
    const m = mark as unknown as Record<string, unknown>;
    const stored = !!markup.get(mark.id);
    const text = (field: string, label: string, value: string, placeholder: string) =>
      `<label class="markup__field">${esc(label)}<input type="text" data-text="${field}" value="${esc(value)}" placeholder="${esc(placeholder)}" /></label>`;
    const parts: string[] = [];
    if (mark.kind === 'space') {
      const traced = tracedSpace(mark.id);
      parts.push(text('name', 'Name', mark.name ?? '', traced?.name === 'Room' ? 'e.g. Mail room' : `${traced?.name ?? ''} (leave empty to keep)`));
      parts.push(text('occupants', 'Occupants (separate with commas)', (mark.occupants ?? traced?.occupants ?? []).join(', '), 'Nobody listed'));
      const cat = mark.category ?? traced?.category ?? '';
      parts.push(`<label class="markup__field">Kind of room<select data-text="category">${SPACE_CATEGORIES.map(
        (c) => `<option value="${c}" ${c === cat ? 'selected' : ''}>${esc(CATEGORY_LABELS[c])}${c === traced?.category ? ' (as traced)' : ''}</option>`,
      ).join('')}</select></label>`);
    }
    if (mark.kind === 'entrance') parts.push(text('name', 'Name', mark.name ?? '', 'e.g. Hearst entrance'));
    if (mark.kind === 'stop') parts.push(text('name', 'Name (the same on every floor it serves)', mark.name, 'e.g. Atrium stair'));
    if (mark.kind === 'measure') {
      parts.push(`<p class="markup__fact">On the plan: ${feetOnPlan(mark.a, mark.b).toFixed(1)} ft</p>
        <label class="markup__field">Measured in the building (ft)<input type="number" min="0" step="0.1" data-text="feet" value="${esc(String(mark.feet ?? ''))}" /></label>`);
    }
    const flags = FLAGS[mark.kind] ?? [];
    if (flags.length) {
      parts.push(`<div class="markup__flags" role="group" aria-label="What is true of it">${flags
        .map(([f, label]) => `<label class="markup__flag"><input type="checkbox" data-flag="${f}" ${m[f] ? 'checked' : ''} /><span>${esc(label)}</span></label>`)
        .join('')}</div>`);
    }
    parts.push(text('note', 'Note', mark.note ?? '', 'Anything else worth knowing'));
    if (mark.kind === 'outline' && tracedRingCount(mark.floorId) > 1) {
      parts.push(`<div class="corrections__tools">${Array.from({ length: tracedRingCount(mark.floorId) }, (_, r) =>
        `<button type="button" class="btn" data-ring="${r}" aria-pressed="${r === mark.ring}">${r ? `Detached block ${r}` : 'Main building'}</button>`).join('')}</div>`);
    }
    if (isShaped(mark) && !(mark.kind === 'space' && mark.hidden)) {
      const n = outlineOf(mark).length;
      parts.push(`<div class="markup__shape">
        <h4>Outline (${n} corners)</h4>
        <p class="corrections__hint">Drag a corner to move it; click a <b>+</b> on an edge to add one. Right-click a corner to square it to a right angle or remove it; right-click an edge to make it a smooth curve (then drag its purple handle to bend it) or straight again.</p>
        <div class="corrections__tools">
          <button type="button" class="btn" data-vertex-delete ${vertex !== null && n > 3 ? '' : 'disabled'}>Remove picked corner</button>
          <button type="button" class="btn" data-shape-reset ${mark.polygon && !(mark.kind === 'space' && mark.added) ? '' : 'disabled'}>Back to the traced outline</button>
        </div>
      </div>`);
    }
    const check = guide ? checklist().find((c) => c.id === guide) : undefined;
    const guided = check?.items?.find((i) => i.ref === selected);
    if (check && guided) {
      const left = check.items!.filter((i) => !i.done && i.ref !== selected).length;
      parts.unshift(`<p class="markup__ask"><strong>${esc(check.title)} (${check.done} of ${check.total} checked):</strong> ${esc(check.ask ?? check.detail)}</p>`);
      parts.push(`<div class="corrections__tools">
        ${check.ask ? `<button type="button" class="btn btn--primary" data-check-done>${guided.done ? 'Checked' : 'Mark as checked'}${left ? ', next' : ''}</button>` : ''}
        <button type="button" class="btn" data-check-next ${left ? '' : 'disabled'}>Skip to the next</button>
        <button type="button" class="btn" data-check-stop>Stop</button>
      </div>`);
    }
    if (stored) parts.push(`<button type="button" class="btn" data-delete>${describes(mark) ? 'Clear everything marked here' : 'Delete'}</button>`);
    return `
      <div class="markup__editor" data-ref="${esc(selected!)}">
        <h3 class="markup__subtitle">${esc(title(mark))} <small>Floor ${esc(floorLabel(mark.floorId))}</small></h3>
        ${parts.join('')}
      </div>`;
  }

  // ---- The checklist: what directions still need to be told -------------------
  interface Check {
    id: string;
    title: string;
    /** What to do about it, in a line. */
    detail: string;
    done: number;
    total: number;
    /** The things to look at one by one, when the row has them. */
    items?: { ref: string; floorId: string; done: boolean }[];
    /** The tool that answers it, when it is answered by placing something. */
    tool?: Tool;
    /** What to tick, shown in the editor while going through the row. */
    ask?: string;
  }

  function checklist(): Check[] {
    const all = entrances(building);
    const checked = (id: string) => !!markup.get(id)?.checked;
    const item = (type: string, id: string, fid: string) => ({ ref: `${type}:${id}`, floorId: fid, done: checked(id) });
    const ent = all.map((e) => item('entrance', e.id, e.floorId));
    const shafts = (kind: 'elevator' | 'stairs') =>
      connectors(building)
        .filter((c) => c.kind === kind)
        .map((c) => c.stops.find((st) => st.space)?.space)
        .filter((sp): sp is Space => !!sp)
        .map((sp) => item('space', sp.id, sp.floorId));
    const lifts = shafts('elevator');
    const stairs = shafts('stairs');
    const count = (items: { done: boolean }[]) => items.filter((i) => i.done).length;
    const todo = doorless();
    const measured = markup.all().some((m) => m.kind === 'measure' && (m.feet ?? 0) > 0);
    const lacking = (kind: 'water' | 'trash') =>
      building.floors.filter(
        (f) =>
          !markup.on(f.id).some((m) => m.kind === kind || (m.kind === 'space' && m[kind])) &&
          !(kind === 'water' && building.spaces.some((sp) => sp.floorId === f.id && /kitchen/i.test(sp.name))),
      );
    const floorsLacking = (kind: 'water' | 'trash') => {
      const none = lacking(kind);
      return { done: building.floors.length - none.length, detail: none.length ? `None marked on floor ${none.map((f) => f.label).join(', ')}.` : 'Every floor has one.' };
    };
    const main = all.filter((e) => e.main);
    return [
      { id: 'main', title: 'Main entrance', detail: main.length ? `Directions start at ${main.map((e) => e.name).join(' and ')}.` : 'Select the entrance visitors arrive at and tick Main entrance.', done: main.length ? 1 : 0, total: 1 },
      { id: 'entrances', title: 'Entrances', detail: 'For each: key card? opens automatically? a step? ever open?', done: count(ent), total: ent.length, items: ent,
        ask: 'Tick what is true of this entrance: needs a key card, opens automatically (a push button or a sensor), has a step or stairs, never open. Name it if people call it something.' },
      { id: 'elevators', title: 'Elevators', detail: 'For each: key card? can visitors use it?', done: count(lifts), total: lifts.length, items: lifts,
        ask: 'Tick Key card only if it needs a card, and Not for getting around if visitors cannot use it (a freight or service elevator).' },
      { id: 'stairs', title: 'Stairs', detail: 'For each: key card? open to walk between floors?', done: count(stairs), total: stairs.length, items: stairs,
        ask: 'Tick Key card only if a card is needed, and Not for getting around if it is an emergency stair or locks behind you.' },
      { id: 'doors', title: `Rooms with no door on Floor ${floorLabel(floorId())}`, detail: todo.length ? 'Directions guess a doorway for these (red rings): add the door, or mark the room open floor.' : 'Every room on this floor has a door.', done: 0, total: todo.length,
        items: todo.map((sp) => ({ ref: `space:${sp.id}`, floorId: sp.floorId, done: false })) },
      { id: 'scale', title: 'Distances', detail: measured ? 'A measured length sets the scale.' : 'Measure one long corridor in the building, so distances and times are right.', done: measured ? 1 : 0, total: 1, tool: 'measure' },
      { id: 'water', title: 'Water fountains', ...floorsLacking('water'), total: building.floors.length, tool: 'water' },
      { id: 'trash', title: 'Trash / recycling / compost', ...floorsLacking('trash'), total: building.floors.length, tool: 'trash' },
    ];
  }

  /** Bring something into view on its floor and select it. */
  function goTo(ref: string, fid: string) {
    if (fid !== floorId()) store.set({ floorId: fid, selectedSpaceId: null, hoveredSpaceId: null });
    tool = 'edit';
    const box = refBox(ref);
    if (box) show(box);
    select(ref);
  }

  /** Go to the next thing of a checklist row still to look at (after the one selected, wrapping round). */
  function next(id: string) {
    const check = checklist().find((c) => c.id === id);
    if (!check) return;
    guide = id;
    const items = check.items ?? [];
    const at = items.findIndex((i) => i.ref === selected);
    const order = [...items.slice(at + 1), ...items.slice(0, at + 1)];
    const to = order.find((i) => !i.done && i.ref !== selected) ?? null;
    if (to) return goTo(to.ref, to.floorId);
    if (check.tool && check.done < check.total) {
      tool = check.tool;
      pending = null;
    } else if (id === 'main' && !check.done) {
      const first = entrances(building)[0];
      if (first && first.floorId !== floorId()) store.set({ floorId: first.floorId, selectedSpaceId: null, hoveredSpaceId: null });
      tool = 'edit';
    } else {
      guide = null;
      announce(`${check.title}: nothing left to check`);
    }
    render();
    draw();
  }

  /** Rooms on this floor the plan draws no door for (a doorway was guessed), elevators aside. */
  function doorless(): Space[] {
    const grid = gridFor(building, floorId());
    const ids = [...grid.guessed.map((g) => g.spaceId), ...grid.sealed];
    return ids.map((id) => building.spaces.find((s) => s.id === id)).filter((s): s is Space => !!s && !isElevator(s));
  }

  function render() {
    root.hidden = !open;
    svg.classList.toggle('is-marking', open && tool !== 'browse');
    svg.classList.toggle('has-underlay', open && underlay > 0);
    // While marking, the panel has the sidebar to itself; "Try the map" brings the rest back under it.
    app?.classList.toggle('is-marking', open);
    app?.classList.toggle('is-marking-solo', open && tool !== 'browse');
    if (!open) return;
    const keep = root.querySelector('.markup__body')?.scrollTop ?? 0;
    const here = markup.on(floorId());
    const todo = doorless();
    const counts = new Map<string, number>();
    for (const m of markup.all()) counts.set(m.kind, (counts.get(m.kind) ?? 0) + 1);
    const names: Record<MarkKind, string> = { door: 'doors added', swing: 'plan doors described', entrance: 'entrances', wall: 'walls', water: 'water fountains', trash: 'waste stations', space: 'rooms', stop: 'landings', measure: 'lengths', outline: 'outlines redrawn' };
    const total = (Object.keys(names) as MarkKind[]).filter((k) => counts.get(k)).map((k) => `${counts.get(k)} ${names[k]}`).join(' · ');
    const outlining = tool === 'edit' && !!selected?.startsWith('outline:');
    const active = TOOLS.find((t) => t.id === (outlining ? 'outline' : tool))!;
    const palette =
      (['Use', 'Add'] as const)
        .map(
          (group) => `<div class="markup__group"><h3>${group === 'Use' ? 'Work with what is there' : 'Add to the map'}</h3><div class="markup__tools">${TOOLS.filter((t) => t.group === group)
            .map(
              (t) => `<button type="button" class="markup__tool" data-tool="${t.id}" aria-pressed="${t.id === 'outline' ? outlining : tool === t.id && !(t.id === 'edit' && outlining)}">
              <span class="markup__swatch markup__swatch--${t.id}" aria-hidden="true">${t.glyph}</span><span>${esc(t.label)}</span>
            </button>`,
            )
            .join('')}</div></div>`,
        )
        .join('') +
      `<p class="markup__hint" role="status"><strong>${esc(active.label)}:</strong> ${esc(pending ? 'now click the other end (Esc to cancel).' : drawing.length ? `${drawing.length} corner${drawing.length === 1 ? '' : 's'} so far. ${drawing.length >= 3 ? 'Click the green first corner (or press Enter) to close the room.' : 'Keep clicking corners.'}` : active.hint)}</p>` +
      (active.group === 'Add'
        ? `<label class="markup__keep"><input type="checkbox" data-keep ${keep ? 'checked' : ''} /> Keep placing: stay on this tool after each one (otherwise it goes back to Select)</label>`
        : '');
    root.innerHTML = `
      <div class="corrections__head">
        <h2 class="corrections__title">Markup</h2>
        <span class="markup__undo">
          <button type="button" class="btn" data-undo ${markup.canUndo() ? '' : 'disabled'} title="Undo (Ctrl+Z)">↶ Undo</button>
          <button type="button" class="btn" data-redo ${markup.canRedo() ? '' : 'disabled'} title="Redo (Ctrl+Shift+Z)">↷ Redo</button>
        </span>
        <button type="button" class="ctl ctl--round" data-close aria-label="Close markup">×</button>
      </div>
      <div class="markup__body">
        <p class="corrections__hint">Pick a tool, then click the map; right-click the map for a menu. What you mark changes the map and directions straight away, in this browser, until you export it.</p>
        <label class="markup__field markup__field--row">Architect's plan under the map
          <input type="range" min="0" max="100" step="10" value="${underlay}" data-underlay aria-label="How strongly the architect's plan shows under the map" /></label>
        ${palette}
        ${editor()}
        <details class="markup__section markup__checks" open>
          <summary>Checklist: what directions still need to know</summary>
          <ul class="markup__checklist">${checklist()
            .map((c) => {
              const ok = c.id === 'doors' ? c.total === 0 : c.done >= c.total;
              const count = c.id === 'doors' ? (c.total ? `${c.total} left` : '') : c.total > 1 ? `${c.done} of ${c.total}` : '';
              return `<li class="${ok ? 'is-done' : ''}" ${guide === c.id ? 'aria-current="true"' : ''}>
                <span class="markup__tick" aria-hidden="true">${ok ? '✓' : '○'}</span>
                <span class="markup__check-text"><strong>${esc(c.title)}</strong>${count ? ` <span class="markup__count">${count}</span>` : ''}<span class="visually-hidden">${ok ? ' (done)' : ' (to do)'}</span><small>${esc(c.detail)}</small></span>
                ${ok && !c.items?.length ? '' : `<button type="button" class="btn" data-check="${c.id}" aria-label="${esc(c.title)}: ${ok ? 'review' : c.tool ? 'add one' : 'next to check'}">${ok ? 'Review' : c.tool ? 'Add' : 'Next'}</button>`}
              </li>`;
            })
            .join('')}</ul>
        </details>
        <details class="markup__section" ${todo.length && !selected ? 'open' : ''}>
          <summary>${todo.length} room${todo.length === 1 ? '' : 's'} on Floor ${esc(floorLabel(floorId()))} with no door</summary>
          <p class="corrections__hint">The plan draws no door for these, so directions guess one (red rings). Add a door to each, or mark the room as open floor.</p>
          <ul class="markup__list">${todo.map((s) => `<li><button type="button" class="list-btn" data-go-space="${esc(s.id)}">${esc(s.name === 'Room' ? `Unnumbered room (${s.id})` : s.name)}</button></li>`).join('')}</ul>
        </details>
        <details class="markup__section">
          <summary>${here.length} thing${here.length === 1 ? '' : 's'} marked on this floor</summary>
          <ul class="markup__list">${here
            .map((m) => `<li><button type="button" class="list-btn" data-go-mark="${esc(m.id)}"><span class="list-btn__text">${esc(title(m))}<small class="list-btn__who">${esc(summary(m))}</small></span></button></li>`)
            .join('')}</ul>
        </details>
        <p class="corrections__hint">${total ? `In all: ${esc(total)}.` : 'Nothing marked yet.'}${markup.edited() ? ' <strong>You have changes that are not published.</strong>' : ''}</p>
        <div class="corrections__tools">
          <button type="button" class="btn btn--primary" data-issue>Send as a GitHub issue</button>
          <button type="button" class="btn" data-email>Send as email</button>
          <button type="button" class="btn" data-export aria-expanded="${exportOpen}">Export / import</button>
          <button type="button" class="btn" data-reset ${markup.edited() ? '' : 'disabled'}>Discard my changes</button>
        </div>
        <div class="markup__export" ${exportOpen ? '' : 'hidden'}>
          <p class="corrections__hint">This JSON is everything marked. <code>npm run markup -- file.json</code> publishes it: room names, kinds and outlines go into the YAML in <code>data/</code>, the rest into <code>data/markup.json</code>. Paste JSON here and press Load to replace what is marked.</p>
          <textarea class="corrections__out" rows="8" aria-label="Markup as JSON" spellcheck="false">${esc(markup.export())}</textarea>
          <div class="corrections__tools">
            <button type="button" class="btn" data-copy>Copy</button>
            <button type="button" class="btn" data-download>Download</button>
            <button type="button" class="btn" data-load>Load</button>
          </div>
        </div>
      </div>`;
    root.querySelector('.markup__body')!.scrollTop = keep;
  }

  // ---- The layer over the map ---------------------------------------------
  const refBox = (ref: string): BBox | null => {
    const mark = subject(ref);
    if (!mark) return null;
    if (isShaped(mark)) {
      const pts = outlineOf(mark);
      return pts.length ? bbox(pts) : null;
    }
    const pts: Point[] = 'a' in mark ? [mark.a, mark.b] : 'at' in mark && mark.at ? [mark.at] : (entrances(building).find((e) => e.id === mark.id)?.ats ?? []);
    if (!pts.length) return null;
    const xs = pts.map((p) => p.x);
    const ys = pts.map((p) => p.y);
    return { x: Math.min(...xs), y: Math.min(...ys), width: Math.max(...xs) - Math.min(...xs), height: Math.max(...ys) - Math.min(...ys) };
  };

  function dot(g: SVGGElement, at: Point, r: number, cls: string, ref?: string, glyph?: string, label?: string) {
    const node = el('g', { class: `mk ${cls}${ref && ref === selected ? ' is-selected' : ''}`, transform: `translate(${at.x} ${at.y})` });
    if (ref) node.setAttribute('data-mark-ref', ref);
    if (label) {
      const t = el('title');
      t.textContent = label;
      node.appendChild(t);
    }
    node.appendChild(el('circle', { r }));
    if (glyph) {
      const t = el('text', { 'text-anchor': 'middle', 'dominant-baseline': 'central' });
      t.textContent = glyph;
      node.appendChild(t);
    }
    g.appendChild(node);
    return node;
  }

  const flagGlyph = (m: { card?: boolean; auto?: boolean }) => (m.card ? 'K' : '') + (m.auto ? 'A' : '');

  /** The corners of the selected room, to drag, and a "+" on each edge, to add one. */
  /** Where the handle of the edge after corner `i` sits: the middle of the edge, on the arc when it is curved. */
  const edgeMid = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2 - ((b.y - a.y) * (a.bulge ?? 0)) / 2, y: (a.y + b.y) / 2 + ((b.x - a.x) * (a.bulge ?? 0)) / 2 });

  function drawOutline(layer: SVGGElement, mark: Shaped) {
    const pts = outlineOf(mark);
    if ((mark.kind === 'space' && mark.hidden) || pts.length < 3) return;
    layer.appendChild(el('path', { d: toPath(pts), class: 'mk-outline' }));
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      // each edge takes a right click (curve or straight, a corner here)
      const edge = el('path', { d: toPath([p, { x: q.x, y: q.y }], false), class: 'mk-edge', 'data-edge': i });
      const et = el('title');
      et.textContent = 'Right-click: curve or straight, add a corner';
      edge.appendChild(et);
      layer.appendChild(edge);
    });
    pts.forEach((p, i) => {
      const q = pts[(i + 1) % pts.length];
      const at = edgeMid(p, q);
      const mid = el('g', { class: `mk-mid${p.bulge ? ' mk-mid--curve' : ''}`, transform: `translate(${at.x} ${at.y})`, 'data-mid': i });
      const t = el('title');
      t.textContent = p.bulge ? 'Drag to bend the curve' : 'Add a corner here';
      mid.append(t, el('circle', { r: 3.2 }));
      if (!p.bulge) mid.appendChild(el('path', { d: 'M-1.8 0H1.8M0 -1.8V1.8' }));
      layer.appendChild(mid);
    });
    pts.forEach((p, i) => {
      const h = el('circle', { cx: p.x, cy: p.y, r: 4, class: `mk-vertex${vertex === i ? ' is-picked' : ''}`, 'data-vertex': i });
      const t = el('title');
      t.textContent = 'Drag to move this corner; right-click for more';
      h.appendChild(t);
      layer.appendChild(h);
    });
  }

  /** The room being drawn: its corners so far, the first one to click to close it, and a line to the pointer. */
  function drawDrawing(layer: SVGGElement) {
    if (tool !== 'room' || !drawing.length) return;
    if (drawing.length > 1) layer.appendChild(el('path', { d: toPath(drawing, false), class: 'mk-draw' }));
    const last = drawing[drawing.length - 1];
    layer.appendChild(el('line', { x1: last.x, y1: last.y, x2: last.x, y2: last.y, class: 'mk-rubber' }));
    drawing.forEach((p, i) => {
      if (i) return void layer.appendChild(el('circle', { cx: p.x, cy: p.y, r: 2.6, class: 'mk-draw-pt' }));
      const first = el('circle', { cx: p.x, cy: p.y, r: 5, class: 'mk-draw-first', 'data-close-ring': '' });
      const t = el('title');
      t.textContent = 'Click to close the room';
      first.appendChild(t);
      layer.appendChild(first);
    });
  }

  /** Draw what is marked on the mounted floor: always the water and waste points; the rest while the panel is open. */
  function draw() {
    svg.querySelector('.markup-layer')?.remove();
    svg.querySelector('.underlay')?.remove();
    const floorG = svg.firstElementChild;
    if (!floorG) return;
    const fid = floorId();
    const layer = el('g', { class: 'markup-layer' });
    const here = markup.on(fid);

    if (open) {
      const u = UNDERLAYS[fid];
      if (underlay > 0 && u) {
        const img = el('image', { class: 'underlay', href: `${import.meta.env.BASE_URL}underlays/${u.file}`, width: u.width, height: u.height, transform: `matrix(${u.matrix.join(' ')})`, opacity: underlay / 100, 'aria-hidden': 'true' });
        floorG.insertBefore(img, floorG.querySelector('.furniture, .spaces'));
      }
      const grid = gridFor(building, fid);
      for (const [id, at] of grid.swingAt) {
        const m = markup.get(id);
        const s = m?.kind === 'swing' ? m : undefined;
        dot(layer, at, 4, `mk--swing${s?.removed ? ' is-removed' : ''}${s?.card ? ' is-card' : ''}${s?.auto ? ' is-auto' : ''}`, `swing:${id}`, s ? flagGlyph(s) : '', 'Door on the plan');
      }
      for (const g of grid.guessed) {
        const of = building.spaces.find((s) => s.id === g.spaceId);
        if (of && isElevator(of)) continue;
        dot(layer, g.at, 7, 'mk--guess', undefined, undefined, 'A doorway directions guessed: the plan draws no door for this room');
      }
      for (const e of entrances(building)) {
        if (e.floorId !== fid) continue;
        for (const at of e.ats) dot(layer, at, 14, `mk--entrance${e.main ? ' is-main' : ''}${e.closed ? ' is-removed' : ''}`, `entrance:${e.id}`, e.main ? '★' : flagGlyph(e), e.name);
      }
      for (const m of here) {
        if (m.kind === 'wall' || m.kind === 'measure') {
          layer.appendChild(el('line', { x1: m.a.x, y1: m.a.y, x2: m.b.x, y2: m.b.y, class: `mk-line mk-line--${m.kind}${selected === `mark:${m.id}` ? ' is-selected' : ''}`, 'data-mark-ref': `mark:${m.id}` }));
          if (m.kind === 'measure') {
            const t = el('text', { x: (m.a.x + m.b.x) / 2, y: (m.a.y + m.b.y) / 2 - 6, class: 'mk-label', 'text-anchor': 'middle' });
            t.textContent = m.feet ? `${m.feet} ft` : `${feetOnPlan(m.a, m.b).toFixed(0)} ft on plan`;
            layer.appendChild(t);
          }
        } else if (m.kind === 'door') dot(layer, m.at, 5, `mk--door${m.card ? ' is-card' : ''}${m.auto ? ' is-auto' : ''}`, `mark:${m.id}`, flagGlyph(m), 'Door (added)');
        else if (m.kind === 'stop') dot(layer, m.at, 11, 'mk--stop', `mark:${m.id}`, m.lift ? '⇕' : '≡', title(m));
        else if (m.kind === 'space' && m.hidden) {
          // a room left off the map stays visible here, so it can be picked and brought back
          const s = tracedSpace(m.id);
          if (s) layer.appendChild(el('path', { d: toPath(s.polygon), class: `mk-hidden${selected === `space:${m.id}` ? ' is-selected' : ''}`, 'data-mark-ref': `space:${m.id}` }));
        }
      }
      if (pending) dot(layer, pending, 4, 'mk--pending');
    }
    // Water and waste points show on the map whether or not the panel is open.
    for (const m of here) {
      if (m.kind !== 'water' && m.kind !== 'trash') continue;
      const node = dot(layer, m.at, 10, `mk--amenity mk--${m.kind}`, `mark:${m.id}`, m.kind === 'water' ? '💧' : '♻', AMENITY_LABELS[m.kind] + (m.note ? `: ${m.note}` : ''));
      node.setAttribute('data-place-id', m.id);
    }
    const mark = open && tool === 'edit' ? subject(selected) : null;
    if (isShaped(mark) && mark.floorId === fid) drawOutline(layer, mark);
    if (open) drawDrawing(layer);
    if (layer.childElementCount) floorG.appendChild(layer);
    const picked = selected?.startsWith('space:') ? selected.slice(6) : null;
    svg.querySelectorAll<SVGGElement>('[data-space-id]').forEach((g) => g.classList.toggle('is-marking-selected', open && g.dataset.spaceId === picked));
  }

  // ---- Reshaping a room: its corners are dragged on the map -----------------
  function pointOf(e: MouseEvent): Point | null {
    const pt = svg.createSVGPoint();
    pt.x = e.clientX;
    pt.y = e.clientY;
    const ctm = svg.getScreenCTM();
    return ctm ? round(pt.matrixTransform(ctm.inverse())) : null;
  }

  svg.addEventListener('pointerdown', (e) => {
    const target = e.target as Element;
    const handle = target.closest<SVGElement>('[data-vertex]');
    const mid = target.closest<SVGElement>('[data-mid]');
    if (!handle && !mid) return;
    if (e.button !== 0) return void e.stopPropagation(); // a right click is for the menu: no drag, no pan
    e.stopPropagation(); // not a pan
    e.preventDefault();
    const mark = subject(selected);
    if (!isShaped(mark)) return;
    const pts = outlineOf(mark).map((p) => ({ ...p }));
    if (mid && pts[Number(mid.dataset.mid)].bulge) {
      // the handle of a curved edge: dragged, it bends the curve through the pointer
      const i = Number(mid.dataset.mid);
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      const chord2 = (b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1;
      const shape = svg.querySelector<SVGPathElement>('.mk-outline');
      let bent = false;
      const move = (ev: PointerEvent) => {
        const p = pointOf(ev);
        if (!p) return;
        const mx = (a.x + b.x) / 2;
        const my = (a.y + b.y) / 2;
        // how far the pointer is off the straight edge, as a share of half its length
        let bulge = (2 * ((p.x - mx) * -(b.y - a.y) + (p.y - my) * (b.x - a.x))) / chord2;
        bulge = Math.max(-1, Math.min(1, Math.round(bulge * 1000) / 1000));
        if (Math.abs(bulge) < 0.02) bulge = bulge < 0 ? -0.02 : 0.02;
        pts[i] = { ...a, bulge };
        bent = true;
        shape?.setAttribute('d', toPath(pts));
        const at = edgeMid(pts[i], b);
        mid.setAttribute('transform', `translate(${at.x} ${at.y})`);
      };
      const up = () => {
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', up);
        if (bent) put({ ...mark, polygon: pts });
      };
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', up);
      return;
    }
    if (mid) {
      // a new corner on this edge, picked and ready to drag
      const i = Number(mid.dataset.mid);
      const a = pts[i];
      const b = pts[(i + 1) % pts.length];
      pts.splice(i + 1, 0, round({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }));
      vertex = i + 1;
      put({ ...mark, polygon: pts });
      announce('Corner added');
      return;
    }
    const i = Number(handle!.dataset.vertex);
    const shape = svg.querySelector<SVGPathElement>('.mk-outline');
    const room = mark.kind === 'space' ? svg.querySelector<SVGPathElement>(`[data-space-id="${CSS.escape(mark.id)}"] .space__shape`) : svg.querySelectorAll<SVGPathElement>('.floor__outline')[mark.ring];
    const holes = mark.kind === 'space' ? (tracedSpace(mark.id)?.holes ?? []) : [];
    let moved = false;
    const move = (ev: PointerEvent) => {
      const p = pointOf(ev);
      if (!p) return;
      moved = true;
      pts[i] = { ...pts[i], x: p.x, y: p.y };
      handle!.setAttribute('cx', String(p.x));
      handle!.setAttribute('cy', String(p.y));
      // the map follows while dragging; directions catch up when the corner is let go
      shape?.setAttribute('d', toPath(pts));
      room?.setAttribute('d', [pts, ...holes].map((r) => toPath(r)).join(' '));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      vertex = i;
      if (moved) put({ ...mark, polygon: pts });
      else {
        render();
        draw();
      }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  }, true); // capturing: before the map's own pointer handling takes it for a pan

  svg.addEventListener('pointermove', (e) => {
    const rubber = drawing.length ? svg.querySelector<SVGLineElement>('.mk-rubber') : null;
    const p = rubber && pointOf(e);
    if (!rubber || !p) return;
    rubber.setAttribute('x2', String(p.x));
    rubber.setAttribute('y2', String(p.y));
  });

  /** A corner already on the floor (of a room or the outline) within reach of a point, so new rooms share corners with their neighbours. */
  function nearCorner(p: Point, reach = 4): Point {
    const floor = building.floors.find((f) => f.id === floorId())!;
    const rings = [floor.outline, ...(floor.islands ?? []), ...building.spaces.filter((sp) => sp.floorId === floor.id).map((sp) => sp.polygon)];
    let best = p;
    let bestDist = reach;
    for (const ring of rings) {
      for (const q of ring) {
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < bestDist) {
          bestDist = d;
          best = { x: q.x, y: q.y };
        }
      }
    }
    return round(best);
  }

  /** Close the room being drawn: it becomes a room of the map, selected to be named. */
  function finishRoom() {
    if (drawing.length < 3) return;
    const polygon = drawing;
    drawing = [];
    const mark: Mark = { id: `${floorId()}-added-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`, kind: 'space', floorId: floorId(), added: true, polygon };
    selected = `space:${mark.id}`;
    vertex = null;
    if (!keep) tool = 'edit';
    markup.put(mark);
    announce(`Room drawn with ${polygon.length} corners: name it in the panel`);
  }

  // ---- Clicks on the map --------------------------------------------------
  /** The nearest point on a wall of the floor (a room's outline or the building's) within reach, else the point itself. */
  function snap(p: Point, reach = 14): Point {
    const floor = building.floors.find((f) => f.id === floorId())!;
    const rings = [floor.outline, ...(floor.islands ?? []), ...building.spaces.filter((s) => s.floorId === floor.id).flatMap((s) => [s.polygon, ...(s.holes ?? [])])];
    let best = p;
    let bestDist = reach;
    for (const ring of rings) {
      const flat = flatten(ring);
      for (let i = 0; i < flat.length; i++) {
        const a = flat[i];
        const b = flat[(i + 1) % flat.length];
        const dx = b.x - a.x;
        const dy = b.y - a.y;
        const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const q = { x: a.x + t * dx, y: a.y + t * dy };
        const d = Math.hypot(p.x - q.x, p.y - q.y);
        if (d < bestDist) {
          bestDist = d;
          best = q;
        }
      }
    }
    return round(best);
  }

  const targetOf = (e: MouseEvent): Element | null => {
    const target = e.target as Element | null;
    return target instanceof SVGSVGElement ? document.elementFromPoint(e.clientX, e.clientY) : target;
  };

  function select(ref: string | null) {
    if (ref !== selected) vertex = null;
    selected = ref;
    render();
    draw();
  }

  /** A click on the map while the panel is open and a tool is in hand; true when the click is taken. */
  function handleMapClick(e: MouseEvent): boolean {
    if (!open || tool === 'browse') return false;
    if (tool === 'edit') {
      const target = targetOf(e);
      if (target?.closest('[data-vertex],[data-mid]')) return true; // handled on pointer down
      const ref = target?.closest<SVGElement>('[data-mark-ref]')?.dataset.markRef ?? null;
      const spaceId = ref ? null : spaceIdFromEvent(e);
      select(ref ?? (spaceId ? `space:${spaceId}` : null));
      return true;
    }
    const p = pointOf(e);
    if (!p) return true;
    if (tool === 'room') {
      if (drawing.length >= 3 && targetOf(e)?.closest('[data-close-ring]')) finishRoom();
      else {
        const q = nearCorner(p);
        const last = drawing[drawing.length - 1];
        if (!last || Math.hypot(q.x - last.x, q.y - last.y) > 0.5) drawing.push(q); // a double click is one corner
        render();
        draw();
      }
      return true;
    }
    // A click on something already marked picks it: it does not put another on top of it.
    const onMark = pending ? null : targetOf(e)?.closest<SVGElement>('[data-mark-ref]')?.dataset.markRef;
    if (onMark) {
      tool = 'edit';
      select(onMark);
      return true;
    }
    place(tool, p);
    return true;
  }

  /** Put what a tool adds at a point of the mounted floor (a wall or a length takes two points). */
  function place(kind: Tool, p: Point) {
    const fid = floorId();
    const add = (mark: Mark) => {
      selected = `mark:${mark.id}`;
      vertex = null;
      if (!keep) tool = 'edit'; // one at a time, unless asked to keep placing
      markup.put(mark); // redraws through the subscription
      announce(`${title(mark)} placed${keep ? '' : ': back to Select'}`);
    };
    if (kind === 'door') add({ id: markup.newId('door'), kind: 'door', floorId: fid, at: snap(p) });
    else if (kind === 'water' || kind === 'trash') add({ id: markup.newId(kind), kind, floorId: fid, at: p });
    else if (kind === 'entrance') add({ id: markup.newId('entrance'), kind: 'entrance', floorId: fid, at: snap(p, 30) });
    else if (kind === 'stop') add({ id: markup.newId('stop'), kind: 'stop', floorId: fid, at: p, name: '' });
    else if (kind === 'wall' || kind === 'measure') {
      if (!pending) {
        pending = p;
        render();
        draw();
      } else {
        const a = pending;
        pending = null;
        add({ id: markup.newId(kind), kind, floorId: fid, a, b: p });
      }
    }
  }

  // ---- Undo ----------------------------------------------------------------
  function undo(redo = false) {
    const done = redo ? markup.redo() : markup.undo();
    if (done && selected && !subject(selected)) selected = null;
    if (done) {
      vertex = null;
      pending = null;
      render();
      draw();
    }
    announce(done ? (redo ? 'Redone' : 'Undone') : redo ? 'Nothing to redo' : 'Nothing to undo');
  }

  // ---- The menu on a right click -----------------------------------------------
  type Item = { label: string; run: () => void; checked?: boolean; disabled?: boolean } | 'rule' | { heading: string };

  function closeMenu() {
    menu.hidden = true;
    menuActions = [];
  }

  function openMenu(x: number, y: number, items: Item[]) {
    menuActions = [];
    menu.innerHTML = items
      .map((item) => {
        if (item === 'rule') return '<div class="ctx-menu__rule" role="separator"></div>';
        if ('heading' in item) return `<div class="ctx-menu__heading">${esc(item.heading)}</div>`;
        menuActions.push(item.run);
        const role = item.checked === undefined ? 'menuitem' : 'menuitemcheckbox';
        return `<button type="button" role="${role}" ${item.checked === undefined ? '' : `aria-checked="${item.checked}"`} ${item.disabled ? 'disabled' : ''} data-item="${menuActions.length - 1}" tabindex="-1">${esc(item.label)}</button>`;
      })
      .join('');
    menu.hidden = false;
    // kept on screen
    const r = menu.getBoundingClientRect();
    menu.style.left = `${Math.max(4, Math.min(x, window.innerWidth - r.width - 4))}px`;
    menu.style.top = `${Math.max(4, Math.min(y, window.innerHeight - r.height - 4))}px`;
    menu.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus();
  }

  /** The items for ticking what is true of a mark, as the editor's chips do. */
  function flagItems(mark: Mark): Item[] {
    const m = mark as unknown as Record<string, unknown>;
    return (FLAGS[mark.kind] ?? []).map(([f, label]) => ({ label, checked: !!m[f], run: () => put({ ...mark, [f]: m[f] ? undefined : true } as Mark) }));
  }

  svg.addEventListener('contextmenu', (e) => {
    if (!open || tool === 'browse') return;
    e.preventDefault();
    const target = targetOf(e);
    const p = pointOf(e);
    const items: Item[] = [];
    const handle = target?.closest<SVGElement>('[data-vertex]');
    const mid = target?.closest<SVGElement>('[data-mid]');
    const ref = target?.closest<SVGElement>('[data-mark-ref]')?.dataset.markRef ?? null;
    const spaceId = ref ? null : spaceIdFromEvent(e);
    const current = subject(selected);

    const edge = target?.closest<SVGElement>('[data-edge]');
    if (tool === 'room' && drawing.length) {
      items.push({ heading: `Room being drawn (${drawing.length} corners)` });
      items.push({ label: 'Close the room', disabled: drawing.length < 3, run: finishRoom });
      items.push({ label: 'Take back the last corner', run: () => { drawing.pop(); render(); draw(); } });
      items.push({ label: 'Give up this room', run: () => { drawing = []; render(); draw(); } });
      return openMenu(e.clientX, e.clientY, items);
    }
    if ((handle || mid || edge) && isShaped(current)) {
      const pts = outlineOf(current);
      const n = pts.length;
      const save = (next: Point[]) => put({ ...current, polygon: next.map((q) => round(q)) });
      items.push({ heading: title(current) });
      if (handle) {
        const i = Number(handle.dataset.vertex);
        const v = pts[i];
        const a = pts[(i + n - 1) % n];
        const b = pts[(i + 1) % n];
        // The corners that see a–b at a right angle lie on the circle a–b is a diameter of: the nearest of them.
        const cx = (a.x + b.x) / 2;
        const cy = (a.y + b.y) / 2;
        const r = Math.hypot(b.x - a.x, b.y - a.y) / 2;
        const d = Math.hypot(v.x - cx, v.y - cy);
        items.push({
          label: 'Make this a right angle',
          disabled: !!v.bulge || !!a.bulge || d < 1e-6 || r < 1e-6,
          run: () => { vertex = i; save(pts.map((q, k) => (k === i ? { ...q, x: cx + ((v.x - cx) / d) * r, y: cy + ((v.y - cy) / d) * r } : q))); },
        });
        items.push({ label: 'Remove this corner', disabled: n <= 3, run: () => { vertex = null; save(pts.filter((_, k) => k !== i)); } });
      } else {
        const i = Number((edge ?? mid)!.dataset.edge ?? mid!.dataset.mid);
        const a = pts[i];
        const b = pts[(i + 1) % n];
        if (a.bulge) {
          items.push({ label: 'Make this edge straight', run: () => save(pts.map((q, k) => (k === i ? { x: q.x, y: q.y } : q))) });
        } else {
          // a gentle curve bowing away from the middle of the shape; its handle then bends it
          const c = centroid(flatten(pts));
          const out = (bulge: number) => { const m = edgeMid({ ...a, bulge }, b); return Math.hypot(m.x - c.x, m.y - c.y); };
          const bulge = out(0.25) >= out(-0.25) ? 0.25 : -0.25;
          items.push({ label: 'Make this edge a smooth curve', run: () => save(pts.map((q, k) => (k === i ? { ...q, bulge } : q))) });
          // a corner where the click was, on the edge
          const t = p ? Math.max(0.05, Math.min(0.95, ((p.x - a.x) * (b.x - a.x) + (p.y - a.y) * (b.y - a.y)) / ((b.x - a.x) ** 2 + (b.y - a.y) ** 2 || 1))) : 0.5;
          const at = edge ? { x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t } : { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
          items.push({ label: 'Add a corner here', run: () => { vertex = i + 1; save([...pts.slice(0, i + 1), at, ...pts.slice(i + 1)]); } });
        }
      }
      items.push({ label: 'Back to the traced outline', disabled: !current.polygon || (current.kind === 'space' && !!current.added), run: () => { vertex = null; put({ ...current, polygon: undefined }); } });
    } else {
      const pick = ref ?? (spaceId ? `space:${spaceId}` : null);
      const mark = subject(pick);
      if (mark && pick) {
        items.push({ heading: title(mark) });
        items.push({ label: mark.kind === 'space' ? 'Edit name, occupants and outline' : 'Edit', run: () => { tool = 'edit'; select(pick); } });
        items.push(...flagItems(mark));
        if (markup.get(mark.id)) {
          items.push({ label: describes(mark) ? 'Clear everything marked here' : 'Delete', run: () => { if (selected === pick && !describes(mark)) selected = null; vertex = null; markup.remove(mark.id); } });
        }
      }
      if (p && !ref) {
        if (items.length) items.push('rule');
        items.push({ heading: 'Add here' });
        const adds: [Tool, string][] = [['door', 'Door'], ['water', 'Water fountain'], ['trash', 'Trash / recycling / compost'], ['entrance', 'Entrance'], ['stop', 'Stair or elevator landing'], ['wall', 'Wall or barrier from here…'], ['measure', 'Measured length from here…']];
        items.push({ label: 'Room: first corner here…', run: () => { pending = null; tool = 'room'; drawing = [nearCorner(p)]; render(); draw(); } });
        for (const [kind, label] of adds) {
          items.push({ label, run: () => { pending = null; if (kind === 'wall' || kind === 'measure') tool = kind; place(kind, p); } });
        }
      }
    }
    items.push('rule');
    items.push({ label: 'Undo', disabled: !markup.canUndo(), run: () => undo() });
    items.push({ label: 'Redo', disabled: !markup.canRedo(), run: () => undo(true) });
    openMenu(e.clientX, e.clientY, items);
  });
  menu.addEventListener('click', (e) => {
    const i = (e.target as HTMLElement).closest<HTMLElement>('[data-item]')?.dataset.item;
    if (i === undefined) return;
    const run = menuActions[Number(i)];
    closeMenu();
    run?.();
  });
  menu.addEventListener('keydown', (e) => {
    const buttons = [...menu.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')];
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement);
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      buttons[(at + (e.key === 'ArrowDown' ? 1 : buttons.length - 1)) % buttons.length]?.focus();
      e.preventDefault();
    } else if (e.key === 'Home' || e.key === 'End') {
      buttons.at(e.key === 'Home' ? 0 : -1)?.focus();
      e.preventDefault();
    } else if (e.key === 'Escape' || e.key === 'Tab') {
      closeMenu();
      svg.focus?.();
      e.preventDefault();
      e.stopPropagation();
    }
  });
  document.addEventListener('pointerdown', (e) => {
    if (!menu.hidden && !menu.contains(e.target as Node)) closeMenu();
  }, true);
  window.addEventListener('blur', closeMenu);
  window.addEventListener('resize', closeMenu);
  svg.addEventListener('wheel', closeMenu, { passive: true });

  // ---- The panel's controls -----------------------------------------------
  root.addEventListener('click', (e) => {
    const t = e.target as HTMLElement;
    if (t.closest('[data-close]')) return toggle(false);
    if (t.closest('[data-undo]')) return undo();
    const checkId = t.closest<HTMLElement>('[data-check]')?.dataset.check;
    if (checkId) {
      const c = checklist().find((x) => x.id === checkId)!;
      // a row with nothing left to check is reviewed from its first item
      const first = c.items?.[0];
      if (first && c.items!.every((i) => i.done)) {
        guide = checkId;
        return goTo(first.ref, first.floorId);
      }
      return next(checkId);
    }
    if (t.closest('[data-check-stop]')) {
      guide = null;
      return render();
    }
    if (t.closest('[data-check-next]') && guide) return next(guide);
    if (t.closest('[data-check-done]') && guide) {
      const m = subject(selected);
      const id = guide;
      if (m && !m.checked) put({ ...m, checked: true } as Mark);
      return next(id);
    }
    if (t.closest('[data-redo]')) return undo(true);
    const ring = t.closest<HTMLElement>('[data-ring]')?.dataset.ring;
    if (ring !== undefined) return select(`outline:${outlineId(floorId(), Number(ring))}`);
    const toolBtn = t.closest<HTMLElement>('[data-tool]');
    if (toolBtn) {
      tool = toolBtn.dataset.tool as Tool;
      pending = null;
      drawing = [];
      // the outline is edited as a selection of the Select tool
      if (tool === 'outline') {
        tool = 'edit';
        vertex = null;
        selected = `outline:${outlineId(floorId(), 0)}`;
        const whole = refBox(selected);
        if (whole) show(whole);
      } else if (selected?.startsWith('outline:')) selected = null;
      render();
      draw();
      return;
    }
    const goSpace = t.closest<HTMLElement>('[data-go-space]')?.dataset.goSpace;
    const goMark = t.closest<HTMLElement>('[data-go-mark]')?.dataset.goMark;
    if (goSpace || goMark) {
      const kind = goMark ? markup.get(goMark)!.kind : 'space';
      const ref = `${kind === 'swing' || kind === 'space' || kind === 'outline' || kind === 'entrance' ? kind : 'mark'}:${goSpace ?? goMark}`;
      const box = refBox(ref);
      if (box) show(box);
      tool = 'edit';
      return select(ref);
    }
    const mark = subject(selected);
    if (t.closest('[data-vertex-delete]') && isShaped(mark) && vertex !== null) {
      const pts = outlineOf(mark).filter((_, i) => i !== vertex);
      vertex = null;
      return put({ ...mark, polygon: pts });
    }
    if (t.closest('[data-shape-reset]') && isShaped(mark)) {
      vertex = null;
      return put({ ...mark, polygon: undefined });
    }
    if (t.closest('[data-delete]') && mark) {
      if (!describes(mark)) selected = null;
      vertex = null;
      markup.remove(mark.id);
      return;
    }
    if (t.closest('[data-issue]')) {
      const copied = openIssue({
        template: 'map-markup.md',
        title: `Map markup (${markup.all().length} marks)`,
        body: `Marked in the Markup panel. Apply with \`npm run markup -- <this JSON in a file>\`.\n\n\`\`\`json\n${JSON.stringify({ marks: markup.all() })}\n\`\`\`\n`,
      });
      announce(copied ? 'The markup is on your clipboard: paste it into the issue' : 'Opening a GitHub issue with the markup');
      return;
    }
    if (t.closest('[data-email]')) {
      const copied = openEmail(JSON.stringify({ marks: markup.all() }));
      announce(copied ? 'The markup is on your clipboard: paste it into the email' : 'Opening an email with the markup');
      return;
    }
    if (t.closest('[data-export]')) {
      exportOpen = !exportOpen;
      return render();
    }
    if (t.closest('[data-reset]')) {
      if (window.confirm('Discard everything you have marked in this browser and go back to the published markup?')) {
        selected = null;
        markup.reset();
      }
      return;
    }
    const out = root.querySelector<HTMLTextAreaElement>('.markup__export textarea');
    if (t.closest('[data-copy]') && out) {
      out.select();
      navigator.clipboard?.writeText(out.value).then(
        () => announce('Markup copied'),
        () => announce('Select the text and copy it'),
      );
    } else if (t.closest('[data-download]') && out) {
      const a = document.createElement('a');
      a.href = URL.createObjectURL(new Blob([out.value], { type: 'application/json' }));
      a.download = 'markup.json';
      a.click();
      URL.revokeObjectURL(a.href);
    } else if (t.closest('[data-load]') && out) {
      try {
        const parsed = JSON.parse(out.value) as { marks?: unknown };
        if (!Array.isArray(parsed.marks)) throw new Error('no marks');
        selected = null;
        markup.replace(parsed.marks);
        announce(`Loaded ${markup.all().length} marks`);
      } catch {
        announce('That is not markup JSON');
        window.alert('That is not markup JSON: expected { "marks": [ ... ] }.');
      }
    }
  });
  root.addEventListener('input', (e) => {
    const t = e.target as HTMLInputElement;
    if (!t.matches('[data-underlay]')) return;
    underlay = Number(t.value);
    localStorage.setItem(UNDERLAY_KEY, String(underlay));
    svg.classList.toggle('has-underlay', underlay > 0);
    draw();
  });
  root.addEventListener('change', (e) => {
    const t = e.target as HTMLInputElement | HTMLSelectElement;
    if (t.matches('[data-underlay]')) return;
    if (t.matches('[data-keep]')) {
      keep = (t as HTMLInputElement).checked;
      return;
    }
    const mark = subject(selected);
    if (!mark) return;
    const field = t.dataset.text;
    const value = t.value.trim();
    if (t.dataset.flag) put({ ...mark, [t.dataset.flag]: (t as HTMLInputElement).checked || undefined } as Mark);
    else if (field === 'feet') put({ ...mark, feet: Number(value) > 0 ? Number(value) : undefined } as Mark);
    else if (field === 'occupants' && mark.kind === 'space') {
      const people = value.split(/[,\n]/).map((s) => s.trim()).filter(Boolean);
      const traced = tracedSpace(mark.id)?.occupants ?? [];
      put({ ...mark, occupants: people.join('|') === traced.join('|') ? undefined : people });
    } else if (field === 'category' && mark.kind === 'space') put({ ...mark, category: value === tracedSpace(mark.id)?.category ? undefined : value });
    else if (field) put({ ...mark, [field]: value || (field === 'name' && mark.kind === 'stop' ? '' : undefined) } as Mark);
  });
  document.addEventListener('keydown', (e) => {
    // Ctrl+Z / ⌘Z takes back the last thing marked; with Shift (or Ctrl+Y) it is made again.
    // A text field being typed in keeps its own undo.
    const typing = (e.target as HTMLElement | null)?.closest?.('input:not([type=checkbox]):not([type=range]), textarea, select, [contenteditable]');
    if (open && !typing && drawing.length) {
      // a room being drawn: Enter closes it, Backspace (or undo) takes back a corner, Esc gives up
      const z = (e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z';
      if (e.key === 'Enter' && drawing.length >= 3) finishRoom();
      else if (e.key === 'Backspace' || e.key === 'Delete' || z) drawing.pop();
      else if (e.key === 'Escape') drawing = [];
      else return;
      e.preventDefault();
      e.stopPropagation();
      render();
      draw();
      return;
    }
    if (open && !typing && (e.ctrlKey || e.metaKey) && !e.altKey && (e.key.toLowerCase() === 'z' || e.key.toLowerCase() === 'y')) {
      e.preventDefault();
      undo(e.key.toLowerCase() === 'y' || e.shiftKey);
      return;
    }
    if (e.key === 'Escape' && open && pending) {
      pending = null;
      render();
      draw();
    }
  });

  function toggle(next = !open) {
    closeMenu();
    drawing = [];
    open = next;
    pending = null;
    render();
    draw();
  }
  markup.subscribe(() => {
    render();
    draw();
  });
  store.subscribe((s, prev) => {
    if (s.floorId !== prev.floorId && open) {
      pending = null;
      drawing = [];
      vertex = null;
      if (selected?.startsWith('outline:')) selected = `outline:${outlineId(s.floorId, 0)}`;
      render();
    }
  });

  render();
  return { handleMapClick, draw, toggle, isOpen: () => open };
}
