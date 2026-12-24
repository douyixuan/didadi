import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';

describe('Document Line-Anchored Comments Validation (#152)', () => {
  const wsId = '00000000-0000-4000-8000-000000000010';
  const doc2Id = '00000000-0000-4000-8000-000000000041'; // rfcs/comments.md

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

  it('accepts valid boundary lines and extracts quoteText correctly', async () => {
    const { document: doc } = await guestApi.readDocument(wsId, doc2Id);
    const lineCount = doc.content.split('\n').length;
    expect(lineCount).toBeGreaterThanOrEqual(1);

    // Line 1 (lower boundary)
    const res1 = await guestApi.createDocumentComment(wsId, doc2Id, 'Boundary comment line 1', {
      lineStart: 1,
      lineEnd: 1,
    });
    expect(res1.comment.lineStart).toBe(1);
    expect(res1.comment.quoteText).toBe('# Document Comments RFC');
    expect(res1.comment.status).toBe('open');

    // Upper boundary
    const resLast = await guestApi.createDocumentComment(wsId, doc2Id, 'Boundary comment last line', {
      lineStart: lineCount,
      lineEnd: lineCount,
    });
    expect(resLast.comment.lineStart).toBe(lineCount);
    expect(resLast.comment.status).toBe('open');
  });

  it('rejects nonexistent document lines outside document length (first out-of-range & 10000)', async () => {
    const { document: doc } = await guestApi.readDocument(wsId, doc2Id);
    const lineCount = doc.content.split('\n').length;

    // First out-of-range line
    await expect(
      guestApi.createDocumentComment(wsId, doc2Id, 'Out of bounds first', {
        lineStart: lineCount + 1,
        lineEnd: lineCount + 1,
      }),
    ).rejects.toThrow(new RegExp(`valid range: 1–${lineCount}`));

    // Very large line (as reported in issue 152: line 10000)
    await expect(
      guestApi.createDocumentComment(wsId, doc2Id, 'QA second invalid anchor', {
        lineStart: 10000,
        lineEnd: 10000,
      }),
    ).rejects.toThrow(/Invalid line anchor 10000/);

    // Zero and negative line numbers
    await expect(
      guestApi.createDocumentComment(wsId, doc2Id, 'Zero line', {
        lineStart: 0,
        lineEnd: 0,
      }),
    ).rejects.toThrow(/Invalid line anchor 0/);
  });

  it('preserves existing valid comments and persists correctly across reload', async () => {
    const doc1Id = '00000000-0000-4000-8000-000000000040';
    const { comments: initialComments } = await guestApi.listDocumentComments(wsId, doc1Id);
    expect(initialComments.length).toBeGreaterThan(0);
    const existingId = initialComments[0]!.id;

    // Add a valid comment on doc1Id
    const { comment: created } = await guestApi.createDocumentComment(wsId, doc1Id, 'Persisted test comment', {
      lineStart: 3,
      lineEnd: 3,
    });
    expect(created.id).toBeDefined();

    // Reload from state
    const { comments: reloaded } = await guestApi.listDocumentComments(wsId, doc1Id);
    expect(reloaded.some((c) => c.id === existingId)).toBe(true);
    expect(reloaded.some((c) => c.id === created.id && c.lineStart === 3)).toBe(true);
  });
});
