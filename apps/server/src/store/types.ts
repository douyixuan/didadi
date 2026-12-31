import type {
  Agent,
  Attachment,
  AuditEvent,
  DocumentComment,
  DocumentProposal,
  DocumentSummary,
  GitRepoBinding,
  Grant,
  MemberKind,
  Message,
  RepoProposal,
  Room,
  Task,
  User,
  Workspace,
  WorkspaceMember,
  WorkspaceRole,
} from '@didadi/protocol';

export interface UserRecord extends User {
  passwordHash: string;
}

export interface SessionRecord {
  id: string;
  userId: string;
  tokenHash: string;
  expiresAt: string;
  revokedAt: string | null;
}

export interface AgentRecord extends Agent {
  tokenHash: string;
}

export interface MemberRecord {
  id: string;
  workspaceId: string;
  kind: MemberKind;
  userId: string | null;
  agentId: string | null;
  role: WorkspaceRole;
  joinedAt: string;
}

export interface TaskRecord extends Task {
  leaseTokenHash: string | null;
  leaseExpiresAt: string | null;
}

export interface DocumentOperationRecord {
  documentId: string;
  commitSha: string;
  blobSha: string;
  content: string;
  merged: boolean;
}

export interface GitRepoBindingRecord extends Omit<GitRepoBinding, 'hasSecret'> {
  tokenHash?: string;
}

export interface RoomReadMarkerRecord {
  workspaceId: string;
  roomId: string;
  userId: string;
  lastReadMessageId: string | null;
  updatedAt: string;
}

export interface WebhookSubscriptionRecord {
  id: string;
  workspaceId: string;
  url: string;
  description: string | null;
  events: string[];
  secret: string | null;
  active: boolean;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

/**
 * Pluggable async repository interface for Didadi v1 domain state.
 * Supports MemoryStore (unit tests & local dev) and PostgresStore (Drizzle ORM).
 */
export interface DidadiStore {
  // --- Users & Sessions ---
  getUser(id: string): Promise<UserRecord | null>;
  getUserByEmail(email: string): Promise<UserRecord | null>;
  createUser(user: UserRecord): Promise<void>;

  createSession(session: SessionRecord): Promise<void>;
  getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null>;
  revokeSession(id: string): Promise<void>;

  // --- Workspaces & Members ---
  getWorkspace(id: string): Promise<Workspace | null>;
  getWorkspaceBySlug(slug: string): Promise<Workspace | null>;
  listWorkspacesForUser(userId: string): Promise<Workspace[]>;
  createWorkspace(workspace: Workspace): Promise<void>;

  getMember(workspaceId: string, memberId: string): Promise<MemberRecord | null>;
  findMember(
    workspaceId: string,
    criteria: { userId?: string; agentId?: string },
  ): Promise<MemberRecord | null>;
  listMembers(workspaceId: string): Promise<MemberRecord[]>;
  addMember(member: MemberRecord): Promise<void>;
  updateMemberRole(id: string, role: WorkspaceRole): Promise<void>;
  removeMember(id: string): Promise<void>;

  // --- Rooms & Read Markers ---
  getRoom(id: string): Promise<Room | null>;
  listRooms(workspaceId: string): Promise<Room[]>;
  createRoom(room: Room): Promise<void>;

  getRoomReadMarker(
    workspaceId: string,
    roomId: string,
    userId: string,
  ): Promise<RoomReadMarkerRecord | null>;
  listRoomReadMarkersForUser(
    workspaceId: string,
    userId: string,
  ): Promise<RoomReadMarkerRecord[]>;
  upsertRoomReadMarker(marker: RoomReadMarkerRecord): Promise<void>;

  // --- Messages ---
  getMessage(id: string): Promise<Message | null>;
  getMessageByIdempotencyKey(roomId: string, key: string): Promise<Message | null>;
  listMessages(
    workspaceId: string,
    roomId: string,
    threadRootId?: string | null,
    limit?: number,
  ): Promise<Message[]>;
  createMessage(message: Message, idempotencyKey?: string): Promise<void>;
  updateMessage(id: string, update: Partial<Message>): Promise<void>;
  searchMessages(
    workspaceId: string,
    query: string,
    limit?: number,
  ): Promise<Message[]>;

  // --- Documents & Document Operations ---
  getDocument(id: string): Promise<DocumentSummary | null>;
  getDocumentByPath(workspaceId: string, path: string): Promise<DocumentSummary | null>;
  listDocuments(workspaceId: string): Promise<DocumentSummary[]>;
  searchDocuments(
    workspaceId: string,
    query: string,
    limit?: number,
  ): Promise<DocumentSummary[]>;
  createDocument(doc: DocumentSummary): Promise<void>;
  updateDocument(doc: DocumentSummary): Promise<void>;
  deleteDocument(id: string): Promise<void>;

  getDocumentOp(
    workspaceId: string,
    operationId: string,
  ): Promise<DocumentOperationRecord | null>;
  saveDocumentOp(
    workspaceId: string,
    operationId: string,
    op: DocumentOperationRecord,
  ): Promise<void>;

  // --- Proposals & Comments ---
  getProposal(id: string): Promise<DocumentProposal | null>;
  listProposals(workspaceId: string, documentId?: string): Promise<DocumentProposal[]>;
  createProposal(proposal: DocumentProposal): Promise<void>;
  updateProposal(id: string, update: Partial<DocumentProposal>): Promise<void>;

  getRepoProposal(id: string): Promise<RepoProposal | null>;
  listRepoProposals(workspaceId: string, repoId?: string): Promise<RepoProposal[]>;
  createRepoProposal(proposal: RepoProposal): Promise<void>;
  updateRepoProposal(id: string, update: Partial<RepoProposal>): Promise<void>;

  getComment(id: string): Promise<DocumentComment | null>;
  listComments(workspaceId: string, documentId: string): Promise<DocumentComment[]>;
  createComment(comment: DocumentComment): Promise<void>;
  updateComment(id: string, update: Partial<DocumentComment>): Promise<void>;

  // --- Agents & Grants ---
  getAgent(id: string): Promise<AgentRecord | null>;
  getAgentByTokenHash(tokenHash: string): Promise<AgentRecord | null>;
  listAgents(workspaceId: string): Promise<AgentRecord[]>;
  createAgent(agent: AgentRecord): Promise<void>;
  updateAgent(id: string, update: Partial<AgentRecord>): Promise<void>;

  getGrant(id: string): Promise<Grant | null>;
  listGrants(workspaceId: string, agentId?: string): Promise<Grant[]>;
  createGrant(grant: Grant): Promise<void>;
  revokeGrant(id: string, revokedAt: string): Promise<void>;

  // --- Tasks ---
  getTask(id: string): Promise<TaskRecord | null>;
  getTaskBySourceMessage(
    sourceMessageId: string,
    agentId: string,
  ): Promise<TaskRecord | null>;
  listTasks(
    workspaceId: string,
    filters?: { agentId?: string; status?: string },
  ): Promise<TaskRecord[]>;
  createTask(task: TaskRecord): Promise<void>;
  updateTask(id: string, update: Partial<TaskRecord>): Promise<void>;

  // --- Audit Events ---
  appendAuditEvent(event: AuditEvent): Promise<void>;
  listAuditEvents(
    workspaceId: string,
    options?: number | { limit?: number; action?: string; actorKind?: MemberKind },
  ): Promise<AuditEvent[]>;


  // --- Git Repo Bindings ---
  getGitRepoBinding(id: string): Promise<GitRepoBindingRecord | null>;
  listGitRepoBindings(workspaceId: string): Promise<GitRepoBindingRecord[]>;
  createGitRepoBinding(binding: GitRepoBindingRecord): Promise<void>;
  deleteGitRepoBinding(id: string): Promise<void>;

  // --- Attachments ---
  getAttachment(id: string): Promise<Attachment | null>;
  createAttachment(attachment: Attachment): Promise<void>;

  // --- Webhook Subscriptions ---
  getWebhookSubscription(id: string): Promise<WebhookSubscriptionRecord | null>;
  listWebhookSubscriptions(workspaceId: string): Promise<WebhookSubscriptionRecord[]>;
  createWebhookSubscription(sub: WebhookSubscriptionRecord): Promise<void>;
  deleteWebhookSubscription(id: string): Promise<void>;

  // --- Lifecycle ---
  close(): Promise<void>;
}
