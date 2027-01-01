import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';

import { mediaRoute } from '../../server/src/lib/dshMedia/catalog.ts';
import { runQwenHarness } from '../../server/src/lib/qwen/harness.ts';
import { createGlmAdapter } from '../../server/src/lib/executors/glm.ts';
import { createWorkTools, withBrowserToolPolicy } from '../../server/src/lib/executors/index.ts';
import qwen from '../../server/src/lib/executors/qwen.ts';
import {
  chatMediaRoots, liveMediaPort, turnMedia, type MediaPort,
} from '../../server/src/lib/executors/work-tools/media.ts';
import { createWorkIpc } from '../../server/src/lib/executors/workIpc.ts';
import { testDeepSeekBinarySelection } from '../helpers/deepseekBinary.mts';
import { testWithDeepSeekBinary } from '../helpers/deepseekIntegration.mts';
import { glmBinaryFixture } from '../helpers/glmBinary.mts';
import { glmTextReply, glmToolCall } from '../helpers/glmProductionFixture.mts';
import { qwenFixture, sourceSettings } from '../helpers/qwenFixture.mjs';
import { chatAppFixture, seedChatFile, TEST_MODEL_REF, waitFor } from './helpers/chat-turns.js';

const route = mediaRoute('qwen', 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1')!;
const glm = mediaRoute('glm', 'api')!;
const args = { action: 'run', prompt: 'Море на закате' };

test('Маршрут медиа берётся из текущего профиля, без запасного ключа API', async (t) => {
  const { config, writeSettings } = await qwenFixture(t, { settings: {} });

  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';
  assert.deepEqual(qwen.mediaAccess?.(config)?.route, route);
  process.env.GRIGDESK_QWEN_SERVICE = 'coding-intl';
  assert.equal(qwen.mediaAccess?.(config), undefined);
  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';
  await writeSettings(sourceSettings());
  assert.equal(qwen.mediaAccess?.(config), undefined);

  const env = {
    ZAI_API_KEY: 'synthetic-api',
    ZAI_CODING_API_KEY: 'synthetic-plan',
    GRIGDESK_GLM_API_MODE: 'coding-plan',
  };
  const adapter = createGlmAdapter({
    env,
    admission: [{ mode: 'api', compatibility: 'fixture' }, { mode: 'coding-plan', compatibility: 'fixture' }],
  });
  const home = { glmRuntimeHome: tmpdir() };

  assert.equal(adapter.mediaAccess(home), undefined);
  env.GRIGDESK_GLM_API_MODE = 'api';
  assert.deepEqual(adapter.mediaAccess(home)?.route, glm);
  assert.equal(createGlmAdapter({ env, admission: [] }).mediaAccess(home), undefined);
});

test('Домашняя папка не открывает для загрузки файлы других разговоров', () => {
  const cwd = tmpdir();
  const home = join(cwd, 'app-data');
  const artifacts = join(home, 'artifacts');
  const owned = join(artifacts, 'mine');
  const attachments = join(home, 'attachments');
  const roots = {
    cwd,
    extraDirs: [],
    attachments,
    owned: [owned],
    privateDirs: [artifacts, home],
  };

  assert.deepEqual(chatMediaRoots(roots, { images: [join(owned, 'image.png')] }), [cwd, attachments, owned]);
  assert.deepEqual(chatMediaRoots(roots, { images: [join(artifacts, 'other', 'image.png')] }), []);
  assert.deepEqual(chatMediaRoots(roots, { mask: 'app-data/artifacts/mine/../other/mask.png' }), []);
  assert.deepEqual(chatMediaRoots(roots, { video: join(home, 'state', 'input.mp4') }), []);
  assert.deepEqual(chatMediaRoots(roots, { mask: '.git/reference.png' }), []);
});

test('MCP публикует только доступные операции, сохраняя ограничения профиля', async () => {
  const media: MediaPort = {
    route: glm,
    invoke: async (name, input) => ({ name, input }),
  };
  const permissionMode = 'default';
  const workToolPolicy = withBrowserToolPolicy(undefined, permissionMode, glm);
  const registry = createWorkTools({
    media,
    permissionMode,
    workToolPolicy,
  });
  const names = registry.descriptors.map(({ name }) => name);

  assert.ok(names.includes('generate_image') && names.includes('generate_video'));
  assert.ok(!names.includes('edit_image') && !names.includes('extend_video'));
  assert.deepEqual(await registry.invoke('generate_image', args), {
    name: 'generate_image', input: { prompt: args.prompt },
  });
  assert.deepEqual(await registry.invoke('generate_image', { action: 'wrong' }), {
    ok: false, error: 'action_not_allowed',
  });

  for (const mode of ['plan', 'read-only', 'unknown']) {
    const restricted = createWorkTools({ media, permissionMode: mode });

    assert.deepEqual(await restricted.invoke('generate_image', args), { ok: false, error: 'tool_not_found' });
  }

  const restricted = createWorkTools({
    media,
    permissionMode,
    workToolPolicy: withBrowserToolPolicy({ revision: 1, allowedActions: {} }, permissionMode, glm),
  });

  assert.deepEqual(await restricted.invoke('generate_image', args), {
    ok: false, error: 'action_not_allowed',
  });
});

test('Повторно используемый MCP спрашивает даже в auto и сохраняет файл в текущем ходе', async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'dsh-media-port-'));

  t.after(() => rm(root, { force: true, recursive: true }));

  const png = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
  const sent: string[] = [];
  const prompts: string[] = [];
  const finished = Promise.withResolvers<void>();
  let allow = false;
  let turn: { workToolScopeKey: string; media: MediaPort['invoke'] } | undefined;
  const port = liveMediaPort(route, 'chat', () => turn);
  const registry = createWorkTools({ media: port, permissionMode: 'auto' });
  const controller = new AbortController();
  const create = (folder: string) => turnMedia({
    route,
    folder,
    access: () => ({ route, key: 'synthetic-secret' }),
    roots: async () => [root],
    signal: controller.signal,
    finished: finished.promise,
    confirm: async (summary) => {
      prompts.push(summary);

      return allow;
    },
    fetcher: async (url, init) => {
      sent.push(String(url));

      if (init?.method === 'POST') {
        return Response.json({
          output: { choices: [{ message: { content: [{ image: 'https://cdn.aliyuncs.com/out.png' }] } }] },
        });
      }

      assert.equal(new Headers(init?.headers).get('authorization'), null);

      return new Response(png);
    },
  });
  const invoke = async () => await registry.invoke('generate_image', args) as {
    ok: boolean;
    path?: string;
  };

  assert.equal((await invoke()).ok, false);
  turn = { workToolScopeKey: 'chat', media: create(root) };
  assert.equal((await invoke()).ok, false);
  assert.equal(sent.length, 0);
  assert.match(prompts[0]!, /qwen-image-3.5.*Token Plan/u);
  assert.match(prompts[0]!, /Море на закате/u);
  assert.doesNotMatch(JSON.stringify(registry.descriptors), /synthetic-secret/u);

  const next = join(root, 'results');

  await mkdir(next);
  allow = true;
  turn = { workToolScopeKey: 'other', media: create(next) };
  assert.equal((await invoke()).ok, false);
  turn.workToolScopeKey = 'chat';

  const result = await invoke();

  assert.equal(result.ok, true);
  assert.equal(dirname(result.path!), next);
  assert.deepEqual(await readFile(result.path!), png);
  assert.deepEqual(await readdir(root), ['results']);
  assert.equal(prompts.length, 2);
  assert.equal(sent.length, 2);

  finished.resolve();
  await finished.promise;
  assert.equal((await invoke()).ok, false);
  assert.equal(sent.length, 2);
});

test('Смена подключения в процессе подтверждения отменяет отправку', async () => {
  let key = 'synthetic-initial';
  let sent = false;
  const invoke = turnMedia({
    route,
    folder: tmpdir(),
    access: () => ({ key, route }),
    roots: async () => [tmpdir()],
    signal: new AbortController().signal,
    finished: Promise.withResolvers<void>().promise,
    confirm: async () => {
      key = 'synthetic-replaced';

      return true;
    },
    fetcher: async () => {
      sent = true;

      return new Response(null, { status: 400 });
    },
  });
  const result = await invoke('generate_image', { prompt: args.prompt });

  assert.deepEqual(result, { ok: false, error: 'Генерация не подтверждена.' });
  assert.equal(sent, false);
});

test('Маршрут чата запрашивает разовое разрешение до отправки задания в режиме auto', {
  skip: process.platform !== 'linux',
}, async (t) => {
  const calls: string[] = [];
  const executor = {
    id: TEST_MODEL_REF.provider,
    workdir: { switch: 'resume', roots: 'multi' },
    modes: () => [{ id: 'default' }, { id: 'auto' }, { id: 'plan' }],
    mediaAccess: () => ({ route, key: 'synthetic-only' }),
    async run(options) {
      const result = await options.workTools.invoke('generate_image', args);

      return {
        sessionId: 'media-session',
        reply: JSON.stringify(result),
        steps: [],
      };
    },
  };
  const root = await mkdtemp(join(tmpdir(), 'media-chat-'));
  const { app, events } = await chatAppFixture(t, {
    executor,
    root,
    configOverrides: { dataStateDir: join(root, 'state') },
  });
  const chatKey = 'media-chat';

  await seedChatFile(app, {
    id: chatKey,
    modelRef: TEST_MODEL_REF,
    messages: [],
    createdAt: Date.now(),
  });
  t.mock.method(globalThis, 'fetch', async (url) => {
    calls.push(String(url));

    return new Response(null, { status: 400 });
  });

  const request = app.inject({
    method: 'POST',
    url: '/api/chat',
    payload: {
      chatKey,
      modelRef: TEST_MODEL_REF,
      message: 'Нарисуй море',
      mode: 'auto',
    },
  }).then((response) => response);
  const event = await waitFor(() => events.find((item) => item.event === 'chat-permission'));

  assert.equal(event.data.canRemember, false);
  assert.equal(event.data.chatKey, chatKey);
  assert.match(event.data.input.description, /Море на закате/u);
  assert.doesNotMatch(JSON.stringify(event.data), /synthetic-only/u);
  assert.deepEqual(calls, []);

  const answer = await app.inject({
    method: 'POST',
    url: '/api/chat/permission/' + event.data.pid,
    payload: { allow: false },
  });

  assert.equal(answer.statusCode, 200);

  const response = await request;

  assert.equal(response.statusCode, 200);
  assert.match(response.json().reply, /не подтверждена/u);
  assert.deepEqual(calls, []);
});

testWithDeepSeekBinary('Настоящий Harness видит медиа через MCP и возвращает путь в запросе Qwen', {
  timeout: 180_000, skip: process.platform !== 'linux',
}, async (t) => {
  const fixture = await qwenFixture(t, { settings: {} });
  const { config: binary } = await testDeepSeekBinarySelection();
  const config = { ...fixture.config, ...binary };
  const chatApi = 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1';
  const id = 'qwen4-35b-a3b';
  const name = 'mcp__grigdesk-work__generate_image';
  const calls: string[] = [];
  const requests: Record<string, unknown>[] = [];
  const media: MediaPort = {
    route,
    async invoke(tool, input) {
      calls.push(tool);
      assert.deepEqual(input, { prompt: args.prompt });

      return { ok: true, path: join(fixture.workspace, 'synthetic-result.png') };
    },
  };
  const permissionMode = 'auto';
  const workTools = createWorkTools({ media, permissionMode });
  const ipc = await createWorkIpc({ workTools });

  t.after(() => ipc.close());
  process.env.GRIGDESK_QWEN_SERVICE = 'qwencloud-token';

  const local = globalThis.fetch;

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    if (String(url) === chatApi + '/models') {
      return Response.json({ data: [{ id }] });
    }
    if (new URL(url).hostname === 'models.dev') {
      return new Response(null, { status: 404 });
    }
    if (String(url) !== chatApi + '/chat/completions') {
      assert.equal(new URL(url).hostname, '127.0.0.1');

      return local(url, init);
    }

    requests.push(JSON.parse(Buffer.from(init.body).toString()));

    const first = requests.length === 1;
    const stream = first ? glmToolCall(name, args) : glmTextReply('Путь получен');
    const deltas = stream.deltas.map((delta, index) => {
      const done = index === stream.deltas.length - 1;
      const choice = {
        index: 0,
        delta,
        finish_reason: done ? first ? 'tool_calls' : 'stop' : null,
      };
      const chunk = {
        id: 'chatcmpl-media',
        object: 'chat.completion.chunk',
        model: id,
        choices: [choice],
      };

      return 'data: ' + JSON.stringify(chunk) + '\n\n';
    });

    return new Response(deltas.join('') + 'data: [DONE]\n\n', {
      headers: { 'content-type': 'text/event-stream' },
    });
  });

  const signal = AbortSignal.timeout(120_000);
  const preparedRuntime = await qwen.prepareRuntime!(config, { signal });
  const result = await runQwenHarness({
    config,
    preparedRuntime,
    chatKey: 'qwen-media-test',
    model: id + '(openai)',
    cwd: fixture.workspace,
    message: 'Нарисуй море',
    permissionMode,
    effort: 'none',
    signal,
    workTools,
    mcpServers: [{ name: 'grigdesk-work', ...ipc.mcpServer }],
    onPermission: async () => ({ allow: true }),
  }, { fetch: globalThis.fetch, marketplaceFetch: globalThis.fetch });

  assert.equal(result.reply, 'Путь получен');
  assert.equal(requests[0]?.max_tokens, 131_072);
  assert.match(JSON.stringify(requests[0]?.tools), /mcp__grigdesk-work__extend_video/u);
  assert.match(JSON.stringify(requests[1]?.messages), /synthetic-result\.png/u);
  assert.deepEqual(calls, ['generate_image']);
});

testWithDeepSeekBinary('GLM принимает через MCP только разрешённые для API операции медиа', {
  timeout: 150_000, skip: process.platform !== 'linux',
}, async (t) => {
  const name = 'mcp__grigdesk-work__generate_video';
  const calls: string[] = [];
  const fixture = await glmBinaryFixture(t, {
    respond: (_payload, index) => index === 0 ? glmToolCall(name, args) : glmTextReply(),
  });
  const media: MediaPort = {
    route: glm,
    async invoke(tool, input) {
      calls.push(tool);
      assert.deepEqual(input, { prompt: args.prompt });

      return { ok: true, path: join(fixture.cwd, 'synthetic-result.mp4') };
    },
  };
  const permissionMode = 'auto';
  const workTools = createWorkTools({ media, permissionMode });
  const ipc = await createWorkIpc({ workTools });

  t.after(() => ipc.close());
  await fixture.run({
    permissionMode,
    workTools,
    mcpServers: [{ name: 'grigdesk-work', ...ipc.mcpServer }],
  });

  const inventory = JSON.stringify(fixture.mock.requests[0]?.payload.tools);

  assert.match(inventory, /mcp__grigdesk-work__generate_image/u);
  assert.doesNotMatch(inventory, /mcp__grigdesk-work__(?:edit_image|extend_video)/u);
  assert.match(JSON.stringify(fixture.mock.requests[1]?.payload.messages), /synthetic-result\.mp4/u);
  assert.deepEqual(calls, ['generate_video']);
});
