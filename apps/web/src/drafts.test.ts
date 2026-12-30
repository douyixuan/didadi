import { beforeEach, describe, expect, it } from 'vitest';
import { clearAllDrafts, clearDraft, getDraftKey, listDraftsForWorkspace, loadDraft, saveDraft } from './drafts.js';


describe('Document Draft Manager', () => {
  const store = new Map<string, string>();

  beforeEach(() => {
    store.clear();
    // Polyfill localStorage for node/vitest environment if needed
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
  });

  it('generates consistent scoped draft keys', () => {
    const key = getDraftKey('user-1', 'ws-1', 'doc-1');
    expect(key).toBe('didadi_draft:user-1:ws-1:doc-1');
  });

  it('saves and loads a draft for a document', () => {
    saveDraft('user-1', 'ws-1', 'doc-1', '# My Unsaved Draft', 'blob-sha-123');
    const draft = loadDraft('user-1', 'ws-1', 'doc-1');

    expect(draft).not.toBeNull();
    expect(draft?.content).toBe('# My Unsaved Draft');
    expect(draft?.baseBlob).toBe('blob-sha-123');
    expect(draft?.userId).toBe('user-1');
    expect(draft?.workspaceId).toBe('ws-1');
    expect(draft?.documentId).toBe('doc-1');
    expect(draft?.savedAt).toBeDefined();
  });

  it('clears draft after confirmed save', () => {
    saveDraft('user-1', 'ws-1', 'doc-1', '# Temp Content', 'blob-1');
    expect(loadDraft('user-1', 'ws-1', 'doc-1')).not.toBeNull();

    clearDraft('user-1', 'ws-1', 'doc-1');
    expect(loadDraft('user-1', 'ws-1', 'doc-1')).toBeNull();
  });

  it('lists drafts scoped by workspace and user', () => {
    saveDraft('user-1', 'ws-1', 'doc-a', '# Content A', 'blob-a');
    saveDraft('user-1', 'ws-1', 'doc-b', '# Content B', 'blob-b');
    saveDraft('user-2', 'ws-1', 'doc-c', '# Content C', 'blob-c'); // other user
    saveDraft('user-1', 'ws-2', 'doc-d', '# Content D', 'blob-d'); // other workspace

    const ws1Drafts = listDraftsForWorkspace('user-1', 'ws-1');
    expect(ws1Drafts.length).toBe(2);
    const docIds = ws1Drafts.map((d) => d.documentId).sort();
    expect(docIds).toEqual(['doc-a', 'doc-b']);
  });

  it('clears all drafts across workspaces and users with clearAllDrafts', () => {
    saveDraft('user-1', 'ws-1', 'doc-a', '# Content A', 'blob-a');
    saveDraft('user-2', 'ws-2', 'doc-b', '# Content B', 'blob-b');
    expect(loadDraft('user-1', 'ws-1', 'doc-a')).not.toBeNull();
    expect(loadDraft('user-2', 'ws-2', 'doc-b')).not.toBeNull();

    clearAllDrafts();
    expect(loadDraft('user-1', 'ws-1', 'doc-a')).toBeNull();
    expect(loadDraft('user-2', 'ws-2', 'doc-b')).toBeNull();
  });
});

