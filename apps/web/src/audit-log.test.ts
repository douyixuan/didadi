import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';

describe('Audit Log Explorer (Guest Mode)', () => {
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

  it('lists seeded audit events and filters by action and actorKind (closes #177)', async () => {
    const wsRes = await guestApi.listWorkspaces();
    const wsId = wsRes.workspaces[0]!.id;

    // 1. Unfiltered query returns seeded events
    const all = await guestApi.listAuditEvents(wsId);
    expect(all.events.length).toBeGreaterThanOrEqual(4);

    // Verify presence of human and agent events
    const humanEvents = all.events.filter((e) => e.actorKind === 'human');
    const agentEvents = all.events.filter((e) => e.actorKind === 'agent');
    expect(humanEvents.length).toBeGreaterThan(0);
    expect(agentEvents.length).toBeGreaterThan(0);

    // 2. Filter by action
    const proposalEvents = await guestApi.listAuditEvents(wsId, { action: 'proposal.submitted' });
    expect(proposalEvents.events.length).toBe(1);
    expect(proposalEvents.events[0]?.action).toBe('proposal.submitted');
    expect(proposalEvents.events[0]?.targetType).toBe('proposal');

    // 3. Filter by actorKind
    const onlyAgents = await guestApi.listAuditEvents(wsId, { actorKind: 'agent' });
    expect(onlyAgents.events.length).toBeGreaterThan(0);
    expect(onlyAgents.events.every((e) => e.actorKind === 'agent')).toBe(true);

    const onlyHumans = await guestApi.listAuditEvents(wsId, { actorKind: 'human' });
    expect(onlyHumans.events.length).toBeGreaterThan(0);
    expect(onlyHumans.events.every((e) => e.actorKind === 'human')).toBe(true);

    // 4. Limit parameter
    const limited = await guestApi.listAuditEvents(wsId, { limit: 2 });
    expect(limited.events.length).toBe(2);
  });
});
