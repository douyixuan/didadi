import { describe, expect, it } from 'vitest';
import {
  CreateWorkspaceInputSchema,
  CreateGrantInputSchema,
  CreateGitRepoBindingSchema,
  CodeCitationSchema,
  GitRepoBindingSchema,
  AgentRepoFileSchema,
  MarkRoomReadInputSchema,
  RealtimeEventSchema,
  ResolveCitationInputSchema,
  RoomReadMarkerSchema,
  SearchQuerySchema,
  SearchResultsSchema,
  SendMessageInputSchema,
  CreateRepoProposalInputSchema,
  RepoProposalSchema,
  ReviewRepoProposalInputSchema,
  CreateWebhookSubscriptionInputSchema,
  WebhookSubscriptionSchema,
} from './index.js';

describe('@didadi/protocol schemas', () => {
  it('validates workspace slug rules', () => {
    expect(CreateWorkspaceInputSchema.safeParse({ name: 'Didadi Core', slug: 'didadi-core' }).success).toBe(true);
    expect(CreateWorkspaceInputSchema.safeParse({ name: 'Bad', slug: 'Bad_Slug!' }).success).toBe(false);
  });

  it('defaults mentions to empty array in SendMessageInputSchema', () => {
    const parsed = SendMessageInputSchema.parse({ body: 'Hello world' });
    expect(parsed.mentions).toEqual([]);
  });

  it('validates scoped grant actions', () => {
    const valid = CreateGrantInputSchema.safeParse({
      agentId: '550e8400-e29b-41d4-a716-446655440000',
      scope: 'document',
      resource: 'docs/spec.md',
      actions: ['read', 'propose'],
    });
    expect(valid.success).toBe(true);
  });

  it('parses discriminated realtime events', () => {
    const event = RealtimeEventSchema.parse({
      type: 'agent.presence',
      workspaceId: '550e8400-e29b-41d4-a716-446655440000',
      agentId: '550e8400-e29b-41d4-a716-446655440001',
      online: true,
    });
    expect(event.type).toBe('agent.presence');
  });

  it('validates search query and search results schemas', () => {
    const query = SearchQuerySchema.parse({ q: 'architecture' });
    expect(query.scope).toBe('all');
    expect(query.limit).toBe(20);

    const results = SearchResultsSchema.parse({
      query: 'architecture',
      scope: 'all',
      total: 1,
      messages: [
        {
          type: 'message',
          roomId: '550e8400-e29b-41d4-a716-446655440000',
          messageId: '550e8400-e29b-41d4-a716-446655440001',
          senderName: 'Alice',
          body: 'Check out the architecture doc',
          snippet: 'Check out the architecture doc',
          createdAt: new Date().toISOString(),
        },
      ],
      documents: [],
    });
    expect(results.total).toBe(1);
  });

  it('validates replyToMessageId in SendMessageInputSchema and MessageSchema', () => {
    const input = SendMessageInputSchema.parse({
      body: 'Quoting previous',
      replyToMessageId: '550e8400-e29b-41d4-a716-446655440000',
    });
    expect(input.replyToMessageId).toBe('550e8400-e29b-41d4-a716-446655440000');
  });

  it('validates external Git repo binding schemas', () => {
    const valid = CreateGitRepoBindingSchema.safeParse({
      name: 'didadi-core',
      remoteUrl: 'https://github.com/douyixuan/didadi.git',
      provider: 'github',
      defaultBranch: 'main',
      authType: 'pat',
      secretToken: 'ghp_secrettoken12345',
    });
    expect(valid.success).toBe(true);

    const invalidUrl = CreateGitRepoBindingSchema.safeParse({
      name: 'invalid',
      remoteUrl: 'not-a-url',
    });
    expect(invalidUrl.success).toBe(false);

    const binding = GitRepoBindingSchema.parse({
      id: '550e8400-e29b-41d4-a716-446655440000',
      workspaceId: '550e8400-e29b-41d4-a716-446655440001',
      name: 'didadi-core',
      remoteUrl: 'https://github.com/douyixuan/didadi.git',
      provider: 'github',
      defaultBranch: 'main',
      authType: 'pat',
      hasSecret: true,
      createdBy: '550e8400-e29b-41d4-a716-446655440002',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(binding.hasSecret).toBe(true);
    expect(binding.provider).toBe('github');
  });

  it('validates room read marker schemas', () => {
    const valid = MarkRoomReadInputSchema.safeParse({});
    expect(valid.success).toBe(true);

    const withMsg = MarkRoomReadInputSchema.safeParse({ messageId: '550e8400-e29b-41d4-a716-446655440000' });
    expect(withMsg.success).toBe(true);

    const marker = RoomReadMarkerSchema.parse({
      workspaceId: '550e8400-e29b-41d4-a716-446655440000',
      roomId: '550e8400-e29b-41d4-a716-446655440001',
      userId: '550e8400-e29b-41d4-a716-446655440002',
      lastReadMessageId: '550e8400-e29b-41d4-a716-446655440003',
      unreadCount: 0,
      updatedAt: new Date().toISOString(),
    });
    expect(marker.unreadCount).toBe(0);
  });

  it('validates code citation and resolve citation input schemas', () => {
    const input = ResolveCitationInputSchema.parse({
      commitSha: 'e11c7377ae7609b764ddf8fc553715e0390a44b0',
      path: 'packages/protocol/src/index.ts',
      lineStart: 10,
      lineEnd: 25,
    });
    expect(input.lineStart).toBe(10);
    expect(input.lineEnd).toBe(25);

    const citation = CodeCitationSchema.parse({
      repoId: '550e8400-e29b-41d4-a716-446655440000',
      repoName: 'didadi-core',
      commitSha: 'e11c7377ae7609b764ddf8fc553715e0390a44b0',
      path: 'packages/protocol/src/index.ts',
      lineStart: 10,
      lineEnd: 15,
      totalLines: 100,
      content: 'line1\nline2\nline3',
      snippet: 'line2',
      permalink: '550e8400-e29b-41d4-a716-446655440000:e11c7377ae7609b764ddf8fc553715e0390a44b0:packages/protocol/src/index.ts#L10-L15',
    });
    expect(citation.snippet).toBe('line2');
    expect(citation.permalink).toContain('#L10-L15');
  });

  it('validates AgentRepoFileSchema', () => {
    const valid = AgentRepoFileSchema.parse({
      repoId: '550e8400-e29b-41d4-a716-446655440000',
      path: 'docs/spec.md',
      commitSha: 'a'.repeat(40),
      blobSha: 'b'.repeat(40),
      content: '# Spec\nDetails',
    });
    expect(valid.path).toBe('docs/spec.md');
    expect(valid.commitSha).toHaveLength(40);
  });

  it('validates RepoProposal schemas for elevated Agent PR proposals', () => {
    const input = CreateRepoProposalInputSchema.parse({
      branchName: 'feat/awesome-agent-task',
      targetBranch: 'main',
      title: 'feat: add automated healthcheck',
      summary: 'Propose automated healthcheck endpoint for repository monitoring.',
      changes: [
        {
          path: 'src/health.ts',
          content: 'export const health = () => true;',
        },
      ],
    });
    expect(input.branchName).toBe('feat/awesome-agent-task');
    expect(input.changes).toHaveLength(1);

    const proposal = RepoProposalSchema.parse({
      id: '550e8400-e29b-41d4-a716-446655440000',
      workspaceId: '550e8400-e29b-41d4-a716-446655440001',
      repoId: '550e8400-e29b-41d4-a716-446655440002',
      authorKind: 'agent',
      authorId: '550e8400-e29b-41d4-a716-446655440003',
      authorName: 'PRBot',
      branchName: 'feat/awesome-agent-task',
      targetBranch: 'main',
      title: input.title,
      summary: input.summary,
      changes: input.changes,
      status: 'open',
      reviewedBy: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(proposal.status).toBe('open');

    const review = ReviewRepoProposalInputSchema.parse({
      decision: 'accept',
      note: 'Looks solid, approving PR proposal.',
    });
    expect(review.decision).toBe('accept');
  });

  it('validates WebhookSubscription schemas', () => {
    const input = CreateWebhookSubscriptionInputSchema.parse({
      url: 'https://example.com/webhooks/didadi',
      description: 'Slack bridge integration',
      events: ['message.created', 'proposal.accepted'],
      secret: 'super-secret-webhook-key-12345',
    });
    expect(input.url).toBe('https://example.com/webhooks/didadi');
    expect(input.events).toEqual(['message.created', 'proposal.accepted']);

    const sub = WebhookSubscriptionSchema.parse({
      id: '550e8400-e29b-41d4-a716-446655440000',
      workspaceId: '550e8400-e29b-41d4-a716-446655440001',
      url: input.url,
      description: input.description ?? null,
      events: input.events,
      hasSecret: true,
      active: true,
      createdBy: '550e8400-e29b-41d4-a716-446655440002',
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    });
    expect(sub.hasSecret).toBe(true);
    expect(sub.active).toBe(true);
  });
});
