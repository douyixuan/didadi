#!/usr/bin/env node
import { DidadiAgentClient } from '@didadi/agent-sdk';
import { DidadiMcpServer } from '../dist/index.js';

const baseUrl = process.env.DIDADI_BASE_URL || 'http://localhost:3000';
const token = process.env.DIDADI_AGENT_TOKEN;

if (!token) {
  process.stderr.write('Error: DIDADI_AGENT_TOKEN environment variable is required.\n');
  process.exit(1);
}

const client = new DidadiAgentClient({ baseUrl, token });
const server = new DidadiMcpServer({ client });
server.startStdio();
