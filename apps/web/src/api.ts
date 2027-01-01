import type {
  Agent,
  Attachment,
  AuditEvent,
  AuditQuery,
  CreateWebhookSubscriptionInput,
  DocumentComment,
  DocumentProposal,
  DocumentRevision,
  DocumentSnapshot,
  DocumentSummary,
  Grant,
  Message,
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
import {
  guestApi,
  isGuestMode,
  resetGuestState,
  setGuestMode,
  subscribeGuestRealtime,
} from './guest-mode.js';

export { isGuestMode, resetGuestState, setGuestMode };

const TOKEN_KEY = 'didadi_session_token';

export function getStoredToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setStoredToken(token: string | null): void {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;
  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function req<T>(
  path: string,
  options: { method?: string; body?: unknown; token?: string | null } = {},
): Promise<T> {
  const token = options.token !== undefined ? options.token : getStoredToken();
  const res = await fetch(path, {
    method: options.method ?? 'GET',
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      res.status,
      typeof data.code === 'string' ? data.code : 'HTTP_ERROR',
      typeof data.message === 'string' ? data.message : `Request failed (${res.status})`,
      typeof data.details === 'object' && data.details !== null
        ? (data.details as Record<string, unknown>)
        : undefined,
    );
  }
  return data as T;
}

export const api = {
  register: (email: string, displayName: string, password: string) =>
    req<{ user: User; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email, displayName, password },
      token: null,
    }),

  login: (email: string, password: string) =>
    req<{ user: User; token: string }>('/api/v1/auth/login', {
      method: 'POST',
      body: { email, password },
      token: null,
    }),

  logout: async () => {
    if (isGuestMode()) {
      setGuestMode(false);
      return { ok: true as const };
    }
    return req<{ ok: true }>('/api/v1/auth/logout', { method: 'POST', body: {} });
  },

  me: () => (isGuestMode() ? guestApi.me() : req<{ user: User }>('/api/v1/auth/me')),

  listWorkspaces: () =>
    isGuestMode()
      ? guestApi.listWorkspaces()
      : req<{ workspaces: Workspace[] }>('/api/v1/workspaces'),

  createWorkspace: (name: string, slug: string) =>
    isGuestMode()
      ? guestApi.createWorkspace(name, slug)
      : req<{ workspace: Workspace; defaultRoom: Room }>('/api/v1/workspaces', {
          method: 'POST',
          body: { name, slug },
        }),

  listRooms: (wsId: string) =>
    isGuestMode()
      ? guestApi.listRooms(wsId)
      : req<{ rooms: Room[] }>(`/api/v1/workspaces/${wsId}/rooms`),

  createRoom: (wsId: string, name: string) =>
    isGuestMode()
      ? guestApi.createRoom(wsId, name)
      : req<{ room: Room }>(`/api/v1/workspaces/${wsId}/rooms`, {
          method: 'POST',
          body: { name, kind: 'channel' },
        }),

  listMessages: (wsId: string, roomId: string, threadRootId?: string) =>
    isGuestMode()
      ? guestApi.listMessages(wsId, roomId, threadRootId)
      : req<{ messages: Message[] }>(
          `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages${
            threadRootId ? `?threadRootId=${encodeURIComponent(threadRootId)}` : ''
          }`,
        ),

  sendMessage: (
    wsId: string,
    roomId: string,
    body: string,
    mentions: string[] = [],
    options?: {
      threadRootId?: string | null;
      replyToMessageId?: string | null;
      attachments?: Attachment[];
    },
  ) =>
    isGuestMode()
      ? guestApi.sendMessage(wsId, roomId, body, mentions, options)
      : req<{ message: Message; createdTasks: Task[] }>(
          `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
          {
            method: 'POST',
            body: {
              body,
              mentions,
              ...(options?.threadRootId ? { threadRootId: options.threadRootId } : {}),
              ...(options?.replyToMessageId ? { replyToMessageId: options.replyToMessageId } : {}),
              ...(options?.attachments ? { attachments: options.attachments } : {}),
            },
          },
        ),

  uploadAttachment: (
    wsId: string,
    filename: string,
    contentType: string,
    contentBase64: string,
  ) =>
    isGuestMode()
      ? guestApi.uploadAttachment(wsId, filename, contentType, contentBase64)
      : req<{ attachment: Attachment }>(`/api/v1/workspaces/${wsId}/attachments`, {
          method: 'POST',
          body: { filename, contentType, contentBase64 },
        }),

  getAttachment: (wsId: string, attachmentId: string) =>
    isGuestMode()
      ? guestApi.getAttachment(wsId, attachmentId)
      : req<Blob>(`/api/v1/workspaces/${wsId}/attachments/${attachmentId}`),

  markRoomRead: (wsId: string, roomId: string, messageId?: string) =>
    isGuestMode()
      ? guestApi.markRoomRead(wsId, roomId, messageId)
      : req<{ marker: RoomReadMarker }>(`/api/v1/workspaces/${wsId}/rooms/${roomId}/read`, {
          method: 'POST',
          body: messageId ? { messageId } : {},
        }),

  getUnreadSummaries: (wsId: string) =>
    isGuestMode()
      ? guestApi.getUnreadSummaries(wsId)
      : req<{ unread: RoomUnreadSummary[] }>(`/api/v1/workspaces/${wsId}/unread`),

  listDocuments: (wsId: string) =>
    isGuestMode()
      ? guestApi.listDocuments(wsId)
      : req<{ documents: DocumentSummary[] }>(`/api/v1/workspaces/${wsId}/documents`),

  createDocument: (wsId: string, path: string, content: string, roomId?: string) =>
    isGuestMode()
      ? guestApi.createDocument(wsId, path, content, roomId)
      : req<{ document: DocumentSnapshot }>(`/api/v1/workspaces/${wsId}/documents`, {
          method: 'POST',
          body: { path, content, roomId: roomId ?? null, operationId: crypto.randomUUID() },
        }),

  createDocumentFromMessages: (
    wsId: string,
    path: string,
    roomId: string,
    messageIds: string[],
  ) =>
    isGuestMode()
      ? guestApi.createDocumentFromMessages(wsId, path, roomId, messageIds)
      : req<{ document: DocumentSnapshot }>(
          `/api/v1/workspaces/${wsId}/documents/from-messages`,
          {
            method: 'POST',
            body: { path, roomId, messageIds, operationId: crypto.randomUUID() },
          },
        ),

  readDocument: (wsId: string, docId: string, commit?: string) =>
    isGuestMode()
      ? guestApi.readDocument(wsId, docId, commit)
      : req<{ document: DocumentSnapshot }>(
          `/api/v1/workspaces/${wsId}/documents/${docId}${commit ? `?commit=${encodeURIComponent(commit)}` : ''}`,
        ),

  moveDocument: (wsId: string, docId: string, newPath: string, baseBlob?: string) =>
    isGuestMode()
      ? guestApi.moveDocument(wsId, docId, newPath)
      : req<{ document: DocumentSummary }>(
          `/api/v1/workspaces/${wsId}/documents/${docId}/move`,
          {
            method: 'POST',
            body: { newPath, baseBlob, operationId: crypto.randomUUID() },
          },
        ),

  saveDocument: (
    wsId: string,
    docId: string,
    content: string,
    baseBlob: string | null,
    roomId?: string,
  ) =>
    isGuestMode()
      ? guestApi.saveDocument(wsId, docId, content, baseBlob, roomId)
      : req<{ document: DocumentSnapshot & { merged: boolean } }>(
          `/api/v1/workspaces/${wsId}/documents/${docId}`,
          {
            method: 'PUT',
            body: { content, baseBlob, roomId: roomId ?? null, operationId: crypto.randomUUID() },
          },
        ),

  documentHistory: (wsId: string, docId: string) =>
    isGuestMode()
      ? guestApi.documentHistory(wsId, docId)
      : req<{ revisions: DocumentRevision[] }>(
          `/api/v1/workspaces/${wsId}/documents/${docId}/history`,
        ),

  listDocumentComments: (wsId: string, docId: string) =>
    isGuestMode()
      ? guestApi.listDocumentComments(wsId, docId)
      : req<{ comments: DocumentComment[] }>(
          `/api/v1/workspaces/${wsId}/documents/${docId}/comments`,
        ),

  createDocumentComment: (
    wsId: string,
    docId: string,
    body: string,
    options?: { lineStart?: number; lineEnd?: number; mentions?: string[] },
  ) =>
    isGuestMode()
      ? guestApi.createDocumentComment(wsId, docId, body, options)
      : req<{ comment: DocumentComment; createdTasks: Task[] }>(
          `/api/v1/workspaces/${wsId}/documents/${docId}/comments`,
          {
            method: 'POST',
            body: {
              body,
              lineStart: options?.lineStart ?? null,
              lineEnd: options?.lineEnd ?? null,
              mentions: options?.mentions ?? [],
            },
          },
        ),

  updateDocumentComment: (
    wsId: string,
    docId: string,
    commentId: string,
    status: 'open' | 'resolved',
  ) =>
    isGuestMode()
      ? guestApi.updateDocumentComment(wsId, docId, commentId, status)
      : req<{ comment: DocumentComment }>(
          `/api/v1/workspaces/${wsId}/documents/${docId}/comments/${commentId}`,
          { method: 'PATCH', body: { status } },
        ),

  listProposals: (wsId: string, docId?: string) =>
    isGuestMode()
      ? guestApi.listProposals(wsId, docId)
      : req<{ proposals: DocumentProposal[] }>(
          `/api/v1/workspaces/${wsId}/proposals${docId ? `?documentId=${encodeURIComponent(docId)}` : ''}`,
        ),

  acceptProposal: (wsId: string, proposalId: string) =>
    isGuestMode()
      ? guestApi.acceptProposal(wsId, proposalId)
      : req<{ proposal: DocumentProposal; document: DocumentSnapshot }>(
          `/api/v1/workspaces/${wsId}/proposals/${proposalId}/accept`,
          { method: 'POST', body: {} },
        ),

  rejectProposal: (wsId: string, proposalId: string) =>
    isGuestMode()
      ? guestApi.rejectProposal(wsId, proposalId)
      : req<{ proposal: DocumentProposal }>(
          `/api/v1/workspaces/${wsId}/proposals/${proposalId}/reject`,
          { method: 'POST', body: {} },
        ),

  listAgents: (wsId: string) =>
    isGuestMode()
      ? guestApi.listAgents(wsId)
      : req<{ agents: Agent[] }>(`/api/v1/workspaces/${wsId}/agents`),

  registerAgent: (wsId: string, name: string, description: string, capabilities: string[]) =>
    isGuestMode()
      ? guestApi.registerAgent(wsId, name, description, capabilities)
      : req<{ agent: Agent; token: string }>(`/api/v1/workspaces/${wsId}/agents`, {
          method: 'POST',
          body: { name, description, capabilities },
        }),

  listGrants: (wsId: string) =>
    isGuestMode()
      ? guestApi.listGrants(wsId)
      : req<{ grants: Grant[] }>(`/api/v1/workspaces/${wsId}/grants`),

  listTasks: (wsId: string) =>
    isGuestMode()
      ? guestApi.listTasks(wsId)
      : req<{ tasks: Task[] }>(`/api/v1/workspaces/${wsId}/tasks`),

  cancelTask: (wsId: string, taskId: string) =>
    isGuestMode()
      ? guestApi.cancelTask(wsId, taskId)
      : req<{ task: Task }>(`/api/v1/workspaces/${wsId}/tasks/${taskId}/cancel`, {
          method: 'POST',
          body: {},
        }),

  search: (wsId: string, q: string, scope: SearchScope = 'all', limit = 20) =>
    isGuestMode()
      ? guestApi.search(wsId, q, scope, limit)
      : req<SearchResults>(
          `/api/v1/workspaces/${wsId}/search?q=${encodeURIComponent(q)}&scope=${encodeURIComponent(scope)}&limit=${limit}`,
        ),

  listAuditEvents: (wsId: string, query?: Partial<AuditQuery>) => {
    if (isGuestMode()) {
      return guestApi.listAuditEvents(wsId, query);
    }
    const params = new URLSearchParams();
    if (query?.action) params.set('action', query.action);
    if (query?.actorKind) params.set('actorKind', query.actorKind);
    if (query?.limit) params.set('limit', String(query.limit));
    const qs = params.toString() ? `?${params.toString()}` : '';
    return req<{ events: AuditEvent[] }>(`/api/v1/workspaces/${wsId}/audit${qs}`);
  },

  listWebhooks: (wsId: string) =>
    isGuestMode()
      ? guestApi.listWebhooks(wsId)
      : req<{ webhooks: WebhookSubscription[] }>(`/api/v1/workspaces/${wsId}/webhooks`),

  createWebhook: (wsId: string, input: CreateWebhookSubscriptionInput) =>
    isGuestMode()
      ? guestApi.createWebhook(wsId, input)
      : req<{ webhook: WebhookSubscription }>(`/api/v1/workspaces/${wsId}/webhooks`, {
          method: 'POST',
          body: input,
        }),

  deleteWebhook: (wsId: string, webhookId: string) =>
    isGuestMode()
      ? guestApi.deleteWebhook(wsId, webhookId)
      : req<{ ok: true }>(`/api/v1/workspaces/${wsId}/webhooks/${webhookId}`, {
          method: 'DELETE',
        }),

  testWebhook: (wsId: string, webhookId: string) =>
    isGuestMode()
      ? guestApi.testWebhook(wsId, webhookId)
      : req<{ ok: boolean; status: number; error?: string }>(
          `/api/v1/workspaces/${wsId}/webhooks/${webhookId}/test`,
          { method: 'POST', body: {} },
        ),
};


export function connectRealtime(
  workspaceId: string,
  onEvent: (event: RealtimeEvent) => void,
): () => void {
  if (isGuestMode()) {
    return subscribeGuestRealtime(onEvent);
  }
  const token = getStoredToken();
  if (!token) return () => {};
  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const ws = new WebSocket(
    `${proto}//${location.host}/ws?workspaceId=${encodeURIComponent(workspaceId)}&token=${encodeURIComponent(token)}`,
  );
  ws.onmessage = (ev) => {
    try {
      const parsed = JSON.parse(String(ev.data)) as RealtimeEvent;
      onEvent(parsed);
    } catch {
      // ignore malformed frames
    }
  };
  return () => ws.close();
}
