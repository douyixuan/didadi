import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';

describe('Guest workspace isolation & switching (Issue #158)', () => {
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

  it('rejects saveDocument when docId does not belong to the target workspace', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const hqWs = workspaces[0]!;
    const { documents: hqDocs } = await guestApi.listDocuments(hqWs.id);
    expect(hqDocs.length).toBeGreaterThan(0);
    const archDoc = hqDocs.find((d) => d.path === 'docs/architecture.md')!;
    expect(archDoc).toBeDefined();

    // Create a new empty workspace
    const { workspace: newWs } = await guestApi.createWorkspace('Client Space', 'client-space');
    const { documents: newDocs } = await guestApi.listDocuments(newWs.id);
    expect(newDocs).toHaveLength(0);

    // Attempting to save the HQ document under the new workspace must be rejected
    await expect(
      guestApi.saveDocument(newWs.id, archDoc.id, '# Hacked Title\nNew synthetic content', archDoc.headBlob),
    ).rejects.toThrow('Document not found in this workspace');

    // The original HQ document must remain completely unmodified
    const { document: originalDoc } = await guestApi.readDocument(hqWs.id, archDoc.id);
    expect(originalDoc.content).not.toContain('Hacked Title');
    expect(originalDoc.headCommit).toBe(archDoc.headCommit);
  });

  it('rejects readDocument, moveDocument, documentHistory, and comments across workspaces', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const hqWs = workspaces[0]!;
    const { documents: hqDocs } = await guestApi.listDocuments(hqWs.id);
    const doc = hqDocs[0]!;

    const { workspace: otherWs } = await guestApi.createWorkspace('Other Team', 'other-team');

    // Cross-workspace read
    await expect(guestApi.readDocument(otherWs.id, doc.id)).rejects.toThrow(
      'Document not found in this workspace',
    );

    // Cross-workspace move
    await expect(guestApi.moveDocument(otherWs.id, doc.id, 'docs/renamed.md')).rejects.toThrow(
      'Document not found in this workspace',
    );

    // Cross-workspace history
    await expect(guestApi.documentHistory(otherWs.id, doc.id)).rejects.toThrow(
      'Document not found in this workspace',
    );

    // Cross-workspace list comments
    await expect(guestApi.listDocumentComments(otherWs.id, doc.id)).rejects.toThrow(
      'Document not found in this workspace',
    );

    // Cross-workspace add comment
    await expect(
      guestApi.createDocumentComment(otherWs.id, doc.id, 'Stray comment'),
    ).rejects.toThrow('Document not found in this workspace');
  });

  it('isolates new workspace documents from original workspace', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const hqWs = workspaces[0]!;
    const { workspace: newWs } = await guestApi.createWorkspace('Isolated Workspace', 'isolated-ws');

    // Create document in new workspace
    const { document: newDoc } = await guestApi.createDocument(
      newWs.id,
      'notes.md',
      '# Isolated Notes\nPrivate to new workspace',
    );

    // New doc exists in new workspace
    const { documents: newDocs } = await guestApi.listDocuments(newWs.id);
    expect(newDocs).toHaveLength(1);
    expect(newDocs[0]!.id).toBe(newDoc.id);

    // New doc does NOT appear in HQ workspace
    const { documents: hqDocs } = await guestApi.listDocuments(hqWs.id);
    expect(hqDocs.some((d) => d.id === newDoc.id)).toBe(false);

    // Cannot read new doc from HQ workspace
    await expect(guestApi.readDocument(hqWs.id, newDoc.id)).rejects.toThrow(
      'Document not found in this workspace',
    );
  });
});
