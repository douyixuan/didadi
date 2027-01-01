import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';
import { api } from './api.js';

describe('Workspace Webhooks Management (closes #192)', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    const mockStorage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value);
      },
      removeItem: (key: string) => {
        store.delete(key);
      },
      clear: () => store.clear(),
      key: (i: number) => Array.from(store.keys())[i] ?? null,
      get length() {
        return store.size;
      },
    };
    Object.defineProperty(globalThis, 'localStorage', {
      value: mockStorage,
      writable: true,
      configurable: true,
    });
    setGuestMode(true);
    resetGuestState();
  });

  it('lists seeded webhooks for the workspace', async () => {
    const wsRes = await api.listWorkspaces();
    const wsId = wsRes.workspaces[0]!.id;

    const res = await api.listWebhooks(wsId);
    expect(res.webhooks.length).toBeGreaterThanOrEqual(1);

    const demo = res.webhooks[0]!;
    expect(demo.url).toBe('https://webhook.site/didadi-demo');
    expect(demo.events).toContain('message.created');
    expect(demo.hasSecret).toBe(true);
    expect(demo.active).toBe(true);
  });

  it('creates, tests, and deletes a new webhook subscription', async () => {
    const wsRes = await api.listWorkspaces();
    const wsId = wsRes.workspaces[0]!.id;

    // 1. Create a new webhook subscription
    const createRes = await api.createWebhook(wsId, {
      url: 'https://ci.example.com/hooks/didadi',
      description: 'Production CI Dispatcher',
      events: ['proposal.accepted', 'document.saved'],
      secret: 'super-secret-hmac-key-123456789',
    });

    expect(createRes.webhook).toBeDefined();
    expect(createRes.webhook.id).toMatch(/^[0-9a-f-]{36}$/);
    expect(createRes.webhook.url).toBe('https://ci.example.com/hooks/didadi');
    expect(createRes.webhook.description).toBe('Production CI Dispatcher');
    expect(createRes.webhook.events).toEqual(['proposal.accepted', 'document.saved']);
    expect(createRes.webhook.hasSecret).toBe(true);
    expect(createRes.webhook.active).toBe(true);

    // 2. Verify webhook appears in list
    const listAfterCreate = await api.listWebhooks(wsId);
    expect(listAfterCreate.webhooks.some((w) => w.id === createRes.webhook.id)).toBe(true);

    // 3. Test delivery ping
    const testRes = await api.testWebhook(wsId, createRes.webhook.id);
    expect(testRes.ok).toBe(true);
    expect(testRes.status).toBe(200);

    // 4. Delete webhook
    const deleteRes = await api.deleteWebhook(wsId, createRes.webhook.id);
    expect(deleteRes.ok).toBe(true);

    // 5. Verify webhook is removed from list
    const listAfterDelete = await api.listWebhooks(wsId);
    expect(listAfterDelete.webhooks.some((w) => w.id === createRes.webhook.id)).toBe(false);
  });

  it('rejects testing nonexistent webhook subscription', async () => {
    const wsRes = await api.listWorkspaces();
    const wsId = wsRes.workspaces[0]!.id;

    await expect(api.testWebhook(wsId, 'nonexistent-id')).rejects.toThrow(
      /Webhook subscription not found/,
    );
  });
});
