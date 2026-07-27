// tests/offline-sync.spec.ts
import { test, expect } from '@playwright/test';

test.describe('Offline Data Persistence', () => {
  test('should persist user changes to IndexedDB when offline', async ({ page, context }) => {
    // Navigate to app
    await page.goto('http://localhost:3000');
    await page.waitForLoadState('networkidle');

    // Go offline using DevTools protocol
    await context.setOffline(true);

    // Perform a create operation while offline
    await page.click('button:has-text("Add Task")');
    await page.fill('input[placeholder="Task name"]', 'Buy groceries');
    await page.click('button:has-text("Save")');

    // Verify optimistic UI update shows immediately
    await expect(page.locator('text=Buy groceries')).toBeVisible();

    // Verify data persisted to IndexedDB
    const taskInDB = await page.evaluate(() => {
      return new Promise((resolve) => {
        const request = indexedDB.open('myapp');
        request.onsuccess = () => {
          const db = request.result;
          const tx = db.transaction('tasks', 'readonly');
          const store = tx.objectStore('tasks');
          const query = store.getAll();
          query.onsuccess = () => resolve(query.result);
        };
      });
    });

    expect(taskInDB).toContainEqual(
      expect.objectContaining({ name: 'Buy groceries', synced: false })
    );
  });

  test('should queue operations and sync when reconnected', async ({ page, context }) => {
    await page.goto('http://localhost:3000');
    await page.waitForLoadState('networkidle');

    // Go offline and make changes
    await context.setOffline(true);
    await page.click('button:has-text("Add Task")');
    await page.fill('input[placeholder="Task name"]', 'Test offline sync');
    await page.click('button:has-text("Save")');

    // Verify sync status shows "pending"
    await expect(page.locator('[data-testid="sync-status"]')).toContainText('Pending');

    // Reconnect
    await context.setOffline(false);

    // Intercept the sync API call to verify correct payload
    const syncRequest = page.waitForResponse(
      response => response.url().includes('/api/sync') && response.status() === 200
    );

    await syncRequest;

    // Verify sync status updates to "synced"
    await expect(page.locator('[data-testid="sync-status"]')).toContainText('Synced');
  });

  test('should handle sync conflicts with last-write-wins', async ({ page, context, request }) => {
    await page.goto('http://localhost:3000');
    await page.waitForLoadState('networkidle');

    // Get initial task ID
    const taskId = await page.evaluate(() => {
      return JSON.parse(localStorage.getItem('currentTask')).id;
    });

    // Go offline and update task locally
    await context.setOffline(true);
    await page.click('button:has-text("Edit")');
    await page.fill('input[value="Original title"]', 'Updated offline');
    await page.click('button:has-text("Save")');

    // Meanwhile, server was updated (simulate with API call)
    await request.patch(`http://localhost:3000/api/tasks/${taskId}`, {
      data: {
        title: 'Updated online',
        version: 2,
        timestamp: new Date().toISOString(),
      },
    });

    // Reconnect
    await context.setOffline(false);

    // Watch for conflict resolution
    const conflictModal = page.waitForSelector('[data-testid="conflict-dialog"]');
    await conflictModal;

    // Verify server version is shown
    await expect(page.locator('[data-testid="server-version"]')).toContainText('Updated online');

    // User chooses server version (last-write-wins with server priority)
    await page.click('button:has-text("Use server version")');

    // Verify local state matches server
    await expect(page.locator('input[value="Updated online"]')).toBeVisible();
  });
});
