import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';
import { listDraftsForWorkspace, loadDraft, saveDraft } from './drafts.js';

describe('Guest Demo Reset Drafts', () => {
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

  it('resets all local drafts when Reset Demo is performed (closes #173)', async () => {
    const wsRes = await guestApi.listWorkspaces();
    const wsId = wsRes.workspaces[0]!.id;
    const me = await guestApi.me();
    const docsRes = await guestApi.listDocuments(wsId);
    const docId = docsRes.documents[0]!.id;
    const initialDoc = await guestApi.readDocument(wsId, docId);

    // Save a draft locally
    saveDraft(
      me.user.id,
      wsId,
      docId,
      `${initialDoc.document.content}\n\nQA reset draft fernpond2912`,
      initialDoc.document.headBlob,
    );

    expect(loadDraft(me.user.id, wsId, docId)).not.toBeNull();
    expect(listDraftsForWorkspace(me.user.id, wsId).length).toBe(1);

    // Perform Reset Demo
    resetGuestState();

    // Verify draft is completely removed and no longer recoverable
    expect(loadDraft(me.user.id, wsId, docId)).toBeNull();
    expect(listDraftsForWorkspace(me.user.id, wsId).length).toBe(0);
  });
});
