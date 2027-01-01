// Сторож на обновление установленного Codex: схема app-server генерируется локально,
// без запуска модели, и фиксирует ровно тот transport, на который опирается GrigDesk.
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

import codex from '../../server/src/lib/executors/codex.ts';

const execFileAsync = promisify(execFile);
const CODEX_BIN = process.env.GRIGDESK_CODEX_BIN || 'codex';
const DIRECT_SSH_HOOK = fileURLToPath(new URL(
  '../../server/src/lib/executors/_direct-ssh-policy-hook.js',
  import.meta.url,
));

function errorOutput(error) {
  return [error?.stderr, error?.stdout, error?.message]
    .filter((part) => typeof part === 'string' && part.trim())
    .map((part) => part.trim())
    .join('\n')
    .slice(0, 4000);
}

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function assertMethod(source, method, version, schemaName) {
  assert.match(
    source,
    new RegExp(`"method"\\s*:\\s*"${escapeRegExp(method)}"`),
    `Codex ${version}: в ${schemaName} исчез метод ${method}`,
  );
}

function assertField(source, field, type, version, schemaName) {
  assert.match(
    source,
    new RegExp(`\\b${escapeRegExp(field)}\\s*:\\s*${escapeRegExp(type)}(?![\\w])`),
    `Codex ${version}: в ${schemaName} исчезло поле ${field}: ${type}`,
  );
}

function assertSchemaPattern(source, pattern, expectation, version, schemaName) {
  assert.match(
    source,
    pattern,
    `Codex ${version}: в ${schemaName} исчез контракт ${expectation}`,
  );
}

test('установленный Codex сохраняет необходимый app-server v2 контракт', {
  timeout: 30_000,
}, async (t) => {
  let version;
  try {
    const result = await execFileAsync(CODEX_BIN, ['--version'], {
      encoding: 'utf8',
      timeout: 10_000,
    });
    version = String(result.stdout || result.stderr || '').trim() || 'неизвестной версии';
  } catch (error) {
    if (error?.code === 'ENOENT') {
      return t.skip(`Codex CLI не установлен (${CODEX_BIN})`);
    }
    assert.fail(`Не удалось определить версию установленного Codex (${CODEX_BIN}): ${errorOutput(error)}`);
  }

  const schemaDir = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-codex-app-server-contract-'));
  t.after(() => fs.rm(schemaDir, { recursive: true, force: true }));

  try {
    await execFileAsync(CODEX_BIN, [
      'app-server', 'generate-ts', '--experimental', '--out', schemaDir,
    ], {
      encoding: 'utf8',
      timeout: 20_000,
      maxBuffer: 1024 * 1024,
    });
  } catch (error) {
    assert.fail(
      `Codex ${version}: app-server generate-ts не смог сгенерировать схему: ${errorOutput(error)}`,
    );
  }

  async function schema(relativePath) {
    try {
      return await fs.readFile(path.join(schemaDir, relativePath), 'utf8');
    } catch (error) {
      assert.fail(`Codex ${version}: в generate-ts отсутствует ${relativePath}: ${error.message}`);
    }
  }

  const [
    clientRequest, clientNotification, serverRequest, serverNotification, initializeParams,
  ] = await Promise.all([
    schema('ClientRequest.ts'),
    schema('ClientNotification.ts'),
    schema('ServerRequest.ts'),
    schema('ServerNotification.ts'),
    schema('InitializeParams.ts'),
  ]);

  assertSchemaPattern(clientNotification, /"method"\s*:\s*"initialized"/, 'initialized',
    version, 'ClientNotification');

  for (const method of [
    'initialize',
    'thread/start',
    'thread/resume',
    'turn/start',
    'turn/steer',
    'turn/interrupt',
  ]) {
    assertMethod(clientRequest, method, version, 'ClientRequest');
  }
  assertMethod(serverRequest, 'item/tool/call', version, 'ServerRequest');

  for (const method of [
    'item/started',
    'item/completed',
    'turn/completed',
    'item/agentMessage/delta',
    'item/reasoning/summaryTextDelta',
    'item/reasoning/summaryPartAdded',
    'item/reasoning/textDelta',
    'item/commandExecution/outputDelta',
    'item/fileChange/patchUpdated',
    'turn/diff/updated',
    'item/autoApprovalReview/started',
    'item/autoApprovalReview/completed',
  ]) {
    assertMethod(serverNotification, method, version, 'ServerNotification');
  }

  const [
    itemStarted,
    itemCompleted,
    turnCompleted,
    agentMessageDelta,
    reasoningSummaryDelta,
    reasoningTextDelta,
    commandOutputDelta,
    fileChangePatch,
    turnDiff,
    fileUpdateChange,
    threadItem,
    threadStartParams,
    threadResumeParams,
    dynamicToolResponse,
    dynamicToolOutput,
    dynamicToolSpec,
    turnStartParams,
    turnSteerParams,
    userInput,
    sandboxMode,
    sandboxPolicy,
  ] = await Promise.all([
    schema('v2/ItemStartedNotification.ts'),
    schema('v2/ItemCompletedNotification.ts'),
    schema('v2/TurnCompletedNotification.ts'),
    schema('v2/AgentMessageDeltaNotification.ts'),
    schema('v2/ReasoningSummaryTextDeltaNotification.ts'),
    schema('v2/ReasoningTextDeltaNotification.ts'),
    schema('v2/CommandExecutionOutputDeltaNotification.ts'),
    schema('v2/FileChangePatchUpdatedNotification.ts'),
    schema('v2/TurnDiffUpdatedNotification.ts'),
    schema('v2/FileUpdateChange.ts'),
    schema('v2/ThreadItem.ts'),
    schema('v2/ThreadStartParams.ts'),
    schema('v2/ThreadResumeParams.ts'),
    schema('v2/DynamicToolCallResponse.ts'),
    schema('v2/DynamicToolCallOutputContentItem.ts'),
    schema('v2/DynamicToolSpec.ts'),
    schema('v2/TurnStartParams.ts'),
    schema('v2/TurnSteerParams.ts'),
    schema('v2/UserInput.ts'),
    schema('v2/SandboxMode.ts'),
    schema('v2/SandboxPolicy.ts'),
  ]);

  assertField(initializeParams, 'capabilities', 'InitializeCapabilities | null', version,
    'InitializeParams');
  const initializeCapabilities = await schema('InitializeCapabilities.ts');
  assertField(initializeCapabilities, 'experimentalApi', 'boolean', version,
    'InitializeCapabilities');
  assertField(initializeCapabilities, 'requestAttestation', 'boolean', version,
    'InitializeCapabilities');
  assertSchemaPattern(initializeCapabilities, /\boptOutNotificationMethods\??\s*:\s*Array<string>/u,
    'optOutNotificationMethods', version, 'InitializeCapabilities');

  for (const [source, name] of [
    [threadStartParams, 'ThreadStartParams'],
    [threadResumeParams, 'ThreadResumeParams'],
  ]) {
    for (const field of ['model', 'cwd', 'approvalPolicy', 'approvalsReviewer', 'sandbox', 'config']) {
      assertSchemaPattern(source, new RegExp(`\\b${field}\\?\\s*:`), field, version, name);
    }
  }
  for (const name of ['ThreadStartResponse', 'ThreadResumeResponse']) {
    const source = await schema(`v2/${name}.ts`);

    assertField(source, 'approvalPolicy', 'AskForApproval', version, name);
    assertField(source, 'approvalsReviewer', 'ApprovalsReviewer', version, name);
    assertField(source, 'sandbox', 'SandboxPolicy', version, name);
  }

  const reviewer = await schema('v2/ApprovalsReviewer.ts');

  assert.match(reviewer, /"auto_review"/);

  const completedReview = await schema('v2/ItemGuardianApprovalReviewCompletedNotification.ts');

  for (const field of ['threadId', 'turnId', 'reviewId']) {
    assertField(completedReview, field, 'string', version, 'AutoApprovalReview.completed');
  }

  assertField(completedReview, 'targetItemId', 'string | null', version, 'AutoApprovalReview.completed');
  assertField(completedReview, 'review', 'GuardianApprovalReview', version, 'AutoApprovalReview.completed');
  assertField(completedReview, 'action', 'GuardianApprovalReviewAction', version,
    'AutoApprovalReview.completed');
  assertField(completedReview, 'decisionSource', 'AutoReviewDecisionSource', version,
    'AutoApprovalReview.completed');

  const review = await schema('v2/GuardianApprovalReview.ts');

  assertField(review, 'status', 'GuardianApprovalReviewStatus', version, 'GuardianApprovalReview');
  assertField(review, 'rationale', 'string | null', version, 'GuardianApprovalReview');

  const reviewStatus = await schema('v2/GuardianApprovalReviewStatus.ts');

  for (const status of ['approved', 'denied', 'timedOut', 'aborted']) {
    assert.match(reviewStatus, new RegExp(`"${status}"`));
  }

  const action = await schema('v2/GuardianApprovalReviewAction.ts');

  for (const type of [
    'command', 'execve', 'writeStdin', 'applyPatch', 'networkAccess', 'mcpToolCall', 'requestPermissions',
  ]) {
    assertSchemaPattern(action, new RegExp(`"type"\\s*:\\s*"${type}"`), type, version, 'ReviewAction');
  }
  for (const field of ['command', 'program', 'processId', 'target', 'host', 'server', 'toolName']) {
    assertField(action, field, 'string', version, 'ReviewAction');
  }

  assertField(action, 'argv', 'Array<string>', version, 'ReviewAction');
  assertField(action, 'files', 'Array<LegacyAppPathString>', version, 'ReviewAction');
  assertField(action, 'reason', 'string | null', version, 'ReviewAction');
  assertField(threadResumeParams, 'threadId', 'string', version, 'ThreadResumeParams');
  assertSchemaPattern(
    threadStartParams,
    /\bdynamicTools\?\s*:\s*Array<DynamicToolSpec>\s*\|\s*null/,
    'dynamicTools?: Array<DynamicToolSpec> | null',
    version,
    'ThreadStartParams',
  );
  assert.doesNotMatch(
    threadResumeParams,
    /\bdynamicTools\b/,
    `Codex ${version}: dynamicTools неожиданно появился в ThreadResumeParams`,
  );
  assertField(dynamicToolResponse, 'contentItems', 'Array<DynamicToolCallOutputContentItem>',
    version, 'DynamicToolCallResponse');
  assertField(dynamicToolResponse, 'success', 'boolean', version, 'DynamicToolCallResponse');
  assertSchemaPattern(dynamicToolOutput, /"type"\s*:\s*"inputText"/,
    'inputText content item', version, 'DynamicToolCallOutputContentItem');
  assertField(dynamicToolOutput, 'text', 'string', version,
    'DynamicToolCallOutputContentItem');
  assertSchemaPattern(dynamicToolSpec, /"type"\s*:\s*"function"/,
    'function discriminant', version, 'DynamicToolSpec');

  // Канал уточнений GrigDesk опирается на turn/steer с обязательным expectedTurnId:
  // без него сообщение могло бы уехать в следующий ход того же thread.
  assertField(turnSteerParams, 'threadId', 'string', version, 'TurnSteerParams');
  assertField(turnSteerParams, 'expectedTurnId', 'string', version, 'TurnSteerParams');
  assertField(turnSteerParams, 'input', 'Array<UserInput>', version, 'TurnSteerParams');
  assertSchemaPattern(
    turnSteerParams,
    /\bclientUserMessageId\?\s*:\s*string\s*\|\s*null/,
    'clientUserMessageId?: string | null',
    version,
    'TurnSteerParams',
  );
  assertField(turnStartParams, 'threadId', 'string', version, 'TurnStartParams');
  assertField(turnStartParams, 'input', 'Array<UserInput>', version, 'TurnStartParams');

  for (const field of [
    'cwd', 'approvalPolicy', 'approvalsReviewer', 'sandboxPolicy', 'model', 'effort', 'summary',
  ]) {
    assertSchemaPattern(turnStartParams, new RegExp(`\\b${field}\\?\\s*:`), field, version,
      'TurnStartParams');
  }
  assertSchemaPattern(userInput, /"type"\s*:\s*"text"/, 'UserInput.type=text', version,
    'UserInput');
  assertField(userInput, 'text', 'string', version, 'UserInput');
  assertField(userInput, 'text_elements', 'Array<TextElement>', version, 'UserInput');
  assertSchemaPattern(sandboxMode, /"workspace-write"/, 'SandboxMode=workspace-write', version,
    'SandboxMode');
  for (const field of [
    'writableRoots', 'networkAccess', 'excludeTmpdirEnvVar', 'excludeSlashTmp',
  ]) {
    assertSchemaPattern(sandboxPolicy, new RegExp(`\\b${field}\\s*:`), field, version,
      'SandboxPolicy.workspaceWrite');
  }
  assert.equal(
    await codex.scopedWorkspace({ codexBin: CODEX_BIN }),
    /\breadOnlyAccess\b/.test(sandboxPolicy)
      || [threadStartParams, threadResumeParams, turnStartParams]
        .every((source) => /\bpermissions\?\s*:\s*string\b/u.test(source)),
    `Codex ${version}: capability scopedWorkspace не совпадает с живой схемой`,
  );

  assertField(itemStarted, 'item', 'ThreadItem', version, 'ItemStartedNotification');
  assertField(itemCompleted, 'item', 'ThreadItem', version, 'ItemCompletedNotification');
  assertField(turnCompleted, 'turn', 'Turn', version, 'TurnCompletedNotification');

  for (const [source, name] of [
    [agentMessageDelta, 'AgentMessageDeltaNotification'],
    [reasoningSummaryDelta, 'ReasoningSummaryTextDeltaNotification'],
    [reasoningTextDelta, 'ReasoningTextDeltaNotification'],
    [commandOutputDelta, 'CommandExecutionOutputDeltaNotification'],
  ]) {
    assertField(source, 'delta', 'string', version, name);
  }

  assertField(fileChangePatch, 'changes', 'Array<FileUpdateChange>', version,
    'FileChangePatchUpdatedNotification');
  assertField(turnDiff, 'diff', 'string', version, 'TurnDiffUpdatedNotification');
  assertField(fileUpdateChange, 'path', 'string', version, 'FileUpdateChange');
  assertField(fileUpdateChange, 'kind', 'PatchChangeKind', version, 'FileUpdateChange');
  assertField(fileUpdateChange, 'diff', 'string', version, 'FileUpdateChange');

  for (const itemType of [
    'agentMessage', 'reasoning', 'commandExecution', 'fileChange', 'dynamicToolCall',
  ]) {
    assert.match(
      threadItem,
      new RegExp(`"type"\\s*:\\s*"${itemType}"`),
      `Codex ${version}: ThreadItem больше не содержит ${itemType}`,
    );
  }
  assertField(threadItem, 'changes', 'Array<FileUpdateChange>', version, 'ThreadItem.fileChange');
});

/**
 * После первого ответа CLI ещё может создавать снимок оболочки в тестовом home.
 * Уборка каталога начинается только после закрытия процесса и его потоков.
 */
function probeResult(child, lines, resolve) {
  const closed = new Promise((done) => child.once('close', done));

  return async (value) => {
    lines.close();
    child.kill();
    await closed;
    resolve(value);
  };
}

// `runtimeWorkspaceRoots` — experimental-поле: generate-ts его не печатает, поэтому
// схемный сторож выше его не увидит. Проверяем живым handshake, без model call:
// тред эфемерный, turn не запускается, аккаунт не нужен.
function startThread({ capabilities, params, codexHome }) {
  return new Promise((resolve) => {
    const child = spawn(CODEX_BIN, ['app-server'], {
      env: {
        ...process.env,
        CODEX_HOME: codexHome,
      },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout });
    const stop = probeResult(child, lines, resolve);
    let stderr = '';
    const timer = setTimeout(() => finish({ timeout: true }), 25_000);

    function finish(value) {
      clearTimeout(timer);
      void stop(value);
    }

    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-2_000); });
    child.once('error', (error) => finish({ spawnError: error }));
    lines.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id === 1) {
        send({ method: 'initialized' });
        send({ method: 'thread/start', id: 2, params });
      } else if (message.id === 2) {
        finish({
          error: message.error ?? null,
          thread: message.result?.thread ?? null,
          approvalPolicy: message.result?.approvalPolicy,
          approvalsReviewer: message.result?.approvalsReviewer,
          sandbox: message.result?.sandbox,
          stderr,
        });
      }
    });
    send({ method: 'initialize', id: 1, params: {
      clientInfo: { name: 'grigdesk', title: 'GrigDesk', version: '0.1.0' },
      capabilities,
    } });
  });
}

function installedHooksList({ codexHome }) {
  return new Promise((resolve) => {
    const command = `${process.execPath} ${DIRECT_SSH_HOOK}`;
    const policy = '[{ matcher = "^Bash$", hooks = [{ type = "command", '
      + `command = "${command}", timeout = 5 }] }]`;
    const child = spawn(CODEX_BIN, [
      '--dangerously-bypass-hook-trust',
      '-c',
      `hooks.PreToolUse=${policy}`,
      'app-server',
    ], {
      env: { ...process.env, CODEX_HOME: codexHome },
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const lines = createInterface({ input: child.stdout });
    const stop = probeResult(child, lines, resolve);
    let stderr = '';
    const timer = setTimeout(() => finish({ timeout: true, stderr }), 25_000);

    function finish(value) {
      clearTimeout(timer);
      void stop(value);
    }

    const send = (message) => child.stdin.write(`${JSON.stringify(message)}\n`);
    child.stderr.on('data', (chunk) => { stderr = `${stderr}${chunk}`.slice(-2_000); });
    child.once('error', (error) => finish({ spawnError: error }));
    lines.on('line', (line) => {
      let message;
      try { message = JSON.parse(line); } catch { return; }
      if (message.id === 1) {
        send({ method: 'initialized' });
        send({ method: 'hooks/list', id: 2, params: {} });
      } else if (message.id === 2) {
        finish({ error: message.error ?? null, result: message.result ?? null, stderr });
      }
    });
    send({ method: 'initialize', id: 1, params: {
      clientInfo: { name: 'grigdesk', title: 'GrigDesk', version: '0.1.0' },
      capabilities: { experimentalApi: true, requestAttestation: false },
    } });
  });
}

test('установленный Codex принимает runtimeWorkspaceRoots только с experimentalApi', {
  timeout: 60_000,
}, async (t) => {
  // Живой app-server создаёт SQLite state даже без model call. Изолированный state-dir
  // не зависит от прав на пользовательский ~/.codex и не изменяет настоящую сессию.
  const codexHome = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-codex-state-'));
  t.after(() => fs.rm(codexHome, { recursive: true, force: true }));

  const params = {
    cwd: os.tmpdir(),
    approvalPolicy: 'never',
    sandbox: 'workspace-write',
    ephemeral: true,
    serviceName: 'grigdesk',
    runtimeWorkspaceRoots: [os.tmpdir(), path.join(os.tmpdir(), 'grigdesk-contract-root')],
  };

  const declared = await startThread({
    capabilities: { experimentalApi: true, requestAttestation: false },
    codexHome,
    params,
  });
  if (declared.spawnError?.code === 'ENOENT') {
    return t.skip(`Codex CLI не установлен (${CODEX_BIN})`);
  }
  assert.equal(declared.timeout, undefined, 'app-server не ответил на thread/start');
  assert.equal(
    declared.error,
    null,
    `Codex больше не принимает runtimeWorkspaceRoots: ${JSON.stringify(declared.error)}`,
  );
  assert.ok(declared.thread?.id, 'thread/start вернул тред');

  // Негатив закрепляет причину: без capability поле не игнорируется молча, а отвергается,
  // и рабочим корнем остаётся один cwd — ровно тот регресс, ради которого capability и есть.
  const silent = await startThread({ capabilities: null, codexHome, params });
  assert.equal(silent.timeout, undefined, 'app-server не ответил на thread/start без capability');
  assert.match(
    String(silent.error?.message || ''),
    /experimentalApi/,
    'без experimentalApi app-server обязан отказать, а не принять поле тихо',
  );
});

test('установленный Codex принимает on-request/auto_review без модели и без изменения песочницы', {
  timeout: 30_000,
}, async (t) => {
  const codexHome = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-codex-review-state-'));

  t.after(() => fs.rm(codexHome, { recursive: true, force: true }));

  const response = await startThread({
    capabilities: {
      experimentalApi: true,
      requestAttestation: false,
      optOutNotificationMethods: ['turn/diff/updated'],
    },
    codexHome,
    params: {
      cwd: codexHome,
      approvalPolicy: 'on-request',
      approvalsReviewer: 'auto_review',
      sandbox: 'workspace-write',
      ephemeral: true,
      serviceName: 'grigdesk',
    },
  });

  if (response.spawnError?.code === 'ENOENT') {
    return t.skip(`Codex CLI не установлен (${CODEX_BIN})`);
  }

  assert.equal(response.timeout, undefined, 'app-server не ответил на thread/start Auto-review');
  assert.equal(response.error, null, JSON.stringify(response.error));
  assert.ok(response.thread?.id);
  assert.equal(response.approvalPolicy, 'on-request');
  assert.equal(response.approvalsReviewer, 'auto_review');
  assert.equal(response.sandbox?.type, 'workspaceWrite');
});

test('установленный Codex объявляет process hook как enabled sessionFlags без model call', {
  timeout: 60_000,
}, async (t) => {
  const codexHome = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-codex-hooks-state-'));
  t.after(() => fs.rm(codexHome, { recursive: true, force: true }));

  const response = await installedHooksList({ codexHome });
  if (response.spawnError?.code === 'ENOENT') {
    return t.skip(`Codex CLI не установлен (${CODEX_BIN})`);
  }
  assert.equal(response.timeout, undefined, `hooks/list не ответил: ${response.stderr || ''}`);
  assert.equal(response.error, null, JSON.stringify(response.error));
  const hooks = (response.result?.data || []).flatMap((entry) => entry.hooks || []);
  const directSsh = hooks.find((hook) => hook.command === `${process.execPath} ${DIRECT_SSH_HOOK}`);

  assert.deepEqual({
    eventName: directSsh?.eventName,
    handlerType: directSsh?.handlerType,
    matcher: directSsh?.matcher,
    source: directSsh?.source,
    enabled: directSsh?.enabled,
  }, {
    eventName: 'preToolUse',
    handlerType: 'command',
    matcher: '^Bash$',
    source: 'sessionFlags',
    enabled: true,
  });
});
