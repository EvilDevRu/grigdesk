#!/usr/bin/env node
// Автономный ACP-сервер вызывает настоящий work-mcp и Go writer. Имя копии
// задаёт сценарий, чтобы процессу не понадобился тестовый управляющий канал.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';

const chat = process.env.MINIMAX_CHAT_FIXTURE === '1';
const file = path.basename(process.argv[1], '.mjs');
const scenario = chat ? 'chat' : file === 'cli.js' ? 'route' : file;
const provider = 'minimax_oauth';
const home = process.env.MINIMAX_DATA_DIR;
const selected = { m3: 'MiniMax-M3', flash: 'MiniMax-M3.1-Flash' }[scenario] || 'MiniMax-M4';
const model = provider + '/' + selected + (scenario === 'm3' ? '#thinking' : '');
const options = { model, permissionMode: 'default' };
let mcp;

if (chat && process.argv[2] === '--version') {
  console.log('0.9.2');
  process.exit(0);
}

assert.deepEqual(process.argv.slice(2), ['acp']);
assert.equal(process.env.FACTORY_STATUS_REQUEST_DIR, undefined);
assert.equal(process.env.MINIMAX_API_KEY, undefined);
assert.equal(process.env.FACTORY_CONTROL_ROOT, undefined);
assert.equal(fs.existsSync('fixture'), false);
assert.equal(fs.existsSync('t8101.pipeline'), false);

if (!chat) {
  assert.deepEqual(JSON.parse(fs.readFileSync(home + '/config.yaml')).agents.default.tools, []);
  fs.writeFileSync(home + '/session.test', 'isolated');
}

/**
 * Ход проходит через транспорт, выданный wrapper процессу mcode.
 * Фикстура не знает ни сокет хоста, ни расположение заявки на сдачу.
 */
function call(name, args) {
  const request = {
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: { name, arguments: args },
  };
  const cli = spawnSync(mcp.command, mcp.args, {
    input: JSON.stringify(request) + '\n',
    encoding: 'utf8',
    timeout: 6000,
  });

  assert.equal(cli.status, 0);

  const response = JSON.parse(cli.stdout);

  assert.equal(response.error, undefined);
  assert.equal(response.result.isError, false);

  return JSON.parse(response.result.content[0].text);
}

/**
 * Внутри выданной оболочки проверяются корни и окружение второй песочницы.
 * Фактическую запись затем независимо проверит Go-тест за пределами процесса.
 */
function work() {
  const command = [
    'set -e',
    'test -r "$GRIGDESK_WORKTREE/fixture"',
    'test ! -e "$STATE_DIR/logs/runs"',
    'test -z "$FACTORY_STATUS_REQUEST_DIR$MINIMAX_DATA_DIR$MINIMAX_API_KEY"',
    'test ! -e ' + JSON.stringify(home + '/auth/auth.json'),
    'printf ok > "$STATE_DIR/agent.txt"',
    ['readonly', 'route'].includes(scenario)
      ? 'test "$PWD" = "$STATE_DIR" && ! test -w "$GRIGDESK_WORKTREE/fixture"'
      : 'test "$PWD" = "$GRIGDESK_WORKTREE" && printf modified > fixture',
  ].join('\n');

  const result = call('run_command', { command });

  assert.equal(result.ok, true);
  assert.equal(call('run_command', { command: 'ssh fixture' }).error, 'direct_command_denied');
  call('stage_progress', { updates: [{ key: 'SIZE', value: 'M' }] });
  call('stage_result', { result: 'done', comment: 'fixture-accepted' });
}

for await (const line of createInterface({ input: process.stdin })) {
  const { id, method, params } = JSON.parse(line);
  let result = {};
  let error;

  if (method === 'session/cancel') {
    break;
  }
  if (id == null) {
    continue;
  }
  if (method === 'initialize') {
    const version = scenario === 'unsupported' ? '1.2.3' : '0.9.2';

    result = {
      protocolVersion: 1,
      agentInfo: { name: 'minimax-code', version },
      agentCapabilities: { sessionCapabilities: { resume: {} } },
    };
  } else if (method === 'session/new') {
    assert.equal(fs.existsSync(home + '/auth/auth.json'), true);
    result = { sessionId: 'fresh' };

    if (scenario === 'auth') {
      error = { code: -32000, message: 'Authentication required: sentinel-private' };
    }
  } else if (method === 'session/resume') {
    assert.equal(params.sessionId, 'fresh');
    assert.equal(params.mcpServers.length, 1);
    mcp = params.mcpServers[0];
    assert.equal(mcp.name, chat ? 'grigdesk-work' : 'factory-status');
    result = { models: { currentModelId: model, availableModels: [{ modelId: model }] } };
  } else if (method === 'session/set_config_option') {
    const { configId, value } = params;

    options[configId] = scenario === configId ? 'unexpected' : value;

    if (scenario === 'reset' && configId === 'thinkingEffort') {
      options.model = provider + '/MiniMax-M3';
    }

    result = { configOptions: Object.entries(options).map(([id, currentValue]) => ({ id, currentValue })) };
  } else if (method === 'session/prompt') {
    assert.match(params.prompt[0].text, scenario === 'route' ? /Подтвердите проверку/u : /fixture-task/u);

    if (!chat) {
      assert.match(params.prompt[0].text, /run_command/u);
      assert.match(params.prompt[0].text, /stage_result/u);
    }

    assert.deepEqual(options, {
      model,
      permissionMode: 'default',
      ...scenario === 'm3' ? {} : { thinkingEffort: scenario === 'flash' ? 'medium' : 'xhigh' },
    });

    if (chat) {
      assert.equal(call('echo', { value: 'проверка' }), 'ответ');
    } else if (scenario === 'after') {
      error = { code: -32000, message: 'Authentication required: sentinel-private' };
    } else if (scenario === 'stop') {
      call('run_command', { command: 'printf started > "$STATE_DIR/started" && sleep 30' });
      continue;
    } else if (scenario !== 'empty') {
      work();
    }

    const update = { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'ready' } };

    console.log(JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { update },
    }));
    result = {
      stopReason: scenario === 'truncated' ? 'max_tokens' : 'end_turn',
      usage: { inputTokens: 17, outputTokens: 5 },
      _meta: { 'minimax-code/turn': { model: {
        providerId: provider,
        modelId: scenario === 'replaced' ? 'MiniMax-M3' : selected,
      } } },
    };
  }

  console.log(JSON.stringify({
    jsonrpc: '2.0',
    id,
    ...(error ? { error } : { result }),
  }));
}
