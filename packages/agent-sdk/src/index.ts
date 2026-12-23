import type {
  Agent,
  AgentRepoFile,
  ClaimedTask,
  CompleteTaskInput,
  CreateDocumentCommentInput,
  CreateProposalInput,
  DocumentComment,
  DocumentProposal,
  DocumentSnapshot,
  FailTaskInput,
  GitRepoBinding,
  Message,
  ReportTaskProgressInput,
  Room,
  SendMessageInput,
  Task,
} from '@didadi/protocol';

export interface DidadiAgentClientOptions {
  baseUrl: string;
  token: string;
  fetchImpl?: typeof fetch;
}

export class DidadiAgentError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = 'DidadiAgentError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Official TypeScript SDK for external Didadi Agent runtimes.
 * Communicates strictly outbound via Bearer Agent token; never requires inbound ports.
 */
export class DidadiAgentClient {
  private readonly baseUrl: string;
  private readonly token: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: DidadiAgentClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  async whoami(): Promise<Agent> {
    return this.request<Agent>('GET', '/api/v1/agent/me');
  }

  async heartbeat(): Promise<{ ok: true; lastSeenAt: string }> {
    return this.request('POST', '/api/v1/agent/heartbeat', {});
  }

  async claimTask(): Promise<ClaimedTask | null> {
    const res = await this.request<{ claimed: ClaimedTask | null }>('POST', '/api/v1/agent/tasks/claim', {});
    return res.claimed;
  }

  async reportProgress(taskId: string, input: ReportTaskProgressInput): Promise<Task> {
    return this.request<Task>('POST', `/api/v1/agent/tasks/${encodeURIComponent(taskId)}/progress`, input);
  }

  async completeTask(taskId: string, input: CompleteTaskInput): Promise<Task> {
    return this.request<Task>('POST', `/api/v1/agent/tasks/${encodeURIComponent(taskId)}/complete`, input);
  }

  async failTask(taskId: string, input: FailTaskInput): Promise<Task> {
    return this.request<Task>('POST', `/api/v1/agent/tasks/${encodeURIComponent(taskId)}/fail`, input);
  }

  async readDocument(documentId: string): Promise<DocumentSnapshot> {
    return this.request<DocumentSnapshot>('GET', `/api/v1/agent/documents/${encodeURIComponent(documentId)}`);
  }

  async submitProposal(input: CreateProposalInput): Promise<DocumentProposal> {
    return this.request<DocumentProposal>('POST', '/api/v1/agent/proposals', input);
  }

  async commentOnDocument(
    documentId: string,
    input: Omit<CreateDocumentCommentInput, 'mentions'>,
  ): Promise<DocumentComment> {
    return this.request<DocumentComment>(
      'POST',
      `/api/v1/agent/documents/${encodeURIComponent(documentId)}/comments`,
      input,
    );
  }

  async listRepos(): Promise<GitRepoBinding[]> {
    const res = await this.request<{ repos: GitRepoBinding[] }>('GET', '/api/v1/agent/repos');
    return res.repos;
  }

  async getRepo(repoId: string): Promise<GitRepoBinding> {
    const res = await this.request<{ repo: GitRepoBinding }>(
      'GET',
      `/api/v1/agent/repos/${encodeURIComponent(repoId)}`,
    );
    return res.repo;
  }

  async readRepoFile(
    repoId: string,
    path: string,
    commitSha?: string,
  ): Promise<AgentRepoFile> {
    const params = new URLSearchParams({ path });
    if (commitSha) params.set('commit', commitSha);
    return this.request<AgentRepoFile>(
      'GET',
      `/api/v1/agent/repos/${encodeURIComponent(repoId)}/file?${params.toString()}`,
    );
  }

  async listRooms(): Promise<Room[]> {
    const res = await this.request<{ rooms: Room[] }>('GET', '/api/v1/agent/rooms');
    return res.rooms;
  }

  async readRoomMessages(roomId: string, limit?: number): Promise<Message[]> {
    const query = limit !== undefined ? `?limit=${limit}` : '';
    const res = await this.request<{ messages: Message[] }>(
      'GET',
      `/api/v1/agent/rooms/${encodeURIComponent(roomId)}/messages${query}`,
    );
    return res.messages;
  }

  async postMessage(
    roomId: string,
    input: {
      body: string;
      mentions?: string[];
      replyToMessageId?: string | null;
      threadRootId?: string | null;
      idempotencyKey?: string;
    },
  ): Promise<Message> {
    const res = await this.request<{ message: Message }>(
      'POST',
      `/api/v1/agent/rooms/${encodeURIComponent(roomId)}/messages`,
      {
        ...input,
        mentions: input.mentions ?? [],
      },
    );
    return res.message;
  }

  async listTasks(status?: string): Promise<Task[]> {
    const query = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await this.request<{ tasks: Task[] }>('GET', `/api/v1/agent/tasks${query}`);
    return res.tasks;
  }

  /**
   * Runs a resilient outbound polling + heartbeat loop for an external Agent runtime.
   * Returns a stop function for graceful shutdown.
   */
  startLoop(
    handler: (claimed: ClaimedTask, client: DidadiAgentClient) => Promise<void>,
    options?: { pollIntervalMs?: number; heartbeatIntervalMs?: number; onError?: (err: unknown) => void },
  ): () => void {
    const pollMs = options?.pollIntervalMs ?? 1500;
    const hbMs = options?.heartbeatIntervalMs ?? 15_000;
    let stopped = false;

    const hbTimer = setInterval(() => {
      if (!stopped) {
        void this.heartbeat().catch((err) => options?.onError?.(err));
      }
    }, hbMs);

    const poll = async () => {
      await this.heartbeat().catch((err) => options?.onError?.(err));
      while (!stopped) {
        try {
          const claimed = await this.claimTask();
          if (claimed) {
            await handler(claimed, this);
            continue;
          }
        } catch (err) {
          options?.onError?.(err);
        }
        await new Promise((r) => setTimeout(r, pollMs));
      }
    };

    void poll();

    return () => {
      stopped = true;
      clearInterval(hbTimer);
    };
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: {
        authorization: `Bearer ${this.token}`,
        ...(body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });

    const text = await res.text();
    const json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    if (!res.ok) {
      throw new DidadiAgentError(
        res.status,
        typeof json.code === 'string' ? json.code : 'HTTP_ERROR',
        typeof json.message === 'string' ? json.message : `Request failed (${res.status})`,
      );
    }
    return json as T;
  }
}
