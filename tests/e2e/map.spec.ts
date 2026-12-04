import { expect, test } from '@playwright/test';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('#map [data-space-id]');
});

test('opens on the ground floor and can switch to every level', async ({ page }) => {
  await expect(page).toHaveURL('/floor-1');
  await expect(page.locator('#map [data-floor-id]')).toHaveAttribute('data-floor-id', '1');
  await expect(page.locator('#panel h2')).toHaveText('Floor 1');
  // Level 1's detached Southwest block is a second outline path.
  expect(await page.locator('#map .floor__outline').count()).toBe(2);

  const expected: Record<string, number> = { LL: 10, '1': 50, '2': 150, '3': 150, '4': 150, '5': 25 };
  for (const [label, minRooms] of Object.entries(expected)) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('#panel h2')).toHaveText(`Floor ${label}`);
    await expect(page).toHaveURL(`/floor-${label === 'LL' ? '0' : label}`);
    expect(await page.locator('#map [data-space-id]').count()).toBeGreaterThan(minRooms);
  }
});

test('clicking a room selects it and shows details', async ({ page }) => {
  await page.getByRole('button', { name: '4', exact: true }).click();
  await page.locator('[data-space-id="4-4161"] .space__shape').click();
  await expect(page.locator('#panel h2')).toHaveText('Small Meeting Room 4161');
  await expect(page).toHaveURL('/floor-4?room=4-4161');
  await expect(page.locator('#map [data-space-id="4-4161"]')).toHaveClass(/is-selected/);
  await expect(page.locator('#panel .facts')).toContainText('Northeast');

  await page.getByRole('button', { name: 'Back to floor' }).click();
  await expect(page.locator('#panel h2')).toHaveText('Floor 4');
  await expect(page).toHaveURL('/floor-4');
});

test('rooms are addressable by their plan number on every floor', async ({ page }) => {
  await page.getByRole('button', { name: '3', exact: true }).click();
  await page.locator('[data-space-id="3-3161"] .space__shape').click();
  await expect(page.locator('#panel h2')).toHaveText('Small Meeting Room 3161');
  await expect(page.locator('#panel .facts')).toContainText('Northeast');

  await page.getByRole('button', { name: '1', exact: true }).click();
  await page.locator('[data-space-id="1-1210"] .space__shape').click();
  await expect(page.locator('#panel h2')).toHaveText('Lecture Hall 1210');

  await page.getByRole('button', { name: 'LL', exact: true }).click();
  await page.locator('[data-space-id="0-b1342"] .space__shape').click();
  await expect(page.locator('#panel h2')).toHaveText('Shipping & Receiving B1342');
});

test('open workspaces show their desks, and the research labs are plain boxes', async ({ page }) => {
  await page.getByRole('button', { name: '4', exact: true }).click();
  // Desks are drawn as context only: many of them, none of them focusable or clickable.
  expect(await page.locator('#map .furniture .desk').count()).toBeGreaterThan(200);
  await expect(page.locator('#map .furniture')).toHaveAttribute('aria-hidden', 'true');
  // Labs 4131, 4184 and 4192 are rectangles on the plan: four corners each.
  for (const id of ['4-4131', '4-4184', '4-4192']) {
    const d = (await page.locator(`[data-space-id="${id}"] .space__shape`).getAttribute('d')) ?? '';
    expect(d.match(/[ML]/g)?.length, `${id} should be a box`).toBe(4);
  }
  // Open offices are the blocks spanned by their desks: 4330 is a plain quad like on the
  // wayfinding signs, 4160 a single compact polygon, and the hallways between them (the plan's
  // corridor labels) are left blank, not drawn as rooms.
  const quad = (await page.locator('[data-space-id="4-4330"] .space__shape').getAttribute('d')) ?? '';
  expect(quad.match(/[MLA]/g)?.length).toBe(4);
  const open = (await page.locator('[data-space-id="4-4160"] .space__shape').getAttribute('d')) ?? '';
  expect(open.match(/M/g)?.length).toBe(1);
  expect(await page.locator('#map [data-space-id="4-4corr18"]').count()).toBe(0);
});

test('keyboard users can select a room with Enter', async ({ page }) => {
  await page.getByRole('button', { name: '4', exact: true }).click();
  await page.locator('#map [data-space-id="4-4131"]').focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#panel h2')).toHaveText('General Research Lab 4131');
  await expect(page).toHaveURL('/floor-4?room=4-4131');
});

test('search finds rooms by number and by feature, across floors', async ({ page }) => {
  const input = page.getByRole('searchbox', { name: 'Search spaces' });
  await input.fill('4355');
  await expect(page.locator('.search__hit')).toHaveCount(1);
  await input.press('Enter');
  await expect(page.locator('#panel h2')).toHaveText('Large Meeting Room 4355');
  await expect(page.locator('#map [data-floor-id]')).toHaveAttribute('data-floor-id', '4');
  await expect(page).toHaveURL('/floor-4?room=4-4355');

  await input.fill('2322');
  await input.press('Enter');
  await expect(page.locator('#panel h2')).toHaveText('Assembly Lab 2322');
  await expect(page.locator('#map [data-floor-id]')).toHaveAttribute('data-floor-id', '2');
  await expect(page).toHaveURL('/floor-2?room=2-2322');

  await input.fill('lactation');
  await expect(page.locator('.search__hit').first()).toContainText('Lactation Room');
});

test('category filters dim non-matching rooms and filter the list', async ({ page }) => {
  await page.getByRole('button', { name: '4', exact: true }).click();
  await page.getByRole('button', { name: 'Labs' }).click();
  await expect(page.locator('#map [data-space-id="4-4161"]')).toHaveClass(/is-dimmed/);
  await expect(page.locator('#map [data-space-id="4-4131"]')).not.toHaveClass(/is-dimmed/);
  await expect(page.locator('#panel .list-btn')).toHaveCount(6);
  await expect(page.locator('#panel .list-btn').first()).toContainText('Lab');
});

test('wheel zoom and drag pan change the view', async ({ page }) => {
  const map = page.locator('#map');
  const before = await map.getAttribute('viewBox');
  const box = (await map.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, -300);
  const zoomed = await map.getAttribute('viewBox');
  expect(zoomed).not.toBe(before);

  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 120, box.y + box.height / 2 + 40, { steps: 5 });
  await page.mouse.up();
  expect(await map.getAttribute('viewBox')).not.toBe(zoomed);
  // A drag must not select whatever room ends up under the pointer.
  await expect(page.locator('#panel h2')).toHaveText('Floor 1');
});

test('Hearst Avenue is drawn north of the building on every floor', async ({ page }) => {
  for (const label of ['LL', '1', '2', '3', '4', '5']) {
    await page.getByRole('button', { name: label, exact: true }).click();
    const street = page.locator('#map [data-street-id="hearst"]');
    await expect(street).toHaveAttribute('aria-hidden', 'true');
    await expect(street.locator('textPath')).toHaveText('Hearst Avenue');
    // The street runs above (north of) the building's outline.
    const road = (await street.locator('.street__road').boundingBox())!;
    const outline = (await page.locator('#map .floor__outline').first().boundingBox())!;
    expect(road.y).toBeLessThan(outline.y);
  }
});

test('every floor shows its atrium, and floor 5 its roof terrace', async ({ page }) => {
  for (const label of ['1', '2', '3']) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator(`#map [data-space-id="${label}-atrium"]`)).toHaveCount(1);
  }
  await page.getByRole('button', { name: '5', exact: true }).click();
  await expect(page.locator('#map [data-space-id="5-skylight"]')).toHaveCount(1);
  // The terrace wraps around the indoor blocks: they are holes in it.
  const d = (await page.locator('[data-space-id="5-terrace"] .space__shape').getAttribute('d')) ?? '';
  expect(d.match(/M/g)?.length).toBeGreaterThan(1);
});

// The piazzas the website floor plans shade gold (tools/trace_colour): the plan's numbered ones
// and, as `piazza-n`, those the CAD sheets leave without a label.
const PIAZZAS: Record<string, string[]> = {
  '1': ['1004', 'piazza-1', 'piazza-2', 'piazza-3'],
  '2': ['2002', '2004', '2005', '2007', 'piazza-1', 'piazza-2'],
  '3': ['3002', '3004', '3005', '3007', 'piazza-1', 'piazza-2'],
  '4': ['4002', '4004', '4005', '4007', 'piazza-1', 'piazza-2'],
};

test('the piazzas are smooth shapes traced from the website plans, clear of every room', async ({ page }) => {
  for (const [label, ids] of Object.entries(PIAZZAS)) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('#map [data-floor-id]')).toHaveAttribute('data-floor-id', label);
    for (const id of ids) {
      const space = page.locator(`#map [data-space-id="${label}-${id}"]`);
      // the one by the main doors is the front desk
      await expect(space).toHaveClass(`${label}-${id}` === '1-piazza-2' ? /space--amenity/ : /space--study/);
      const d = (await space.locator('.space__shape').getAttribute('d')) ?? '';
      // a few sweeping arcs, not a zigzag traced around the furniture, and no holes for chairs
      expect(d.match(/A/g)?.length ?? 0, `${label}-${id} arcs`).toBeGreaterThanOrEqual(3);
      expect(d.match(/[LA]/g)?.length ?? 0, `${label}-${id} edges`).toBeLessThan(40);
      expect(d.match(/M/g)?.length, `${label}-${id} rings`).toBe(1);
    }
    // every piazza lies inside the building and on no other room
    const stray = await page.evaluate((spaceIds) => {
      const outlines = [...document.querySelectorAll<SVGPathElement>('#map .floor__outline')];
      const shapes = [...document.querySelectorAll<SVGGElement>('#map [data-space-id]')].map((g) => ({
        id: g.dataset.spaceId!,
        path: g.querySelector<SVGPathElement>('.space__shape')!,
      }));
      const found: string[] = [];
      for (const id of spaceIds) {
        const own = shapes.find((s) => s.id === id)!.path;
        const length = own.getTotalLength();
        for (let i = 0; i < 150; i++) {
          const at = own.getPointAtLength((length * i) / 150);
          const p = new DOMPoint(at.x, at.y);
          if (!outlines.some((o) => o.isPointInFill(p))) found.push(`${id} leaves the building`);
          const other = shapes.find((s) => s.id !== id && s.path.isPointInFill(p));
          if (other) found.push(`${id} runs over ${other.id}`);
        }
      }
      return [...new Set(found)];
    }, ids.map((id) => `${label}-${id}`));
    expect(stray).toEqual([]);
  }
});

test('the unnumbered piazzas are named, labelled and listed', async ({ page }) => {
  await page.getByRole('button', { name: '3', exact: true }).click();
  const piazza = page.locator('#map [data-space-id="3-piazza-1"]');
  await expect(piazza.locator('text').first()).toHaveText('Piazza');
  await piazza.locator('.space__shape').click({ force: true });
  await expect(page).toHaveURL(/room=3-piazza-1/);
  await expect(page.locator('#panel')).toContainText('Piazza – Informal Collab');
  // Floor 1's are open study spaces, as the plan calls its numbered one
  await page.getByRole('button', { name: '1', exact: true }).click();
  await expect(page.locator('#map [data-space-id="1-piazza-1"] text').first()).toHaveText('Open Study');
});

test('floors 2–4 take their outline from the website plan: straight facades and arcs for the bays', async ({ page }) => {
  for (const label of ['2', '3', '4']) {
    await page.getByRole('button', { name: label, exact: true }).click();
    await expect(page.locator('#map [data-floor-id]')).toHaveAttribute('data-floor-id', label);
    const d = (await page.locator('#map .floor__outline').first().getAttribute('d')) ?? '';
    expect(d.match(/A/g)?.length ?? 0).toBeGreaterThan(20);
    expect(d.match(/[LA]/g)?.length ?? 0).toBeLessThan(70);
    // no room reaches outside it
    const outside = await page.evaluate(() => {
      const outline = document.querySelector<SVGPathElement>('#map .floor__outline')!;
      const out: string[] = [];
      for (const g of document.querySelectorAll<SVGGElement>('#map [data-space-id]')) {
        const path = g.querySelector<SVGPathElement>('.space__shape')!;
        const length = path.getTotalLength();
        let n = 0;
        for (let i = 0; i < 60; i++) {
          const at = path.getPointAtLength((length * i) / 60);
          if (!outline.isPointInFill(new DOMPoint(at.x, at.y))) n++;
        }
        if (n > 1) out.push(g.dataset.spaceId!);
      }
      return out;
    });
    expect(outside).toEqual([]);
  }
});

test('the lower level has round study spaces B1030 and B1010', async ({ page }) => {
  await page.getByRole('button', { name: 'LL', exact: true }).click();
  for (const id of ['0-b1030', '0-b1010']) {
    await expect(page.locator(`#map [data-space-id="${id}"]`)).toHaveClass(/space--study/);
  }
  await expect(page.locator('#map [data-space-id="0-main-stair"]')).toHaveCount(1);
});

test('the East Stair stays inside the building on every floor', async ({ page }) => {
  for (const label of ['1', '2', '3', '4']) {
    await page.getByRole('button', { name: label, exact: true }).click();
    const outside = await page.locator(`#map [data-space-id="${label}-east-stair"] .space__shape`).evaluate((stair: SVGPathElement) => {
      const outlines = [...document.querySelectorAll<SVGPathElement>('#map .floor__outline')];
      const length = stair.getTotalLength();
      let count = 0;
      for (let i = 0; i < 100; i++) {
        const p = stair.getPointAtLength((length * i) / 100);
        if (!outlines.some((o) => o.isPointInFill(new DOMPoint(p.x, p.y)))) count++;
      }
      return count;
    });
    expect(outside).toBe(0);
  }
});

test('the Floor 1 lecture halls and drone lab never overlap, and the hallway behind them is blank', async ({ page }) => {
  expect(await page.locator('#map [data-space-id="1-east-hallway"]').count()).toBe(0);
  const shared = await page.evaluate(() => {
    const shapes = ['1210', '1220', '1230'].map((id) => document.querySelector<SVGPathElement>(`[data-space-id="1-${id}"] .space__shape`)!);
    let count = 0;
    for (let i = 0; i < shapes.length; i++) {
      for (let j = i + 1; j < shapes.length; j++) {
        const a = shapes[i].getBBox();
        for (let x = a.x; x <= a.x + a.width; x += 4) {
          for (let y = a.y; y <= a.y + a.height; y += 4) {
            const p = new DOMPoint(x, y);
            if (shapes[i].isPointInFill(p) && shapes[j].isPointInFill(p)) count++;
          }
        }
      }
    }
    return count;
  });
  // shared walls may touch a sample point or two, an overlap covers many
  expect(shared).toBeLessThan(5);
});

test('exterior doors are entrance markers, not notches in the outline', async ({ page }) => {
  expect(await page.locator('#map .poi--exit').count()).toBeGreaterThan(5);
});
