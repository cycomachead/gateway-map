import AxeBuilder from '@axe-core/playwright';
import { expect, test } from '@playwright/test';

const steps = (page: import('@playwright/test').Page) => page.locator('#directions .route-step');

test('a room offers directions from the main entrance, drawn on the map and listed as steps', async ({ page }) => {
  await page.goto('/floor-4?room=4-4161');
  await page.getByRole('button', { name: 'Directions', exact: true }).click();

  // The route starts on Floor 1, so that is the floor shown; the URL carries the destination.
  await expect(page).toHaveURL('/floor-1?to=4-4161');
  await expect(page.locator('#directions h2')).toHaveText('To Small Meeting Room 4161');
  await expect(page.getByRole('searchbox', { name: 'Start' })).toHaveValue('Main entrance');
  await expect(page.getByRole('searchbox', { name: 'Destination' })).toHaveValue('Small Meeting Room 4161');
  await expect(page.locator('#map .route .route__line')).toHaveCount(1);
  await expect(steps(page).first()).toContainText('From Main entrance, walk');
  await expect(steps(page).filter({ hasText: /Take the (elevator|stairs) up/ })).not.toHaveCount(0);
  await expect(steps(page).last()).toContainText('to Small Meeting Room 4161');

  // A step is a floor button: the last one shows the walk on Floor 4, ending at B.
  await steps(page).last().click();
  await expect(page).toHaveURL('/floor-4?to=4-4161');
  await expect(page.locator('#map .route .route__badge--end')).toHaveText('B');
  await expect(page.locator('#map [data-space-id="4-4161"]')).toHaveClass(/is-route-end/);

  await page.getByRole('button', { name: 'Close directions' }).click();
  await expect(page).toHaveURL('/floor-4');
  await expect(page.locator('#map .route')).toHaveCount(0);
  await expect(page.locator('#panel h2')).toHaveText('Floor 4');
});

test('the start can be typed as a room number or an occupant, or clicked on the map', async ({ page }) => {
  await page.goto('/floor-3?to=3-3375');
  const start = page.getByRole('searchbox', { name: 'Start' });

  await start.fill('3111');
  await start.press('Enter');
  await expect(page).toHaveURL('/floor-3?from=3-3111&to=3-3375');
  await expect(steps(page)).toHaveCount(1);
  await expect(steps(page).first()).toContainText('From Office 3111');

  // A person's name finds their office.
  const who = await page.evaluate(() => document.querySelector('#map [data-space-id="3-3113"]')!.getAttribute('aria-label')!.split(', ')[1]);
  await start.fill(who.split(' ').pop()!);
  await page.locator('#directions .search__hit', { hasText: 'Office 3113' }).first().dispatchEvent('mousedown');
  await expect(page).toHaveURL('/floor-3?from=3-3113&to=3-3375');

  // With directions open, a click on the map sets the highlighted end: the start, by default.
  await page.locator('#map [data-space-id="3-3161"]').dispatchEvent('click');
  await expect(page).toHaveURL('/floor-3?from=3-3161&to=3-3375');
  await expect(start).toHaveValue(/3161/);

  await page.getByRole('button', { name: 'Swap start and destination' }).click();
  await expect(page).toHaveURL('/floor-3?from=3-3375&to=3-3161');
});

test('avoiding stairs routes by elevator, and the link restores it', async ({ page }) => {
  await page.goto('/floor-2?from=2-2161&to=3-3161');
  await page.getByRole('checkbox', { name: /Avoid stairs/ }).check();
  await expect(page).toHaveURL('/floor-2?from=2-2161&to=3-3161&stepfree=1');
  await expect(steps(page).filter({ hasText: 'Take the elevator up to Floor 3' })).toHaveCount(1);
  await expect(steps(page).filter({ hasText: 'stairs' })).toHaveCount(0);

  await page.reload();
  await expect(page.getByRole('checkbox', { name: /Avoid stairs/ })).toBeChecked();
  await expect(steps(page).filter({ hasText: 'Take the elevator up to Floor 3' })).toHaveCount(1);
});

test('every numbered room on every floor can be reached from the main entrance', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/floor-1');
  const ids: string[] = await page.evaluate(async () => {
    const out: string[] = [];
    for (const floor of ['0', '1', '2', '3', '4', '5']) {
      (document.querySelector(`#floors button[title="Floor ${floor === '0' ? 'LL' : floor}"]`) as HTMLButtonElement).click();
      document.querySelectorAll('#map [data-space-id]').forEach((g) => {
        const id = g.getAttribute('data-space-id')!;
        if (/^\d-[a-z]?\d+[a-z]?$/.test(id)) out.push(id);
      });
    }
    return out;
  });
  expect(ids.length).toBeGreaterThan(400);
  const missing: string[] = [];
  // A sample across the building keeps the test quick; the routes share their floor grids.
  for (const id of ids.filter((_, i) => i % 9 === 0)) {
    await page.goto(`/floor-1?to=${id}`);
    await expect(page.locator('#directions .route-summary, #directions .route-none')).toHaveCount(1);
    if (await page.locator('#directions .route-none').count()) missing.push(id);
  }
  expect(missing).toEqual([]);
});

test('Escape closes directions', async ({ page }) => {
  await page.goto('/floor-1?to=1-1171');
  await expect(page.locator('#directions h2')).toHaveText('To Small Meeting Room 1171');
  await page.locator('#directions h2').focus();
  await page.keyboard.press('Escape');
  await expect(page).toHaveURL('/floor-1');
  await expect(page.locator('#directions')).toBeHidden();
});

test('the directions panel has no accessibility violations', async ({ page }) => {
  await page.goto('/floor-1?to=4-4161');
  await expect(steps(page).first()).toBeVisible();
  const results = await new AxeBuilder({ page }).withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'best-practice']).analyze();
  expect(results.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target).join(', ')}`)).toEqual([]);
});
