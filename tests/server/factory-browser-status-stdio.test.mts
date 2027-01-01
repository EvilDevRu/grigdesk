import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { promisify } from 'node:util';
import type { TestContext } from 'node:test';

import { buildHelper } from '../../server/scripts/sea/helpers.mts';
import { createAcpClient } from '../../server/src/lib/acp/client.ts';
import { browserMailboxOnce, writeBrowserReady } from '../../server/src/lib/browser/browserMailbox.ts';
import type { MailboxContext } from '../../server/src/lib/browser/browserMailbox.ts';
import { createFactoryStatusIpc } from '../../server/src/lib/factory/statusIpc.ts';
import { createMinimaxFactoryTools } from '../../server/src/lib/minimax/factoryTools.ts';

const SOURCE = path.resolve(import.meta.dirname, '../..');
const NONCE = 'ac'.repeat(32);

/**
 * Тестовый mailbox привязан к одной вымышленной попытке и приватной папке.
 * Готовность и окружение одинаковы для собранного helper и хостовых каналов Qwen и MiniMax.
 */
async function mailboxFixture(t: TestContext, policy: 'allow' | 'forbid') {
  const root = await mkdtemp(path.join(os.tmpdir(), 'factory-browser-stdio-'));
  const stateDir = path.join(root, 'state');
  const requestDir = path.join(stateDir, 'logs/runs/t77/CHECK/run-fixture.1/control-requests');
  const directory = path.join(requestDir, 'browser');
  const context: MailboxContext = {
    stateDir,
    task: '77',
    stage: 'CHECK',
    runId: 'run-fixture.1',
    epoch: '2',
    nonce: NONCE,
  };

  t.after(() => rm(root, { recursive: true, force: true }));

  await mkdir(directory, { recursive: true, mode: 0o700 });
  await mkdir(path.join(root, 'home'), { mode: 0o700 });

  if (policy === 'allow') {
    await writeBrowserReady(context);
  }

  const env = {
    PATH: process.env.PATH || '/usr/bin:/bin',
    HOME: path.join(root, 'home'),
    FACTORY_STATE: stateDir,
    STATE_DIR: stateDir,
    FACTORY_RUN_TASK: context.task,
    FACTORY_RUN_STAGE: context.stage,
    FACTORY_RUN_ID: context.runId,
    FACTORY_RUN_EPOCH: context.epoch,
    FACTORY_RUN_ATTEMPT: 'a_' + '7'.repeat(32),
    FACTORY_STATUS_ENGINE_PROTOCOL: 'go-v1',
    FACTORY_STATUS_BIN: path.join(SOURCE, 'bin/factory'),
    FACTORY_STATUS_ENGINE_HOME: path.join(SOURCE, 'engine'),
    FACTORY_STATUS_MODE: 'request',
    FACTORY_STATUS_REQUEST_DIR: requestDir,
    FACTORY_BROWSER_ENABLED: '1',
    FACTORY_ROUTE_BROWSER_POLICY: policy,
    FACTORY_BROWSER_NONCE: NONCE,
  };

  return {
    root,
    context,
    directory,
    env,
  };
}

/**
 * Оба помощника собираются из штатного манифеста в каталог тестового запуска.
 * При проверке CLI и MCP используется один протокол обмена.
 */
function buildBrowserHelper(root: string, id: 'factory-browser' | 'factory-status-mcp') {
  return buildHelper({
    root: SOURCE,
    manifestPath: path.join(SOURCE, 'server/build/helpers.json'),
    id,
    outDir: path.join(root, 'server/runtime/helpers'),
    workDir: path.join(root, 'build'),
  });
}

/**
 * Собирает status helper и запускает изолированный stdio child.
 * Таймауты RPC и cleanup ограничивают ожидания без доступа к рабочему runtime.
 */
async function fixture(t: TestContext, policy: 'allow' | 'forbid') {
  const { root, context, directory, env } = await mailboxFixture(t, policy);
  const built = await buildBrowserHelper(root, 'factory-status-mcp');
  const child = spawn(process.execPath, [built.file], {
    cwd: root,
    env,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  let output = '';
  let stderr = '';
  let nextId = 0;
  const pending = new Map<number, {
    resolve(value: any): void;
    reject(error: Error): void;
    timer: ReturnType<typeof setTimeout>;
  }>();
  const lines = createInterface({ input: child.stdout });
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));

  function rejectPending(error: Error) {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(error);
    }

    pending.clear();
  }

  child.on('error', (error) => rejectPending(error));
  child.on('close', () => rejectPending(new Error('fixture MCP closed')));
  child.stderr.on('data', (chunk) => {
    stderr = (stderr + String(chunk)).slice(-8192);
  });
  lines.on('line', (line) => {
    output = (output + line + '\n').slice(-65536);

    let value: any;

    try {
      value = JSON.parse(line);
    } catch {
      rejectPending(new Error('fixture invalid JSON-RPC'));

      return;
    }

    const entry = pending.get(value.id);

    if (entry) {
      clearTimeout(entry.timer);
      pending.delete(value.id);
      entry.resolve(value);
    }
  });
  t.after(async () => {
    lines.close();
    rejectPending(new Error('fixture cleanup'));

    if (child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
    }

    await exited;
  });

  return {
    context,
    directory,
    logs: () => output + stderr,
    rpc(method: string, params: Record<string, unknown> = {}): Promise<any> {
      const id = ++nextId;

      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          pending.delete(id);
          reject(new Error('fixture MCP timeout'));
        }, 5000);

        pending.set(id, {
          resolve,
          reject,
          timer
        });
        child.stdin.write(JSON.stringify({
          jsonrpc: '2.0',
          id,
          method,
          params
        }) + '\n', (error) => {
          if (error) {
            clearTimeout(timer);
            pending.delete(id);
            reject(error);
          }
        });
      });
    },
  };
}

/**
 * Публикация одного encrypted request служит наблюдаемым барьером теста.
 * Опрос ограничен сроком и не считает фиксированную задержку доказательством успеха.
 */
async function waitRequest(directory: string) {
  for (let index = 0; index < 500; index += 1) {
    const files = (await readdir(directory)).filter((file) => file.endsWith('.browser'));

    if (files.length === 1) {
      return path.join(directory, files[0]!);
    }

    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  throw new Error('fixture request was not published');
}

test('Собранная команда request передаёт только публичные коды из ответов с ok=false',
  { timeout: 20000 }, async (t) => {
    const { root, context, directory, env } = await mailboxFixture(t, 'allow');
    const built = await buildBrowserHelper(root, 'factory-browser');
    const args = [built.file, 'request', '--input-json', '{"action":"list"}'];

    for (const [error, expected] of [
      ['stale_page', 'stale_page'],
      ['browser_recording_missing', 'browser_recording_missing'],
      ['browser_private_data', 'browser_unavailable'],
    ]) {
      await writeBrowserReady(context);

      const response = promisify(execFile)(process.execPath, args, {
        cwd: root,
        env,
        timeout: 6000,
      });

      void response.catch(() => undefined);
      await waitRequest(directory);
      await browserMailboxOnce({
        context,
        invoke: async () => ({
          ok: false,
          error,
          message: 'Служебное сообщение',
        }),
      });

      const { stdout, stderr } = await response;

      assert.equal(stderr, '');
      assert.deepEqual(JSON.parse(stdout), { ok: false, error: expected });
    }
  });

test('Собранная команда requests передаёт начало измерения и очищает ответ',
  { timeout: 20000 }, async (t) => {
    const { root, context, directory, env } = await mailboxFixture(t, 'allow');
    const built = await buildBrowserHelper(root, 'factory-browser');
    const start = {
      action: 'requests',
      tabId: 'tab',
      pageEpoch: 5,
      start: true,
    };
    const result = {
      ok: true,
      requests: [],
      errors: [],
      truncated: false,
      dropped: 0,
      elapsedMs: 1,
    };

    await writeBrowserReady(context);

    const args = [built.file, 'request', '--input-json', JSON.stringify(start)];
    const response = promisify(execFile)(process.execPath, args, {
      cwd: root,
      env,
      timeout: 6000,
    });

    void response.catch(() => undefined);
    await waitRequest(directory);
    await browserMailboxOnce({
      context,
      invoke: async (input) => {
        assert.deepEqual(input, start);

        return { ...result, headers: 'private' };
      },
    });

    const { stdout, stderr } = await response;

    assert.equal(stderr, '');
    assert.deepEqual(JSON.parse(stdout), { ...result, untrusted: true });
  });

test('BR-S01: compiled descriptor + encrypted mailbox + MCP screenshot image',
  { timeout: 20000 }, async (t) => {
    const f = await fixture(t, 'allow');
    const listed = await f.rpc('tools/list');

    assert.deepEqual(listed.result.tools.map((tool: any) => tool.name),
      ['stage_progress', 'stage_result', 'grigdesk_browser']);

    const response = f.rpc('tools/call', {
      name: 'grigdesk_browser', arguments: { action: 'screenshot', tabId: 'tab-one' },
    });
    // Обработчик отказа ставится сразу: ошибка публикации не создаёт unhandled promise.
    void response.catch(() => undefined);

    const request = await waitRequest(f.directory);
    const ciphertext = await readFile(request, 'utf8');

    assert.equal(ciphertext.includes('tab-one'), false);
    assert.equal(ciphertext.includes(NONCE), false);

    let calls = 0;

    await browserMailboxOnce({
      context: f.context,
      seen: new Set(),
      invoke: async (input) => {
        calls += 1;
        assert.deepEqual(input, { action: 'screenshot', tabId: 'tab-one' });

        return { format: 'grigdesk-work-content-v1', content: [
          {
            type: 'image',
            mimeType: 'image/jpeg',
            data: 'AQ=='
          },
        ] };
      },
    });

    const reply = await response;

    assert.equal(calls, 1);
    assert.equal(reply.error, undefined);
    assert.deepEqual(reply.result.content, [{
      type: 'image',
      mimeType: 'image/jpeg',
      data: 'AQ=='
    }]);
    assert.deepEqual(reply.result.structuredContent, { ok: true, untrusted: true });
    assert.equal(JSON.stringify(reply).includes('imagePath'), false);
    assert.equal(f.logs().includes(NONCE), false);
  });

test('BR-S02: forbid не публикует descriptor и отвергает raw tools/call до mailbox',
  { timeout: 20000 }, async (t) => {
    const f = await fixture(t, 'forbid');
    const listed = await f.rpc('tools/list');

    assert.deepEqual(listed.result.tools.map((tool: any) => tool.name), ['stage_progress', 'stage_result']);

    const reply = await f.rpc('tools/call', {
      name: 'grigdesk_browser', arguments: { action: 'list' },
    });

    assert.equal(reply.result.isError, true);
    assert.deepEqual(reply.result.structuredContent, { ok: false, error: 'browser_unavailable' });
    assert.deepEqual(await readdir(f.directory), []);
    assert.equal(f.logs().includes(NONCE), false);
  });

for (const [provider, policy] of [
  ['Qwen', 'allow'], ['Qwen', 'forbid'], ['MiniMax', 'allow'], ['MiniMax', 'forbid'],
] as const) {
  test(`Браузерный MCP ${provider} соблюдает политику ${policy}`, { timeout: 20000 }, async (t) => {
    const f = await mailboxFixture(t, policy);
    const minimax = provider === 'MiniMax' ? await createMinimaxFactoryTools(f.env, {
      worktree: path.join(f.root, 'checkout'),
      state: f.env.STATE_DIR,
      home: f.env.HOME,
      mode: 'state-only',
    }, new AbortController().signal) : null;
    const status = minimax?.ipc ?? await createFactoryStatusIpc(f.env);
    const child = spawn(status.mcpServer.command, status.mcpServer.args, {
      cwd: f.root,
      env: {},
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const client = createAcpClient(child, { requestTimeoutMs: 5000 });
    const exited = new Promise<void>((resolve) => child.once('close', () => resolve()));

    t.after(async () => {
      client.close();
      child.stdin.end();
      await exited;
      await (minimax ?? status).close();
    });

    const listed = await client.request('tools/list', {}) as { tools: { name: string }[] };
    const names = listed.tools.map((tool) => tool.name);
    const call = (args: Record<string, unknown>) => client.request('tools/call', {
      name: 'grigdesk_browser',
      arguments: args,
    });

    assert.equal(JSON.stringify(status.mcpServer).includes(NONCE), false);
    assert.equal(status.browser, policy === 'allow');
    assert.deepEqual(names, [
      'stage_progress',
      'stage_result',
      ...policy === 'allow' ? ['grigdesk_browser'] : [],
      ...minimax ? ['run_command'] : [],
    ]);

    if (minimax) {
      const permission = (name: string) => minimax.permission({ raw: { toolCall: { name } } });

      await assert.rejects(call({ action: 'list' }), /недоступен/u);
      minimax.activate();
      assert.equal((await permission('bash')).allow, false);
      assert.equal((await permission('mcp__factory-status__run_command')).allow, true);
      assert.equal((await permission('mcp__other__stage_result')).allow, false);
      assert.equal((await permission('mcp__factory-status__grigdesk_browser')).allow, policy === 'allow');

      if (policy === 'forbid') {
        await assert.rejects(call({ action: 'list' }), /недоступен/u);
        assert.deepEqual(await readdir(f.directory), []);

        return;
      }
    }

    if (policy === 'forbid') {
      const result = await call({ action: 'list' }) as { content: { text: string }[] };

      assert.deepEqual(JSON.parse(result.content[0]!.text), { ok: false, error: 'browser_unavailable' });
      assert.deepEqual(await readdir(f.directory), []);

      return;
    }

    const args = {
      action: 'screenshot',
      tabId: 'tab-one',
    };
    const pending = call(args);
    const image = {
      type: 'image',
      mimeType: 'image/jpeg',
      data: 'AQ==',
    };

    void pending.catch(() => undefined);
    await waitRequest(f.directory);
    await browserMailboxOnce({
      context: f.context,
      seen: new Set(),
      invoke: async (input) => {
        assert.deepEqual(input, args);

        return {
          format: 'grigdesk-work-content-v1',
          content: [image],
        };
      },
    });

    assert.deepEqual(await pending, { content: [image], isError: false });
  });
}
