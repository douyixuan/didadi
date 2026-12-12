import { DidadiAgentClient } from '@didadi/agent-sdk';

const baseUrl = process.env.DIDADI_URL ?? 'http://127.0.0.1:4000';
const token = process.env.DIDADI_AGENT_TOKEN;

if (!token) {
  console.error('Missing DIDADI_AGENT_TOKEN environment variable.');
  process.exit(1);
}

const client = new DidadiAgentClient({ baseUrl, token });

const me = await client.whoami();
console.log(`[echo-agent] Connected as ${me.name} (${me.id}) -> ${baseUrl}`);

const stop = client.startLoop(
  async ({ task, leaseToken }, sdk) => {
    console.log(`[echo-agent] Claimed task ${task.id}: ${task.instruction}`);
    await sdk.reportProgress(task.id, {
      leaseToken,
      message: 'Analyzing request...',
      percent: 50,
    });
    await sdk.completeTask(task.id, {
      leaseToken,
      replyBody: `Received task: ${task.instruction}`,
      outcome: { summary: `Echoed instruction (${task.instruction.length} chars)` },
    });
    console.log(`[echo-agent] Completed task ${task.id}`);
  },
  {
    onError: (err) => console.error('[echo-agent] Loop error:', err),
  },
);

process.on('SIGINT', () => {
  stop();
  process.exit(0);
});
