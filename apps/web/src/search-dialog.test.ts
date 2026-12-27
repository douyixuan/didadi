import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';
import { api } from './api.js';

describe('Workspace Search & SearchDialog (Issue #142)', () => {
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

  it('returns empty results for empty or whitespace query', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const wsId = workspaces[0]!.id;

    const res = await api.search(wsId, '   ');
    expect(res.total).toBe(0);
    expect(res.messages).toHaveLength(0);
    expect(res.documents).toHaveLength(0);
  });

  it('searches messages and documents with scope filtering and snippet extraction', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const wsId = workspaces[0]!.id;

    // Search 'Git' across all scopes
    const allRes = await api.search(wsId, 'Git', 'all');
    expect(allRes.total).toBeGreaterThan(0);
    expect(allRes.documents.length).toBeGreaterThan(0);
    const docMatch = allRes.documents[0]!;
    expect(docMatch.path).toBeDefined();
    expect(docMatch.snippet.toLowerCase()).toContain('git');
    expect(docMatch.commitSha).toBeDefined();

    // Search messages scope only
    const msgRes = await api.search(wsId, 'Git', 'messages');
    expect(msgRes.scope).toBe('messages');
    expect(msgRes.documents).toHaveLength(0);

    // Search documents scope only
    const docRes = await api.search(wsId, 'Git', 'documents');
    expect(docRes.scope).toBe('documents');
    expect(docRes.messages).toHaveLength(0);
    expect(docRes.documents.length).toBeGreaterThan(0);
    expect(docRes.total).toBe(docRes.documents.length);
  });

  it('locates line numbers for matches inside document content', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const wsId = workspaces[0]!.id;

    // Search for 'PostgreSQL' which exists in docs/architecture.md
    const res = await api.search(wsId, 'PostgreSQL', 'documents');
    expect(res.documents.length).toBeGreaterThan(0);
    const match = res.documents.find((d) => d.snippet.includes('PostgreSQL'));
    expect(match).toBeDefined();
    expect(match?.lineNumber).toBeGreaterThan(0);
  });

  it('enforces workspace isolation in search results', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const hqWs = workspaces[0]!;

    // Create a separate workspace with a unique private document and message
    const { workspace: privateWs, defaultRoom } = await guestApi.createWorkspace(
      'Private Team',
      'private-team',
    );
    await guestApi.createDocument(
      privateWs.id,
      'top-secret.md',
      '# Classified Project Chimera\nQuantum encryption key',
    );
    await guestApi.sendMessage(
      privateWs.id,
      defaultRoom.id,
      'Welcome to Chimera project room',
    );

    // Searching 'Chimera' in HQ workspace must yield 0 results
    const hqRes = await api.search(hqWs.id, 'Chimera', 'all');
    expect(hqRes.total).toBe(0);
    expect(hqRes.messages).toHaveLength(0);
    expect(hqRes.documents).toHaveLength(0);

    // Searching 'Chimera' in Private workspace must find both message and document
    const privRes = await api.search(privateWs.id, 'Chimera', 'all');
    expect(privRes.total).toBe(2);
    expect(privRes.messages).toHaveLength(1);
    expect(privRes.documents).toHaveLength(1);
    expect(privRes.documents[0]!.path).toBe('top-secret.md');
  });

  it('returns threadRootId for thread replies and enables parent thread navigation (Issue #166)', async () => {
    const { workspaces } = await guestApi.listWorkspaces();
    const wsId = workspaces[0]!.id;
    const { rooms } = await guestApi.listRooms(wsId);
    const room = rooms[0]!;

    // Send a root message
    const { message: rootMsg } = await guestApi.sendMessage(
      wsId,
      room.id,
      'Parent root discussion message for thread test',
    );

    // Send a thread reply
    const replyBody = 'QA synthetic thread amberorbit2712 reply';
    const { message: replyMsg } = await guestApi.sendMessage(
      wsId,
      room.id,
      replyBody,
      [],
      {
        threadRootId: rootMsg.id,
        replyToMessageId: rootMsg.id,
      },
    );

    expect(replyMsg.threadRootId).toBe(rootMsg.id);

    // Search for the thread reply text
    const searchRes = await api.search(wsId, 'amberorbit2712', 'all');
    expect(searchRes.total).toBe(1);
    expect(searchRes.messages).toHaveLength(1);

    const hit = searchRes.messages[0]!;
    expect(hit.messageId).toBe(replyMsg.id);
    expect(hit.threadRootId).toBe(rootMsg.id);
    expect(hit.snippet).toContain('amberorbit2712');
  });
});

