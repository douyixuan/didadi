import { beforeEach, describe, expect, it } from 'vitest';
import { guestApi, resetGuestState, setGuestMode } from './guest-mode.js';

describe('Attachments (Guest Mode)', () => {
  const wsId = '00000000-0000-4000-8000-000000000010';
  const roomId = '00000000-0000-4000-8000-000000000020';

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

  it('uploads attachment and retrieves stored record', async () => {
    const sampleData = 'Hello Didadi file attachments!';
    const base64 = btoa(sampleData);
    const { attachment } = await guestApi.uploadAttachment(
      wsId,
      'notes.txt',
      'text/plain',
      base64,
    );

    expect(attachment.id).toBeDefined();
    expect(attachment.workspaceId).toBe(wsId);
    expect(attachment.filename).toBe('notes.txt');
    expect(attachment.contentType).toBe('text/plain');
    expect(attachment.byteSize).toBe(sampleData.length);
    expect(attachment.sha256).toHaveLength(64);

    const retrieved = await guestApi.getAttachment(wsId, attachment.id);
    expect(retrieved.attachment.id).toBe(attachment.id);
    expect(retrieved.contentBase64).toBe(base64);
  });

  it('attaches uploaded file to room message and verifies message metadata', async () => {
    const base64 = btoa('Specification contents');
    const { attachment } = await guestApi.uploadAttachment(
      wsId,
      'spec.pdf',
      'application/pdf',
      base64,
    );

    const { message } = await guestApi.sendMessage(
      wsId,
      roomId,
      'Here is the spec document',
      [],
      { attachments: [attachment] },
    );

    expect(message.metadata?.attachments).toHaveLength(1);
    expect(message.metadata?.attachments?.[0]?.filename).toBe('spec.pdf');

    const { messages } = await guestApi.listMessages(wsId, roomId);
    const sent = messages.find((m) => m.id === message.id);
    expect(sent?.metadata?.attachments?.[0]?.id).toBe(attachment.id);
  });

  it('rejects attachments exceeding 5 MiB', async () => {
    // 5 MiB + 1 byte
    const oversized = 'a'.repeat(5 * 1024 * 1024 + 1);
    const base64 = btoa(oversized);

    await expect(
      guestApi.uploadAttachment(wsId, 'huge.bin', 'application/octet-stream', base64),
    ).rejects.toThrow(/exceeds maximum allowed size/);
  });
});
