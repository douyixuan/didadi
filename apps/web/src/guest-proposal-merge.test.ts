import { describe, it, expect, beforeEach } from 'vitest';
import { guestApi, resetGuestState, setGuestMode, threeWayLineMerge } from './guest-mode.js';

describe('Guest Preview Proposal 3-Way Merge (closes #191, fixes #78)', () => {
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

  describe('threeWayLineMerge algorithm', () => {
    it('merges non-overlapping changes cleanly', () => {
      const base = ['Title', '', 'Section 1', 'Content 1', '', 'Section 2', 'Content 2'].join('\n');
      const human = ['Title - QA Edit', '', 'Section 1', 'Content 1', '', 'Section 2', 'Content 2'].join('\n');
      const incoming = ['Title', '', 'Section 1', 'Content 1', '', 'Section 2', 'Content 2 with updates', 'Added line'].join('\n');

      const result = threeWayLineMerge(base, human, incoming);
      expect(result.clean).toBe(true);
      expect(result.content).toBe(
        ['Title - QA Edit', '', 'Section 1', 'Content 1', '', 'Section 2', 'Content 2 with updates', 'Added line'].join('\n'),
      );
    });

    it('detects overlapping line conflicts and emits conflict markers', () => {
      const base = ['Line 1', 'Line 2', 'Line 3'].join('\n');
      const human = ['Line 1', 'Line 2 modified by human', 'Line 3'].join('\n');
      const incoming = ['Line 1', 'Line 2 modified by proposal', 'Line 3'].join('\n');

      const result = threeWayLineMerge(base, human, incoming);
      expect(result.clean).toBe(false);
      expect(result.content).toContain('<<<<<<< current');
      expect(result.content).toContain('Line 2 modified by human');
      expect(result.content).toContain('=======');
      expect(result.content).toContain('Line 2 modified by proposal');
      expect(result.content).toContain('>>>>>>> proposed');
    });

    it('handles identical concurrent edits without conflict', () => {
      const base = ['Line 1', 'Line 2', 'Line 3'].join('\n');
      const human = ['Line 1', 'Line 2 modified identically', 'Line 3'].join('\n');
      const incoming = ['Line 1', 'Line 2 modified identically', 'Line 3'].join('\n');

      const result = threeWayLineMerge(base, human, incoming);
      expect(result.clean).toBe(true);
      expect(result.content).toBe(['Line 1', 'Line 2 modified identically', 'Line 3'].join('\n'));
    });
  });

  describe('Guest preview proposal acceptance with concurrent human edits', () => {
    it('preserves non-conflicting human title edit when accepting DocReviewer proposal', async () => {
      const { workspaces } = await guestApi.listWorkspaces();
      const wsId = workspaces[0]!.id;

      // 1. Find the initial docs/architecture.md and pending proposal
      const { proposals } = await guestApi.listProposals(wsId);
      const proposal = proposals[0]!;
      expect(proposal).toBeDefined();
      expect(proposal.status).toBe('open');

      const docId = proposal.documentId;
      const initialDoc = await guestApi.readDocument(wsId, docId);
      expect(initialDoc.document.content).toContain('# Didadi v1 Architecture');

      // 2. Human changes title outside proposal diff and saves to Git
      const updatedTitle = '# Didadi v1 Architecture — QA synthetic title 0101';
      const humanContent = initialDoc.document.content.replace('# Didadi v1 Architecture', updatedTitle);
      const saveRes = await guestApi.saveDocument(wsId, docId, humanContent, initialDoc.document.headBlob);
      expect(saveRes.document.content).toContain(updatedTitle);

      const historyBeforeAccept = await guestApi.documentHistory(wsId, docId);
      expect(historyBeforeAccept.revisions.length).toBe(2);

      // 3. Human accepts the open DocReviewer proposal
      const acceptRes = await guestApi.acceptProposal(wsId, proposal.id);
      expect(acceptRes.proposal.status).toBe('accepted');
      expect(acceptRes.proposal.mergedCommit).toBeDefined();

      // Verify that the merged document retains the human title AND includes the proposal changes
      const latestDoc = await guestApi.readDocument(wsId, docId);
      expect(latestDoc.document.content).toContain(updatedTitle);
      expect(latestDoc.document.content).toContain('@didadi/agent-sdk');
      expect(latestDoc.document.content).toContain('Humans inspect the diff and explicitly Accept (with 3-way merge) or Reject.');

      // Verify 3 commits in history: initial creation, human update, and proposal acceptance
      const historyAfterAccept = await guestApi.documentHistory(wsId, docId);
      expect(historyAfterAccept.revisions.length).toBe(3);
      expect(historyAfterAccept.revisions[0]?.subject).toContain('Accept proposal');
      expect(historyAfterAccept.revisions[1]?.contentSnapshot).toContain(updatedTitle);

      // Verify persistence across reload
      const { proposals: reloadedProposals } = await guestApi.listProposals(wsId);
      expect(reloadedProposals[0]?.status).toBe('accepted');
    });

    it('rejects proposal acceptance with conflict error when human edit overlaps proposal changes', async () => {
      const { workspaces } = await guestApi.listWorkspaces();
      const wsId = workspaces[0]!.id;

      const { proposals } = await guestApi.listProposals(wsId);
      const proposal = proposals[0]!;
      const docId = proposal.documentId;

      // Human modifies the exact bullet point that the proposal alters
      const initialDoc = await guestApi.readDocument(wsId, docId);
      const humanConflictingContent = initialDoc.document.content.replace(
        '- **External Agents** connect outbound with least-privilege scoped grants.',
        '- **External Agents** human conflicting change.',
      );

      await guestApi.saveDocument(wsId, docId, humanConflictingContent, initialDoc.document.headBlob);

      // Accepting proposal should throw conflict error
      await expect(guestApi.acceptProposal(wsId, proposal.id)).rejects.toThrow(
        /Overlapping edits detected/,
      );

      // Proposal must remain open and document content must remain intact
      const { proposals: currentProposals } = await guestApi.listProposals(wsId);
      expect(currentProposals[0]?.status).toBe('open');

      const currentDoc = await guestApi.readDocument(wsId, docId);
      expect(currentDoc.document.content).toContain('- **External Agents** human conflicting change.');
    });
  });
});
