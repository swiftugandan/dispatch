import { expect, test } from '@playwright/test';

test.describe('Dispatch End-to-End Smoke & Security Flows', () => {
  test('loads runtime config, health endpoint, and renders the Dispatch operations shell', async ({
    page,
    request,
  }) => {
    const health = await request.get('/api/health');
    expect(health.ok()).toBeTruthy();
    const healthJson = (await health.json()) as { ok: boolean; authMode?: string };
    expect(healthJson.ok).toBe(true);

    const runtimeCfg = await request.get('/runtime-config.js');
    expect(runtimeCfg.ok()).toBeTruthy();
    const cfgScript = await runtimeCfg.text();
    expect(cfgScript).toContain('window.__DISPATCH_RUNTIME_CONFIG__');

    await page.goto('/');
    await expect(page).toHaveTitle(/Dispatch/i);
    await expect(page.locator('#root')).toBeVisible();
  });

  test('enforces CSRF Origin validation and workspace path traversal protection', async ({
    request,
  }) => {
    const crossOrigin = await request.post('/api/tasks', {
      headers: {
        Origin: 'https://evil.example.com',
        'Content-Type': 'application/json',
      },
      data: { title: 'Should be blocked by Origin check' },
    });
    expect(crossOrigin.status()).toBe(403);

    const traversal = await request.get('/api/workspace/task_1/file?path=../../etc/passwd');
    expect([400, 401, 403, 503]).toContain(traversal.status());
    expect(traversal.ok()).toBeFalsy();
  });

  test('supports full board snapshot and task CRUD lifecycle when database is online', async ({
    request,
    page,
  }) => {
    const boardRes = await request.get('/api/board');
    if (boardRes.status() === 503 || boardRes.status() === 401) {
      // Stateless smoke mode without backing Postgres/session
      return;
    }
    expect(boardRes.ok()).toBeTruthy();

    const createRes = await request.post('/api/tasks', {
      data: {
        title: 'E2E Verification Task',
        description: 'Created and deleted by Playwright E2E suite',
        column: 'backlog',
        priority: 'medium',
        assigneeId: 'none',
      },
    });
    expect(createRes.status()).toBe(201);
    const created = (await createRes.json()) as { task: { id: string; title: string } };
    expect(created.task.title).toBe('E2E Verification Task');

    await page.goto('/');
    await expect(page.getByText('E2E Verification Task')).toBeVisible({ timeout: 10_000 });

    const delRes = await request.delete(`/api/tasks/${created.task.id}`);
    expect(delRes.ok()).toBeTruthy();
  });
});
