import { PassThrough } from 'node:stream';
import { describe, expect, it, vi } from 'vitest';
import { DidadiAgentClient, DidadiAgentError } from '@didadi/agent-sdk';
import { DidadiMcpServer } from './server.js';
import { DIDADI_MCP_TOOLS } from './tools.js';

describe('DidadiMcpServer', () => {
  function createMockClient() {
    return {
      listRooms: vi.fn(),
      readRoomMessages: vi.fn(),
      postMessage: vi.fn(),
      readDocument: vi.fn(),
      listTasks: vi.fn(),
      claimTask: vi.fn(),
      submitProposal: vi.fn(),
    } as unknown as DidadiAgentClient;
  }

  it('handles initialize request according to MCP specification', async () => {
    const client = createMockClient();
    const server = new DidadiMcpServer({ client });

    const res = await server.handleMessage({
      jsonrpc: '2.0',
      id: 1,
      method: 'initialize',
      params: { protocolVersion: '2024-11-05' },
    });

    expect(res).toEqual({
      jsonrpc: '2.0',
      id: 1,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: {
          name: '@didadi/mcp-server',
          version: '1.0.0-alpha.1',
        },
      },
    });
  });

  it('handles ping request', async () => {
    const client = createMockClient();
    const server = new DidadiMcpServer({ client });

    const res = await server.handleMessage({
      jsonrpc: '2.0',
      id: 2,
      method: 'ping',
    });

    expect(res).toEqual({
      jsonrpc: '2.0',
      id: 2,
      result: {},
    });
  });

  it('handles tools/list and returns all 7 tools with valid schemas', async () => {
    const client = createMockClient();
    const server = new DidadiMcpServer({ client });

    const res = await server.handleMessage({
      jsonrpc: '2.0',
      id: 3,
      method: 'tools/list',
    });

    expect(res?.result).toHaveProperty('tools');
    const tools = (res?.result as { tools: typeof DIDADI_MCP_TOOLS }).tools;
    expect(tools).toHaveLength(7);

    const names = tools.map((t) => t.name);
    expect(names).toContain('list_rooms');
    expect(names).toContain('read_room_messages');
    expect(names).toContain('post_message');
    expect(names).toContain('read_document');
    expect(names).toContain('list_tasks');
    expect(names).toContain('claim_task');
    expect(names).toContain('submit_proposal');
  });

  it('handles tools/call for list_rooms and read_room_messages', async () => {
    const client = createMockClient();
    (client.listRooms as any).mockResolvedValue([
      { id: 'room-1', name: 'general', kind: 'channel' },
    ]);
    (client.readRoomMessages as any).mockResolvedValue([
      { id: 'msg-1', body: 'Hello room', senderName: 'Alice' },
    ]);

    const server = new DidadiMcpServer({ client });

    const listRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'list_rooms', arguments: {} },
    });
    expect(client.listRooms).toHaveBeenCalledTimes(1);
    expect((listRes?.result as any).content[0].text).toContain('general');

    const msgRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 5,
      method: 'tools/call',
      params: { name: 'read_room_messages', arguments: { roomId: 'room-1', limit: 10 } },
    });
    expect(client.readRoomMessages).toHaveBeenCalledWith('room-1', 10);
    expect((msgRes?.result as any).content[0].text).toContain('Hello room');
  });

  it('handles tools/call for post_message, read_document, and tasks', async () => {
    const client = createMockClient();
    (client.postMessage as any).mockResolvedValue({ id: 'msg-2', body: 'Agent response' });
    (client.readDocument as any).mockResolvedValue({ id: 'doc-1', path: 'docs/spec.md', content: '# Spec' });
    (client.listTasks as any).mockResolvedValue([{ id: 'task-1', title: 'Refactor' }]);
    (client.claimTask as any).mockResolvedValue({ id: 'task-1', leaseToken: 'lease-123' });
    (client.submitProposal as any).mockResolvedValue({ id: 'prop-1', status: 'open' });

    const server = new DidadiMcpServer({ client });

    // post_message
    const postRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 6,
      method: 'tools/call',
      params: { name: 'post_message', arguments: { roomId: 'room-1', body: 'Agent response' } },
    });
    expect(client.postMessage).toHaveBeenCalledWith('room-1', {
      body: 'Agent response',
      replyToMessageId: undefined,
      threadRootId: undefined,
    });
    expect((postRes?.result as any).content[0].text).toContain('Agent response');

    // read_document
    const docRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 7,
      method: 'tools/call',
      params: { name: 'read_document', arguments: { documentId: 'doc-1' } },
    });
    expect(client.readDocument).toHaveBeenCalledWith('doc-1');
    expect((docRes?.result as any).content[0].text).toContain('# Spec');

    // list_tasks
    await server.handleMessage({
      jsonrpc: '2.0',
      id: 8,
      method: 'tools/call',
      params: { name: 'list_tasks', arguments: { status: 'queued' } },
    });
    expect(client.listTasks).toHaveBeenCalledWith('queued');

    // claim_task
    const claimRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 9,
      method: 'tools/call',
      params: { name: 'claim_task', arguments: {} },
    });
    expect(client.claimTask).toHaveBeenCalled();
    expect((claimRes?.result as any).content[0].text).toContain('lease-123');

    // submit_proposal
    const propRes = await server.handleMessage({
      jsonrpc: '2.0',
      id: 10,
      method: 'tools/call',
      params: {
        name: 'submit_proposal',
        arguments: {
          documentId: 'doc-1',
          baseBlob: 'a'.repeat(40),
          proposedContent: '# New Spec',
          summary: 'Update specification',
        },
      },
    });
    expect(client.submitProposal).toHaveBeenCalledWith({
      documentId: 'doc-1',
      baseBlob: 'a'.repeat(40),
      proposedContent: '# New Spec',
      summary: 'Update specification',
      taskId: undefined,
    });
    expect((propRes?.result as any).content[0].text).toContain('prop-1');
  });

  it('captures DidadiAgentError with isError: true', async () => {
    const client = createMockClient();
    (client.readDocument as any).mockRejectedValue(
      new DidadiAgentError(403, 'GRANT_REQUIRED', 'Agent lacks active grant'),
    );

    const server = new DidadiMcpServer({ client });

    const res = await server.handleMessage({
      jsonrpc: '2.0',
      id: 11,
      method: 'tools/call',
      params: { name: 'read_document', arguments: { documentId: 'doc-locked' } },
    });

    expect(res?.result).toEqual({
      content: [{ type: 'text', text: 'Didadi Error (403 GRANT_REQUIRED): Agent lacks active grant' }],
      isError: true,
    });
  });

  it('returns JSON-RPC error codes for unknown methods or invalid requests', async () => {
    const client = createMockClient();
    const server = new DidadiMcpServer({ client });

    const unknownMethod = await server.handleMessage({
      jsonrpc: '2.0',
      id: 12,
      method: 'non_existent_method',
    });
    expect(unknownMethod?.error?.code).toBe(-32601);

    const invalidReq = await server.handleMessage('not-an-object');
    expect(invalidReq?.error?.code).toBe(-32600);
  });

  it('runs line-based stdio loop over streams', async () => {
    const client = createMockClient();
    const server = new DidadiMcpServer({ client });

    const input = new PassThrough();
    const output = new PassThrough();
    const stop = server.startStdio(input, output);

    const outputData: string[] = [];
    output.on('data', (chunk) => {
      outputData.push(chunk.toString());
    });

    input.write(JSON.stringify({ jsonrpc: '2.0', id: 's1', method: 'ping' }) + '\n');

    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(outputData.length).toBeGreaterThan(0);
    const parsed = JSON.parse(outputData[0]!.trim());
    expect(parsed.id).toBe('s1');
    expect(parsed.result).toEqual({});

    stop();
  });
});
