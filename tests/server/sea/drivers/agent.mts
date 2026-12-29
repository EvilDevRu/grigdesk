import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { preferences, server } from './harness.mts';

const root = process.argv[2]!;
const node = path.join(root, 'runtime/node/bin/node');

await preferences();
await writeFile('/D/claude', '#!/bin/sh\n# claude-sonnet-4-6\n'
  + `export GRIGDESK_FIXTURE_NODE=${JSON.stringify(node)}\n`
  + 'exec "$GRIGDESK_FIXTURE_NODE" /suite/fakeClaude.mjs "$@"\n', { mode: 0o755 });

const run = await server(root, {
  PATH: '/D:/host-bin:/usr/bin:/bin',
  SHELL: '/bin/bash',
  GRIGDESK_CLAUDE_BIN: '/D/claude',
  ANTHROPIC_API_KEY: 'fixture-no-network',
});
const modelRef = { provider: 'claude', model: 'claude-sonnet-4-6' };

try {
  const route = '/api/chat/store/chat/sea-fixture-chat';

  await run.request(route, 'PATCH', {
    patch: { modelRef, title: 'SEA fixture' },
  });
  await run.request('/api/chat', 'POST', {
    chatKey: 'sea-fixture-chat',
    turnId: 'sea-fixture-turn-0001',
    modelRef,
    model: modelRef.model,
    message: 'Выполни локальную проверку MCP.',
    sentAt: Date.now(),
  }, 202);

  const deadline = Date.now() + 45000;
  let replies: {
    role: string;
    turnId: string;
    text: string;
  }[];

  do {
    const { chat } = await run.request(route + '?window=1');

    replies = chat.messages.filter((row: typeof replies[number]) =>
      row.role === 'assistant' && row.turnId === 'sea-fixture-turn-0001');

    if (replies.length) {
      break;
    }

    await new Promise((resolve) => setTimeout(resolve, 50));
  } while (Date.now() < deadline);

  assert.equal(replies.length, 1, run.log());
  assert.match(replies[0]!.text, /SEA_MCP_SCOPE_OK/, run.log());

  const evidence = JSON.parse(await readFile('/D/agent-evidence.json', 'utf8'));

  assert.deepEqual(evidence, { mcp: true, scope: true });
  console.log(JSON.stringify({ agentTurn: true, ...evidence }));
} finally {
  assert.equal((await run.stop()).code, 0, run.log());
}
