import { createHash, createHmac, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  ConflictError,
  DocumentNotFoundError,
  GitDocumentStore,
  InvalidDocumentPathError,
  PathCollisionError,
} from '@didadi/git-engine';
import type {
  Agent,
  AgentRepoFile,
  Attachment,
  AuditEvent,
  ClaimedTask,
  CodeCitation,
  CompleteTaskInput,
  CreateDocumentCommentInput,
  CreateDocumentInput,
  CreateDocumentFromMessagesInput,
  CreateGrantInput,
  CreateProposalInput,
  CreateRepoProposalInput,
  CreateRoomInput,
  CreateGitRepoBinding,
  CreateWebhookSubscriptionInput,
  CreateWorkspaceInput,
  DocumentComment,
  DocumentProposal,
  DocumentRevision,
  DocumentSearchResult,
  DocumentSnapshot,
  DocumentSummary,
  FailTaskInput,
  GitRepoBinding,
  Grant,
  GrantAction,
  GrantScope,
  LoginInput,
  MemberKind,
  Message,
  MessageMetadata,
  MessageSearchResult,
  MoveDocumentInput,
  RegisterAgentInput,
  RegisterInput,
  ReportTaskProgressInput,
  RepoProposal,
  ResolveCitationInput,
  ReviewRepoProposalInput,
  Room,
  RoomReadMarker,
  RoomUnreadSummary,
  SaveDocumentInput,
  SearchQuery,
  SearchResults,
  SendMessageInput,
  Task,
  UpdateDocumentCommentInput,
  User,
  WebhookSubscription,
  Workspace,
  WorkspaceMember,
  WorkspaceRole,
} from '@didadi/protocol';
import { generateToken, hashPassword, hashToken, verifyPassword } from '../crypto.js';
import { AppError } from '../errors.js';
import { RealtimeHub } from '../realtime/hub.js';
import type {
  AgentRecord,
  DidadiStore,
  DocumentOperationRecord,
  GitRepoBindingRecord,
  MemberRecord,
  RoomReadMarkerRecord,
  SessionRecord,
  TaskRecord,
  UserRecord,
  WebhookSubscriptionRecord,
} from '../store/index.js';
import { MemoryStore } from '../store/index.js';

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const AGENT_ONLINE_TTL_MS = 45_000;
const TASK_LEASE_MS = 60_000;

export interface DidadiServiceOptions {
  dataDir: string;
  hub: RealtimeHub;
  store?: DidadiStore;
}

/**
 * Core application service implementing Didadi v1 domain logic.
 * - Real bare Git repositories per workspace via @didadi/git-engine
 * - Hashed credentials (scrypt passwords, SHA-256 session & agent tokens)
 * - Server-enforced workspace RBAC and scoped Agent Grants
 * - Durable leased Tasks, Proposals, and append-only Audit Log
 * - Pluggable persistence via DidadiStore (MemoryStore / PostgresStore)
 */
export class DidadiService {
  private readonly dataDir: string;
  private readonly hub: RealtimeHub;
  private readonly store: DidadiStore;
  private readonly gitStores = new Map<string, GitDocumentStore>();
  private lastMessageTimestamp = 0;

  private nextMessageTimestamp(): string {
    let now = Date.now();
    if (now <= this.lastMessageTimestamp) {
      now = this.lastMessageTimestamp + 1;
    }
    this.lastMessageTimestamp = now;
    return new Date(now).toISOString();
  }

  constructor(options: DidadiServiceOptions) {
    this.dataDir = options.dataDir;
    this.hub = options.hub;
    this.store = options.store ?? new MemoryStore();
    mkdirSync(join(this.dataDir, 'attachments'), { recursive: true });
  }

  // --- Auth ---

  async register(input: RegisterInput): Promise<{ user: User; token: string }> {
    const email = input.email.trim().toLowerCase();
    const existing = await this.store.getUserByEmail(email);
    if (existing) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }
    const user: UserRecord = {
      id: randomUUID(),
      email,
      displayName: input.displayName.trim(),
      passwordHash: hashPassword(input.password),
      createdAt: new Date().toISOString(),
    };
    await this.store.createUser(user);
    const token = await this.createSession(user.id);
    return { user: this.toPublicUser(user), token };
  }

  async login(input: LoginInput): Promise<{ user: User; token: string }> {
    const email = input.email.trim().toLowerCase();
    const user = await this.store.getUserByEmail(email);
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }
    const token = await this.createSession(user.id);
    return { user: this.toPublicUser(user), token };
  }

  async logout(token: string): Promise<void> {
    const session = await this.store.getSessionByTokenHash(hashToken(token));
    if (session) {
      await this.store.revokeSession(session.id);
    }
  }

  async rotateSession(token: string): Promise<{ user: User; token: string }> {
    const session = await this.store.getSessionByTokenHash(hashToken(token));
    if (!session || session.revokedAt || new Date(session.expiresAt).getTime() <= Date.now()) {
      throw new AppError(401, 'SESSION_INVALID', 'Session is expired or invalid.');
    }
    const user = await this.store.getUser(session.userId);
    if (!user) throw new AppError(401, 'UNAUTHORIZED', 'User not found.');

    await this.store.revokeSession(session.id);
    const newToken = await this.createSession(user.id);
    return { user: this.toPublicUser(user), token: newToken };
  }


  async authenticateUser(token: string | undefined): Promise<User> {
    if (!token) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    const session = await this.store.getSessionByTokenHash(hashToken(token));
    if (!session || session.revokedAt || new Date(session.expiresAt).getTime() <= Date.now()) {
      throw new AppError(401, 'SESSION_INVALID', 'Session is expired or invalid.');
    }
    const user = await this.store.getUser(session.userId);
    if (!user) throw new AppError(401, 'UNAUTHORIZED', 'User not found.');
    return this.toPublicUser(user);
  }

  async authenticateAgent(token: string | undefined): Promise<Agent> {
    if (!token) throw new AppError(401, 'AGENT_UNAUTHORIZED', 'Agent token required.');
    const agent = await this.store.getAgentByTokenHash(hashToken(token));
    if (!agent || agent.revokedAt) {
      throw new AppError(401, 'AGENT_UNAUTHORIZED', 'Agent token is invalid or revoked.');
    }
    return this.toPublicAgent(agent);
  }

  // --- Workspaces & Members ---

  async createWorkspace(user: User, input: CreateWorkspaceInput): Promise<{ workspace: Workspace; defaultRoom: Room }> {
    const existing = await this.store.getWorkspaceBySlug(input.slug);
    if (existing) {
      throw new AppError(409, 'SLUG_EXISTS', `Workspace slug "${input.slug}" is already taken.`);
    }
    const now = new Date().toISOString();
    const workspace: Workspace = {
      id: randomUUID(),
      name: input.name,
      slug: input.slug,
      createdAt: now,
    };
    await this.store.createWorkspace(workspace);

    await this.addMemberRecord({
      id: randomUUID(),
      workspaceId: workspace.id,
      kind: 'human',
      userId: user.id,
      agentId: null,
      role: 'owner',
      joinedAt: now,
    });

    const defaultRoom: Room = {
      id: randomUUID(),
      workspaceId: workspace.id,
      name: 'general',
      kind: 'channel',
      topic: 'General discussion',
      createdAt: now,
    };
    await this.store.createRoom(defaultRoom);

    // Initialize bare git repository for document content
    const git = this.getGitStore(workspace.id);
    await git.init();

    await this.recordAudit(workspace.id, 'human', user.id, 'workspace.create', 'workspace', workspace.id, {
      name: workspace.name,
      slug: workspace.slug,
    });

    return { workspace, defaultRoom };
  }

  async listWorkspaces(user: User): Promise<Workspace[]> {
    return this.store.listWorkspacesForUser(user.id);
  }

  async addHumanMember(
    actor: User,
    workspaceId: string,
    email: string,
    role: WorkspaceRole = 'member',
  ): Promise<WorkspaceMember> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const targetUser = await this.store.getUserByEmail(email.trim().toLowerCase());
    if (!targetUser) {
      throw new AppError(404, 'USER_NOT_FOUND', 'No user exists with that email address.');
    }
    const existing = await this.findHumanMember(targetUser.id, workspaceId);
    if (existing) {
      throw new AppError(409, 'MEMBER_EXISTS', 'User is already a member of this workspace.');
    }
    const now = new Date().toISOString();
    const member: MemberRecord = {
      id: randomUUID(),
      workspaceId,
      kind: 'human',
      userId: targetUser.id,
      agentId: null,
      role,
      joinedAt: now,
    };
    await this.addMemberRecord(member);
    await this.recordAudit(workspaceId, 'human', actor.id, 'member.add', 'member', member.id, {
      userId: targetUser.id,
      role,
    });
    return this.toPublicMember(member);
  }

  async listMembers(actor: User, workspaceId: string): Promise<WorkspaceMember[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    const members = await this.store.listMembers(workspaceId);
    return Promise.all(members.map((m) => this.toPublicMember(m)));
  }

  // --- Rooms & Messages ---

  async createRoom(actor: User, workspaceId: string, input: CreateRoomInput): Promise<Room> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin', 'member']);
    const room: Room = {
      id: randomUUID(),
      workspaceId,
      name: input.name.trim().toLowerCase(),
      kind: input.kind,
      topic: input.topic ?? null,
      createdAt: new Date().toISOString(),
    };
    await this.store.createRoom(room);
    await this.recordAudit(workspaceId, 'human', actor.id, 'room.create', 'room', room.id, {
      name: room.name,
      kind: room.kind,
    });
    return room;
  }

  async listRooms(actor: User, workspaceId: string): Promise<Room[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    return this.store.listRooms(workspaceId);
  }

  async sendMessage(
    actor: User,
    workspaceId: string,
    roomId: string,
    input: SendMessageInput,
  ): Promise<{
    message: Message;
    createdTasks: Task[];
  }> {
    await this.requireHumanMember(actor.id, workspaceId);
    const room = await this.requireRoom(workspaceId, roomId);

    if (input.idempotencyKey) {
      const existing = await this.store.getMessageByIdempotencyKey(room.id, input.idempotencyKey);
      if (existing) {
        const tasks = await this.store.listTasks(workspaceId);
        const existingTasks = tasks
          .filter((t) => t.sourceMessageId === existing.id)
          .map((t) => this.toPublicTask(t));
        return { message: existing, createdTasks: existingTasks };
      }
    }

    if (input.replyToMessageId) {
      const quoted = await this.store.getMessage(input.replyToMessageId);
      if (!quoted || quoted.workspaceId !== workspaceId || quoted.roomId !== room.id) {
        throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Quoted message not found in this room.');
      }
    }

    if (input.threadRootId) {
      const threadRoot = await this.store.getMessage(input.threadRootId);
      if (!threadRoot || threadRoot.workspaceId !== workspaceId || threadRoot.roomId !== room.id) {
        throw new AppError(404, 'THREAD_NOT_FOUND', 'Thread root message not found in this room.');
      }
    }

    const message: Message = {
      id: randomUUID(),
      workspaceId,
      roomId: room.id,
      threadRootId: input.threadRootId ?? null,
      replyToMessageId: input.replyToMessageId ?? null,
      senderKind: 'human',
      senderId: actor.id,
      senderName: actor.displayName,
      body: input.body,
      mentions: input.mentions,
      metadata: input.attachments && input.attachments.length > 0 ? { attachments: input.attachments } : null,
      createdAt: this.nextMessageTimestamp(),
    };
    await this.store.createMessage(message, input.idempotencyKey);

    this.publishMessageCreated(workspaceId, message);

    // Create durable tasks for any mentioned active Agents in this workspace
    const createdTasks: Task[] = [];
    for (const mentionedId of new Set(input.mentions)) {
      const agent = await this.store.getAgent(mentionedId);
      if (!agent || agent.workspaceId !== workspaceId || agent.revokedAt) continue;
      const now = new Date().toISOString();
      const task: TaskRecord = {
        id: randomUUID(),
        workspaceId,
        roomId: room.id,
        threadRootId: message.threadRootId ?? message.id,
        sourceMessageId: message.id,
        agentId: agent.id,
        requestedBy: actor.id,
        instruction: message.body,
        status: 'queued',
        attempts: 0,
        maxAttempts: 5,
        leaseTokenHash: null,
        leaseExpiresAt: null,
        progressMessage: null,
        progressPercent: null,
        outcome: null,
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      await this.store.createTask(task);
      const pub = this.toPublicTask(task);
      createdTasks.push(pub);
      this.hub.publish({ type: 'task.updated', workspaceId, task: pub });
      this.hub.notifyAgentTask(agent.id, pub);
      await this.recordAudit(workspaceId, 'human', actor.id, 'task.create', 'task', task.id, {
        agentId: agent.id,
        roomId: room.id,
        sourceMessageId: message.id,
      });
    }

    return { message, createdTasks };
  }

  async listMessages(actor: User, workspaceId: string, roomId: string, threadRootId?: string): Promise<Message[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    await this.requireRoom(workspaceId, roomId);
    return this.store.listMessages(workspaceId, roomId, threadRootId ?? null);
  }

  async markRoomRead(actor: User, workspaceId: string, roomId: string, messageId?: string): Promise<RoomReadMarker> {
    await this.requireHumanMember(actor.id, workspaceId);
    await this.requireRoom(workspaceId, roomId);

    let targetMessageId: string | null = null;
    if (messageId) {
      const msg = await this.store.getMessage(messageId);
      if (!msg || msg.workspaceId !== workspaceId || msg.roomId !== roomId) {
        throw new AppError(404, 'NOT_FOUND', 'Message not found in this room');
      }
      targetMessageId = messageId;
    } else {
      const roomMsgs = await this.store.listMessages(workspaceId, roomId, null);
      const latestMsg = roomMsgs[roomMsgs.length - 1];
      targetMessageId = latestMsg ? latestMsg.id : null;
    }

    const updatedAt = new Date().toISOString();
    const markerRecord: RoomReadMarkerRecord = {
      workspaceId,
      roomId,
      userId: actor.id,
      lastReadMessageId: targetMessageId,
      updatedAt,
    };
    await this.store.upsertRoomReadMarker(markerRecord);

    const summary = await this.getRoomUnread(actor, workspaceId, roomId);

    return {
      workspaceId,
      roomId,
      userId: actor.id,
      lastReadMessageId: targetMessageId,
      unreadCount: summary.unreadCount,
      updatedAt,
    };
  }

  async getRoomUnread(actor: User, workspaceId: string, roomId: string): Promise<RoomUnreadSummary> {
    await this.requireHumanMember(actor.id, workspaceId);
    await this.requireRoom(workspaceId, roomId);

    const marker = await this.store.getRoomReadMarker(workspaceId, roomId, actor.id);
    const roomMsgs = (await this.store.listMessages(workspaceId, roomId, null)).sort((a, b) =>
      a.createdAt.localeCompare(b.createdAt),
    );

    let unreadCount = 0;
    if (!marker || !marker.lastReadMessageId) {
      unreadCount = roomMsgs.filter((m) => m.senderId !== actor.id).length;
    } else {
      const readMsg = await this.store.getMessage(marker.lastReadMessageId);
      if (readMsg) {
        unreadCount = roomMsgs.filter(
          (m) => m.createdAt > readMsg.createdAt && m.senderId !== actor.id,
        ).length;
      } else {
        unreadCount = roomMsgs.filter((m) => m.senderId !== actor.id).length;
      }
    }

    return {
      roomId,
      unreadCount,
      lastReadMessageId: marker?.lastReadMessageId ?? null,
    };
  }

  async getWorkspaceUnreadSummaries(actor: User, workspaceId: string): Promise<RoomUnreadSummary[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    const workspaceRooms = await this.store.listRooms(workspaceId);
    return Promise.all(workspaceRooms.map((r) => this.getRoomUnread(actor, workspaceId, r.id)));
  }

  // --- Documents (Git-backed Markdown) ---

  async createDocument(
    actor: User,
    workspaceId: string,
    input: CreateDocumentInput,
  ): Promise<DocumentSnapshot> {
    await this.requireWriter(actor.id, workspaceId);

    const opKey = `${workspaceId}:${input.operationId}`;
    const existingOp = await this.store.getDocumentOp(workspaceId, opKey);
    if (existingOp) {
      return this.readDocument(actor, workspaceId, existingOp.documentId);
    }

    const existingPath = await this.store.getDocumentByPath(workspaceId, input.path);
    if (existingPath) {
      throw new AppError(409, 'PATH_EXISTS', `A document already exists at path "${input.path}".`);
    }

    const git = this.getGitStore(workspaceId);
    const author = { name: actor.displayName, email: actor.email || `${actor.id}@didadi.local` };
    const receipt = await this.wrapGitError(() =>
      git.write({
        path: input.path,
        content: input.content,
        baseBlob: null,
        author,
        subject: `Create ${input.path}`,
      }),
    );

    const now = new Date().toISOString();
    const doc: DocumentSummary = {
      id: randomUUID(),
      workspaceId,
      roomId: input.roomId ?? null,
      path: receipt.path,
      headCommit: receipt.commitSha,
      headBlob: receipt.blobSha,
      sourceMessageId: input.sourceMessageId ?? null,
      updatedAt: now,
    };
    await this.store.createDocument(doc);
    await this.store.saveDocumentOp(workspaceId, opKey, {
      documentId: doc.id,
      commitSha: receipt.commitSha,
      blobSha: receipt.blobSha,
      content: receipt.content,
      merged: false,
    });

    this.hub.publish({ type: 'document.updated', workspaceId, document: doc });
    await this.recordAudit(workspaceId, 'human', actor.id, 'document.create', 'document', doc.id, {
      path: doc.path,
      commitSha: doc.headCommit,
    });

    if (input.roomId) {
      await this.postDocumentReceipt(workspaceId, input.roomId, actor.id, actor.displayName, 'human', doc, 'Created document');
    }

    return { ...doc, content: receipt.content };
  }

  async createDocumentFromMessages(
    actor: User,
    workspaceId: string,
    input: CreateDocumentFromMessagesInput,
  ): Promise<DocumentSnapshot> {
    await this.requireWriter(actor.id, workspaceId);
    const room = await this.store.getRoom(input.roomId);
    if (!room || room.workspaceId !== workspaceId) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Source room not found in workspace.');
    }

    const opKey = `${workspaceId}:${input.operationId}`;
    const existingOp = await this.store.getDocumentOp(workspaceId, opKey);
    if (existingOp) {
      return this.readDocument(actor, workspaceId, existingOp.documentId);
    }

    const msgs: Message[] = [];
    for (const msgId of input.messageIds) {
      const msg = await this.store.getMessage(msgId);
      if (!msg || msg.workspaceId !== workspaceId || msg.roomId !== room.id) {
        throw new AppError(400, 'INVALID_MESSAGES', `Message ${msgId} not found in room.`);
      }
      msgs.push(msg);
    }
    // Sort by createdAt ascending for deterministic narrative order
    msgs.sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    const docTitle = input.path.replace(/\.md$/, '').split('/').pop() ?? input.path;
    const formattedDate = new Date().toISOString().split('T')[0];

    const messageLines = msgs.map((m) => {
      const shortId = m.id.slice(0, 8);
      return `### ${m.senderName} (${m.createdAt})\n\n*Source: message [${shortId}](message:${m.id}) in #${room.name}*\n\n${m.body}`;
    });

    const content = [
      `# ${docTitle}`,
      ``,
      `*Materialized from #${room.name} on ${formattedDate}.*`,
      ``,
      `---`,
      ``,
      messageLines.join('\n\n'),
      ``,
    ].join('\n');

    const created = await this.createDocument(actor, workspaceId, {
      path: input.path,
      content,
      roomId: room.id,
      sourceMessageId: msgs[0]?.id ?? null,
      operationId: input.operationId,
    });

    // Materialize bidirectional links into source messages
    const docEntry = { documentId: created.id, path: created.path, title: docTitle };
    for (const msg of msgs) {
      const existingDocs = msg.metadata?.materializedDocuments ?? [];
      const updatedDocs = existingDocs.some((d) => d.documentId === created.id)
        ? existingDocs
        : [...existingDocs, docEntry];
      await this.store.updateMessage(msg.id, {
        metadata: {
          ...msg.metadata,
          materializedDocument: docEntry,
          materializedDocuments: updatedDocs,
        },
      });
    }

    return created;
  }

  async listDocuments(actor: User, workspaceId: string): Promise<DocumentSummary[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    return this.store.listDocuments(workspaceId);
  }

  async readDocument(
    actor: User,
    workspaceId: string,
    documentId: string,
    commitSha?: string,
  ): Promise<DocumentSnapshot> {
    await this.requireHumanMember(actor.id, workspaceId);
    const doc = await this.requireDocument(workspaceId, documentId);
    const git = this.getGitStore(workspaceId);
    const snap = await this.wrapGitError(async () => {
      try {
        return await git.read(doc.path, commitSha);
      } catch (err) {
        if (commitSha && err instanceof DocumentNotFoundError) {
          const paths = await git.listPaths(commitSha);
          const filename = doc.path.split('/').pop()!;
          const match = paths.find((p: string) => p.endsWith(filename)) ?? paths[0];
          if (match) {
            return await git.read(match, commitSha);
          }
        }
        throw err;
      }
    });
    return {
      ...doc,
      headCommit: snap.commitSha,
      headBlob: snap.blobSha,
      content: snap.content,
    };
  }

  async saveDocument(
    actor: User,
    workspaceId: string,
    documentId: string,
    input: SaveDocumentInput,
  ): Promise<DocumentSnapshot & { merged: boolean }> {
    await this.requireWriter(actor.id, workspaceId);
    const doc = await this.requireDocument(workspaceId, documentId);

    const opKey = `${workspaceId}:${input.operationId}`;
    const existingOp = await this.store.getDocumentOp(workspaceId, opKey);
    if (existingOp) {
      return {
        ...doc,
        headCommit: existingOp.commitSha,
        headBlob: existingOp.blobSha,
        content: existingOp.content,
        merged: existingOp.merged,
      };
    }

    const git = this.getGitStore(workspaceId);
    const author = { name: actor.displayName, email: actor.email || `${actor.id}@didadi.local` };
    const receipt = await this.wrapGitError(() =>
      git.write({
        path: doc.path,
        content: input.content,
        baseBlob: input.baseBlob,
        author,
        subject: input.message ?? `Update ${doc.path}`,
        mergeNonOverlapping: true,
      }),
    );

    const now = new Date().toISOString();
    const updated: DocumentSummary = {
      ...doc,
      headCommit: receipt.commitSha,
      headBlob: receipt.blobSha,
      updatedAt: now,
    };
    await this.store.updateDocument(updated);
    await this.store.saveDocumentOp(workspaceId, opKey, {
      documentId: doc.id,
      commitSha: receipt.commitSha,
      blobSha: receipt.blobSha,
      content: receipt.content,
      merged: receipt.merged,
    });

    this.hub.publish({ type: 'document.updated', workspaceId, document: updated });
    await this.recordAudit(workspaceId, 'human', actor.id, 'document.save', 'document', doc.id, {
      path: doc.path,
      commitSha: receipt.commitSha,
      baseBlob: input.baseBlob,
    });

    const targetRoomId = input.roomId ?? doc.roomId;
    if (targetRoomId) {
      await this.postDocumentReceipt(workspaceId, targetRoomId, actor.id, actor.displayName, 'human', updated, 'Updated document');
    }

    await this.reconcileOutdatedComments(workspaceId, doc.id, input.content);

    return {
      ...updated,
      content: receipt.content,
      merged: receipt.merged,
    };
  }

  async moveDocument(
    actor: User,
    workspaceId: string,
    documentId: string,
    input: MoveDocumentInput,
  ): Promise<DocumentSummary> {
    await this.requireWriter(actor.id, workspaceId);
    const doc = await this.requireDocument(workspaceId, documentId);

    const opKey = `${workspaceId}:${input.operationId}`;
    const existingOp = await this.store.getDocumentOp(workspaceId, opKey);
    if (existingOp) {
      const existingDoc = await this.store.getDocument(existingOp.documentId);
      if (existingDoc) return existingDoc;
    }

    const existingTarget = await this.store.getDocumentByPath(workspaceId, input.newPath);
    if (existingTarget && existingTarget.id !== doc.id) {
      throw new AppError(409, 'PATH_EXISTS', `Target path "${input.newPath}" already exists.`);
    }

    const git = this.getGitStore(workspaceId);
    const author = { name: actor.displayName, email: actor.email || `${actor.id}@didadi.local` };
    const receipt = await this.wrapGitError(() =>
      git.move({
        sourcePath: doc.path,
        targetPath: input.newPath,
        baseBlob: input.baseBlob,
        author,
        subject: `Move ${doc.path} -> ${input.newPath}`,
      }),
    );

    const now = new Date().toISOString();
    const updated: DocumentSummary = {
      ...doc,
      path: receipt.path,
      headCommit: receipt.commitSha,
      headBlob: receipt.blobSha,
      updatedAt: now,
    };
    await this.store.updateDocument(updated);

    const snap = await this.wrapGitError(() => git.read(updated.path));
    await this.store.saveDocumentOp(workspaceId, opKey, {
      documentId: doc.id,
      commitSha: receipt.commitSha,
      blobSha: receipt.blobSha,
      content: snap.content,
      merged: false,
    });

    // Update message backlinks referencing this document
    const newTitle = updated.path.replace(/\.md$/, '').split('/').pop() ?? updated.path;
    const allRooms = await this.store.listRooms(workspaceId);
    for (const room of allRooms) {
      const roomMsgs = await this.store.listMessages(workspaceId, room.id, null, 1000);
      for (const msg of roomMsgs) {
        let msgChanged = false;
        let updatedMatDoc = msg.metadata?.materializedDocument;
        if (updatedMatDoc && updatedMatDoc.documentId === documentId) {
          updatedMatDoc = { ...updatedMatDoc, path: updated.path, title: newTitle };
          msgChanged = true;
        }
        let updatedMatDocs = msg.metadata?.materializedDocuments;
        if (updatedMatDocs && updatedMatDocs.some((d) => d.documentId === documentId)) {
          updatedMatDocs = updatedMatDocs.map((d) =>
            d.documentId === documentId ? { ...d, path: updated.path, title: newTitle } : d,
          );
          msgChanged = true;
        }
        if (msgChanged) {
          await this.store.updateMessage(msg.id, {
            metadata: {
              ...msg.metadata,
              ...(updatedMatDoc ? { materializedDocument: updatedMatDoc } : {}),
              ...(updatedMatDocs ? { materializedDocuments: updatedMatDocs } : {}),
            },
          });
        }
      }
    }

    this.hub.publish({ type: 'document.updated', workspaceId, document: updated });
    await this.recordAudit(workspaceId, 'human', actor.id, 'document.move', 'document', doc.id, {
      from: doc.path,
      to: updated.path,
      commitSha: receipt.commitSha,
    });

    return updated;
  }

  async documentHistory(
    actor: User,
    workspaceId: string,
    documentId: string,
    limit = 20,
  ): Promise<DocumentRevision[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    const doc = await this.requireDocument(workspaceId, documentId);
    const git = this.getGitStore(workspaceId);
    return this.wrapGitError(() => git.history(doc.path, limit));
  }

  // --- Document Proposals (Human & Agent) ---

  async createProposalAsHuman(
    actor: User,
    workspaceId: string,
    input: CreateProposalInput,
  ): Promise<DocumentProposal> {
    await this.requireWriter(actor.id, workspaceId);
    return this.createProposalInternal(workspaceId, 'human', actor.id, actor.displayName, input);
  }

  async listProposals(actor: User, workspaceId: string, documentId?: string): Promise<DocumentProposal[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    return this.store.listProposals(workspaceId, documentId);
  }

  async acceptProposal(
    actor: User,
    workspaceId: string,
    proposalId: string,
  ): Promise<{ proposal: DocumentProposal; document: DocumentSnapshot & { merged: boolean } }> {
    await this.requireWriter(actor.id, workspaceId);
    const proposal = await this.store.getProposal(proposalId);
    if (!proposal || proposal.workspaceId !== workspaceId) {
      throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found.');
    }
    if (proposal.status !== 'open') {
      throw new AppError(409, 'PROPOSAL_CLOSED', `Proposal is already ${proposal.status}.`);
    }

    const saved = await this.saveDocument(actor, workspaceId, proposal.documentId, {
      content: proposal.proposedContent,
      baseBlob: proposal.baseBlob,
      operationId: `accept-proposal-${proposal.id}`,
      message: `Accept proposal: ${proposal.summary}`,
    });

    const now = new Date().toISOString();
    const updatedProposal: DocumentProposal = {
      ...proposal,
      status: 'accepted',
      reviewedBy: actor.id,
      mergedCommit: saved.headCommit,
      updatedAt: now,
    };
    await this.store.updateProposal(proposal.id, {
      status: 'accepted',
      reviewedBy: actor.id,
      mergedCommit: saved.headCommit,
      updatedAt: now,
    });

    this.hub.publish({ type: 'proposal.updated', workspaceId, proposal: updatedProposal });
    await this.recordAudit(workspaceId, 'human', actor.id, 'proposal.accept', 'proposal', proposal.id, {
      documentId: proposal.documentId,
      commitSha: saved.headCommit,
    });

    return { proposal: updatedProposal, document: saved };
  }

  async rejectProposal(actor: User, workspaceId: string, proposalId: string): Promise<DocumentProposal> {
    await this.requireWriter(actor.id, workspaceId);
    const proposal = await this.store.getProposal(proposalId);
    if (!proposal || proposal.workspaceId !== workspaceId) {
      throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found.');
    }
    if (proposal.status !== 'open') {
      throw new AppError(409, 'PROPOSAL_CLOSED', `Proposal is already ${proposal.status}.`);
    }

    const now = new Date().toISOString();
    const updated: DocumentProposal = {
      ...proposal,
      status: 'rejected',
      reviewedBy: actor.id,
      updatedAt: now,
    };
    await this.store.updateProposal(proposal.id, {
      status: 'rejected',
      reviewedBy: actor.id,
      updatedAt: now,
    });

    this.hub.publish({ type: 'proposal.updated', workspaceId, proposal: updated });
    await this.recordAudit(workspaceId, 'human', actor.id, 'proposal.reject', 'proposal', proposal.id, {});
    return updated;
  }

  // --- Search across Messages and Document contents ---

  async search(actor: User, workspaceId: string, query: SearchQuery): Promise<SearchResults> {
    await this.requireHumanMember(actor.id, workspaceId);
    const needle = query.q.trim().toLowerCase();
    const scope = query.scope ?? 'all';
    const limit = query.limit ?? 20;

    const matchingMessages: MessageSearchResult[] = [];
    const matchingDocuments: DocumentSearchResult[] = [];

    if (scope === 'all' || scope === 'messages') {
      const msgs = await this.store.searchMessages(workspaceId, needle, limit);
      for (const m of msgs) {
        matchingMessages.push({
          type: 'message',
          messageId: m.id,
          roomId: m.roomId,
          threadRootId: m.threadRootId ?? null,
          senderName: m.senderName,
          body: m.body,
          snippet: m.body.slice(0, 200),
          createdAt: m.createdAt,
        });
      }
    }

    if (scope === 'all' || scope === 'documents') {
      const docs = await this.store.listDocuments(workspaceId);
      const git = this.getGitStore(workspaceId);
      const pathMatches = await this.store.searchDocuments(workspaceId, needle, limit);
      const pathMatchIds = new Set(pathMatches.map((d) => d.id));

      // Prioritize path matches first, followed by remaining workspace documents
      const sortedDocs = [
        ...docs.filter((d) => pathMatchIds.has(d.id)),
        ...docs.filter((d) => !pathMatchIds.has(d.id)),
      ];

      for (const doc of sortedDocs) {
        try {
          const snap = await git.read(doc.path);
          const content = snap.content;
          const lowerContent = content.toLowerCase();
          const lowerPath = doc.path.toLowerCase();
          const isPathMatch = pathMatchIds.has(doc.id) || lowerPath.includes(needle);

          if (lowerContent.includes(needle)) {
            const lines = content.split('\n');
            let matchedLineNumber: number | null = null;
            let matchedSnippet = '';

            for (let i = 0; i < lines.length; i++) {
              const line = lines[i];
              if (line !== undefined && line.toLowerCase().includes(needle)) {
                matchedLineNumber = i + 1;
                matchedSnippet = line.trim();
                break;
              }
            }

            matchingDocuments.push({
              type: 'document',
              documentId: doc.id,
              path: doc.path,
              commitSha: snap.commitSha,
              lineNumber: matchedLineNumber,
              snippet: matchedSnippet || content.slice(0, 100),
              updatedAt: doc.updatedAt,
            });
          } else if (isPathMatch) {
            matchingDocuments.push({
              type: 'document',
              documentId: doc.id,
              path: doc.path,
              commitSha: snap.commitSha,
              lineNumber: null,
              snippet: doc.path,
              updatedAt: doc.updatedAt,
            });
          }
        } catch {
          // ignore git read errors on missing blobs or documents
        }

        if (matchingDocuments.length >= limit) break;
      }
    }

    return {
      query: query.q,
      scope,
      total: matchingMessages.length + matchingDocuments.length,
      messages: matchingMessages,
      documents: matchingDocuments,
    };
  }

  // --- Document Comments (PostgreSQL-stored, Git-anchored) ---

  async listDocumentComments(actor: User, workspaceId: string, documentId: string): Promise<DocumentComment[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    await this.requireDocument(workspaceId, documentId);
    return this.store.listComments(workspaceId, documentId);
  }

  async createDocumentComment(
    actor: User,
    workspaceId: string,
    documentId: string,
    input: CreateDocumentCommentInput,
  ): Promise<{ comment: DocumentComment; createdTasks: Task[] }> {
    await this.requireHumanMember(actor.id, workspaceId);
    const comment = await this.createDocumentCommentInternal(
      workspaceId,
      documentId,
      'human',
      actor.id,
      actor.displayName,
      input,
    );

    const createdTasks: Task[] = [];
    const doc = await this.requireDocument(workspaceId, documentId);
    const rooms = await this.store.listRooms(workspaceId);
    const targetRoomId = doc.roomId ?? rooms[0]?.id ?? null;

    if (targetRoomId && input.mentions.length > 0) {
      const anchor = comment.lineStart
        ? ` (${doc.path}:${comment.lineStart}${comment.lineEnd && comment.lineEnd !== comment.lineStart ? `-${comment.lineEnd}` : ''} @ ${comment.commitSha.slice(0, 8)})`
        : ` (${doc.path} @ ${comment.commitSha.slice(0, 8)})`;
      for (const mentionedId of new Set(input.mentions)) {
        const agent = await this.store.getAgent(mentionedId);
        if (!agent || agent.workspaceId !== workspaceId || agent.revokedAt) continue;
        const now = new Date().toISOString();
        const task: TaskRecord = {
          id: randomUUID(),
          workspaceId,
          roomId: targetRoomId,
          threadRootId: null,
          sourceMessageId: comment.id,
          agentId: agent.id,
          requestedBy: actor.id,
          instruction: `${comment.body}${anchor}`,
          status: 'queued',
          attempts: 0,
          maxAttempts: 5,
          leaseTokenHash: null,
          leaseExpiresAt: null,
          progressMessage: null,
          progressPercent: null,
          outcome: null,
          lastError: null,
          createdAt: now,
          updatedAt: now,
        };
        await this.store.createTask(task);
        const pub = this.toPublicTask(task);
        createdTasks.push(pub);
        this.hub.publish({ type: 'task.updated', workspaceId, task: pub });
        this.hub.notifyAgentTask(agent.id, pub);
        await this.recordAudit(workspaceId, 'human', actor.id, 'task.create', 'task', task.id, {
          instruction: task.instruction,
          agentId: agent.id,
        });
      }
    }

    return { comment, createdTasks };
  }

  async updateDocumentComment(
    actor: User,
    workspaceId: string,
    documentId: string,
    commentId: string,
    input: UpdateDocumentCommentInput,
  ): Promise<DocumentComment> {
    await this.requireHumanMember(actor.id, workspaceId);
    await this.requireDocument(workspaceId, documentId);
    const comment = await this.store.getComment(commentId);
    if (!comment || comment.workspaceId !== workspaceId || comment.documentId !== documentId) {
      throw new AppError(404, 'COMMENT_NOT_FOUND', 'Comment not found in workspace.');
    }

    const now = new Date().toISOString();
    const updated: DocumentComment = {
      ...comment,
      status: input.status,
      resolvedBy: input.status === 'resolved' ? actor.id : null,
      updatedAt: now,
    };
    await this.store.updateComment(comment.id, {
      status: input.status,
      resolvedBy: input.status === 'resolved' ? actor.id : null,
      updatedAt: now,
    });

    this.hub.publish({ type: 'comment.updated', workspaceId, comment: updated });
    await this.recordAudit(workspaceId, 'human', actor.id, 'comment.update', 'comment', comment.id, {
      status: input.status,
    });
    return updated;
  }

  async createDocumentCommentAsAgent(
    agent: Agent,
    documentId: string,
    input: CreateDocumentCommentInput,
  ): Promise<DocumentComment> {
    const doc = await this.requireDocument(agent.workspaceId, documentId);
    await this.requireGrant(agent.workspaceId, agent.id, 'document', doc.path, 'read');
    return this.createDocumentCommentInternal(
      agent.workspaceId,
      documentId,
      'agent',
      agent.id,
      agent.name,
      input,
    );
  }

  private async createDocumentCommentInternal(
    workspaceId: string,
    documentId: string,
    authorKind: MemberKind,
    authorId: string,
    authorName: string,
    input: CreateDocumentCommentInput,
  ): Promise<DocumentComment> {
    const doc = await this.requireDocument(workspaceId, documentId);
    const git = this.getGitStore(workspaceId);
    const snap = await this.wrapGitError(() => git.read(doc.path, input.commitSha));

    if (input.parentCommentId) {
      const parent = await this.store.getComment(input.parentCommentId);
      if (!parent || parent.workspaceId !== workspaceId || parent.documentId !== doc.id) {
        throw new AppError(404, 'PARENT_COMMENT_NOT_FOUND', 'Parent comment not found for this document.');
      }
    }

    if (input.lineStart && input.lineEnd && input.lineEnd < input.lineStart) {
      throw new AppError(400, 'INVALID_LINE_RANGE', 'lineEnd must be >= lineStart.');
    }

    const lines = snap.content.split('\n');
    const totalLines = lines.length;
    if (input.lineStart !== undefined && input.lineStart !== null) {
      if (input.lineStart < 1 || input.lineStart > totalLines) {
        throw new AppError(
          400,
          'INVALID_LINE_RANGE',
          `Line ${input.lineStart} is outside document line count (${totalLines}). Valid range: 1–${totalLines}.`,
        );
      }
    }
    if (input.lineEnd !== undefined && input.lineEnd !== null) {
      if (input.lineEnd < 1 || input.lineEnd > totalLines) {
        throw new AppError(
          400,
          'INVALID_LINE_RANGE',
          `Line ${input.lineEnd} is outside document line count (${totalLines}). Valid range: 1–${totalLines}.`,
        );
      }
    }

    // Anchor verification: ensure quoteText actually matches target line range in Git blob
    if (input.quoteText && input.lineStart) {
      const startIdx = Math.max(0, input.lineStart - 1);
      const endIdx = input.lineEnd ? Math.max(startIdx, input.lineEnd) : startIdx + 1;
      const targetSlice = lines.slice(startIdx, endIdx).join('\n');
      if (!targetSlice.includes(input.quoteText) && !snap.content.includes(input.quoteText)) {
        throw new AppError(400, 'QUOTE_MISMATCH', 'Quoted text does not match document content at anchor.');
      }
    }

    let quoteText = input.quoteText ?? null;
    if (!quoteText && input.lineStart) {
      const startIdx = Math.max(0, input.lineStart - 1);
      const endIdx = Math.min(lines.length, input.lineEnd ?? input.lineStart);
      const extracted = lines.slice(startIdx, endIdx).join('\n').trim();
      if (extracted) {
        quoteText = extracted.slice(0, 1000);
      }
    }

    const now = new Date().toISOString();
    const comment: DocumentComment = {
      id: randomUUID(),
      workspaceId,
      documentId: doc.id,
      parentCommentId: input.parentCommentId ?? null,
      proposalId: input.proposalId ?? null,
      authorKind,
      authorId,
      authorName,
      body: input.body,
      commitSha: snap.commitSha,
      blobSha: snap.blobSha,
      lineStart: input.lineStart ?? null,
      lineEnd: input.lineEnd ?? input.lineStart ?? null,
      quoteText,
      status: 'open',
      resolvedBy: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.createComment(comment);

    this.hub.publish({ type: 'comment.created', workspaceId, comment });
    await this.recordAudit(workspaceId, authorKind, authorId, 'comment.create', 'comment', comment.id, {
      documentId: doc.id,
      lineStart: comment.lineStart,
    });
    return comment;
  }

  private async reconcileOutdatedComments(workspaceId: string, documentId: string, newContent: string): Promise<void> {
    const comments = await this.store.listComments(workspaceId, documentId);
    const newLines = newContent.split('\n');
    const now = new Date().toISOString();
    for (const comment of comments) {
      if (comment.status !== 'open' || comment.parentCommentId !== null) {
        continue;
      }
      if (!comment.lineStart && !comment.quoteText) continue;

      let stillMatches = false;
      if (comment.quoteText && newContent.includes(comment.quoteText)) {
        stillMatches = true;
      } else if (comment.lineStart && !comment.quoteText) {
        stillMatches = comment.lineStart <= newLines.length;
      }

      if (!stillMatches) {
        const updated: DocumentComment = {
          ...comment,
          status: 'outdated',
          updatedAt: now,
        };
        await this.store.updateComment(comment.id, { status: 'outdated', updatedAt: now });
        this.hub.publish({ type: 'comment.updated', workspaceId, comment: updated });
      }
    }
  }

  // --- Agents, Grants & Tasks ---

  async registerAgent(
    actor: User,
    workspaceId: string,
    input: RegisterAgentInput,
  ): Promise<{ agent: Agent; token: string }> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const rawToken = generateToken('dda');
    const tokenHash = hashToken(rawToken);
    const now = new Date().toISOString();
    const record: AgentRecord = {
      id: randomUUID(),
      workspaceId,
      name: input.name,
      description: input.description,
      capabilities: input.capabilities,
      online: false,
      lastSeenAt: null,
      revokedAt: null,
      createdAt: now,
      tokenHash,
    };
    await this.store.createAgent(record);
    await this.addMemberRecord({
      id: randomUUID(),
      workspaceId,
      kind: 'agent',
      userId: null,
      agentId: record.id,
      role: 'member',
      joinedAt: now,
    });
    await this.recordAudit(workspaceId, 'human', actor.id, 'agent.register', 'agent', record.id, {
      name: record.name,
      capabilities: record.capabilities,
    });
    return { agent: this.toPublicAgent(record), token: rawToken };
  }

  async listAgents(actor: User, workspaceId: string): Promise<Agent[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    const agents = await this.store.listAgents(workspaceId);
    return agents.map((a) => this.toPublicAgent(a));
  }

  async revokeAgent(actor: User, workspaceId: string, agentId: string): Promise<Agent> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const agent = await this.store.getAgent(agentId);
    if (!agent || agent.workspaceId !== workspaceId) {
      throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found.');
    }
    const now = new Date().toISOString();
    agent.revokedAt = now;
    await this.store.updateAgent(agent.id, { revokedAt: now });
    this.hub.publish({ type: 'agent.presence', workspaceId, agentId: agent.id, online: false });
    await this.recordAudit(workspaceId, 'human', actor.id, 'agent.revoke', 'agent', agent.id, {});
    return this.toPublicAgent(agent);
  }

  async rotateAgentToken(
    actor: User,
    workspaceId: string,
    agentId: string,
  ): Promise<{ agent: Agent; token: string }> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const agent = await this.store.getAgent(agentId);
    if (!agent || agent.workspaceId !== workspaceId) {
      throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found.');
    }
    if (agent.revokedAt) {
      throw new AppError(400, 'AGENT_REVOKED', 'Cannot rotate token for a revoked agent.');
    }
    const rawToken = generateToken('dda');
    const tokenHash = hashToken(rawToken);
    await this.store.updateAgent(agent.id, { tokenHash });
    await this.recordAudit(workspaceId, 'human', actor.id, 'agent.token_rotated', 'agent', agent.id, {});
    agent.tokenHash = tokenHash;
    return { agent: this.toPublicAgent(agent), token: rawToken };
  }


  async createGrant(actor: User, workspaceId: string, input: CreateGrantInput): Promise<Grant> {
    await this.requireWriter(actor.id, workspaceId);
    const agent = await this.store.getAgent(input.agentId);
    if (!agent || agent.workspaceId !== workspaceId || agent.revokedAt) {
      throw new AppError(404, 'AGENT_NOT_FOUND', 'Active Agent not found in workspace.');
    }
    const grant: Grant = {
      id: randomUUID(),
      workspaceId,
      agentId: agent.id,
      scope: input.scope,
      resource: input.resource,
      actions: [...new Set(input.actions)],
      issuedBy: actor.id,
      expiresAt: input.expiresAt ?? null,
      revokedAt: null,
      createdAt: new Date().toISOString(),
    };
    await this.store.createGrant(grant);
    await this.recordAudit(workspaceId, 'human', actor.id, 'grant.issue', 'grant', grant.id, {
      agentId: grant.agentId,
      scope: grant.scope,
      resource: grant.resource,
      actions: grant.actions,
    });
    return grant;
  }

  async listGrants(actor: User, workspaceId: string): Promise<Grant[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    return this.store.listGrants(workspaceId);
  }

  async revokeGrant(actor: User, workspaceId: string, grantId: string): Promise<Grant> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const grant = await this.store.getGrant(grantId);
    if (!grant || grant.workspaceId !== workspaceId) {
      throw new AppError(404, 'GRANT_NOT_FOUND', 'Grant not found.');
    }
    const now = new Date().toISOString();
    grant.revokedAt = now;
    await this.store.revokeGrant(grant.id, now);
    await this.recordAudit(workspaceId, 'human', actor.id, 'grant.revoke', 'grant', grant.id, {});
    return grant;
  }

  async listTasks(actor: User, workspaceId: string): Promise<Task[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    const tasks = await this.store.listTasks(workspaceId);
    return tasks
      .map((t) => this.toPublicTask(t))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async cancelTask(actor: User, workspaceId: string, taskId: string): Promise<Task> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const task = await this.store.getTask(taskId);
    if (!task || task.workspaceId !== workspaceId) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    }
    const now = new Date().toISOString();
    task.status = 'cancelled';
    task.leaseTokenHash = null;
    task.leaseExpiresAt = null;
    task.updatedAt = now;
    await this.store.updateTask(task.id, {
      status: 'cancelled',
      leaseTokenHash: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });

    const pub = this.toPublicTask(task);
    this.hub.publish({ type: 'task.updated', workspaceId, task: pub });
    await this.recordAudit(workspaceId, 'human', actor.id, 'task.cancel', 'task', task.id, {});
    return pub;
  }

  async listAuditEvents(
    actor: User,
    workspaceId: string,
    query?: { action?: string; actorKind?: MemberKind; limit?: number },
  ): Promise<AuditEvent[]> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin', 'member']);
    return this.store.listAuditEvents(workspaceId, query);
  }


  // --- External Agent SDK Interfaces ---

  async agentHeartbeat(agent: Agent): Promise<{ ok: true; lastSeenAt: string }> {
    const rec = await this.store.getAgent(agent.id);
    if (!rec || rec.revokedAt) {
      throw new AppError(401, 'AGENT_UNAUTHORIZED', 'Agent revoked.');
    }
    const now = new Date().toISOString();
    rec.lastSeenAt = now;
    await this.store.updateAgent(rec.id, { lastSeenAt: now });
    this.hub.publish({
      type: 'agent.presence',
      workspaceId: rec.workspaceId,
      agentId: rec.id,
      online: true,
    });
    return { ok: true, lastSeenAt: now };
  }

  async claimTask(agent: Agent): Promise<ClaimedTask | null> {
    const nowMs = Date.now();
    const tasks = await this.store.listTasks(agent.workspaceId, { agentId: agent.id });

    // Reclaim expired leases first
    for (const task of tasks) {
      if (
        task.status === 'running' &&
        task.leaseExpiresAt &&
        new Date(task.leaseExpiresAt).getTime() <= nowMs
      ) {
        if (task.attempts >= task.maxAttempts) {
          task.status = 'failed';
          task.lastError = 'Exceeded max retry attempts after lease expiry';
          task.leaseTokenHash = null;
          task.leaseExpiresAt = null;
          task.updatedAt = new Date().toISOString();
          await this.store.updateTask(task.id, {
            status: 'failed',
            lastError: task.lastError,
            leaseTokenHash: null,
            leaseExpiresAt: null,
            updatedAt: task.updatedAt,
          });
          this.hub.publish({ type: 'task.updated', workspaceId: task.workspaceId, task: this.toPublicTask(task) });
        } else {
          task.status = 'queued';
          task.leaseTokenHash = null;
          task.leaseExpiresAt = null;
          await this.store.updateTask(task.id, {
            status: 'queued',
            leaseTokenHash: null,
            leaseExpiresAt: null,
          });
        }
      }
    }

    const next = tasks
      .filter((t) => t.status === 'queued')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!next) return null;

    const leaseToken = generateToken('ddl');
    const leaseExpiresAt = new Date(nowMs + TASK_LEASE_MS).toISOString();
    next.status = 'running';
    next.attempts += 1;
    next.leaseTokenHash = hashToken(leaseToken);
    next.leaseExpiresAt = leaseExpiresAt;
    next.updatedAt = new Date().toISOString();

    await this.store.updateTask(next.id, {
      status: 'running',
      attempts: next.attempts,
      leaseTokenHash: next.leaseTokenHash,
      leaseExpiresAt: next.leaseExpiresAt,
      updatedAt: next.updatedAt,
    });

    const pub = this.toPublicTask(next);
    this.hub.publish({ type: 'task.updated', workspaceId: next.workspaceId, task: pub });
    return { task: pub, leaseToken, leaseExpiresAt };
  }

  async reportTaskProgress(agent: Agent, taskId: string, input: ReportTaskProgressInput): Promise<Task> {
    const task = await this.requireAgentTaskLease(agent, taskId, input.leaseToken);
    const progressMessage = input.message;
    const progressPercent = input.percent ?? task.progressPercent;
    const leaseExpiresAt = new Date(Date.now() + TASK_LEASE_MS).toISOString();
    const updatedAt = new Date().toISOString();

    await this.store.updateTask(task.id, {
      progressMessage,
      progressPercent,
      leaseExpiresAt,
      updatedAt,
    });
    task.progressMessage = progressMessage;
    task.progressPercent = progressPercent;
    task.leaseExpiresAt = leaseExpiresAt;
    task.updatedAt = updatedAt;

    const pub = this.toPublicTask(task);
    this.hub.publish({ type: 'task.updated', workspaceId: task.workspaceId, task: pub });
    return pub;
  }

  async completeTask(agent: Agent, taskId: string, input: CompleteTaskInput): Promise<Task> {
    const task = await this.requireAgentTaskLease(agent, taskId, input.leaseToken);
    await this.requireGrant(agent.workspaceId, agent.id, 'room', task.roomId, 'reply');

    const now = new Date().toISOString();
    await this.store.updateTask(task.id, {
      status: 'completed',
      progressPercent: 100,
      outcome: input.outcome,
      leaseTokenHash: null,
      leaseExpiresAt: null,
      updatedAt: now,
    });
    task.status = 'completed';
    task.progressPercent = 100;
    task.outcome = input.outcome;
    task.leaseTokenHash = null;
    task.leaseExpiresAt = null;
    task.updatedAt = now;

    const reply: Message = {
      id: randomUUID(),
      workspaceId: task.workspaceId,
      roomId: task.roomId,
      threadRootId: task.threadRootId ?? task.sourceMessageId,
      replyToMessageId: task.sourceMessageId,
      senderKind: 'agent',
      senderId: agent.id,
      senderName: agent.name,
      body: input.replyBody,
      mentions: [],
      metadata: {
        taskId: task.id,
        proposalId: input.outcome.proposalId,
      },
      createdAt: this.nextMessageTimestamp(),
    };
    await this.store.createMessage(reply);
    this.publishMessageCreated(task.workspaceId, reply);

    const pub = this.toPublicTask(task);
    this.hub.publish({ type: 'task.updated', workspaceId: task.workspaceId, task: pub });
    await this.recordAudit(task.workspaceId, 'agent', agent.id, 'task.complete', 'task', task.id, {
      proposalId: input.outcome.proposalId ?? null,
    });
    return pub;
  }

  async failTask(agent: Agent, taskId: string, input: FailTaskInput): Promise<Task> {
    const task = await this.requireAgentTaskLease(agent, taskId, input.leaseToken);
    const newStatus = input.retryable && task.attempts < task.maxAttempts ? 'queued' : 'failed';
    const now = new Date().toISOString();

    await this.store.updateTask(task.id, {
      lastError: input.reason,
      leaseTokenHash: null,
      leaseExpiresAt: null,
      status: newStatus,
      updatedAt: now,
    });
    task.lastError = input.reason;
    task.leaseTokenHash = null;
    task.leaseExpiresAt = null;
    task.status = newStatus;
    task.updatedAt = now;

    const pub = this.toPublicTask(task);
    this.hub.publish({ type: 'task.updated', workspaceId: task.workspaceId, task: pub });
    if (task.status === 'queued') {
      this.hub.notifyAgentTask(task.agentId, pub);
    }
    await this.recordAudit(task.workspaceId, 'agent', agent.id, 'task.fail', 'task', task.id, {
      reason: input.reason,
      retryable: input.retryable,
    });
    return pub;
  }

  async readDocumentAsAgent(agent: Agent, documentId: string): Promise<DocumentSnapshot> {
    const doc = await this.requireDocument(agent.workspaceId, documentId);
    await this.requireGrant(agent.workspaceId, agent.id, 'document', doc.path, 'read');
    const git = this.getGitStore(agent.workspaceId);
    const snap = await this.wrapGitError(() => git.read(doc.path));
    return { ...doc, headCommit: snap.commitSha, headBlob: snap.blobSha, content: snap.content };
  }

  async createProposalAsAgent(agent: Agent, input: CreateProposalInput): Promise<DocumentProposal> {
    const doc = await this.requireDocument(agent.workspaceId, input.documentId);
    await this.requireGrant(agent.workspaceId, agent.id, 'document', doc.path, 'propose');
    return this.createProposalInternal(agent.workspaceId, 'agent', agent.id, agent.name, input);
  }

  async listRoomsAsAgent(agent: Agent): Promise<Room[]> {
    const rooms = await this.store.listRooms(agent.workspaceId);
    const grantedRooms: Room[] = [];
    for (const r of rooms) {
      if (await this.hasRoomGrant(agent.workspaceId, agent.id, r.id, 'read')) {
        grantedRooms.push(r);
      }
    }
    return grantedRooms.sort((a, b) => a.name.localeCompare(b.name));
  }

  async listRoomMessagesAsAgent(agent: Agent, roomId: string, limit = 50): Promise<Message[]> {
    const room = await this.requireRoom(agent.workspaceId, roomId);
    await this.requireGrant(agent.workspaceId, agent.id, 'room', room.id, 'read');
    const max = Math.min(Math.max(1, limit), 200);
    const msgs = await this.store.listMessages(agent.workspaceId, room.id, undefined, max);
    return msgs;
  }

  async postMessageAsAgent(agent: Agent, roomId: string, input: SendMessageInput): Promise<Message> {
    const room = await this.requireRoom(agent.workspaceId, roomId);
    await this.requireGrant(agent.workspaceId, agent.id, 'room', room.id, 'write');

    if (input.replyToMessageId) {
      const quoted = await this.store.getMessage(input.replyToMessageId);
      if (!quoted || quoted.workspaceId !== agent.workspaceId || quoted.roomId !== room.id) {
        throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Quoted message not found in this room.');
      }
    }

    if (input.threadRootId) {
      const threadRoot = await this.store.getMessage(input.threadRootId);
      if (!threadRoot || threadRoot.workspaceId !== agent.workspaceId || threadRoot.roomId !== room.id) {
        throw new AppError(404, 'THREAD_NOT_FOUND', 'Thread root message not found in this room.');
      }
    }

    const message: Message = {
      id: randomUUID(),
      workspaceId: agent.workspaceId,
      roomId: room.id,
      threadRootId: input.threadRootId ?? null,
      replyToMessageId: input.replyToMessageId ?? null,
      senderKind: 'agent',
      senderId: agent.id,
      senderName: agent.name,
      body: input.body,
      mentions: input.mentions,
      metadata: null,
      createdAt: this.nextMessageTimestamp(),
    };
    await this.store.createMessage(message);
    this.publishMessageCreated(agent.workspaceId, message);
    return message;
  }

  async listTasksAsAgent(agent: Agent, status?: string): Promise<Task[]> {
    const tasks = await this.store.listTasks(agent.workspaceId, { agentId: agent.id, status });
    return tasks
      .filter((t) => {
        if (status && t.status !== status) return false;
        return t.agentId === agent.id || t.agentId === null || t.status === 'queued';
      })
      .map((t) => this.toPublicTask(t))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private async hasRoomGrant(workspaceId: string, agentId: string, roomId: string, action: GrantAction): Promise<boolean> {
    const grants = await this.store.listGrants(workspaceId, agentId);
    const now = Date.now();
    for (const grant of grants) {
      if (grant.revokedAt) continue;
      if (grant.expiresAt && new Date(grant.expiresAt).getTime() <= now) continue;
      if (grant.scope !== 'room') continue;
      if (!grant.actions.includes(action)) continue;
      if (grant.resource === '*' || grant.resource === roomId) return true;
    }
    return false;
  }

  // --- Internal Helpers ---

  private async createProposalInternal(
    workspaceId: string,
    authorKind: MemberKind,
    authorId: string,
    authorName: string,
    input: CreateProposalInput,
  ): Promise<DocumentProposal> {
    const doc = await this.requireDocument(workspaceId, input.documentId);
    const git = this.getGitStore(workspaceId);
    const baseSnap = await this.wrapGitError(() => git.read(doc.path));
    const diff = GitDocumentStore.unifiedDiff(doc.path, baseSnap.content, input.proposedContent);
    const now = new Date().toISOString();
    const proposal: DocumentProposal = {
      id: randomUUID(),
      workspaceId,
      documentId: doc.id,
      documentPath: doc.path,
      authorKind,
      authorId,
      authorName,
      taskId: input.taskId ?? null,
      baseBlob: input.baseBlob,
      proposedContent: input.proposedContent,
      diff,
      summary: input.summary,
      status: 'open',
      reviewedBy: null,
      mergedCommit: null,
      createdAt: now,
      updatedAt: now,
    };
    await this.store.createProposal(proposal);
    this.hub.publish({ type: 'proposal.updated', workspaceId, proposal });
    await this.recordAudit(workspaceId, authorKind, authorId, 'proposal.create', 'proposal', proposal.id, {
      documentId: doc.id,
      taskId: proposal.taskId,
    });
    return proposal;
  }

  private async postDocumentReceipt(
    workspaceId: string,
    roomId: string,
    actorId: string,
    actorName: string,
    actorKind: MemberKind,
    doc: DocumentSummary,
    verb: string,
  ): Promise<void> {
    const room = await this.store.getRoom(roomId);
    if (!room || room.workspaceId !== workspaceId) return;
    const metadata: MessageMetadata = {
      documentReceipt: {
        documentId: doc.id,
        path: doc.path,
        commitSha: doc.headCommit,
        blobSha: doc.headBlob,
      },
    };
    const msg: Message = {
      id: randomUUID(),
      workspaceId,
      roomId,
      threadRootId: null,
      senderKind: actorKind,
      senderId: actorId,
      senderName: actorName,
      body: `${verb} \`${doc.path}\` @ \`${doc.headCommit.slice(0, 8)}\``,
      mentions: [],
      metadata,
      createdAt: this.nextMessageTimestamp(),
    };
    await this.store.createMessage(msg);
    this.publishMessageCreated(workspaceId, msg);
  }

  private async requireGrant(
    workspaceId: string,
    agentId: string,
    scope: GrantScope,
    resource: string,
    action: GrantAction,
  ): Promise<void> {
    const grants = await this.store.listGrants(workspaceId, agentId);
    const now = Date.now();
    for (const grant of grants) {
      if (grant.revokedAt) continue;
      if (grant.expiresAt && new Date(grant.expiresAt).getTime() <= now) continue;
      if (grant.scope !== scope) continue;
      if (!grant.actions.includes(action)) continue;
      const matches =
        grant.resource === '*' ||
        grant.resource === resource ||
        (grant.resource.endsWith('/') && resource.startsWith(grant.resource));
      if (matches) return;
    }
    throw new AppError(
      403,
      'GRANT_REQUIRED',
      `Agent lacks active "${action}" grant for ${scope}:${resource}.`,
    );
  }

  private async requireAgentTaskLease(agent: Agent, taskId: string, leaseToken: string): Promise<TaskRecord> {
    const task = await this.store.getTask(taskId);
    if (!task || task.agentId !== agent.id) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found for this Agent.');
    }
    if (task.status === 'cancelled') {
      throw new AppError(409, 'TASK_CANCELLED', 'Task has been cancelled.');
    }
    if (task.status !== 'running' || !task.leaseTokenHash || !task.leaseExpiresAt) {
      throw new AppError(409, 'INVALID_LEASE', 'Task is not actively leased.');
    }
    if (new Date(task.leaseExpiresAt).getTime() <= Date.now()) {
      throw new AppError(409, 'LEASE_EXPIRED', 'Task lease has expired.');
    }
    if (task.leaseTokenHash !== hashToken(leaseToken)) {
      throw new AppError(403, 'INVALID_LEASE', 'Invalid task lease token.');
    }
    return task;
  }

  private async createSession(userId: string): Promise<string> {
    const raw = generateToken('dds');
    const tokenHash = hashToken(raw);
    await this.store.createSession({
      id: randomUUID(),
      userId,
      tokenHash,
      expiresAt: new Date(Date.now() + SESSION_TTL_MS).toISOString(),
      revokedAt: null,
    });
    return raw;
  }

  private getGitStore(workspaceId: string): GitDocumentStore {
    let store = this.gitStores.get(workspaceId);
    if (!store) {
      store = new GitDocumentStore({
        rootDir: join(this.dataDir, 'repos', `${workspaceId}.git`),
      });
      this.gitStores.set(workspaceId, store);
    }
    return store;
  }

  // --- Attachments ---

  async uploadAttachment(
    actor: User,
    workspaceId: string,
    filename: string,
    contentType: string,
    buffer: Buffer,
  ): Promise<Attachment> {
    await this.requireHumanMember(actor.id, workspaceId);
    const maxBytes = 5 * 1024 * 1024;
    if (buffer.length > maxBytes) {
      throw new AppError(413, 'ATTACHMENT_TOO_LARGE', 'Attachment exceeds maximum allowed size of 5 MiB.');
    }
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    const attachDir = join(this.dataDir, 'attachments');
    mkdirSync(attachDir, { recursive: true });
    const filePath = join(attachDir, sha256);
    if (!existsSync(filePath)) {
      writeFileSync(filePath, buffer);
    }
    const attachment: Attachment = {
      id: randomUUID(),
      workspaceId,
      uploadedBy: actor.id,
      filename: filename.trim() || 'attachment.bin',
      contentType: contentType.trim() || 'application/octet-stream',
      byteSize: buffer.length,
      sha256,
      createdAt: new Date().toISOString(),
    };
    await this.store.createAttachment(attachment);
    await this.recordAudit(workspaceId, 'human', actor.id, 'attachment.upload', 'attachment', attachment.id, {
      filename: attachment.filename,
      byteSize: attachment.byteSize,
      sha256: attachment.sha256,
    });
    return attachment;
  }

  async getAttachment(
    actor: User,
    workspaceId: string,
    attachmentId: string,
  ): Promise<{ attachment: Attachment; buffer: Buffer }> {
    await this.requireHumanMember(actor.id, workspaceId);
    const attachment = await this.store.getAttachment(attachmentId);
    if (!attachment || attachment.workspaceId !== workspaceId) {
      throw new AppError(404, 'ATTACHMENT_NOT_FOUND', 'Attachment not found in this workspace.');
    }
    const filePath = join(this.dataDir, 'attachments', attachment.sha256);
    if (!existsSync(filePath)) {
      throw new AppError(404, 'ATTACHMENT_FILE_MISSING', 'Attachment file content missing from disk storage.');
    }
    const buffer = readFileSync(filePath);
    return { attachment, buffer };
  }

  private async addMemberRecord(record: MemberRecord): Promise<void> {
    await this.store.addMember(record);
  }

  private async findHumanMember(userId: string, workspaceId: string): Promise<MemberRecord | null> {
    return this.store.findMember(workspaceId, { userId });
  }

  private async requireHumanMember(userId: string, workspaceId: string): Promise<MemberRecord> {
    const member = await this.findHumanMember(userId, workspaceId);
    if (!member) {
      throw new AppError(403, 'FORBIDDEN', 'You are not a member of this workspace.');
    }
    return member;
  }

  private async requireRole(userId: string, workspaceId: string, roles: WorkspaceRole[]): Promise<MemberRecord> {
    const member = await this.requireHumanMember(userId, workspaceId);
    if (!roles.includes(member.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Insufficient workspace role for this action.');
    }
    return member;
  }

  private async requireWriter(userId: string, workspaceId: string): Promise<MemberRecord> {
    return this.requireRole(userId, workspaceId, ['owner', 'admin', 'member']);
  }

  private async requireRoom(workspaceId: string, roomId: string): Promise<Room> {
    const room = await this.store.getRoom(roomId);
    if (!room || room.workspaceId !== workspaceId) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found in workspace.');
    }
    return room;
  }

  private async requireDocument(workspaceId: string, documentId: string): Promise<DocumentSummary> {
    const doc = await this.store.getDocument(documentId);
    if (!doc || doc.workspaceId !== workspaceId) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in workspace.');
    }
    return doc;
  }

  private publishMessageCreated(workspaceId: string, message: Message): void {
    this.hub.publish({ type: 'message.created', workspaceId, message });
    void this.dispatchWebhookEvents(workspaceId, 'message.created', {
      messageId: message.id,
      roomId: message.roomId,
      senderKind: message.senderKind,
      senderId: message.senderId,
      senderName: message.senderName,
      body: message.body,
      threadRootId: message.threadRootId,
      mentions: message.mentions,
    });
  }

  private async recordAudit(
    workspaceId: string,
    actorKind: MemberKind,
    actorId: string,
    action: string,
    targetType: string,
    targetId: string,
    details: Record<string, unknown>,
  ): Promise<void> {
    await this.store.appendAuditEvent({
      id: randomUUID(),
      workspaceId,
      actorKind,
      actorId,
      action,
      targetType,
      targetId,
      details,
      createdAt: new Date().toISOString(),
    });

    if (action !== 'webhook.create' && action !== 'webhook.delete') {
      void this.dispatchWebhookEvents(workspaceId, action, {
        actorKind,
        actorId,
        targetType,
        targetId,
        ...details,
      });
    }
  }

  private async dispatchWebhookEvents(
    workspaceId: string,
    event: string,
    data: Record<string, unknown>,
  ): Promise<void> {
    try {
      const subs = await this.store.listWebhookSubscriptions(workspaceId);
      if (!subs || subs.length === 0) return;

      const activeSubs = subs.filter((s) => {
        if (!s.active) return false;
        if (s.events.includes('*') || s.events.includes(event)) return true;
        if (event.endsWith('.create') && s.events.includes(`${event}d`)) return true;
        if (event.endsWith('.created') && s.events.includes(event.slice(0, -1))) return true;
        if (event.endsWith('.accept') && s.events.includes(`${event}ed`)) return true;
        if (event.endsWith('.accepted') && s.events.includes(event.slice(0, -2))) return true;
        if (event.endsWith('.reject') && s.events.includes(`${event}ed`)) return true;
        if (event.endsWith('.rejected') && s.events.includes(event.slice(0, -2))) return true;
        return false;
      });

      if (activeSubs.length === 0) return;

      const timestamp = new Date().toISOString();

      await Promise.allSettled(
        activeSubs.map(async (sub) => {
          const deliveryId = randomUUID();
          const payload = {
            event,
            workspaceId,
            webhookId: sub.id,
            deliveryId,
            timestamp,
            data,
          };
          const rawBody = JSON.stringify(payload);
          let signature: string | undefined;
          if (sub.secret) {
            signature = `sha256=${createHmac('sha256', sub.secret).update(rawBody).digest('hex')}`;
          }

          const headers: Record<string, string> = {
            'content-type': 'application/json',
            'user-agent': 'Didadi-Webhooks/1.0',
            'x-didadi-event': event,
            'x-didadi-delivery': deliveryId,
          };
          if (signature) {
            headers['x-didadi-signature-256'] = signature;
          }

          await fetch(sub.url, {
            method: 'POST',
            headers,
            body: rawBody,
            signal: AbortSignal.timeout(5000),
          });
        }),
      );
    } catch {
      // Outbound webhook delivery errors must never fail caller requests
    }
  }

  private toPublicUser(rec: UserRecord): User {
    return {
      id: rec.id,
      email: rec.email,
      displayName: rec.displayName,
      createdAt: rec.createdAt,
    };
  }

  private toPublicAgent(rec: AgentRecord): Agent {
    const online =
      !rec.revokedAt &&
      rec.lastSeenAt !== null &&
      Date.now() - new Date(rec.lastSeenAt).getTime() <= AGENT_ONLINE_TTL_MS;
    return {
      id: rec.id,
      workspaceId: rec.workspaceId,
      name: rec.name,
      description: rec.description,
      capabilities: rec.capabilities,
      online,
      lastSeenAt: rec.lastSeenAt,
      revokedAt: rec.revokedAt,
      createdAt: rec.createdAt,
    };
  }

  private async toPublicMember(rec: MemberRecord): Promise<WorkspaceMember> {
    if (rec.kind === 'human' && rec.userId) {
      const user = await this.store.getUser(rec.userId);
      return {
        id: rec.id,
        workspaceId: rec.workspaceId,
        kind: 'human',
        userId: rec.userId,
        agentId: null,
        displayName: user?.displayName ?? 'Unknown User',
        role: rec.role,
        capabilities: [],
        online: true,
        joinedAt: rec.joinedAt,
      };
    }
    const agent = rec.agentId ? await this.store.getAgent(rec.agentId) : undefined;
    const pubAgent = agent ? this.toPublicAgent(agent) : null;
    return {
      id: rec.id,
      workspaceId: rec.workspaceId,
      kind: 'agent',
      userId: null,
      agentId: rec.agentId,
      displayName: pubAgent?.name ?? 'Unknown Agent',
      role: rec.role,
      capabilities: pubAgent?.capabilities ?? [],
      online: pubAgent?.online ?? false,
      joinedAt: rec.joinedAt,
    };
  }

  private toPublicTask(rec: TaskRecord): Task {
    return {
      id: rec.id,
      workspaceId: rec.workspaceId,
      roomId: rec.roomId,
      threadRootId: rec.threadRootId,
      sourceMessageId: rec.sourceMessageId,
      agentId: rec.agentId,
      requestedBy: rec.requestedBy,
      instruction: rec.instruction,
      status: rec.status,
      attempts: rec.attempts,
      maxAttempts: rec.maxAttempts,
      progressMessage: rec.progressMessage,
      progressPercent: rec.progressPercent,
      outcome: rec.outcome,
      lastError: rec.lastError,
      createdAt: rec.createdAt,
      updatedAt: rec.updatedAt,
    };
  }

  // --- Git Repo Bindings ---

  async createGitRepoBinding(
    actor: User,
    workspaceId: string,
    input: CreateGitRepoBinding,
  ): Promise<GitRepoBinding> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);

    const id = randomUUID();
    const now = new Date().toISOString();
    const tokenHash = input.secretToken ? hashToken(input.secretToken) : undefined;

    const record: GitRepoBindingRecord = {
      id,
      workspaceId,
      name: input.name,
      remoteUrl: input.remoteUrl,
      provider: input.provider,
      defaultBranch: input.defaultBranch,
      authType: input.authType,
      tokenHash,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    };

    await this.store.createGitRepoBinding(record);
    await this.recordAudit(workspaceId, 'human', actor.id, 'repo.bind', 'git_repo_binding', id, {
      name: input.name,
      remoteUrl: input.remoteUrl,
      provider: input.provider,
      defaultBranch: input.defaultBranch,
      authType: input.authType,
      hasSecret: Boolean(input.secretToken),
    });

    return this.toPublicGitRepoBinding(record);
  }

  async listGitRepoBindings(actor: User, workspaceId: string): Promise<GitRepoBinding[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    const repos = await this.store.listGitRepoBindings(workspaceId);
    return repos.map((r) => this.toPublicGitRepoBinding(r));
  }

  async resolveCodeCitation(
    actor: User,
    workspaceId: string,
    repoId: string,
    input: ResolveCitationInput,
  ): Promise<CodeCitation> {
    await this.requireHumanMember(actor.id, workspaceId);
    const repo = await this.store.getGitRepoBinding(repoId);
    if (!repo || repo.workspaceId !== workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Git repository binding not found in workspace');
    }

    const cleanPath = input.path.trim().replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..') || cleanPath.length > 240) {
      throw new AppError(400, 'INVALID_PATH', 'Path must be a relative path within repository boundaries');
    }

    const git = this.getGitStore(workspaceId);
    let blobRes: { content: string; blobSha: string };
    try {
      blobRes = await git.readBlobAtCommit(cleanPath, input.commitSha);
    } catch (err) {
      if (err instanceof DocumentNotFoundError) {
        throw new AppError(404, 'FILE_NOT_FOUND', `File ${cleanPath} not found at commit ${input.commitSha}`);
      }
      if (err instanceof InvalidDocumentPathError) {
        throw new AppError(400, err.code, err.message);
      }
      throw err;
    }

    const allLines = blobRes.content.split('\n');
    const totalLines = allLines.length;

    let lineStart = Math.max(1, input.lineStart ?? 1);
    let lineEnd = input.lineEnd ?? lineStart;
    if (lineEnd < lineStart) {
      lineEnd = lineStart;
    }
    if (lineStart > totalLines) {
      lineStart = totalLines;
    }
    if (lineEnd > totalLines) {
      lineEnd = totalLines;
    }

    const snippet = allLines.slice(lineStart - 1, lineEnd).join('\n');
    const permalink = `${repo.id}:${input.commitSha}:${cleanPath}#L${lineStart}-L${lineEnd}`;

    return {
      repoId: repo.id,
      repoName: repo.name,
      commitSha: input.commitSha,
      path: cleanPath,
      lineStart,
      lineEnd,
      totalLines,
      content: blobRes.content,
      snippet,
      permalink,
    };
  }

  async listGitRepoBindingsAsAgent(agent: Agent): Promise<GitRepoBinding[]> {
    const repos = await this.store.listGitRepoBindings(agent.workspaceId);
    const granted: GitRepoBinding[] = [];
    for (const r of repos) {
      if (await this.hasRepoGrant(agent.workspaceId, agent.id, r.id)) {
        granted.push(this.toPublicGitRepoBinding(r));
      }
    }
    return granted.sort((a, b) => a.name.localeCompare(b.name));
  }

  async getGitRepoBindingAsAgent(agent: Agent, repoId: string): Promise<GitRepoBinding> {
    const repo = await this.store.getGitRepoBinding(repoId);
    if (!repo || repo.workspaceId !== agent.workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Git repository binding not found in workspace');
    }
    await this.requireRepoGrant(agent.workspaceId, agent.id, repoId, undefined, 'read');
    return this.toPublicGitRepoBinding(repo);
  }

  async readRepoFileAsAgent(
    agent: Agent,
    repoId: string,
    rawPath: string,
    commitSha?: string,
  ): Promise<AgentRepoFile> {
    const repo = await this.store.getGitRepoBinding(repoId);
    if (!repo || repo.workspaceId !== agent.workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Git repository binding not found in workspace');
    }
    const cleanPath = (rawPath ?? '').trim().replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..')) {
      throw new AppError(400, 'INVALID_PATH', 'Path must be a relative path within repository boundaries');
    }

    await this.requireRepoGrant(agent.workspaceId, agent.id, repoId, cleanPath, 'read');

    const git = this.getGitStore(agent.workspaceId);
    try {
      const res = await git.readBlobAtCommit(cleanPath, commitSha);
      return {
        repoId: repo.id,
        path: cleanPath,
        commitSha: res.commitSha,
        blobSha: res.blobSha,
        content: res.content,
      };
    } catch (err) {
      if (err instanceof DocumentNotFoundError) {
        throw new AppError(404, 'FILE_NOT_FOUND', `File ${cleanPath} not found`);
      }
      if (err instanceof InvalidDocumentPathError) {
        throw new AppError(400, err.code, err.message);
      }
      throw err;
    }
  }

  async createRepoProposalAsAgent(
    agent: Agent,
    repoId: string,
    input: CreateRepoProposalInput,
  ): Promise<RepoProposal> {
    const repo = await this.store.getGitRepoBinding(repoId);
    if (!repo || repo.workspaceId !== agent.workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Git repository binding not found in workspace');
    }

    // Require elevated 'propose' or 'write' grant on this repository
    await this.requireRepoGrant(agent.workspaceId, agent.id, repoId, undefined, 'propose');

    // Check each proposed file against any path-prefixed grant restrictions
    for (const change of input.changes) {
      const cleanPath = change.path.trim().replace(/^\/+/, '');
      if (!cleanPath || cleanPath.includes('..') || cleanPath.length > 240) {
        throw new AppError(
          400,
          'INVALID_PATH',
          `Path ${change.path} must be a valid relative path within repository boundaries`,
        );
      }
      await this.requireRepoGrant(agent.workspaceId, agent.id, repoId, cleanPath, 'propose');
    }

    const cleanBranch = input.branchName.trim().replace(/^refs\/heads\//, '');
    if (
      !cleanBranch ||
      cleanBranch.includes('..') ||
      cleanBranch.includes(' ') ||
      cleanBranch.includes('~') ||
      cleanBranch.includes('^') ||
      cleanBranch.includes(':')
    ) {
      throw new AppError(400, 'INVALID_BRANCH_NAME', `Branch name "${input.branchName}" contains invalid characters.`);
    }

    const now = new Date().toISOString();
    const proposal: RepoProposal = {
      id: randomUUID(),
      workspaceId: agent.workspaceId,
      repoId,
      authorKind: 'agent',
      authorId: agent.id,
      authorName: agent.name,
      branchName: cleanBranch,
      targetBranch: input.targetBranch.trim() || 'main',
      title: input.title.trim(),
      summary: input.summary.trim(),
      changes: input.changes.map((c) => ({
        path: c.path.trim().replace(/^\/+/, ''),
        content: c.content,
      })),
      status: 'open',
      reviewedBy: null,
      reviewNote: null,
      createdAt: now,
      updatedAt: now,
    };

    await this.store.createRepoProposal(proposal);
    this.hub.publish({ type: 'repo_proposal.created', workspaceId: agent.workspaceId, proposal });
    await this.recordAudit(
      agent.workspaceId,
      'agent',
      agent.id,
      'repo.proposal.create',
      'repo_proposal',
      proposal.id,
      {
        repoId,
        repoName: repo.name,
        branchName: cleanBranch,
        targetBranch: proposal.targetBranch,
        filesCount: proposal.changes.length,
        title: proposal.title,
      },
    );

    return proposal;
  }

  async listRepoProposals(
    actor: User,
    workspaceId: string,
    repoId: string,
  ): Promise<RepoProposal[]> {
    await this.requireHumanMember(actor.id, workspaceId);
    const repo = await this.store.getGitRepoBinding(repoId);
    if (!repo || repo.workspaceId !== workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Git repository binding not found in workspace');
    }
    return this.store.listRepoProposals(workspaceId, repoId);
  }

  async reviewRepoProposal(
    actor: User,
    workspaceId: string,
    repoId: string,
    proposalId: string,
    input: ReviewRepoProposalInput,
  ): Promise<RepoProposal> {
    await this.requireWriter(actor.id, workspaceId);
    const repo = await this.store.getGitRepoBinding(repoId);
    if (!repo || repo.workspaceId !== workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Git repository binding not found in workspace');
    }

    const proposal = await this.store.getRepoProposal(proposalId);
    if (!proposal || proposal.workspaceId !== workspaceId || proposal.repoId !== repoId) {
      throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Repository proposal not found');
    }

    if (proposal.status !== 'open') {
      throw new AppError(409, 'PROPOSAL_CLOSED', `Repository proposal is already ${proposal.status}.`);
    }

    const now = new Date().toISOString();
    const newStatus = input.decision === 'accept' ? 'accepted' : 'rejected';
    const updated: RepoProposal = {
      ...proposal,
      status: newStatus,
      reviewedBy: actor.id,
      reviewNote: input.note?.trim() || null,
      updatedAt: now,
    };

    await this.store.updateRepoProposal(proposalId, {
      status: newStatus,
      reviewedBy: actor.id,
      reviewNote: input.note?.trim() || null,
      updatedAt: now,
    });

    this.hub.publish({ type: 'repo_proposal.reviewed', workspaceId, proposal: updated });
    await this.recordAudit(
      workspaceId,
      'human',
      actor.id,
      input.decision === 'accept' ? 'repo.proposal.accept' : 'repo.proposal.reject',
      'repo_proposal',
      proposalId,
      {
        repoId,
        branchName: proposal.branchName,
        decision: input.decision,
        note: input.note,
      },
    );

    return updated;
  }

  private async hasRepoGrant(
    workspaceId: string,
    agentId: string,
    repoId: string,
    filePath?: string,
    action: GrantAction = 'read',
  ): Promise<boolean> {
    const now = Date.now();
    const cleanPath = filePath ? filePath.trim().replace(/^\/+/, '') : undefined;
    const grants = await this.store.listGrants(workspaceId, agentId);
    for (const grant of grants) {
      if (grant.revokedAt) continue;
      if (grant.expiresAt && new Date(grant.expiresAt).getTime() <= now) continue;
      if (grant.scope !== 'repository') continue;
      const allowedActions = action === 'propose' ? ['propose', 'write'] : [action];
      if (!grant.actions.some((a) => allowedActions.includes(a))) continue;

      if (cleanPath === undefined) {
        if (
          grant.resource === '*' ||
          grant.resource === repoId ||
          grant.resource === `${repoId}:*` ||
          grant.resource.startsWith(`${repoId}:`)
        ) {
          return true;
        }
      } else {
        if (
          grant.resource === '*' ||
          grant.resource === repoId ||
          grant.resource === `${repoId}:*`
        ) {
          return true;
        }
        if (grant.resource.startsWith(`${repoId}:`)) {
          const prefix = grant.resource.slice(repoId.length + 1);
          if (prefix === '*' || prefix === '') {
            return true;
          }
          if (prefix.endsWith('/')) {
            if (cleanPath.startsWith(prefix) || cleanPath === prefix.slice(0, -1)) {
              return true;
            }
          } else {
            if (cleanPath === prefix || cleanPath.startsWith(`${prefix}/`)) {
              return true;
            }
          }
        }
      }
    }
    return false;
  }

  private async requireRepoGrant(
    workspaceId: string,
    agentId: string,
    repoId: string,
    filePath?: string,
    action: GrantAction = 'read',
  ): Promise<void> {
    const granted = await this.hasRepoGrant(workspaceId, agentId, repoId, filePath, action);
    if (!granted) {
      const target = filePath ? `${repoId}:${filePath}` : repoId;
      throw new AppError(
        403,
        'GRANT_REQUIRED',
        `Agent lacks active "${action}" grant for repository:${target}.`,
      );
    }
  }

  private toPublicGitRepoBinding(record: GitRepoBindingRecord): GitRepoBinding {
    const { tokenHash, ...rest } = record;
    return {
      ...rest,
      hasSecret: Boolean(tokenHash),
    };
  }

  private async wrapGitError<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof InvalidDocumentPathError) {
        throw new AppError(400, err.code, err.message);
      }
      if (err instanceof PathCollisionError) {
        throw new AppError(409, err.code, err.message);
      }
      if (err instanceof ConflictError) {
        throw new AppError(409, err.code, err.message, {
          currentBlob: err.currentBlob,
          conflictMarkdown: err.conflictMarkdown,
        });
      }
      if (err instanceof DocumentNotFoundError) {
        throw new AppError(404, err.code, err.message);
      }
      throw err;
    }
  }

  // --- Outbound Webhook Subscriptions ---

  private toPublicWebhook(record: WebhookSubscriptionRecord): WebhookSubscription {
    return {
      id: record.id,
      workspaceId: record.workspaceId,
      url: record.url,
      description: record.description,
      events: record.events,
      hasSecret: Boolean(record.secret),
      active: record.active,
      createdBy: record.createdBy,
      createdAt: record.createdAt,
      updatedAt: record.updatedAt,
    };
  }

  async createWebhookSubscription(
    actor: User,
    workspaceId: string,
    input: CreateWebhookSubscriptionInput,
  ): Promise<WebhookSubscription> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);

    const id = randomUUID();
    const now = new Date().toISOString();
    const record: WebhookSubscriptionRecord = {
      id,
      workspaceId,
      url: input.url.trim(),
      description: input.description?.trim() || null,
      events: input.events.map((e) => e.trim()).filter(Boolean),
      secret: input.secret?.trim() || null,
      active: true,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    };

    await this.store.createWebhookSubscription(record);
    await this.recordAudit(workspaceId, 'human', actor.id, 'webhook.create', 'webhook', id, {
      url: record.url,
      events: record.events,
      hasSecret: Boolean(record.secret),
    });

    return this.toPublicWebhook(record);
  }

  async listWebhookSubscriptions(
    actor: User,
    workspaceId: string,
  ): Promise<WebhookSubscription[]> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const subs = await this.store.listWebhookSubscriptions(workspaceId);
    return subs.map((s) => this.toPublicWebhook(s));
  }

  async deleteWebhookSubscription(
    actor: User,
    workspaceId: string,
    webhookId: string,
  ): Promise<void> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const sub = await this.store.getWebhookSubscription(webhookId);
    if (!sub || sub.workspaceId !== workspaceId) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook subscription not found');
    }

    await this.store.deleteWebhookSubscription(webhookId);
    await this.recordAudit(workspaceId, 'human', actor.id, 'webhook.delete', 'webhook', webhookId, {
      url: sub.url,
    });
  }

  async triggerWebhookTest(
    actor: User,
    workspaceId: string,
    webhookId: string,
  ): Promise<{ delivered: boolean; statusCode?: number; signature?: string; payload: unknown }> {
    await this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const sub = await this.store.getWebhookSubscription(webhookId);
    if (!sub || sub.workspaceId !== workspaceId) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook subscription not found');
    }

    const payload = {
      event: 'ping',
      workspaceId,
      webhookId,
      timestamp: new Date().toISOString(),
      dispatchedBy: actor.id,
    };

    const rawBody = JSON.stringify(payload);
    let signature: string | undefined;
    if (sub.secret) {
      signature = `sha256=${createHmac('sha256', sub.secret).update(rawBody).digest('hex')}`;
    }

    const headers: Record<string, string> = {
      'content-type': 'application/json',
      'user-agent': 'Didadi-Webhooks/1.0',
      'x-didadi-event': 'ping',
      'x-didadi-delivery': randomUUID(),
    };
    if (signature) {
      headers['x-didadi-signature-256'] = signature;
    }

    try {
      const res = await fetch(sub.url, {
        method: 'POST',
        headers,
        body: rawBody,
        signal: AbortSignal.timeout(5000),
      });
      return {
        delivered: res.ok,
        statusCode: res.status,
        signature,
        payload,
      };
    } catch {
      return {
        delivered: false,
        signature,
        payload,
      };
    }
  }
}
