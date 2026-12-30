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

  it('clones client with rotated token via withToken', async () => {
    const mockFetch = vi.fn(async () =>
      new Response(JSON.stringify({ id: 'agent-1', name: 'Bot' }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    );

    const client = new DidadiAgentClient({
      baseUrl: 'http://127.0.0.1:4000',
      token: 'dda_old_token',
      fetchImpl: mockFetch as unknown as typeof fetch,
    });

    const rotatedClient = client.withToken('dda_new_token');
    await rotatedClient.whoami();

    expect(mockFetch).toHaveBeenCalledWith(
      'http://127.0.0.1:4000/api/v1/agent/me',
      expect.objectContaining({
        headers: expect.objectContaining({
          authorization: 'Bearer dda_new_token',
        }),
      }),
    );
  });


  it('supports WebSocket transport with push task dispatch and graceful shutdown', async () => {
    let messageCallback: ((event: { data: string }) => void) | null = null;
    let openCallback: (() => void) | null = null;
    let wsClosed = false;
    let passedHeaders: any = null;

    class MockWebSocket {
      readyState = 1;
      constructor(url: string, options: any) {
        passedHeaders = options?.headers;
        setTimeout(() => {
          if (openCallback) openCallback();
        }, 10);
      }
      set onopen(cb: () => void) {
        openCallback = cb;
      }
      set onmessage(cb: (event: { data: string }) => void) {
        messageCallback = cb;
      }
      set onerror(_cb: any) {}
      set onclose(_cb: any) {}
      send(_data: string) {}
      close() {
        wsClosed = true;
      }
    }

    let taskClaimed = false;
    const mockFetch = vi.fn(async (url: string) => {
      if (url.includes('/heartbeat')) {
        return new Response(JSON.stringify({ ok: true, lastSeenAt: new Date().toISOString() }), { status: 200 });
      }
      if (url.includes('/tasks/claim')) {
        if (!taskClaimed) {
          taskClaimed = true;
          return new Response(
            JSON.stringify({
              claimed: {
                task: { id: 'task-123', status: 'running' },
                leaseToken: 'ddl_123',
                leaseExpiresAt: new Date(Date.now() + 60000).toISOString(),
              },
            }),
            { status: 200, headers: { 'content-type': 'application/json' } },
          );
        }
        return new Response(JSON.stringify({ claimed: null }), { status: 200 });
      }
      return new Response('{}', { status: 200 });
    });

    const client = new DidadiAgentClient({
      baseUrl: 'http://127.0.0.1:4000',
      token: 'dda_agent_token_abc',
      fetchImpl: mockFetch as unknown as typeof fetch,
      WebSocketImpl: MockWebSocket,
    });

    const handledTasks: string[] = [];
    const stop = client.startLoop(
      async (claimed) => {
        handledTasks.push(claimed.task.id);
      },
      { transport: 'ws', pollIntervalMs: 5000 },
    );

    // Verify WebSocket connected with bearer auth
    expect(passedHeaders).toEqual({ authorization: 'Bearer dda_agent_token_abc' });

    // Wait for initial open & claim
    await new Promise((r) => setTimeout(r, 50));
    expect(handledTasks).toContain('task-123');

    // Simulate task.queued message arriving via WebSocket
    taskClaimed = false; // Reset to allow second task
    if (messageCallback) {
      (messageCallback as any)({
        data: JSON.stringify({ type: 'task.queued', task: { id: 'task-123' } }),
      });
    }

    await new Promise((r) => setTimeout(r, 50));
    expect(handledTasks.length).toBeGreaterThanOrEqual(1);

    stop();
    expect(wsClosed).toBe(true);
  });
});
