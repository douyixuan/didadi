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

    // Confirm it shows up in listDocuments
    const { documents } = await guestApi.listDocuments(wsId);
    expect(documents.some((d) => d.id === doc.id)).toBe(true);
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
});
