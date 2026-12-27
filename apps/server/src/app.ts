import cors from '@fastify/cors';
import websocket from '@fastify/websocket';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import { ZodError, type ZodTypeAny, z } from 'zod';
import {
  CompleteTaskInputSchema,
  CreateDocumentCommentInputSchema,
  CreateDocumentInputSchema,
  CreateDocumentFromMessagesInputSchema,
  CreateGitRepoBindingSchema,
  CreateGrantInputSchema,
  CreateProposalInputSchema,
  CreateRoomInputSchema,
  CreateWorkspaceInputSchema,
  FailTaskInputSchema,
  LoginInputSchema,
  MarkRoomReadInputSchema,
  MoveDocumentInputSchema,
  RegisterAgentInputSchema,
  RegisterInputSchema,
  ReportTaskProgressInputSchema,
  ResolveCitationInputSchema,
  SaveDocumentInputSchema,
  SearchQuerySchema,
  SendMessageInputSchema,
  UpdateDocumentCommentInputSchema,
  UploadAttachmentInputSchema,
  WorkspaceRoleSchema,
} from '@didadi/protocol';
import type { ServerConfig } from './config.js';
import { AppError } from './errors.js';
import { RealtimeHub } from './realtime/hub.js';
import { DidadiService } from './services/didadi-service.js';

function bearerToken(req: FastifyRequest): string | undefined {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return undefined;
  return header.slice('Bearer '.length).trim();
}

function parseBody<S extends ZodTypeAny>(schema: S, body: unknown): z.output<S> {
  return schema.parse(body);
}

export async function createServer(config: ServerConfig): Promise<{
  app: FastifyInstance;
  service: DidadiService;
  hub: RealtimeHub;
}> {
  const app = Fastify({
    logger: config.nodeEnv !== 'test',
    bodyLimit: config.maxBodySize ?? 1048576,
  });
  const hub = new RealtimeHub();
  const service = new DidadiService({ dataDir: config.dataDir, hub });

  // HTTP security headers per SECURITY.md
  app.addHook('onSend', async (_req, reply) => {
    reply.header('x-content-type-options', 'nosniff');
    reply.header('x-frame-options', 'DENY');
    reply.header('referrer-policy', 'strict-origin-when-cross-origin');
  });

  // Auth rate limiter state
  interface RateLimitEntry {
    count: number;
    resetAt: number;
  }
  const authRateLimits = new Map<string, RateLimitEntry>();
  const rateLimitMax = config.authRateLimitMax ?? 10;
  const rateLimitWindowMs = config.authRateLimitWindowMs ?? 60000;
  const rateLimitEnabled = config.enableRateLimit ?? true;

  // Periodically clean up expired rate-limit entries to prevent memory growth
  const cleanupTimer = rateLimitEnabled
    ? setInterval(() => {
        const now = Date.now();
        for (const [key, entry] of authRateLimits.entries()) {
          if (now > entry.resetAt) {
            authRateLimits.delete(key);
          }
        }
      }, rateLimitWindowMs)
    : undefined;

  if (cleanupTimer) {
    cleanupTimer.unref?.();
    app.addHook('onClose', async () => {
      clearInterval(cleanupTimer);
    });
  }

  function enforceAuthRateLimit(req: FastifyRequest, reply: FastifyReply): boolean {
    if (!rateLimitEnabled) return true;
    const ip = req.ip || '127.0.0.1';
    const route = req.routeOptions?.url || req.url.split('?')[0];
    const key = `${ip}:${route}`;
    const now = Date.now();
    const entry = authRateLimits.get(key);
    if (!entry || now > entry.resetAt) {
      authRateLimits.set(key, { count: 1, resetAt: now + rateLimitWindowMs });
      return true;
    }
    if (entry.count >= rateLimitMax) {
      const retryAfter = Math.max(1, Math.ceil((entry.resetAt - now) / 1000));
      reply.header('Retry-After', retryAfter.toString());
      reply.status(429).send({
        code: 'RATE_LIMIT_EXCEEDED',
        message: 'Too many requests, please try again later.',
      });
      return false;
    }
    entry.count += 1;
    return true;
  }

  await app.register(cors, {
    origin: config.corsOrigin === '*' ? true : config.corsOrigin,
    credentials: true,
  });
  await app.register(websocket);

  app.setErrorHandler((err, _req, reply) => {
    if (err instanceof AppError) {
      return reply.status(err.status).send({
        code: err.code,
        message: err.message,
        ...(err.details ? { details: err.details } : {}),
      });
    }
    if (err instanceof ZodError) {
      return reply.status(400).send({
        code: 'VALIDATION_ERROR',
        message: 'Invalid request payload',
        issues: err.issues,
      });
    }
    const statusCode = (err as { statusCode?: number }).statusCode;
    const errorCode = (err as { code?: string }).code;
    if (statusCode === 413 || errorCode === 'FST_ERR_CTP_BODY_TOO_LARGE') {
      return reply.status(413).send({
        code: 'PAYLOAD_TOO_LARGE',
        message: 'Request body exceeds size limit',
      });
    }
    app.log.error(err);
    return reply.status(500).send({ code: 'INTERNAL_ERROR', message: 'Internal server error' });
  });

  // --- Health ---

  app.get('/health', async () => ({ status: 'ok', service: 'didadi-server', version: '1.0.0-alpha.1' }));

  // --- Auth ---

  app.post('/api/v1/auth/register', async (req, reply) => {
    if (!enforceAuthRateLimit(req, reply)) return;
    const input = parseBody(RegisterInputSchema, req.body);
    return reply.status(201).send(service.register(input));
  });

  app.post('/api/v1/auth/login', async (req, reply) => {
    if (!enforceAuthRateLimit(req, reply)) return;
    const input = parseBody(LoginInputSchema, req.body);
    return service.login(input);
  });

  app.post('/api/v1/auth/logout', async (req) => {
    const token = bearerToken(req);
    if (token) service.logout(token);
    return { ok: true };
  });

  app.get('/api/v1/auth/me', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { user };
  });

  // --- Workspaces & Members ---

  app.post('/api/v1/workspaces', async (req, reply) => {
    const user = service.authenticateUser(bearerToken(req));
    const input = parseBody(CreateWorkspaceInputSchema, req.body);
    const created = await service.createWorkspace(user, input);
    return reply.status(201).send(created);
  });

  app.get('/api/v1/workspaces', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { workspaces: service.listWorkspaces(user) };
  });

  app.get<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/members', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { members: service.listMembers(user, req.params.workspaceId) };
  });

  app.post<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/members', async (req, reply) => {
    const user = service.authenticateUser(bearerToken(req));
    const body = parseBody(
      z.object({ email: z.string().email(), role: WorkspaceRoleSchema.default('member') }),
      req.body,
    );
    const member = service.addHumanMember(user, req.params.workspaceId, body.email, body.role);
    return reply.status(201).send({ member });
  });

  // --- Search ---

  app.get<{
    Params: { workspaceId: string };
    Querystring: { q?: string; scope?: string; limit?: string | number };
  }>('/api/v1/workspaces/:workspaceId/search', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    const query = parseBody(SearchQuerySchema, req.query);
    return service.search(user, req.params.workspaceId, query);
  });

  // --- Rooms & Messages ---

  app.get<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/rooms', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { rooms: service.listRooms(user, req.params.workspaceId) };
  });

  app.post<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/rooms', async (req, reply) => {
    const user = service.authenticateUser(bearerToken(req));
    const input = parseBody(CreateRoomInputSchema, req.body);
    const room = service.createRoom(user, req.params.workspaceId, input);
    return reply.status(201).send({ room });
  });

  app.get<{
    Params: { workspaceId: string; roomId: string };
    Querystring: { threadRootId?: string };
  }>('/api/v1/workspaces/:workspaceId/rooms/:roomId/messages', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return {
      messages: service.listMessages(
        user,
        req.params.workspaceId,
        req.params.roomId,
        req.query.threadRootId,
      ),
    };
  });

  app.post<{ Params: { workspaceId: string; roomId: string } }>(
    '/api/v1/workspaces/:workspaceId/rooms/:roomId/messages',
    async (req, reply) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(SendMessageInputSchema, req.body);
      const result = service.sendMessage(user, req.params.workspaceId, req.params.roomId, input);
      return reply.status(201).send(result);
    },
  );

  app.post<{ Params: { workspaceId: string; roomId: string } }>(
    '/api/v1/workspaces/:workspaceId/rooms/:roomId/read',
    async (req, reply) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = req.body ? parseBody(MarkRoomReadInputSchema, req.body) : {};
      const marker = service.markRoomRead(user, req.params.workspaceId, req.params.roomId, input.messageId);
      return reply.status(200).send({ marker });
    },
  );

  app.get<{ Params: { workspaceId: string; roomId: string } }>(
    '/api/v1/workspaces/:workspaceId/rooms/:roomId/unread',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return service.getRoomUnread(user, req.params.workspaceId, req.params.roomId);
    },
  );

  app.get<{ Params: { workspaceId: string } }>(
    '/api/v1/workspaces/:workspaceId/unread',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return { unread: service.getWorkspaceUnreadSummaries(user, req.params.workspaceId) };
    },
  );

  // --- Attachments ---

  app.post<{ Params: { workspaceId: string } }>(
    '/api/v1/workspaces/:workspaceId/attachments',
    { bodyLimit: 10 * 1024 * 1024 },
    async (req, reply) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(UploadAttachmentInputSchema, req.body);
      const buffer = Buffer.from(input.contentBase64, 'base64');
      if (buffer.length > 5 * 1024 * 1024) {
        return reply.status(413).send({
          statusCode: 413,
          code: 'ATTACHMENT_TOO_LARGE',
          error: 'Payload Too Large',
          message: 'Attachment exceeds maximum allowed size of 5 MiB.',
        });
      }
      const attachment = service.uploadAttachment(
        user,
        req.params.workspaceId,
        input.filename,
        input.contentType,
        buffer,
      );
      return reply.status(201).send({ attachment });
    },
  );

  app.get<{ Params: { workspaceId: string; attachmentId: string } }>(
    '/api/v1/workspaces/:workspaceId/attachments/:attachmentId',
    async (req, reply) => {
      const user = service.authenticateUser(bearerToken(req));
      const { attachment, buffer } = service.getAttachment(
        user,
        req.params.workspaceId,
        req.params.attachmentId,
      );
      const safeFilename = attachment.filename.replace(/["\r\n]/g, '_');
      return reply
        .header('Content-Type', attachment.contentType)
        .header('Content-Disposition', `attachment; filename="${safeFilename}"`)
        .header('X-Content-Type-Options', 'nosniff')
        .header('Content-Length', attachment.byteSize)
        .send(buffer);
    },
  );

  // --- Documents ---

  app.get<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/documents', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { documents: service.listDocuments(user, req.params.workspaceId) };
  });

  app.post<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/documents', async (req, reply) => {
    const user = service.authenticateUser(bearerToken(req));
    const input = parseBody(CreateDocumentInputSchema, req.body);
    const document = await service.createDocument(user, req.params.workspaceId, input);
    return reply.status(201).send({ document });
  });

  app.post<{ Params: { workspaceId: string } }>(
    '/api/v1/workspaces/:workspaceId/documents/from-messages',
    async (req, reply) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(CreateDocumentFromMessagesInputSchema, req.body);
      const document = await service.createDocumentFromMessages(user, req.params.workspaceId, input);
      return reply.status(201).send({ document });
    },
  );

  app.get<{
    Params: { workspaceId: string; documentId: string };
    Querystring: { commit?: string };
  }>('/api/v1/workspaces/:workspaceId/documents/:documentId', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    const document = await service.readDocument(
      user,
      req.params.workspaceId,
      req.params.documentId,
      req.query.commit,
    );
    return { document };
  });

  app.put<{ Params: { workspaceId: string; documentId: string } }>(
    '/api/v1/workspaces/:workspaceId/documents/:documentId',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(SaveDocumentInputSchema, req.body);
      const document = await service.saveDocument(
        user,
        req.params.workspaceId,
        req.params.documentId,
        input,
      );
      return { document };
    },
  );

  app.post<{ Params: { workspaceId: string; documentId: string } }>(
    '/api/v1/workspaces/:workspaceId/documents/:documentId/move',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(MoveDocumentInputSchema, req.body);
      const document = await service.moveDocument(
        user,
        req.params.workspaceId,
        req.params.documentId,
        input,
      );
      return { document };
    },
  );

  app.get<{ Params: { workspaceId: string; documentId: string } }>(
    '/api/v1/workspaces/:workspaceId/documents/:documentId/history',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      const revisions = await service.documentHistory(
        user,
        req.params.workspaceId,
        req.params.documentId,
      );
      return { revisions };
    },
  );

  // --- Document Comments ---

  app.get<{ Params: { workspaceId: string; documentId: string } }>(
    '/api/v1/workspaces/:workspaceId/documents/:documentId/comments',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return {
        comments: service.listDocumentComments(
          user,
          req.params.workspaceId,
          req.params.documentId,
        ),
      };
    },
  );

  app.post<{ Params: { workspaceId: string; documentId: string } }>(
    '/api/v1/workspaces/:workspaceId/documents/:documentId/comments',
    async (req, reply) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(CreateDocumentCommentInputSchema, req.body);
      const result = await service.createDocumentComment(
        user,
        req.params.workspaceId,
        req.params.documentId,
        input,
      );
      return reply.status(201).send(result);
    },
  );

  app.patch<{ Params: { workspaceId: string; documentId: string; commentId: string } }>(
    '/api/v1/workspaces/:workspaceId/documents/:documentId/comments/:commentId',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(UpdateDocumentCommentInputSchema, req.body);
      const comment = service.updateDocumentComment(
        user,
        req.params.workspaceId,
        req.params.documentId,
        req.params.commentId,
        input,
      );
      return { comment };
    },
  );

  // --- Proposals ---

  app.get<{
    Params: { workspaceId: string };
    Querystring: { documentId?: string };
  }>('/api/v1/workspaces/:workspaceId/proposals', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return {
      proposals: service.listProposals(user, req.params.workspaceId, req.query.documentId),
    };
  });

  app.post<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/proposals', async (req, reply) => {
    const user = service.authenticateUser(bearerToken(req));
    const input = parseBody(CreateProposalInputSchema, req.body);
    const proposal = await service.createProposalAsHuman(user, req.params.workspaceId, input);
    return reply.status(201).send({ proposal });
  });

  app.post<{ Params: { workspaceId: string; proposalId: string } }>(
    '/api/v1/workspaces/:workspaceId/proposals/:proposalId/accept',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return service.acceptProposal(user, req.params.workspaceId, req.params.proposalId);
    },
  );

  app.post<{ Params: { workspaceId: string; proposalId: string } }>(
    '/api/v1/workspaces/:workspaceId/proposals/:proposalId/reject',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return { proposal: service.rejectProposal(user, req.params.workspaceId, req.params.proposalId) };
    },
  );

  // --- Agents, Grants, Tasks & Audit ---

  app.get<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/agents', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { agents: service.listAgents(user, req.params.workspaceId) };
  });

  app.post<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/agents', async (req, reply) => {
    const user = service.authenticateUser(bearerToken(req));
    const input = parseBody(RegisterAgentInputSchema, req.body);
    return reply.status(201).send(service.registerAgent(user, req.params.workspaceId, input));
  });

  app.delete<{ Params: { workspaceId: string; agentId: string } }>(
    '/api/v1/workspaces/:workspaceId/agents/:agentId',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return { agent: service.revokeAgent(user, req.params.workspaceId, req.params.agentId) };
    },
  );

  app.get<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/grants', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { grants: service.listGrants(user, req.params.workspaceId) };
  });

  app.post<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/grants', async (req, reply) => {
    const user = service.authenticateUser(bearerToken(req));
    const input = parseBody(CreateGrantInputSchema, req.body);
    return reply.status(201).send({ grant: service.createGrant(user, req.params.workspaceId, input) });
  });

  app.delete<{ Params: { workspaceId: string; grantId: string } }>(
    '/api/v1/workspaces/:workspaceId/grants/:grantId',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return { grant: service.revokeGrant(user, req.params.workspaceId, req.params.grantId) };
    },
  );

  app.get<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/tasks', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { tasks: service.listTasks(user, req.params.workspaceId) };
  });

  app.post<{ Params: { workspaceId: string; taskId: string } }>(
    '/api/v1/workspaces/:workspaceId/tasks/:taskId/cancel',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return { task: service.cancelTask(user, req.params.workspaceId, req.params.taskId) };
    },
  );

  app.get<{ Params: { workspaceId: string } }>('/api/v1/workspaces/:workspaceId/audit', async (req) => {
    const user = service.authenticateUser(bearerToken(req));
    return { events: service.listAuditEvents(user, req.params.workspaceId) };
  });

  // --- External Git Repositories ---

  app.get<{ Params: { workspaceId: string } }>(
    '/api/v1/workspaces/:workspaceId/repos',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      return { repos: service.listGitRepoBindings(user, req.params.workspaceId) };
    },
  );

  app.post<{ Params: { workspaceId: string } }>(
    '/api/v1/workspaces/:workspaceId/repos',
    async (req, reply) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(CreateGitRepoBindingSchema, req.body);
      const repo = service.createGitRepoBinding(user, req.params.workspaceId, input);
      return reply.status(201).send({ repo });
    },
  );

  app.get<{
    Params: { workspaceId: string; repoId: string };
    Querystring: { commitSha: string; path: string; lineStart?: string | number; lineEnd?: string | number };
  }>(
    '/api/v1/workspaces/:workspaceId/repos/:repoId/cite',
    async (req) => {
      const user = service.authenticateUser(bearerToken(req));
      const input = parseBody(ResolveCitationInputSchema, req.query);
      const citation = await service.resolveCodeCitation(
        user,
        req.params.workspaceId,
        req.params.repoId,
        input,
      );
      return { citation };
    },
  );

  // --- External Agent Runtime Gateway ---

  app.get('/api/v1/agent/me', async (req) => service.authenticateAgent(bearerToken(req)));

  app.post('/api/v1/agent/heartbeat', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    return service.agentHeartbeat(agent);
  });

  app.post('/api/v1/agent/tasks/claim', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    return { claimed: service.claimTask(agent) };
  });

  app.post<{ Params: { taskId: string } }>('/api/v1/agent/tasks/:taskId/progress', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    const input = parseBody(ReportTaskProgressInputSchema, req.body);
    return service.reportTaskProgress(agent, req.params.taskId, input);
  });

  app.post<{ Params: { taskId: string } }>('/api/v1/agent/tasks/:taskId/complete', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    const input = parseBody(CompleteTaskInputSchema, req.body);
    return service.completeTask(agent, req.params.taskId, input);
  });

  app.post<{ Params: { taskId: string } }>('/api/v1/agent/tasks/:taskId/fail', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    const input = parseBody(FailTaskInputSchema, req.body);
    return service.failTask(agent, req.params.taskId, input);
  });

  app.get<{ Params: { documentId: string } }>('/api/v1/agent/documents/:documentId', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    return service.readDocumentAsAgent(agent, req.params.documentId);
  });

  app.get('/api/v1/agent/repos', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    return { repos: service.listGitRepoBindingsAsAgent(agent) };
  });

  app.get<{ Params: { repoId: string } }>('/api/v1/agent/repos/:repoId', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    return { repo: service.getGitRepoBindingAsAgent(agent, req.params.repoId) };
  });

  app.get<{ Params: { repoId: string }; Querystring: { path?: string; commit?: string } }>(
    '/api/v1/agent/repos/:repoId/file',
    async (req) => {
      const agent = service.authenticateAgent(bearerToken(req));
      const path = req.query.path ?? '';
      return service.readRepoFileAsAgent(agent, req.params.repoId, path, req.query.commit);
    },
  );

  app.get('/api/v1/agent/rooms', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    return { rooms: service.listRoomsAsAgent(agent) };
  });

  app.get<{ Params: { roomId: string }; Querystring: { limit?: string } }>(
    '/api/v1/agent/rooms/:roomId/messages',
    async (req) => {
      const agent = service.authenticateAgent(bearerToken(req));
      const limit = req.query.limit ? Number.parseInt(req.query.limit, 10) : 50;
      return { messages: service.listRoomMessagesAsAgent(agent, req.params.roomId, limit) };
    },
  );

  app.post<{ Params: { roomId: string } }>(
    '/api/v1/agent/rooms/:roomId/messages',
    async (req, reply) => {
      const agent = service.authenticateAgent(bearerToken(req));
      const input = parseBody(SendMessageInputSchema, req.body);
      const message = service.postMessageAsAgent(agent, req.params.roomId, input);
      return reply.status(201).send({ message });
    },
  );

  app.get<{ Querystring: { status?: string } }>('/api/v1/agent/tasks', async (req) => {
    const agent = service.authenticateAgent(bearerToken(req));
    return { tasks: service.listTasksAsAgent(agent, req.query.status) };
  });
  app.post('/api/v1/agent/proposals', async (req, reply) => {
    const agent = service.authenticateAgent(bearerToken(req));
    const input = parseBody(CreateProposalInputSchema, req.body);
    const proposal = await service.createProposalAsAgent(agent, input);
    return reply.status(201).send(proposal);
  });

  app.post<{ Params: { documentId: string } }>(
    '/api/v1/agent/documents/:documentId/comments',
    async (req, reply) => {
      const agent = service.authenticateAgent(bearerToken(req));
      const input = parseBody(CreateDocumentCommentInputSchema, req.body);
      const comment = await service.createDocumentCommentAsAgent(agent, req.params.documentId, input);
      return reply.status(201).send(comment);
    },
  );

  // --- Realtime WebSocket ---

  app.get<{ Querystring: { workspaceId?: string; token?: string } }>(
    '/ws',
    { websocket: true },
    (socket, req) => {
      const workspaceId = req.query.workspaceId;
      const token = req.query.token ?? bearerToken(req);
      try {
        const user = service.authenticateUser(token);
        if (!workspaceId) {
          socket.close(1008, 'workspaceId required');
          return;
        }
        service.listRooms(user, workspaceId);
        const unsubscribe = hub.subscribe(workspaceId, socket);
        socket.on('close', unsubscribe);
      } catch {
        socket.close(1008, 'unauthorized');
      }
    },
  );

  // --- Agent WebSocket for Task Push Dispatch ---

  app.get(
    '/api/v1/agent/ws',
    { websocket: true },
    (socket, req) => {
      // Must authenticate strictly via Authorization: Bearer header, never token query
      const token = bearerToken(req);
      if (!token) {
        socket.close(1008, 'Authorization header required');
        return;
      }
      try {
        const agent = service.authenticateAgent(token);
        service.agentHeartbeat(agent);
        const unsubscribe = hub.subscribeAgent(agent.id, socket);

        socket.on('close', () => {
          unsubscribe();
        });

        socket.on('message', (raw: unknown) => {
          try {
            const data = JSON.parse(String(raw));
            if (data.type === 'ping' || data.type === 'heartbeat') {
              service.agentHeartbeat(agent);
              socket.send(JSON.stringify({ type: 'pong' }));
            }
          } catch {
            // ignore non-json frames
          }
        });
      } catch {
        socket.close(1008, 'unauthorized');
      }
    },
  );

  return { app, service, hub };
}
