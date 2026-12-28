import { describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import type {
  DocumentSummary,
  Grant,
  Message,
  Room,
  Workspace,
} from '@didadi/protocol';
import { MemoryStore } from './memory-store.js';
import type {
  AgentRecord,
  MemberRecord,
  SessionRecord,
  TaskRecord,
  UserRecord,
} from './types.js';

describe('MemoryStore', () => {
  it('implements complete user and session lifecycle', async () => {
    const store = new MemoryStore();
    const userId = randomUUID();
    const user: UserRecord = {
      id: userId,
      email: 'test@example.com',
      displayName: 'Test User',
      passwordHash: 'hash123',
      createdAt: new Date().toISOString(),
    };

    await store.createUser(user);
    expect(await store.getUser(userId)).toEqual(user);
    expect(await store.getUserByEmail('test@example.com')).toEqual(user);
    expect(await store.getUserByEmail('nonexistent@example.com')).toBeNull();

    const tokenHash = 'tokenhash123';
    const session: SessionRecord = {
      id: 'session-1',
      tokenHash,
      userId,
      expiresAt: new Date(Date.now() + 86400000).toISOString(),
      revokedAt: null,
    };
    await store.createSession(session);
    const retrieved = await store.getSessionByTokenHash(tokenHash);
    expect(retrieved?.userId).toBe(userId);

    await store.revokeSession('session-1');
    const revoked = await store.getSessionByTokenHash(tokenHash);
    expect(revoked?.revokedAt).not.toBeNull();
  });

  it('implements workspaces, members, and rooms', async () => {
    const store = new MemoryStore();
    const wsId = randomUUID();
    const ws: Workspace = {
      id: wsId,
      name: 'Acme Corp',
      slug: 'acme-corp',
      createdAt: new Date().toISOString(),
    };
    await store.createWorkspace(ws);
    expect(await store.getWorkspace(wsId)).toEqual(ws);

    const userId = randomUUID();
    const member: MemberRecord = {
      id: randomUUID(),
      workspaceId: wsId,
      kind: 'human',
      userId,
      agentId: null,
      role: 'owner',
      joinedAt: new Date().toISOString(),
    };
    await store.addMember(member);

    const members = await store.listMembers(wsId);
    expect(members).toHaveLength(1);
    expect(members[0]?.role).toBe('owner');

    const roomId = randomUUID();
    const room: Room = {
      id: roomId,
      workspaceId: wsId,
      name: 'general',
      kind: 'channel',
      topic: 'General chatter',
      createdAt: new Date().toISOString(),
    };
    await store.createRoom(room);
    expect(await store.getRoom(roomId)).toEqual(room);
    expect(await store.listRooms(wsId)).toHaveLength(1);
  });

  it('implements messages with search and metadata updates', async () => {
    const store = new MemoryStore();
    const wsId = randomUUID();
    const roomId = randomUUID();
    const msg: Message = {
      id: randomUUID(),
      workspaceId: wsId,
      roomId,
      threadRootId: null,
      replyToMessageId: null,
      senderKind: 'human',
      senderId: randomUUID(),
      senderName: 'Alice',
      body: 'Important discussion about PostgreSQL',
      mentions: [],
      metadata: null,
      createdAt: new Date().toISOString(),
    };

    await store.createMessage(msg, 'idemp-1');
    expect(await store.getMessage(msg.id)).toEqual(msg);
    expect(await store.getMessageByIdempotencyKey(roomId, 'idemp-1')).toEqual(msg);

    const searchResults = await store.searchMessages(wsId, 'PostgreSQL');
    expect(searchResults).toHaveLength(1);
    expect(searchResults[0]?.id).toBe(msg.id);

    await store.updateMessage(msg.id, {
      metadata: { materializedDocument: { documentId: 'doc-1', path: 'doc.md', title: 'Doc' } },
    });
    const updated = await store.getMessage(msg.id);
    expect(updated?.metadata?.materializedDocument?.path).toBe('doc.md');
  });

  it('implements agent registration, grants, and tasks with leasing', async () => {
    const store = new MemoryStore();
    const wsId = randomUUID();
    const agentId = randomUUID();
    const agent: AgentRecord = {
      id: agentId,
      workspaceId: wsId,
      name: 'Bot',
      description: 'Test bot',
      capabilities: ['read'],
      tokenHash: 'bot-token-hash',
      online: true,
      lastSeenAt: new Date().toISOString(),
      revokedAt: null,
      createdAt: new Date().toISOString(),
    };

    await store.createAgent(agent);
    expect(await store.getAgent(agentId)).toEqual(agent);
    expect(await store.getAgentByTokenHash('bot-token-hash')).toEqual(agent);

    const grant: Grant = {
      id: randomUUID(),
      workspaceId: wsId,
      agentId,
      scope: 'document',
      resource: 'docs/',
      actions: ['read', 'propose'],
      issuedBy: randomUUID(),
      expiresAt: null,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    };
    await store.createGrant(grant);
    const grants = await store.listGrants(wsId, agentId);
    expect(grants).toHaveLength(1);

    const task: TaskRecord = {
      id: randomUUID(),
      workspaceId: wsId,
      roomId: randomUUID(),
      threadRootId: null,
      sourceMessageId: randomUUID(),
      agentId,
      requestedBy: randomUUID(),
      instruction: 'Do work',
      status: 'queued',
      attempts: 0,
      maxAttempts: 3,
      leaseTokenHash: null,
      leaseExpiresAt: null,
      progressMessage: null,
      progressPercent: null,
      outcome: null,
      lastError: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    await store.createTask(task);
    expect(await store.getTask(task.id)).toEqual(task);

    const queued = await store.listTasks(wsId, { status: 'queued', agentId });
    expect(queued).toHaveLength(1);

    await store.updateTask(task.id, {
      status: 'running',
      attempts: 1,
      leaseTokenHash: 'lease-hash-1',
    });
    const running = await store.getTask(task.id);
    expect(running?.status).toBe('running');
    expect(running?.attempts).toBe(1);
    expect(running?.leaseTokenHash).toBe('lease-hash-1');
  });

  it('implements documents and document operations', async () => {
    const store = new MemoryStore();
    const wsId = randomUUID();
    const docId = randomUUID();
    const doc: DocumentSummary = {
      id: docId,
      workspaceId: wsId,
      roomId: null,
      path: 'guides/intro.md',
      headCommit: 'a'.repeat(40),
      headBlob: 'b'.repeat(40),
      sourceMessageId: null,
      updatedAt: new Date().toISOString(),
    };

    await store.createDocument(doc);
    expect(await store.getDocument(docId)).toEqual(doc);
    expect(await store.getDocumentByPath(wsId, 'guides/intro.md')).toEqual(doc);

    const docSearchResults = await store.searchDocuments(wsId, 'intro');
    expect(docSearchResults).toHaveLength(1);
    expect(docSearchResults[0]?.id).toBe(docId);

    await store.saveDocumentOp(wsId, 'op-1', {
      documentId: docId,
      commitSha: 'c'.repeat(40),
      blobSha: 'd'.repeat(40),
      content: '# Hello',
      merged: false,
    });
    const op = await store.getDocumentOp(wsId, 'op-1');
    expect(op?.content).toBe('# Hello');
  });
});
