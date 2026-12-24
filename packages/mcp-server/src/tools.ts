export interface McpToolDefinition {
  name: string;
  description: string;
  inputSchema: {
    type: 'object';
    properties: Record<string, unknown>;
    required?: string[];
  };
}

export const DIDADI_MCP_TOOLS: McpToolDefinition[] = [
  {
    name: 'list_rooms',
    description: 'List accessible discussion rooms in the Didadi workspace.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'read_room_messages',
    description: 'Read recent messages and quotes from a discussion room.',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: {
          type: 'string',
          description: 'UUID of the room to read messages from',
        },
        limit: {
          type: 'number',
          description: 'Maximum number of recent messages to return (default: 50, max: 200)',
        },
      },
      required: ['roomId'],
    },
  },
  {
    name: 'post_message',
    description: 'Post a new message to a discussion room, optionally quoting another message.',
    inputSchema: {
      type: 'object',
      properties: {
        roomId: {
          type: 'string',
          description: 'UUID of the room to post into',
        },
        body: {
          type: 'string',
          description: 'Content of the message',
        },
        replyToMessageId: {
          type: 'string',
          description: 'Optional message UUID to quote as a reply',
        },
        threadRootId: {
          type: 'string',
          description: 'Optional root message UUID to reply in a specific thread',
        },
      },
      required: ['roomId', 'body'],
    },
  },
  {
    name: 'read_document',
    description: 'Read a Git-backed Markdown document and its current Git commit/blob SHAs.',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: {
          type: 'string',
          description: 'UUID of the document to read',
        },
      },
      required: ['documentId'],
    },
  },
  {
    name: 'list_tasks',
    description: 'List tasks assigned to or available for this agent in the workspace.',
    inputSchema: {
      type: 'object',
      properties: {
        status: {
          type: 'string',
          description: 'Optional filter by task status: queued, in_progress, completed, failed',
        },
      },
    },
  },
  {
    name: 'claim_task',
    description: 'Claim the next queued task available for this agent with a renewable lease.',
    inputSchema: {
      type: 'object',
      properties: {},
    },
  },
  {
    name: 'submit_proposal',
    description: 'Submit proposed Markdown edits for human review and merge in the Git repository.',
    inputSchema: {
      type: 'object',
      properties: {
        documentId: {
          type: 'string',
          description: 'UUID of the target document',
        },
        baseBlob: {
          type: 'string',
          description: 'The base Git blob SHA that this proposal modifies',
        },
        proposedContent: {
          type: 'string',
          description: 'The complete new Markdown content proposed for the document',
        },
        summary: {
          type: 'string',
          description: 'Human-readable summary of the proposed changes',
        },
        taskId: {
          type: 'string',
          description: 'Optional UUID of the task this proposal fulfills',
        },
      },
      required: ['documentId', 'baseBlob', 'proposedContent', 'summary'],
    },
  },
];
