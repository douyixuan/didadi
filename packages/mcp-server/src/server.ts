import { createInterface } from 'node:readline';
import type { Readable, Writable } from 'node:stream';
import { DidadiAgentClient, DidadiAgentError } from '@didadi/agent-sdk';
import { DIDADI_MCP_TOOLS } from './tools.js';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export interface DidadiMcpServerOptions {
  client: DidadiAgentClient;
  serverName?: string;
  serverVersion?: string;
}

export class DidadiMcpServer {
  private readonly client: DidadiAgentClient;
  private readonly serverName: string;
  private readonly serverVersion: string;

  constructor(options: DidadiMcpServerOptions) {
    this.client = options.client;
    this.serverName = options.serverName ?? '@didadi/mcp-server';
    this.serverVersion = options.serverVersion ?? '1.0.0-alpha.1';
  }

  async handleMessage(raw: unknown): Promise<JsonRpcResponse | null> {
    if (!raw || typeof raw !== 'object') {
      return {
        jsonrpc: '2.0',
        id: null,
        error: { code: -32600, message: 'Invalid Request: payload must be an object' },
      };
    }

    const req = raw as Partial<JsonRpcRequest>;
    if (req.jsonrpc !== '2.0' || typeof req.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: req.id ?? null,
        error: { code: -32600, message: 'Invalid JSON-RPC 2.0 request' },
      };
    }

    const id = req.id ?? null;

    // Handle notifications (no id)
    if (req.id === undefined) {
      if (req.method === 'notifications/initialized') {
        return null;
      }
      return null;
    }

    switch (req.method) {
      case 'initialize': {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            protocolVersion: '2024-11-05',
            capabilities: {
              tools: {},
            },
            serverInfo: {
              name: this.serverName,
              version: this.serverVersion,
            },
          },
        };
      }

      case 'ping': {
        return {
          jsonrpc: '2.0',
          id,
          result: {},
        };
      }

      case 'tools/list': {
        return {
          jsonrpc: '2.0',
          id,
          result: {
            tools: DIDADI_MCP_TOOLS,
          },
        };
      }

      case 'tools/call': {
        const params = req.params as { name?: string; arguments?: Record<string, unknown> } | undefined;
        if (!params || typeof params.name !== 'string') {
          return {
            jsonrpc: '2.0',
            id,
            error: { code: -32602, message: 'Invalid params: name required' },
          };
        }

        const toolResult = await this.executeTool(params.name, params.arguments ?? {});
        return {
          jsonrpc: '2.0',
          id,
          result: toolResult,
        };
      }

      default: {
        return {
          jsonrpc: '2.0',
          id,
          error: { code: -32601, message: `Method not found: ${req.method}` },
        };
      }
    }
  }

  private async executeTool(
    name: string,
    args: Record<string, unknown>,
  ): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
    try {
      switch (name) {
        case 'list_rooms': {
          const rooms = await this.client.listRooms();
          return {
            content: [{ type: 'text', text: JSON.stringify(rooms, null, 2) }],
          };
        }

        case 'read_room_messages': {
          const roomId = String(args.roomId ?? '');
          if (!roomId) throw new Error('roomId parameter is required');
          const limit = typeof args.limit === 'number' ? args.limit : undefined;
          const messages = await this.client.readRoomMessages(roomId, limit);
          return {
            content: [{ type: 'text', text: JSON.stringify(messages, null, 2) }],
          };
        }

        case 'post_message': {
          const roomId = String(args.roomId ?? '');
          const body = String(args.body ?? '');
          if (!roomId) throw new Error('roomId parameter is required');
          if (!body) throw new Error('body parameter is required');
          const replyToMessageId = typeof args.replyToMessageId === 'string' ? args.replyToMessageId : undefined;
          const threadRootId = typeof args.threadRootId === 'string' ? args.threadRootId : undefined;
          const message = await this.client.postMessage(roomId, {
            body,
            replyToMessageId,
            threadRootId,
          });
          return {
            content: [{ type: 'text', text: JSON.stringify(message, null, 2) }],
          };
        }

        case 'read_document': {
          const documentId = String(args.documentId ?? '');
          if (!documentId) throw new Error('documentId parameter is required');
          const doc = await this.client.readDocument(documentId);
          return {
            content: [{ type: 'text', text: JSON.stringify(doc, null, 2) }],
          };
        }

        case 'list_tasks': {
          const status = typeof args.status === 'string' ? args.status : undefined;
          const tasks = await this.client.listTasks(status);
          return {
            content: [{ type: 'text', text: JSON.stringify(tasks, null, 2) }],
          };
        }

        case 'claim_task': {
          const claimed = await this.client.claimTask();
          return {
            content: [{ type: 'text', text: JSON.stringify(claimed, null, 2) }],
          };
        }

        case 'submit_proposal': {
          const documentId = String(args.documentId ?? '');
          const baseBlob = String(args.baseBlob ?? '');
          const proposedContent = String(args.proposedContent ?? '');
          const summary = String(args.summary ?? '');
          const taskId = typeof args.taskId === 'string' ? args.taskId : undefined;
          if (!documentId || !baseBlob || !proposedContent || !summary) {
            throw new Error('documentId, baseBlob, proposedContent, and summary are required');
          }
          const proposal = await this.client.submitProposal({
            documentId,
            baseBlob,
            proposedContent,
            summary,
            taskId,
          });
          return {
            content: [{ type: 'text', text: JSON.stringify(proposal, null, 2) }],
          };
        }

        default: {
          return {
            content: [{ type: 'text', text: `Unknown tool: ${name}` }],
            isError: true,
          };
        }
      }
    } catch (err: unknown) {
      const msg = err instanceof DidadiAgentError
        ? `Didadi Error (${err.status} ${err.code}): ${err.message}`
        : err instanceof Error
          ? err.message
          : String(err);
      return {
        content: [{ type: 'text', text: msg }],
        isError: true,
      };
    }
  }

  startStdio(input: Readable = process.stdin, output: Writable = process.stdout): () => void {
    const rl = createInterface({
      input,
      output: undefined,
      terminal: false,
    });

    const onLine = async (line: string) => {
      const trimmed = line.trim();
      if (!trimmed) return;
      try {
        const parsed = JSON.parse(trimmed);
        const res = await this.handleMessage(parsed);
        if (res !== null) {
          output.write(`${JSON.stringify(res)}\n`);
        }
      } catch {
        const errResp: JsonRpcResponse = {
          jsonrpc: '2.0',
          id: null,
          error: { code: -32700, message: 'Parse error: invalid JSON' },
        };
        output.write(`${JSON.stringify(errResp)}\n`);
      }
    };

    rl.on('line', onLine);

    return () => {
      rl.close();
    };
  }
}
