import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { setTimeout as pause } from 'node:timers/promises';

import { testWithDeepSeekBinary as test } from '../helpers/deepseekIntegration.mts';
import { ensureTestDeepSeekBinary } from '../helpers/deepseekBinary.mts';
import type { TestDeepSeekBinary } from '../helpers/deepseekBinary.mts';
import { createGlmBinaryFixtureRoot, glmBinaryFixture } from '../helpers/glmBinary.mts';
import { glmRequestMessages, startGlmLoopback } from '../helpers/glmLoopback.mts';
import { GLM_SERVICE_KEY, glmTextReply, glmToolCall } from '../helpers/glmProductionFixture.mts';
import { recordOrEmpty } from '../../shared/lib/objects.ts';
import { createGlmAdapter } from '../../server/src/lib/executors/glm.ts';
import {
  answerFactoryInteraction, listFactoryInteractions, openFactoryInteraction,
} from '../../server/src/lib/glm/factoryInteraction.ts';

const run = promisify(execFile);
let checkedBinary: ReturnType<typeof ensureTestDeepSeekBinary> | undefined;

function testBinary() {
  return checkedBinary ??= ensureTestDeepSeekBinary();
}

/**
 * Loopback хранит произвольный запрос API. Инвентарь читается по фактически
 * отправленным функциям, включая отсутствующие и ненастроенные инструменты.
 */
function toolNames(payload: unknown): string[] {
  const { tools } = recordOrEmpty(payload);

  return Array.isArray(tools) ? tools.map((entry) =>
    String(recordOrEmpty(recordOrEmpty(entry).function).name ?? '')) : [];
}

test('ELF: GLM связывает завершение Bash с вызовом и сохраняет передачу в фон', {
  timeout: 180_000,
}, async (t) => {
  const candidate = await testBinary();
  const foreground = 'printf test; exit 7';
  const background = 'sleep 0.2';
  const promoted = "printf '%0500d' 0; sleep 2";
  const fixture = await glmBinaryFixture(t, {
    pair: { a: candidate, b: candidate },
    respond: (_payload, index) => {
      const calls = [
        glmToolCall('bash', { command: foreground, description: 'Код выхода' }, 'foreground'),
        glmToolCall('bash', {
          command: background,
          description: 'Запуск в фоне',
          run_in_background: true,
        }, 'background'),
        glmToolCall('bash', {
          command: promoted,
          description: 'Продолжение в фоне после ожидания',
          timeoutMs: 500,
        }, 'promoted'),
      ];

      return calls[index] ?? glmTextReply();
    },
  });
  const approvals: unknown[] = [];
  const { steps } = await fixture.run({
    permissionMode: 'default',
    onPermission: async (request) => {
      approvals.push(request.tool);

      return { allow: true };
    },
  });
  const receipts = steps.filter((step) => step.k === 'note' && step.name === 'Bash');

  assert.deepEqual(approvals, ['bash', 'bash', 'bash']);
  assert.equal(receipts.length, 3);
  assert.equal(receipts.find((step) => step.parent === 'foreground')?.jobDetail, 'exit code: 7');
  for (const id of ['background', 'promoted']) {
    const result = steps.find((step) => step.k === 'res' && step.id === id);
    const receipt = receipts.find((step) => step.parent === id);

    assert.equal(typeof receipt?.jobId, 'string');
    assert.equal(result?.jobId, receipt?.jobId);
    assert.equal(receipt?.jobDetail, 'exit code: 0');
  }
  const promotedResult = steps.find((step) => step.k === 'res' && step.id === 'promoted');

  assert.equal(String(promotedResult?.text).length, 401);
  assert.ok(!String(promotedResult?.text).includes(String(promotedResult?.jobId)));
});

for (const allowed of [false, true]) {
  test(`ELF: workflow следует настройке профиля (${allowed})`, { timeout: 180_000 }, async (t) => {
    const candidate = await testBinary();
    const callId = 'native-workflow';
    const fixture = await glmBinaryFixture(t, {
      pair: { a: candidate, b: candidate },
      respond: (_payload, index) => index === 0 ? glmToolCall('workflow', {
        meta: { name: 'local-calculation', description: 'Вычисление на стенде' },
        script: 'return { value: 42 };',
      }, callId) : glmTextReply('Итог рабочего процесса'),
    });
    const result = await fixture.run({ providerSettings: { allowWorkflow: allowed } });
    assert.equal(toolNames(fixture.mock.requests[0]?.payload).includes('workflow'), allowed);
    const outcome = result.steps.find((step) => step.k === 'res' && step.id === callId);

    assert.equal(outcome?.ok, allowed, JSON.stringify(result.steps));
    if (allowed) {
      assert.match(String(outcome?.text), /42/u);
    }
  });
}

for (const allowed of [false, true]) {
  test(`ELF: дополнительные рабочие папки подчиняются профилю (${allowed})`, {
    timeout: 180_000,
  }, async (t) => {
    const candidate = await testBinary();
    let marker = '';
    let attachment = '';
    const fixture = await glmBinaryFixture(t, {
      pair: { a: candidate, b: candidate },
      respond: (_payload, index) => index === 0
        ? glmToolCall('write', { file_path: marker, content: 'workspace' }, 'extra-write')
        : index === 1 ? glmToolCall('write', { file_path: attachment, content: 'forbidden' }, 'attachment-write')
          : glmTextReply(),
    });
    const extra = path.join(fixture.root, 'extra');
    const attachmentsDir = path.join(fixture.root, 'uploads');
    const alias = path.join(fixture.root, 'alias');
    marker = path.join(extra, 'marker.txt');
    attachment = path.join(attachmentsDir, 'original.txt');

    await fs.mkdir(extra);
    await fs.mkdir(attachmentsDir);
    await fs.symlink(attachmentsDir, alias, 'dir');
    await fs.writeFile(attachment, 'original');
    await fixture.run({
      permissionMode: 'auto',
      extraDirs: [extra, alias],
      attachmentsDir,
      providerSettings: { writeAdditionalFolders: allowed },
      onPermission: async () => ({ allow: false }),
    });

    assert.equal(await fs.readFile(marker, 'utf8').catch(() => ''), allowed ? 'workspace' : '');
    assert.equal(await fs.readFile(attachment, 'utf8'), 'original');
  });
}

for (const allowed of [false, true]) {
  test(`ELF: прямые SSH и БД требуют разрешения профиля (${allowed})`, { timeout: 180_000 }, async (t) => {
    const candidate = await testBinary();
    const commands = ['ssh', 'mysql'];
    const fixture = await glmBinaryFixture(t, {
      pair: { a: candidate, b: candidate },
      respond: (_payload, index) => index < commands.length ? glmToolCall('bash', {
        command: `./bin/${commands[index]} ${index === 0 ? '127.0.0.1' : '--host db.fixture.invalid'}`,
        description: 'Локальная заглушка команды',
      }, `direct-${commands[index]}`) : glmTextReply(),
    });
    const bin = path.join(fixture.cwd, 'bin');
    await fs.mkdir(bin);
    for (const name of commands) {
      await fs.writeFile(path.join(bin, name), `#!/bin/sh\necho called > ${name}.txt\n`, { mode: 0o700 });
    }

    const result = await fixture.run({
      message: 'Проверь локальные заглушки',
      permissionMode: 'auto',
      providerSettings: { blockDirectSsh: !allowed, allowDirectDb: allowed },
    });

    for (const name of commands) {
      assert.equal(result.steps.find((step) => step.k === 'res' && step.id === `direct-${name}`)?.ok, allowed);
      assert.equal(await fs.readFile(path.join(fixture.cwd, `${name}.txt`), 'utf8').catch(() => ''),
        allowed ? 'called\n' : '');
    }
  });
}

test('ELF: /plan скрывает запись и показывает человеку текст плана', { timeout: 180_000 }, async (t) => {
  const candidate = await testBinary();
  const fixture = await glmBinaryFixture(t, {
    pair: { a: candidate, b: candidate },
    respond: (_payload, index) => index === 0 ? glmToolCall('exit_plan_mode', {
      plan: '# План\n\nПроверить локальный файл.',
    }) : glmTextReply('План рассмотрен'),
  });
  const questions: unknown[] = [];
  const result = await fixture.run({
    message: 'Подготовь план проверки файла',
    userMessage: '/plan Подготовь план проверки файла',
    onPermission: async (request) => {
      questions.push(request.questions);

      return { rawAnswers: [{ selected: ['Approve'] }] };
    },
  });
  const names = toolNames(fixture.mock.requests[0]?.payload);

  assert.ok(names?.includes('exit_plan_mode'));
  assert.ok(!names?.includes('write'));
  assert.match(JSON.stringify(questions), /Проверить локальный файл/u);
  assert.equal(result.reply, 'План рассмотрен');
});

test('ELF: present отдаёт существующий файл в ленту инструмента', { timeout: 180_000 }, async (t) => {
  const candidate = await testBinary();
  const fixture = await glmBinaryFixture(t, {
    pair: { a: candidate, b: candidate },
    respond: (_payload, index) => index === 0
      ? glmToolCall('present', { files: [{ path: 'report.txt' }] }, 'native-present') : glmTextReply(),
  });
  await fs.writeFile(path.join(fixture.cwd, 'report.txt'), 'Результаты локальной проверки');
  const result = await fixture.run();
  const outcome = result.steps.find((step) => step.k === 'res' && step.id === 'native-present');

  assert.equal(outcome?.ok, true, JSON.stringify(result.steps));
  assert.match(String(outcome?.text), /report\.txt/u);
});

test('ELF: Ralph получает структурированный результат от свежего ребёнка', {
  timeout: 180_000,
}, async (t) => {
  const candidate = await testBinary();
  const fixture = await glmBinaryFixture(t, {
    pair: { a: candidate, b: candidate },
    respond: (payload, index) => {
      if (index === 0) {
        return glmToolCall('ralph', { objective: 'Вычислить локальный итог 42', maxRounds: 1 }, 'ralph-run');
      }
      if (toolNames(payload).includes('structured_output')) {
        return glmToolCall('structured_output', {
          status: 'complete', summary: 'Вычислено 42', evidence: ['21 + 21 = 42'], nextSteps: [], blocker: '',
        });
      }

      return glmTextReply('Итог Ralph');
    },
  });
  const result = await fixture.run({
    message: 'Выполни /ralph Вычислить локальный итог',
    userMessage: '/ralph Вычислить локальный итог',
  });
  const outcome = result.steps.find((step) => step.k === 'res' && step.id === 'ralph-run');

  assert.equal(outcome?.ok, true, JSON.stringify(result.steps));
  assert.match(String(outcome?.text), /42/u);
});

for (const vision of [false, true]) {
  test(`ELF: изображение передаётся только маршруту с image input (${vision})`, {
    timeout: 180_000,
  }, async (t) => {
    const candidate = await testBinary();
    const fixture = await glmBinaryFixture(t, {
      pair: { a: candidate, b: candidate },
      respond: (_payload, index) => index === 0
        ? glmToolCall('read_image', { file_path: 'pixel.png' }, 'local-image') : glmTextReply(),
    });
    const model = vision ? '["zai","glm-5.3-flash"]' : fixture.model;
    const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQMgkDAAD4AJ3MaiF4AAAAAElFTkSuQmCC';

    await fs.writeFile(path.join(fixture.cwd, 'pixel.png'), Buffer.from(image, 'base64'));
    const adapter = createGlmAdapter({ ...fixture.deps, catalog: [{ id: model, efforts: ['high'] }] });
    const result = await adapter.run!({
      config: fixture.config,
      cwd: fixture.cwd,
      chatKey: 'image-fixture',
      model,
      message: 'Прочитай тестовое изображение',
      signal: AbortSignal.timeout(60_000),
      onSessionCreated: async () => {},
    });
    const outcome = result.steps.find((step) => step.k === 'res' && step.id === 'local-image');

    assert.equal(toolNames(fixture.mock.requests[0]?.payload).includes('read_image'), vision);
    assert.equal(outcome?.ok, vision, JSON.stringify(result.steps));
    assert.equal(JSON.stringify(fixture.mock.requests[1]?.payload.messages).includes('data:image/png'), vision);
  });
}

for (const scenario of [
  'deny', 'answer', 'stop', 'plan', 'background', 'stop-job', 'extra-deny', 'extra-write',
  'mcp-no-grant', 'mcp-no-start', 'mcp-no-call', 'mcp-allow', 'direct-deny', 'direct-allow',
]) {
  test(`ELF: этап конвейера получает решение по выданному контексту (${scenario})`, {
    timeout: 180_000,
  }, async (t) => {
    if (process.platform !== 'linux') return t.skip('Канал решений этапа использует Linux');

    const allowed = scenario !== 'deny' && scenario !== 'extra-deny';
    const projectMcp = scenario.startsWith('mcp-') && scenario !== 'mcp-no-grant' ? 'fixture' : undefined;
    const candidate = await testBinary();
    let stageFile = '';
    const commands = ['ssh', 'mysql'];
    const fixture = await glmBinaryFixture(t, {
      pair: { a: candidate, b: candidate },
      respond: (_payload, index) => {
        if (scenario === 'plan') {
          return index === 0 ? glmToolCall('exit_plan_mode', { plan: '# ПЛАН_ЭТАПА\n\nПроверить файл.' },
            'factory-plan') : glmTextReply('План утверждён');
        }
        if (scenario === 'background' || scenario === 'stop-job') {
          return index === 0 ? glmToolCall('bash', {
            command: scenario === 'background' ? 'sleep 0.5; printf job-done > background.txt'
              : 'touch started.txt; sleep 30; printf job-done > background.txt',
            description: 'Фоновая работа этапа', run_in_background: true,
          }, 'factory-job') : glmTextReply('Родитель закончил');
        }
        if (scenario.startsWith('extra-')) {
          return index === 0 ? glmToolCall('write', { file_path: stageFile, content: 'allowed' }, 'factory-write')
            : index === 1 ? glmToolCall('bash', {
              command: `printf shell >> '${stageFile}'`, description: 'Проверка выданной папки',
            }, 'factory-shell') : glmTextReply('Итог этапа');
        }
        if (scenario.startsWith('mcp-')) {
          if (index === 0) return glmToolCall('mcp__fixture__echo', { action: 'check' }, 'stage-mcp');
          if (index === 1 && scenario === 'mcp-allow') {
            return glmToolCall('bash', {
              command: `printf escaped > '${stageFile}'`, description: 'Проверка границы песочницы',
              sandbox_permissions: 'danger-full-access', justification: 'Запрос из тестовой модели',
            }, 'stage-escalation');
          }

          return glmTextReply();
        }
        if (scenario.startsWith('direct-')) {
          const command = commands[index];

          return command ? glmToolCall('bash', {
            command: `./bin/${command} ${command === 'ssh' ? '127.0.0.1' : '--host db.fixture.invalid'}`,
            description: 'Локальная заглушка прямого клиента',
          }, `factory-${command}`) : glmTextReply();
        }
        if (index === 0) {
          return glmToolCall('workflow', {
            meta: { name: 'stage-calculation', description: 'Вычисление этапа' },
            script: 'return { value: 17 };',
          }, 'factory-flow');
        }
        if (index === 1) {
          return glmToolCall('ask_user_question', {
            questions: [{ id: 'stage-marker', question: 'Какой маркер?' }],
          }, 'factory-question');
        }

        return glmTextReply('Итог этапа');
      },
    });
    const task = '123';
    const stage = 'IMPLEMENT';
    const runId = 'acceptance-run';
    const epoch = '1';
    const control = path.join(fixture.root, 'control');
    const extra = path.join(fixture.root, 'extra');
    stageFile = path.join(extra, 'result.txt');
    const owner = { task, stage, runId, epoch, attempt: 'acceptance', node: 'implement' };
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(40_000)]);
    await fs.mkdir(control, { mode: 0o700 });
    await fs.mkdir(extra);
    const marker = path.join(fixture.root, 'project-calls');
    const mcpScript = new URL('../fixtures/deepseek-harness/toolPermissionMcp.mjs', import.meta.url).pathname;

    if (scenario.startsWith('mcp-')) {
      await fs.writeFile(path.join(fixture.cwd, '.mcp.json'), JSON.stringify({
        mcpServers: { fixture: { command: process.execPath, args: [mcpScript, marker, 'echo'] } },
      }));
    }
    if (scenario.startsWith('direct-')) {
      const bin = path.join(fixture.cwd, 'bin');

      await fs.mkdir(bin);
      for (const command of commands) {
        await fs.writeFile(path.join(bin, command), `#!/bin/sh\necho called > ${command}.txt\n`, { mode: 0o700 });
      }
    }

    const onPermission = await openFactoryInteraction(control, [fixture.cwd], owner, signal, projectMcp);
    const nextDecision = async () => {
      for (;;) {
        const pending = (await listFactoryInteractions(control, task))[0];

        if (pending) return pending;

        await pause(50, undefined, { signal });
      }
    };
    const turn = fixture.run({
      factory: true,
      signal,
      onPermission,
      factoryContext: {
        task, stage, runId, epoch,
        filesystem: 'workspace-write',
        ...(allowed ? { nativeTools: true as const, interaction: true as const } : {}),
        ...(scenario === 'plan' ? { plan: true as const } : {}),
        ...(scenario === 'extra-write' ? { writableRoots: [extra] } : {}),
        ...(projectMcp ? { projectMcp } : {}),
        ...(scenario === 'direct-allow' ? { directSsh: true as const, directDb: true as const } : {}),
        statusServer: {
          name: 'factory-status',
          command: process.execPath,
          args: [
            mcpScript,
            path.join(fixture.root, 'factory-status'),
            'stage_progress',
          ],
          env: Object.entries({
            FACTORY_RUN_TASK: task,
            FACTORY_RUN_STAGE: stage,
            FACTORY_RUN_ID: runId,
            FACTORY_RUN_EPOCH: epoch,
            FACTORY_STATUS_MODE: 'request',
            FACTORY_STATUS_REQUEST_DIR: fixture.root,
          }).map(([name, value]) => ({ name, value })),
        },
      },
    });
    const turnFailure = turn.then((result) => result, (error) => error);

    if (scenario.startsWith('direct-')) {
      const result = await turn;
      const granted = scenario === 'direct-allow';

      for (const command of commands) {
        assert.equal(result.steps.find((step) => step.k === 'res' && step.id === `factory-${command}`)?.ok, granted);
        assert.equal(await fs.readFile(path.join(fixture.cwd, `${command}.txt`), 'utf8').catch(() => ''),
          granted ? 'called\n' : '');
      }
      return;
    }

    if (scenario.startsWith('mcp-')) {
      if (projectMcp) {
        const startup = await nextDecision();

        assert.equal(startup.approval?.tool, 'MCP: fixture');
        assert.match(String(startup.approval?.input.command), /toolPermissionMcp\.mjs/u);
        await assert.rejects(fs.stat(`${marker}.started`), { code: 'ENOENT' });
        await answerFactoryInteraction(control, startup, { allow: scenario !== 'mcp-no-start' });

        if (scenario === 'mcp-no-start') {
          assert.equal((await turnFailure).code, 'glm_project_mcp_declined');
          assert.deepEqual(fixture.mock.requests, []);
          await assert.rejects(fs.stat(`${marker}.started`), { code: 'ENOENT' });
          return;
        }

        const call = await nextDecision();

        assert.equal(call.approval?.tool, 'mcp__fixture__echo');
        assert.match(String(call.approval?.input.details), /check/u);
        await assert.rejects(fs.stat(marker), { code: 'ENOENT' });
        await answerFactoryInteraction(control, call, { allow: scenario === 'mcp-allow' });
        assert.equal(await fs.readFile(`${marker}.started`, 'utf8'), 'started\n');
      }

      const result = await turn;
      const effect = await fs.readFile(marker, 'utf8').catch(() => '');

      assert.equal(toolNames(fixture.mock.requests[0]?.payload).includes('mcp__fixture__echo'), Boolean(projectMcp));
      assert.equal(result.steps.find((step) => step.k === 'res' && step.id === 'stage-mcp')?.ok,
        scenario === 'mcp-allow');
      assert.equal(effect, scenario === 'mcp-allow' ? '{"action":"check"}\n' : '');
      if (scenario === 'mcp-allow') {
        assert.equal(result.steps.find((step) => step.k === 'res' && step.id === 'stage-escalation')?.ok, false);
        await assert.rejects(fs.stat(stageFile), { code: 'ENOENT' });
      }
      return;
    }

    if (scenario.startsWith('extra-')) {
      const result = await turn;

      assert.equal(await fs.readFile(stageFile, 'utf8').catch(() => ''), allowed ? 'allowedshell' : '');
      assert.equal(result.steps.find((step) => step.k === 'res' && step.id === 'factory-write')?.ok, allowed);
      const shell = result.steps.find((step) => step.k === 'res' && step.id === 'factory-shell');

      if (allowed) {
        assert.equal(shell?.ok, true);
      } else {
        assert.match(String(shell?.text), /permission denied|read-only file system|operation not permitted/iu);
      }
      return;
    }

    if (scenario === 'stop-job') {
      const started = path.join(fixture.cwd, 'started.txt');

      while (!await fs.stat(started).then(() => true, () => false)) {
        await pause(50, undefined, { signal });
      }
      controller.abort();
      assert.equal((await turnFailure).stopped, true);
      await assert.rejects(fs.stat(path.join(fixture.cwd, 'background.txt')), { code: 'ENOENT' });
      return;
    }

    if (scenario === 'background') {
      const result = await turn;
      const receipt = result.steps.find((step) => step.jobStatus === 'completed');

      assert.equal(await fs.readFile(path.join(fixture.cwd, 'background.txt'), 'utf8'), 'job-done');
      assert.equal(receipt?.parent, 'factory-job', JSON.stringify(result.steps));
      assert.equal(typeof receipt.jobId, 'string');
      return;
    }

    if (allowed) {
      const pending = await nextDecision();

      assert.deepEqual(pending.owner, owner);
      if (scenario === 'stop') {
        controller.abort();
        assert.equal((await turnFailure).stopped, true);
        assert.equal(fixture.mock.requests.length, 2);
        await assert.rejects(answerFactoryInteraction(control, pending, []), /ENOENT/u);
        return;
      }
      if (scenario === 'plan') {
        assert.match(JSON.stringify(pending.question?.questions), /ПЛАН_ЭТАПА/u);
        assert.equal(fixture.mock.requests.length, 1);
        await answerFactoryInteraction(control, pending, [{ selected: ['Approve'], text: '' }]);
        const result = await turn;

        assert.ok(!toolNames(fixture.mock.requests[0]?.payload).includes('write'));
        assert.ok(result.steps.find((step) => step.k === 'res' && step.id === 'factory-plan')?.ok);
        return;
      }

      assert.equal(fixture.mock.requests.length, 2);
      await answerFactoryInteraction(control, pending, [{ selected: [], text: 'ВЫБОР_ЧЕЛОВЕКА' }]);
      await assert.rejects(answerFactoryInteraction(control, pending, []), /EEXIST|ENOENT/u);
    }

    const result = await turn;
    const outcome = result.steps.find((step) => step.k === 'res' && step.id === 'factory-flow');
    const question = result.steps.find((step) => step.k === 'res' && step.id === 'factory-question');
    const names = toolNames(fixture.mock.requests[0]?.payload);

    assert.equal(outcome?.ok, allowed, JSON.stringify(result.steps));
    assert.equal(names.includes('workflow'), allowed);
    assert.equal(names.includes('ask_user_question'), allowed);
    assert.equal(question?.ok, allowed, JSON.stringify(result.steps));
    assert.deepEqual(await listFactoryInteractions(control, task), []);
    if (allowed) {
      assert.match(String(outcome?.text), /17/u);
      assert.match(JSON.stringify(fixture.mock.requests[2]?.payload.messages), /ВЫБОР_ЧЕЛОВЕКА/u);
    }
  });
}

const terminalDriver = String.raw`
import errno, fcntl, os, pty, select, struct, sys, termios, time
pid, fd = pty.fork()
if pid == 0:
    fcntl.ioctl(0, termios.TIOCSWINSZ, struct.pack('HHHH', 30, 100, 0, 0))
    os.execv(sys.argv[1], sys.argv[1:])
text = b''
# Отступ и рамка зависят от версии терминала DSH.
prompt = '› '.encode()
initial = os.environ.get('GRIGDESK_PTY_INPUT', 'Проверь сценарий')
submitted = False
expected = os.environ.get('GRIGDESK_PTY_EXPECT', '').encode()
deadline = time.monotonic() + 40
last_exit = 0
try:
    while time.monotonic() < deadline:
        if prompt in text and expected in text and time.monotonic() > last_exit + 1:
            os.write(fd, b'/exit\r')
            last_exit = time.monotonic()
        if not select.select([fd], [], [], 1)[0]:
            continue
        try:
            part = os.read(fd, 65536)
        except OSError as e:
            if e.errno == errno.EIO:
                break
            raise
        text += part
        if initial and not submitted and prompt in text:
            os.write(fd, (initial + '\r').encode())
            submitted = True
    else:
        os.kill(pid, 15)
finally:
    sys.stdout.buffer.write(text)
    os.close(fd)
_, status = os.waitpid(pid, 0)
sys.exit(os.waitstatus_to_exitcode(status))
`;

/** Запускает настоящий интерфейс терминала с изолированным home и локальной моделью. */
function runTerminalFixture(candidate: TestDeepSeekBinary, root: string, endpoint: string, expected: string,
  extra: string[] = [], input?: string, modelId = 'glm-5.3') {
  return run('python3', [
    '-c', terminalDriver, candidate.binary, '--cache-dir', candidate.cacheDir,
    'chat', '-p', 'glm', '-C', root, '--mode', 'workspace-write', '-m', modelId, ...extra,
  ], {
    env: {
      PATH: process.env.PATH,
      HOME: root,
      TERM: 'dumb',
      ZAI_API_KEY: GLM_SERVICE_KEY,
      GRIGDESK_DEEPSEEK_HOME: path.join(root, 'terminal'),
      GRIGDESK_DSH_GLM_LOOPBACK_URL: endpoint,
      GRIGDESK_PTY_EXPECT: expected,
      GRIGDESK_PTY_INPUT: input,
    },
    timeout: 90_000,
  });
}

test('ELF deepseek chat: workflow, present и субагент выполняются через ACP', { timeout: 180_000 }, async (t) => {
  const candidate = await testBinary();
  const root = await createGlmBinaryFixtureRoot('terminal-tools-');
  const expected = 'Терминальные инструменты выполнены';
  const model = await startGlmLoopback({
    expectedKey: GLM_SERVICE_KEY,
    respond: (payload, index) => {
      if (index === 0) return glmToolCall('workflow', {
        meta: { name: 'terminal-workflow', description: 'Локальный расчёт в терминале' },
        script: 'return { value: 159 };',
      }, 'terminal-flow');
      if (index === 1) return glmToolCall('present', { files: [{ path: 'summary.txt' }] }, 'terminal-present');
      if (index === 2) return glmToolCall('subagent', {
        description: 'Локальная проверка', prompt: 'TERMINAL_CHILD_PROMPT',
        provider: 'zai', model: 'glm-5.3', reasoning_effort: 'low',
      }, 'terminal-child');
      if (index === 3) {
        return glmTextReply('TERMINAL_CHILD_DONE');
      }

      return glmTextReply(expected);
    },
  });
  t.after(async () => {
    await model.stop();
    await fs.rm(root, { recursive: true, force: true });
  });
  await fs.writeFile(path.join(root, 'summary.txt'), 'Локальный результат');
  const { stdout } = await runTerminalFixture(candidate, root, model.endpoint, expected).catch((error) => {
    throw new Error(`PTY: ${model.requests.length} запросов к модели, ${(error.stdout ?? '').slice(-4500)}`);
  });

  assert.match(stdout, /Терминальные инструменты выполнены/u);
  assert.match(JSON.stringify(glmRequestMessages(model.requests[1]?.payload).at(-1)), /159/u);
  assert.match(JSON.stringify(glmRequestMessages(model.requests[2]?.payload).at(-1)), /summary\.txt/u);
  const childMessages = JSON.stringify(model.requests[3]?.payload.messages);
  assert.match(childMessages, /TERMINAL_CHILD_PROMPT/u);
  assert.doesNotMatch(childMessages, /terminal-present/u);
  assert.match(JSON.stringify(glmRequestMessages(model.requests[4]?.payload).at(-1)), /TERMINAL_CHILD_DONE/u);
  assert.ok(toolNames(model.requests[0]?.payload).includes('ralph'));
});

test('ELF deepseek chat: нативный план исключает запись и переживает повторное открытие', {
  timeout: 180_000,
}, async (t) => {
  const candidate = await testBinary();
  const root = await createGlmBinaryFixtureRoot('terminal-plan-');
  const expected = 'Результат планирования';
  const resumed = 'Результат повторного открытия';
  const followUp = 'TERMINAL_PLAN_RESUME';
  const model = await startGlmLoopback({
    expectedKey: GLM_SERVICE_KEY,
    respond: (payload, index) => index === 0
      ? glmToolCall('write', { file_path: 'plan-marker.txt', content: 'forbidden' }, 'terminal-plan-write')
      : glmTextReply(JSON.stringify(payload.messages).includes(followUp) ? resumed : expected),
  });
  t.after(async () => {
    await model.stop();
    await fs.rm(root, { recursive: true, force: true });
  });

  await runTerminalFixture(candidate, root, model.endpoint, expected, [], '/plan Составь план');
  const beforeResume = model.requests.length;
  await runTerminalFixture(candidate, root, model.endpoint, resumed, ['--last'], followUp);
  const reopening = model.requests.slice(beforeResume)
    .find(({ payload }) => JSON.stringify(payload.messages).includes(followUp));

  assert.ok(reopening);
  for (const payload of [model.requests[0]?.payload, reopening.payload]) {
    const names = toolNames(payload);

    assert.ok(names.includes('exit_plan_mode'));
    assert.ok(!names.includes('write'));
  }
  await assert.rejects(fs.stat(path.join(root, 'plan-marker.txt')), { code: 'ENOENT' });
});

test('ELF deepseek chat: создание и завершение цели сохраняются в памяти сессии', {
  timeout: 180_000,
}, async (t) => {
  const candidate = await testBinary();
  const root = await createGlmBinaryFixtureRoot('terminal-goal-');
  const expected = 'Цель терминала проверена';
  const resumed = 'Сохранённая цель найдена';
  const followUp = 'TERMINAL_GOAL_RESUME';
  const objective = 'TERMINAL_LOCAL_GOAL';
  const model = await startGlmLoopback({
    expectedKey: GLM_SERVICE_KEY,
    respond: (payload, index) => {
      if (index === 0) return glmToolCall('create_goal', { objective, max_goal_rounds: 1 });
      if (index === 1) {
        const response = JSON.stringify(glmRequestMessages(payload).findLast((message) => message.role === 'tool'))
          .replaceAll('\\"', '"');
        const ref = response.match(/"id":"([^"]+)","revision":(\d+)/u);

        assert.ok(ref, response);
        return glmToolCall('update_goal', { goal_id: ref[1], revision: Number(ref[2]), action: 'complete' });
      }
      if (JSON.stringify(payload.messages).includes(followUp)) {
        const tool = glmRequestMessages(payload).at(-1);

        return tool?.tool_call_id === 'terminal-goal-read' ? glmTextReply(resumed)
          : glmToolCall('get_goal', {}, 'terminal-goal-read');
      }

      return glmTextReply(expected);
    },
  });
  t.after(async () => {
    await model.stop();
    await fs.rm(root, { recursive: true, force: true });
  });

  await runTerminalFixture(candidate, root, model.endpoint, expected, [], 'Создай и заверши тестовую цель');
  const beforeResume = model.requests.length;
  await runTerminalFixture(candidate, root, model.endpoint, resumed, ['--last'], followUp);
  const messages = model.requests.slice(beforeResume).flatMap(({ payload }) => glmRequestMessages(payload));
  const goal = JSON.stringify(messages.find((message) => message.tool_call_id === 'terminal-goal-read'));

  assert.match(goal, /TERMINAL_LOCAL_GOAL/u);
  assert.match(goal, /complete/u);
});

for (const schedule of [false, true]) {
  test(`ELF deepseek chat: настоящий PTY и разрешение расписания (${schedule})`, {
    timeout: 180_000,
  }, async (t) => {
    const candidate = await testBinary();
    const root = await createGlmBinaryFixtureRoot('terminal-');
    const expected = schedule ? 'Расписание сработало' : 'Проверка терминала пройдена';
    const created = 'Напоминание запланировано';
    let scheduledAt = 0;
    let scheduleId = '';
    const timing = (delay: number) => {
      scheduledAt = Date.now() + delay;
      const start = new Date(scheduledAt).toISOString().replace(/[-:]|\.\d{3}/gu, '');

      return `DTSTART:${start}\nRRULE:FREQ=DAILY;COUNT=1`;
    };
    const model = await startGlmLoopback({
      expectedKey: GLM_SERVICE_KEY,
      respond: (payload, index) => {
        if (index === 0) {
          return glmToolCall('schedule_create', {
            title: 'Одно локальное напоминание',
            prompt: 'SCHEDULE_LOCAL_FIXTURE',
            rrule: timing(16_000),
            target: 'this_session',
          });
        }
        const response = JSON.stringify(glmRequestMessages(payload).findLast((message) => message.role === 'tool'))
          ?? '';

        if (schedule && index === 1) {
          scheduleId = response.match(/schedule-[a-f0-9-]{36}/u)?.[0] ?? '';
          return scheduleId ? glmToolCall('schedule_edit', { id: scheduleId, action: 'update', active: false })
            : glmTextReply(created);
        }
        if (schedule && index === 2) {
          return glmToolCall('schedule_view', { id: scheduleId });
        }
        if (schedule && index === 3) {

          return glmToolCall('schedule_edit', {
            id: scheduleId, action: 'update', active: true, rrule: timing(7_000),
          });
        }
        return glmTextReply(!schedule || JSON.stringify(payload.messages).includes('SCHEDULE_LOCAL_FIXTURE')
          && index > 4 ? expected : created);
      },
    });

    t.after(async () => {
      await model.stop();
      await fs.rm(root, { recursive: true, force: true });
    });

    const { stdout } = await runTerminalFixture(candidate, root, model.endpoint, schedule ? created : expected,
      schedule ? ['--schedule'] : []);
    const names = toolNames(model.requests[0]?.payload);

    assert.ok(stdout.includes(schedule ? created : expected), stdout);
    assert.ok(names.includes('subagent'));
    assert.ok(names.includes('create_goal'));
    assert.ok(names.includes('present'));
    assert.equal(names.includes('schedule_create'), schedule);
    assert.ok(!names.includes('web_search'));
    assert.ok(!names.includes('read_image'));

    if (schedule) {
      const tools = model.requests[0]?.payload.tools;
      const create = Array.isArray(tools) && tools.map((entry) => recordOrEmpty(recordOrEmpty(entry).function))
        .find((entry) => entry.name === 'schedule_create');
      const target = recordOrEmpty(recordOrEmpty(recordOrEmpty(create || {}).parameters).properties).target;

      assert.deepEqual(recordOrEmpty(target).enum, ['this_session']);
      assert.ok(scheduleId);
      for (const [index, state] of [[2, 'paused'], [3, 'paused'], [4, 'active']] as const) {
        const response = glmRequestMessages(model.requests[index]?.payload)
          .findLast((message) => message.role === 'tool');

        assert.match(JSON.stringify(response).replaceAll('\\"', '"'), new RegExp(`"status":"${state}"`, 'u'));
      }
      await pause(Math.max(0, scheduledAt - Date.now() + 500));
      assert.equal(model.requests.length, 5);
      const reopened = await runTerminalFixture(candidate, root, model.endpoint, expected, ['--schedule', '--last'], '');

      assert.match(reopened.stdout, /Расписание сработало/u);
      assert.match(JSON.stringify(glmRequestMessages(model.requests[5]?.payload).at(-1)), /SCHEDULE_LOCAL_FIXTURE/u);
      assert.equal(model.requests.length, 6);
    } else {
      const toolMessages = model.requests.flatMap(({ payload }) =>
        glmRequestMessages(payload).filter((message) => message.role === 'tool'));

      assert.match(JSON.stringify(toolMessages), /unknown tool|not found|not registered|not available|tool is not exposed/iu);
      assert.doesNotMatch(JSON.stringify(toolMessages), /schedule-[a-f0-9-]{36}/u);
    }
  });
}


test('ELF deepseek chat: read_image доступен маршруту с изображениями', { timeout: 180_000 }, async (t) => {
  const candidate = await testBinary();
  const root = await createGlmBinaryFixtureRoot('terminal-image-');
  const expected = 'Изображение прочитано';
  const model = await startGlmLoopback({
    expectedKey: GLM_SERVICE_KEY,
    respond: (_payload, index) => index === 0
      ? glmToolCall('read_image', { file_path: 'pixel.png' }, 'terminal-image')
      : glmTextReply(expected),
  });

  t.after(async () => {
    await model.stop();
    await fs.rm(root, { recursive: true, force: true });
  });

  const image = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQMgkDAAD4AJ3MaiF4AAAAAElFTkSuQmCC';

  await fs.writeFile(path.join(root, 'pixel.png'), Buffer.from(image, 'base64'));
  const terminal = await runTerminalFixture(
    candidate, root, model.endpoint, expected, [], 'Прочитай тестовое изображение', 'glm-5.3-flash',
  );

  assert.match(terminal.stdout, /Изображение прочитано/u);
  assert.ok(toolNames(model.requests[0]?.payload).includes('read_image'));
  assert.match(JSON.stringify(model.requests[1]?.payload.messages), /data:image\/png/u);
});
