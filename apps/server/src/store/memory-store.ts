import type {
  Attachment,
  AuditEvent,
  DocumentComment,
  DocumentProposal,
  DocumentSummary,
  Grant,
  MemberKind,
  Message,
  RepoProposal,
  Room,
  Workspace,
  WorkspaceRole,
} from '@didadi/protocol';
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
} from './types.js';

export class MemoryStore implements DidadiStore {
  private readonly users = new Map<string, UserRecord>();
  private readonly usersByEmail = new Map<string, string>();
  private readonly sessionsByHash = new Map<string, SessionRecord>();
  private readonly workspaces = new Map<string, Workspace>();
  private readonly workspacesBySlug = new Map<string, string>();
  private readonly members = new Map<string, MemberRecord>();
  private readonly rooms = new Map<string, Room>();
  private readonly messages = new Map<string, Message>();
  private readonly messageIdempotency = new Map<string, string>();
  private readonly roomReadMarkers = new Map<string, RoomReadMarkerRecord>();
  private readonly documents = new Map<string, DocumentSummary>();
  private readonly documentOps = new Map<string, DocumentOperationRecord>();
  private readonly proposals = new Map<string, DocumentProposal>();
  private readonly repoProposals = new Map<string, RepoProposal>();
  private readonly comments = new Map<string, DocumentComment>();
  private readonly agents = new Map<string, AgentRecord>();
  private readonly agentsByTokenHash = new Map<string, string>();
  private readonly grants = new Map<string, Grant>();
  private readonly tasks = new Map<string, TaskRecord>();
  private readonly auditEvents: AuditEvent[] = [];
  private readonly gitRepoBindings = new Map<string, GitRepoBindingRecord>();
  private readonly attachments = new Map<string, Attachment>();
  private readonly webhooks = new Map<string, WebhookSubscriptionRecord>();

  async getUser(id: string): Promise<UserRecord | null> {
    return this.users.get(id) ?? null;
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const id = this.usersByEmail.get(email.toLowerCase());
    if (!id) return null;
    return this.users.get(id) ?? null;
  }

  async createUser(user: UserRecord): Promise<void> {
    this.users.set(user.id, { ...user });
    this.usersByEmail.set(user.email.toLowerCase(), user.id);
  }

  async createSession(session: SessionRecord): Promise<void> {
    this.sessionsByHash.set(session.tokenHash, { ...session });
  }

  async getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const s = this.sessionsByHash.get(tokenHash);
    return s ? { ...s } : null;
  }

  async revokeSession(id: string): Promise<void> {
    for (const s of this.sessionsByHash.values()) {
      if (s.id === id) {
        s.revokedAt = new Date().toISOString();
      }
    }
  }

  async getWorkspace(id: string): Promise<Workspace | null> {
    const ws = this.workspaces.get(id);
    return ws ? { ...ws } : null;
  }

  async getWorkspaceBySlug(slug: string): Promise<Workspace | null> {
    const id = this.workspacesBySlug.get(slug);
    if (!id) return null;
    return this.getWorkspace(id);
  }

  async listWorkspacesForUser(userId: string): Promise<Workspace[]> {
    const userWorkspaceIds = new Set(
      [...this.members.values()]
        .filter((m) => m.userId === userId)
        .map((m) => m.workspaceId),
    );
    return [...this.workspaces.values()]
      .filter((w) => userWorkspaceIds.has(w.id))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async createWorkspace(workspace: Workspace): Promise<void> {
    this.workspaces.set(workspace.id, { ...workspace });
    this.workspacesBySlug.set(workspace.slug, workspace.id);
  }

  async getMember(workspaceId: string, memberId: string): Promise<MemberRecord | null> {
    const m = this.members.get(memberId);
    if (!m || m.workspaceId !== workspaceId) return null;
    return { ...m };
  }

  async findMember(
    workspaceId: string,
    criteria: { userId?: string; agentId?: string },
  ): Promise<MemberRecord | null> {
    for (const m of this.members.values()) {
      if (m.workspaceId !== workspaceId) continue;
      if (criteria.userId && m.userId === criteria.userId) return { ...m };
      if (criteria.agentId && m.agentId === criteria.agentId) return { ...m };
    }
    return null;
  }

  async listMembers(workspaceId: string): Promise<MemberRecord[]> {
    return [...this.members.values()]
      .filter((m) => m.workspaceId === workspaceId)
      .map((m) => ({ ...m }));
  }

  async addMember(member: MemberRecord): Promise<void> {
    this.members.set(member.id, { ...member });
  }

  async updateMemberRole(id: string, role: WorkspaceRole): Promise<void> {
    const m = this.members.get(id);
    if (m) m.role = role;
  }

  async removeMember(id: string): Promise<void> {
    this.members.delete(id);
  }

  async getRoom(id: string): Promise<Room | null> {
    const r = this.rooms.get(id);
    return r ? { ...r } : null;
  }

  async listRooms(workspaceId: string): Promise<Room[]> {
    return [...this.rooms.values()]
      .filter((r) => r.workspaceId === workspaceId)
      .map((r) => ({ ...r }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async createRoom(room: Room): Promise<void> {
    this.rooms.set(room.id, { ...room });
  }

  async getRoomReadMarker(
    workspaceId: string,
    roomId: string,
    userId: string,
  ): Promise<RoomReadMarkerRecord | null> {
    const key = `${workspaceId}:${roomId}:${userId}`;
    const m = this.roomReadMarkers.get(key);
    return m ? { ...m } : null;
  }

  async listRoomReadMarkersForUser(
    workspaceId: string,
    userId: string,
  ): Promise<RoomReadMarkerRecord[]> {
    return [...this.roomReadMarkers.values()]
      .filter((m) => m.workspaceId === workspaceId && m.userId === userId)
      .map((m) => ({ ...m }));
  }

  async upsertRoomReadMarker(marker: RoomReadMarkerRecord): Promise<void> {
    const key = `${marker.workspaceId}:${marker.roomId}:${marker.userId}`;
    this.roomReadMarkers.set(key, { ...marker });
  }

  async getMessage(id: string): Promise<Message | null> {
    const m = this.messages.get(id);
    return m ? { ...m } : null;
  }

  async getMessageByIdempotencyKey(roomId: string, key: string): Promise<Message | null> {
    const msgId = this.messageIdempotency.get(`${roomId}:${key}`);
    if (!msgId) return null;
    return this.getMessage(msgId);
  }

  async listMessages(
    workspaceId: string,
    roomId: string,
    threadRootId?: string | null,
    limit = 50,
  ): Promise<Message[]> {
    return [...this.messages.values()]
      .filter((m) => {
        if (m.workspaceId !== workspaceId || m.roomId !== roomId) return false;
        if (threadRootId !== undefined) {
          return (m.threadRootId ?? null) === (threadRootId ?? null);
        }
        return true;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(-limit)
      .map((m) => ({ ...m }));
  }

  async createMessage(message: Message, idempotencyKey?: string): Promise<void> {
    this.messages.set(message.id, { ...message });
    if (idempotencyKey) {
      this.messageIdempotency.set(`${message.roomId}:${idempotencyKey}`, message.id);
    }
  }

  async updateMessage(id: string, update: Partial<Message>): Promise<void> {
    const msg = this.messages.get(id);
    if (msg) {
      Object.assign(msg, update);
    }
  }

  async searchMessages(workspaceId: string, query: string, limit = 20): Promise<Message[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return [...this.messages.values()]
      .filter((m) => m.workspaceId === workspaceId && m.body.toLowerCase().includes(needle))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit)
      .map((m) => ({ ...m }));
  }

  async getDocument(id: string): Promise<DocumentSummary | null> {
    const doc = this.documents.get(id);
    return doc ? { ...doc } : null;
  }

  async getDocumentByPath(workspaceId: string, path: string): Promise<DocumentSummary | null> {
    for (const d of this.documents.values()) {
      if (d.workspaceId === workspaceId && d.path === path) return { ...d };
    }
    return null;
  }

  async listDocuments(workspaceId: string): Promise<DocumentSummary[]> {
    return [...this.documents.values()]
      .filter((d) => d.workspaceId === workspaceId)
      .map((d) => ({ ...d }))
      .sort((a, b) => a.path.localeCompare(b.path));
  }

  async searchDocuments(workspaceId: string, query: string, limit = 20): Promise<DocumentSummary[]> {
    const needle = query.trim().toLowerCase();
    if (!needle) return [];
    return [...this.documents.values()]
      .filter((d) => d.workspaceId === workspaceId && d.path.toLowerCase().includes(needle))
      .slice(0, limit)
      .map((d) => ({ ...d }));
  }

  async createDocument(doc: DocumentSummary): Promise<void> {
    this.documents.set(doc.id, { ...doc });
  }

  async updateDocument(doc: DocumentSummary): Promise<void> {
    this.documents.set(doc.id, { ...doc });
  }

  async deleteDocument(id: string): Promise<void> {
    this.documents.delete(id);
  }

  async getDocumentOp(
    workspaceId: string,
    operationId: string,
  ): Promise<DocumentOperationRecord | null> {
    const op = this.documentOps.get(`${workspaceId}:${operationId}`);
    return op ? { ...op } : null;
  }

  async saveDocumentOp(
    workspaceId: string,
    operationId: string,
    op: DocumentOperationRecord,
  ): Promise<void> {
    this.documentOps.set(`${workspaceId}:${operationId}`, { ...op });
  }

  async getProposal(id: string): Promise<DocumentProposal | null> {
    const p = this.proposals.get(id);
    return p ? { ...p } : null;
  }

  async listProposals(workspaceId: string, documentId?: string): Promise<DocumentProposal[]> {
    return [...this.proposals.values()]
      .filter((p) => {
        if (p.workspaceId !== workspaceId) return false;
        if (documentId && p.documentId !== documentId) return false;
        return true;
      })
      .map((p) => ({ ...p }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createProposal(proposal: DocumentProposal): Promise<void> {
    this.proposals.set(proposal.id, { ...proposal });
  }

  async updateProposal(id: string, update: Partial<DocumentProposal>): Promise<void> {
    const p = this.proposals.get(id);
    if (p) {
      Object.assign(p, update);
    }
  }

  async getRepoProposal(id: string): Promise<RepoProposal | null> {
    const p = this.repoProposals.get(id);
    return p ? { ...p } : null;
  }

  async listRepoProposals(workspaceId: string, repoId?: string): Promise<RepoProposal[]> {
    return [...this.repoProposals.values()]
      .filter((p) => {
        if (p.workspaceId !== workspaceId) return false;
        if (repoId && p.repoId !== repoId) return false;
        return true;
      })
      .map((p) => ({ ...p }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createRepoProposal(proposal: RepoProposal): Promise<void> {
    this.repoProposals.set(proposal.id, { ...proposal });
  }

  async updateRepoProposal(id: string, update: Partial<RepoProposal>): Promise<void> {
    const p = this.repoProposals.get(id);
    if (p) {
      Object.assign(p, update);
    }
  }

  async getComment(id: string): Promise<DocumentComment | null> {
    const c = this.comments.get(id);
    return c ? { ...c } : null;
  }

  async listComments(workspaceId: string, documentId: string): Promise<DocumentComment[]> {
    return [...this.comments.values()]
      .filter((c) => c.workspaceId === workspaceId && c.documentId === documentId)
      .map((c) => ({ ...c }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async createComment(comment: DocumentComment): Promise<void> {
    this.comments.set(comment.id, { ...comment });
  }

  async updateComment(id: string, update: Partial<DocumentComment>): Promise<void> {
    const c = this.comments.get(id);
    if (c) {
      Object.assign(c, update);
    }
  }

  async getAgent(id: string): Promise<AgentRecord | null> {
    const a = this.agents.get(id);
    return a ? { ...a } : null;
  }

  async getAgentByTokenHash(tokenHash: string): Promise<AgentRecord | null> {
    const id = this.agentsByTokenHash.get(tokenHash);
    if (!id) return null;
    return this.getAgent(id);
  }

  async listAgents(workspaceId: string): Promise<AgentRecord[]> {
    return [...this.agents.values()]
      .filter((a) => a.workspaceId === workspaceId)
      .map((a) => ({ ...a }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async createAgent(agent: AgentRecord): Promise<void> {
    this.agents.set(agent.id, { ...agent });
    this.agentsByTokenHash.set(agent.tokenHash, agent.id);
  }

  async updateAgent(id: string, update: Partial<AgentRecord>): Promise<void> {
    const a = this.agents.get(id);
    if (a) {
      if (update.tokenHash && update.tokenHash !== a.tokenHash) {
        this.agentsByTokenHash.delete(a.tokenHash);
        this.agentsByTokenHash.set(update.tokenHash, a.id);
      }
      Object.assign(a, update);
    }
  }


  async getGrant(id: string): Promise<Grant | null> {
    const g = this.grants.get(id);
    return g ? { ...g } : null;
  }

  async listGrants(workspaceId: string, agentId?: string): Promise<Grant[]> {
    return [...this.grants.values()]
      .filter((g) => {
        if (g.workspaceId !== workspaceId) return false;
        if (agentId && g.agentId !== agentId) return false;
        return true;
      })
      .map((g) => ({ ...g }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createGrant(grant: Grant): Promise<void> {
    this.grants.set(grant.id, { ...grant });
  }

  async revokeGrant(id: string, revokedAt: string): Promise<void> {
    const g = this.grants.get(id);
    if (g) {
      g.revokedAt = revokedAt;
    }
  }

  async getTask(id: string): Promise<TaskRecord | null> {
    const t = this.tasks.get(id);
    return t ? { ...t } : null;
  }

  async getTaskBySourceMessage(
    sourceMessageId: string,
    agentId: string,
  ): Promise<TaskRecord | null> {
    for (const t of this.tasks.values()) {
      if (t.sourceMessageId === sourceMessageId && t.agentId === agentId) {
        return { ...t };
      }
    }
    return null;
  }

  async listTasks(
    workspaceId: string,
    filters?: { agentId?: string; status?: string },
  ): Promise<TaskRecord[]> {
    return [...this.tasks.values()]
      .filter((t) => {
        if (t.workspaceId !== workspaceId) return false;
        if (filters?.agentId && t.agentId !== filters.agentId) return false;
        if (filters?.status && t.status !== filters.status) return false;
        return true;
      })
      .map((t) => ({ ...t }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async createTask(task: TaskRecord): Promise<void> {
    this.tasks.set(task.id, { ...task });
  }

  async updateTask(id: string, update: Partial<TaskRecord>): Promise<void> {
    const t = this.tasks.get(id);
    if (t) {
      Object.assign(t, update);
    }
  }

  async appendAuditEvent(event: AuditEvent): Promise<void> {
    this.auditEvents.push({ ...event });
  }

  async listAuditEvents(
    workspaceId: string,
    limitOrOptions?: number | { limit?: number; action?: string; actorKind?: MemberKind },
  ): Promise<AuditEvent[]> {
    const opts = typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : (limitOrOptions ?? {});
    const limit = opts.limit ?? 100;
    return this.auditEvents
      .filter((e) => {
        if (e.workspaceId !== workspaceId) return false;
        if (opts.action && e.action !== opts.action) return false;
        if (opts.actorKind && e.actorKind !== opts.actorKind) return false;
        return true;
      })
      .slice(-limit)
      .map((e) => ({ ...e }));
  }


  async getGitRepoBinding(id: string): Promise<GitRepoBindingRecord | null> {
    const b = this.gitRepoBindings.get(id);
    return b ? { ...b } : null;
  }

  async listGitRepoBindings(workspaceId: string): Promise<GitRepoBindingRecord[]> {
    return [...this.gitRepoBindings.values()]
      .filter((b) => b.workspaceId === workspaceId)
      .map((b) => ({ ...b }))
      .sort((a, b) => a.name.localeCompare(b.name));
  }

  async createGitRepoBinding(binding: GitRepoBindingRecord): Promise<void> {
    this.gitRepoBindings.set(binding.id, { ...binding });
  }

  async deleteGitRepoBinding(id: string): Promise<void> {
    this.gitRepoBindings.delete(id);
  }

  async getAttachment(id: string): Promise<Attachment | null> {
    const a = this.attachments.get(id);
    return a ? { ...a } : null;
  }

  async createAttachment(attachment: Attachment): Promise<void> {
    this.attachments.set(attachment.id, { ...attachment });
  }

  async getWebhookSubscription(id: string): Promise<WebhookSubscriptionRecord | null> {
    const w = this.webhooks.get(id);
    return w ? { ...w } : null;
  }

  async listWebhookSubscriptions(workspaceId: string): Promise<WebhookSubscriptionRecord[]> {
    return [...this.webhooks.values()]
      .filter((w) => w.workspaceId === workspaceId)
      .map((w) => ({ ...w }))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }

  async createWebhookSubscription(sub: WebhookSubscriptionRecord): Promise<void> {
    this.webhooks.set(sub.id, { ...sub });
  }

  async deleteWebhookSubscription(id: string): Promise<void> {
    this.webhooks.delete(id);
  }

  async close(): Promise<void> {
    // No-op for in-memory storage
  }
}
