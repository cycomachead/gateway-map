import { expect, test } from '@playwright/test';
import { readBuildingData } from '../../tools/site-data/read.ts';

// A room's department is `department:` under the room in data/rooms/floor-*.yaml; the tests
// follow whatever the files hold.
const spaces = readBuildingData().data?.spaces ?? [];
const data = readBuildingData().data;
const assigned = spaces.find((s) => s.department);
// a room whose department has both a full name and a website in data/building.yaml
const described = spaces.find((s) => s.department && data!.departments[s.department]?.name && data!.departments[s.department]?.url);
const reservable = spaces.find((s) => s.tags?.includes('reservable'));

test.describe('departments', () => {
  test.skip(!assigned, 'no room in data/rooms has a department');

  test('a room shows its department in the details, the list and search', async ({ page }) => {
    const { id: spaceId, floorId, department } = assigned!;
    await page.goto(`/floor-${floorId}?room=${spaceId}`);
    await page.waitForSelector('#map [data-space-id]');
    await expect(page.locator('#panel .facts')).toContainText(department!);
    await expect(page.locator('#panel .department')).toHaveText(department!);

    await page.getByRole('button', { name: 'Back to floor' }).click();
    await expect(page.locator(`#panel [data-space-id="${spaceId}"] .list-btn__who`)).toContainText(department!);

    const input = page.getByRole('searchbox', { name: 'Search spaces' });
    await input.fill(department!.split(/\s+/)[0]);
    await expect(page.locator('.search__hit').first().locator('.search__who')).toContainText(department!);
  });
});

test("a room's details give its department's full name, linked to the department's website", async ({ page }) => {
  test.skip(!described, 'no department in data/building.yaml has both a name and a url');
  const { name, url } = data!.departments[described!.department!];
  await page.goto(`/floor-${described!.floorId}?room=${described!.id}`);
  await page.waitForSelector('#map [data-space-id]');
  await expect(page.locator('#panel .department')).toHaveText(described!.department!);
  const link = page.locator('#panel .department__more a');
  await expect(link).toHaveText(name!);
  await expect(link).toHaveAttribute('href', url!);
});

test('every department a room names is listed in data/building.yaml', () => {
  for (const s of spaces) if (s.department) expect(Object.keys(data!.departments), s.id).toContain(s.department);
});

test('a room tagged reservable shows the tag', async ({ page }) => {
  test.skip(!reservable, 'no room is tagged reservable');
  await page.goto(`/floor-${reservable!.floorId}?room=${reservable!.id}`);
  await page.waitForSelector('#map [data-space-id]');
  await expect(page.locator('#panel .facts .tag', { hasText: 'reservable' })).toHaveCount(1);
});
