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

  it('records proposal.accepted and proposal.rejected in workspace audit log (closes #179)', async () => {
    const wsRes = await guestApi.listWorkspaces();
    const wsId = wsRes.workspaces[0]!.id;

    // 1. Initial seeded state: only proposal.submitted exists
    const initialEvents = await guestApi.listAuditEvents(wsId);
    expect(initialEvents.events.some((e) => e.action === 'proposal.accepted')).toBe(false);
    expect(initialEvents.events.some((e) => e.action === 'proposal.rejected')).toBe(false);

    // 2. Reject the initial sample proposal
    const proposals = await guestApi.listProposals(wsId);
    const sampleProposal = proposals.proposals[0]!;
    expect(sampleProposal.status).toBe('open');

    await guestApi.rejectProposal(wsId, sampleProposal.id);

    // Verify rejection audit event exists with correct metadata
    const afterReject = await guestApi.listAuditEvents(wsId);
    const rejectEvent = afterReject.events.find((e) => e.action === 'proposal.rejected');
    expect(rejectEvent).toBeDefined();
    expect(rejectEvent?.actorKind).toBe('human');
    expect(rejectEvent?.targetType).toBe('proposal');
    expect(rejectEvent?.targetId).toBe(sampleProposal.id);
    expect(rejectEvent?.details?.documentId).toBe(sampleProposal.documentId);
    expect(rejectEvent?.details?.summary).toBe(sampleProposal.summary);

    // Verify filtering specifically for proposal.rejected
    const filteredReject = await guestApi.listAuditEvents(wsId, { action: 'proposal.rejected' });
    expect(filteredReject.events.length).toBe(1);
    expect(filteredReject.events[0]?.id).toBe(rejectEvent?.id);

    // 3. Reset demo restores clean seeded state
    resetGuestState();
    const afterReset = await guestApi.listAuditEvents(wsId);
    expect(afterReset.events.some((e) => e.action === 'proposal.rejected')).toBe(false);

    // 4. Accept the restored sample proposal
    const restoredProposals = await guestApi.listProposals(wsId);
    const restoredProposal = restoredProposals.proposals[0]!;
    expect(restoredProposal.status).toBe('open');

    const acceptRes = await guestApi.acceptProposal(wsId, restoredProposal.id);
    expect(acceptRes.proposal.status).toBe('accepted');

    // Verify accept audit event exists with correct metadata
    const afterAccept = await guestApi.listAuditEvents(wsId);
    const acceptEvent = afterAccept.events.find((e) => e.action === 'proposal.accepted');
    expect(acceptEvent).toBeDefined();
    expect(acceptEvent?.actorKind).toBe('human');
    expect(acceptEvent?.targetType).toBe('proposal');
    expect(acceptEvent?.targetId).toBe(restoredProposal.id);
    expect(acceptEvent?.details?.documentId).toBe(restoredProposal.documentId);
    expect(acceptEvent?.details?.commitSha).toBe(acceptRes.document.headCommit);
    expect(acceptEvent?.details?.summary).toBe(restoredProposal.summary);

    // Verify filtering specifically for proposal.accepted
    const filteredAccept = await guestApi.listAuditEvents(wsId, { action: 'proposal.accepted' });
    expect(filteredAccept.events.length).toBe(1);
    expect(filteredAccept.events[0]?.id).toBe(acceptEvent?.id);
  });

  it('records workspace.created audit event when a new workspace is created in guest mode (closes #185)', async () => {
    // 1. Create a new workspace
    const wsName = 'QA Synthetic Audit 3112';
    const wsSlug = 'qa-synthetic-audit-3112';
    const { workspace: newWs } = await guestApi.createWorkspace(wsName, wsSlug);

    // 2. Query audit events for the new workspace
    const auditRes = await guestApi.listAuditEvents(newWs.id);
    expect(auditRes.events.length).toBe(1);

    const createdEvent = auditRes.events[0]!;
    expect(createdEvent.action).toBe('workspace.created');
    expect(createdEvent.actorKind).toBe('human');
    expect(createdEvent.targetType).toBe('workspace');
    expect(createdEvent.targetId).toBe(newWs.id);
    expect(createdEvent.workspaceId).toBe(newWs.id);
    expect(createdEvent.details?.name).toBe(wsName);
    expect(createdEvent.details?.slug).toBe(wsSlug);

    // 3. Filter by action workspace.created
    const filteredAction = await guestApi.listAuditEvents(newWs.id, { action: 'workspace.created' });
    expect(filteredAction.events.length).toBe(1);
    expect(filteredAction.events[0]?.id).toBe(createdEvent.id);

    // 4. Filter by actorKind human
    const filteredActor = await guestApi.listAuditEvents(newWs.id, { actorKind: 'human' });
    expect(filteredActor.events.length).toBe(1);
    expect(filteredActor.events[0]?.id).toBe(createdEvent.id);

    // 5. Filter by other actions returns 0
    const filteredEmpty = await guestApi.listAuditEvents(newWs.id, { action: 'proposal.submitted' });
    expect(filteredEmpty.events.length).toBe(0);

    // 6. Verify original HQ workspace events are separate and preserved
    const wsList = await guestApi.listWorkspaces();
    const hqWs = wsList.workspaces.find((w) => w.id !== newWs.id)!;
    const hqAudit = await guestApi.listAuditEvents(hqWs.id);
    expect(hqAudit.events.length).toBeGreaterThan(0);
    expect(hqAudit.events.every((e) => e.workspaceId === hqWs.id)).toBe(true);
  });
});
