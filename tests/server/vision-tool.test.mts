import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import {
  createWorkTools, withReadToolPolicy,
} from '../../server/src/lib/executors/index.ts';
import { deepSeekWorkActions } from '../../server/src/lib/deepseek/toolPermissionPolicy.ts';
import { resolveCatalogVisionModel } from '../../server/src/lib/chat/visionModel.ts';
import { ChatArtifactRuns } from '../../server/src/lib/chat/artifactRuns.ts';
import { readChatImage } from '../../server/src/lib/chat/chatImages.ts';
import { chatVisionRoots } from '../../server/src/lib/chat/visionRoots.ts';
import {
  buildVisionPrompt, lowestVisionEffort, parseVisionInput,
} from '../../server/src/lib/executors/work-tools/vision.ts';
import { validateModelOnlyInput } from '../../server/src/lib/executors/scopedDsh.ts';
import { chatAttachmentsBlock } from '../../server/src/lib/chat/attachments.ts';

// Однопиксельный PNG: сигнатура и расширение проходят общий читатель картинок,
// а байты не зависят от сторонних библиотек.
const PNG = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c489'
  + '0000000d4944415478da63f8cfc0f01f00050001ff8993f6c60000000049454e44ae426082',
  'hex',
);

// Тестовая папка живёт до конца проверки: корни vision совпадают с рабочей папкой
// разговора, а симлинк создаётся в том же каталоге рядом с обычным файлом.
async function fixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vision-tool-'));

  await fs.writeFile(path.join(root, 'photo.png'), PNG);
  t.after(() => fs.rm(root, {
    recursive: true,
    force: true,
  }));

  return root;
}

function fakeExecutor(calls: Record<string, unknown>[], reply = 'На изображении красный круг.') {
  return {
    untrustedInput: {
      text: true,
      images: true,
      maxImages: 20,
      mediaTypes: ['image/png'],
    },
    async runUntrusted(options: Record<string, unknown>) {
      calls.push(options);

      return { reply };
    },
    run() {
      throw new Error('обычный run не должен вызываться');
    },
  };
}

function toolsFor(root: string, options: {
  resolveVisionModel?: () => Promise<unknown>;
  executor?: unknown;
  timeoutMs?: number;
} = {}) {
  const calls: Record<string, unknown>[] = [];
  const executor = options.executor ?? fakeExecutor(calls);

  return {
    calls,
    tools: createWorkTools({
      workToolPolicy: withReadToolPolicy({
        revision: 1,
        allowedActions: { supervised_ssh: ['list'] },
      }),
      visionProvider: 'glm',
      visionConfig: {},
      visionProviderSettings: () => ({}),
      visionRoots: () => ({
        cwd: root,
        extraDirs: [],
        imageRoots: [],
        fixedImageRoots: [],
      }),
      resolveVisionModel: options.resolveVisionModel ?? (async () => ({
        provider: 'glm',
        model: '["zai","glm-5.3-flash"]',
        efforts: ['high', 'low'],
      })),
      visionExecutorResolver: async () => executor,
      ...(options.timeoutMs ? { visionTimeoutMs: options.timeoutMs } : {}),
    }),
  };
}

test('VISION-T1: descriptor и политика чтения разрешают describe в read-only', async (t) => {
  const root = await fixture(t);
  const { tools } = toolsFor(root);
  const policy = withReadToolPolicy({
    revision: 1,
    allowedActions: { supervised_ssh: ['list'] },
  });
  const descriptor = tools.descriptors.find((entry) => entry.name === 'grigdesk_vision') as any;

  assert.equal(policy?.revision, 4);
  assert.deepEqual(policy?.allowedActions.grigdesk_vision, ['describe']);
  assert.deepEqual(policy?.allowedActions.grigdesk_help, ['index', 'search', 'read']);
  assert.deepEqual(policy?.allowedActions.supervised_ssh, ['list']);
  assert.ok(descriptor);
  assert.equal(descriptor.description.includes('недоверенный текст'), true);
  assert.deepEqual(descriptor.inputSchema.properties.action.enum, ['describe']);
  assert.equal(descriptor.inputSchema.required.includes('path'), true);
  assert.equal(descriptor.inputSchema.additionalProperties, false);
  assert.deepEqual(deepSeekWorkActions(tools)['mcp__grigdesk-work__grigdesk_vision'], {
    describe: 'read',
  });
});

test('VISION-T2: путь вне корней и симлинк отклоняются до вызова модели', async (t) => {
  const root = await fixture(t);
  const { tools, calls } = toolsFor(root);

  await fs.symlink(path.join(root, 'photo.png'), path.join(root, 'link.png'));

  assert.equal(((await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: '../outside.png',
  })) as any).error, 'outside_workdir');
  assert.equal(((await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: '/etc/passwd',
  })) as any).error, 'outside_workdir');
  assert.equal(((await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: 'link.png',
  })) as any).error, 'not_found');
  assert.equal(calls.length, 0);
});

test('VISION-T3: фейковый runUntrusted получает байты и возвращает описание', async (t) => {
  const root = await fixture(t);
  const { tools, calls } = toolsFor(root);
  const result = await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: 'photo.png',
    question: 'Какого цвета фигура?',
  }) as any;

  assert.equal(result.ok, true);
  assert.equal(result.path, 'photo.png');
  assert.equal(result.provider, 'glm');
  assert.equal(result.model, '["zai","glm-5.3-flash"]');
  assert.equal(result.truncated, false);
  assert.match(result.description, /Недоверенный текст vision-модели/u);
  assert.match(result.description, /красный круг/u);
  assert.equal(calls.length, 1);

  const call = calls[0]!;

  assert.deepEqual(call.images, [{
    mediaType: 'image/png',
    data: PNG.toString('base64'),
  }]);
  assert.equal(call.effort, 'low');
  assert.match(String(call.message), /Какого цвета фигура/u);
  assert.equal('cwd' in call, false);
  assert.equal('tools' in call, false);
});

test('VISION-T4: нет vision-модели — no_vision_model без вызова модели', async (t) => {
  const root = await fixture(t);
  const { tools, calls } = toolsFor(root, {
    resolveVisionModel: async () => null,
  });
  const result = await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: 'photo.png',
  }) as any;

  assert.equal(result.ok, false);
  assert.equal(result.error, 'no_vision_model');
  assert.match(result.message, /нет модели с поддержкой изображений/u);
  assert.equal(calls.length, 0);
});

test('VISION-T5: таймаут vision-вызова возвращает vision_timeout', async (t) => {
  const root = await fixture(t);
  const { tools } = toolsFor(root, {
    executor: {
      untrustedInput: {
        text: true,
        images: true,
        maxImages: 20,
        mediaTypes: ['image/png'],
      },
      runUntrusted: () => new Promise(() => {}),
    },
    timeoutMs: 20,
  });
  const result = await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: 'photo.png',
  }) as any;

  assert.equal(result.ok, false);
  assert.equal(result.error, 'vision_timeout');
  assert.match(result.message, /не ответила/u);
});

test('VISION-T5b: model_timeout транспорта переводится в vision_timeout', async (t) => {
  const root = await fixture(t);
  const { tools } = toolsFor(root, {
    executor: {
      untrustedInput: {
        text: true,
        images: true,
        maxImages: 20,
        mediaTypes: ['image/png'],
      },
      runUntrusted: async () => {
        throw Object.assign(new Error('Сервис Qwen не ответил за отведённое время.'), {
          code: 'model_timeout',
        });
      },
    },
  });
  const result = await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: 'photo.png',
  }) as any;

  assert.equal(result.ok, false);
  assert.equal(result.error, 'vision_timeout');
});

test('VISION-T6: аргументы со служебными полями и без path отклоняются', async (t) => {
  const root = await fixture(t);
  const { tools, calls } = toolsFor(root);

  assert.equal(((await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: 'photo.png',
    model: 'foreign',
  })) as any).error, 'bad_path');
  assert.equal(((await tools.invoke('grigdesk_vision', {
    action: 'describe',
  })) as any).error, 'bad_path');
  assert.equal(((await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: 'photo.png',
    question: 'x'.repeat(2001),
  })) as any).error, 'bad_path');
  assert.equal(calls.length, 0);
});

test('VISION-UTIL: промпт, низшее усилие и выбор каталога', async () => {
  assert.match(buildVisionPrompt(), /весь видимый текст/u);
  assert.match(buildVisionPrompt('Что на схеме?'), /Сначала письменно ответь/u);
  assert.equal(lowestVisionEffort(['high', 'low', 'max']), 'low');
  assert.equal(lowestVisionEffort([]), undefined);

  const choice = await resolveCatalogVisionModel('glm', { modelsPath: '/fleet/models.json' }, {
    registryLoader: async () => ({
      glm: [
        {
          id: '["zai","glm-5.3"]',
          efforts: ['high'],
          inputModalities: ['text'],
        },
        {
          id: '["zai","glm-5.3-flash"]',
          efforts: ['high', 'low'],
          inputModalities: ['text', 'image'],
        },
      ],
    }),
  });

  assert.deepEqual(choice, {
    provider: 'glm',
    model: '["zai","glm-5.3-flash"]',
    efforts: ['high', 'low'],
  });
  assert.deepEqual(parseVisionInput({ action: 'describe', path: 'photo.png' }), {
    action: 'describe',
    path: 'photo.png',
  });
});

test('VISION-GLM-T1: model-only принимает image и отклоняет чужой формат', () => {
  const image = {
    mediaType: 'image/png',
    data: PNG.toString('base64'),
  };
  const accepted = validateModelOnlyInput({
    message: 'Опиши изображение.',
    model: '["zai","glm-5.3-flash"]',
    images: [image],
  });

  assert.deepEqual(accepted.images, [{
    type: 'image',
    mediaType: 'image/png',
    data: image.data,
  }]);
  assert.throws(() => validateModelOnlyInput({
    message: 'Опиши изображение.',
    model: '["zai","glm-5.3-flash"]',
    images: [{
      mediaType: 'image/svg+xml',
      data: image.data,
    }],
  }), { code: 'unsupported_media' });
});

test('VISION-HINT: блок вложений подсказывает grigdesk_vision при отказе чтения', () => {
  const block = chatAttachmentsBlock(['attachments/photo.png']);
  const withoutVision = chatAttachmentsBlock(['attachments/photo.png'], { vision: false });

  assert.match(block, /Read или read_image/u);
  assert.match(block, /grigdesk_vision с action=describe/u);
  assert.match(block, /attachments\/photo\.png/u);
  assert.match(withoutVision, /Read или read_image/u);
  assert.doesNotMatch(withoutVision, /grigdesk_vision/u);
});

test('VISION-T7: артефакты запусков ограничены текущим разговором', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'vision-roots-'));
  const shared = path.join(root, 'artifacts');
  const state = path.join(root, 'state');
  const cwd = path.join(root, 'work');
  const attachments = path.join(root, 'attachments');
  const runs = new ChatArtifactRuns(path.join(state, 'chat-artifact-runs'), shared);
  const own = await runs.begin('chat-own', `run-${randomUUID()}`, null);
  const foreign = await runs.begin('chat-other', `run-${randomUUID()}`, null);
  const ownPath = path.join(own.directory, 'frame.png');
  const foreignPath = path.join(foreign.directory, 'frame.png');
  const sharedPath = path.join(shared, 'topic', 'frame.png');

  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await Promise.all([
    fs.mkdir(cwd, { recursive: true }),
    fs.mkdir(attachments, { recursive: true }),
    fs.mkdir(path.dirname(sharedPath), { recursive: true }),
  ]);
  await Promise.all([
    fs.writeFile(ownPath, PNG),
    fs.writeFile(foreignPath, PNG),
    fs.writeFile(sharedPath, PNG),
  ]);

  const roots = await chatVisionRoots({
    artifactRuns: runs,
    chatId: 'chat-own',
    cwd,
    extraDirs: [],
    attachmentsDir: attachments,
  });
  const calls: Record<string, unknown>[] = [];

  assert.deepEqual(roots.fixedImageRoots, [own.directory]);
  assert.ok(roots.imageRoots?.includes(attachments));
  assert.equal(roots.imageRoots?.includes(shared), false);

  const tools = createWorkTools({
    visionProvider: 'glm',
    visionConfig: {},
    visionProviderSettings: () => ({}),
    visionRoots: () => roots,
    resolveVisionModel: async () => ({
      provider: 'glm',
      model: '["zai","glm-5.3-flash"]',
    }),
    visionExecutorResolver: async () => fakeExecutor(calls),
  });
  const ownResult = await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: ownPath,
  }) as any;

  assert.equal(ownResult.ok, true);
  assert.equal(calls.length, 1);

  const foreignResult = await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: foreignPath,
  }) as any;

  assert.equal(foreignResult.ok, false);
  assert.equal(foreignResult.error, 'outside_workdir');
  assert.equal(calls.length, 1);

  const sharedResult = await tools.invoke('grigdesk_vision', {
    action: 'describe',
    path: sharedPath,
  }) as any;

  assert.equal(sharedResult.ok, false);
  assert.equal(sharedResult.error, 'outside_workdir');
  assert.equal(calls.length, 1);

  // Штатное превью чата сохраняет прежние корни: собственный запуск читается
  // отдельным fixedImageRoots, а общая папка артефактов остаётся доступной.
  const previewOwn = await readChatImage({
    cwd: null,
    fixedImageRoots: [own.directory],
    requested: ownPath,
  });
  const previewShared = await readChatImage({
    cwd: null,
    imageRoots: [attachments, shared],
    requested: sharedPath,
  });

  if ('status' in previewOwn || 'status' in previewShared) {
    assert.fail('штатное превью не прочитало картинку');
  }

  assert.equal(previewOwn.type, 'image/png');
  assert.equal(previewShared.type, 'image/png');
});
