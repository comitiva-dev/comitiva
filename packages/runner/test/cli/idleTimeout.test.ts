import { describe, expect, it } from 'vitest';
import { type RunEvent, type RunStartRequest } from '@comitiva/contract';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { McpClientManager, ServerHandle } from '../../src/mcp/McpClientManager.js';
import { ToolBridge } from '../../src/mcp/ToolBridge.js';
import { ClaudeCodeAdapter } from '../../src/providers/cli/ClaudeCodeAdapter.js';
import { CodexAdapter } from '../../src/providers/cli/CodexAdapter.js';
import { Run } from '../../src/runs/Run.js';
import {
  claudeCodeConnection,
  codexConnection,
  testAgent,
  userText,
} from '../../src/testing/index.js';
import { createLogger } from '../../src/util/logger.js';
import { bins } from './helpers.js';

// A harness prints nothing while it waits for a tool call, and a call can wait
// for the user. That silence must not count as a hung harness.
// Above the 4 s the fake harness's MCP client can take to close the proxy after a call.
const IDLE_MS = 5000;
const proxyPath = fileURLToPath(new URL('../../dist/mcp-proxy.cjs', import.meta.url));
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const handle = {
  serverId: 'srv',
  name: 'Srv',
  tools: [{ name: 'write', inputSchema: { type: 'object' } }],
  call: async () => ({ content: [{ type: 'text', text: 'written' }], isError: false }),
  release: () => {},
} as unknown as ServerHandle;
const mcp = { acquire: async () => handle } as unknown as McpClientManager;

async function turn(provider: 'claude-code' | 'codex', prompt: string) {
  const dir = await mkdtemp(join(tmpdir(), 'comitiva-idle-'));
  const logger = createLogger();
  const bridge = new ToolBridge({ proxyPath, logger });
  const claude = provider === 'claude-code';
  const events: RunEvent[] = [];
  const run = new Run(
    {
      id: '1',
      type: 'run.start',
      runId: `r-${provider}`,
      conversationId: 'c',
      agent: testAgent({ model: null }),
      connection: claude ? claudeCodeConnection(bins.claude) : codexConnection(bins.codex),
      messages: [userText('c', prompt)],
      toolServers: [
        { id: 'srv', name: 'Srv', transport: 'http', url: 'http://x.test', headers: {} },
      ],
      workingDirectory: dir,
    } satisfies RunStartRequest,
    {
      adapter: new (claude ? ClaudeCodeAdapter : CodexAdapter)({ idleTimeoutMs: IDLE_MS }),
      emit: (e) => events.push(e),
      logger,
      mcp,
      bridge,
    },
  );
  const finished = run.execute().finally(async () => {
    await bridge.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { run, events, finished };
}

describe.concurrent.each(['claude-code', 'codex'] as const)('%s idle timeout', (provider) => {
  it('does not fire while a tool call waits for approval', async () => {
    const { run, events, finished } = await turn(provider, '[mcp:srv__write {}]');
    const call = () => events.find((e) => e.type === 'run.tool_call');
    await expect.poll(call, { timeout: 10_000 }).toBeDefined();
    await sleep(IDLE_MS * 1.3);
    run.resolveApproval((call() as { toolUseId: string }).toolUseId, 'allow');
    await finished;
    expect(events.at(-1)).toMatchObject({ type: 'run.done' });
  }, 25_000);

  it('fires again once the call is answered and the harness hangs', async () => {
    const { run, events, finished } = await turn(provider, '[mcp:srv__write {}] [hang]');
    const call = () => events.find((e) => e.type === 'run.tool_call');
    await expect.poll(call, { timeout: 10_000 }).toBeDefined();
    run.resolveApproval((call() as { toolUseId: string }).toolUseId, 'allow');
    await finished;
    expect(events.at(-1)).toMatchObject({ type: 'run.error', code: 'timeout' });
  }, 25_000);
});
