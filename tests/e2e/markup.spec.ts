import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';

/** Click the map at a point given in floor (frame) coordinates. */
async function clickMap(page: Page, x: number, y: number) {
  const p = await page.evaluate(([fx, fy]) => {
    const svg = document.querySelector('#map') as SVGSVGElement;
    const pt = svg.createSVGPoint();
    pt.x = fx;
    pt.y = fy;
    const q = pt.matrixTransform(svg.getScreenCTM()!);
    return { x: q.x, y: q.y };
  }, [x, y]);
  await page.mouse.click(p.x, p.y);
}

/** The markup tools are opened from the Corrections panel. */
const showMarkup = async (page: Page) => {
  await page.getByRole('button', { name: 'Corrections', exact: true }).click();
  await page.getByRole('button', { name: 'Open the markup tools' }).click();
};

const openMarkup = async (page: Page, path: string) => {
  await page.goto(path);
  await showMarkup(page);
  await expect(page.locator('#markup h2')).toHaveText('Markup');
};

test('the markup panel shows the plan underneath, the plan doors and the rooms with no door', async ({ page }) => {
  await openMarkup(page, '/floor-3');
  await expect(page.locator('#map image.underlay')).toHaveCount(1);
  expect(await page.locator('#map .mk--swing').count()).toBeGreaterThan(150);
  await expect(page.locator('#markup [data-go-space]').first()).toBeVisible();
  await page.getByLabel("How strongly the architect's plan shows under the map").fill('0');
  await expect(page.locator('#map image.underlay')).toHaveCount(0);
});

test('a door placed on a room with no door takes it off the list, with its key card and opener', async ({ page }) => {
  await openMarkup(page, '/floor-3');
  const todo = page.locator('#markup [data-go-space]');
  const before = await todo.count();
  const id = (await todo.first().getAttribute('data-go-space'))!;
  await todo.first().click();
  // the doorway directions guessed for it is a fair place for the door
  const at = await page.evaluate((spaceId) => {
    const box = (document.querySelector(`#map [data-space-id="${spaceId}"] .space__shape`) as SVGGraphicsElement).getBBox();
    const cx = box.x + box.width / 2;
    const cy = box.y + box.height / 2;
    const rings = [...document.querySelectorAll('#map .mk--guess')].map((g) => g.getAttribute('transform')!.match(/[-\d.]+/g)!.map(Number));
    return rings.sort((a, b) => Math.hypot(a[0] - cx, a[1] - cy) - Math.hypot(b[0] - cx, b[1] - cy))[0];
  }, id);
  await page.getByRole('button', { name: 'Door', exact: true }).click();
  await clickMap(page, at[0], at[1]);
  await expect(page.locator('#markup .markup__subtitle')).toContainText('Door (added)');
  await expect(todo).toHaveCount(before - 1);
  await page.getByLabel('Needs a key card').check();
  await page.getByLabel('Opens automatically').check();
  await expect(page.locator('#map .mk--door.is-card.is-auto')).toHaveCount(1);

  // it is in the export, and survives a reload
  await page.getByRole('button', { name: 'Export / import' }).click();
  const json = JSON.parse(await page.getByLabel('Markup as JSON').inputValue());
  expect(json.marks.filter((m: { kind: string; floorId: string }) => m.kind === 'door' && m.floorId === '3')).toMatchObject([{ floorId: '3', card: true, auto: true }]);
  await page.reload();
  await showMarkup(page);
  await expect(page.locator('#map .mk--door')).toHaveCount(1);
});

test('a marked water fountain shows on the map and is where "nearest water" goes', async ({ page }) => {
  await openMarkup(page, '/floor-3');
  const [x, y] = await page.evaluate(() => {
    const box = (document.querySelector('#map [data-space-id="3-3111"] .space__shape') as SVGGraphicsElement).getBBox();
    return [box.x + box.width / 2, box.y + box.height + 22];
  });
  await page.getByRole('button', { name: 'Water fountain', exact: true }).click();
  await clickMap(page, x, y);
  await expect(page.locator('#map .mk--water')).toHaveCount(1);
  await page.getByRole('button', { name: 'Close markup' }).click();
  await expect(page.locator('#map .mk--water')).toHaveCount(1);

  await page.goto('/floor-3?from=3-3111&to=nearest-water');
  await expect(page.locator('#directions h2')).toContainText('To Water fountain');
  await expect(page.getByRole('searchbox', { name: 'Destination' })).toHaveValue('Nearest water fountain');
});

test('what the published markup says: main entrance, the atrium hole, key-card fare gates', async ({ page }) => {
  await openMarkup(page, '/floor-1');
  await expect(page.locator('#map .mk--entrance.is-main')).toHaveCount(2);
  await page.locator('#map [data-space-id="1-fare-gates"] .space__shape').dispatchEvent('click');
  await expect(page.getByLabel('Key card only')).toBeChecked();

  // Without a card the route keeps out of the fare gates; with one it goes through them.
  await page.goto('/floor-1?to=4-4161');
  await expect(page.locator('#directions .route-step').first()).not.toContainText('Fare Gates');
  await page.getByRole('checkbox', { name: /key card/ }).check();
  await expect(page).toHaveURL('/floor-1?to=4-4161&card=1');
  await expect(page.locator('#directions .route-step').first()).toContainText('Fare Gates');
  await expect(page.locator('#directions .route-note').first()).toContainText('key card');
});

test('while marking, the panel has the sidebar to itself; "Try the map" brings the room panel back', async ({ page }) => {
  await openMarkup(page, '/floor-1');
  await expect(page.locator('#panel')).toBeHidden();
  await page.getByRole('button', { name: 'Try the map' }).click();
  await expect(page.locator('#panel')).toBeVisible();
  await page.getByRole('button', { name: 'Select and edit' }).click();
  await expect(page.locator('#panel')).toBeHidden();
});

test('a selected room can be named, given occupants and attributes, and left off the map', async ({ page }) => {
  await openMarkup(page, '/floor-1');
  await page.locator('#map [data-space-id="1-1110"] .space__shape').dispatchEvent('click');
  await page.getByLabel('Name', { exact: true }).fill('Board Room');
  await page.getByLabel('Name', { exact: true }).blur();
  await expect(page.locator('#map [data-space-id="1-1110"]')).toContainText('Board Room');
  await page.getByLabel(/^Occupants/).fill('Ada Lovelace, Alan Turing');
  await page.getByLabel(/^Occupants/).blur();
  await page.getByLabel('Kind of room').selectOption('office');
  await expect(page.locator('#map [data-space-id="1-1110"]')).toHaveClass(/space--office/);
  await page.getByLabel('Has a water fountain').check();
  await page.getByRole('button', { name: 'Export / import' }).click();
  const json = JSON.parse(await page.getByLabel('Markup as JSON').inputValue());
  expect(json.marks.find((m: { id: string }) => m.id === '1-1110')).toMatchObject({
    name: 'Board Room', occupants: ['Ada Lovelace', 'Alan Turing'], category: 'office', water: true,
  });

  // left off the map, it can still be picked here and brought back
  await page.getByLabel('Leave off the map').check();
  await expect(page.locator('#map [data-space-id="1-1110"]')).toHaveCount(0);
  await expect(page.locator('#map .mk-hidden.is-selected')).toHaveCount(1);
  await page.getByLabel('Leave off the map').uncheck();
  await expect(page.locator('#map [data-space-id="1-1110"]')).toHaveCount(1);
});

test('a room is reshaped by dragging a corner, adding one and removing one', async ({ page, isMobile }) => {
  test.skip(isMobile, 'corners are dragged with a mouse here');
  await openMarkup(page, '/floor-1');
  await page.locator('#map [data-space-id="1-1110"] .space__shape').dispatchEvent('click');
  const shape = page.locator('#map [data-space-id="1-1110"] .space__shape');
  const before = await shape.getAttribute('d');
  const corners = await page.locator('#map .mk-vertex').count();
  expect(corners).toBeGreaterThan(2);
  const box = (await page.locator('#map .mk-vertex').first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 14, box.y + 12, { steps: 4 });
  await page.mouse.up();
  await expect(shape).not.toHaveAttribute('d', before!);
  await expect(page.locator('#map .mk-vertex')).toHaveCount(corners);

  await page.locator('#map .mk-mid').first().dispatchEvent('pointerdown');
  await expect(page.locator('#map .mk-vertex')).toHaveCount(corners + 1);
  await page.getByRole('button', { name: 'Remove picked corner' }).click();
  await expect(page.locator('#map .mk-vertex')).toHaveCount(corners);
  await page.getByRole('button', { name: 'Back to the traced outline' }).click();
  await expect(shape).toHaveAttribute('d', before!);
});

test('placing goes back to Select unless "Keep placing" is on, and Ctrl+Z takes it back', async ({ page, isMobile }) => {
  test.skip(isMobile, 'keyboard shortcuts');
  await openMarkup(page, '/floor-3');
  const [x, y] = await page.evaluate(() => {
    const box = (document.querySelector('#map [data-space-id="3-3111"] .space__shape') as SVGGraphicsElement).getBBox();
    return [box.x + box.width / 2, box.y + box.height / 2];
  });
  const select = page.getByRole('button', { name: 'Select and edit' });
  await page.getByRole('button', { name: 'Water fountain', exact: true }).click();
  await clickMap(page, x, y);
  await expect(page.locator('#map .mk--water')).toHaveCount(1);
  await expect(select).toHaveAttribute('aria-pressed', 'true');
  // so the next click picks, it does not place another
  await clickMap(page, x + 8, y + 8);
  await expect(page.locator('#map .mk--water')).toHaveCount(1);

  await page.keyboard.press('Control+z'); // the selection is not a change; the fountain is
  await expect(page.locator('#map .mk--water')).toHaveCount(0);
  await page.keyboard.press('Control+Shift+z');
  await expect(page.locator('#map .mk--water')).toHaveCount(1);
  await page.getByRole('button', { name: 'Undo' }).click();
  await expect(page.locator('#map .mk--water')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Undo' })).toBeDisabled();

  await page.getByRole('button', { name: 'Trash / recycling / compost', exact: true }).click();
  await page.getByLabel(/Keep placing/).check();
  await clickMap(page, x, y);
  await clickMap(page, x + 12, y + 12);
  await expect(page.locator('#map .mk--trash')).toHaveCount(2);
});

test('a right click on the map opens a menu for what is under it', async ({ page, isMobile }) => {
  test.skip(isMobile, 'right click');
  await openMarkup(page, '/floor-1');
  const room = page.locator('#map [data-space-id="1-1110"] .space__shape');
  await room.click({ button: 'right' });
  const menu = page.getByRole('menu', { name: 'Markup actions' });
  await expect(menu).toBeVisible();
  await expect(menu.locator('.ctx-menu__heading').first()).toContainText('1110');
  await menu.getByRole('menuitemcheckbox', { name: 'Key card only' }).click();
  await expect(menu).toBeHidden();
  await room.click({ button: 'right' });
  await expect(menu.getByRole('menuitemcheckbox', { name: 'Key card only' })).toHaveAttribute('aria-checked', 'true');
  const fountains = await page.locator('#map .mk--water').count();
  await menu.getByRole('menuitem', { name: 'Water fountain' }).click();
  await expect(page.locator('#map .mk--water')).toHaveCount(fountains + 1);
  await page.locator('#map .mk--water').last().click({ button: 'right' });
  await expect(menu.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(menu).toBeHidden();
  // not while trying the map: the browser's own menu is left alone
  await page.getByRole('button', { name: 'Try the map' }).click();
  await page.locator('#map .mk--water').last().click({ button: 'right' });
  await expect(menu).toBeHidden();
});

test('the checklist walks through the entrances, counting those checked', async ({ page }) => {
  await openMarkup(page, '/floor-3');
  const row = page.locator('.markup__checklist li', { hasText: 'Entrances' });
  await expect(row).toContainText(/0 of \d+/);
  await expect(page.locator('.markup__checklist li', { hasText: 'Main entrance' })).toHaveClass(/is-done/);
  await page.getByRole('button', { name: 'Entrances: next to check' }).click();
  await expect(page.locator('#markup .markup__ask')).toContainText('Tick what is true of this entrance');
  const first = await page.locator('#markup .markup__subtitle').textContent();
  await page.getByLabel('Has a step or stairs').check();
  await page.getByRole('button', { name: /Mark as checked/ }).click();
  await expect(row).toContainText(/1 of \d+/);
  await expect(page.locator('#markup .markup__subtitle')).not.toHaveText(first!);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.locator('#markup .markup__ask')).toHaveCount(0);
});

test('the building outline of a floor can be redrawn', async ({ page, isMobile }) => {
  test.skip(isMobile, 'corners are dragged with a mouse here');
  await openMarkup(page, '/floor-3');
  const outline = page.locator('#map .floor__outline').first();
  const before = await outline.getAttribute('d');
  await page.getByRole('button', { name: 'Building outline' }).click();
  await expect(page.locator('#markup .markup__subtitle')).toContainText('Building outline');
  const box = (await page.locator('#map .mk-vertex').first().boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 30, box.y + 24, { steps: 4 });
  await page.mouse.up();
  await expect(outline).not.toHaveAttribute('d', before!);
  await page.keyboard.press('Control+z');
  await expect(outline).toHaveAttribute('d', before!);
});

test('a new room is drawn corner by corner, then squared and curved from the right-click menu', async ({ page, isMobile }) => {
  test.skip(isMobile, 'right click');
  await openMarkup(page, '/floor-1');
  await page.getByRole('button', { name: 'New room', exact: true }).click();
  // in the open courtyard, where there are no rooms
  const corners = [[1900, 1000], [2000, 1000], [2010, 1090], [1950, 1120], [1895, 1085]];
  for (const [x, y] of corners) await clickMap(page, x, y);
  await expect(page.locator('#markup .markup__hint')).toContainText('5 corners so far');
  await page.keyboard.press('Backspace');
  await expect(page.locator('#markup .markup__hint')).toContainText('4 corners so far');
  await clickMap(page, 1895, 1085);
  await page.locator('#map .mk-draw-first').click(); // back on the first corner: closed
  await expect(page.locator('#markup .markup__subtitle')).toContainText('New room');
  await expect(page.locator('#map .mk-vertex')).toHaveCount(5);
  await page.getByLabel('Name', { exact: true }).fill('Bike Room');
  await page.getByLabel('Name', { exact: true }).blur();
  const room = page.locator('#map [data-space-id*="-added-"]');
  await expect(room).toContainText('Bike Room');

  // corner 2 becomes a right angle between its neighbours
  const menu = page.getByRole('menu', { name: 'Markup actions' });
  await page.locator('#map .mk-vertex').nth(1).click({ button: 'right' });
  await menu.getByRole('menuitem', { name: 'Make this a right angle' }).click();
  const pts = await page.locator('#map .mk-vertex').evaluateAll((nodes) => nodes.map((n) => [Number(n.getAttribute('cx')), Number(n.getAttribute('cy'))]));
  const [a, v, b] = pts;
  const dot = (a[0] - v[0]) * (b[0] - v[0]) + (a[1] - v[1]) * (b[1] - v[1]);
  expect(Math.abs(dot) / (Math.hypot(a[0] - v[0], a[1] - v[1]) * Math.hypot(b[0] - v[0], b[1] - v[1]))).toBeLessThan(0.01);

  // an edge becomes a curve, and straight again
  const shape = room.locator('.space__shape');
  await expect(shape).not.toHaveAttribute('d', /A/);
  await page.locator('#map .mk-edge').nth(3).click({ button: 'right', force: true });
  await menu.getByRole('menuitem', { name: 'Make this edge a smooth curve' }).click();
  await expect(shape).toHaveAttribute('d', /A/);
  await expect(page.locator('#map .mk-mid--curve')).toHaveCount(1);
  await page.locator('#map .mk-mid--curve').click({ button: 'right', force: true });
  await menu.getByRole('menuitem', { name: 'Make this edge straight' }).click();
  await expect(shape).not.toHaveAttribute('d', /A/);

  // it is a room of the map: in the export, and deleted like any mark
  await page.getByRole('button', { name: 'Export / import' }).click();
  const json = JSON.parse(await page.getByLabel('Markup as JSON').inputValue());
  expect(json.marks.find((m: { added?: boolean }) => m.added)).toMatchObject({ kind: 'space', name: 'Bike Room' });
  await page.locator('#markup .markup__editor').getByRole('button', { name: 'Delete' }).click();
  await expect(room).toHaveCount(0);
});

test('the page itself never scrolls, however long the panel gets', async ({ page }) => {
  await openMarkup(page, '/floor-1');
  await page.locator('#markup .markup__body').evaluate((n) => (n.scrollTop = n.scrollHeight));
  await page.locator('#markup [data-reset]').scrollIntoViewIfNeeded();
  await page.evaluate(() => window.scrollTo(0, 500));
  expect(await page.evaluate(() => [window.scrollY, document.querySelector('.app')!.getBoundingClientRect().top])).toEqual([0, 0]);
});

test('markup and corrections can be sent as a GitHub issue or an email', async ({ page }) => {
  // the link is caught, not followed: tests stay off the network
  await page.addInitScript(() => {
    (window as unknown as { opened: string[] }).opened = [];
    window.open = (url) => ((window as unknown as { opened: string[] }).opened.push(String(url)), null);
  });
  const opened = async () => new URL((await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).at(-1)!);
  await openMarkup(page, '/floor-1');
  await page.getByRole('button', { name: 'Send as a GitHub issue' }).click();
  let url = await opened();
  expect(url.pathname).toMatch(/\/issues\/new$/);
  expect(url.searchParams.get('template')).toBe('map-markup.md');
  // the markup itself, or (when it is too long for a link) a note that it was copied instead
  expect(url.searchParams.get('body')).toMatch(/"1-atrium"|copied to your clipboard/);
  await page.getByRole('button', { name: 'Close markup' }).click();

  await page.getByRole('button', { name: 'Corrections', exact: true }).click();
  await page.getByRole('button', { name: 'Pick a room' }).click();
  await page.locator('#map [data-space-id="1-1110"] .space__shape').dispatchEvent('click');
  await page.locator('#corrections textarea[data-field="text"]').fill('This is the board room');
  await page.locator('#corrections').getByRole('button', { name: 'Send as a GitHub issue' }).click();
  url = await opened();
  expect(url.searchParams.get('template')).toBe('map-correction.md');
  expect(url.searchParams.get('body')).toContain('This is the board room');

  // or as an email, the text between two rules
  await page.locator('#corrections').getByRole('button', { name: 'Send as email' }).click();
  url = await opened();
  expect(url.protocol).toBe('mailto:');
  expect(url.pathname).toBe('ball@berkeley.edu');
  expect(url.searchParams.get('subject')).toBe('[Gateway Map] Corrections');
  expect(url.searchParams.get('body')).toMatch(/^Here are corrections from the website\.\r\n\r\n\(please do not edit below this line\)\r\n----\r\n\r\n[^]*This is the board room[^]*\r\n\r\n----\r\n$/);
  await page.getByRole('button', { name: 'Open the markup tools' }).click();
  await page.getByRole('button', { name: 'Send as email' }).click();
  url = await opened();
  expect(url.protocol).toBe('mailto:');
  expect(url.searchParams.get('body')).toMatch(/----\r\n\r\n(\{"marks":\[[^]*\]\}|.*copied to your clipboard.*)\r\n\r\n----/);
});

test('the markup panel has no accessibility violations', async ({ page }) => {
  await openMarkup(page, '/floor-1');
  await page.locator('#map [data-space-id="1-fare-gates"] .space__shape').dispatchEvent('click');
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
});
