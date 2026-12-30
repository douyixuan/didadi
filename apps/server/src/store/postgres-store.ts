import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import type {
  Attachment,
  AuditEvent,
  DocumentComment,
  DocumentProposal,
  DocumentSummary,
  Grant,
  GrantAction,
  MemberKind,
  Message,
  MessageMetadata,
  RepoProposal,
  Room,
  TaskOutcome,
  Workspace,
  WorkspaceRole,
} from '@didadi/protocol';
import * as schema from '../db/schema.js';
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

export class PostgresStore implements DidadiStore {
  private readonly pool: pg.Pool;
  private readonly db: NodePgDatabase<typeof schema>;
  private readonly documentOps = new Map<string, DocumentOperationRecord>();
  private readonly repoProposals = new Map<string, RepoProposal>();
  private readonly webhooks = new Map<string, WebhookSubscriptionRecord>();

  constructor(poolOrConnectionString: pg.Pool | string) {
    if (typeof poolOrConnectionString === 'string') {
      this.pool = new pg.Pool({ connectionString: poolOrConnectionString });
    } else {
      this.pool = poolOrConnectionString;
    }
    this.db = drizzle(this.pool, { schema });
  }

  // --- Users & Sessions ---

  async getUser(id: string): Promise<UserRecord | null> {
    const [row] = await this.db.select().from(schema.users).where(eq(schema.users.id, id));
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      passwordHash: row.passwordHash,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getUserByEmail(email: string): Promise<UserRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.users)
      .where(eq(sql`lower(${schema.users.email})`, email.toLowerCase()));
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      displayName: row.displayName,
      passwordHash: row.passwordHash,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async createUser(user: UserRecord): Promise<void> {
    await this.db.insert(schema.users).values({
      id: user.id,
      email: user.email,
      displayName: user.displayName,
      passwordHash: user.passwordHash,
      createdAt: new Date(user.createdAt),
    });
  }

  async createSession(session: SessionRecord): Promise<void> {
    await this.db.insert(schema.sessions).values({
      id: session.id,
      userId: session.userId,
      tokenHash: session.tokenHash,
      expiresAt: new Date(session.expiresAt),
      revokedAt: session.revokedAt ? new Date(session.revokedAt) : null,
      createdAt: new Date(),
    });
  }

  async getSessionByTokenHash(tokenHash: string): Promise<SessionRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.sessions)
      .where(eq(schema.sessions.tokenHash, tokenHash));
    if (!row) return null;
    return {
      id: row.id,
      userId: row.userId,
      tokenHash: row.tokenHash,
      expiresAt: row.expiresAt.toISOString(),
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    };
  }

  async revokeSession(id: string): Promise<void> {
    await this.db
      .update(schema.sessions)
      .set({ revokedAt: new Date() })
      .where(eq(schema.sessions.id, id));
  }

  // --- Workspaces & Members ---

  async getWorkspace(id: string): Promise<Workspace | null> {
    const [row] = await this.db
      .select()
      .from(schema.workspaces)
      .where(eq(schema.workspaces.id, id));
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getWorkspaceBySlug(slug: string): Promise<Workspace | null> {
    const [row] = await this.db
      .select()
      .from(schema.workspaces)
      .where(eq(schema.workspaces.slug, slug));
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      slug: row.slug,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listWorkspacesForUser(userId: string): Promise<Workspace[]> {
    const memberRows = await this.db
      .select({ workspaceId: schema.workspaceMembers.workspaceId })
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.userId, userId));
    if (memberRows.length === 0) return [];

    const wsIds = memberRows.map((r) => r.workspaceId);
    const rows = await this.db
      .select()
      .from(schema.workspaces)
      .where(inArray(schema.workspaces.id, wsIds))
      .orderBy(schema.workspaces.name);

    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      slug: r.slug,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async createWorkspace(workspace: Workspace): Promise<void> {
    await this.db.insert(schema.workspaces).values({
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      createdAt: new Date(workspace.createdAt),
    });
  }

  async getMember(workspaceId: string, memberId: string): Promise<MemberRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.workspaceMembers)
      .where(
        and(
          eq(schema.workspaceMembers.workspaceId, workspaceId),
          eq(schema.workspaceMembers.id, memberId),
        ),
      );
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      kind: row.kind as MemberKind,
      userId: row.userId,
      agentId: row.agentId,
      role: row.role as WorkspaceRole,
      joinedAt: row.joinedAt.toISOString(),
    };
  }

  async findMember(
    workspaceId: string,
    criteria: { userId?: string; agentId?: string },
  ): Promise<MemberRecord | null> {
    const conditions = [eq(schema.workspaceMembers.workspaceId, workspaceId)];
    if (criteria.userId) {
      conditions.push(eq(schema.workspaceMembers.userId, criteria.userId));
    }
    if (criteria.agentId) {
      conditions.push(eq(schema.workspaceMembers.agentId, criteria.agentId));
    }
    const [row] = await this.db
      .select()
      .from(schema.workspaceMembers)
      .where(and(...conditions))
      .limit(1);
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      kind: row.kind as MemberKind,
      userId: row.userId,
      agentId: row.agentId,
      role: row.role as WorkspaceRole,
      joinedAt: row.joinedAt.toISOString(),
    };
  }

  async listMembers(workspaceId: string): Promise<MemberRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.workspaceMembers)
      .where(eq(schema.workspaceMembers.workspaceId, workspaceId));

    return rows.map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      kind: row.kind as MemberKind,
      userId: row.userId,
      agentId: row.agentId,
      role: row.role as WorkspaceRole,
      joinedAt: row.joinedAt.toISOString(),
    }));
  }

  async addMember(member: MemberRecord): Promise<void> {
    await this.db.insert(schema.workspaceMembers).values({
      id: member.id,
      workspaceId: member.workspaceId,
      kind: member.kind,
      userId: member.userId,
      agentId: member.agentId,
      role: member.role,
      joinedAt: new Date(member.joinedAt),
    });
  }

  async updateMemberRole(id: string, role: WorkspaceRole): Promise<void> {
    await this.db
      .update(schema.workspaceMembers)
      .set({ role })
      .where(eq(schema.workspaceMembers.id, id));
  }

  async removeMember(id: string): Promise<void> {
    await this.db.delete(schema.workspaceMembers).where(eq(schema.workspaceMembers.id, id));
  }

  // --- Rooms & Read Markers ---

  async getRoom(id: string): Promise<Room | null> {
    const [row] = await this.db.select().from(schema.rooms).where(eq(schema.rooms.id, id));
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      kind: row.kind,
      topic: row.topic ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async listRooms(workspaceId: string): Promise<Room[]> {
    const rows = await this.db
      .select()
      .from(schema.rooms)
      .where(eq(schema.rooms.workspaceId, workspaceId))
      .orderBy(schema.rooms.name);

    return rows.map((r) => ({
      id: r.id,
      workspaceId: r.workspaceId,
      name: r.name,
      kind: r.kind,
      topic: r.topic ?? null,
      createdAt: r.createdAt.toISOString(),
    }));
  }

  async createRoom(room: Room): Promise<void> {
    await this.db.insert(schema.rooms).values({
      id: room.id,
      workspaceId: room.workspaceId,
      name: room.name,
      kind: room.kind,
      topic: room.topic ?? null,
      createdAt: new Date(room.createdAt),
    });
  }

  async getRoomReadMarker(
    workspaceId: string,
    roomId: string,
    userId: string,
  ): Promise<RoomReadMarkerRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.roomReadMarkers)
      .where(
        and(
          eq(schema.roomReadMarkers.workspaceId, workspaceId),
          eq(schema.roomReadMarkers.roomId, roomId),
          eq(schema.roomReadMarkers.userId, userId),
        ),
      );
    if (!row) return null;
    return {
      workspaceId: row.workspaceId,
      roomId: row.roomId,
      userId: row.userId,
      lastReadMessageId: row.lastReadMessageId,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async listRoomReadMarkersForUser(
    workspaceId: string,
    userId: string,
  ): Promise<RoomReadMarkerRecord[]>{
    const rows = await this.db
      .select()
      .from(schema.roomReadMarkers)
      .where(
        and(
          eq(schema.roomReadMarkers.workspaceId, workspaceId),
          eq(schema.roomReadMarkers.userId, userId),
        ),
      );
    return rows.map((row) => ({
      workspaceId: row.workspaceId,
      roomId: row.roomId,
      userId: row.userId,
      lastReadMessageId: row.lastReadMessageId,
      updatedAt: row.updatedAt.toISOString(),
    }));
  }

  async upsertRoomReadMarker(marker: RoomReadMarkerRecord): Promise<void> {
    await this.db
      .insert(schema.roomReadMarkers)
      .values({
        workspaceId: marker.workspaceId,
        roomId: marker.roomId,
        userId: marker.userId,
        lastReadMessageId: marker.lastReadMessageId,
        updatedAt: new Date(marker.updatedAt),
      })
      .onConflictDoUpdate({
        target: [
          schema.roomReadMarkers.workspaceId,
          schema.roomReadMarkers.roomId,
          schema.roomReadMarkers.userId,
        ],
        set: {
          lastReadMessageId: marker.lastReadMessageId,
          updatedAt: new Date(marker.updatedAt),
        },
      });
  }

  // --- Messages ---

  private mapMessage(row: typeof schema.messages.$inferSelect): Message {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      roomId: row.roomId,
      threadRootId: row.threadRootId ?? null,
      replyToMessageId: row.replyToMessageId ?? null,
      senderKind: row.senderKind,
      senderId: row.senderId,
      senderName: row.senderName,
      body: row.body,
      mentions: (row.mentions as string[]) ?? [],
      metadata: (row.metadata as MessageMetadata | null) ?? null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getMessage(id: string): Promise<Message | null> {
    const [row] = await this.db.select().from(schema.messages).where(eq(schema.messages.id, id));
    if (!row) return null;
    return this.mapMessage(row);
  }

  async getMessageByIdempotencyKey(roomId: string, key: string): Promise<Message | null> {
    const [row] = await this.db
      .select()
      .from(schema.messages)
      .where(
        and(eq(schema.messages.roomId, roomId), eq(schema.messages.idempotencyKey, key)),
      );
    if (!row) return null;
    return this.mapMessage(row);
  }

  async listMessages(
    workspaceId: string,
    roomId: string,
    threadRootId?: string | null,
    limit = 50,
  ): Promise<Message[]> {
    const conditions = [
      eq(schema.messages.workspaceId, workspaceId),
      eq(schema.messages.roomId, roomId),
    ];
    if (threadRootId !== undefined) {
      if (threadRootId === null) {
        conditions.push(isNull(schema.messages.threadRootId));
      } else {
        conditions.push(eq(schema.messages.threadRootId, threadRootId));
      }
    }

    const rows = await this.db
      .select()
      .from(schema.messages)
      .where(and(...conditions))
      .orderBy(desc(schema.messages.createdAt))
      .limit(limit);

    return rows.reverse().map((r) => this.mapMessage(r));
  }

  async createMessage(message: Message, idempotencyKey?: string): Promise<void> {
    await this.db.insert(schema.messages).values({
      id: message.id,
      workspaceId: message.workspaceId,
      roomId: message.roomId,
      threadRootId: message.threadRootId ?? null,
      replyToMessageId: message.replyToMessageId ?? null,
      senderKind: message.senderKind,
      senderId: message.senderId,
      senderName: message.senderName,
      body: message.body,
      mentions: message.mentions,
      metadata: message.metadata ?? null,
      idempotencyKey: idempotencyKey ?? null,
      createdAt: new Date(message.createdAt),
    });
  }

  async updateMessage(id: string, update: Partial<Message>): Promise<void> {
    const values: Record<string, any> = {};
    if (update.metadata !== undefined) values.metadata = update.metadata ?? null;
    if (update.body !== undefined) values.body = update.body;
    if (Object.keys(values).length > 0) {
      await this.db.update(schema.messages).set(values).where(eq(schema.messages.id, id));
    }
  }

  async searchMessages(workspaceId: string, query: string, limit = 20): Promise<Message[]> {
    const needle = query.trim();
    if (!needle) return [];

    const rows = await this.db
      .select({
        message: schema.messages,
      })
      .from(schema.messages)
      .where(
        and(
          eq(schema.messages.workspaceId, workspaceId),
          or(
            sql`to_tsvector('english', ${schema.messages.body}) @@ plainto_tsquery('english', ${needle})`,
            ilike(schema.messages.body, `%${needle}%`),
          ),
        ),
      )
      .orderBy(
        sql`ts_rank(to_tsvector('english', ${schema.messages.body}), plainto_tsquery('english', ${needle})) DESC`,
        desc(schema.messages.createdAt),
      )
      .limit(limit);

    return rows.map((r) => this.mapMessage(r.message));
  }

  async searchDocuments(workspaceId: string, query: string, limit = 20): Promise<DocumentSummary[]> {
    const needle = query.trim();
    if (!needle) return [];

    const rows = await this.db
      .select({
        document: schema.documents,
      })
      .from(schema.documents)
      .where(
        and(
          eq(schema.documents.workspaceId, workspaceId),
          or(
            sql`to_tsvector('english', ${schema.documents.path}) @@ plainto_tsquery('english', ${needle})`,
            ilike(schema.documents.path, `%${needle}%`),
          ),
        ),
      )
      .orderBy(
        sql`ts_rank(to_tsvector('english', ${schema.documents.path}), plainto_tsquery('english', ${needle})) DESC`,
        desc(schema.documents.updatedAt),
      )
      .limit(limit);

    return rows.map((r) => this.mapDocument(r.document));
  }

  // --- Documents & Document Operations ---

  private mapDocument(row: typeof schema.documents.$inferSelect): DocumentSummary {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      roomId: row.roomId ?? null,
      path: row.path,
      headCommit: row.headCommit,
      headBlob: row.headBlob,
      sourceMessageId: row.sourceMessageId ?? null,
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getDocument(id: string): Promise<DocumentSummary | null> {
    const [row] = await this.db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.id, id));
    if (!row) return null;
    return this.mapDocument(row);
  }

  async getDocumentByPath(workspaceId: string, path: string): Promise<DocumentSummary | null> {
    const [row] = await this.db
      .select()
      .from(schema.documents)
      .where(
        and(eq(schema.documents.workspaceId, workspaceId), eq(schema.documents.path, path)),
      );
    if (!row) return null;
    return this.mapDocument(row);
  }

  async listDocuments(workspaceId: string): Promise<DocumentSummary[]> {
    const rows = await this.db
      .select()
      .from(schema.documents)
      .where(eq(schema.documents.workspaceId, workspaceId))
      .orderBy(schema.documents.path);

    return rows.map((r) => this.mapDocument(r));
  }

  async createDocument(doc: DocumentSummary): Promise<void> {
    await this.db.insert(schema.documents).values({
      id: doc.id,
      workspaceId: doc.workspaceId,
      roomId: doc.roomId ?? null,
      path: doc.path,
      headCommit: doc.headCommit,
      headBlob: doc.headBlob,
      sourceMessageId: doc.sourceMessageId ?? null,
      updatedAt: new Date(doc.updatedAt),
    });
  }

  async updateDocument(doc: DocumentSummary): Promise<void> {
    await this.db
      .update(schema.documents)
      .set({
        roomId: doc.roomId ?? null,
        path: doc.path,
        headCommit: doc.headCommit,
        headBlob: doc.headBlob,
        sourceMessageId: doc.sourceMessageId ?? null,
        updatedAt: new Date(doc.updatedAt),
      })
      .where(eq(schema.documents.id, doc.id));
  }

  async deleteDocument(id: string): Promise<void> {
    await this.db.delete(schema.documents).where(eq(schema.documents.id, id));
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

  // --- Proposals & Comments ---

  private mapProposal(
    row: typeof schema.documentProposals.$inferSelect,
    documentPath = '',
  ): DocumentProposal {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      documentId: row.documentId,
      documentPath,
      authorKind: row.authorKind,
      authorId: row.authorId,
      authorName: row.authorName,
      taskId: row.taskId ?? null,
      baseBlob: row.baseBlob,
      proposedContent: row.proposedContent,
      diff: row.diff,
      summary: row.summary,
      status: row.status,
      reviewedBy: row.reviewedBy ?? null,
      mergedCommit: row.mergedCommit ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getProposal(id: string): Promise<DocumentProposal | null> {
    const [row] = await this.db
      .select({
        proposal: schema.documentProposals,
        path: schema.documents.path,
      })
      .from(schema.documentProposals)
      .innerJoin(schema.documents, eq(schema.documentProposals.documentId, schema.documents.id))
      .where(eq(schema.documentProposals.id, id));
    if (!row) return null;
    return this.mapProposal(row.proposal, row.path);
  }

  async listProposals(workspaceId: string, documentId?: string): Promise<DocumentProposal[]> {
    const conditions = [eq(schema.documentProposals.workspaceId, workspaceId)];
    if (documentId) {
      conditions.push(eq(schema.documentProposals.documentId, documentId));
    }
    const rows = await this.db
      .select({
        proposal: schema.documentProposals,
        path: schema.documents.path,
      })
      .from(schema.documentProposals)
      .innerJoin(schema.documents, eq(schema.documentProposals.documentId, schema.documents.id))
      .where(and(...conditions))
      .orderBy(desc(schema.documentProposals.createdAt));

    return rows.map((r) => this.mapProposal(r.proposal, r.path));
  }

  async createProposal(proposal: DocumentProposal): Promise<void> {
    await this.db.insert(schema.documentProposals).values({
      id: proposal.id,
      workspaceId: proposal.workspaceId,
      documentId: proposal.documentId,
      authorKind: proposal.authorKind,
      authorId: proposal.authorId,
      authorName: proposal.authorName,
      taskId: proposal.taskId ?? null,
      baseBlob: proposal.baseBlob,
      proposedContent: proposal.proposedContent,
      diff: proposal.diff,
      summary: proposal.summary,
      status: proposal.status,
      reviewedBy: proposal.reviewedBy ?? null,
      mergedCommit: proposal.mergedCommit ?? null,
      createdAt: new Date(proposal.createdAt),
      updatedAt: new Date(proposal.updatedAt),
    });
  }

  async updateProposal(id: string, update: Partial<DocumentProposal>): Promise<void> {
    const setValues: Partial<typeof schema.documentProposals.$inferInsert> = {};
    if (update.status !== undefined) setValues.status = update.status;
    if (update.reviewedBy !== undefined) setValues.reviewedBy = update.reviewedBy ?? null;
    if (update.mergedCommit !== undefined) setValues.mergedCommit = update.mergedCommit ?? null;
    if (update.updatedAt !== undefined) setValues.updatedAt = new Date(update.updatedAt);

    await this.db
      .update(schema.documentProposals)
      .set(setValues)
      .where(eq(schema.documentProposals.id, id));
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

  private mapComment(row: typeof schema.documentComments.$inferSelect): DocumentComment {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      documentId: row.documentId,
      parentCommentId: row.parentCommentId ?? null,
      proposalId: row.proposalId ?? null,
      authorKind: row.authorKind,
      authorId: row.authorId,
      authorName: row.authorName,
      body: row.body,
      commitSha: row.commitSha,
      blobSha: row.blobSha,
      lineStart: row.lineStart ?? null,
      lineEnd: row.lineEnd ?? null,
      quoteText: row.quoteText ?? null,
      status: row.status,
      resolvedBy: row.resolvedBy ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getComment(id: string): Promise<DocumentComment | null> {
    const [row] = await this.db
      .select()
      .from(schema.documentComments)
      .where(eq(schema.documentComments.id, id));
    if (!row) return null;
    return this.mapComment(row);
  }

  async listComments(workspaceId: string, documentId: string): Promise<DocumentComment[]> {
    const rows = await this.db
      .select()
      .from(schema.documentComments)
      .where(
        and(
          eq(schema.documentComments.workspaceId, workspaceId),
          eq(schema.documentComments.documentId, documentId),
        ),
      )
      .orderBy(schema.documentComments.createdAt);

    return rows.map((r) => this.mapComment(r));
  }

  async createComment(comment: DocumentComment): Promise<void> {
    await this.db.insert(schema.documentComments).values({
      id: comment.id,
      workspaceId: comment.workspaceId,
      documentId: comment.documentId,
      parentCommentId: comment.parentCommentId ?? null,
      proposalId: comment.proposalId ?? null,
      authorKind: comment.authorKind,
      authorId: comment.authorId,
      authorName: comment.authorName,
      body: comment.body,
      commitSha: comment.commitSha,
      blobSha: comment.blobSha,
      lineStart: comment.lineStart ?? null,
      lineEnd: comment.lineEnd ?? null,
      quoteText: comment.quoteText ?? null,
      status: comment.status,
      resolvedBy: comment.resolvedBy ?? null,
      createdAt: new Date(comment.createdAt),
      updatedAt: new Date(comment.updatedAt),
    });
  }

  async updateComment(id: string, update: Partial<DocumentComment>): Promise<void> {
    const setValues: Partial<typeof schema.documentComments.$inferInsert> = {};
    if (update.status !== undefined) setValues.status = update.status;
    if (update.resolvedBy !== undefined) setValues.resolvedBy = update.resolvedBy ?? null;
    if (update.updatedAt !== undefined) setValues.updatedAt = new Date(update.updatedAt);

    await this.db
      .update(schema.documentComments)
      .set(setValues)
      .where(eq(schema.documentComments.id, id));
  }

  // --- Agents & Grants ---

  private mapAgent(row: typeof schema.agents.$inferSelect): AgentRecord {
    const lastSeenAt = row.lastSeenAt ? row.lastSeenAt.toISOString() : null;
    const revokedAt = row.revokedAt ? row.revokedAt.toISOString() : null;
    const online = Boolean(
      !revokedAt && row.lastSeenAt && Date.now() - row.lastSeenAt.getTime() <= 45_000,
    );
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      description: row.description,
      capabilities: (row.capabilities as string[]) ?? [],
      tokenHash: row.tokenHash,
      online,
      lastSeenAt,
      revokedAt,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getAgent(id: string): Promise<AgentRecord | null> {
    const [row] = await this.db.select().from(schema.agents).where(eq(schema.agents.id, id));
    if (!row) return null;
    return this.mapAgent(row);
  }

  async getAgentByTokenHash(tokenHash: string): Promise<AgentRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.agents)
      .where(eq(schema.agents.tokenHash, tokenHash));
    if (!row) return null;
    return this.mapAgent(row);
  }

  async listAgents(workspaceId: string): Promise<AgentRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.agents)
      .where(eq(schema.agents.workspaceId, workspaceId))
      .orderBy(schema.agents.name);

    return rows.map((r) => this.mapAgent(r));
  }

  async createAgent(agent: AgentRecord): Promise<void> {
    await this.db.insert(schema.agents).values({
      id: agent.id,
      workspaceId: agent.workspaceId,
      name: agent.name,
      description: agent.description,
      capabilities: agent.capabilities,
      tokenHash: agent.tokenHash,
      lastSeenAt: agent.lastSeenAt ? new Date(agent.lastSeenAt) : null,
      revokedAt: agent.revokedAt ? new Date(agent.revokedAt) : null,
      createdAt: new Date(agent.createdAt),
    });
  }

  async updateAgent(id: string, update: Partial<AgentRecord>): Promise<void> {
    const setValues: Partial<typeof schema.agents.$inferInsert> = {};
    if (update.name !== undefined) setValues.name = update.name;
    if (update.description !== undefined) setValues.description = update.description;
    if (update.capabilities !== undefined) setValues.capabilities = update.capabilities;
    if (update.tokenHash !== undefined) setValues.tokenHash = update.tokenHash;
    if (update.lastSeenAt !== undefined) {
      setValues.lastSeenAt = update.lastSeenAt ? new Date(update.lastSeenAt) : null;
    }
    if (update.revokedAt !== undefined) {
      setValues.revokedAt = update.revokedAt ? new Date(update.revokedAt) : null;
    }

    await this.db.update(schema.agents).set(setValues).where(eq(schema.agents.id, id));
  }

  private mapGrant(row: typeof schema.grants.$inferSelect): Grant {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      scope: row.scope,
      resource: row.resource,
      actions: row.actions as GrantAction[],
      issuedBy: row.issuedBy,
      expiresAt: row.expiresAt ? row.expiresAt.toISOString() : null,
      revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async getGrant(id: string): Promise<Grant | null> {
    const [row] = await this.db.select().from(schema.grants).where(eq(schema.grants.id, id));
    if (!row) return null;
    return this.mapGrant(row);
  }

  async listGrants(workspaceId: string, agentId?: string): Promise<Grant[]> {
    const conditions = [eq(schema.grants.workspaceId, workspaceId)];
    if (agentId) {
      conditions.push(eq(schema.grants.agentId, agentId));
    }
    const rows = await this.db
      .select()
      .from(schema.grants)
      .where(and(...conditions))
      .orderBy(desc(schema.grants.createdAt));

    return rows.map((r) => this.mapGrant(r));
  }

  async createGrant(grant: Grant): Promise<void> {
    await this.db.insert(schema.grants).values({
      id: grant.id,
      workspaceId: grant.workspaceId,
      agentId: grant.agentId,
      scope: grant.scope,
      resource: grant.resource,
      actions: grant.actions,
      issuedBy: grant.issuedBy,
      expiresAt: grant.expiresAt ? new Date(grant.expiresAt) : null,
      revokedAt: grant.revokedAt ? new Date(grant.revokedAt) : null,
      createdAt: new Date(grant.createdAt),
    });
  }

  async revokeGrant(id: string, revokedAt: string): Promise<void> {
    await this.db
      .update(schema.grants)
      .set({ revokedAt: new Date(revokedAt) })
      .where(eq(schema.grants.id, id));
  }

  // --- Tasks ---

  private mapTask(row: typeof schema.tasks.$inferSelect): TaskRecord {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      roomId: row.roomId,
      threadRootId: row.threadRootId ?? null,
      sourceMessageId: row.sourceMessageId,
      agentId: row.agentId,
      requestedBy: row.requestedBy,
      instruction: row.instruction,
      status: row.status,
      attempts: row.attempts,
      maxAttempts: row.maxAttempts,
      leaseTokenHash: row.leaseTokenHash ?? null,
      leaseExpiresAt: row.leaseExpiresAt ? row.leaseExpiresAt.toISOString() : null,
      progressMessage: row.progressMessage ?? null,
      progressPercent: row.progressPercent ?? null,
      outcome: (row.outcome as TaskOutcome | null) ?? null,
      lastError: row.lastError ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getTask(id: string): Promise<TaskRecord | null> {
    const [row] = await this.db.select().from(schema.tasks).where(eq(schema.tasks.id, id));
    if (!row) return null;
    return this.mapTask(row);
  }

  async getTaskBySourceMessage(
    sourceMessageId: string,
    agentId: string,
  ): Promise<TaskRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.tasks)
      .where(
        and(
          eq(schema.tasks.sourceMessageId, sourceMessageId),
          eq(schema.tasks.agentId, agentId),
        ),
      );
    if (!row) return null;
    return this.mapTask(row);
  }

  async listTasks(
    workspaceId: string,
    filters?: { agentId?: string; status?: string },
  ): Promise<TaskRecord[]> {
    const conditions = [eq(schema.tasks.workspaceId, workspaceId)];
    if (filters?.agentId) {
      conditions.push(eq(schema.tasks.agentId, filters.agentId));
    }
    if (filters?.status) {
      conditions.push(eq(schema.tasks.status, filters.status as TaskRecord['status']));
    }
    const rows = await this.db
      .select()
      .from(schema.tasks)
      .where(and(...conditions))
      .orderBy(schema.tasks.createdAt);

    return rows.map((r) => this.mapTask(r));
  }

  async createTask(task: TaskRecord): Promise<void> {
    await this.db.insert(schema.tasks).values({
      id: task.id,
      workspaceId: task.workspaceId,
      roomId: task.roomId,
      threadRootId: task.threadRootId ?? null,
      sourceMessageId: task.sourceMessageId,
      agentId: task.agentId,
      requestedBy: task.requestedBy,
      instruction: task.instruction,
      status: task.status,
      attempts: task.attempts,
      maxAttempts: task.maxAttempts,
      leaseTokenHash: task.leaseTokenHash ?? null,
      leaseExpiresAt: task.leaseExpiresAt ? new Date(task.leaseExpiresAt) : null,
      progressMessage: task.progressMessage ?? null,
      progressPercent: task.progressPercent ?? null,
      outcome: task.outcome ?? null,
      lastError: task.lastError ?? null,
      createdAt: new Date(task.createdAt),
      updatedAt: new Date(task.updatedAt),
    });
  }

  async updateTask(id: string, update: Partial<TaskRecord>): Promise<void> {
    const setValues: Partial<typeof schema.tasks.$inferInsert> = {};
    if (update.status !== undefined) setValues.status = update.status;
    if (update.attempts !== undefined) setValues.attempts = update.attempts;
    if (update.leaseTokenHash !== undefined) setValues.leaseTokenHash = update.leaseTokenHash;
    if (update.leaseExpiresAt !== undefined) {
      setValues.leaseExpiresAt = update.leaseExpiresAt ? new Date(update.leaseExpiresAt) : null;
    }
    if (update.progressMessage !== undefined) setValues.progressMessage = update.progressMessage;
    if (update.progressPercent !== undefined) setValues.progressPercent = update.progressPercent;
    if (update.outcome !== undefined) setValues.outcome = update.outcome;
    if (update.lastError !== undefined) setValues.lastError = update.lastError;
    if (update.updatedAt !== undefined) setValues.updatedAt = new Date(update.updatedAt);

    await this.db.update(schema.tasks).set(setValues).where(eq(schema.tasks.id, id));
  }

  // --- Audit Events ---

  async appendAuditEvent(event: AuditEvent): Promise<void> {
    await this.db.insert(schema.auditEvents).values({
      id: event.id,
      workspaceId: event.workspaceId,
      actorKind: event.actorKind,
      actorId: event.actorId,
      action: event.action,
      targetType: event.targetType,
      targetId: event.targetId,
      details: event.details,
      immutable: true,
      createdAt: new Date(event.createdAt),
    });
  }

  async listAuditEvents(
    workspaceId: string,
    limitOrOptions?: number | { limit?: number; action?: string; actorKind?: MemberKind },
  ): Promise<AuditEvent[]> {
    const opts = typeof limitOrOptions === 'number' ? { limit: limitOrOptions } : (limitOrOptions ?? {});
    const limit = opts.limit ?? 100;
    const conditions = [eq(schema.auditEvents.workspaceId, workspaceId)];
    if (opts.action) {
      conditions.push(eq(schema.auditEvents.action, opts.action));
    }
    if (opts.actorKind) {
      conditions.push(eq(schema.auditEvents.actorKind, opts.actorKind));
    }

    const rows = await this.db
      .select()
      .from(schema.auditEvents)
      .where(and(...conditions))
      .orderBy(desc(schema.auditEvents.createdAt))
      .limit(limit);

    return rows.reverse().map((row) => ({
      id: row.id,
      workspaceId: row.workspaceId,
      actorKind: row.actorKind,
      actorId: row.actorId,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      details: row.details as Record<string, unknown>,
      createdAt: row.createdAt.toISOString(),
    }));
  }


  // --- Git Repo Bindings ---

  private mapGitRepo(row: typeof schema.gitRepoBindings.$inferSelect): GitRepoBindingRecord {
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      name: row.name,
      remoteUrl: row.remoteUrl,
      provider: row.provider,
      defaultBranch: row.defaultBranch,
      authType: row.authType,
      tokenHash: row.tokenHash ?? undefined,
      createdBy: row.createdBy,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  async getGitRepoBinding(id: string): Promise<GitRepoBindingRecord | null> {
    const [row] = await this.db
      .select()
      .from(schema.gitRepoBindings)
      .where(eq(schema.gitRepoBindings.id, id));
    if (!row) return null;
    return this.mapGitRepo(row);
  }

  async listGitRepoBindings(workspaceId: string): Promise<GitRepoBindingRecord[]> {
    const rows = await this.db
      .select()
      .from(schema.gitRepoBindings)
      .where(eq(schema.gitRepoBindings.workspaceId, workspaceId))
      .orderBy(schema.gitRepoBindings.name);

    return rows.map((r) => this.mapGitRepo(r));
  }

  async createGitRepoBinding(binding: GitRepoBindingRecord): Promise<void> {
    await this.db.insert(schema.gitRepoBindings).values({
      id: binding.id,
      workspaceId: binding.workspaceId,
      name: binding.name,
      remoteUrl: binding.remoteUrl,
      provider: binding.provider,
      defaultBranch: binding.defaultBranch,
      authType: binding.authType,
      tokenHash: binding.tokenHash ?? null,
      createdBy: binding.createdBy,
      createdAt: new Date(binding.createdAt),
      updatedAt: new Date(binding.updatedAt),
    });
  }

  async deleteGitRepoBinding(id: string): Promise<void> {
    await this.db
      .delete(schema.gitRepoBindings)
      .where(eq(schema.gitRepoBindings.id, id));
  }

  // --- Attachments ---

  async getAttachment(id: string): Promise<Attachment | null> {
    const [row] = await this.db
      .select()
      .from(schema.attachments)
      .where(eq(schema.attachments.id, id));
    if (!row) return null;
    return {
      id: row.id,
      workspaceId: row.workspaceId,
      uploadedBy: row.uploadedBy,
      filename: row.filename,
      contentType: row.contentType,
      byteSize: row.byteSize,
      sha256: row.sha256,
      createdAt: row.createdAt.toISOString(),
    };
  }

  async createAttachment(attachment: Attachment): Promise<void> {
    await this.db.insert(schema.attachments).values({
      id: attachment.id,
      workspaceId: attachment.workspaceId,
      uploadedBy: attachment.uploadedBy,
      filename: attachment.filename,
      contentType: attachment.contentType,
      byteSize: attachment.byteSize,
      sha256: attachment.sha256,
      createdAt: new Date(attachment.createdAt),
    });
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
    await this.pool.end();
  }
}
