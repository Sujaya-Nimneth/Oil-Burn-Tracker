import { test, expect } from '@playwright/test';
import { existsSync } from 'node:fs';
import { join } from 'node:path';

const empty = { type: 'FeatureCollection', features: [] };
const overview = '/dashboard/overview';

// Serve the real static export through Chromium interception. Never send
// requests to live satellite, map tile or submission endpoints.
test.beforeEach(async ({ context }) => {
  await context.route('**/*', async (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== 'https://dashboard.test') return route.abort();
    if (url.pathname === '/api/firms') return route.fulfill({ json: empty });
    const file = join('out', url.pathname);
    const path = existsSync(file + '.html') ? file + '.html' : file;
    if (!existsSync(path)) return route.fulfill({ status: 404 });
    return route.fulfill({ path });
  });
});

test('About supports keyboard dismissal with blocked storage and skips timeline fetches', async ({
  page
}) => {
  const requests: string[] = [];
  page.on('request', (r) => {
    if (/\/(auto-.*|casualty-anchors)\.json/.test(r.url()))
      requests.push(r.url());
  });
  await page.addInitScript(() => {
    Storage.prototype.getItem = Storage.prototype.setItem = () => {
      throw new Error('Storage blocked');
    };
  });
  await page.goto('/dashboard/about');
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator(':focus')).toHaveCount(1);
  await dialog.getByRole('button', { name: /I Understand/ }).press('Enter');
  await expect(dialog).toBeHidden();
  await page.keyboard.press('Tab');
  await expect(page.locator('body :focus')).toHaveCount(1);
  expect(requests).toEqual([]);
});

test.describe('dashboard', () => {
  test.beforeEach(async ({ page }) => {
    await page.addInitScript(() =>
      localStorage.setItem('obt-agreement-v1', '1')
    );
  });

  test('distinguishes an unavailable feed from a successful zero', async ({
    page
  }) => {
    let calls = 0;
    await page.route('**/api/firms?*', (route) =>
      ++calls === 1
        ? route.fulfill({ status: 503 })
        : route.fulfill({ json: empty })
    );
    await page.route('**/firms-latest.json', (route) =>
      route.fulfill({ status: 503 })
    );
    await page.goto('/dashboard/fires');
    const status = page.getByTestId('fire-source-status');
    await expect(status).toContainText('Satellite feed unavailable');
    await status.getByRole('button', { name: 'Retry' }).click();
    await expect(status).toContainText('(live)');
    await expect(status).toContainText('0 regional detections');
    expect(calls).toBe(2);
  });

  test('shows a partial-load warning and retries the missing source', async ({
    page
  }) => {
    let calls = 0;
    await page.route('**/auto-daily-stats.json', (route) =>
      ++calls === 1
        ? route.fulfill({ status: 503 })
        : route.fulfill({ json: [] })
    );
    await page.goto(overview);
    const warning = page
      .getByRole('status')
      .filter({ hasText: 'Daily casualty model' });
    await warning.getByRole('button', { name: 'Retry' }).click();
    await expect.poll(() => calls).toBe(2);
    await expect(warning).toBeHidden();
  });

  test('finds an archive-only result after retry and restores the feed', async ({
    page
  }) => {
    const title = 'ArchiveOnlyFixture';
    let calls = 0;
    await page.route('**/auto-events-archive.json', (route) =>
      ++calls === 1
        ? route.fulfill({ status: 503 })
        : route.fulfill({
            json: [
              {
                id: 'auto-archived',
                date: '2024-01-01',
                title,
                description: 'Archived story',
                category: 'diplomatic'
              }
            ]
          })
    );
    await page.goto(overview);
    const search = page.getByLabel('Search events, facilities, and locations');
    await expect(
      page.getByRole('button', { name: 'Load full history' })
    ).toBeVisible();
    expect(calls).toBe(0);
    await search.fill(title);
    await page.getByRole('button', { name: 'Retry archive load' }).click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Strikes', exact: true }).click();
    await expect(page.getByText('No matching events found.')).toBeVisible();
    await page.getByRole('button', { name: 'All', exact: true }).click();
    await expect(page.getByText(title, { exact: true })).toBeVisible();
    await page.getByLabel('Clear search').click();
    await expect(search).toHaveValue('');
    await expect(page.getByText('No matching events found.')).toBeHidden();
    expect(calls).toBe(2);
  });

  test('supports mobile keyboard tabs and UTC date navigation', async ({
    page
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto(overview);
    await page.getByRole('tab', { name: 'Data' }).press('ArrowRight');
    const feed = page.getByRole('tab', { name: 'Feed' });
    await expect(feed).toBeFocused();
    await expect(feed).toHaveAttribute('aria-selected', 'true');
    const date = page.getByRole('slider', { name: 'Conflict timeline date' });
    await date.press('Home');
    await expect(date).toHaveAttribute('aria-valuetext', /Day 1$/);
    await date.press('ArrowRight');
    await expect(date).toHaveAttribute('aria-valuetext', /Day 2$/);
  });

  test('only enables a personal submission for a stable record and sends its version', async ({
    page
  }) => {
    const recordId = 'gaza:123456abcdef',
      datasetVersion = 'v2-2026-01-01-12345678';
    await page.route('**/memorial-data.json', (route) =>
      route.fulfill({
        json: {
          schemaVersion: 2,
          datasetVersion,
          individualRecords: [
            [recordId, 24, 1, 0, '', ''],
            ['', -1, -1, 0, '', '']
          ],
          aggregates: [
            {
              region: 'West Bank',
              regionIndex: 1,
              killed: 10,
              source: 'Fixture'
            }
          ]
        }
      })
    );
    await page.route('**/api/memorial/submit', (route) =>
      route.fulfill({ json: { ok: true } })
    );
    await page.goto('/dashboard/lost');
    await page.getByRole('button', { name: 'Submit general memory' }).click();
    await expect(page.getByRole('dialog')).toContainText(
      'General memorial submission'
    );
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toBeHidden();
    await page
      .getByLabel('Scroll back to top of memorial')
      .evaluate((button) => {
        for (let el = button.parentElement; el; el = el.parentElement) {
          if (
            el.scrollHeight > el.clientHeight &&
            getComputedStyle(el).overflowY === 'auto'
          ) {
            el.scrollTop = el.scrollHeight;
            return;
          }
        }
        throw new Error('No scrollable memorial list');
      });
    const remember = page.getByRole('button', { name: 'remember them' });
    await expect(remember).toHaveCount(1);
    await remember.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText(recordId);
    await dialog.locator('textarea').fill('Offline test memory');
    await dialog.getByLabel(/Your relationship/).click();
    await page.getByRole('option', { name: 'Friend', exact: true }).click();
    const request = page.waitForRequest('**/api/memorial/submit');
    await dialog.getByRole('button', { name: 'Submit memory' }).click();
    expect((await request).postDataJSON()).toMatchObject({
      recordId,
      datasetVersion
    });
  });

  test('loads the exported map worker and seeds it with previously fetched observations', async ({
    page
  }) => {
    const date = new Date().toISOString().slice(0, 10);
    // Hold the feed until mount and delay the base tiles until the feed resolves.
    let releaseFeed!: () => void, releaseTiles!: () => void;
    const mounted = new Promise<void>((resolve) => {
      releaseFeed = resolve;
    });
    const ready = new Promise<void>((resolve) => {
      releaseTiles = resolve;
    });
    await page.route('https://*.arcgisonline.com/**', async (route) => {
      await ready;
      await route.abort();
    });
    await page.route('**/api/firms?*', async (route) => {
      await mounted;
      return route.fulfill({
        json: {
          ...empty,
          features: [
            {
              type: 'Feature',
              geometry: { type: 'Point', coordinates: [50.1546, 26.6427] },
              properties: {
                latitude: 26.6427,
                longitude: 50.1546,
                frp: 50,
                acq_date: date,
                satellite: 'offline-probe'
              }
            }
          ]
        }
      });
    });
    // Observe the GeoJSON handed to the real worker without changing it.
    await page.addInitScript(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, options) {
        if (
          message?.data?.source === 'fires' &&
          JSON.stringify(message.data).includes('offline-probe')
        ) {
          document.documentElement.dataset.firesLoaded = 'yes';
        }
        return Reflect.apply(post, this, [message, options]);
      };
    });
    const fireResponse = page.waitForResponse('**/api/firms?*');
    await page.goto(overview);
    const worker = page.waitForResponse('**/maplibre-gl-worker.js');
    await page
      .getByRole('button', { name: 'Map', exact: true })
      .first()
      .click();
    await expect(page.locator('.maplibregl-canvas')).toBeVisible();
    releaseFeed();
    await (await fireResponse).finished();
    await page.evaluate(
      () =>
        new Promise<void>((resolve) =>
          requestAnimationFrame(() => requestAnimationFrame(() => resolve()))
        )
    );
    releaseTiles();
    expect((await worker).ok()).toBe(true);
    await expect(page.locator('html')).toHaveAttribute(
      'data-fires-loaded',
      'yes',
      { timeout: 15000 }
    );
  });
});
