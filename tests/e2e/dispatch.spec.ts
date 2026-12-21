import { expect, test } from '@playwright/test';

test.describe('Dispatch End-to-End Smoke', () => {
  test('loads runtime config, health endpoint, and renders the Dispatch operations shell', async ({
    page,
    request,
  }) => {
    const health = await request.get('/api/health');
    expect(health.ok()).toBeTruthy();

    const runtimeCfg = await request.get('/runtime-config.js');
    expect(runtimeCfg.ok()).toBeTruthy();
    const cfgScript = await runtimeCfg.text();
    expect(cfgScript).toContain('window.__DISPATCH_RUNTIME_CONFIG__');

    await page.goto('/');
    await expect(page).toHaveTitle(/Dispatch/i);
    await expect(page.locator('#root')).toBeVisible();
  });
});
