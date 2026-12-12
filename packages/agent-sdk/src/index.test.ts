import { describe, expect, it, vi } from 'vitest';
import { DidadiAgentClient, DidadiAgentError } from './index.js';

describe('@didadi/agent-sdk', () => {
  it('sends bearer auth header and parses JSON responses', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ claimed: null }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const client = new DidadiAgentClient({
      baseUrl: 'http://127.0.0.1:4000/',
      token: 'dda_test_token',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const claimed = await client.claimTask();
    expect(claimed).toBeNull();
    expect(mockFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/api/v1/agent/tasks/claim',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer dda_test_token',
        }),
      }),
    );
  });

  it('throws DidadiAgentError on non-2xx responses', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ code: 'FORBIDDEN', message: 'Grant revoked' }), {
        status: 403,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const client = new DidadiAgentClient({
      baseUrl: 'http://127.0.0.1:4000',
      token: 'dda_test',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    await expect(client.whoami()).rejects.toThrow(DidadiAgentError);
  });
});
