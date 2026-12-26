import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';

describe('Create Document From Messages (Guest Mode)', () => {
  const wsId = '00000000-0000-4000-8000-000000000010';
  const roomId = '00000000-0000-4000-8000-000000000020';
  const msg1Id = '00000000-0000-4000-8000-000000000070';
  const msg2Id = '00000000-0000-4000-8000-000000000071';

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

  it('materializes selected messages into a new document with source room and markdown summary', async () => {
    const { document: doc } = await guestApi.createDocumentFromMessages(
      wsId,
      'docs/summary-from-chat.md',
      roomId,
      [msg2Id, msg1Id], // pass out of order
    );

    expect(doc.id).toBeDefined();
    expect(doc.path).toBe('docs/summary-from-chat.md');
    expect(doc.roomId).toBe(roomId);
    expect(doc.sourceMessageId).toBe(msg1Id);
    expect(doc.content).toContain('# summary-from-chat');
    expect(doc.content).toContain('Materialized from #general');
    expect(doc.content).toContain('Guest Explorer');
    expect(doc.content).toContain('DocReviewer');
    expect(doc.content).toContain(`*Source: message [${msg1Id.slice(0, 8)}](message:${msg1Id}) in #general*`);
    expect(doc.content).toContain(`*Source: message [${msg2Id.slice(0, 8)}](message:${msg2Id}) in #general*`);

    // Confirm it shows up in listDocuments
    const { documents } = await guestApi.listDocuments(wsId);
    expect(documents.some((d) => d.id === doc.id)).toBe(true);

    // Verify messages have received backlink metadata
    const { messages } = await guestApi.listMessages(wsId, roomId);
    const m1 = messages.find((m) => m.id === msg1Id);
    const m2 = messages.find((m) => m.id === msg2Id);
    expect(m1?.metadata?.materializedDocument?.documentId).toBe(doc.id);
    expect(m1?.metadata?.materializedDocument?.path).toBe('docs/summary-from-chat.md');
    expect(m1?.metadata?.materializedDocuments).toEqual([
      { documentId: doc.id, path: 'docs/summary-from-chat.md', title: 'summary-from-chat' },
    ]);
    expect(m2?.metadata?.materializedDocument?.documentId).toBe(doc.id);
    expect(m2?.metadata?.materializedDocument?.path).toBe('docs/summary-from-chat.md');
    expect(m2?.metadata?.materializedDocuments).toHaveLength(1);
  });

  it('preserves backlinks across reloads and accumulates multiple materialized documents', async () => {
    // 1. Materialize doc 1
    const { document: doc1 } = await guestApi.createDocumentFromMessages(
      wsId,
      'qa/messages-origin-20261224.md',
      roomId,
      [msg1Id, msg2Id],
    );

    // 2. Materialize doc 2 using only single message (msg1Id)
    const { document: doc2 } = await guestApi.createDocumentFromMessages(
      wsId,
      'qa/single-source-20261224.md',
      roomId,
      [msg1Id],
    );

    // 3. Simulate page reload by querying fresh messages
    const { messages: reloaded } = await guestApi.listMessages(wsId, roomId);
    const m1 = reloaded.find((m) => m.id === msg1Id);
    const m2 = reloaded.find((m) => m.id === msg2Id);

    expect(m1).toBeDefined();
    expect(m1!.metadata?.materializedDocuments).toHaveLength(2);
    expect(m1!.metadata?.materializedDocuments?.map((d) => d.path)).toEqual([
      'qa/messages-origin-20261224.md',
      'qa/single-source-20261224.md',
    ]);
    expect(m1!.metadata?.materializedDocument?.documentId).toBe(doc2.id);

    expect(m2).toBeDefined();
    expect(m2!.metadata?.materializedDocuments).toHaveLength(1);
    expect(m2!.metadata?.materializedDocuments?.[0]?.documentId).toBe(doc1.id);
  });

  it('fails if message ID does not exist in room', async () => {
    await expect(
      guestApi.createDocumentFromMessages(
        wsId,
        'docs/invalid.md',
        roomId,
        ['00000000-0000-4000-8000-000000000999'],
      ),
    ).rejects.toThrow('One or more selected messages were not found in this room');
  });

  it('updates message backlinks to the new path across move and reload (closes #162)', async () => {
    // 1. Materialize messages into a new document
    const { document: doc } = await guestApi.createDocumentFromMessages(
      wsId,
      'qa/source-rename-20261226.md',
      roomId,
      [msg1Id, msg2Id],
    );

    // 2. Move document to new path
    await guestApi.moveDocument(wsId, doc.id, 'qa/moved-source-20261226.md');

    // 3. Check messages immediately
    const { messages: updatedMessages } = await guestApi.listMessages(wsId, roomId);
    const m1 = updatedMessages.find((m) => m.id === msg1Id);
    const m2 = updatedMessages.find((m) => m.id === msg2Id);

    expect(m1?.metadata?.materializedDocument?.path).toBe('qa/moved-source-20261226.md');
    expect(m1?.metadata?.materializedDocument?.title).toBe('moved-source-20261226');
    expect(m1?.metadata?.materializedDocuments?.[0]?.path).toBe('qa/moved-source-20261226.md');

    expect(m2?.metadata?.materializedDocument?.path).toBe('qa/moved-source-20261226.md');
    expect(m2?.metadata?.materializedDocument?.title).toBe('moved-source-20261226');
    expect(m2?.metadata?.materializedDocuments?.[0]?.path).toBe('qa/moved-source-20261226.md');
  });
});
