import type {
  Agent,
  Attachment,
  AuditEvent,
  AuditQuery,
  CreateWebhookSubscriptionInput,
  DocumentComment,
  DocumentProposal,
  DocumentRevision,
  DocumentSearchResult,
  DocumentSnapshot,
  DocumentSummary,
  Grant,
  Message,
  MessageSearchResult,
  RealtimeEvent,
  Room,
  RoomReadMarker,
  RoomUnreadSummary,
  SearchResults,
  SearchScope,
  Task,
  User,
  WebhookSubscription,
  Workspace,
} from '@didadi/protocol';

import { clearAllDrafts } from './drafts.js';

const GUEST_FLAG_KEY = 'didadi_guest_mode';

const GUEST_STATE_KEY_V1 = 'didadi_guest_state_v1';
const GUEST_STATE_KEY = 'didadi_guest_state_v2';

interface GuestDocRecord {
  summary: DocumentSummary;
  content: string;
  revisions: Array<DocumentRevision & { contentSnapshot?: string }>;
}

interface GuestState {
  user: User;
  workspaces: Workspace[];
  rooms: Room[];
  messages: Message[];
  documents: Record<string, GuestDocRecord>;
  proposals: DocumentProposal[];
  comments: DocumentComment[];
  agents: Agent[];
  grants: Grant[];
  tasks: Task[];
  readMarkers?: Record<string, string>;
  attachments?: Record<string, { attachment: Attachment; contentBase64: string }>;
  auditEvents?: AuditEvent[];
  webhooks?: WebhookSubscription[];
}


const listeners = new Set<(ev: RealtimeEvent) => void>();

export function isGuestMode(): boolean {
  return localStorage.getItem(GUEST_FLAG_KEY) === '1';
}

export function setGuestMode(enabled: boolean): void {
  if (enabled) {
    localStorage.setItem(GUEST_FLAG_KEY, '1');
    loadState(); // ensure seeded
  } else {
    localStorage.removeItem(GUEST_FLAG_KEY);
  }
}

export function resetGuestState(): void {
  localStorage.removeItem(GUEST_STATE_KEY);
  localStorage.removeItem(GUEST_STATE_KEY_V1);
  clearAllDrafts();
  loadState();
}

function fakeSha(seed: string): string {
  let h1 = 0xdeadbeef ^ seed.length;
  let h2 = 0x41c6ce57 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    const ch = seed.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return (hex(h1) + hex(h2) + hex(h1 ^ h2) + hex(h1 + h2) + hex(h2 * 31)).slice(0, 40);
}

function buildSeedState(): GuestState {
  const now = new Date().toISOString();
  const earlier = new Date(Date.now() - 1000 * 60 * 18).toISOString();
  const userId = '00000000-0000-4000-8000-000000000001';
  const wsId = '00000000-0000-4000-8000-000000000010';
  const roomId = '00000000-0000-4000-8000-000000000020';
  const agentId = '00000000-0000-4000-8000-000000000030';
  const doc1Id = '00000000-0000-4000-8000-000000000040';
  const doc2Id = '00000000-0000-4000-8000-000000000041';
  const proposalId = '00000000-0000-4000-8000-000000000050';
  const taskId = '00000000-0000-4000-8000-000000000060';
  const msg1Id = '00000000-0000-4000-8000-000000000070';

  const doc1Content = `# Didadi v1 Architecture

## Core Principles
- **Git is canonical** for Markdown documents and version history.
- **PostgreSQL** owns workspaces, rooms, comments, grants, tasks, and audit logs.
- **External Agents** connect outbound with least-privilege scoped grants.

## Review Workflow
Agents submit reviewable Proposals (unified diffs) instead of silently overwriting main.
`;

  const doc1Proposed = `# Didadi v1 Architecture

## Core Principles
- **Git is canonical** for Markdown documents and version history.
- **PostgreSQL** owns workspaces, rooms, comments, grants, tasks, and audit logs.
- **External Agents** connect outbound via \`@didadi/agent-sdk\` with least-privilege scoped grants.

## Review Workflow
Agents submit reviewable Proposals (unified diffs) instead of silently overwriting main.
Humans inspect the diff and explicitly Accept (with 3-way merge) or Reject.
`;

  const doc2Content = `# Document Comments RFC

Document comments and inline annotations live in Didadi's PostgreSQL database.
Each comment anchors to an immutable Git commit SHA and line range.
When anchored lines change in a later commit, open comments automatically transition to outdated.
`;

  const commit1 = fakeSha('doc1-v1');
  const blob1 = fakeSha(doc1Content);
  const commit2 = fakeSha('doc2-v1');
  const blob2 = fakeSha(doc2Content);

  return {
    user: {
      id: userId,
      email: 'guest@didadi.local',
      displayName: 'Guest Explorer',
      createdAt: earlier,
    },
    workspaces: [
      {
        id: wsId,
        name: 'Didadi HQ (Guest Preview)',
        slug: 'didadi-hq',
        createdAt: earlier,
      },
    ],
    rooms: [
      {
        id: roomId,
        workspaceId: wsId,
        name: 'general',
        kind: 'channel',
        topic: 'Workspace discussion, Agent tasks & Git receipts',
        createdAt: earlier,
      },
    ],
    messages: [
      {
        id: msg1Id,
        workspaceId: wsId,
        roomId,
        threadRootId: null,
        senderKind: 'human',
        senderId: userId,
        senderName: 'Guest Explorer',
        body: '@DocReviewer please clarify how external Agents connect and how Proposals are merged in docs/architecture.md',
        mentions: [agentId],
        metadata: null,
        createdAt: earlier,
      },
      {
        id: '00000000-0000-4000-8000-000000000071',
        workspaceId: wsId,
        roomId,
        threadRootId: null,
        senderKind: 'agent',
        senderId: agentId,
        senderName: 'DocReviewer',
        body: 'Submitted a Proposal on `docs/architecture.md` clarifying `@didadi/agent-sdk` and explicit human Accept/Reject review. Open the document to inspect the diff!',
        mentions: [],
        metadata: { taskId, proposalId },
        createdAt: now,
      },
    ],
    documents: {
      [doc1Id]: {
        summary: {
          id: doc1Id,
          workspaceId: wsId,
          roomId,
          path: 'docs/architecture.md',
          headCommit: commit1,
          headBlob: blob1,
          sourceMessageId: null,
          updatedAt: earlier,
        },
        content: doc1Content,
        revisions: [
          {
            commitSha: commit1,
            blobSha: blob1,
            path: 'docs/architecture.md',
            authorName: 'Guest Explorer',
            subject: 'Create docs/architecture.md',
            committedAt: earlier,
            contentSnapshot: doc1Content,
          },
        ],
      },
      [doc2Id]: {
        summary: {
          id: doc2Id,
          workspaceId: wsId,
          roomId,
          path: 'rfcs/comments.md',
          headCommit: commit2,
          headBlob: blob2,
          sourceMessageId: null,
          updatedAt: earlier,
        },
        content: doc2Content,
        revisions: [
          {
            commitSha: commit2,
            blobSha: blob2,
            path: 'rfcs/comments.md',
            authorName: 'Guest Explorer',
            subject: 'Create rfcs/comments.md',
            committedAt: earlier,
            contentSnapshot: doc2Content,
          },
        ],
      },
    },
    proposals: [
      {
        id: proposalId,
        workspaceId: wsId,
        documentId: doc1Id,
        documentPath: 'docs/architecture.md',
        authorKind: 'agent',
        authorId: agentId,
        authorName: 'DocReviewer',
        taskId,
        baseBlob: blob1,
        proposedContent: doc1Proposed,
        diff: [
          '--- a/docs/architecture.md',
          '+++ b/docs/architecture.md',
          '@@ -4,5 +4,6 @@',
          ' - **Git is canonical** for Markdown documents and version history.',
          ' - **PostgreSQL** owns workspaces, rooms, comments, grants, tasks, and audit logs.',
          '-- **External Agents** connect outbound with least-privilege scoped grants.',
          '+- **External Agents** connect outbound via `@didadi/agent-sdk` with least-privilege scoped grants.',
          ' ',
          ' ## Review Workflow',
          ' Agents submit reviewable Proposals (unified diffs) instead of silently overwriting main.',
          '+Humans inspect the diff and explicitly Accept (with 3-way merge) or Reject.',
        ].join('\n'),
        summary: 'Clarify @didadi/agent-sdk and human Proposal review flow',
        status: 'open',
        reviewedBy: null,
        mergedCommit: null,
        createdAt: now,
        updatedAt: now,
      },
    ],
    comments: [
      {
        id: '00000000-0000-4000-8000-000000000080',
        workspaceId: wsId,
        documentId: doc1Id,
        parentCommentId: null,
        proposalId: null,
        authorKind: 'human',
        authorId: userId,
        authorName: 'Guest Explorer',
        body: 'This Git-anchored comment lives in PostgreSQL—try editing line 4 and saving to watch it automatically mark outdated!',
        commitSha: commit1,
        blobSha: blob1,
        lineStart: 4,
        lineEnd: 4,
        quoteText: '- **Git is canonical** for Markdown documents and version history.',
        status: 'open',
        resolvedBy: null,
        createdAt: earlier,
        updatedAt: earlier,
      },
    ],
    agents: [
      {
        id: agentId,
        workspaceId: wsId,
        name: 'DocReviewer',
        description: 'Demo external Agent runtime in Guest Mode',
        capabilities: ['markdown.propose', 'document.comment', 'room.reply'],
        online: true,
        lastSeenAt: now,
        revokedAt: null,
        createdAt: earlier,
      },
    ],
    grants: [
      {
        id: '00000000-0000-4000-8000-000000000090',
        workspaceId: wsId,
        agentId,
        scope: 'document',
        resource: 'docs/',
        actions: ['read', 'propose'],
        issuedBy: userId,
        expiresAt: null,
        revokedAt: null,
        createdAt: earlier,
      },
    ],
    tasks: [
      {
        id: taskId,
        workspaceId: wsId,
        roomId,
        threadRootId: msg1Id,
        sourceMessageId: msg1Id,
        agentId,
        requestedBy: userId,
        instruction: '@DocReviewer please clarify how external Agents connect and how Proposals are merged in docs/architecture.md',
        status: 'completed',
        attempts: 1,
        maxAttempts: 5,
        progressMessage: 'Proposal submitted for human review',
        progressPercent: 100,
        outcome: {
          summary: 'Submitted proposal for docs/architecture.md',
          proposalId,
          documentId: doc1Id,
        },
        lastError: null,
        createdAt: earlier,
        updatedAt: now,
      },
    ],
    auditEvents: [
      {
        id: '00000000-0000-4000-8000-000000000080',
        workspaceId: wsId,
        actorKind: 'human',
        actorId: userId,
        action: 'workspace.created',
        targetType: 'workspace',
        targetId: wsId,
        details: { name: 'Acme Corp', slug: 'acme' },
        createdAt: earlier,
      },
      {
        id: '00000000-0000-4000-8000-000000000081',
        workspaceId: wsId,
        actorKind: 'human',
        actorId: userId,
        action: 'agent.registered',
        targetType: 'agent',
        targetId: agentId,
        details: { name: 'DocReviewer' },
        createdAt: earlier,
      },
      {
        id: '00000000-0000-4000-8000-000000000082',
        workspaceId: wsId,
        actorKind: 'human',
        actorId: userId,
        action: 'grant.created',
        targetType: 'grant',
        targetId: '00000000-0000-4000-8000-000000000090',
        details: { scope: 'document', resource: 'docs/', actions: ['read', 'propose'] },
        createdAt: earlier,
      },
      {
        id: '00000000-0000-4000-8000-000000000083',
        workspaceId: wsId,
        actorKind: 'agent',
        actorId: agentId,
        action: 'proposal.submitted',
        targetType: 'proposal',
        targetId: proposalId,
        details: { summary: 'Clarify @didadi/agent-sdk and human Proposal review flow' },
        createdAt: now,
      },
    ],
    webhooks: [
      {
        id: '00000000-0000-4000-8000-000000000095',
        workspaceId: wsId,
        url: 'https://webhook.site/didadi-demo',
        description: 'Outbound CI / Slack dispatch',
        events: ['message.created', 'proposal.accepted', 'document.saved'],
        hasSecret: true,
        active: true,
        createdBy: userId,
        createdAt: earlier,
        updatedAt: earlier,
      },
    ],
  };
}


function loadState(): GuestState {
  let raw = localStorage.getItem(GUEST_STATE_KEY);
  let migratedFromV1 = false;
  if (!raw) {
    const rawV1 = localStorage.getItem(GUEST_STATE_KEY_V1);
    if (rawV1) {
      raw = rawV1;
      migratedFromV1 = true;
    }
  }

  if (raw) {
    try {
      const state = JSON.parse(raw) as GuestState;
      // Ensure all revisions have accurate contentSnapshot
      const seed = buildSeedState();
      for (const [id, doc] of Object.entries(state.documents)) {
        if (!doc.revisions || !Array.isArray(doc.revisions)) {
          doc.revisions = [];
        }
        for (const rev of doc.revisions) {
          if (rev.contentSnapshot === undefined || rev.contentSnapshot === null) {
            const seedDoc = seed.documents[id];
            const seedRev = seedDoc?.revisions.find((r) => r.commitSha === rev.commitSha);
            if (seedRev?.contentSnapshot) {
              rev.contentSnapshot = seedRev.contentSnapshot;
            } else if (rev.commitSha === doc.summary.headCommit) {
              rev.contentSnapshot = doc.content;
            } else if (doc.summary.path === 'rfcs/comments.md' || rev.path === 'rfcs/comments.md') {
              rev.contentSnapshot = `# Document Comments RFC\n\nDocument comments and inline annotations live in Didadi's PostgreSQL database.\nEach comment anchors to an immutable Git commit SHA and line range.\nWhen anchored lines change in a later commit, open comments automatically transition to outdated.\n`;
            } else if (doc.summary.path.includes('architecture') || rev.path.includes('architecture')) {
              rev.contentSnapshot = `# Didadi v1 Architecture\n\n## Core Principles\n- **Git is canonical** for Markdown documents and version history.\n- **PostgreSQL** owns workspaces, rooms, comments, grants, tasks, and audit logs.\n- **External Agents** connect outbound with least-privilege scoped grants.\n\n## Review Workflow\nAgents submit reviewable Proposals (unified diffs) instead of silently overwriting main.\n`;
            } else {
              rev.contentSnapshot = doc.content;
            }
          }
        }
      }
      if (!state.auditEvents || !Array.isArray(state.auditEvents)) {
        state.auditEvents = seed.auditEvents || [];
      }
      if (!state.webhooks || !Array.isArray(state.webhooks)) {
        state.webhooks = seed.webhooks || [];
      }
      if (migratedFromV1) {
        saveState(state);
        try {
          localStorage.removeItem(GUEST_STATE_KEY_V1);
        } catch {
          // ignore
        }
      }
      return state;
    } catch {
      // fall through and re-seed
    }
  }
  const seed = buildSeedState();
  saveState(seed);
  return seed;
}

function saveState(state: GuestState): void {
  localStorage.setItem(GUEST_STATE_KEY, JSON.stringify(state));
}

function emit(ev: RealtimeEvent): void {
  for (const fn of listeners) fn(ev);
}

export interface DiffChunk {
  start: number;
  end: number;
  lines: string[];
}

export function computeDiffChunks(baseLines: string[], modLines: string[]): DiffChunk[] {
  const m = baseLines.length;
  const n = modLines.length;
  const dp: Int32Array[] = Array.from({ length: m + 1 }, () => new Int32Array(n + 1));
  for (let i = 0; i < m; i++) {
    for (let j = 0; j < n; j++) {
      dp[i + 1]![j + 1] = baseLines[i] === modLines[j] ? dp[i]![j]! + 1 : Math.max(dp[i + 1]![j]!, dp[i]![j + 1]!);
    }
  }
  const matches: Array<{ b: number; m: number }> = [];
  let i = m;
  let j = n;
  while (i > 0 && j > 0) {
    if (baseLines[i - 1] === modLines[j - 1]) {
      matches.push({ b: i - 1, m: j - 1 });
      i--;
      j--;
    } else if (dp[i - 1]![j]! >= dp[i]![j - 1]!) {
      i--;
    } else {
      j--;
    }
  }
  matches.reverse();
  const chunks: DiffChunk[] = [];
  let lastB = 0;
  let lastM = 0;
  for (const match of matches) {
    if (match.b > lastB || match.m > lastM) {
      chunks.push({ start: lastB, end: match.b, lines: modLines.slice(lastM, match.m) });
    }
    lastB = match.b + 1;
    lastM = match.m + 1;
  }
  if (lastB < m || lastM < n) {
    chunks.push({ start: lastB, end: m, lines: modLines.slice(lastM, n) });
  }
  return chunks;
}

export function threeWayLineMerge(
  base: string,
  current: string,
  incoming: string,
): { clean: boolean; content: string } {
  if (current === base) return { clean: true, content: incoming };
  if (incoming === base || incoming === current) return { clean: true, content: current };

  const baseLines = base.split('\n');
  const currentLines = current.split('\n');
  const incomingLines = incoming.split('\n');

  const curChunks = computeDiffChunks(baseLines, currentLines);
  const incChunks = computeDiffChunks(baseLines, incomingLines);

  interface TaggedChunk extends DiffChunk {
    origin: 'current' | 'incoming';
  }

  const edits: TaggedChunk[] = [];
  let clean = true;

  for (const c of curChunks) edits.push({ ...c, origin: 'current' });
  for (const c of incChunks) edits.push({ ...c, origin: 'incoming' });

  edits.sort((a, b) => a.start - b.start || a.end - b.end);

  interface EditGroup {
    start: number;
    end: number;
    items: TaggedChunk[];
  }

  const grouped: EditGroup[] = [];
  for (const edit of edits) {
    if (grouped.length === 0) {
      grouped.push({ start: edit.start, end: edit.end, items: [edit] });
    } else {
      const last = grouped[grouped.length - 1]!;
      const overlaps =
        Math.max(last.start, edit.start) < Math.min(last.end, edit.end) ||
        (last.start === last.end && edit.start === edit.end && last.start === edit.start) ||
        edit.start < last.end;
      if (overlaps) {
        last.start = Math.min(last.start, edit.start);
        last.end = Math.max(last.end, edit.end);
        last.items.push(edit);
      } else {
        grouped.push({ start: edit.start, end: edit.end, items: [edit] });
      }
    }
  }

  const outLines: string[] = [];
  let cursor = 0;

  for (const group of grouped) {
    if (group.start > cursor) {
      outLines.push(...baseLines.slice(cursor, group.start));
    }
    cursor = group.end;

    const curItems = group.items.filter((item) => item.origin === 'current');
    const incItems = group.items.filter((item) => item.origin === 'incoming');

    if (curItems.length > 0 && incItems.length === 0) {
      for (const item of curItems) outLines.push(...item.lines);
    } else if (incItems.length > 0 && curItems.length === 0) {
      for (const item of incItems) outLines.push(...item.lines);
    } else {
      const curText = curItems.map((item) => item.lines.join('\n')).join('\n');
      const incText = incItems.map((item) => item.lines.join('\n')).join('\n');
      if (curText === incText) {
        for (const item of curItems) outLines.push(...item.lines);
      } else {
        clean = false;
        outLines.push('<<<<<<< current');
        if (curText) outLines.push(curText);
        outLines.push('=======');
        if (incText) outLines.push(incText);
        outLines.push('>>>>>>> proposed');
      }
    }
  }

  if (cursor < baseLines.length) {
    outLines.push(...baseLines.slice(cursor));
  }

  return { clean, content: outLines.join('\n') };
}

export function subscribeGuestRealtime(onEvent: (ev: RealtimeEvent) => void): () => void {
  listeners.add(onEvent);
  return () => listeners.delete(onEvent);
}

export const guestApi = {
  me: async () => ({ user: loadState().user }),

  listWorkspaces: async () => ({ workspaces: loadState().workspaces }),

  createWorkspace: async (name: string, slug: string) => {
    const state = loadState();
    const now = new Date().toISOString();
    const workspace: Workspace = { id: crypto.randomUUID(), name, slug, createdAt: now };
    const defaultRoom: Room = {
      id: crypto.randomUUID(),
      workspaceId: workspace.id,
      name: 'general',
      kind: 'channel',
      topic: 'Workspace discussion',
      createdAt: now,
    };
    state.workspaces.push(workspace);
    state.rooms.push(defaultRoom);
    if (!state.auditEvents) {
      state.auditEvents = [];
    }
    state.auditEvents.unshift({
      id: crypto.randomUUID(),
      workspaceId: workspace.id,
      actorKind: 'human',
      actorId: state.user.id,
      action: 'workspace.created',
      targetType: 'workspace',
      targetId: workspace.id,
      details: { name, slug },
      createdAt: now,
    });
    saveState(state);
    return { workspace, defaultRoom };
  },

  listRooms: async (wsId: string) => ({
    rooms: loadState().rooms.filter((r) => r.workspaceId === wsId),
  }),

  createRoom: async (wsId: string, name: string) => {
    const state = loadState();
    const room: Room = {
      id: crypto.randomUUID(),
      workspaceId: wsId,
      name,
      kind: 'channel',
      topic: null,
      createdAt: new Date().toISOString(),
    };
    state.rooms.push(room);
    saveState(state);
    return { room };
  },

  listMessages: async (wsId: string, roomId: string, threadRootId?: string) => ({
    messages: loadState().messages.filter((m) => {
      if (m.workspaceId !== wsId || m.roomId !== roomId) return false;
      if (threadRootId) {
        return m.id === threadRootId || m.threadRootId === threadRootId;
      }
      return !m.threadRootId;
    }),
  }),

  sendMessage: async (
    wsId: string,
    roomId: string,
    body: string,
    mentions: string[] = [],
    options?: {
      threadRootId?: string | null;
      replyToMessageId?: string | null;
      attachments?: Attachment[];
    },
  ) => {
    const state = loadState();
    const now = new Date().toISOString();
    const message: Message = {
      id: crypto.randomUUID(),
      workspaceId: wsId,
      roomId,
      threadRootId: options?.threadRootId ?? null,
      replyToMessageId: options?.replyToMessageId ?? null,
      senderKind: 'human',
      senderId: state.user.id,
      senderName: state.user.displayName,
      body,
      mentions,
      metadata: options?.attachments && options.attachments.length > 0 ? { attachments: options.attachments } : null,
      createdAt: now,
    };
    state.messages.push(message);
    const createdTasks: Task[] = [];

    for (const agentId of mentions) {
      const agent = state.agents.find((a) => a.id === agentId && a.workspaceId === wsId);
      if (!agent) continue;
      const task: Task = {
        id: crypto.randomUUID(),
        workspaceId: wsId,
        roomId,
        threadRootId: message.id,
        sourceMessageId: message.id,
        agentId: agent.id,
        requestedBy: state.user.id,
        instruction: body,
        status: 'completed',
        attempts: 1,
        maxAttempts: 5,
        progressMessage: 'Simulated local guest response',
        progressPercent: 100,
        outcome: { summary: `Guest preview reply from ${agent.name}` },
        lastError: null,
        createdAt: now,
        updatedAt: now,
      };
      state.tasks.unshift(task);
      createdTasks.push(task);
      emit({ type: 'task.updated', workspaceId: wsId, task });

      const reply: Message = {
        id: crypto.randomUUID(),
        workspaceId: wsId,
        roomId,
        threadRootId: task.threadRootId ?? task.sourceMessageId,
        replyToMessageId: task.sourceMessageId,
        senderKind: 'agent',
        senderId: agent.id,
        senderName: agent.name,
        body: `[Guest Preview] Received: "${body}". Connect a self-hosted Didadi server to run real external Agent runtimes.`,
        mentions: [],
        metadata: { taskId: task.id },
        createdAt: new Date(Date.now() + 50).toISOString(),
      };
      state.messages.push(reply);
      emit({ type: 'message.created', workspaceId: wsId, message: reply });
    }

    saveState(state);
    emit({ type: 'message.created', workspaceId: wsId, message });
    return { message, createdTasks };
  },

  markRoomRead: async (
    wsId: string,
    roomId: string,
    messageId?: string,
  ): Promise<{ marker: RoomReadMarker }> => {
    const state = loadState();
    if (!state.readMarkers) state.readMarkers = {};
    const key = `${wsId}:${roomId}`;
    let targetMessageId = messageId ?? null;
    if (!targetMessageId) {
      const roomMsgs = state.messages
        .filter((m) => m.workspaceId === wsId && m.roomId === roomId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
      targetMessageId = roomMsgs[0]?.id ?? null;
    }
    if (targetMessageId) {
      state.readMarkers[key] = targetMessageId;
    }
    saveState(state);
    return {
      marker: {
        workspaceId: wsId,
        roomId,
        userId: state.user.id,
        lastReadMessageId: targetMessageId,
        unreadCount: 0,
        updatedAt: new Date().toISOString(),
      },
    };
  },

  getUnreadSummaries: async (wsId: string): Promise<{ unread: RoomUnreadSummary[] }> => {
    const state = loadState();
    const readMarkers = state.readMarkers ?? {};
    const rooms = state.rooms.filter((r) => r.workspaceId === wsId);
    const unread: RoomUnreadSummary[] = rooms.map((r) => {
      const key = `${wsId}:${r.id}`;
      const lastReadId = readMarkers[key];
      const roomMsgs = state.messages.filter((m) => m.workspaceId === wsId && m.roomId === r.id);
      let count = 0;
      if (!lastReadId) {
        count = roomMsgs.filter((m) => m.senderId !== state.user.id).length;
      } else {
        const readMsg = roomMsgs.find((m) => m.id === lastReadId);
        if (readMsg) {
          count = roomMsgs.filter(
            (m) => m.createdAt > readMsg.createdAt && m.senderId !== state.user.id,
          ).length;
        } else {
          count = roomMsgs.filter((m) => m.senderId !== state.user.id).length;
        }
      }
      return {
        roomId: r.id,
        unreadCount: count,
        lastReadMessageId: lastReadId ?? null,
      };
    });
    return { unread };
  },

  listDocuments: async (wsId: string) => ({
    documents: Object.values(loadState().documents)
      .map((d) => d.summary)
      .filter((d) => d.workspaceId === wsId)
      .sort((a, b) => a.path.localeCompare(b.path)),
  }),

  createDocument: async (
    wsId: string,
    path: string,
    content: string,
    roomId?: string,
    sourceMessageId?: string | null,
  ) => {
    const state = loadState();
    const trimmedPath = path.trim();
    const finalPath = trimmedPath.toLowerCase().endsWith('.md') ? trimmedPath : `${trimmedPath}.md`;
    if (!finalPath || finalPath.toLowerCase() === '.md' || finalPath.length > 240 || finalPath.startsWith('/') || finalPath.includes('..')) {
      throw new Error('Invalid document path: must be a relative path ending in .md (1..240 chars)');
    }
    const hasCollision = Object.values(state.documents).some(
      (d) => d.summary.workspaceId === wsId && d.summary.path.toLowerCase() === finalPath.toLowerCase(),
    );
    if (hasCollision) {
      throw new Error(`Document with path "${finalPath}" already exists in this workspace`);
    }
    const now = new Date().toISOString();
    const id = crypto.randomUUID();
    const commitSha = fakeSha(`${id}:${now}`);
    const blobSha = fakeSha(content);
    const summary: DocumentSummary = {
      id,
      workspaceId: wsId,
      roomId: roomId ?? null,
      path: finalPath,
      headCommit: commitSha,
      headBlob: blobSha,
      sourceMessageId: sourceMessageId ?? null,
      updatedAt: now,
    };
    state.documents[id] = {
      summary,
      content,
      revisions: [
        {
          commitSha,
          blobSha,
          path: summary.path,
          authorName: state.user.displayName,
          subject: `Create ${summary.path}`,
          committedAt: now,
          contentSnapshot: content,
        },
      ],
    };
    saveState(state);
    emit({ type: 'document.updated', workspaceId: wsId, document: summary });
    return { document: { ...summary, content } satisfies DocumentSnapshot };
  },

  createDocumentFromMessages: async (
    wsId: string,
    path: string,
    roomId: string,
    messageIds: string[],
  ) => {
    const state = loadState();
    const room = state.rooms.find((r) => r.id === roomId && r.workspaceId === wsId);
    if (!room) throw new Error('Room not found');

    const selectedMessages = state.messages
      .filter((m) => messageIds.includes(m.id) && m.roomId === roomId && m.workspaceId === wsId)
      .sort((a, b) => new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime());

    if (selectedMessages.length !== messageIds.length) {
      throw new Error('One or more selected messages were not found in this room');
    }

    const docTitle = path.replace(/\.md$/, '').split('/').pop() ?? path;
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

    const firstMsgId = selectedMessages[0]?.id ?? null;
    const result = await guestApi.createDocument(wsId, path, content, roomId, firstMsgId);

    const docEntry = {
      documentId: result.document.id,
      path: result.document.path,
      title: docTitle,
    };
    const updatedState = loadState();
    for (const msg of updatedState.messages) {
      if (messageIds.includes(msg.id)) {
        const existingDocs = msg.metadata?.materializedDocuments ?? [];
        const updatedDocs = existingDocs.some((d) => d.documentId === result.document.id)
          ? existingDocs
          : [...existingDocs, docEntry];
        msg.metadata = {
          ...msg.metadata,
          materializedDocument: docEntry,
          materializedDocuments: updatedDocs,
        };
        emit({ type: 'message.created', workspaceId: wsId, message: msg });
      }
    }
    saveState(updatedState);

    return result;
  },

  readDocument: async (wsId: string, docId: string, commit?: string) => {
    const rec = loadState().documents[docId];
    if (!rec || rec.summary.workspaceId !== wsId) throw new Error('Document not found in this workspace');
    if (commit) {
      const rev = rec.revisions.find((r) => r.commitSha === commit || r.commitSha.startsWith(commit));
      if (!rev) throw new Error(`Revision ${commit} not found`);
      const content =
        rev.contentSnapshot !== undefined && rev.contentSnapshot !== null
          ? rev.contentSnapshot
          : rec.content;
      return {
        document: {
          ...rec.summary,
          headCommit: rev.commitSha,
          headBlob: rev.blobSha,
          content,
        } satisfies DocumentSnapshot,
      };
    }
    return { document: { ...rec.summary, content: rec.content } satisfies DocumentSnapshot };
  },

  moveDocument: async (wsId: string, docId: string, newPath: string) => {
    const state = loadState();
    const rec = state.documents[docId];
    if (!rec || rec.summary.workspaceId !== wsId) throw new Error('Document not found in this workspace');
    const trimmedPath = newPath.trim();
    if (!trimmedPath || !trimmedPath.endsWith('.md') || trimmedPath.length > 240 || trimmedPath.startsWith('/') || trimmedPath.includes('..')) {
      throw new Error('Invalid document path: must be a relative path ending in .md (1..240 chars)');
    }
    const hasCollision = Object.values(state.documents).some(
      (d) => d.summary.workspaceId === wsId && d.summary.id !== docId && d.summary.path.toLowerCase() === trimmedPath.toLowerCase(),
    );
    if (hasCollision) {
      throw new Error(`Document with path "${trimmedPath}" already exists in this workspace`);
    }
    const now = new Date().toISOString();
    const oldPath = rec.summary.path;
    const commitSha = fakeSha(`${docId}:${trimmedPath}:${now}`);
    rec.summary = { ...rec.summary, path: trimmedPath, headCommit: commitSha, updatedAt: now };
    rec.revisions.unshift({
      commitSha,
      blobSha: rec.summary.headBlob,
      path: trimmedPath,
      authorName: state.user.displayName,
      subject: `Move ${oldPath} to ${trimmedPath}`,
      committedAt: now,
      contentSnapshot: rec.content,
    });

    // Update message backlinks referencing this document
    const newTitle = trimmedPath.replace(/\.md$/, '').split('/').pop() ?? trimmedPath;
    for (const msg of state.messages) {
      if (msg.workspaceId !== wsId) continue;
      if (msg.metadata?.materializedDocument && msg.metadata.materializedDocument.documentId === docId) {
        msg.metadata.materializedDocument = {
          ...msg.metadata.materializedDocument,
          path: trimmedPath,
          title: newTitle,
        };
      }
      if (msg.metadata?.materializedDocuments) {
        msg.metadata.materializedDocuments = msg.metadata.materializedDocuments.map((d) =>
          d.documentId === docId ? { ...d, path: trimmedPath, title: newTitle } : d,
        );
      }
    }

    saveState(state);
    emit({ type: 'document.updated', workspaceId: wsId, document: rec.summary });
    return { document: { ...rec.summary, content: rec.content } satisfies DocumentSnapshot };
  },

  saveDocument: async (
    wsId: string,
    docId: string,
    content: string,
    _baseBlob: string | null,
    roomId?: string,
    customSubject?: string,
  ) => {
    const state = loadState();
    const rec = state.documents[docId];
    if (!rec || rec.summary.workspaceId !== wsId) throw new Error('Document not found in this workspace');
    const now = new Date().toISOString();
    const commitSha = fakeSha(`${docId}:${content}:${now}`);
    const blobSha = fakeSha(content);
    rec.content = content;
    rec.summary = { ...rec.summary, headCommit: commitSha, headBlob: blobSha, updatedAt: now };
    rec.revisions.unshift({
      commitSha,
      blobSha,
      path: rec.summary.path,
      authorName: state.user.displayName,
      subject: customSubject ?? `Update ${rec.summary.path}`,
      committedAt: now,
      contentSnapshot: content,
    });
    if (rec.revisions.length > 50) {
      rec.revisions.length = 50;
    }

    // Reconcile outdated line-anchored comments
    for (const c of state.comments) {
      if (c.documentId === docId && c.status === 'open' && c.quoteText && !content.includes(c.quoteText)) {
        c.status = 'outdated';
        c.updatedAt = now;
        emit({ type: 'comment.updated', workspaceId: wsId, comment: c });
      }
    }

    const receiptRoomId = roomId ?? rec.summary.roomId;
    if (receiptRoomId) {
      const receiptMsg: Message = {
        id: crypto.randomUUID(),
        workspaceId: wsId,
        roomId: receiptRoomId,
        threadRootId: null,
        senderKind: 'human',
        senderId: state.user.id,
        senderName: state.user.displayName,
        body: `Saved \`${rec.summary.path}\` @ \`${commitSha.slice(0, 8)}\``,
        mentions: [],
        metadata: {
          documentReceipt: {
            documentId: rec.summary.id,
            path: rec.summary.path,
            commitSha,
            blobSha,
          },
        },
        createdAt: now,
      };
      state.messages.push(receiptMsg);
      emit({ type: 'message.created', workspaceId: wsId, message: receiptMsg });
    }

    saveState(state);
    emit({ type: 'document.updated', workspaceId: wsId, document: rec.summary });
    return { document: { ...rec.summary, content, merged: false } };
  },

  documentHistory: async (wsId: string, docId: string) => {
    const rec = loadState().documents[docId];
    if (!rec || rec.summary.workspaceId !== wsId) throw new Error('Document not found in this workspace');
    return {
      revisions: rec.revisions ?? [],
    };
  },

  listDocumentComments: async (wsId: string, docId: string) => {
    const rec = loadState().documents[docId];
    if (!rec || rec.summary.workspaceId !== wsId) throw new Error('Document not found in this workspace');
    return {
      comments: loadState().comments.filter((c) => c.documentId === docId && c.workspaceId === wsId),
    };
  },

  createDocumentComment: async (
    wsId: string,
    docId: string,
    body: string,
    options?: { lineStart?: number; lineEnd?: number },
  ) => {
    const state = loadState();
    const rec = state.documents[docId];
    if (!rec || rec.summary.workspaceId !== wsId) throw new Error('Document not found in this workspace');
    const lines = rec.content.split('\n');
    const totalLines = lines.length;
    const now = new Date().toISOString();
    if (options?.lineStart !== undefined && options?.lineStart !== null) {
      if (options.lineStart < 1 || options.lineStart > totalLines) {
        throw new Error(
          `Invalid line anchor ${options.lineStart}: document "${rec.summary.path}" has ${totalLines} line${totalLines === 1 ? '' : 's'} (valid range: 1–${totalLines})`,
        );
      }
    }
    if (options?.lineEnd !== undefined && options?.lineEnd !== null) {
      if (options.lineEnd < 1 || options.lineEnd > totalLines) {
        throw new Error(
          `Invalid line anchor end ${options.lineEnd}: document "${rec.summary.path}" has ${totalLines} line${totalLines === 1 ? '' : 's'} (valid range: 1–${totalLines})`,
        );
      }
    }
    let quoteText: string | null = null;
    if (options?.lineStart) {
      const extracted = lines[options.lineStart - 1]?.trim();
      if (extracted) quoteText = extracted;
    }
    const comment: DocumentComment = {
      id: crypto.randomUUID(),
      workspaceId: wsId,
      documentId: docId,
      parentCommentId: null,
      proposalId: null,
      authorKind: 'human',
      authorId: state.user.id,
      authorName: state.user.displayName,
      body,
      commitSha: rec.summary.headCommit,
      blobSha: rec.summary.headBlob,
      lineStart: options?.lineStart ?? null,
      lineEnd: options?.lineEnd ?? options?.lineStart ?? null,
      quoteText,
      status: 'open',
      resolvedBy: null,
      createdAt: now,
      updatedAt: now,
    };
    state.comments.push(comment);
    saveState(state);
    emit({ type: 'comment.created', workspaceId: wsId, comment });
    return { comment, createdTasks: [] as Task[] };
  },

  updateDocumentComment: async (wsId: string, _docId: string, commentId: string, status: 'open' | 'resolved') => {
    const state = loadState();
    const comment = state.comments.find((c) => c.id === commentId);
    if (!comment) throw new Error('Comment not found');
    comment.status = status;
    comment.resolvedBy = status === 'resolved' ? state.user.id : null;
    comment.updatedAt = new Date().toISOString();
    saveState(state);
    emit({ type: 'comment.updated', workspaceId: wsId, comment });
    return { comment };
  },

  listProposals: async (wsId: string, docId?: string) => ({
    proposals: loadState().proposals.filter(
      (p) => p.workspaceId === wsId && (!docId || p.documentId === docId),
    ),
  }),

  acceptProposal: async (wsId: string, proposalId: string) => {
    const state = loadState();
    const proposal = state.proposals.find((p) => p.id === proposalId);
    if (!proposal) throw new Error('Proposal not found');
    const rec = state.documents[proposal.documentId];
    if (!rec || rec.summary.workspaceId !== wsId) throw new Error('Document not found in this workspace');

    let contentToSave = proposal.proposedContent;
    let baseContent: string | null = null;

    if (proposal.baseBlob) {
      const baseRev = rec.revisions.find(
        (r) => r.blobSha === proposal.baseBlob || r.commitSha === proposal.baseBlob,
      );
      if (baseRev?.contentSnapshot) {
        baseContent = baseRev.contentSnapshot;
      }
    }

    if (!baseContent && rec.revisions.length > 0) {
      const oldestRev = rec.revisions[rec.revisions.length - 1];
      if (oldestRev?.contentSnapshot) {
        baseContent = oldestRev.contentSnapshot;
      }
    }

    if (baseContent && rec.content !== baseContent) {
      const merge = threeWayLineMerge(baseContent, rec.content, proposal.proposedContent);
      if (!merge.clean) {
        throw new Error('Overlapping edits detected. Review conflict markers and save again.');
      }
      contentToSave = merge.content;
    }

    const saved = await guestApi.saveDocument(
      wsId,
      proposal.documentId,
      contentToSave,
      proposal.baseBlob,
      undefined,
      `Accept proposal: ${proposal.summary}`,
    );
    const updatedState = loadState();
    const target = updatedState.proposals.find((p) => p.id === proposalId)!;
    const now = new Date().toISOString();
    target.status = 'accepted';
    target.reviewedBy = updatedState.user.id;
    target.mergedCommit = saved.document.headCommit;
    target.updatedAt = now;
    if (!updatedState.auditEvents) {
      updatedState.auditEvents = [];
    }
    updatedState.auditEvents.unshift({
      id: crypto.randomUUID(),
      workspaceId: wsId,
      actorKind: 'human',
      actorId: updatedState.user.id,
      action: 'proposal.accepted',
      targetType: 'proposal',
      targetId: proposalId,
      details: {
        documentId: proposal.documentId,
        commitSha: saved.document.headCommit,
        summary: proposal.summary,
      },
      createdAt: now,
    });
    saveState(updatedState);
    emit({ type: 'proposal.updated', workspaceId: wsId, proposal: target });
    return { proposal: target, document: saved.document };
  },

  rejectProposal: async (wsId: string, proposalId: string) => {
    const state = loadState();
    const proposal = state.proposals.find((p) => p.id === proposalId);
    if (!proposal) throw new Error('Proposal not found');
    const now = new Date().toISOString();
    proposal.status = 'rejected';
    proposal.reviewedBy = state.user.id;
    proposal.updatedAt = now;
    if (!state.auditEvents) {
      state.auditEvents = [];
    }
    state.auditEvents.unshift({
      id: crypto.randomUUID(),
      workspaceId: wsId,
      actorKind: 'human',
      actorId: state.user.id,
      action: 'proposal.rejected',
      targetType: 'proposal',
      targetId: proposalId,
      details: {
        documentId: proposal.documentId,
        summary: proposal.summary,
      },
      createdAt: now,
    });
    saveState(state);
    emit({ type: 'proposal.updated', workspaceId: wsId, proposal });
    return { proposal };
  },

  listAgents: async (wsId: string) => ({
    agents: loadState().agents.filter((a) => a.workspaceId === wsId),
  }),

  registerAgent: async (wsId: string, name: string, description: string, capabilities: string[]) => {
    const state = loadState();
    const now = new Date().toISOString();
    const agent: Agent = {
      id: crypto.randomUUID(),
      workspaceId: wsId,
      name,
      description,
      capabilities,
      online: true,
      lastSeenAt: now,
      revokedAt: null,
      createdAt: now,
    };
    state.agents.push(agent);
    saveState(state);
    return { agent, token: `dda_guest_preview_${agent.id.slice(0, 8)}` };
  },

  listGrants: async (wsId: string) => ({
    grants: loadState().grants.filter((g) => g.workspaceId === wsId),
  }),

  listTasks: async (wsId: string) => ({
    tasks: loadState().tasks.filter((t) => t.workspaceId === wsId),
  }),

  cancelTask: async (wsId: string, taskId: string) => {
    const state = loadState();
    const task = state.tasks.find((t) => t.id === taskId);
    if (!task) throw new Error('Task not found');
    task.status = 'cancelled';
    task.updatedAt = new Date().toISOString();
    saveState(state);
    emit({ type: 'task.updated', workspaceId: wsId, task });
    return { task };
  },

  search: async (
    wsId: string,
    query: string,
    scope: SearchScope = 'all',
    limit = 20,
  ): Promise<SearchResults> => {
    const state = loadState();
    const needle = query.trim().toLowerCase();
    const matchingMessages: MessageSearchResult[] = [];
    const matchingDocuments: DocumentSearchResult[] = [];

    if (needle.length === 0) {
      return {
        query,
        scope,
        total: 0,
        messages: [],
        documents: [],
      };
    }

    if (scope === 'all' || scope === 'messages') {
      const msgs = state.messages
        .filter((m) => m.workspaceId === wsId && m.body.toLowerCase().includes(needle))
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
          threadRootId: m.threadRootId ?? null,
          senderName: m.senderName,
          body: m.body,
          snippet: snippet || body.slice(0, 80),
          createdAt: m.createdAt,
        });
        if (matchingMessages.length >= limit) break;
      }
    }

    if (scope === 'all' || scope === 'documents') {
      const docs = Object.values(state.documents)
        .filter((d) => d.summary.workspaceId === wsId)
        .sort((a, b) => a.summary.path.localeCompare(b.summary.path));

      for (const doc of docs) {
        const content = doc.content;
        const lowerContent = content.toLowerCase();
        const lowerPath = doc.summary.path.toLowerCase();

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
            documentId: doc.summary.id,
            path: doc.summary.path,
            commitSha: doc.summary.headCommit,
            lineNumber: matchedLineNumber,
            snippet: matchedSnippet || content.slice(0, 100),
            updatedAt: doc.summary.updatedAt,
          });
        } else if (lowerPath.includes(needle)) {
          matchingDocuments.push({
            type: 'document',
            documentId: doc.summary.id,
            path: doc.summary.path,
            commitSha: doc.summary.headCommit,
            lineNumber: null,
            snippet: doc.summary.path,
            updatedAt: doc.summary.updatedAt,
          });
        }

        if (matchingDocuments.length >= limit) break;
      }
    }

    return {
      query,
      scope,
      total: matchingMessages.length + matchingDocuments.length,
      messages: matchingMessages,
      documents: matchingDocuments,
    };
  },

  uploadAttachment: async (wsId: string, filename: string, contentType: string, contentBase64: string) => {
    const state = loadState();
    const binary = atob(contentBase64);
    const byteSize = binary.length;
    if (byteSize > 5 * 1024 * 1024) {
      throw new Error('Attachment exceeds maximum allowed size of 5 MiB');
    }
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const sha256 = fakeSha(`${filename}:${byteSize}:${contentBase64.slice(0, 32)}`).repeat(2).slice(0, 64);
    const attachment: Attachment = {
      id,
      workspaceId: wsId,
      uploadedBy: state.user.id,
      filename: filename.trim() || 'attachment.bin',
      contentType: contentType.trim() || 'application/octet-stream',
      byteSize,
      sha256,
      createdAt: now,
    };
    if (!state.attachments) {
      state.attachments = {};
    }
    state.attachments[id] = { attachment, contentBase64 };
    saveState(state);
    return { attachment };
  },

  getAttachment: async (_wsId: string, attachmentId: string) => {
    const state = loadState();
    const rec = state.attachments?.[attachmentId];
    if (!rec) throw new Error('Attachment not found');
    return rec;
  },

  listAuditEvents: async (wsId: string, query?: Partial<AuditQuery>) => {
    const state = loadState();
    const events = (state.auditEvents || []).filter((e) => {
      if (e.workspaceId !== wsId) return false;
      if (query?.action && e.action !== query.action) return false;
      if (query?.actorKind && e.actorKind !== query.actorKind) return false;
      return true;
    });
    const limit = query?.limit ?? 50;
    return { events: events.slice(-limit) };
  },

  listWebhooks: async (wsId: string) => ({
    webhooks: (loadState().webhooks || []).filter((w) => w.workspaceId === wsId),
  }),

  createWebhook: async (wsId: string, input: CreateWebhookSubscriptionInput) => {
    const state = loadState();
    if (!state.webhooks) state.webhooks = [];
    const now = new Date().toISOString();
    const webhook: WebhookSubscription = {
      id: crypto.randomUUID(),
      workspaceId: wsId,
      url: input.url,
      description: input.description ?? null,
      events: input.events,
      hasSecret: Boolean(input.secret),
      active: true,
      createdBy: state.user.id,
      createdAt: now,
      updatedAt: now,
    };
    state.webhooks.unshift(webhook);
    saveState(state);
    return { webhook };
  },

  deleteWebhook: async (wsId: string, webhookId: string) => {
    const state = loadState();
    if (!state.webhooks) state.webhooks = [];
    const idx = state.webhooks.findIndex((w) => w.id === webhookId && w.workspaceId === wsId);
    if (idx === -1) throw new Error('Webhook subscription not found');
    state.webhooks.splice(idx, 1);
    saveState(state);
    return { ok: true as const };
  },

  testWebhook: async (
    wsId: string,
    webhookId: string,
  ): Promise<{ ok: boolean; status: number; error?: string }> => {
    const state = loadState();
    const webhook = (state.webhooks || []).find((w) => w.id === webhookId && w.workspaceId === wsId);
    if (!webhook) throw new Error('Webhook subscription not found');
    return { ok: true, status: 200 };
  },
};

