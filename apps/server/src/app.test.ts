import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DidadiAgentClient, DidadiAgentError } from '@didadi/agent-sdk';
import { createServer } from './app.js';
import { loadConfig } from './config.js';

describe('Didadi v1 end-to-end vertical slice', () => {
  let dataDir: string;
  let baseUrl: string;
  let closeServer: () => Promise<void>;

  beforeEach(async () => {
    dataDir = await mkdtemp(join(tmpdir(), 'didadi-server-e2e-'));
    const { app } = await createServer({
      port: 0,
      host: '127.0.0.1',
      nodeEnv: 'test',
      dataDir,
      corsOrigin: '*',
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
});
