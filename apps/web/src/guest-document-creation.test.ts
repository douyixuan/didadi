import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';

describe('Guest Preview Mode - Document Creation & Path Collision (closes #170)', () => {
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

  it('creates a new document with valid relative .md path', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const wsId = workspaces[0]!.id;

    const { document: doc } = await guestApi.createDocument(
      wsId,
      'qa/path-check-2812.md',
      '# QA path check\nUnique synthetic saved content.',
    );

    expect(doc.path).toBe('qa/path-check-2812.md');
    expect(doc.content).toBe('# QA path check\nUnique synthetic saved content.');
    expect(doc.workspaceId).toBe(wsId);

    const { documents } = await guestApi.listDocuments(wsId);
    expect(documents.some((d) => d.id === doc.id && d.path === 'qa/path-check-2812.md')).toBe(true);
  });

  it('rejects creating a document with an already occupied path in the same workspace', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const wsId = workspaces[0]!.id;

    // 1. Create first document
    const { document: firstDoc } = await guestApi.createDocument(
      wsId,
      'qa/path-check-2812.md',
      '# QA path check\nUnique synthetic saved content.',
    );

    // 2. Attempt to create second document with identical path
    await expect(
      guestApi.createDocument(
        wsId,
        'qa/path-check-2812.md',
        '# Default content\nSecond attempt',
      ),
    ).rejects.toThrow('Document with path "qa/path-check-2812.md" already exists in this workspace');

    // 3. Verify only one document exists with that path and original content is preserved
    const { documents } = await guestApi.listDocuments(wsId);
    const matching = documents.filter((d) => d.path === 'qa/path-check-2812.md');
    expect(matching).toHaveLength(1);
    expect(matching[0]!.id).toBe(firstDoc.id);

    const { document: readDoc } = await guestApi.readDocument(wsId, firstDoc.id);
    expect(readDoc.content).toBe('# QA path check\nUnique synthetic saved content.');
  });

  it('rejects case-insensitive path collisions in the same workspace', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const wsId = workspaces[0]!.id;

    await guestApi.createDocument(
      wsId,
      'docs/case-check.md',
      '# Original Case',
    );

    await expect(
      guestApi.createDocument(
        wsId,
        'DOCS/CASE-CHECK.MD',
        '# Second Case',
      ),
    ).rejects.toThrow('Document with path "DOCS/CASE-CHECK.MD" already exists in this workspace');
  });

  it('rejects invalid document paths (absolute, directory traversal, empty, or too long)', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const wsId = workspaces[0]!.id;

    await expect(
      guestApi.createDocument(wsId, '/absolute/path.md', '# Content'),
    ).rejects.toThrow('Invalid document path');

    await expect(
      guestApi.createDocument(wsId, '../traversal.md', '# Content'),
    ).rejects.toThrow('Invalid document path');

    await expect(
      guestApi.createDocument(wsId, '   ', '# Content'),
    ).rejects.toThrow('Invalid document path');

    await expect(
      guestApi.createDocument(wsId, 'a'.repeat(241) + '.md', '# Content'),
    ).rejects.toThrow('Invalid document path');
  });

  it('allows same document path in different workspaces', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const ws1Id = workspaces[0]!.id;
    const { workspace: ws2 } = await guestApi.createWorkspace('Second Workspace', 'second-workspace');

    const { document: doc1 } = await guestApi.createDocument(
      ws1Id,
      'shared/guide.md',
      '# Guide in WS1',
    );

    const { document: doc2 } = await guestApi.createDocument(
      ws2.id,
      'shared/guide.md',
      '# Guide in WS2',
    );

    expect(doc1.id).not.toBe(doc2.id);
    expect(doc1.workspaceId).toBe(ws1Id);
    expect(doc2.workspaceId).toBe(ws2.id);

    const { documents: ws1Docs } = await guestApi.listDocuments(ws1Id);
    const { documents: ws2Docs } = await guestApi.listDocuments(ws2.id);

    expect(ws1Docs.some((d) => d.id === doc1.id && d.path === 'shared/guide.md')).toBe(true);
    expect(ws2Docs.some((d) => d.id === doc2.id && d.path === 'shared/guide.md')).toBe(true);
  });
});
