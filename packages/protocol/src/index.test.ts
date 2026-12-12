import { describe, expect, it } from 'vitest';
import {
  CreateWorkspaceInputSchema,
  CreateGrantInputSchema,
  RealtimeEventSchema,
  SendMessageInputSchema,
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
});
