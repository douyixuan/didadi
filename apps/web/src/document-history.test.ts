import { beforeEach, describe, expect, it } from 'vitest';
import { computeLineDiff } from './diff.js';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';

describe('Document History Diff & Move', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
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

  describe('computeLineDiff', () => {
    it('computes line additions and removals correctly', () => {
      const oldDoc = ['Line 1', 'Line 2', 'Line 3'].join('\n');
      const newDoc = ['Line 1', 'Line 2 modified', 'Line 3', 'Line 4'].join('\n');

      const diff = computeLineDiff(oldDoc, newDoc);

      expect(diff).toEqual([
        { type: 'unchanged', text: 'Line 1', oldLineNumber: 1, newLineNumber: 1 },
        { type: 'removed', text: 'Line 2', oldLineNumber: 2 },
        { type: 'added', text: 'Line 2 modified', newLineNumber: 2 },
        { type: 'unchanged', text: 'Line 3', oldLineNumber: 3, newLineNumber: 3 },
        { type: 'added', text: 'Line 4', newLineNumber: 4 },
      ]);
    });

    it('handles completely new document', () => {
      const diff = computeLineDiff('', 'First line\nSecond line');
      expect(diff).toHaveLength(2);
      expect(diff.every((d) => d.type === 'added')).toBe(true);
    });

    it('handles identical documents without additions or removals', () => {
      const doc = 'Alpha\nBeta\nGamma';
      const diff = computeLineDiff(doc, doc);
      expect(diff).toHaveLength(3);
      expect(diff.every((d) => d.type === 'unchanged')).toBe(true);
    });
  });

  describe('Document Move & Historical Revision Preview in Guest Mode', () => {
    it('moves a document preserving stable UUID and appending to revisions', async () => {
      const doc1Id = '00000000-0000-4000-8000-000000000040';
      const wsId = '00000000-0000-4000-8000-000000000010';

      const initial = await guestApi.readDocument(wsId, doc1Id);
      expect(initial.document.path).toBe('docs/architecture.md');

      const moved = await guestApi.moveDocument(wsId, doc1Id, 'docs/v1/architecture-v1.md');
      expect(moved.document.id).toBe(doc1Id);
      expect(moved.document.path).toBe('docs/v1/architecture-v1.md');

      const { revisions } = await guestApi.documentHistory(wsId, doc1Id);
      expect(revisions.length).toBeGreaterThanOrEqual(2);
      const latestRev = revisions[0];
      expect(latestRev).toBeDefined();
      expect(latestRev?.path).toBe('docs/v1/architecture-v1.md');
      expect(latestRev?.subject).toContain('Move docs/architecture.md to docs/v1/architecture-v1.md');
    });

    it('reads historical snapshot by commit SHA', async () => {
      const doc1Id = '00000000-0000-4000-8000-000000000040';
      const wsId = '00000000-0000-4000-8000-000000000010';

      const { revisions: initialRevs } = await guestApi.documentHistory(wsId, doc1Id);
      const firstRev = initialRevs[0];
      expect(firstRev).toBeDefined();
      const originalCommit = firstRev!.commitSha;

      // Make a new save to create a second commit
      await guestApi.saveDocument(wsId, doc1Id, '# Updated Document\nNew Content Added', null);

      const { revisions: updatedRevs } = await guestApi.documentHistory(wsId, doc1Id);
      expect(updatedRevs.length).toBe(2);

      // Read current head
      const current = await guestApi.readDocument(wsId, doc1Id);
      expect(current.document.content).toBe('# Updated Document\nNew Content Added');

      // Read historical commit
      const historical = await guestApi.readDocument(wsId, doc1Id, originalCommit);
      expect(historical.document.headCommit).toBe(originalCommit);
      expect(historical.document.content).toContain('Didadi v1 Architecture');
    });

    it('stores initial contentSnapshot on createDocument and reads it back', async () => {
      const wsId = '00000000-0000-4000-8000-000000000010';
      const created = await guestApi.createDocument(wsId, 'docs/created.md', '# Initial Created Content\nLine 2');
      const { revisions } = await guestApi.documentHistory(wsId, created.document.id);
      expect(revisions).toHaveLength(1);
      expect(revisions[0]?.contentSnapshot).toBe('# Initial Created Content\nLine 2');

      // Update document
      await guestApi.saveDocument(wsId, created.document.id, '# Modified Content', null);

      // Read original revision
      const hist = await guestApi.readDocument(wsId, created.document.id, revisions[0]!.commitSha);
      expect(hist.document.content).toBe('# Initial Created Content\nLine 2');
    });

    it('rejects reading unknown revision commit SHA', async () => {
      const doc1Id = '00000000-0000-4000-8000-000000000040';
      const wsId = '00000000-0000-4000-8000-000000000010';
      await expect(guestApi.readDocument(wsId, doc1Id, '0000000000000000000000000000000000000000')).rejects.toThrow(
        /Revision.*not found/,
      );
    });

    it('validates move target path and rejects duplicate paths', async () => {
      const doc1Id = '00000000-0000-4000-8000-000000000040';
      const wsId = '00000000-0000-4000-8000-000000000010';

      // Invalid paths
      await expect(guestApi.moveDocument(wsId, doc1Id, 'invalid.txt')).rejects.toThrow(/Invalid document path/);
      await expect(guestApi.moveDocument(wsId, doc1Id, '/absolute/path.md')).rejects.toThrow(/Invalid document path/);

      // Collision with existing document (rfcs/comments.md)
      await expect(guestApi.moveDocument(wsId, doc1Id, 'rfcs/comments.md')).rejects.toThrow(/already exists/);
      await expect(guestApi.moveDocument(wsId, doc1Id, 'RFCS/comments.md')).rejects.toThrow(/already exists/);
    });
  });
});
