import { expect, test } from '@playwright/test';
import { readBuildingData } from '../../tools/site-data/read.ts';

// Who sits where is written in data/rooms/floor-*.yaml (`occupants:` under a room). The tests
// follow whatever the files hold, so they keep passing as people move.
const spaces = readBuildingData().data?.spaces ?? [];
const numbered = (id: string) => /^\d-\d{4}$/.test(id);
const office = spaces.find((s) => s.occupants?.length && numbered(s.id));
const shared = spaces.find((s) => (s.occupants?.length ?? 0) > 1 && numbered(s.id));
const spaceId = office?.id ?? '';
const room = spaceId.split('-')[1] ?? '';
const names = office?.occupants ?? [];
const name = names[0] ?? '';

test.describe('offices with occupants', () => {
  test.skip(!office, 'no room in data/rooms lists occupants');

  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForSelector('#map [data-space-id]');
  });

  test('search finds an office by its occupant, and the details name them', async ({ page }) => {
    const input = page.getByRole('searchbox', { name: 'Search spaces' });
    await input.fill(name);
    const hit = page.locator('.search__hit').first();
    await expect(hit).toContainText(room);
    await expect(hit.locator('.search__who')).toContainText(name);
    await input.press('Enter');
    await expect(page).toHaveURL(new RegExp(`room=${spaceId}$`));
    await expect(page.locator('#panel h2')).toContainText(room);
    await expect(page.locator('#panel .occupants')).toContainText(name);

    // The surname alone is enough.
    await input.fill(name.split(' ').pop()!);
    await expect(page.locator('.search__hit').first()).toContainText(room);
  });

  test('the office is labelled with the name on the map and in the floor list', async ({ page }) => {
    await page.goto(`/floor-${spaceId.split('-')[0]}`);
    const space = page.locator(`#map [data-space-id="${spaceId}"]`);
    await expect(space).toHaveAttribute('aria-label', new RegExp(`${room}, ${name}`));
    const label = space.locator('.space__label');
    await expect(label).toContainText(room);
    for (const part of name.split(' ')) await expect(label).toContainText(part);
    expect(await label.locator('.space__label-name').count()).toBeGreaterThan(0);

    // The list line reads "names · department" when the room has a department too.
    await expect(page.locator(`#panel [data-space-id="${spaceId}"] .list-btn__who`)).toContainText(names.join(', '));
    await space.hover();
    await expect(page.locator('#tooltip')).toContainText(name);
  });
});

test('a shared office lists its occupants as the data file does, in that order', async ({ page }) => {
  test.skip(!shared, 'no room lists more than one occupant');
  await page.goto(`/floor-${shared!.floorId}?room=${shared!.id}`);
  await page.waitForSelector('#map [data-space-id]');
  const listed = (await page.locator('#panel .occupants').innerText()).split('\n').map((s) => s.trim()).filter(Boolean);
  expect(listed).toEqual(shared!.occupants);
});

test('nobody is listed twice in one room', () => {
  for (const s of spaces) expect(new Set(s.occupants ?? []).size, s.id).toBe(s.occupants?.length ?? 0);
});
