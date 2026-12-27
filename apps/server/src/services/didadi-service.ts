import { createHash, randomUUID } from 'node:crypto';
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
  CreateRoomInput,
  CreateGitRepoBinding,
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
  ResolveCitationInput,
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
  Workspace,
  WorkspaceMember,
  WorkspaceRole,
} from '@didadi/protocol';
import { generateToken, hashPassword, hashToken, verifyPassword } from '../crypto.js';
import { AppError } from '../errors.js';
import { RealtimeHub } from '../realtime/hub.js';

interface UserRecord extends User {
  passwordHash: string;
}

interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  revokedAt: string | null;
}

interface AgentRecord extends Agent {
  tokenHash: string;
}

interface MemberRecord {
  id: string;
  workspaceId: string;
  kind: MemberKind;
  userId: string | null;
  agentId: string | null;
  role: WorkspaceRole;
  joinedAt: string;
}

interface TaskRecord extends Task {
  leaseTokenHash: string | null;
  leaseExpiresAt: string | null;
}

interface DocumentOperationRecord {
  documentId: string;
  commitSha: string;
  blobSha: string;
  content: string;
  merged: boolean;
}

interface GitRepoBindingRecord extends Omit<GitRepoBinding, 'hasSecret'> {
  tokenHash?: string;
}

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const AGENT_ONLINE_TTL_MS = 45_000;
const TASK_LEASE_MS = 60_000;

export interface DidadiServiceOptions {
  dataDir: string;
  hub: RealtimeHub;
}

/**
 * Core application service implementing Didadi v1 domain logic.
 * - Real bare Git repositories per workspace via @didadi/git-engine
 * - Hashed credentials (scrypt passwords, SHA-256 session & agent tokens)
 * - Server-enforced workspace RBAC and scoped Agent Grants
 * - Durable leased Tasks, Proposals, and append-only Audit Log
 */
export class DidadiService {
  private readonly dataDir: string;
  private readonly hub: RealtimeHub;

  private readonly users = new Map<string, UserRecord>();
  private readonly usersByEmail = new Map<string, string>();
  private readonly sessionsByHash = new Map<string, SessionRecord>();
  private readonly workspaces = new Map<string, Workspace>();
  private readonly workspacesBySlug = new Map<string, string>();
  private readonly members = new Map<string, MemberRecord>();
  private readonly rooms = new Map<string, Room>();
  private readonly messages = new Map<string, Message>();
  private readonly messageIdempotency = new Map<string, string>();
  private readonly roomReadMarkers = new Map<string, { lastReadMessageId: string | null; updatedAt: string }>();
  private readonly documents = new Map<string, DocumentSummary>();
  private readonly documentOps = new Map<string, DocumentOperationRecord>();
  private readonly proposals = new Map<string, DocumentProposal>();
  private readonly comments = new Map<string, DocumentComment>();
  private readonly agents = new Map<string, AgentRecord>();
  private readonly agentsByTokenHash = new Map<string, string>();
  private readonly grants = new Map<string, Grant>();
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly auditEvents: AuditEvent[] = [];
  private readonly gitStores = new Map<string, GitDocumentStore>();
  private readonly gitRepoBindings = new Map<string, GitRepoBindingRecord>();
  private readonly attachments = new Map<string, Attachment>();

  constructor(options: DidadiServiceOptions) {
    this.dataDir = options.dataDir;
    this.hub = options.hub;
    mkdirSync(join(this.dataDir, 'attachments'), { recursive: true });
  }

  // --- Auth ---

  register(input: RegisterInput): { user: User; token: string } {
    const email = input.email.trim().toLowerCase();
    if (this.usersByEmail.has(email)) {
      throw new AppError(409, 'EMAIL_EXISTS', 'An account with this email already exists.');
    }
    const user: UserRecord = {
      id: randomUUID(),
      email,
      displayName: input.displayName.trim(),
      passwordHash: hashPassword(input.password),
      createdAt: new Date().toISOString(),
    };
    this.users.set(user.id, user);
    this.usersByEmail.set(email, user.id);
    const token = this.createSession(user.id);
    return { user: this.toPublicUser(user), token };
  }

  login(input: LoginInput): { user: User; token: string } {
    const email = input.email.trim().toLowerCase();
    const userId = this.usersByEmail.get(email);
    const user = userId ? this.users.get(userId) : undefined;
    if (!user || !verifyPassword(input.password, user.passwordHash)) {
      throw new AppError(401, 'INVALID_CREDENTIALS', 'Invalid email or password.');
    }
    const token = this.createSession(user.id);
    return { user: this.toPublicUser(user), token };
  }

  logout(token: string): void {
    const session = this.sessionsByHash.get(hashToken(token));
    if (session) {
      session.revokedAt = new Date().toISOString();
    }
  }

  authenticateUser(token: string | undefined): User {
    if (!token) throw new AppError(401, 'UNAUTHORIZED', 'Authentication required.');
    const session = this.sessionsByHash.get(hashToken(token));
    if (!session || session.revokedAt || new Date(session.expiresAt).getTime() <= Date.now()) {
      throw new AppError(401, 'SESSION_INVALID', 'Session is expired or invalid.');
    }
    const user = this.users.get(session.userId);
    if (!user) throw new AppError(401, 'UNAUTHORIZED', 'User not found.');
    return this.toPublicUser(user);
  }

  authenticateAgent(token: string | undefined): Agent {
    if (!token) throw new AppError(401, 'AGENT_UNAUTHORIZED', 'Agent token required.');
    const agentId = this.agentsByTokenHash.get(hashToken(token));
    const agent = agentId ? this.agents.get(agentId) : undefined;
    if (!agent || agent.revokedAt) {
      throw new AppError(401, 'AGENT_UNAUTHORIZED', 'Agent token is invalid or revoked.');
    }
    return this.toPublicAgent(agent);
  }

  // --- Workspaces & Members ---

  async createWorkspace(user: User, input: CreateWorkspaceInput): Promise<{ workspace: Workspace; defaultRoom: Room }> {
    if (this.workspacesBySlug.has(input.slug)) {
      throw new AppError(409, 'SLUG_EXISTS', `Workspace slug "${input.slug}" is already taken.`);
    }
    const now = new Date().toISOString();
    const workspace: Workspace = {
      id: randomUUID(),
      name: input.name,
      slug: input.slug,
      createdAt: now,
    };
    this.workspaces.set(workspace.id, workspace);
    this.workspacesBySlug.set(workspace.slug, workspace.id);

    this.addMemberRecord({
      id: randomUUID(),
      workspaceId: workspace.id,
      kind: 'human',
      userId: user.id,
      agentId: null,
      role: 'owner',
      joinedAt: now,
    });

    // Initialize workspace bare Git repository
    const git = this.getGitStore(workspace.id);
    await git.init();

    const defaultRoom = this.createRoom(user, workspace.id, {
      name: 'general',
      kind: 'channel',
      topic: 'Workspace discussion and Git receipts',
    });

    this.recordAudit(workspace.id, 'human', user.id, 'workspace.create', 'workspace', workspace.id, {
      slug: workspace.slug,
    });

    return { workspace, defaultRoom };
  }

  listWorkspaces(user: User): Workspace[] {
    const ids = new Set<string>();
    for (const m of this.members.values()) {
      if (m.kind === 'human' && m.userId === user.id) {
        ids.add(m.workspaceId);
      }
    }
    return [...ids]
      .map((id) => this.workspaces.get(id))
      .filter((w): w is Workspace => Boolean(w));
  }

  addHumanMember(actor: User, workspaceId: string, email: string, role: WorkspaceRole = 'member'): WorkspaceMember {
    this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const targetId = this.usersByEmail.get(email.trim().toLowerCase());
    const targetUser = targetId ? this.users.get(targetId) : undefined;
    if (!targetUser) {
      throw new AppError(404, 'USER_NOT_FOUND', `No user registered with email ${email}`);
    }
    const existing = this.findHumanMember(targetUser.id, workspaceId);
    if (existing) {
      return this.toPublicMember(existing);
    }
    const record: MemberRecord = {
      id: randomUUID(),
      workspaceId,
      kind: 'human',
      userId: targetUser.id,
      agentId: null,
      role,
      joinedAt: new Date().toISOString(),
    };
    this.addMemberRecord(record);
    this.recordAudit(workspaceId, 'human', actor.id, 'member.add', 'user', targetUser.id, { role });
    return this.toPublicMember(record);
  }

  listMembers(actor: User, workspaceId: string): WorkspaceMember[] {
    this.requireHumanMember(actor.id, workspaceId);
    return [...this.members.values()]
      .filter((m) => m.workspaceId === workspaceId)
      .map((m) => this.toPublicMember(m));
  }

  // --- Rooms & Messages ---

  createRoom(actor: User, workspaceId: string, input: CreateRoomInput): Room {
    this.requireHumanMember(actor.id, workspaceId);
    const room: Room = {
      id: randomUUID(),
      workspaceId,
      name: input.name,
      kind: input.kind,
      topic: input.topic ?? null,
      createdAt: new Date().toISOString(),
    };
    this.rooms.set(room.id, room);
    return room;
  }

  listRooms(actor: User, workspaceId: string): Room[] {
    this.requireHumanMember(actor.id, workspaceId);
    return [...this.rooms.values()].filter((r) => r.workspaceId === workspaceId);
  }

  sendMessage(actor: User, workspaceId: string, roomId: string, input: SendMessageInput): {
    message: Message;
    createdTasks: Task[];
  } {
    this.requireHumanMember(actor.id, workspaceId);
    const room = this.requireRoom(workspaceId, roomId);

    if (input.idempotencyKey) {
      const existingId = this.messageIdempotency.get(`${room.id}:${input.idempotencyKey}`);
      if (existingId) {
        const existing = this.messages.get(existingId);
        if (existing) {
          const existingTasks = [...this.tasks.values()]
            .filter((t) => t.sourceMessageId === existing.id)
            .map((t) => this.toPublicTask(t));
          return { message: existing, createdTasks: existingTasks };
        }
      }
    }

    if (input.replyToMessageId) {
      const quoted = this.messages.get(input.replyToMessageId);
      if (!quoted || quoted.workspaceId !== workspaceId || quoted.roomId !== room.id) {
        throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Quoted message not found in this room.');
      }
    }

    if (input.threadRootId) {
      const threadRoot = this.messages.get(input.threadRootId);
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
      createdAt: new Date().toISOString(),
    };
    this.messages.set(message.id, message);
    if (input.idempotencyKey) {
      this.messageIdempotency.set(`${room.id}:${input.idempotencyKey}`, message.id);
    }

    this.hub.publish({ type: 'message.created', workspaceId, message });

    // Create durable tasks for any mentioned active Agents in this workspace
    const createdTasks: Task[] = [];
    for (const mentionedId of new Set(input.mentions)) {
      const agent = this.agents.get(mentionedId);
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
      this.tasks.set(task.id, task);
      const pub = this.toPublicTask(task);
      createdTasks.push(pub);
      this.hub.publish({ type: 'task.updated', workspaceId, task: pub });
      this.hub.notifyAgentTask(agent.id, pub);
      this.recordAudit(workspaceId, 'human', actor.id, 'task.create', 'task', task.id, {
        agentId: agent.id,
        roomId: room.id,
        sourceMessageId: message.id,
      });
    }

    return { message, createdTasks };
  }

  listMessages(actor: User, workspaceId: string, roomId: string, threadRootId?: string): Message[] {
    this.requireHumanMember(actor.id, workspaceId);
    this.requireRoom(workspaceId, roomId);
    return [...this.messages.values()]
      .filter((m) => {
        if (m.roomId !== roomId) return false;
        if (threadRootId) {
          return m.id === threadRootId || m.threadRootId === threadRootId;
        }
        return m.threadRootId === null;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  markRoomRead(actor: User, workspaceId: string, roomId: string, messageId?: string): RoomReadMarker {
    this.requireHumanMember(actor.id, workspaceId);
    this.requireRoom(workspaceId, roomId);

    let targetMessageId: string | null = null;
    if (messageId) {
      const msg = this.messages.get(messageId);
      if (!msg || msg.workspaceId !== workspaceId || msg.roomId !== roomId) {
        throw new AppError(404, 'NOT_FOUND', 'Message not found in this room');
      }
      targetMessageId = messageId;
    } else {
      // Find latest message in the room
      const latestMsg = [...this.messages.values()]
        .filter((m) => m.workspaceId === workspaceId && m.roomId === roomId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
      targetMessageId = latestMsg ? latestMsg.id : null;
    }

    const key = `${workspaceId}:${roomId}:${actor.id}`;
    const now = new Date().toISOString();
    this.roomReadMarkers.set(key, {
      lastReadMessageId: targetMessageId,
      updatedAt: now,
    });

    const { unreadCount } = this.getRoomUnread(actor, workspaceId, roomId);

    return {
      workspaceId,
      roomId,
      userId: actor.id,
      lastReadMessageId: targetMessageId,
      unreadCount,
      updatedAt: now,
    };
  }

  getRoomUnread(actor: User, workspaceId: string, roomId: string): RoomUnreadSummary {
    this.requireHumanMember(actor.id, workspaceId);
    this.requireRoom(workspaceId, roomId);

    const key = `${workspaceId}:${roomId}:${actor.id}`;
    const marker = this.roomReadMarkers.get(key);
    const roomMsgs = [...this.messages.values()]
      .filter((m) => m.workspaceId === workspaceId && m.roomId === roomId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));

    let unreadCount = 0;
    if (!marker || !marker.lastReadMessageId) {
      unreadCount = roomMsgs.filter((m) => m.senderId !== actor.id).length;
    } else {
      const readMsg = this.messages.get(marker.lastReadMessageId);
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

  getWorkspaceUnreadSummaries(actor: User, workspaceId: string): RoomUnreadSummary[] {
    this.requireHumanMember(actor.id, workspaceId);
    const workspaceRooms = [...this.rooms.values()].filter((r) => r.workspaceId === workspaceId);
    return workspaceRooms.map((r) => this.getRoomUnread(actor, workspaceId, r.id));
  }

  // --- Documents (Git-canonical + DB stable ID index) ---

  async createDocument(
    actor: User,
    workspaceId: string,
    input: CreateDocumentInput,
  ): Promise<DocumentSnapshot> {
    this.requireWriter(actor.id, workspaceId);
    const opKey = `${workspaceId}:${input.operationId}`;
    const existingOp = this.documentOps.get(opKey);
    if (existingOp) {
      return this.readDocument(actor, workspaceId, existingOp.documentId);
    }

    const git = this.getGitStore(workspaceId);
    const written = await this.wrapGitError(() =>
      git.write({
        path: input.path,
        content: input.content,
        baseBlob: null,
        author: { name: actor.displayName, email: `${actor.id}@didadi.local` },
        subject: `Create ${input.path}`,
      }),
    );

    const doc: DocumentSummary = {
      id: randomUUID(),
      workspaceId,
      roomId: input.roomId ?? null,
      path: written.path,
      headCommit: written.commitSha,
      headBlob: written.blobSha,
      sourceMessageId: input.sourceMessageId ?? null,
      updatedAt: new Date().toISOString(),
    };
    this.documents.set(doc.id, doc);
    this.documentOps.set(opKey, {
      documentId: doc.id,
      commitSha: written.commitSha,
      blobSha: written.blobSha,
      content: written.content,
      merged: false,
    });

    this.hub.publish({ type: 'document.updated', workspaceId, document: doc });
    if (doc.roomId) {
      this.postDocumentReceipt(workspaceId, doc.roomId, actor.id, actor.displayName, 'human', doc, 'Created');
    }
    this.recordAudit(workspaceId, 'human', actor.id, 'document.create', 'document', doc.id, {
      path: doc.path,
      commitSha: doc.headCommit,
    });

    return { ...doc, content: written.content };
  }

  async createDocumentFromMessages(
    actor: User,
    workspaceId: string,
    input: CreateDocumentFromMessagesInput,
  ): Promise<DocumentSnapshot> {
    this.requireWriter(actor.id, workspaceId);
    const room = this.rooms.get(input.roomId);
    if (!room || room.workspaceId !== workspaceId) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found in this workspace');
    }

    const opKey = `${workspaceId}:${input.operationId}`;
    const existingOp = this.documentOps.get(opKey);
    if (existingOp) {
      return this.readDocument(actor, workspaceId, existingOp.documentId);
    }

    // Canonical message validation: fetch from server storage, ensure each belongs to the room and workspace
    const selectedMessages: Message[] = [];
    for (const msgId of input.messageIds) {
      const msg = this.messages.get(msgId);
      if (!msg || msg.workspaceId !== workspaceId || msg.roomId !== input.roomId) {
        throw new AppError(
          400,
          'INVALID_MESSAGES',
          `Message ${msgId} does not exist or does not belong to room #${room.name}`,
        );
      }
      selectedMessages.push(msg);
    }

    // Sort by createdAt ascending for deterministic narrative order
    selectedMessages.sort(
      (a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime(),
    );

    const docTitle = input.path.replace(/\.md$/, '').split('/').pop() ?? input.path;
    const formattedDate = new Date().toISOString().split('T')[0];

    const messageLines = selectedMessages.map((m) => {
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

    const firstMsgId = selectedMessages[0]?.id;

    const doc = await this.createDocument(actor, workspaceId, {
      path: input.path,
      content,
      roomId: input.roomId,
      sourceMessageId: firstMsgId,
      operationId: input.operationId,
    });

    const docEntry = { documentId: doc.id, path: doc.path, title: docTitle };
    for (const msg of selectedMessages) {
      const existingDocs = msg.metadata?.materializedDocuments ?? [];
      const updatedDocs = existingDocs.some((d) => d.documentId === doc.id)
        ? existingDocs
        : [...existingDocs, docEntry];
      msg.metadata = {
        ...msg.metadata,
        materializedDocument: docEntry,
        materializedDocuments: updatedDocs,
      };
      this.messages.set(msg.id, msg);
    }

    return doc;
  }

  listDocuments(actor: User, workspaceId: string): DocumentSummary[] {
    this.requireHumanMember(actor.id, workspaceId);
    return [...this.documents.values()]
      .filter((d) => d.workspaceId === workspaceId)
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async readDocument(
    actor: User,
    workspaceId: string,
    documentId: string,
    commitSha?: string,
  ): Promise<DocumentSnapshot> {
    this.requireHumanMember(actor.id, workspaceId);
    const doc = this.requireDocument(workspaceId, documentId);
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
    this.requireWriter(actor.id, workspaceId);
    const doc = this.requireDocument(workspaceId, documentId);
    const opKey = `${workspaceId}:${input.operationId}`;
    const existingOp = this.documentOps.get(opKey);
    if (existingOp && existingOp.documentId === doc.id) {
      return {
        ...doc,
        headCommit: existingOp.commitSha,
        headBlob: existingOp.blobSha,
        content: existingOp.content,
        merged: existingOp.merged,
      };
    }

    const git = this.getGitStore(workspaceId);
    const written = await this.wrapGitError(() =>
      git.write({
        path: doc.path,
        content: input.content,
        baseBlob: input.baseBlob,
        author: { name: actor.displayName, email: `${actor.id}@didadi.local` },
        subject: input.message?.trim() || `Update ${doc.path}`,
        mergeNonOverlapping: true,
      }),
    );

    const updated: DocumentSummary = {
      ...doc,
      headCommit: written.commitSha,
      headBlob: written.blobSha,
      updatedAt: new Date().toISOString(),
    };
    this.documents.set(updated.id, updated);
    this.documentOps.set(opKey, {
      documentId: updated.id,
      commitSha: written.commitSha,
      blobSha: written.blobSha,
      content: written.content,
      merged: written.merged,
    });

    this.hub.publish({ type: 'document.updated', workspaceId, document: updated });
    if (written.blobSha !== doc.headBlob) {
      this.reconcileOutdatedComments(workspaceId, updated.id, written.content);
    }
    const receiptRoomId = input.roomId ?? updated.roomId;
    if (receiptRoomId) {
      this.postDocumentReceipt(workspaceId, receiptRoomId, actor.id, actor.displayName, 'human', updated, 'Saved');
    }
    this.recordAudit(workspaceId, 'human', actor.id, 'document.save', 'document', updated.id, {
      path: updated.path,
      commitSha: updated.headCommit,
      merged: written.merged,
    });

    return { ...updated, content: written.content, merged: written.merged };
  }

  async moveDocument(
    actor: User,
    workspaceId: string,
    documentId: string,
    input: MoveDocumentInput,
  ): Promise<DocumentSummary> {
    this.requireWriter(actor.id, workspaceId);
    const doc = this.requireDocument(workspaceId, documentId);
    const git = this.getGitStore(workspaceId);
    const moved = await this.wrapGitError(() =>
      git.move({
        sourcePath: doc.path,
        targetPath: input.newPath,
        baseBlob: input.baseBlob,
        author: { name: actor.displayName, email: `${actor.id}@didadi.local` },
      }),
    );

    const updated: DocumentSummary = {
      ...doc,
      path: moved.path,
      headCommit: moved.commitSha,
      headBlob: moved.blobSha,
      updatedAt: new Date().toISOString(),
    };
    this.documents.set(updated.id, updated);

    // Update message backlinks referencing this document
    const newTitle = updated.path.replace(/\.md$/, '').split('/').pop() ?? updated.path;
    for (const [msgId, msg] of this.messages.entries()) {
      if (msg.workspaceId !== workspaceId) continue;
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
        this.messages.set(msgId, {
          ...msg,
          metadata: {
            ...msg.metadata,
            ...(updatedMatDoc ? { materializedDocument: updatedMatDoc } : {}),
            ...(updatedMatDocs ? { materializedDocuments: updatedMatDocs } : {}),
          },
        });
      }
    }

    this.hub.publish({ type: 'document.updated', workspaceId, document: updated });
    this.recordAudit(workspaceId, 'human', actor.id, 'document.move', 'document', updated.id, {
      from: doc.path,
      to: updated.path,
      commitSha: updated.headCommit,
    });
    return updated;
  }

  async documentHistory(
    actor: User,
    workspaceId: string,
    documentId: string,
  ): Promise<DocumentRevision[]> {
    this.requireHumanMember(actor.id, workspaceId);
    const doc = this.requireDocument(workspaceId, documentId);
    const git = this.getGitStore(workspaceId);
    return this.wrapGitError(() => git.history(doc.path));
  }

  // --- Proposals ---

  async createProposalAsHuman(
    actor: User,
    workspaceId: string,
    input: CreateProposalInput,
  ): Promise<DocumentProposal> {
    this.requireHumanMember(actor.id, workspaceId);
    return this.createProposalInternal(workspaceId, 'human', actor.id, actor.displayName, input);
  }

  listProposals(actor: User, workspaceId: string, documentId?: string): DocumentProposal[] {
    this.requireHumanMember(actor.id, workspaceId);
    return [...this.proposals.values()]
      .filter((p) => p.workspaceId === workspaceId && (!documentId || p.documentId === documentId))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async acceptProposal(
    actor: User,
    workspaceId: string,
    proposalId: string,
  ): Promise<{ proposal: DocumentProposal; document: DocumentSnapshot & { merged: boolean } }> {
    this.requireWriter(actor.id, workspaceId);
    const proposal = this.proposals.get(proposalId);
    if (!proposal || proposal.workspaceId !== workspaceId) {
      throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found.');
    }
    if (proposal.status !== 'open') {
      throw new AppError(409, 'PROPOSAL_CLOSED', `Proposal is already ${proposal.status}.`);
    }

    const saved = await this.saveDocument(actor, workspaceId, proposal.documentId, {
      content: proposal.proposedContent,
      baseBlob: proposal.baseBlob,
      operationId: `proposal-accept:${proposal.id}`,
      message: `Accept proposal: ${proposal.summary}`,
    });

    const updatedProposal: DocumentProposal = {
      ...proposal,
      status: 'accepted',
      reviewedBy: actor.id,
      mergedCommit: saved.headCommit,
      updatedAt: new Date().toISOString(),
    };
    this.proposals.set(updatedProposal.id, updatedProposal);
    this.hub.publish({ type: 'proposal.updated', workspaceId, proposal: updatedProposal });
    this.recordAudit(workspaceId, 'human', actor.id, 'proposal.accept', 'proposal', proposal.id, {
      documentId: proposal.documentId,
      commitSha: saved.headCommit,
    });

    return { proposal: updatedProposal, document: saved };
  }

  rejectProposal(actor: User, workspaceId: string, proposalId: string): DocumentProposal {
    this.requireWriter(actor.id, workspaceId);
    const proposal = this.proposals.get(proposalId);
    if (!proposal || proposal.workspaceId !== workspaceId) {
      throw new AppError(404, 'PROPOSAL_NOT_FOUND', 'Proposal not found.');
    }
    if (proposal.status !== 'open') {
      throw new AppError(409, 'PROPOSAL_CLOSED', `Proposal is already ${proposal.status}.`);
    }
    const updated: DocumentProposal = {
      ...proposal,
      status: 'rejected',
      reviewedBy: actor.id,
      updatedAt: new Date().toISOString(),
    };
    this.proposals.set(updated.id, updated);
    this.hub.publish({ type: 'proposal.updated', workspaceId, proposal: updated });
    this.recordAudit(workspaceId, 'human', actor.id, 'proposal.reject', 'proposal', proposal.id, {});
    return updated;
  }

  // --- Full-Text Search across Messages & Git Documents ---

  async search(
    actor: User,
    workspaceId: string,
    query: SearchQuery,
  ): Promise<SearchResults> {
    this.requireHumanMember(actor.id, workspaceId);
    const needle = query.q.trim().toLowerCase();
    const scope = query.scope;
    const limit = query.limit;

    const matchingMessages: MessageSearchResult[] = [];
    const matchingDocuments: DocumentSearchResult[] = [];

    if (needle.length === 0) {
      return {
        query: query.q,
        scope,
        total: 0,
        messages: [],
        documents: [],
      };
    }

    if (scope === 'all' || scope === 'messages') {
      const msgs = [...this.messages.values()]
        .filter((m) => m.workspaceId === workspaceId && m.body.toLowerCase().includes(needle))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));

      for (const m of msgs) {
        const body = m.body;
        const lower = body.toLowerCase();
        const matchIdx = lower.indexOf(needle);
        const start = Math.max(0, matchIdx - 30);
        const end = Math.min(body.length, matchIdx + needle.length + 50);
        let snippet = body.slice(start, end).trim();
        if (start > 0) snippet = '...' + snippet;
        if (end < body.length) snippet = snippet + '...';

        matchingMessages.push({
          type: 'message',
          roomId: m.roomId,
          messageId: m.id,
          senderName: m.senderName,
          body: m.body,
          snippet: snippet || body.slice(0, 80),
          createdAt: m.createdAt,
        });
        if (matchingMessages.length >= limit) break;
      }
    }

    if (scope === 'all' || scope === 'documents') {
      const docs = [...this.documents.values()]
        .filter((d) => d.workspaceId === workspaceId)
        .sort((a, b) => a.path.localeCompare(b.path));

      const git = this.getGitStore(workspaceId);

      for (const doc of docs) {
        try {
          const snap = await git.read(doc.path);
          const content = snap.content;
          const lowerContent = content.toLowerCase();
          const lowerPath = doc.path.toLowerCase();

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
          } else if (lowerPath.includes(needle)) {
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

  listDocumentComments(actor: User, workspaceId: string, documentId: string): DocumentComment[] {
    this.requireHumanMember(actor.id, workspaceId);
    this.requireDocument(workspaceId, documentId);
    return [...this.comments.values()]
      .filter((c) => c.workspaceId === workspaceId && c.documentId === documentId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async createDocumentComment(
    actor: User,
    workspaceId: string,
    documentId: string,
    input: CreateDocumentCommentInput,
  ): Promise<{ comment: DocumentComment; createdTasks: Task[] }> {
    this.requireHumanMember(actor.id, workspaceId);
    const comment = await this.createDocumentCommentInternal(
      workspaceId,
      documentId,
      'human',
      actor.id,
      actor.displayName,
      input,
    );

    const createdTasks: Task[] = [];
    const doc = this.requireDocument(workspaceId, documentId);
    const targetRoomId =
      doc.roomId ??
      [...this.rooms.values()].find((r) => r.workspaceId === workspaceId)?.id ??
      null;

    if (targetRoomId && input.mentions.length > 0) {
      const anchor = comment.lineStart
        ? ` (${doc.path}:${comment.lineStart}${comment.lineEnd && comment.lineEnd !== comment.lineStart ? `-${comment.lineEnd}` : ''} @ ${comment.commitSha.slice(0, 8)})`
        : ` (${doc.path} @ ${comment.commitSha.slice(0, 8)})`;
      for (const mentionedId of new Set(input.mentions)) {
        const agent = this.agents.get(mentionedId);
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
        this.tasks.set(task.id, task);
        const pub = this.toPublicTask(task);
        createdTasks.push(pub);
        this.hub.publish({ type: 'task.updated', workspaceId, task: pub });
        this.hub.notifyAgentTask(agent.id, pub);
        this.recordAudit(workspaceId, 'human', actor.id, 'task.create', 'task', task.id, {
          agentId: agent.id,
          documentId: doc.id,
          commentId: comment.id,
        });
      }
    }

    return { comment, createdTasks };
  }

  updateDocumentComment(
    actor: User,
    workspaceId: string,
    documentId: string,
    commentId: string,
    input: UpdateDocumentCommentInput,
  ): DocumentComment {
    this.requireHumanMember(actor.id, workspaceId);
    this.requireDocument(workspaceId, documentId);
    const comment = this.comments.get(commentId);
    if (!comment || comment.workspaceId !== workspaceId || comment.documentId !== documentId) {
      throw new AppError(404, 'COMMENT_NOT_FOUND', 'Document comment not found.');
    }
    const updated: DocumentComment = {
      ...comment,
      status: input.status,
      resolvedBy: input.status === 'resolved' ? actor.id : null,
      updatedAt: new Date().toISOString(),
    };
    this.comments.set(updated.id, updated);
    this.hub.publish({ type: 'comment.updated', workspaceId, comment: updated });
    this.recordAudit(workspaceId, 'human', actor.id, `comment.${input.status}`, 'comment', updated.id, {
      documentId,
    });
    return updated;
  }

  async createDocumentCommentAsAgent(
    agent: Agent,
    documentId: string,
    input: CreateDocumentCommentInput,
  ): Promise<DocumentComment> {
    const doc = this.requireDocument(agent.workspaceId, documentId);
    this.requireGrant(agent.workspaceId, agent.id, 'document', doc.path, 'read');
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
    const doc = this.requireDocument(workspaceId, documentId);
    if (input.parentCommentId) {
      const parent = this.comments.get(input.parentCommentId);
      if (!parent || parent.documentId !== documentId || parent.workspaceId !== workspaceId) {
        throw new AppError(404, 'COMMENT_NOT_FOUND', 'Parent comment not found.');
      }
    }
    if (input.lineStart && input.lineEnd && input.lineEnd < input.lineStart) {
      throw new AppError(400, 'INVALID_LINE_RANGE', 'lineEnd must be >= lineStart.');
    }

    const git = this.getGitStore(workspaceId);
    const snap = await this.wrapGitError(() => git.read(doc.path, input.commitSha));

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
      documentId,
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
    this.comments.set(comment.id, comment);
    this.hub.publish({ type: 'comment.created', workspaceId, comment });
    this.recordAudit(workspaceId, authorKind, authorId, 'comment.create', 'comment', comment.id, {
      documentId,
      commitSha: comment.commitSha,
      lineStart: comment.lineStart,
    });
    return comment;
  }

  private reconcileOutdatedComments(workspaceId: string, documentId: string, newContent: string): void {
    const newLines = newContent.split('\n');
    const now = new Date().toISOString();
    for (const comment of this.comments.values()) {
      if (
        comment.workspaceId !== workspaceId ||
        comment.documentId !== documentId ||
        comment.status !== 'open' ||
        comment.parentCommentId !== null
      ) {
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
        this.comments.set(updated.id, updated);
        this.hub.publish({ type: 'comment.updated', workspaceId, comment: updated });
      }
    }
  }

  // --- Agents, Grants & Tasks ---

  registerAgent(
    actor: User,
    workspaceId: string,
    input: RegisterAgentInput,
  ): { agent: Agent; token: string } {
    this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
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
    this.agents.set(record.id, record);
    this.agentsByTokenHash.set(tokenHash, record.id);
    this.addMemberRecord({
      id: randomUUID(),
      workspaceId,
      kind: 'agent',
      userId: null,
      agentId: record.id,
      role: 'member',
      joinedAt: now,
    });
    this.recordAudit(workspaceId, 'human', actor.id, 'agent.register', 'agent', record.id, {
      name: record.name,
      capabilities: record.capabilities,
    });
    return { agent: this.toPublicAgent(record), token: rawToken };
  }

  listAgents(actor: User, workspaceId: string): Agent[] {
    this.requireHumanMember(actor.id, workspaceId);
    return [...this.agents.values()]
      .filter((a) => a.workspaceId === workspaceId)
      .map((a) => this.toPublicAgent(a));
  }

  revokeAgent(actor: User, workspaceId: string, agentId: string): Agent {
    this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const agent = this.agents.get(agentId);
    if (!agent || agent.workspaceId !== workspaceId) {
      throw new AppError(404, 'AGENT_NOT_FOUND', 'Agent not found.');
    }
    agent.revokedAt = new Date().toISOString();
    this.hub.publish({ type: 'agent.presence', workspaceId, agentId: agent.id, online: false });
    this.recordAudit(workspaceId, 'human', actor.id, 'agent.revoke', 'agent', agent.id, {});
    return this.toPublicAgent(agent);
  }

  createGrant(actor: User, workspaceId: string, input: CreateGrantInput): Grant {
    this.requireWriter(actor.id, workspaceId);
    const agent = this.agents.get(input.agentId);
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
    this.grants.set(grant.id, grant);
    this.recordAudit(workspaceId, 'human', actor.id, 'grant.issue', 'grant', grant.id, {
      agentId: grant.agentId,
      scope: grant.scope,
      resource: grant.resource,
      actions: grant.actions,
    });
    return grant;
  }

  listGrants(actor: User, workspaceId: string): Grant[] {
    this.requireHumanMember(actor.id, workspaceId);
    return [...this.grants.values()].filter((g) => g.workspaceId === workspaceId);
  }

  revokeGrant(actor: User, workspaceId: string, grantId: string): Grant {
    this.requireWriter(actor.id, workspaceId);
    const grant = this.grants.get(grantId);
    if (!grant || grant.workspaceId !== workspaceId) {
      throw new AppError(404, 'GRANT_NOT_FOUND', 'Grant not found.');
    }
    grant.revokedAt = new Date().toISOString();
    this.recordAudit(workspaceId, 'human', actor.id, 'grant.revoke', 'grant', grant.id, {
      agentId: grant.agentId,
    });
    return grant;
  }

  listTasks(actor: User, workspaceId: string): Task[] {
    this.requireHumanMember(actor.id, workspaceId);
    return [...this.tasks.values()]
      .filter((t) => t.workspaceId === workspaceId)
      .map((t) => this.toPublicTask(t))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  cancelTask(actor: User, workspaceId: string, taskId: string): Task {
    this.requireHumanMember(actor.id, workspaceId);
    const task = this.tasks.get(taskId);
    if (!task || task.workspaceId !== workspaceId) {
      throw new AppError(404, 'TASK_NOT_FOUND', 'Task not found.');
    }
    if (task.status === 'queued' || task.status === 'running') {
      task.status = 'cancelled';
      task.leaseTokenHash = null;
      task.leaseExpiresAt = null;
      task.lastError = 'Cancelled by user';
      task.updatedAt = new Date().toISOString();
      const pub = this.toPublicTask(task);
      this.hub.publish({ type: 'task.updated', workspaceId, task: pub });
      this.recordAudit(workspaceId, 'human', actor.id, 'task.cancel', 'task', task.id, {});
    }
    return this.toPublicTask(task);
  }

  listAuditEvents(actor: User, workspaceId: string): AuditEvent[] {
    this.requireHumanMember(actor.id, workspaceId);
    return this.auditEvents
      .filter((e) => e.workspaceId === workspaceId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  // --- Agent Runtime Gateway Endpoints ---

  agentHeartbeat(agent: Agent): { ok: true; lastSeenAt: string } {
    const rec = this.agents.get(agent.id);
    if (!rec || rec.revokedAt) {
      throw new AppError(401, 'AGENT_UNAUTHORIZED', 'Agent revoked.');
    }
    const now = new Date().toISOString();
    rec.lastSeenAt = now;
    this.hub.publish({
      type: 'agent.presence',
      workspaceId: rec.workspaceId,
      agentId: rec.id,
      online: true,
    });
    return { ok: true, lastSeenAt: now };
  }

  claimTask(agent: Agent): ClaimedTask | null {
    const nowMs = Date.now();
    // Reclaim expired leases first
    for (const task of this.tasks.values()) {
      if (
        task.agentId === agent.id &&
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
          this.hub.publish({ type: 'task.updated', workspaceId: task.workspaceId, task: this.toPublicTask(task) });
        } else {
          task.status = 'queued';
          task.leaseTokenHash = null;
          task.leaseExpiresAt = null;
        }
      }
    }

    const next = [...this.tasks.values()]
      .filter((t) => t.agentId === agent.id && t.status === 'queued')
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
    if (!next) return null;

    const leaseToken = generateToken('ddl');
    const leaseExpiresAt = new Date(nowMs + TASK_LEASE_MS).toISOString();
    next.status = 'running';
    next.attempts += 1;
    next.leaseTokenHash = hashToken(leaseToken);
    next.leaseExpiresAt = leaseExpiresAt;
    next.updatedAt = new Date().toISOString();

    const pub = this.toPublicTask(next);
    this.hub.publish({ type: 'task.updated', workspaceId: next.workspaceId, task: pub });
    return { task: pub, leaseToken, leaseExpiresAt };
  }

  reportTaskProgress(agent: Agent, taskId: string, input: ReportTaskProgressInput): Task {
    const task = this.requireAgentTaskLease(agent, taskId, input.leaseToken);
    task.progressMessage = input.message;
    task.progressPercent = input.percent ?? task.progressPercent;
    task.leaseExpiresAt = new Date(Date.now() + TASK_LEASE_MS).toISOString();
    task.updatedAt = new Date().toISOString();
    const pub = this.toPublicTask(task);
    this.hub.publish({ type: 'task.updated', workspaceId: task.workspaceId, task: pub });
    return pub;
  }

  completeTask(agent: Agent, taskId: string, input: CompleteTaskInput): Task {
    const task = this.requireAgentTaskLease(agent, taskId, input.leaseToken);
    this.requireGrant(agent.workspaceId, agent.id, 'room', task.roomId, 'reply');

    task.status = 'completed';
    task.progressPercent = 100;
    task.outcome = input.outcome;
    task.leaseTokenHash = null;
    task.leaseExpiresAt = null;
    task.updatedAt = new Date().toISOString();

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
      createdAt: new Date().toISOString(),
    };
    this.messages.set(reply.id, reply);
    this.hub.publish({ type: 'message.created', workspaceId: task.workspaceId, message: reply });

    const pub = this.toPublicTask(task);
    this.hub.publish({ type: 'task.updated', workspaceId: task.workspaceId, task: pub });
    this.recordAudit(task.workspaceId, 'agent', agent.id, 'task.complete', 'task', task.id, {
      proposalId: input.outcome.proposalId ?? null,
    });
    return pub;
  }

  failTask(agent: Agent, taskId: string, input: FailTaskInput): Task {
    const task = this.requireAgentTaskLease(agent, taskId, input.leaseToken);
    task.lastError = input.reason;
    task.leaseTokenHash = null;
    task.leaseExpiresAt = null;
    task.status = input.retryable && task.attempts < task.maxAttempts ? 'queued' : 'failed';
    task.updatedAt = new Date().toISOString();
    const pub = this.toPublicTask(task);
    this.hub.publish({ type: 'task.updated', workspaceId: task.workspaceId, task: pub });
    if (task.status === 'queued') {
      this.hub.notifyAgentTask(task.agentId, pub);
    }
    this.recordAudit(task.workspaceId, 'agent', agent.id, 'task.fail', 'task', task.id, {
      reason: input.reason,
      retryable: input.retryable,
    });
    return pub;
  }

  async readDocumentAsAgent(agent: Agent, documentId: string): Promise<DocumentSnapshot> {
    const doc = this.requireDocument(agent.workspaceId, documentId);
    this.requireGrant(agent.workspaceId, agent.id, 'document', doc.path, 'read');
    const git = this.getGitStore(agent.workspaceId);
    const snap = await this.wrapGitError(() => git.read(doc.path));
    return { ...doc, headCommit: snap.commitSha, headBlob: snap.blobSha, content: snap.content };
  }

  async createProposalAsAgent(agent: Agent, input: CreateProposalInput): Promise<DocumentProposal> {
    const doc = this.requireDocument(agent.workspaceId, input.documentId);
    this.requireGrant(agent.workspaceId, agent.id, 'document', doc.path, 'propose');
    return this.createProposalInternal(agent.workspaceId, 'agent', agent.id, agent.name, input);
  }

  listRoomsAsAgent(agent: Agent): Room[] {
    return [...this.rooms.values()]
      .filter((r) => r.workspaceId === agent.workspaceId && this.hasRoomGrant(agent.workspaceId, agent.id, r.id, 'read'))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  listRoomMessagesAsAgent(agent: Agent, roomId: string, limit = 50): Message[] {
    const room = this.requireRoom(agent.workspaceId, roomId);
    this.requireGrant(agent.workspaceId, agent.id, 'room', room.id, 'read');
    const max = Math.min(Math.max(1, limit), 200);
    return [...this.messages.values()]
      .filter((m) => m.workspaceId === agent.workspaceId && m.roomId === room.id)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-max);
  }

  postMessageAsAgent(agent: Agent, roomId: string, input: SendMessageInput): Message {
    const room = this.requireRoom(agent.workspaceId, roomId);
    this.requireGrant(agent.workspaceId, agent.id, 'room', room.id, 'write');

    if (input.replyToMessageId) {
      const quoted = this.messages.get(input.replyToMessageId);
      if (!quoted || quoted.workspaceId !== agent.workspaceId || quoted.roomId !== room.id) {
        throw new AppError(404, 'MESSAGE_NOT_FOUND', 'Quoted message not found in this room.');
      }
    }

    if (input.threadRootId) {
      const threadRoot = this.messages.get(input.threadRootId);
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
      mentions: input.mentions ?? [],
      metadata: null,
      createdAt: new Date().toISOString(),
    };
    this.messages.set(message.id, message);
    this.hub.publish({ type: 'message.created', workspaceId: agent.workspaceId, message });
    this.recordAudit(agent.workspaceId, 'agent', agent.id, 'message.send', 'message', message.id, {
      roomId: room.id,
    });
    return message;
  }

  listTasksAsAgent(agent: Agent, status?: string): Task[] {
    return [...this.tasks.values()]
      .filter((t) => {
        if (t.workspaceId !== agent.workspaceId) return false;
        if (status && t.status !== status) return false;
        return t.agentId === agent.id || t.agentId === null || t.status === 'queued';
      })
      .map((t) => this.toPublicTask(t))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  private hasRoomGrant(workspaceId: string, agentId: string, roomId: string, action: GrantAction): boolean {
    const now = Date.now();
    for (const grant of this.grants.values()) {
      if (grant.workspaceId !== workspaceId || grant.agentId !== agentId) continue;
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
    const doc = this.requireDocument(workspaceId, input.documentId);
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
    this.proposals.set(proposal.id, proposal);
    this.hub.publish({ type: 'proposal.updated', workspaceId, proposal });
    this.recordAudit(workspaceId, authorKind, authorId, 'proposal.create', 'proposal', proposal.id, {
      documentId: doc.id,
      taskId: proposal.taskId,
    });
    return proposal;
  }

  private postDocumentReceipt(
    workspaceId: string,
    roomId: string,
    actorId: string,
    actorName: string,
    actorKind: MemberKind,
    doc: DocumentSummary,
    verb: string,
  ): void {
    const room = this.rooms.get(roomId);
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
      createdAt: new Date().toISOString(),
    };
    this.messages.set(msg.id, msg);
    this.hub.publish({ type: 'message.created', workspaceId, message: msg });
  }

  private requireGrant(
    workspaceId: string,
    agentId: string,
    scope: GrantScope,
    resource: string,
    action: GrantAction,
  ): void {
    const now = Date.now();
    for (const grant of this.grants.values()) {
      if (grant.workspaceId !== workspaceId || grant.agentId !== agentId) continue;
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

  private requireAgentTaskLease(agent: Agent, taskId: string, leaseToken: string): TaskRecord {
    const task = this.tasks.get(taskId);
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

  private createSession(userId: string): string {
    const raw = generateToken('dds');
    const tokenHash = hashToken(raw);
    this.sessionsByHash.set(tokenHash, {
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

  uploadAttachment(
    actor: User,
    workspaceId: string,
    filename: string,
    contentType: string,
    buffer: Buffer,
  ): Attachment {
    this.requireHumanMember(actor.id, workspaceId);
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
    this.attachments.set(attachment.id, attachment);
    this.recordAudit(workspaceId, 'human', actor.id, 'attachment.upload', 'attachment', attachment.id, {
      filename: attachment.filename,
      byteSize: attachment.byteSize,
      sha256: attachment.sha256,
    });
    return attachment;
  }

  getAttachment(
    actor: User,
    workspaceId: string,
    attachmentId: string,
  ): { attachment: Attachment; buffer: Buffer } {
    this.requireHumanMember(actor.id, workspaceId);
    const attachment = this.attachments.get(attachmentId);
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

  private addMemberRecord(record: MemberRecord): void {
    this.members.set(record.id, record);
  }

  private findHumanMember(userId: string, workspaceId: string): MemberRecord | undefined {
    for (const m of this.members.values()) {
      if (m.workspaceId === workspaceId && m.kind === 'human' && m.userId === userId) {
        return m;
      }
    }
    return undefined;
  }

  private requireHumanMember(userId: string, workspaceId: string): MemberRecord {
    const member = this.findHumanMember(userId, workspaceId);
    if (!member) {
      throw new AppError(403, 'FORBIDDEN', 'You are not a member of this workspace.');
    }
    return member;
  }

  private requireRole(userId: string, workspaceId: string, roles: WorkspaceRole[]): MemberRecord {
    const member = this.requireHumanMember(userId, workspaceId);
    if (!roles.includes(member.role)) {
      throw new AppError(403, 'FORBIDDEN', 'Insufficient workspace role for this action.');
    }
    return member;
  }

  private requireWriter(userId: string, workspaceId: string): MemberRecord {
    return this.requireRole(userId, workspaceId, ['owner', 'admin', 'member']);
  }

  private requireRoom(workspaceId: string, roomId: string): Room {
    const room = this.rooms.get(roomId);
    if (!room || room.workspaceId !== workspaceId) {
      throw new AppError(404, 'ROOM_NOT_FOUND', 'Room not found in workspace.');
    }
    return room;
  }

  private requireDocument(workspaceId: string, documentId: string): DocumentSummary {
    const doc = this.documents.get(documentId);
    if (!doc || doc.workspaceId !== workspaceId) {
      throw new AppError(404, 'DOCUMENT_NOT_FOUND', 'Document not found in workspace.');
    }
    return doc;
  }

  private recordAudit(
    workspaceId: string,
    actorKind: MemberKind,
    actorId: string,
    action: string,
    targetType: string,
    targetId: string,
    details: Record<string, unknown>,
  ): void {
    this.auditEvents.push({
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

  private toPublicMember(rec: MemberRecord): WorkspaceMember {
    if (rec.kind === 'human' && rec.userId) {
      const user = this.users.get(rec.userId);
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
    const agent = rec.agentId ? this.agents.get(rec.agentId) : undefined;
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

  createGitRepoBinding(
    actor: User,
    workspaceId: string,
    input: CreateGitRepoBinding,
  ): GitRepoBinding {
    this.requireRole(actor.id, workspaceId, ['owner', 'admin']);
    const id = randomUUID();
    const now = new Date().toISOString();
    const record: GitRepoBindingRecord = {
      id,
      workspaceId,
      name: input.name,
      remoteUrl: input.remoteUrl,
      provider: input.provider,
      defaultBranch: input.defaultBranch,
      authType: input.authType,
      tokenHash: input.secretToken ? hashToken(input.secretToken) : undefined,
      createdBy: actor.id,
      createdAt: now,
      updatedAt: now,
    };
    this.gitRepoBindings.set(id, record);
    this.recordAudit(workspaceId, 'human', actor.id, 'repo.bind', 'git_repo_binding', id, {
      name: input.name,
      remoteUrl: input.remoteUrl,
      provider: input.provider,
      defaultBranch: input.defaultBranch,
      authType: input.authType,
      hasSecret: Boolean(input.secretToken),
    });
    return this.toPublicGitRepoBinding(record);
  }

  listGitRepoBindings(actor: User, workspaceId: string): GitRepoBinding[] {
    this.requireHumanMember(actor.id, workspaceId);
    return [...this.gitRepoBindings.values()]
      .filter((r) => r.workspaceId === workspaceId)
      .map((r) => this.toPublicGitRepoBinding(r))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async resolveCodeCitation(
    actor: User,
    workspaceId: string,
    repoId: string,
    input: ResolveCitationInput,
  ): Promise<CodeCitation> {
    this.requireHumanMember(actor.id, workspaceId);
    const repo = this.gitRepoBindings.get(repoId);
    if (!repo || repo.workspaceId !== workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Repository binding not found in this workspace');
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

  listGitRepoBindingsAsAgent(agent: Agent): GitRepoBinding[] {
    return [...this.gitRepoBindings.values()]
      .filter((r) => r.workspaceId === agent.workspaceId && this.hasRepoGrant(agent.workspaceId, agent.id, r.id))
      .map((r) => this.toPublicGitRepoBinding(r))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  getGitRepoBindingAsAgent(agent: Agent, repoId: string): GitRepoBinding {
    const repo = this.gitRepoBindings.get(repoId);
    if (!repo || repo.workspaceId !== agent.workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Git repository binding not found in workspace');
    }
    this.requireRepoGrant(agent.workspaceId, agent.id, repoId, undefined, 'read');
    return this.toPublicGitRepoBinding(repo);
  }

  async readRepoFileAsAgent(
    agent: Agent,
    repoId: string,
    rawPath: string,
    commitSha?: string,
  ): Promise<AgentRepoFile> {
    const repo = this.gitRepoBindings.get(repoId);
    if (!repo || repo.workspaceId !== agent.workspaceId) {
      throw new AppError(404, 'REPO_NOT_FOUND', 'Git repository binding not found in workspace');
    }
    const cleanPath = (rawPath ?? '').trim().replace(/^\/+/, '');
    if (!cleanPath || cleanPath.includes('..')) {
      throw new AppError(400, 'INVALID_PATH', 'Path must be a relative path within repository boundaries');
    }

    this.requireRepoGrant(agent.workspaceId, agent.id, repoId, cleanPath, 'read');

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

  private hasRepoGrant(
    workspaceId: string,
    agentId: string,
    repoId: string,
    filePath?: string,
    action: GrantAction = 'read',
  ): boolean {
    const now = Date.now();
    const cleanPath = filePath ? filePath.trim().replace(/^\/+/, '') : undefined;
    for (const grant of this.grants.values()) {
      if (grant.workspaceId !== workspaceId || grant.agentId !== agentId) continue;
      if (grant.revokedAt) continue;
      if (grant.expiresAt && new Date(grant.expiresAt).getTime() <= now) continue;
      if (grant.scope !== 'repository') continue;
      if (!grant.actions.includes(action)) continue;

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

  private requireRepoGrant(
    workspaceId: string,
    agentId: string,
    repoId: string,
    filePath?: string,
    action: GrantAction = 'read',
  ): void {
    if (!this.hasRepoGrant(workspaceId, agentId, repoId, filePath, action)) {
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
}
