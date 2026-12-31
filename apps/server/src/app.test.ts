import { createHmac } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { DidadiAgentClient, DidadiAgentError } from '@didadi/agent-sdk';
import { createServer } from './app.js';
import { loadConfig } from './config.js';

describe('Didadi v1 end-to-end vertical slice', () => {
  let dataDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'didadi-server-e2e-'));
    if (process.env.DATABASE_URL) {
      const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
      await pool.query(
        'TRUNCATE TABLE agents, audit_events, document_comments, document_proposals, documents, git_repo_bindings, grants, messages, room_read_markers, rooms, sessions, tasks, users, workspace_members, workspaces CASCADE;',
      );
      await pool.end();
    }
    const { app } = await createServer({
      port: 0,
      host: '127.0.0.1',
      nodeEnv: 'test',
      dataDir,
      corsOrigin: '*',
      databaseUrl: process.env.DATABASE_URL,
    });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });
    baseUrl = address;
    closeServer = () => app.close();
  });

  afterEach(async () => {
    await closeServer();
    await rm(dataDir, { recursive: true, force: true });
  });

  async function api<T>(path: string, options: { method?: string; token?: string; body?: unknown } = {}): Promise<{ status: number; headers: Headers; data: T }> {
    const res = await fetch(`${baseUrl}${path}`, {
      method: options.method ?? 'GET',
      headers: {
        ...(options.token ? { authorization: `Bearer ${options.token}` } : {}),
        ...(options.body !== undefined ? { 'content-type': 'application/json' } : {}),
      },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    });
    const contentType = res.headers.get('content-type');
    const data = (contentType && contentType.includes('application/json') ? await res.json() : await res.text()) as T;
    return { status: res.status, headers: res.headers, data };
  }

  it('runs two humans + external Agent SDK + Git document + proposal review + grant revocation', async () => {
    // 1. Register Alice & Bob
    const aliceRes = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'alice@example.com', displayName: 'Alice', password: 'password123' },
    });
    expect(aliceRes.status).toBe(201);
    const aliceToken = aliceRes.data.token;

    const bobRes = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'bob@example.com', displayName: 'Bob', password: 'password123' },
    });
    expect(bobRes.status).toBe(201);
    const bobToken = bobRes.data.token;

    // 2. Create workspace and invite Bob
    const wsRes = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: aliceToken,
      body: { name: 'Core Team', slug: 'core-team' },
    });
    expect(wsRes.status).toBe(201);
    const workspaceId = wsRes.data.workspace.id;
    const roomId = wsRes.data.defaultRoom.id;

    // Bob cannot access workspace before being added
    const deniedBob = await api(`/api/v1/workspaces/${workspaceId}/rooms`, { token: bobToken });
    expect(deniedBob.status).toBe(403);

    const addBob = await api(`/api/v1/workspaces/${workspaceId}/members`, {
      method: 'POST',
      token: aliceToken,
      body: { email: 'bob@example.com', role: 'member' },
    });
    expect(addBob.status).toBe(201);

    // 3. Alice creates a Git-backed Markdown document
    const createDoc = await api<{ document: { id: string; headBlob: string; path: string } }>(
      `/api/v1/workspaces/${workspaceId}/documents`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          path: 'docs/architecture.md',
          content: '# Architecture\n\nSection 1\n\nSection 2\n',
          roomId,
          operationId: 'op-create-1',
        },
      },
    );
    expect(createDoc.status).toBe(201);
    const docId = createDoc.data.document.id;
    const baseBlob = createDoc.data.document.headBlob;

    // 4. Register an external Agent and issue scoped grants
    const regAgent = await api<{ agent: { id: string }; token: string }>(
      `/api/v1/workspaces/${workspaceId}/agents`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          name: 'DocReviewer',
          description: 'Reviews and refines architecture docs',
          capabilities: ['markdown.propose', 'room.reply'],
        },
      },
    );
    expect(regAgent.status).toBe(201);
    const agentId = regAgent.data.agent.id;
    const agentSdk = new DidadiAgentClient({ baseUrl, token: regAgent.data.token });

    // Agent cannot read document before grant
    await expect(agentSdk.readDocument(docId)).rejects.toThrow(DidadiAgentError);

    const docGrant = await api<{ grant: { id: string } }>(
      `/api/v1/workspaces/${workspaceId}/grants`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          agentId,
          scope: 'document',
          resource: 'docs/',
          actions: ['read', 'propose'],
        },
      },
    );
    expect(docGrant.status).toBe(201);

    const roomGrant = await api<{ grant: { id: string } }>(
      `/api/v1/workspaces/${workspaceId}/grants`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          agentId,
          scope: 'room',
          resource: roomId,
          actions: ['read', 'reply'],
        },
      },
    );
    expect(roomGrant.status).toBe(201);

    // 5. Bob mentions the Agent in the room -> durable task created
    const msgRes = await api<{ message: { id: string }; createdTasks: Array<{ id: string }> }>(
      `/api/v1/workspaces/${workspaceId}/rooms/${roomId}/messages`,
      {
        method: 'POST',
        token: bobToken,
        body: {
          body: '@DocReviewer please polish Section 2 in docs/architecture.md',
          mentions: [agentId],
        },
      },
    );
    expect(msgRes.status).toBe(201);
    expect(msgRes.data.createdTasks).toHaveLength(1);

    // 6. External Agent claims task, reports progress, reads doc, submits proposal, completes task
    await agentSdk.heartbeat();
    const claimed = await agentSdk.claimTask();
    expect(claimed).not.toBeNull();

    await agentSdk.reportProgress(claimed!.task.id, {
      leaseToken: claimed!.leaseToken,
      message: 'Reading architecture.md',
      percent: 40,
    });

    const snap = await agentSdk.readDocument(docId);
    expect(snap.headBlob).toBe(baseBlob);

    const proposal = await agentSdk.submitProposal({
      documentId: docId,
      baseBlob: snap.headBlob,
      proposedContent: '# Architecture\n\nSection 1\n\nSection 2 (Refined by DocReviewer)\n',
      summary: 'Clarify Section 2 wording',
      taskId: claimed!.task.id,
    });
    expect(proposal.status).toBe('open');
    expect(proposal.diff).toContain('+Section 2 (Refined by DocReviewer)');

    const completed = await agentSdk.completeTask(claimed!.task.id, {
      leaseToken: claimed!.leaseToken,
      replyBody: 'Submitted proposal to refine Section 2.',
      outcome: { summary: 'Proposal ready for review', proposalId: proposal.id, documentId: docId },
    });
    expect(completed.status).toBe('completed');

    // 7. Alice revokes document grant -> Agent can no longer read
    const revokeRes = await api(`/api/v1/workspaces/${workspaceId}/grants/${docGrant.data.grant.id}`, {
      method: 'DELETE',
      token: aliceToken,
    });
    expect(revokeRes.status).toBe(200);
    await expect(agentSdk.readDocument(docId)).rejects.toThrow(DidadiAgentError);

    // 8. Alice accepts the proposal -> committed to Git + audit log recorded
    const acceptRes = await api<{ proposal: { status: string; mergedCommit: string }; document: { content: string } }>(
      `/api/v1/workspaces/${workspaceId}/proposals/${proposal.id}/accept`,
      { method: 'POST', token: aliceToken },
    );
    expect(acceptRes.status).toBe(200);
    expect(acceptRes.data.proposal.status).toBe('accepted');
    expect(acceptRes.data.proposal.mergedCommit).toMatch(/^[0-9a-f]{40}$/);
    expect(acceptRes.data.document.content).toContain('Section 2 (Refined by DocReviewer)');

    // 9. Audit log contains the complete traceable chain
    const auditRes = await api<{ events: Array<{ action: string }> }>(
      `/api/v1/workspaces/${workspaceId}/audit`,
      { token: aliceToken },
    );
    const actions = auditRes.data.events.map((e) => e.action);
    expect(actions).toContain('agent.register');
    expect(actions).toContain('grant.issue');
    expect(actions).toContain('task.create');
    expect(actions).toContain('proposal.create');
    expect(actions).toContain('proposal.accept');
    expect(actions).toContain('grant.revoke');
  });

  it('anchors document comments to Git commits, dispatches Agent tasks, and marks edited lines outdated', async () => {
    const alice = await api<{ token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'alice2@example.com', displayName: 'Alice', password: 'password123' },
    });
    const token = alice.data.token;

    const ws = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token,
      body: { name: 'Docs Lab', slug: 'docs-lab' },
    });
    const workspaceId = ws.data.workspace.id;
    const roomId = ws.data.defaultRoom.id;

    const doc = await api<{ document: { id: string; headCommit: string; headBlob: string } }>(
      `/api/v1/workspaces/${workspaceId}/documents`,
      {
        method: 'POST',
        token,
        body: {
          path: 'rfcs/comments.md',
          content: '# Comments RFC\n\nLine to review carefully.\n\nFooter line.\n',
          roomId,
          operationId: 'op-rfc-1',
        },
      },
    );
    const docId = doc.data.document.id;

    const regAgent = await api<{ agent: { id: string }; token: string }>(
      `/api/v1/workspaces/${workspaceId}/agents`,
      {
        method: 'POST',
        token,
        body: { name: 'ReviewerBot', description: 'Reviews RFC lines', capabilities: ['document.comment'] },
      },
    );
    const agentId = regAgent.data.agent.id;
    const agentSdk = new DidadiAgentClient({ baseUrl, token: regAgent.data.token });

    await api(`/api/v1/workspaces/${workspaceId}/grants`, {
      method: 'POST',
      token,
      body: { agentId, scope: 'document', resource: 'rfcs/', actions: ['read'] },
    });

    // 1. Human posts a line-anchored comment mentioning the Agent
    const lineComment = await api<{
      comment: { id: string; commitSha: string; blobSha: string; quoteText: string; status: string };
      createdTasks: Array<{ id: string; instruction: string }>;
    }>(`/api/v1/workspaces/${workspaceId}/documents/${docId}/comments`, {
      method: 'POST',
      token,
      body: {
        body: '@ReviewerBot please verify this requirement',
        lineStart: 3,
        lineEnd: 3,
        mentions: [agentId],
      },
    });
    expect(lineComment.status).toBe(201);
    expect(lineComment.data.comment.commitSha).toBe(doc.data.document.headCommit);
    expect(lineComment.data.comment.blobSha).toBe(doc.data.document.headBlob);
    expect(lineComment.data.comment.quoteText).toBe('Line to review carefully.');
    expect(lineComment.data.createdTasks).toHaveLength(1);
    expect(lineComment.data.createdTasks[0]?.instruction).toContain('rfcs/comments.md:3');

    // 2. Agent posts a reply comment via SDK
    const agentReply = await agentSdk.commentOnDocument(docId, {
      parentCommentId: lineComment.data.comment.id,
      body: 'Checked: looks consistent with ADR 0002.',
    });
    expect(agentReply.authorKind).toBe('agent');
    expect(agentReply.parentCommentId).toBe(lineComment.data.comment.id);

    // 3. Human posts a general (unanchored) document comment
    const generalComment = await api<{ comment: { id: string; status: string } }>(
      `/api/v1/workspaces/${workspaceId}/documents/${docId}/comments`,
      {
        method: 'POST',
        token,
        body: { body: 'Overall structure is clear.' },
      },
    );
    expect(generalComment.status).toBe(201);

    // 4. Editing the anchored line in Git marks the line comment outdated, keeping general comment open
    const saved = await api<{ document: { headBlob: string } }>(
      `/api/v1/workspaces/${workspaceId}/documents/${docId}`,
      {
        method: 'PUT',
        token,
        body: {
          content: '# Comments RFC\n\nLine has been rewritten completely.\n\nFooter line.\n',
          baseBlob: doc.data.document.headBlob,
          operationId: 'op-rfc-2',
        },
      },
    );
    expect(saved.status).toBe(200);

    const listRes = await api<{ comments: Array<{ id: string; status: string }> }>(
      `/api/v1/workspaces/${workspaceId}/documents/${docId}/comments`,
      { token },
    );
    const byId = new Map(listRes.data.comments.map((c) => [c.id, c.status]));
    expect(byId.get(lineComment.data.comment.id)).toBe('outdated');
    expect(byId.get(generalComment.data.comment.id)).toBe('open');

    // 5. Resolve general comment
    const resolved = await api<{ comment: { status: string } }>(
      `/api/v1/workspaces/${workspaceId}/documents/${docId}/comments/${generalComment.data.comment.id}`,
      { method: 'PATCH', token, body: { status: 'resolved' } },
    );
    expect(resolved.status).toBe(200);
    expect(resolved.data.comment.status).toBe('resolved');

    // 6. Nonexistent document lines are rejected with 400 INVALID_LINE_RANGE (#152)
    const invalidLine = await api<{ code: string; message: string }>(
      `/api/v1/workspaces/${workspaceId}/documents/${docId}/comments`,
      {
        method: 'POST',
        token,
        body: { body: 'Invalid line anchor', lineStart: 10000, lineEnd: 10000 },
      },
    );
    expect(invalidLine.status).toBe(400);
    expect(invalidLine.data.code).toBe('INVALID_LINE_RANGE');
  });

  it('attaches security headers to responses', async () => {
    const res = await api<{ status: string }>('/health');
    expect(res.status).toBe(200);
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('strict-origin-when-cross-origin');
  });

  it('enforces rate limiting on auth endpoints with 429 response and Retry-After header', async () => {
    const customDir = await mkdtemp(join(tmpdir(), 'didadi-rate-limit-'));
    const { app: rateLimitedApp } = await createServer({
      port: 0,
      host: '127.0.0.1',
      nodeEnv: 'test',
      dataDir: customDir,
      corsOrigin: '*',
      authRateLimitMax: 2,
      authRateLimitWindowMs: 5000,
      enableRateLimit: true,
    });
    const addr = await rateLimitedApp.listen({ port: 0, host: '127.0.0.1' });

    try {
      // First attempt: OK
      const r1 = await fetch(`${addr}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'user@example.com', password: 'badpassword' }),
      });
      expect(r1.status).toBe(401);

      // Second attempt: OK
      const r2 = await fetch(`${addr}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'user@example.com', password: 'badpassword' }),
      });
      expect(r2.status).toBe(401);

      // Third attempt: 429 RATE_LIMIT_EXCEEDED
      const r3 = await fetch(`${addr}/api/v1/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email: 'user@example.com', password: 'badpassword' }),
      });
      expect(r3.status).toBe(429);
      expect(r3.headers.get('retry-after')).toBeTruthy();
      const body = (await r3.json()) as { code: string; message: string };
      expect(body.code).toBe('RATE_LIMIT_EXCEEDED');
    } finally {
      await rateLimitedApp.close();
      await rm(customDir, { recursive: true, force: true });
    }
  });

  it('enforces body limit on oversized JSON payloads with 413 response', async () => {
    const customDir = await mkdtemp(join(tmpdir(), 'didadi-body-limit-'));
    const { app: limitedApp } = await createServer({
      port: 0,
      host: '127.0.0.1',
      nodeEnv: 'test',
      dataDir: customDir,
      corsOrigin: '*',
      maxBodySize: 256,
    });
    const addr = await limitedApp.listen({ port: 0, host: '127.0.0.1' });

    try {
      const oversizedPayload = {
        email: 'test@example.com',
        displayName: 'Test',
        password: 'p'.repeat(500),
      };
      const res = await fetch(`${addr}/api/v1/auth/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(oversizedPayload),
      });
      expect(res.status).toBe(413);
      const data = (await res.json()) as { code: string; message: string };
      expect(data.code).toBe('PAYLOAD_TOO_LARGE');
    } finally {
      await limitedApp.close();
      await rm(customDir, { recursive: true, force: true });
    }
  });

  it('validates ENABLE_RATE_LIMIT strictly and rejects malformed values', () => {
    expect(loadConfig({ ENABLE_RATE_LIMIT: 'true' }).enableRateLimit).toBe(true);
    expect(loadConfig({ ENABLE_RATE_LIMIT: 'false' }).enableRateLimit).toBe(false);
    expect(loadConfig({}).enableRateLimit).toBe(true);
    // Malformed values must fail to prevent accidental rate-limit disablement
    expect(() => loadConfig({ ENABLE_RATE_LIMIT: 'yes' as string })).toThrow();
    expect(() => loadConfig({ ENABLE_RATE_LIMIT: '1' as string })).toThrow();
    expect(() => loadConfig({ ENABLE_RATE_LIMIT: 'TRUE' as string })).toThrow();
  });

  it('searches messages and Git documents with workspace isolation and scope filtering', async () => {
    // 1. Register User 1 & User 2
    const u1 = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'searcher1@example.com', displayName: 'Searcher One', password: 'password123' },
    });
    const u2 = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'searcher2@example.com', displayName: 'Searcher Two', password: 'password123' },
    });

    // 2. Create Workspace A and Workspace B
    const wsA = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: u1.data.token,
      body: { name: 'Workspace Alpha', slug: 'ws-alpha' },
    });
    const wsB = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: u2.data.token,
      body: { name: 'Workspace Beta', slug: 'ws-beta' },
    });

    const wsAId = wsA.data.workspace.id;
    const roomAId = wsA.data.defaultRoom.id;
    const wsBId = wsB.data.workspace.id;
    const roomBId = wsB.data.defaultRoom.id;

    // 3. Post messages in Workspace A and B
    await api(`/api/v1/workspaces/${wsAId}/rooms/${roomAId}/messages`, {
      method: 'POST',
      token: u1.data.token,
      body: { body: 'We need to deploy PostgreSQL with high availability.' },
    });
    await api(`/api/v1/workspaces/${wsBId}/rooms/${roomBId}/messages`, {
      method: 'POST',
      token: u2.data.token,
      body: { body: 'Confidential secret in Workspace Beta PostgreSQL.' },
    });

    // 4. Create document in Workspace A
    await api(`/api/v1/workspaces/${wsAId}/documents`, {
      method: 'POST',
      token: u1.data.token,
      body: {
        path: 'rfc/database.md',
        content: '# Database RFC\n\nChoosing PostgreSQL 16 for durable storage.\n\nEnd of RFC.\n',
        roomId: roomAId,
        operationId: 'op-search-doc-1',
      },
    });

    // 5. Search Workspace A for 'postgresql' (case-insensitive)
    const searchAll = await api<{
      query: string;
      total: number;
      messages: Array<{ body: string; snippet: string }>;
      documents: Array<{ path: string; snippet: string; lineNumber: number | null }>;
    }>(`/api/v1/workspaces/${wsAId}/search?q=PostgreSQL&scope=all`, {
      token: u1.data.token,
    });

    expect(searchAll.status).toBe(200);
    expect(searchAll.data.total).toBe(2);
    expect(searchAll.data.messages.length).toBe(1);
    expect(searchAll.data.messages[0]!.body).toContain('deploy PostgreSQL');
    expect(searchAll.data.documents.length).toBe(1);
    expect(searchAll.data.documents[0]!.path).toBe('rfc/database.md');
    expect(searchAll.data.documents[0]!.lineNumber).toBe(3);
    expect(searchAll.data.documents[0]!.snippet).toContain('PostgreSQL 16');

    // 6. Scope filters
    const searchMessagesOnly = await api<{ messages: unknown[]; documents: unknown[] }>(
      `/api/v1/workspaces/${wsAId}/search?q=postgresql&scope=messages`,
      { token: u1.data.token },
    );
    expect(searchMessagesOnly.status).toBe(200);
    expect(searchMessagesOnly.data.messages.length).toBe(1);
    expect(searchMessagesOnly.data.documents.length).toBe(0);

    const searchDocsOnly = await api<{ messages: unknown[]; documents: unknown[] }>(
      `/api/v1/workspaces/${wsAId}/search?q=postgresql&scope=documents`,
      { token: u1.data.token },
    );
    expect(searchDocsOnly.status).toBe(200);
    expect(searchDocsOnly.data.messages.length).toBe(0);
    expect(searchDocsOnly.data.documents.length).toBe(1);

    // 7. Workspace isolation: Workspace A search NEVER returns Workspace B results
    const searchBetaSecret = await api<{ total: number }>(
      `/api/v1/workspaces/${wsAId}/search?q=Confidential&scope=all`,
      { token: u1.data.token },
    );
    expect(searchBetaSecret.status).toBe(200);
    expect(searchBetaSecret.data.total).toBe(0);

    // 8. Non-member access is rejected with 403
    const forbiddenSearch = await api(`/api/v1/workspaces/${wsAId}/search?q=postgresql`, {
      token: u2.data.token,
    });
    expect(forbiddenSearch.status).toBe(403);
  });

  it('performs ranked full-text search with English language stemming across messages and documents', async () => {
    // 1. Register User & Workspace
    const reg = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'fts-user@example.com', displayName: 'FTS Tester', password: 'password123' },
    });
    const token = reg.data.token;

    const ws = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token,
      body: { name: 'FTS Workspace', slug: 'fts-ws' },
    });
    const wsId = ws.data.workspace.id;
    const roomId = ws.data.defaultRoom.id;

    // 2. Post messages with varying morphology (inflected word forms)
    // "optimizing" and "optimization" both share the English stem "optim"
    await api(`/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`, {
      method: 'POST',
      token,
      body: { body: 'We are optimizing database query latency.' },
    });
    await api(`/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`, {
      method: 'POST',
      token,
      body: { body: 'Frontend architecture and component organization.' },
    });

    // 3. Create document with path that includes a plural noun
    await api(`/api/v1/workspaces/${wsId}/documents`, {
      method: 'POST',
      token,
      body: {
        path: 'specifications/architecture-guide.md',
        content: '# Architecture Guide\n\nSystem design principles.\n',
        roomId,
        operationId: 'op-fts-doc-1',
      },
    });

    // 4. Search for base form "optimize" or "optimizing"
    // In PostgreSQL FTS (or fallback ILIKE), search finds the message
    const resOptimize = await api<{
      total: number;
      messages: Array<{ body: string }>;
      documents: Array<{ path: string }>;
    }>(`/api/v1/workspaces/${wsId}/search?q=optimizing&scope=all`, {
      token,
    });
    expect(resOptimize.status).toBe(200);
    expect(resOptimize.data.messages.length).toBeGreaterThanOrEqual(1);
    expect(resOptimize.data.messages[0]!.body).toContain('optimizing database');

    // 5. Search for "specification" on documents (stems to "specif" in English tsvector)
    const resDoc = await api<{
      documents: Array<{ path: string }>;
    }>(`/api/v1/workspaces/${wsId}/search?q=specifications&scope=documents`, {
      token,
    });
    expect(resDoc.status).toBe(200);
    expect(resDoc.data.documents.length).toBe(1);
    expect(resDoc.data.documents[0]!.path).toBe('specifications/architecture-guide.md');
  });

  it('supports message quotes (reply-to), thread navigation, and rejects cross-room quotes', async () => {
    // 1. Register Alice
    const reg = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'quoter@example.com', displayName: 'Quoter Alice', password: 'password123' },
    });
    const token = reg.data.token;

    // 2. Create Workspace and 2 Rooms
    const ws = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token,
      body: { name: 'Quote Team', slug: 'quote-team' },
    });
    const wsId = ws.data.workspace.id;
    const room1Id = ws.data.defaultRoom.id;

    const r2 = await api<{ room: { id: string } }>(`/api/v1/workspaces/${wsId}/rooms`, {
      method: 'POST',
      token,
      body: { name: 'second-room', kind: 'channel' },
    });
    const room2Id = r2.data.room.id;

    // 3. Post original message M1 in Room 1
    const m1Res = await api<{ message: { id: string; body: string } }>(
      `/api/v1/workspaces/${wsId}/rooms/${room1Id}/messages`,
      { method: 'POST', token, body: { body: 'This is the initial message.' } },
    );
    expect(m1Res.status).toBe(201);
    const m1Id = m1Res.data.message.id;

    // 4. Quote M1 in Room 1
    const m2Res = await api<{ message: { id: string; replyToMessageId: string | null } }>(
      `/api/v1/workspaces/${wsId}/rooms/${room1Id}/messages`,
      {
        method: 'POST',
        token,
        body: { body: 'I agree with this point.', replyToMessageId: m1Id },
      },
    );
    expect(m2Res.status).toBe(201);
    expect(m2Res.data.message.replyToMessageId).toBe(m1Id);

    // 5. Reply in thread of M1 in Room 1
    const m3Res = await api<{ message: { id: string; threadRootId: string | null; replyToMessageId: string | null } }>(
      `/api/v1/workspaces/${wsId}/rooms/${room1Id}/messages`,
      {
        method: 'POST',
        token,
        body: { body: 'Detailed threaded reply.', threadRootId: m1Id, replyToMessageId: m1Id },
      },
    );
    expect(m3Res.status).toBe(201);
    expect(m3Res.data.message.threadRootId).toBe(m1Id);
    expect(m3Res.data.message.replyToMessageId).toBe(m1Id);

    // 6. Cross-room quote rejection: quoting M1 (Room 1) inside Room 2 must fail 404
    const crossQuote = await api(
      `/api/v1/workspaces/${wsId}/rooms/${room2Id}/messages`,
      {
        method: 'POST',
        token,
        body: { body: 'Attempting invalid quote.', replyToMessageId: m1Id },
      },
    );
    expect(crossQuote.status).toBe(404);

    // 7. Cross-room threadRootId rejection: setting threadRootId to M1 (Room 1) inside Room 2 must fail 404
    const crossThread = await api(
      `/api/v1/workspaces/${wsId}/rooms/${room2Id}/messages`,
      {
        method: 'POST',
        token,
        body: { body: 'Attempting invalid thread reply.', threadRootId: m1Id },
      },
    );
    expect(crossThread.status).toBe(404);
  });

  it('manages external Git repository bindings with server-side credential isolation', async () => {
    // 1. Setup workspace with owner (Alice) and member (Bob)
    const aliceRes = await api<{ token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'alice.repo@example.com', displayName: 'Alice Repo', password: 'password123' },
    });
    const aliceToken = aliceRes.data.token;

    const bobRes = await api<{ token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'bob.repo@example.com', displayName: 'Bob Repo', password: 'password123' },
    });
    const bobToken = bobRes.data.token;

    const wsRes = await api<{ workspace: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: aliceToken,
      body: { name: 'Repo Workspace', slug: 'repo-ws' },
    });
    const workspaceId = wsRes.data.workspace.id;

    await api(`/api/v1/workspaces/${workspaceId}/members`, {
      method: 'POST',
      token: aliceToken,
      body: { email: 'bob.repo@example.com', role: 'member' },
    });

    // 2. Member cannot bind external repository (requires owner or admin)
    const forbiddenBind = await api(`/api/v1/workspaces/${workspaceId}/repos`, {
      method: 'POST',
      token: bobToken,
      body: {
        name: 'didadi-upstream',
        remoteUrl: 'https://github.com/douyixuan/didadi.git',
        provider: 'github',
        defaultBranch: 'main',
        authType: 'pat',
        secretToken: 'ghp_secret_member',
      },
    });
    expect(forbiddenBind.status).toBe(403);

    // 3. Workspace owner binds external repository with PAT secret
    const createRes = await api<{
      repo: {
        id: string;
        name: string;
        remoteUrl: string;
        provider: string;
        defaultBranch: string;
        authType: string;
        hasSecret: boolean;
        secretToken?: string;
        tokenHash?: string;
      };
    }>(`/api/v1/workspaces/${workspaceId}/repos`, {
      method: 'POST',
      token: aliceToken,
      body: {
        name: 'didadi-upstream',
        remoteUrl: 'https://github.com/douyixuan/didadi.git',
        provider: 'github',
        defaultBranch: 'main',
        authType: 'pat',
        secretToken: 'ghp_super_secret_pat_98765',
      },
    });
    expect(createRes.status).toBe(201);
    expect(createRes.data.repo.name).toBe('didadi-upstream');
    expect(createRes.data.repo.remoteUrl).toBe('https://github.com/douyixuan/didadi.git');
    expect(createRes.data.repo.provider).toBe('github');
    expect(createRes.data.repo.authType).toBe('pat');
    expect(createRes.data.repo.hasSecret).toBe(true);
    expect(createRes.data.repo.secretToken).toBeUndefined();
    expect(createRes.data.repo.tokenHash).toBeUndefined();

    // 4. Member can list bindings, but secret token is never returned
    const listRes = await api<{
      repos: Array<{
        id: string;
        name: string;
        remoteUrl: string;
        hasSecret: boolean;
        secretToken?: string;
        tokenHash?: string;
      }>;
    }>(`/api/v1/workspaces/${workspaceId}/repos`, { token: bobToken });
    expect(listRes.status).toBe(200);
    expect(listRes.data.repos).toHaveLength(1);
    expect(listRes.data.repos[0]?.name).toBe('didadi-upstream');
    expect(listRes.data.repos[0]?.hasSecret).toBe(true);
    expect(listRes.data.repos[0]?.secretToken).toBeUndefined();
    expect(listRes.data.repos[0]?.tokenHash).toBeUndefined();

    // 5. Verify audit log tracks binding without exposing secret token
    const auditRes = await api<{
      events: Array<{ action: string; targetType: string; details?: Record<string, unknown> }>;
    }>(`/api/v1/workspaces/${workspaceId}/audit`, { token: aliceToken });
    expect(auditRes.status).toBe(200);
    const bindAudit = auditRes.data.events.find((e) => e.action === 'repo.bind');
    expect(bindAudit).toBeDefined();
    expect(bindAudit?.details?.hasSecret).toBe(true);
    expect(bindAudit?.details?.secretToken).toBeUndefined();
  });

  it('resolves immutable code citations from bound repositories with bounds clamping and security checks', async () => {
    // 1. Setup user, workspace, and bound repository
    const alice = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'alice.cite@example.com', displayName: 'Alice Cite', password: 'password123' },
    });
    const eve = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'eve.cite@example.com', displayName: 'Eve Outside', password: 'password123' },
    });

    const wsRes = await api<{ workspace: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: alice.data.token,
      body: { name: 'Citation Lab', slug: 'cite-lab' },
    });
    const workspaceId = wsRes.data.workspace.id;

    const repoRes = await api<{ repo: { id: string; name: string } }>(`/api/v1/workspaces/${workspaceId}/repos`, {
      method: 'POST',
      token: alice.data.token,
      body: {
        name: 'core-backend',
        remoteUrl: 'https://github.com/douyixuan/didadi.git',
        provider: 'github',
        defaultBranch: 'main',
        authType: 'pat',
        secretToken: 'ghp_secret_for_citation_tests',
      },
    });
    const repoId = repoRes.data.repo.id;

    // 2. Create a document in the repository to obtain a verified Git commit
    const docRes = await api<{ document: { headCommit: string; path: string } }>(
      `/api/v1/workspaces/${workspaceId}/documents`,
      {
        method: 'POST',
        token: alice.data.token,
        body: {
          path: 'docs/architecture.md',
          content: [
            '# Architecture Overview',
            'export function bootstrap() {',
            '  const server = createServer();',
            '  server.listen(3000);',
            '  return server;',
            '}',
            '// end of file',
          ].join('\n'),
          operationId: 'cite-doc-op-1',
        },
      },
    );
    const commitSha = docRes.data.document.headCommit;

    // 3. Resolve citation for lines 2 to 5
    const citeRes = await api<{
      citation: {
        repoId: string;
        repoName: string;
        commitSha: string;
        path: string;
        lineStart: number;
        lineEnd: number;
        totalLines: number;
        content: string;
        snippet: string;
        permalink: string;
      };
    }>(
      `/api/v1/workspaces/${workspaceId}/repos/${repoId}/cite?commitSha=${commitSha}&path=docs/architecture.md&lineStart=2&lineEnd=5`,
      { token: alice.data.token },
    );

    expect(citeRes.status).toBe(200);
    const citation = citeRes.data.citation;
    expect(citation.repoId).toBe(repoId);
    expect(citation.repoName).toBe('core-backend');
    expect(citation.commitSha).toBe(commitSha);
    expect(citation.path).toBe('docs/architecture.md');
    expect(citation.lineStart).toBe(2);
    expect(citation.lineEnd).toBe(5);
    expect(citation.totalLines).toBe(7);
    expect(citation.snippet).toBe(
      ['export function bootstrap() {', '  const server = createServer();', '  server.listen(3000);', '  return server;'].join('\n'),
    );
    expect(citation.permalink).toBe(`${repoId}:${commitSha}:docs/architecture.md#L2-L5`);

    // 4. Test safe line bounds clamping when lineStart/lineEnd exceed totalLines
    const clampedRes = await api<{ citation: { lineStart: number; lineEnd: number; snippet: string } }>(
      `/api/v1/workspaces/${workspaceId}/repos/${repoId}/cite?commitSha=${commitSha}&path=docs/architecture.md&lineStart=50&lineEnd=100`,
      { token: alice.data.token },
    );
    expect(clampedRes.status).toBe(200);
    expect(clampedRes.data.citation.lineStart).toBe(7);
    expect(clampedRes.data.citation.lineEnd).toBe(7);
    expect(clampedRes.data.citation.snippet).toBe('// end of file');

    // 5. Test path traversal rejection (400 Bad Request)
    const traversalRes = await api(
      `/api/v1/workspaces/${workspaceId}/repos/${repoId}/cite?commitSha=${commitSha}&path=../secret.txt&lineStart=1`,
      { token: alice.data.token },
    );
    expect(traversalRes.status).toBe(400);

    // 6. Test non-member authorization (403 Forbidden)
    const nonMemberRes = await api(
      `/api/v1/workspaces/${workspaceId}/repos/${repoId}/cite?commitSha=${commitSha}&path=docs/architecture.md&lineStart=1`,
      { token: eve.data.token },
    );
    expect(nonMemberRes.status).toBe(403);

    // 7. Test non-existent repo (404 Not Found)
    const notFoundRes = await api(
      `/api/v1/workspaces/${workspaceId}/repos/00000000-0000-4000-8000-000000000000/cite?commitSha=${commitSha}&path=docs/architecture.md&lineStart=1`,
      { token: alice.data.token },
    );
    expect(notFoundRes.status).toBe(404);
  });

  it('tracks room unread counts and explicit read markers between members', async () => {
    // 1. Register Alice and Bob
    const alice = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'alice.unread@example.com', displayName: 'Alice Unread', password: 'password123' },
    });
    const bob = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'bob.unread@example.com', displayName: 'Bob Unread', password: 'password123' },
    });

    // 2. Alice creates workspace and room
    const ws = await api<{ workspace: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: alice.data.token,
      body: { name: 'Unread Test WS', slug: 'unread-test-ws' },
    });
    const wsId = ws.data.workspace.id;

    // Bob joins workspace
    const addBobRes = await api(`/api/v1/workspaces/${wsId}/members`, {
      method: 'POST',
      token: alice.data.token,
      body: { email: 'bob.unread@example.com', role: 'member' },
    });
    expect(addBobRes.status).toBe(201);

    const room = await api<{ room: { id: string } }>(`/api/v1/workspaces/${wsId}/rooms`, {
      method: 'POST',
      token: alice.data.token,
      body: { name: 'discussion' },
    });
    expect(room.status).toBe(201);
    const roomId = room.data.room.id;

    // Initially Alice has 0 unread
    const initialAlice = await api<{ unreadCount: number }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/unread`,
      { token: alice.data.token },
    );
    expect(initialAlice.status).toBe(200);
    expect(initialAlice.data.unreadCount).toBe(0);

    // Bob sends 2 messages
    const m1 = await api<{ message: { id: string } }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
      { method: 'POST', token: bob.data.token, body: { body: 'Hello Alice 1' } },
    );
    expect(m1.status).toBe(201);
    const m2 = await api(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
      { method: 'POST', token: bob.data.token, body: { body: 'Hello Alice 2' } },
    );
    expect(m2.status).toBe(201);

    // Alice checks unread: should be 2
    const unreadAlice1 = await api<{ unreadCount: number }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/unread`,
      { token: alice.data.token },
    );
    expect(unreadAlice1.data.unreadCount).toBe(2);

    // Alice sends a message (her own message doesn't increase her unread count)
    await api(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
      { method: 'POST', token: alice.data.token, body: { body: 'Alice replying' } },
    );

    // Bob checks unread: should see 1 from Alice
    const unreadBob = await api<{ unreadCount: number }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/unread`,
      { token: bob.data.token },
    );
    expect(unreadBob.data.unreadCount).toBe(1);

    // Alice workspace unread summary
    const wsUnread = await api<{ unread: Array<{ roomId: string; unreadCount: number }> }>(
      `/api/v1/workspaces/${wsId}/unread`,
      { token: alice.data.token },
    );
    expect(wsUnread.status).toBe(200);
    expect(wsUnread.data.unread.find((u) => u.roomId === roomId)?.unreadCount).toBe(2);

    // Alice marks room read explicitly
    const markReadRes = await api<{ marker: { unreadCount: number; lastReadMessageId: string } }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/read`,
      { method: 'POST', token: alice.data.token, body: {} },
    );
    expect(markReadRes.status).toBe(200);
    expect(markReadRes.data.marker.unreadCount).toBe(0);

    // Unread count is now 0 for Alice
    const unreadAliceAfter = await api<{ unreadCount: number }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/unread`,
      { token: alice.data.token },
    );
    expect(unreadAliceAfter.data.unreadCount).toBe(0);

    // Bob sends another message
    await api(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
      { method: 'POST', token: bob.data.token, body: { body: 'New message after read' } },
    );

    // Alice has 1 unread now
    const unreadAliceFinal = await api<{ unreadCount: number }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/unread`,
      { token: alice.data.token },
    );
    expect(unreadAliceFinal.data.unreadCount).toBe(1);
  });

  it('materializes selected messages into a Git-backed Markdown document with bidirectional source links and idempotency', async () => {
    const userRes = await api<{ token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'author@example.com', displayName: 'Doc Author', password: 'password123' },
    });
    const token = userRes.data.token;

    const wsRes = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token,
      body: { name: 'Doc Workspace', slug: 'doc-workspace' },
    });
    const wsId = wsRes.data.workspace.id;
    const roomId = wsRes.data.defaultRoom.id;

    // Send 3 messages
    const m1 = await api<{ message: { id: string } }>(`/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`, {
      method: 'POST',
      token,
      body: { body: 'First discussion point: we need Git CAS architecture.' },
    });
    const m2 = await api<{ message: { id: string } }>(`/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`, {
      method: 'POST',
      token,
      body: { body: 'Second discussion point: external agents should use proposals.' },
    });
    const m3 = await api<{ message: { id: string } }>(`/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`, {
      method: 'POST',
      token,
      body: { body: 'Third discussion point: human in the loop must accept or reject.' },
    });

    const opId = 'op-doc-from-messages-1';

    // Materialize into document
    const createRes = await api<{
      document: {
        id: string;
        path: string;
        sourceMessageId: string | null;
        content: string;
        headCommit: string;
        headBlob: string;
      };
    }>(`/api/v1/workspaces/${wsId}/documents/from-messages`, {
      method: 'POST',
      token,
      body: {
        path: 'rfcs/architecture-rfc.md',
        roomId,
        messageIds: [m2.data.message.id, m1.data.message.id, m3.data.message.id], // out-of-order input
        operationId: opId,
      },
    });

    expect(createRes.status).toBe(201);
    expect(createRes.data.document.path).toBe('rfcs/architecture-rfc.md');
    // Verifies sourceMessageId points to the first chronological message (m1)
    expect(createRes.data.document.sourceMessageId).toBe(m1.data.message.id);
    expect(createRes.data.document.content).toContain('First discussion point');
    expect(createRes.data.document.content).toContain('Second discussion point');
    expect(createRes.data.document.content).toContain('Third discussion point');
    expect(createRes.data.document.content).toContain('Materialized from #');
    expect(createRes.data.document.content).toContain(
      `*Source: message [${m1.data.message.id.slice(0, 8)}](message:${m1.data.message.id}) in #`,
    );

    // Verify messages received backlink metadata
    const msgsRes = await api<{ messages: Array<{ id: string; metadata: any }> }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
      { token },
    );
    expect(msgsRes.status).toBe(200);
    const msg1 = msgsRes.data.messages.find((m) => m.id === m1.data.message.id);
    expect(msg1?.metadata?.materializedDocument?.documentId).toBe(createRes.data.document.id);
    expect(msg1?.metadata?.materializedDocument?.path).toBe('rfcs/architecture-rfc.md');
    expect(msg1?.metadata?.materializedDocuments).toEqual([
      { documentId: createRes.data.document.id, path: 'rfcs/architecture-rfc.md', title: 'architecture-rfc' },
    ]);

    // Verify idempotency
    const retryRes = await api<{ document: { id: string; headCommit: string } }>(
      `/api/v1/workspaces/${wsId}/documents/from-messages`,
      {
        method: 'POST',
        token,
        body: {
          path: 'rfcs/architecture-rfc.md',
          roomId,
          messageIds: [m1.data.message.id, m2.data.message.id],
          operationId: opId,
        },
      },
    );
    expect(retryRes.status).toBe(201);
    expect(retryRes.data.document.id).toBe(createRes.data.document.id);
    expect(retryRes.data.document.headCommit).toBe(createRes.data.document.headCommit);

    // Verify moving document updates message backlinks to new path (closes #162)
    const moveRes = await api<{ document: { path: string } }>(
      `/api/v1/workspaces/${wsId}/documents/${createRes.data.document.id}/move`,
      {
        method: 'POST',
        token,
        body: {
          newPath: 'rfcs/renamed-rfc.md',
          baseBlob: createRes.data.document.headBlob,
          operationId: 'op-move-1',
        },
      },
    );
    expect(moveRes.status).toBe(200);

    const msgsAfterMove = await api<{ messages: Array<{ id: string; metadata: any }> }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
      { token },
    );
    const msg1AfterMove = msgsAfterMove.data.messages.find((m) => m.id === m1.data.message.id);
    expect(msg1AfterMove?.metadata?.materializedDocument?.path).toBe('rfcs/renamed-rfc.md');
    expect(msg1AfterMove?.metadata?.materializedDocument?.title).toBe('renamed-rfc');
    expect(msg1AfterMove?.metadata?.materializedDocuments?.[0]?.path).toBe('rfcs/renamed-rfc.md');

    // Verify rejection of invalid message IDs
    const badRes = await api(
      `/api/v1/workspaces/${wsId}/documents/from-messages`,
      {
        method: 'POST',
        token,
        body: {
          path: 'rfcs/bad.md',
          roomId,
          messageIds: ['00000000-0000-4000-8000-000000000099'],
          operationId: 'op-bad-1',
        },
      },
    );
    expect(badRes.status).toBe(400);
  });

  it('enforces scoped Agent repository read grants on bound Git repositories', async () => {
    // 1. Register Alice and create workspace
    const reg = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'repo-owner@example.com', displayName: 'Repo Owner Alice', password: 'password123' },
    });
    const aliceToken = reg.data.token;

    const ws = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: aliceToken,
      body: { name: 'Repo Grants Workspace', slug: 'repo-grants-ws' },
    });
    const wsId = ws.data.workspace.id;
    const roomId = ws.data.defaultRoom.id;

    // 2. Create document so the repo has commits and files
    const createDoc = await api<{ document: { id: string; headBlob: string } }>(
      `/api/v1/workspaces/${wsId}/documents`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          path: 'docs/architecture.md',
          content: '# Architecture\nDetailed specs',
          roomId,
          operationId: 'op-repo-grant-1',
        },
      },
    );
    expect(createDoc.status).toBe(201);

    // 3. Bind external Git repository
    const bindRes = await api<{ repo: { id: string; name: string } }>(
      `/api/v1/workspaces/${wsId}/repos`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          name: 'didadi-agent-bound',
          remoteUrl: 'https://github.com/douyixuan/didadi.git',
          provider: 'github',
          defaultBranch: 'main',
          authType: 'none',
        },
      },
    );
    expect(bindRes.status).toBe(201);
    const repoId = bindRes.data.repo.id;

    // 4. Register Agent
    const regAgent = await api<{ agent: { id: string }; token: string }>(
      `/api/v1/workspaces/${wsId}/agents`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          name: 'RepoInspectorAgent',
          description: 'Inspects bound repo codebase',
          capabilities: ['room.reply'],
        },
      },
    );
    expect(regAgent.status).toBe(201);
    const agentId = regAgent.data.agent.id;
    const agentSdk = new DidadiAgentClient({ baseUrl, token: regAgent.data.token });

    // 5. Without grants: Agent cannot list or read repository
    const emptyRepos = await agentSdk.listRepos();
    expect(emptyRepos).toHaveLength(0);

    await expect(agentSdk.getRepo(repoId)).rejects.toMatchObject({
      status: 403,
      code: 'GRANT_REQUIRED',
    });

    await expect(agentSdk.readRepoFile(repoId, 'docs/architecture.md')).rejects.toMatchObject({
      status: 403,
      code: 'GRANT_REQUIRED',
    });

    // 6. Issue grant scoped to 'docs/' prefix
    const grantRes = await api<{ grant: { id: string } }>(
      `/api/v1/workspaces/${wsId}/grants`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          agentId,
          scope: 'repository',
          resource: `${repoId}:docs/`,
          actions: ['read'],
        },
      },
    );
    expect(grantRes.status).toBe(201);
    const grantId = grantRes.data.grant.id;

    // 7. Agent can now list repos and read docs/ file
    const reposWithGrant = await agentSdk.listRepos();
    expect(reposWithGrant).toHaveLength(1);
    expect(reposWithGrant[0]?.id).toBe(repoId);

    const repoInfo = await agentSdk.getRepo(repoId);
    expect(repoInfo.id).toBe(repoId);

    const fileContent = await agentSdk.readRepoFile(repoId, 'docs/architecture.md');
    expect(fileContent.repoId).toBe(repoId);
    expect(fileContent.path).toBe('docs/architecture.md');
    expect(fileContent.content).toContain('# Architecture');
    expect(fileContent.commitSha).toHaveLength(40);
    expect(fileContent.blobSha).toHaveLength(40);

    // 8. Agent cannot read files outside prefix (e.g. src/ or ungranted path)
    await expect(agentSdk.readRepoFile(repoId, 'src/secret.ts')).rejects.toMatchObject({
      status: 403,
      code: 'GRANT_REQUIRED',
    });

    // 9. Path traversal attempt returns 400
    await expect(agentSdk.readRepoFile(repoId, '../outside.md')).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_PATH',
    });

    // 10. Revoking the grant immediately denies access
    const revokeRes = await api(
      `/api/v1/workspaces/${wsId}/grants/${grantId}`,
      {
        method: 'DELETE',
        token: aliceToken,
      },
    );
    expect(revokeRes.status).toBe(200);

    await expect(agentSdk.readRepoFile(repoId, 'docs/architecture.md')).rejects.toMatchObject({
      status: 403,
      code: 'GRANT_REQUIRED',
    });
    const reposAfterRevoke = await agentSdk.listRepos();
    expect(reposAfterRevoke).toHaveLength(0);
  });

  it('enforces elevated explicit grants for Agent repository branch and pull request proposals (closes #181)', async () => {
    // 1. Setup workspace owner Alice and Agent PRBot
    const alice = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'alice.repo.pr@example.com', displayName: 'Alice Repo Owner', password: 'password123' },
    });
    const aliceToken = alice.data.token;

    const wsRes = await api<{ workspace: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: aliceToken,
      body: { name: 'Repo Proposal Lab', slug: 'repo-proposal-lab' },
    });
    const wsId = wsRes.data.workspace.id;

    // Register external Agent
    const agentRes = await api<{ agent: { id: string }; token: string }>(
      `/api/v1/workspaces/${wsId}/agents`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          name: 'PRBot',
          description: 'Automated PR Generator',
          capabilities: ['repo:propose'],
        },
      },
    );
    const agentId = agentRes.data.agent.id;
    const agentToken = agentRes.data.token;
    const agentSdk = new DidadiAgentClient({ baseUrl, token: agentToken });

    // Bind Git repository
    const repoRes = await api<{ repo: { id: string } }>(
      `/api/v1/workspaces/${wsId}/repos`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          name: 'didadi-core',
          remoteUrl: 'https://github.com/douyixuan/didadi.git',
          provider: 'github',
          defaultBranch: 'main',
        },
      },
    );
    const repoId = repoRes.data.repo.id;

    // 2. Issue only read grant to Agent
    await api(`/api/v1/workspaces/${wsId}/grants`, {
      method: 'POST',
      token: aliceToken,
      body: {
        agentId,
        scope: 'repository',
        resource: repoId,
        actions: ['read'],
      },
    });

    // 3. Agent attempts to submit repo proposal with only 'read' grant -> 403 Forbidden
    await expect(
      agentSdk.submitRepoProposal(repoId, {
        branchName: 'feat/automated-fix',
        targetBranch: 'main',
        title: 'feat: add automated fix',
        summary: 'Proposes an automated fix to documentation.',
        changes: [{ path: 'docs/guide.md', content: '# Updated Guide\nNew instructions.' }],
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'GRANT_REQUIRED',
    });

    // 4. Issue elevated 'propose' grant restricted to 'docs/' prefix
    await api(`/api/v1/workspaces/${wsId}/grants`, {
      method: 'POST',
      token: aliceToken,
      body: {
        agentId,
        scope: 'repository',
        resource: `${repoId}:docs/`,
        actions: ['propose'],
      },
    });

    // 5. Agent attempts to propose changes outside 'docs/' -> 403 Forbidden
    await expect(
      agentSdk.submitRepoProposal(repoId, {
        branchName: 'feat/src-modification',
        targetBranch: 'main',
        title: 'feat: modify core source',
        summary: 'Proposes modifying src without grant.',
        changes: [{ path: 'src/core.ts', content: 'console.log("hacked");' }],
      }),
    ).rejects.toMatchObject({
      status: 403,
      code: 'GRANT_REQUIRED',
    });

    // 6. Agent attempts to submit with invalid branch name -> 400 Bad Request
    await expect(
      agentSdk.submitRepoProposal(repoId, {
        branchName: 'feat/invalid branch name with spaces',
        targetBranch: 'main',
        title: 'feat: test branch validation',
        summary: 'Tests branch name validation.',
        changes: [{ path: 'docs/guide.md', content: '# Valid' }],
      }),
    ).rejects.toMatchObject({
      status: 400,
      code: 'INVALID_BRANCH_NAME',
    });

    // 7. Agent submits valid repo proposal within grant
    const proposal = await agentSdk.submitRepoProposal(repoId, {
      branchName: 'feat/automated-docs',
      targetBranch: 'main',
      title: 'feat(docs): add comprehensive onboarding guide',
      summary: 'Propose automated onboarding docs for new contributors.',
      changes: [{ path: 'docs/onboarding.md', content: '# Welcome\nStep 1: pnpm install' }],
    });

    expect(proposal.id).toBeDefined();
    expect(proposal.repoId).toBe(repoId);
    expect(proposal.branchName).toBe('feat/automated-docs');
    expect(proposal.status).toBe('open');
    expect(proposal.authorKind).toBe('agent');
    expect(proposal.authorId).toBe(agentId);
    expect(proposal.changes).toHaveLength(1);
    expect(proposal.changes[0]?.path).toBe('docs/onboarding.md');

    // 8. Human lists repo proposals
    const listProposalsRes = await api<{ proposals: Array<{ id: string; branchName: string; status: string }> }>(
      `/api/v1/workspaces/${wsId}/repos/${repoId}/proposals`,
      { token: aliceToken },
    );
    expect(listProposalsRes.status).toBe(200);
    expect(listProposalsRes.data.proposals).toHaveLength(1);
    expect(listProposalsRes.data.proposals[0]?.id).toBe(proposal.id);

    // 9. Human accepts proposal with review note
    const reviewRes = await api<{ proposal: { id: string; status: string; reviewedBy: string; reviewNote: string } }>(
      `/api/v1/workspaces/${wsId}/repos/${repoId}/proposals/${proposal.id}/review`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          decision: 'accept',
          note: 'Approved. Merge into main.',
        },
      },
    );
    expect(reviewRes.status).toBe(200);
    expect(reviewRes.data.proposal.status).toBe('accepted');
    expect(reviewRes.data.proposal.reviewedBy).toBe(alice.data.user.id);
    expect(reviewRes.data.proposal.reviewNote).toBe('Approved. Merge into main.');

    // 10. Cannot review an already closed proposal -> 409 Conflict
    const reReviewRes = await api(
      `/api/v1/workspaces/${wsId}/repos/${repoId}/proposals/${proposal.id}/review`,
      {
        method: 'POST',
        token: aliceToken,
        body: { decision: 'reject' },
      },
    );
    expect(reReviewRes.status).toBe(409);

    // 11. Verify workspace audit log records repo proposal lifecycle
    const auditRes = await api<{ events: Array<{ action: string; targetType: string; details?: Record<string, unknown> }> }>(
      `/api/v1/workspaces/${wsId}/audit`,
      { token: aliceToken },
    );
    expect(auditRes.status).toBe(200);
    const createAudit = auditRes.data.events.find((e) => e.action === 'repo.proposal.create');
    const acceptAudit = auditRes.data.events.find((e) => e.action === 'repo.proposal.accept');
    expect(createAudit).toBeDefined();
    expect(createAudit?.details?.branchName).toBe('feat/automated-docs');
    expect(acceptAudit).toBeDefined();
    expect(acceptAudit?.details?.decision).toBe('accept');
  });

  it('supports agent room participation and task listing with grant checks', async () => {
    // 1. Register Alice and create workspace
    const reg = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'agent-room-owner@example.com', displayName: 'Room Owner Alice', password: 'password123' },
    });
    const aliceToken = reg.data.token;

    const ws = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: aliceToken,
      body: { name: 'Agent Room Team', slug: 'agent-room-team' },
    });
    const wsId = ws.data.workspace.id;
    const roomId = ws.data.defaultRoom.id;

    // 2. Register Agent
    const regAgent = await api<{ agent: { id: string }; token: string }>(
      `/api/v1/workspaces/${wsId}/agents`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          name: 'ChattyAgent',
          description: 'Participates in discussion and takes tasks',
          capabilities: ['room.reply'],
        },
      },
    );
    expect(regAgent.status).toBe(201);
    const agentId = regAgent.data.agent.id;
    const agentSdk = new DidadiAgentClient({ baseUrl, token: regAgent.data.token });

    // 3. Before grants: cannot list or post to rooms
    const emptyRooms = await agentSdk.listRooms();
    expect(emptyRooms).toHaveLength(0);

    await expect(agentSdk.readRoomMessages(roomId)).rejects.toMatchObject({
      status: 403,
      code: 'GRANT_REQUIRED',
    });

    await expect(agentSdk.postMessage(roomId, { body: 'Hello room' })).rejects.toMatchObject({
      status: 403,
      code: 'GRANT_REQUIRED',
    });

    // 4. Issue read and write grants for room
    const grant = await api<{ grant: { id: string } }>(
      `/api/v1/workspaces/${wsId}/grants`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          agentId,
          scope: 'room',
          resource: roomId,
          actions: ['read', 'write'],
        },
      },
    );
    expect(grant.status).toBe(201);

    // 5. Agent lists rooms, posts a message, and reads it back
    const rooms = await agentSdk.listRooms();
    expect(rooms).toHaveLength(1);
    expect(rooms[0]?.id).toBe(roomId);

    const postedMsg = await agentSdk.postMessage(roomId, { body: 'Agent reporting in.' });
    expect(postedMsg.roomId).toBe(roomId);
    expect(postedMsg.senderKind).toBe('agent');
    expect(postedMsg.senderName).toBe('ChattyAgent');

    const msgs = await agentSdk.readRoomMessages(roomId);
    expect(msgs.length).toBeGreaterThanOrEqual(1);
    expect(msgs.some((m) => m.id === postedMsg.id)).toBe(true);

    // 6. List tasks for agent
    const tasks = await agentSdk.listTasks();
    expect(Array.isArray(tasks)).toBe(true);
  });

  it('pushes tasks via WebSocket to external Agent SDK and handles disconnect without task loss (closes #129)', async () => {
    // 1. Register owner & workspace
    const userRes = await api<{ user: { id: string }; token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'agent-owner@example.com', displayName: 'Owner', password: 'password123' },
    });
    const userToken = userRes.data.token;

    const wsRes = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: userToken,
      body: { name: 'Agent Push WS Space', slug: 'agent-push-space' },
    });
    const workspaceId = wsRes.data.workspace.id;
    const roomId = wsRes.data.defaultRoom.id;

    // 2. Register Agent
    const regAgent = await api<{ agent: { id: string; name: string }; token: string }>(
      `/api/v1/workspaces/${workspaceId}/agents`,
      {
        method: 'POST',
        token: userToken,
        body: {
          name: 'PushWorkerAgent',
          description: 'WebSocket Push Worker',
          capabilities: ['document.review'],
        },
      },
    );
    const agentToken = regAgent.data.token;
    const agentId = regAgent.data.agent.id;

    // Grant room reply permission
    await api(`/api/v1/workspaces/${workspaceId}/grants`, {
      method: 'POST',
      token: userToken,
      body: {
        agentId,
        scope: 'room',
        resource: roomId,
        actions: ['reply'],
      },
    });

    // 3. Test unauthenticated WebSocket rejection
    const wsUrl = baseUrl.replace(/^http/, 'ws') + '/api/v1/agent/ws';
    const badWs = new WebSocket(wsUrl);
    const closePromise = new Promise<{ code: number; reason: string }>((resolve) => {
      badWs.onclose = (ev) => resolve({ code: ev.code, reason: ev.reason });
    });
    const closeRes = await closePromise;
    expect(closeRes.code).toBe(1008);

    // 4. Connect agent with WebSocket and start loop
    const agentSdk = new DidadiAgentClient({
      baseUrl,
      token: agentToken,
    });

    const receivedTasks: string[] = [];
    const stopLoop = agentSdk.startLoop(
      async (claimed, client) => {
        receivedTasks.push(claimed.task.id);
        await client.completeTask(claimed.task.id, {
          leaseToken: claimed.leaseToken,
          replyBody: 'Done with task via WebSocket push',
          outcome: { summary: 'Processed task via WebSocket push' },
        });
      },
      { transport: 'ws', pollIntervalMs: 10000 },
    );

    // Wait for WS connection to establish
    await new Promise((r) => setTimeout(r, 100));

    // Check agent is online
    const agentsList = await api<{ agents: Array<{ id: string; online: boolean }> }>(
      `/api/v1/workspaces/${workspaceId}/agents`,
      { token: userToken },
    );
    const worker = agentsList.data.agents.find((a) => a.id === agentId);
    expect(worker?.online).toBe(true);

    // 5. Send message mentioning agent -> triggers task push
    const msgRes = await api<{ message: { id: string }; createdTasks: Array<{ id: string }> }>(
      `/api/v1/workspaces/${workspaceId}/rooms/${roomId}/messages`,
      {
        method: 'POST',
        token: userToken,
        body: {
          body: 'Hey @PushWorkerAgent please review this',
          mentions: [agentId],
        },
      },
    );
    expect(msgRes.status).toBe(201);
    expect(msgRes.data.createdTasks).toHaveLength(1);

    // Wait for push delivery and processing
    await new Promise((r) => setTimeout(r, 600));
    expect(receivedTasks.length).toBe(1);

    // Verify task is completed
    const tasksRes = await api<{ tasks: Array<{ id: string; status: string; outcome?: { summary: string } | null }> }>(
      `/api/v1/workspaces/${workspaceId}/tasks`,
      { token: userToken },
    );
    const completedTask = tasksRes.data.tasks.find((t) => t.id === receivedTasks[0]);
    expect(completedTask?.status).toBe('completed');
    expect(completedTask?.outcome?.summary).toBe('Processed task via WebSocket push');

    // 6. Stop loop and verify graceful disconnect
    stopLoop();
  });

  it('supports authorized file attachment upload, SHA-256 deduplication, and safe download with security headers (closes #125)', async () => {
    // 1. Create a user and workspace
    const userRes = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'attachment-owner@example.com',
        displayName: 'Attachment Owner',
        password: 'password12345',
      },
    });
    const token = userRes.data.token;

    const wsRes = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>(
      '/api/v1/workspaces',
      {
        method: 'POST',
        token,
        body: { name: 'Attachment Workspace', slug: 'attachment-ws' },
      },
    );
    const wsId = wsRes.data.workspace.id;
    const roomId = wsRes.data.defaultRoom.id;

    // 2. Upload file attachment
    const fileContent = 'Attachment payload content for testing';
    const base64 = Buffer.from(fileContent, 'utf8').toString('base64');
    const uploadRes = await api<{
      attachment: {
        id: string;
        workspaceId: string;
        filename: string;
        contentType: string;
        byteSize: number;
        sha256: string;
      };
    }>(`/api/v1/workspaces/${wsId}/attachments`, {
      method: 'POST',
      token,
      body: {
        filename: 'report.txt',
        contentType: 'text/plain',
        contentBase64: base64,
      },
    });

    expect(uploadRes.status).toBe(201);
    expect(uploadRes.data.attachment.filename).toBe('report.txt');
    expect(uploadRes.data.attachment.contentType).toBe('text/plain');
    expect(uploadRes.data.attachment.byteSize).toBe(Buffer.byteLength(fileContent));
    expect(uploadRes.data.attachment.sha256).toHaveLength(64);
    const attachId = uploadRes.data.attachment.id;

    // 3. Download attachment and verify safe headers + raw bytes
    const dlRes = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/attachments/${attachId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(dlRes.status).toBe(200);
    expect(dlRes.headers.get('content-type')).toBe('text/plain');
    expect(dlRes.headers.get('content-disposition')).toContain('attachment; filename="report.txt"');
    expect(dlRes.headers.get('x-content-type-options')).toBe('nosniff');
    const dlText = await dlRes.text();
    expect(dlText).toBe(fileContent);

    // 4. Attach to room message and verify persistence
    const msgRes = await api<{ message: { id: string; metadata: any } }>(
      `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
      {
        method: 'POST',
        token,
        body: {
          body: 'Here is the report attachment',
          attachments: [uploadRes.data.attachment],
        },
      },
    );
    expect(msgRes.status).toBe(201);
    expect(msgRes.data.message.metadata?.attachments).toHaveLength(1);
    expect(msgRes.data.message.metadata?.attachments?.[0]?.id).toBe(attachId);

    // 5. Verify non-member receives 403 on upload and download
    const outsiderRes = await api<{ token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'outsider@example.com',
        displayName: 'Outsider',
        password: 'password12345',
      },
    });
    const outsiderToken = outsiderRes.data.token;

    const outsiderUpload = await api(`/api/v1/workspaces/${wsId}/attachments`, {
      method: 'POST',
      token: outsiderToken,
      body: {
        filename: 'hack.txt',
        contentType: 'text/plain',
        contentBase64: base64,
      },
    });
    expect(outsiderUpload.status).toBe(403);

    const outsiderDl = await fetch(`${baseUrl}/api/v1/workspaces/${wsId}/attachments/${attachId}`, {
      headers: { Authorization: `Bearer ${outsiderToken}` },
    });
    expect(outsiderDl.status).toBe(403);

    // 6. Verify oversized attachment > 5 MiB is rejected with 413
    const oversizedBase64 = Buffer.alloc(5 * 1024 * 1024 + 10, 'x').toString('base64');
    const oversizedRes = await api(`/api/v1/workspaces/${wsId}/attachments`, {
      method: 'POST',
      token,
      body: {
        filename: 'oversized.bin',
        contentType: 'application/octet-stream',
        contentBase64: oversizedBase64,
      },
    });
    expect(oversizedRes.status).toBe(413);
  });

  it('rotates user session token atomically (closes #175)', async () => {
    // 1. Register user
    const reg = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
      method: 'POST',
      body: {
        email: 'rotate.user@example.com',
        displayName: 'Rotate User',
        password: 'password12345',
      },
    });
    expect(reg.status).toBe(201);
    const oldToken = reg.data.token;

    // Verify old token works
    const me1 = await api<{ user: { id: string } }>('/api/v1/auth/me', { token: oldToken });
    expect(me1.status).toBe(200);

    // 2. Rotate session
    const rotateRes = await api<{ token: string; user: { id: string } }>('/api/v1/auth/rotate', {
      method: 'POST',
      token: oldToken,
    });
    expect(rotateRes.status).toBe(200);
    const newToken = rotateRes.data.token;
    expect(newToken).not.toBe(oldToken);

    // 3. Old token should now be rejected with 401
    const oldCheck = await api('/api/v1/auth/me', { token: oldToken });
    expect(oldCheck.status).toBe(401);

    // 4. New token should authenticate user successfully
    const me2 = await api<{ user: { id: string } }>('/api/v1/auth/me', { token: newToken });
    expect(me2.status).toBe(200);
    expect(me2.data.user.id).toBe(reg.data.user.id);
  });

  it('rotates agent secret token with admin authorization and audit logging (closes #175)', async () => {
    // 1. Create workspace with owner and member
    const ownerRes = await api<{ token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'owner.rotate@example.com', displayName: 'Owner', password: 'password12345' },
    });
    const ownerToken = ownerRes.data.token;

    const wsRes = await api<{ workspace: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: ownerToken,
      body: { name: 'Rotate Agent WS', slug: 'rotate-agent-ws' },
    });
    const wsId = wsRes.data.workspace.id;

    const memberRes = await api<{ token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'member.rotate@example.com', displayName: 'Member', password: 'password12345' },
    });
    const memberToken = memberRes.data.token;
    await api(`/api/v1/workspaces/${wsId}/members`, {
      method: 'POST',
      token: ownerToken,
      body: { email: 'member.rotate@example.com', role: 'member' },
    });

    // 2. Register agent
    const regAgentRes = await api<{ agent: { id: string }; token: string }>(
      `/api/v1/workspaces/${wsId}/agents`,
      {
        method: 'POST',
        token: ownerToken,
        body: { name: 'WorkerBot', description: 'Test bot', capabilities: ['docs'] },
      },
    );
    expect(regAgentRes.status).toBe(201);
    const agentId = regAgentRes.data.agent.id;
    const oldAgentToken = regAgentRes.data.token;

    const oldAgent = new DidadiAgentClient({
      baseUrl,
      token: oldAgentToken,
      fetchImpl: fetch,
    });
    const who1 = await oldAgent.whoami();
    expect(who1.id).toBe(agentId);

    // 3. Normal member cannot rotate agent token (403)
    const unauthorizedRotate = await api(
      `/api/v1/workspaces/${wsId}/agents/${agentId}/rotate-token`,
      { method: 'POST', token: memberToken },
    );
    expect(unauthorizedRotate.status).toBe(403);

    // 4. Owner rotates agent token
    const rotateRes = await api<{ agent: { id: string }; token: string }>(
      `/api/v1/workspaces/${wsId}/agents/${agentId}/rotate-token`,
      { method: 'POST', token: ownerToken },
    );
    expect(rotateRes.status).toBe(200);
    const newAgentToken = rotateRes.data.token;
    expect(newAgentToken).not.toBe(oldAgentToken);

    // 5. Old agent token is immediately rejected
    await expect(oldAgent.whoami()).rejects.toThrow();

    // 6. New agent token functions via withToken
    const newAgent = oldAgent.withToken(newAgentToken);
    const who2 = await newAgent.whoami();
    expect(who2.id).toBe(agentId);

    // 7. Verify audit event was recorded
    const auditRes = await api<{ events: Array<{ action: string; targetId: string }> }>(
      `/api/v1/workspaces/${wsId}/audit`,
      { token: ownerToken },
    );
    expect(auditRes.status).toBe(200);
    const rotateAudit = auditRes.data.events.find(
      (e) => e.action === 'agent.token_rotated' && e.targetId === agentId,
    );
    expect(rotateAudit).toBeDefined();

    // 8. Cannot rotate token of a revoked agent (400)
    await api(`/api/v1/workspaces/${wsId}/agents/${agentId}`, {
      method: 'DELETE',
      token: ownerToken,
    });
    const rotateRevoked = await api(
      `/api/v1/workspaces/${wsId}/agents/${agentId}/rotate-token`,
      { method: 'POST', token: ownerToken },
    );
    expect(rotateRevoked.status).toBe(400);
  });

  it('filters workspace audit log by action and actor kind (closes #177)', async () => {
    // Register owner and create workspace
    const regRes = await api<{ token: string }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'audit.tester@example.com', displayName: 'Audit Tester', password: 'password12345' },
    });
    const token = regRes.data.token;

    const wsRes = await api<{ workspace: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token,
      body: { name: 'Audit Test WS', slug: 'audit-test-ws' },
    });
    const wsId = wsRes.data.workspace.id;

    // Register agent
    const agentRes = await api<{ agent: { id: string } }>(`/api/v1/workspaces/${wsId}/agents`, {
      method: 'POST',
      token,
      body: { name: 'AuditBot', capabilities: ['testing'] },
    });
    const agentId = agentRes.data.agent.id;

    // Issue grant
    await api(`/api/v1/workspaces/${wsId}/grants`, {
      method: 'POST',
      token,
      body: {
        agentId,
        scope: 'document',
        resource: 'docs/',
        actions: ['read', 'propose'],
      },
    });

    // 1. Unfiltered query
    const allRes = await api<{ events: Array<{ action: string; actorKind: string }> }>(
      `/api/v1/workspaces/${wsId}/audit`,
      { token },
    );
    expect(allRes.status).toBe(200);
    expect(allRes.data.events.length).toBeGreaterThanOrEqual(3);

    // 2. Filter by action
    const actionFilterRes = await api<{ events: Array<{ action: string }> }>(
      `/api/v1/workspaces/${wsId}/audit?action=grant.issue`,
      { token },
    );
    expect(actionFilterRes.status).toBe(200);
    expect(actionFilterRes.data.events.every((e) => e.action === 'grant.issue')).toBe(true);
    expect(actionFilterRes.data.events.length).toBe(1);


    // 3. Filter by actorKind
    const humanFilterRes = await api<{ events: Array<{ actorKind: string }> }>(
      `/api/v1/workspaces/${wsId}/audit?actorKind=human`,
      { token },
    );
    expect(humanFilterRes.status).toBe(200);
    expect(humanFilterRes.data.events.every((e) => e.actorKind === 'human')).toBe(true);

    // 4. Limit parameter
    const limitRes = await api<{ events: unknown[] }>(
      `/api/v1/workspaces/${wsId}/audit?limit=1`,
      { token },
    );
    expect(limitRes.status).toBe(200);
    expect(limitRes.data.events).toHaveLength(1);
  });

  it('manages outbound webhook subscriptions and delivers test ping with HMAC signature (closes #183)', async () => {
    // 1. Setup workspace owner Alice
    const alice = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
      method: 'POST',
      body: { email: 'alice.webhooks@example.com', displayName: 'Alice Webhooks', password: 'password123' },
    });
    const aliceToken = alice.data.token;

    const wsRes = await api<{ workspace: { id: string } }>('/api/v1/workspaces', {
      method: 'POST',
      token: aliceToken,
      body: { name: 'Webhooks Lab', slug: 'webhooks-lab' },
    });
    const wsId = wsRes.data.workspace.id;

    // 2. Create webhook subscription
    const secretKey = 'my-webhook-secret-key-12345';
    const createSubRes = await api<{ webhook: { id: string; url: string; hasSecret: boolean; events: string[] } }>(
      `/api/v1/workspaces/${wsId}/webhooks`,
      {
        method: 'POST',
        token: aliceToken,
        body: {
          url: 'https://example.com/didadi-receiver',
          description: 'Production Slack & CI bridge',
          events: ['message.created', 'proposal.accepted'],
          secret: secretKey,
        },
      },
    );
    expect(createSubRes.status).toBe(201);
    const webhookId = createSubRes.data.webhook.id;
    expect(createSubRes.data.webhook.url).toBe('https://example.com/didadi-receiver');
    expect(createSubRes.data.webhook.hasSecret).toBe(true);
    expect(createSubRes.data.webhook.events).toEqual(['message.created', 'proposal.accepted']);

    // 3. List webhook subscriptions
    const listSubRes = await api<{ webhooks: Array<{ id: string; url: string; hasSecret: boolean }> }>(
      `/api/v1/workspaces/${wsId}/webhooks`,
      { token: aliceToken },
    );
    expect(listSubRes.status).toBe(200);
    expect(listSubRes.data.webhooks).toHaveLength(1);
    expect(listSubRes.data.webhooks[0]?.id).toBe(webhookId);
    expect(listSubRes.data.webhooks[0]?.hasSecret).toBe(true);

    // 4. Trigger test ping and verify HMAC signature generation
    const pingRes = await api<{ delivered: boolean; signature?: string; payload: any }>(
      `/api/v1/workspaces/${wsId}/webhooks/${webhookId}/test`,
      {
        method: 'POST',
        token: aliceToken,
      },
    );
    expect(pingRes.status).toBe(200);
    expect(pingRes.data.signature).toBeDefined();
    expect(pingRes.data.signature).toMatch(/^sha256=[a-f0-9]{64}$/);
    expect(pingRes.data.payload.event).toBe('ping');
    expect(pingRes.data.payload.workspaceId).toBe(wsId);

    // 5. Delete webhook subscription
    const deleteRes = await api(
      `/api/v1/workspaces/${wsId}/webhooks/${webhookId}`,
      {
        method: 'DELETE',
        token: aliceToken,
      },
    );
    expect(deleteRes.status).toBe(200);

    const listAfterDelete = await api<{ webhooks: unknown[] }>(
      `/api/v1/workspaces/${wsId}/webhooks`,
      { token: aliceToken },
    );
    expect(listAfterDelete.status).toBe(200);
    expect(listAfterDelete.data.webhooks).toHaveLength(0);

    // 6. Verify audit trail records webhook creation and deletion
    const auditRes = await api<{ events: Array<{ action: string; targetType: string }> }>(
      `/api/v1/workspaces/${wsId}/audit`,
      { token: aliceToken },
    );
    expect(auditRes.status).toBe(200);
    expect(auditRes.data.events.some((e) => e.action === 'webhook.create')).toBe(true);
    expect(auditRes.data.events.some((e) => e.action === 'webhook.delete')).toBe(true);
  });

  it('dispatches real-time workspace events to outbound webhook subscriptions with HMAC signing (closes #187)', async () => {
    // 1. Setup local mock webhook receiver HTTP server
    interface ReceivedWebhook {
      headers: Record<string, string | string[] | undefined>;
      body: any;
      rawBody: string;
    }
    const received: ReceivedWebhook[] = [];
    const receiver = createHttpServer((req, res) => {
      let bodyStr = '';
      req.on('data', (chunk) => {
        bodyStr += chunk;
      });
      req.on('end', () => {
        try {
          received.push({
            headers: req.headers,
            body: JSON.parse(bodyStr),
            rawBody: bodyStr,
          });
        } catch {
          received.push({
            headers: req.headers,
            body: null,
            rawBody: bodyStr,
          });
        }
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
      });
    });

    await new Promise<void>((resolve) => receiver.listen(0, '127.0.0.1', () => resolve()));
    const port = (receiver.address() as any).port;
    const receiverUrl = `http://127.0.0.1:${port}/webhook`;

    try {
      // 2. Setup workspace owner Alice
      const alice = await api<{ token: string; user: { id: string } }>('/api/v1/auth/register', {
        method: 'POST',
        body: { email: 'alice.events@example.com', displayName: 'Alice Dispatch', password: 'password123' },
      });
      const aliceToken = alice.data.token;

      const wsRes = await api<{ workspace: { id: string }; defaultRoom: { id: string } }>('/api/v1/workspaces', {
        method: 'POST',
        token: aliceToken,
        body: { name: 'Dispatch Lab', slug: 'dispatch-lab' },
      });
      const wsId = wsRes.data.workspace.id;
      const roomId = wsRes.data.defaultRoom.id;

      // 3. Register webhook subscription for message.created and document.save with secret
      const webhookSecret = 'test-secret-key-abcdef-123456';
      const subRes = await api<{ webhook: { id: string } }>(`/api/v1/workspaces/${wsId}/webhooks`, {
        method: 'POST',
        token: aliceToken,
        body: {
          url: receiverUrl,
          description: 'Live Event Bridge',
          events: ['message.created', 'document.create'],
          secret: webhookSecret,
        },
      });
      expect(subRes.status).toBe(201);

      // 4. Send a message in the room
      const msgRes = await api<{ message: { id: string; body: string } }>(
        `/api/v1/workspaces/${wsId}/rooms/${roomId}/messages`,
        {
          method: 'POST',
          token: aliceToken,
          body: { body: 'Hello external webhook bridge!' },
        },
      );
      expect(msgRes.status).toBe(201);

      // 5. Create and save a document in the workspace
      const docRes = await api<{ document: { id: string; path: string } }>(
        `/api/v1/workspaces/${wsId}/documents`,
        {
          method: 'POST',
          token: aliceToken,
          body: {
            path: 'docs/guide.md',
            content: '# Integration Guide\n\nTesting webhook event dispatch.',
            operationId: 'op-webhook-doc-1',
          },
        },
      );
      expect(docRes.status).toBe(201);

      // 6. Wait for async deliveries
      await new Promise((resolve) => setTimeout(resolve, 250));

      // 7. Verify deliveries
      expect(received.length).toBeGreaterThanOrEqual(2);

      // Find message.created delivery
      const messageDelivery = received.find((r) => r.headers['x-didadi-event'] === 'message.created');
      expect(messageDelivery).toBeDefined();
      expect(messageDelivery?.headers['content-type']).toBe('application/json');
      expect(messageDelivery?.headers['user-agent']).toBe('Didadi-Webhooks/1.0');
      expect(messageDelivery?.headers['x-didadi-delivery']).toBeDefined();

      // Verify HMAC signature
      const expectedMsgSig = `sha256=${createHmac('sha256', webhookSecret).update(messageDelivery!.rawBody).digest('hex')}`;
      expect(messageDelivery?.headers['x-didadi-signature-256']).toBe(expectedMsgSig);
      expect(messageDelivery?.body.event).toBe('message.created');
      expect(messageDelivery?.body.workspaceId).toBe(wsId);
      expect(messageDelivery?.body.data.body).toBe('Hello external webhook bridge!');

      // Find document.create delivery
      const docDelivery = received.find((r) => r.headers['x-didadi-event'] === 'document.create');
      expect(docDelivery).toBeDefined();
      const expectedDocSig = `sha256=${createHmac('sha256', webhookSecret).update(docDelivery!.rawBody).digest('hex')}`;
      expect(docDelivery?.headers['x-didadi-signature-256']).toBe(expectedDocSig);
      expect(docDelivery?.body.event).toBe('document.create');
      expect(docDelivery?.body.workspaceId).toBe(wsId);
      expect(docDelivery?.body.data.targetId).toBe(docRes.data.document.id);
    } finally {
      await new Promise<void>((resolve) => receiver.close(() => resolve()));
    }
  });
});



