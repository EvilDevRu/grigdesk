// Проверяет совместимость адаптера Codex с протоколом app-server и нормализацию шагов.
import assert from 'node:assert/strict';
import {
  chmod, copyFile, mkdir, mkdtemp, readFile, rm, writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { createStepSink } from '../../server/src/lib/chat/streamSteps.ts';
import { classifyTurnFailure } from '../../server/src/lib/chat/turnFailures.ts';
import { createCodexStepNormalizer } from '../../server/src/lib/executors/_codexSteps.ts';
import { CODEX_TURN_FAILURE_RULES } from '../../server/src/lib/executors/_codexTurnFailures.ts';
import codex, { parseCodexRateLimits } from '../../server/src/lib/executors/codex.ts';
import { STEP_IMAGE_TEXT } from '../../shared/chat/chatSteps.ts';
import { CODEX_APP_SERVER_COMPATIBILITY } from '../fixtures/codex-app-server/rich-turn-0.149.0.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURE = path.join(ROOT, 'tests/fixtures/codex-app-server/rich-turn-0.149.0.mjs');
const EXPECTED_CHANGES = [
  {
    path: 'src/answer.js',
    kind: 'update',
    diff: '@@ -1 +1 @@\n-export const answer = 41;\n+export const answer = 42;\n',
  },
  {
    path: 'src/ready.js',
    kind: 'add',
    // Содержимое созданного файла нормализатор разворачивает в patch.
    diff: '@@ -0,0 +1,3 @@\n+export function ready() {\n+  return true;\n+}\n',
  },
];

async function fixture(t, scenario = 'rich') {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-codex-app-server-'));
  const bin = path.join(dir, 'codex-fixture');
  const trace = path.join(dir, 'trace.jsonl');
  await copyFile(FIXTURE, bin);
  await chmod(bin, 0o755);
  t.after(() => rm(dir, { recursive: true, force: true }));
  return {
    dir,
    bin,
    trace,
    env: {
      ...process.env,
      GRIGDESK_CODEX_FIXTURE_TRACE: trace,
      GRIGDESK_CODEX_FIXTURE_SCENARIO: scenario,
      GRIGDESK_CODEX_FIXTURE_EXPECT_HOOK: '1',
    },
  };
}

async function readTrace(file) {
  let raw = '';
  try { raw = await readFile(file, 'utf8'); } catch { return []; }
  return raw.split('\n').filter(Boolean).map((line) => JSON.parse(line));
}

async function waitForClientMethod(file, method, timeoutMs = 1_500) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const trace = await readTrace(file);
    const found = trace.find((entry) => entry.direction === 'client' && entry.message?.method === method);
    if (found) return found.message;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail(`fixture не дождался JSON-RPC метода ${method}`);
}

function runOptions(f, overrides = {}) {
  return {
    config: { codexBin: f.bin },
    env: f.env,
    message: 'Исправь два файла.',
    cwd: f.dir,
    extraDirs: [path.join(f.dir, 'shared')],
    model: 'gpt-contract-0.149',
    effort: 'medium',
    sessionId: null,
    compactWindow: 120_000,
    providerSettings: {},
    tokenInfoReader: async () => null,
    ...overrides,
  };
}

test('fixture закреплён на официальной схеме Codex app-server 0.149.0', () => {
  assert.deepEqual(CODEX_APP_SERVER_COMPATIBILITY, {
    cli: 'codex-cli 0.149.0',
    protocol: 'app-server-v2',
    transport: 'stdio-jsonl',
    schemaSource: 'codex app-server generate-ts',
  });
});

test('Codex передаёт контекст до конца хода и сохраняет последний замер после остановки', async (t) => {
  for (const stopped of [false, true]) {
    const f = await fixture(t, stopped ? 'context-interrupt' : 'context-usage');
    const controller = new AbortController();
    const samples = [];
    const run = codex.run(runOptions(f, {
      signal: controller.signal,
      onProgress(_tokens, info) {
        if (!info) return;
        samples.push(info);
        if (stopped && info.contextTokens === 60_000) controller.abort();
      },
    }));
    const result = stopped ? await run.catch((error) => error) : await run;

    assert.deepEqual(samples.map((sample) => sample.contextTokens), [180_000, 60_000]);
    assert.ok(samples.every((sample) => sample.contextWindow === 256_000));
    assert.ok(samples.every((sample) => sample.contextMetric === 'active-input-v1'));
    assert.equal(result.contextTokens, 60_000);
    assert.equal(result.contextWindow, 256_000);
    assert.equal(result.contextMetric, 'active-input-v1');
    assert.equal(result.contextCache.readTokens, 59_000);
    assert.equal(result.stopped === true, stopped);
  }
});

test('Codex считает расход ХОДА приростом накопителя потока, а не замером последнего запроса', async (t) => {
  const f = await fixture(t, 'token-progress');
  const spent = [];
  const contexts = [];
  const result = await codex.run(runOptions(f, {
    onProgress(value, info) {
      spent.push(value);
      contexts.push(info.contextTokens);
    },
  }));

  // Накопитель потока 100 → 350: расход хода растёт и не прыгает на `last` (50, 40).
  // Первый замер сессии сеет базу: 100 − 50 = 50 токенов накопитель нёс ДО этого хода
  // (история возобновлённого thread), они не расход хода — поэтому 50 и 300, а не 100 и 350.
  // 300, а не 420: рассуждения уже входят в outputTokens — отдельным слагаемым они
  // удваивали расход.
  assert.deepEqual([...new Set(spent)], [50, 300], 'счётчик хода взят не из накопителя');
  assert.equal(result.reply, 'Расход хода посчитан.');
  assert.ok(contexts.every((value) => value === 1000));
});

test('Codex run использует app-server и не теряет rich events, steps и resume sessionId', async (t) => {
  const f = await fixture(t);
  const live = [];
  const first = await codex.run(runOptions(f, { onStep: (step) => live.push(step) }));

  assert.equal(first.reply, 'Готово: изменения сохранены.');
  assert.equal(first.sessionId, '00000000-0000-7000-8000-000000000049');
  assert.equal(first.actualModel, 'gpt-contract-0.149');
  assert.deepEqual(first.steps, live, 'в результате сохраняются ровно показанные live-шаги');

  const commentary = first.steps.find((step) => step.k === 'text');
  assert.equal(commentary?.text, 'Проверяю файлы перед правкой.');

  const plan = first.steps.find((step) => step.k === 'note'
    && step.text?.includes('Проверить текущее состояние'));
  assert.match(plan?.text || '', /Исправить два файла/);

  const command = first.steps.find((step) => step.k === 'tool' && step.id === 'command-1');
  assert.equal(command?.name, 'Bash');
  assert.equal(command?.command, 'git status --short');
  const commandResult = first.steps.find((step) => step.k === 'res' && step.id === 'command-1');
  assert.equal(commandResult?.ok, true);
  assert.equal(commandResult?.text, ' M src/answer.js\n?? src/ready.js\n');

  const edit = first.steps.find((step) => step.k === 'tool' && step.id === 'file-change-1');
  assert.equal(first.steps.filter((step) => step.k === 'tool' && step.id === 'file-change-1').length, 1);
  assert.deepEqual(edit?.files, ['src/answer.js', 'src/ready.js']);
  assert.deepEqual(edit?.changes, EXPECTED_CHANGES);

  const second = await codex.run(runOptions(f, {
    message: 'Продолжи в той же сессии.',
    sessionId: first.sessionId,
  }));
  assert.equal(second.reply, 'Готово: продолжение сохранено.');
  assert.equal(second.sessionId, first.sessionId);
  assert.ok(second.steps.length > 0, 'шаги resume-хода тоже сохраняются в ответе executor-а');

  const client = (await readTrace(f.trace))
    .filter((entry) => entry.direction === 'client')
    .map((entry) => entry.message);
  const lifecycle = client
    .filter((message) => [
      'initialize', 'initialized', 'thread/start', 'thread/resume', 'turn/start',
    ].includes(message.method))
    .map((message) => message.method);
  assert.deepEqual(lifecycle, [
    'initialize', 'initialized', 'thread/start', 'turn/start',
    'initialize', 'initialized', 'thread/resume', 'turn/start',
  ]);
  assert.ok(
    client.filter((message) => message.method === 'initialized')
      .every((message) => Object.keys(message).length === 1),
    'ClientNotification 0.149 — ровно { method: "initialized" }, без params',
  );

  // `runtimeWorkspaceRoots` живёт за experimentalApi: без объявленной capability
  // app-server отвечает «requires experimentalApi capability». `requestAttestation`
  // обязан оставаться false — он включает server request, который GrigDesk завершает
  // fail-closed, то есть ход упал бы на ровном месте.
  for (const init of client.filter((message) => message.method === 'initialize')) {
    assert.deepEqual(init.params.capabilities, {
      experimentalApi: true,
      requestAttestation: false,
      mcpServerOpenaiFormElicitation: true,
      optOutNotificationMethods: ['turn/diff/updated'],
    });
  }

  const start = client.find((message) => message.method === 'thread/start');
  assert.equal(start.params.cwd, f.dir);
  assert.equal(start.params.model, 'gpt-contract-0.149');
  assert.equal(start.params.sandbox, 'workspace-write');
  assert.equal(start.params.approvalPolicy, 'on-request');
  assert.equal(start.params.approvalsReviewer, 'auto_review');
  assert.equal(start.params.config?.sandbox_workspace_write?.network_access, true);
  assert.equal(start.params.config?.model_auto_compact_token_limit, 120_000);

  const resume = client.find((message) => message.method === 'thread/resume');
  assert.equal(resume.params.threadId, first.sessionId);
  assert.equal(resume.params.excludeTurns, true);
  assert.equal(Object.hasOwn(start.params, 'excludeTurns'), false);
  assert.equal(resume.params.cwd, f.dir);
  assert.equal(resume.params.sandbox, 'workspace-write');
  assert.equal(resume.params.approvalPolicy, 'on-request');
  assert.equal(resume.params.approvalsReviewer, 'auto_review');

  // Доверенные каталоги «Настройки → Исполнители» — рабочая область агента, а не
  // только writable-песочница: `codex exec --add-dir` давал именно это, и без явного
  // поля app-server сужает рабочие корни до одного cwd.
  for (const opened of [start, resume]) {
    assert.deepEqual(opened.params.runtimeWorkspaceRoots, [f.dir, path.join(f.dir, 'shared')]);
  }

  const turns = client.filter((message) => message.method === 'turn/start');
  assert.deepEqual(turns.map((message) => message.params.input[0].text), [
    'Исправь два файла.',
    'Продолжи в той же сессии.',
  ]);
  assert.ok(turns.every((message) => (
    Array.isArray(message.params.input[0].text_elements)
    && message.params.input[0].text_elements.length === 0
  )));
  assert.ok(turns.every((message) => message.params.effort === 'medium'));
  assert.ok(turns.every((message) => message.params.summary === 'detailed'));
  for (const turn of turns) {
    assert.deepEqual(turn.params.sandboxPolicy, {
      type: 'workspaceWrite',
      writableRoots: [f.dir, path.join(f.dir, 'shared')],
      networkAccess: true,
      excludeTmpdirEnvVar: false,
      excludeSlashTmp: false,
    });
  }
});

test('Codex разделяет читаемые и writable roots триажа и выключает сеть', async (t) => {
  const f = await fixture(t);
  const repo = path.join(f.dir, 'repo');
  const input = path.join(f.dir, 'input');
  const output = path.join(f.dir, 'output');
  await Promise.all([mkdir(repo), mkdir(input), mkdir(output)]);

  await codex.run(runOptions(f, {
    cwd: output,
    env: { ...f.env, GRIGDESK_CODEX_FIXTURE_EXPECT_HOOK: '0' },
    extraDirs: [],
    workspaceAccess: {
      readableRoots: [repo, input, output],
      writableRoots: [output],
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
      allowExternalMcp: false,
      allowBash: false,
      tools: ['Read', 'Glob', 'Grep', 'repo_history'],
    },
  }));
  const client = (await readTrace(f.trace))
    .filter((entry) => entry.direction === 'client')
    .map((entry) => entry.message);
  const opened = client.find((message) => message.method === 'thread/start');
  const turn = client.find((message) => message.method === 'turn/start');

  assert.deepEqual({
    cwd: opened.params.cwd,
    readableRoots: [...opened.params.runtimeWorkspaceRoots].sort(),
    policy: turn.params.sandboxPolicy,
  }, {
    cwd: output,
    readableRoots: [input, output, repo].sort(),
    policy: {
      type: 'workspaceWrite',
      writableRoots: [output],
      readOnlyAccess: {
        type: 'restricted',
        includePlatformDefaults: true,
        readableRoots: [output, repo, input],
      },
      networkAccess: false,
      excludeTmpdirEnvVar: true,
      excludeSlashTmp: true,
    },
  });
});

test('Codex проверяет sessionFlags SSH-hook до создания thread', async (t) => {
  const f = await fixture(t);
  await codex.run(runOptions(f));
  const trace = await readTrace(f.trace);
  const processEntry = trace.find((entry) => entry.direction === 'process');
  const hookConfig = processEntry?.argv.find((value, index) => (
    processEntry.argv[index - 1] === '-c'
      && String(value).startsWith('hooks.PreToolUse=')
  ));
  const methods = trace
    .filter((entry) => entry.direction === 'client')
    .map((entry) => entry.message?.method);

  assert.deepEqual({
    bypassTrust: processEntry?.argv.includes('--dangerously-bypass-hook-trust'),
    hookInProcessArgs: processEntry?.argv.some((value, index) => (
      processEntry.argv[index - 1] === '-c'
        && String(value).includes('_direct-ssh-policy-hook.js')
    )),
    hookMatcher: String(hookConfig || '').match(/matcher\s*=\s*"([^"]+)"/)?.[1],
    strictConfig: processEntry?.argv.includes('--strict-config'),
    policyBeforeThread: methods.indexOf('hooks/list') < methods.indexOf('thread/start'),
  }, {
    bypassTrust: true,
    hookInProcessArgs: true,
    hookMatcher: '^Bash$',
    strictConfig: false,
    policyBeforeThread: true,
  });
});

test('Codex отказывает до thread и turn, если app-server не подтвердил SSH-hook', async (t) => {
  const f = await fixture(t);
  f.env.GRIGDESK_CODEX_FIXTURE_HOOK_STATE = 'missing';
  let error;
  try {
    await codex.run(runOptions(f));
  } catch (caught) {
    error = caught;
  }
  const methods = (await readTrace(f.trace))
    .filter((entry) => entry.direction === 'client')
    .map((entry) => entry.message?.method);

  assert.deepEqual({
    typedError: /^direct_ssh_policy/.test(String(error?.code || '')),
    hooksList: methods.includes('hooks/list'),
    thread: methods.some((method) => method === 'thread/start' || method === 'thread/resume'),
    turn: methods.includes('turn/start'),
  }, {
    typedError: true,
    hooksList: true,
    thread: false,
    turn: false,
  });
});

test('Codex при explicit false запускает прежний app-server без SSH-hook', async (t) => {
  const f = await fixture(t);
  f.env.GRIGDESK_CODEX_FIXTURE_EXPECT_HOOK = '0';
  const result = await codex.run(runOptions(f, {
    providerSettings: { blockDirectSsh: false },
  }));
  const trace = await readTrace(f.trace);
  const processEntry = trace.find((entry) => entry.direction === 'process');
  const methods = trace
    .filter((entry) => entry.direction === 'client')
    .map((entry) => entry.message?.method);

  assert.deepEqual({
    reply: result.reply,
    bypassTrust: processEntry?.argv.includes('--dangerously-bypass-hook-trust'),
    hookConfig: processEntry?.argv.some((value) => String(value).startsWith('hooks.PreToolUse=')),
    hooksList: methods.includes('hooks/list'),
  }, {
    reply: 'Готово: изменения сохранены.',
    bypassTrust: false,
    hookConfig: false,
    hooksList: false,
  });
});

test('ход без final_answer отдаёт последний commentary, а не ошибку «нет ответа»', async (t) => {
  const f = await fixture(t, 'commentary-only');
  const steps = [];
  const result = await codex.run(runOptions(f, { onStep: (step) => steps.push(step) }));

  assert.equal(result.reply, 'Прогнал тесты, все зелёные; продолжаю по плану.');
  assert.equal(result.sessionId, '00000000-0000-7000-8000-000000000049');
  assert.ok(
    steps.some((step) => step.k === 'text' && step.text === result.reply),
    'сам commentary остаётся в ленте: ответ его дублирует, но не подменяет',
  );
});

for (const status of ['completed', 'interrupted']) {
  test(`Codex игнорирует ${status} чужого хода субагента`, async (t) => {
    const f = await fixture(t, `foreign-${status}`);
    const live = [];
    const result = await codex.run(runOptions(f, {
      onStep: (step) => live.push(step),
    }));

    assert.equal(result.reply, 'Готово: изменения сохранены.');
    assert.equal(result.sessionId, '00000000-0000-7000-8000-000000000049');
    assert.equal(result.totalInputTokens, 0, 'чужой token usage не относится к родителю');
    assert.deepEqual(result.steps, live);
    assert.doesNotMatch(
      JSON.stringify(result.steps),
      /Чужой субагент/u,
      'чужие сообщения не попадают в ленту родителя',
    );
  });
}

test('Codex показывает MCP Figma form и возвращает typed elicitation response', async (t) => {
  const f = await fixture(t, 'mcp-elicitation');
  const presentations = [];
  const result = await codex.run(runOptions(f, {
    onPermission: async (presentation) => {
      presentations.push(presentation);
      return {
        action: 'accept',
        answers: [
          { key: 'file_key', value: 'file-42' },
          { key: 'include_hidden', value: false },
        ],
      };
    },
  }));

  assert.equal(result.reply, 'Готово: изменения сохранены.');
  assert.equal(presentations.length, 1);
  assert.equal(presentations[0].source, 'MCP · figma');
  assert.equal(presentations[0].prompt, 'Какие данные макета использовать?');
  assert.deepEqual(presentations[0].actions, ['accept', 'decline', 'cancel']);
  assert.deepEqual(
    presentations[0].questions.map(({ key, inputType, required, default: value }) => ({
      key, inputType, required, defaultValue: value,
    })),
    [
      { key: 'file_key', inputType: 'text', required: true, defaultValue: undefined },
      { key: 'include_hidden', inputType: 'boolean', required: true, defaultValue: false },
    ],
  );
  assert.equal(presentations[0].signal instanceof AbortSignal, true);
});

test('serverRequest/resolved отменяет Figma URL без позднего JSON-RPC ответа', async (t) => {
  const f = await fixture(t, 'mcp-resolved');
  let aborted = false;
  const result = await codex.run(runOptions(f, {
    onPermission: (presentation) => new Promise((resolve) => {
      assert.equal(presentation.input.url, 'https://www.figma.com/oauth?state=opaque');
      presentation.signal.addEventListener('abort', () => {
        aborted = true;
        resolve({ action: 'cancel' });
      }, { once: true });
    }),
  }));

  assert.equal(result.reply, 'Готово: изменения сохранены.');
  assert.equal(aborted, true);
  const trace = await readTrace(f.trace);
  assert.equal(trace.some((entry) => (
    entry.direction === 'client' && entry.message?.id === 91013
  )), false, 'resolved request уже не ждёт и не принимает JSON-RPC response');
});

test('Codex не роняет ход на дубле и чужом item/tool/call', async (t) => {
  const f = await fixture(t, 'work-routing');
  const calls = [];
  const descriptor = {
    name: 'sample_lookup',
    description: 'Поиск по образцу',
    inputSchema: { type: 'object' },
  };
  const result = await codex.run(runOptions(f, {
    workTools: {
      descriptors: [descriptor],
      async invoke(name, input) {
        calls.push({ name, input });
        return { ok: true, items: [{ title: 'Figma MCP' }] };
      },
    },
  }));

  assert.equal(result.reply, 'Готово: изменения сохранены.');
  assert.deepEqual(calls, [{
    name: 'sample_lookup',
    input: { action: 'search', query: 'figma', limit: 3 },
  }]);
  const trace = await readTrace(f.trace);
  const foreignResponse = trace.find((entry) => (
    entry.direction === 'client' && entry.message?.id === 91012
  ));
  assert.equal(foreignResponse?.message?.error?.code, -32602);
});

test('Codex сохраняет screenshot для ленты, передавая агенту исходный inputImage', async (t) => {
  const f = await fixture(t, 'screenshot-tool');
  const artifactsDir = path.join(f.dir, 'artifacts');
  const data = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
  const sent = [];
  const result = await codex.run(runOptions(f, {
    config: { codexBin: f.bin, artifactsDir },
    onStep: (step) => sent.push(step),
    workTools: {
      descriptors: [{ name: 'grigdesk_browser', inputSchema: { type: 'object' } }],
      async invoke() {
        return {
          format: 'grigdesk-work-content-v1',
          content: [{
            type: 'image',
            mimeType: 'image/jpeg',
            data: data.toString('base64'),
          }],
        };
      },
    },
  }));
  const image = sent.find((step) => step.k === 'tool' && step.imagePath);

  assert.equal(typeof image?.imagePath, 'string');
  assert.equal(path.dirname(path.dirname(image.imagePath)), artifactsDir);
  assert.deepEqual(await readFile(image.imagePath), data);
  assert.equal(result.steps.some((step) => step.imagePath === image.imagePath), true);
  assert.equal(sent.find((step) => step.k === 'res' && step.id === image.id)?.text, STEP_IMAGE_TEXT);
  assert.equal(JSON.stringify(sent).includes('base64'), false);

  const trace = await readTrace(f.trace);
  const response = trace.find((entry) => entry.direction === 'client' && entry.message?.id === 91008);

  assert.equal(response?.message?.result?.contentItems?.[0]?.imageUrl,
    `data:image/jpeg;base64,${data.toString('base64')}`);
});

test('Codex сохраняет ответ инструмента при отказе записи миниатюры', async (t) => {
  const f = await fixture(t, 'screenshot-tool');
  const warnings = [];
  const result = await codex.run(runOptions(f, {
    config: { codexBin: f.bin, artifactsDir: f.bin },
    log: { warn: (_fields, message) => warnings.push(message) },
    workTools: {
      descriptors: [{ name: 'grigdesk_browser', inputSchema: { type: 'object' } }],
      async invoke() {
        return {
          format: 'grigdesk-work-content-v1',
          content: [{
            type: 'image',
            mimeType: 'image/jpeg',
            data: 'AQ==',
          }],
        };
      },
    },
  }));

  assert.equal(result.reply, 'Готово: изменения сохранены.');
  assert.equal(warnings.includes('Codex: не удалось сохранить миниатюру результата инструмента'), true);
  assert.equal(JSON.stringify(result.steps).includes('base64'), false);
});

test('AbortSignal прерывает app-server ход через turn/interrupt и сохраняет sessionId со steps', async (t) => {
  const f = await fixture(t, 'interrupt');
  const controller = new AbortController();
  let outcome;
  const running = codex.run(runOptions(f, { signal: controller.signal }))
    .then((value) => { outcome = { value }; }, (error) => { outcome = { error }; });

  await waitForClientMethod(f.trace, 'turn/start');
  controller.abort();
  await running;

  assert.equal(outcome?.value, undefined, 'остановленный ход не считается успешным ответом');
  assert.equal(outcome?.error?.stopped, true);
  assert.equal(outcome?.error?.message, 'Ход остановлен.');
  assert.equal(outcome?.error?.sessionId, '00000000-0000-7000-8000-000000000049');
  assert.ok(outcome?.error?.steps?.some((step) => (
    step.k === 'tool' && step.id === 'long-command-1' && step.command === 'node long-task.mjs'
  )), 'накопленная до остановки лента сохраняется в ошибке');

  const interrupt = await waitForClientMethod(f.trace, 'turn/interrupt');
  assert.equal(typeof interrupt.id, 'number');
  assert.deepEqual(interrupt.params, {
    threadId: '00000000-0000-7000-8000-000000000049',
    turnId: '00000000-0000-7000-8000-00000000004a',
  });
});

test('Codex ограничивает один multi-file tool двадцатью файлами и 16 КБ diff', () => {
  const sent = [];
  const sink = createStepSink((step) => sent.push(step), { now: () => 149 });
  const normalize = createCodexStepNormalizer();
  const changes = Array.from({ length: 27 }, (_, index) => ({
    path: `src/generated/file-${String(index).padStart(2, '0')}.js`,
    kind: { type: index === 0 ? 'add' : 'update', move_path: null },
    diff: [
      `diff --git a/src/generated/file-${index}.js b/src/generated/file-${index}.js`,
      '@@ -1,3 +1,3 @@',
      `-${'old'.repeat(500)}`,
      `+${'new'.repeat(500)}`,
    ].join('\n'),
  }));

  sink.emitAll(normalize({ method: 'item/started', params: {
    item: { type: 'fileChange', id: 'bounded-change', changes: [], status: 'inProgress' },
  } }));
  sink.emitAll(normalize({ method: 'item/fileChange/patchUpdated', params: {
    itemId: 'bounded-change', changes,
  } }));
  sink.emitAll(normalize({ method: 'item/completed', params: {
    item: { type: 'fileChange', id: 'bounded-change', changes, status: 'completed' },
  } }));

  const tools = sink.steps.filter((step) => step.k === 'tool' && step.id === 'bounded-change');
  assert.equal(tools.length, 1, 'на весь lifecycle остаётся один append-only tool');
  assert.equal(tools[0].changes.length, 20);
  assert.equal(tools[0].files.length, 20);
  assert.equal(tools[0].omittedChanges, 7);
  assert.match(tools[0].preview, /ещё 7 файлов/);
  assert.ok(
    Buffer.byteLength(tools[0].changes.map((change) => change.diff).join(''), 'utf8') <= 16 * 1024,
    'суммарный diff-text одного tool не превышает 16 КБ',
  );
  assert.ok(
    tools[0].changes.every((change) => (
      change.diff.includes('-old') && change.diff.includes('+new')
    )),
    'сбалансированное сокращение сохраняет начало и добавленную сторону diff',
  );
  assert.deepEqual(sink.steps, sent, 'SSE и сохранённая история видят один и тот же bounded step');
});

test('Codex передаёт код завершения Bash отдельным полем результата', () => {
  const normalize = createCodexStepNormalizer();
  const sink = createStepSink(null, { now: () => 149 });
  const output = '# GrigDesk — общие правила\n\nСодержимое файла';

  sink.emitAll(normalize({
    method: 'item/completed',
    params: {
      item: {
        type: 'commandExecution',
        id: 'app-server-command',
        status: 'failed',
        command: 'cat CLAUDE.md; rg --files -g AGENTS.md docs',
        aggregatedOutput: output,
        exitCode: 1,
      },
    },
  }));
  sink.emitAll(normalize({
    type: 'item.completed',
    item: { type: 'command_execution', id: 'legacy-command', command: 'pwd', exit_code: 0 },
  }));
  sink.emitAll(normalize({
    method: 'item/completed',
    params: { item: { type: 'commandExecution', id: 'no-code', status: 'failed', exitCode: null } },
  }));

  const results = JSON.parse(JSON.stringify(sink.steps)).filter((step) => step.k === 'res');

  assert.deepEqual(results.map(({ name, ok, exitCode }) => [name, ok, exitCode]), [
    ['Bash', false, 1],
    ['Bash', true, 0],
    ['Bash', false, undefined],
  ]);
  assert.equal(results[0].text, output);
});

test('Codex: запись файлов через shell называется в свёрнутой строке Bash', () => {
  // Ultrafast-модели пишут код не через apply_patch, а через `cat > P <<'EOF'` внутри
  // `/bin/bash -lc`. Для app-server это обычный commandExecution без диффа: строка
  // показывала серый Bash с началом команды, и человек читал ленту как «агент ничего
  // не писал», хотя на диске появились файлы. Путь и знак записи — единственное, что
  // можно извлечь честно; сам код в ленту не дублируем.
  const sink = createStepSink(null, { now: () => 150 });
  const normalize = createCodexStepNormalizer();

  const bashOf = (id, script) => normalize({
    method: 'item/completed',
    params: {
      item: {
        type: 'commandExecution',
        id,
        status: 'completed',
        exit_code: 0,
        command: ['/bin/bash', '-lc', script],
      },
    },
  });
  const toolOf = (id) => sink.steps.find((step) => step.k === 'tool' && step.id === id);

  // Формы взяты из сохранённой ленты реального ultrafast-чата: кавычки внутри `-lc`
  // экранированы, запись идёт после `mkdir -p … &&`, несколько файлов в одной команде.
  const cases = [
    [
      'heredoc',
      'mkdir -p "/tmp/run" && cat > "/tmp/run/src/a.ts" <<\'EOF\'\nexport const a = 1;\nEOF',
      ['/tmp/run/src/a.ts'],
    ],
    ['append', 'cat >> ../journal.md <<\'EOF\'\n\n## Шаг 1\nEOF', ['../journal.md']],
    [
      'tee',
      'python3 - <<\'PY\' | tee \'/tmp/run/prod-http.log\'\nprint(1)\nPY',
      ['/tmp/run/prod-http.log'],
    ],
    [
      'redirect-eol',
      'docker ps --format \'{{.Names}}\' > /tmp/run/containers.txt',
      ['/tmp/run/containers.txt'],
    ],
    [
      'sed',
      'sed -i \'s/baseUrl: .*/baseUrl: "http:\/\/localhost:5173",/\' /tmp/run/ui/vite.config.ts',
      ['/tmp/run/ui/vite.config.ts'],
    ],
    [
      'two-writes',
      'cat > /tmp/run/x.js <<\'EOF\'\n1\nEOF\ncat > /tmp/run/y.js <<\'EOF\'\n2\nEOF',
      ['/tmp/run/x.js', '/tmp/run/y.js'],
    ],
  ];

  for (const [label, script, files] of cases) {
    sink.steps.length = 0;
    sink.emitAll(bashOf(`w-${label}`, script));

    const tool = toolOf(`w-${label}`);

    assert.equal(tool?.name, 'Bash', `${label}: имя инструмента не меняется`);
    assert.deepEqual(tool?.files, files, `${label}: строка называет записанные файлы`);
    assert.match(tool?.title || '', /→\s*\d+\s*файл/, `${label}: свёрнутый заголовок говорит о записи`);
    assert.ok(
      tool?.title.endsWith(files.map((file) => file.split('/').pop()).join(', ')),
      `${label}: заголовок перечисляет имена файлов`,
    );
  }

  // Чтение, поиск и запуск тестов файлом не являются: у таких строк `files` нет,
  // заголовок остаётся первой строкой команды.
  sink.steps.length = 0;
  sink.emitAll(bashOf('r-1', 'cat CLAUDE.md && rg -n "steps" server/src | head -20'));

  const read = toolOf('r-1');

  assert.equal(read?.files, undefined, 'чтение и поиск не называются записью');
  // Без записи заголовок остаётся прежним — первая строка команды вместе с обёрткой `-lc`.
  assert.equal(read?.title, '/bin/bash -lc cat CLAUDE.md && rg -n "steps" server/src | head -20');

  // `2>/dev/null` и `>/dev/null` — не запись файла, несмотря на `>`.
  sink.steps.length = 0;
  sink.emitAll(bashOf('r-2', 'ls missing 2>/dev/null >/dev/null; echo ok'));

  assert.equal(toolOf('r-2')?.files, undefined, 'перенаправление в /dev/null не считается записью');
});

test('Codex сообщает id thread до первого шага хода', async (t) => {
  const f = await fixture(t, 'early-thread-notification');
  const seen = [];
  const live = [];
  const result = await codex.run(runOptions(f, {
    onStep: (step) => live.push(step),
    onSessionCreated: (id) => { seen.push({ id, stepsBefore: live.length }); },
  }));

  // Перезапуск сервера посреди хода не должен оставить чат без id для thread/resume:
  // id уходит вызывающему сразу после handshake, до первого шага ленты.
  assert.deepEqual(seen, [{ id: result.sessionId, stepsBefore: 0 }]);
});

test('Codex сохраняет ход, статус правки и ответ после больших событий', {
  timeout: 15_000,
}, async (t) => {
  const f = await fixture(t);
  const source = await readFile(f.bin, 'utf8');
  const warnings = [];

  // CLI передаёт всё содержимое удаляемого файла перед threadId и turnId.
  // Большие строки пишем по частям прямо в pipe, без копии в trace.jsonl.
  await writeFile(f.bin, source.replace('if (isMain) runFixture();', `
let count = 0;
const block = Buffer.alloc(64 * 1024, 0x61);

// Поток не хранит вторую копию большого события.
// Цикл учитывает неполную запись блока в pipe.
function large(event) {
  const [before, after] = JSON.stringify(event).split('LARGE');

  writeSync(1, before);

  for (let index = 0; index < 512; index += 1) {
    let offset = 0;

    while (offset < block.length) {
      offset += writeSync(1, block, offset);
    }
  }

  writeSync(1, after + '\\n');
}

if (isMain) runFixture({
  onTurn({ send, activeTurn, threadId }) {
    count += 1;

    const turnId = activeTurn.id;
    const changes = [{
      path: 'example.txt',
      kind: { type: 'delete' },
      diff: 'LARGE',
    }];
    const item = {
      type: 'fileChange',
      id: 'edit',
      changes,
      status: 'inProgress',
    };
    const reply = {
      type: 'agentMessage',
      id: 'reply-' + count,
      text: 'Итог ' + count,
      phase: 'final_answer',
    };
    const turn = {
      ...activeTurn,
      status: 'completed',
      items: [reply],
    };

    if (count === 1) {
      large({ method: 'item/started', params: { item, threadId, turnId } });
      item.status = 'failed';
      large({ method: 'item/completed', params: { item, threadId, turnId } });
      turn.items.unshift(item);
      large({ method: 'turn/completed', params: { threadId, turn } });
    } else if (count === 2) {
      large({ method: 'item/completed', params: { item, threadId: 'other', turnId } });
      large({ method: 'turn/diff/updated', params: { diff: 'LARGE', threadId, turnId } });
      send({ method: 'turn/completed', params: { threadId, turn } });
    } else {
      turn.items.unshift(item);
      turn.status = 'failed';
      turn.error = { message: 'Ход завершился ошибкой после правки' };
      large({ method: 'turn/completed', params: { threadId, turn } });
    }
  },
});`));

  const session = codex.session.open(runOptions(f, {
    log: { warn: (fields) => warnings.push(fields) },
  }));

  t.after(() => session.close());

  const first = await session.send({ message: 'Первый ход' });
  const edit = first.steps.find((step) => step.k === 'tool' && step.id === 'edit');
  const result = first.steps.find((step) => step.k === 'res' && step.id === 'edit');

  assert.equal(first.reply, 'Итог 1');
  assert.deepEqual(edit?.files, ['example.txt']);
  assert.equal(edit?.changes[0].kind, 'delete');
  assert.equal(result?.ok, false);
  assert.equal(first.steps.filter((step) => step.k === 'note' && /превью/iu.test(step.text)).length, 1);
  assert.ok(JSON.stringify(first.steps).length < 10_000);
  assert.equal(warnings.length, 1);
  assert.deepEqual(Object.keys(warnings[0]).sort(), ['bytes', 'method']);
  assert.ok(warnings[0].bytes > 32 * 1024 * 1024);
  assert.equal(warnings[0].method, 'item/started');
  assert.equal(session.alive, true);
  assert.equal(session.busy, false);

  const second = await session.send({ message: 'Второй ход' });

  assert.equal(second.reply, 'Итог 2');
  assert.equal(second.sessionId, first.sessionId);
  assert.equal(second.steps.some((step) => step.id === 'edit'), false);
  assert.equal(second.steps.some((step) => step.k === 'note' && /превью/iu.test(step.text)), false);
  assert.equal(warnings.length, 1);

  const third = await session.send({ message: 'Третий ход' });

  assert.equal(third.deliveryFailure, true);
  assert.equal(third.turnFailure.message, 'Ход завершился ошибкой после правки');
  assert.equal(warnings.length, 2);
  assert.equal(session.alive, true);
});

test('длинный ответ resume закрывает только свою сессию Codex', { timeout: 5000 }, async (t) => {
  const normal = await fixture(t);
  const broken = await fixture(t, 'oversize-resume');
  const neighbor = codex.session.open(runOptions(normal));
  const session = codex.session.open(runOptions(broken, { sessionId: 'test-thread' }));

  t.after(() => neighbor.close());
  t.after(() => session.close());

  await assert.rejects(session.send({ message: 'Продолжай' }), {
    code: 'CODEX_LINE_TOO_LARGE',
    message: /строка Codex превышает 32 МиБ/i,
  });
  assert.equal(session.alive, false);
  assert.equal(session.busy, false);

  const result = await neighbor.send({ message: 'Продолжай' });

  assert.equal(result.reply, 'Готово: изменения сохранены.');
  assert.equal(neighbor.alive, true);
});

test('неудачный thread/resume гасит живую сессию, а не оставляет её повторять отказ', async (t) => {
  // App-server после «no rollout found» остаётся жив, но thread у него нет: живая сессия в
  // пуле отвечала бы этим же отказом на каждый следующий ход, пока не выйдет по простою.
  const f = await fixture(t, 'resume-missing');
  const exits = [];
  const session = codex.session.open({
    ...runOptions(f, { sessionId: '00000000-0000-7000-8000-0000000000ff' }),
    hooks: { onExit: (info) => exits.push(info) },
  });
  t.after(() => session.close());

  await assert.rejects(
    session.send({ message: 'продолжай' }),
    /thread\/resume: no rollout found for thread id 00000000-0000-7000-8000-0000000000ff/,
  );
  assert.equal(session.alive, false, 'сессия без thread гасится сразу, пул увидит мёртвый процесс');

  const deadline = Date.now() + 1_500;
  while (!exits.length && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.equal(exits.length, 1, 'пул узнаёт о закрытии через onExit');
  assert.match(String(exits[0].reason), /не открыл thread: .*no rollout found/);
  // Отказ пришёл от «app-server», а не от самой fixture: процесс жил, пока его не погасили.
  const fixtureErrors = (await readTrace(f.trace)).filter((entry) => entry.direction === 'fixture-error');
  assert.deepEqual(fixtureErrors, []);
});

// ── Окончательный сбой и повторная отправка в ту же сессию (редакция 2 плана) ──
// Ядро узнаёт об автоматическом продолжении только из явных полей результата:
// deliveryFailure без turnRecovery автоматику не включает, а madeProgress приходит
// из событий ТЕКУЩЕГО хода, а не из усечённой ленты.

test('окончательный сетевой сбой: deliveryFailure, код причины и признак работы', async (t) => {
  const f = await fixture(t, 'turn-failed-transport');
  const result = await codex.run(runOptions(f));

  assert.equal(result.deliveryFailure, true, 'ход закрыт сбоем доставки');
  assert.equal(result.sessionId, '00000000-0000-7000-8000-000000000049', 'сессия сохранена');
  assert.equal(result.turnRecovery.canContinue, true, 'принятый ход того же thread продолжаем');
  assert.equal(result.turnRecovery.madeProgress, true, 'commentary — работа модели');
  assert.equal(result.turnFailure.code, 'responseStreamDisconnected');
  assert.match(result.turnFailure.message, /stream disconnected before completion/u);
  assert.ok(Array.isArray(result.steps) && result.steps.length > 0);
  assert.equal(result.cost, null);
});

test('окончательный отказ по лимиту: код ведёт реестр, продолжения нет', async (t) => {
  const f = await fixture(t, 'turn-failed-usage-limit');
  const result = await codex.run(runOptions(f));
  const verdict = classifyTurnFailure(result.turnFailure, CODEX_TURN_FAILURE_RULES);

  assert.equal(result.deliveryFailure, true);
  assert.equal(verdict.kind, 'usage_limit');
  assert.equal(verdict.continuable, false, 'лимит не продолжают автоматически');
});

test('финальная причина берётся из уведомления error, если turn.error пуст', async (t) => {
  const f = await fixture(t, 'turn-failed-notification-only');
  const result = await codex.run(runOptions(f));

  assert.equal(result.deliveryFailure, true, 'уведомление willRetry false финализирует причину');
  assert.match(result.turnFailure.message, /Reconnecting… 5\/5/u);
  assert.equal(result.turnRecovery.madeProgress, true);
});

test('промежуточная причина не превращается в разрешение продолжать', async (t) => {
  const f = await fixture(t, 'turn-failed-intermediate-error');
  const result = await codex.run(runOptions(f));

  assert.equal(result.deliveryFailure, true);
  assert.equal(result.turnFailure.message, 'ход завершился ошибкой', 'willRetry true не финальна');
  assert.equal(result.turnRecovery.canContinue, true, 'но сам ход принят и завершён');
});

test('промежуточный error, затем успех: обычный ход без внешнего продолжения', async (t) => {
  const f = await fixture(t, 'turn-failed-intermediate-then-success');
  const result = await codex.run(runOptions(f));

  assert.equal(result.deliveryFailure, undefined, 'ход закончился успехом');
  assert.equal(result.turnRecovery, undefined, 'разрешения продолжать нет');
  assert.match(String(result.reply), /задача продолжена/u);
});

test('два send в одном thread: сбой, затем успех с новым turn и признаком заново', async (t) => {
  const f = await fixture(t, 'turn-failed-then-success');
  const first = await codex.run(runOptions(f));

  assert.equal(first.deliveryFailure, true);
  assert.equal(first.turnRecovery.madeProgress, true);

  const second = await codex.run(runOptions(f, {
    sessionId: '00000000-0000-7000-8000-000000000049',
    message: 'Предыдущая попытка завершилась временным сбоем. Продолжай с места остановки.',
  }));

  assert.equal(second.deliveryFailure, undefined, 'второй ход успешен');
  assert.equal(second.turnRecovery, undefined);
  assert.equal(second.sessionId, '00000000-0000-7000-8000-000000000049', 'тот же thread');
  assert.match(String(second.reply), /продолжение сохранено/u);

  const trace = await readTrace(f.trace);
  const starts = trace.filter((entry) => entry.direction === 'client'
    && entry.message?.method === 'turn/start');
  const ids = new Set(starts.map((entry) => entry.message?.params?.turnId
    || entry.message?.params?.threadId));

  assert.equal(starts.length, 2, 'ровно две отправки в один thread');
  assert.ok(ids.size >= 1);

  const serverTurns = trace.filter((entry) => entry.direction === 'server'
    && entry.message?.method === 'turn/started')
    .map((entry) => entry.message?.params?.turn?.id);

  assert.ok(serverTurns.length >= 1);
});


test('Codex 0.163: квоты в ходе и простое имеют ключи опроса и не меняют токены', async (t) => {
  const f = await fixture(t, 'live-limits');
  const patches = [];
  const progress = [];
  const session = codex.session.open({
    ...runOptions(f),
    env: { ...f.env, GRIGDESK_CODEX_FIXTURE_CLI_VERSION: '0.163.0' },

    hooks: { onProviderUsage: (patch) => {
      patches.push(patch);

      return true;
    } },
  });

  t.after(() => session.close());

  const result = await session.send({
    message: 'Квоты',
    onProgress: (tokens, info) => progress.push({ tokens, ...info }),
  });
  const deadline = Date.now() + 1000;

  while (patches.length < 3 && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }

  assert.equal(patches.length, 3, JSON.stringify(patches));
  assert.deepEqual(patches.map((patch) => patch.bars[0].key),
    ['codex:primary', 'codex_reserve:primary', 'codex:primary']);
  assert.deepEqual(patches.map((patch) => patch.bars[0].pct), [8, 11, 9]);
  assert.equal(patches[2].bars[0].resetsAt, '2030-01-01T05:00:00.000Z');
  assert.equal(patches[2].bars[0].windowMinutes, 300);
  assert.equal(patches[0].bars[0].key, parseCodexRateLimits({
    rateLimits: { limitId: null, primary: { usedPercent: 8 } },
  })[0].key);
  assert.deepEqual([...new Set(progress.map((item) => item.tokens))], [50, 300]);

  const contexts = progress.filter((item) => item.contextTokens !== undefined);

  assert.ok(contexts.length > 0);
  assert.ok(contexts.every((item) => item.contextTokens === 1000));
  assert.equal(result.contextTokens, 1000);
});

test('Codex разовый запуск передаёт квоты в hook и переживает его исключение', async (t) => {
  for (const throwing of [false, true]) {
    const f = await fixture(t, 'live-limits');
    const patches = [];
    const result = await codex.run(runOptions(f, {
      env: { ...f.env, GRIGDESK_CODEX_FIXTURE_CLI_VERSION: '0.163.0' },
      onProviderUsage: (patch) => {
        patches.push(patch);

        if (throwing) {
          throw new Error('fixture-sink-error');
        }

        return true;
      },
    }));

    assert.equal(result.reply, 'Расход хода посчитан.');
    assert.equal(patches[0]?.bars[0].pct, 8);
    assert.equal(patches.filter((patch) => patch.bars[0].key === 'codex_reserve:primary').length, 1);
  }
});


test('SPEED-CODEX: явный Fast и standard идут в turn/start без смены модели', async (t) => {
  const f = await fixture(t);

  for (const mode of ['fast', 'standard', 'ultrafast']) {
    await codex.run(runOptions(f, { providerSettings: { chatSpeedMode: mode } }));
  }

  const turns = (await readTrace(f.trace))
    .filter((entry) => entry.direction === 'client' && entry.message?.method === 'turn/start')
    .map((entry) => entry.message.params);

  assert.deepEqual(turns.map((turn) => turn.serviceTierForTurn), ['priority', 'default', 'ultrafast']);
  assert.equal(turns.every((turn) => turn.model === 'gpt-contract-0.149'), true);
  assert.equal(turns.every((turn) => turn.effort === 'medium'), true);
});

test('SPEED-CODEX-LEGACY: отсутствие chatSpeedMode оставляет native inheritance', async (t) => {
  const f = await fixture(t);

  await codex.run(runOptions(f));

  const turns = (await readTrace(f.trace))
    .filter((entry) => entry.direction === 'client' && entry.message?.method === 'turn/start');

  assert.equal(Object.hasOwn(turns[0].message.params, 'serviceTierForTurn'), false);
});

test('SPEED-CODEX-SESSION-TIER: базовая скорость сессии видна в ленте первого хода', async (t) => {
  const f = await fixture(t);
  const source = await readFile(f.bin, 'utf8');

  // Codex отдаёт serviceTier сессии в ответе thread/start: он унаследован из config.toml.
  // onTurn закрывает каждый ход, чтобы живая сессия приняла два send в одном процессе.
  await writeFile(f.bin, source.replace('if (isMain) runFixture();', `
if (isMain) runFixture({
  effectiveSettings: { serviceTier: 'ultrafast' },
  onTurn({ send, activeTurn, threadId }) {
    send({ method: 'item/completed', params: {
      threadId, turnId: activeTurn.id,
      item: { type: 'agentMessage', id: 'answer-' + activeTurn.id,
        phase: 'final_answer', text: 'Готово' },
    } });
    send({ method: 'turn/completed', params: {
      threadId, turn: { ...activeTurn, status: 'completed', items: [], error: null },
    } });
  },
});`));

  const notes = (result) => result.steps
    .filter((step) => step.k === 'note' && /скорость сессии Codex/iu.test(step.text))
    .map((step) => ({ level: step.level ?? 'info', text: step.text }));

  const explicit = await codex.run(runOptions(f, { providerSettings: { chatSpeedMode: 'standard' } }));

  assert.deepEqual(notes(explicit), [{
    level: 'info',
    text: 'Базовая скорость сессии Codex — Ultrafast (config.toml или сохранена в thread); '
      + 'ход идёт с выбранной в чате скоростью Обычная.',
  }]);

  const matching = await codex.run(runOptions(f, { providerSettings: { chatSpeedMode: 'ultrafast' } }));

  assert.deepEqual(notes(matching), []);

  const session = codex.session.open(runOptions(f));

  t.after(() => session.close());

  const first = await session.send({ message: 'первый' });
  const second = await session.send({ message: 'второй' });

  // Наследование предупреждает один раз за сессию, а не на каждом ходу.
  assert.deepEqual(notes(first), [{
    level: 'warn',
    text: 'Скорость сессии Codex — Ultrafast: унаследована из config.toml или сохранена в thread, '
      + 'чат её не выбирал. Выберите скорость чата, чтобы управлять ею явно.',
  }]);
  assert.deepEqual(notes(second), []);
});


test('SPEED-CODEX-PERSISTENT: предупреждение об Ultrafast при открытии и возобновлении чата',
  { timeout: 10_000 }, async (t) => {
  const f = await fixture(t);
  const speedWarning = 'Configured service tier `ultrafast` is not advertised as supported for model '
    + '`gpt-contract-0.149` and will be omitted from requests.';
  const otherWarning = 'Проверочное предупреждение Codex.';

  // Codex может предупредить о базовой скорости ещё до ответа на thread/resume.
  // Отдельное предупреждение уже внутри хода должно остаться в ленте.
  const source = await readFile(f.bin, 'utf8');

  await writeFile(f.bin, source.replace('if (isMain) runFixture();', `
if (isMain) runFixture({
  onThread({ send, threadId }) {
    const message = ${JSON.stringify(speedWarning)};

    send({
      method: 'warning',
      params: { threadId, message },
    });
  },
  onTurn({ send, activeTurn, threadId }) {
    const message = ${JSON.stringify(otherWarning)};

    send({
      method: 'warning',
      params: { threadId, message },
    });
    send({ method: 'item/completed', params: {
      threadId, turnId: activeTurn.id,
      item: { type: 'agentMessage', id: 'answer-' + activeTurn.id,
        phase: 'final_answer', text: 'Готово' },
    } });
    send({ method: 'turn/completed', params: {
      threadId, turn: { ...activeTurn, status: 'completed', items: [], error: null },
    } });
  },
});`));

  const warnings = (result) => result.steps.filter((step) => step.level === 'warn').map((step) => step.text);
  const fresh = await codex.run(runOptions(f, {
    providerSettings: { chatSpeedMode: 'standard' },
  }));

  assert.deepEqual(warnings(fresh), [otherWarning]);

  const saved = { chatSpeedMode: 'ultrafast', blockDirectSsh: true };
  const session = codex.session.open(runOptions(f, { providerSettings: saved }));
  let sessionId;

  t.after(() => session.close());

  try {
    const first = await session.send({ message: 'первый' });

    assert.deepEqual(warnings(first), [speedWarning, otherWarning]);

    sessionId = first.sessionId;

    const second = await session.send({ message: 'второй' });

    assert.deepEqual(warnings(second), [otherWarning]);
  } finally {
    await session.close();
  }

  const resumed = codex.session.open(runOptions(f, {
    sessionId,
    providerSettings: { ...saved, chatSpeedMode: 'standard' },
  }));

  try {
    const normal = await resumed.send({ message: 'обычный' });

    assert.deepEqual(warnings(normal), [otherWarning]);
  } finally {
    await resumed.close();
  }

  const inherited = await codex.run(runOptions(f, { sessionId }));

  assert.deepEqual(warnings(inherited), [speedWarning, otherWarning]);

  const wire = (await readTrace(f.trace)).filter((entry) => entry.direction === 'client');
  const turns = wire.filter((entry) => entry.message?.method === 'turn/start');
  const resume = wire.find((entry) => entry.message?.method === 'thread/resume');

  // Codex сохраняет serviceTier для последующих ходов даже после закрытия процесса.
  // Выбор чата ограничен serviceTierForTurn и не меняет наследуемую скорость.
  for (const { message } of wire) {
    if (['thread/start', 'thread/resume', 'turn/start'].includes(message.method)) {
      assert.equal(Object.hasOwn(message.params, 'serviceTier'), false);
      assert.equal(Object.hasOwn(message.params.config ?? {}, 'service_tier'), false);
    }
  }

  assert.deepEqual(turns.map((entry) => entry.message.params.serviceTierForTurn),
    ['default', 'ultrafast', 'ultrafast', 'default', undefined]);
  assert.equal(resume.message.params.threadId, sessionId);
  assert.equal(turns.every((entry) => entry.message.params.model === 'gpt-contract-0.149'), true);
  assert.equal(turns.every((entry) => entry.message.params.effort === 'medium'), true);
  assert.deepEqual(saved, { chatSpeedMode: 'ultrafast', blockDirectSsh: true });
});
