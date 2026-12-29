import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { promises as fs } from 'node:fs';
import type { ChildProcess } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import test, { type TestContext } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';

import type { InTurnPort } from '../../shared/chat/chatInTurnContracts.ts';
import type { ChatStep } from '../../server/src/lib/chat/streamSteps.ts';
import { runMinimaxTurn } from '../../server/src/lib/minimax/runtime.ts';

interface Wire {
  id?: number;
  method?: string;
  params?: Record<string, unknown>;
  result?: unknown;
  error?: { code?: number; message?: string };
}

interface Ask {
  name: string;
  kind: string;
  command: string;
}

interface Scenario {
  agentName?: string;
  extensions?: string[];
  advertiseResume?: boolean;
  availableModes?: string[];
  sessionError?: {
    code: number;
    message: string;
    data?: unknown;
  };
  resumeError?: { code: number; message: string };
  ask?: AskKind;
  holdPrompt?: boolean;
  quietHold?: boolean;
  dieOnPrompt?: boolean;
  silentExec?: 'banned' | 'safe';
  bareConfigReply?: boolean;
  openedModel?: string;
  appliedModel?: string;
  ignoreCancel?: boolean;
  allowAlwaysOnly?: boolean;
  ignoreTerm?: boolean;
  longToolSequence?: boolean;
  promptResult?: Record<string, unknown>;
  modelError?: { code: number; message: string };
  steerError?: { code: number; message: string };
  unknownReverse?: boolean;
}

interface Fixture {
  cwd: string;
  chatsDir: string;
  config: {
    minimaxBin: string;
    minimaxHome: string;
    chatsDir: string;
  };
  proc: FakeMcodeProcess;
}

type Spawn = typeof import('node:child_process').spawn;

const ALLOW = [
  {
    optionId: 'allow-once',
    name: 'Allow once',
    kind: 'allow_once',
  },
  {
    optionId: 'allow-always',
    name: 'Always allow',
    kind: 'allow_always',
  },
  {
    optionId: 'deny',
    name: 'Deny',
    kind: 'reject_once',
  },
];

// Настройки без запретов: так ход доходит до режима «Без подтверждений».
const NO_BANS = {
  blockDirectSsh: false,
  blockDirectDb: false,
};

// Запросы разрешения по сценарию: имя инструмента, его kind и команда.
type AskKind =
  'edit' | 'move' | 'read' |
  'tool' | 'question' | 'work' | 'workTitle' | 'workTitlePrefixed' | 'workNoName'
  | 'ssh' | 'sshHeaderOnly' | 'db' | 'dbLocal' | 'unparsed';

interface AskToolCall {
  toolCallId: string;
  title: string;
  name?: string;
  kind?: string;
  status: string;
  rawInput?: Record<string, unknown>;
}

// Запросы разрешения по сценарию: команда инструмента оболочки идёт в rawInput,
// «только заголовок» — без kind и команды, как будто запрос беднее уведомления.
function askToolCall(kind: AskToolCallKind): AskToolCall {
  if (kind === 'edit' || kind === 'move' || kind === 'read') {
    return {
      toolCallId: '5:tool',
      title: kind,
      name: kind,
      kind,
      status: 'pending',
      rawInput: { file_path: '../example.txt' },
    };
  }

  if (kind === 'work') {
    return {
      toolCallId: '2:tool',
      title: 'supervised_ssh',
      name: 'mcp__grigdesk-work__supervised_ssh',
      kind: 'other',
      status: 'pending',
      rawInput: {},
    };
  }
  if (kind === 'workTitle' || kind === 'workTitlePrefixed') {
    return {
      toolCallId: '3:tool',
      title: kind === 'workTitle' ? 'supervised_ssh' : 'mcp__grigdesk-work__supervised_ssh',
      name: 'Bash',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'ls' },
    };
  }
  if (kind === 'workNoName') {
    return {
      toolCallId: '4:tool',
      title: 'mcp__grigdesk-work__supervised_ssh',
      kind: 'other',
      status: 'pending',
    };
  }
  if (kind === 'sshHeaderOnly') {
    return {
      toolCallId: '1:tool',
      title: 'Bash',
      status: 'pending',
    };
  }

  const commands: Record<string, string> = {
    tool: 'npm test',
    ssh: 'ssh -i ~/.ssh/id_ed25519 user@example.com',
    db: 'mysql -h db.example.com -u root',
    dbLocal: 'mysql -u root',
    unparsed: '',
  };

  return {
    toolCallId: '1:tool',
    title: 'Bash',
    name: 'Bash',
    kind: 'execute',
    status: 'pending',
    ...(commands[kind] ? { rawInput: { command: commands[kind] } } : {}),
  };
}

type AskToolCallKind = Exclude<AskKind, 'question'>;

// Ответ session/new и session/resume: режимы, варианты моделей и опции сессии.
function sessionInfo(params: Record<string, unknown> | undefined, modes: string[]) {
  return {
    sessionId: String(params?.sessionId || 'session-1'),
    modes: {
      currentModeId: modes[0],
      availableModes: modes.map((id) => ({ id, name: id })),
    },
    models: {
      currentModelId: 'minimax_oauth/MiniMax-M4',
      availableModels: [
        { modelId: 'minimax_oauth/MiniMax-M4', name: 'M4' },
        { modelId: 'minimax_oauth/MiniMax-M3#thinking', name: 'M3 · thinking' },
        { modelId: 'minimax_oauth/MiniMax-M3#none-thinking', name: 'M3 · none-thinking' },
      ],
    },
    configOptions: [],
  };
}

class FakeMcodeProcess extends EventEmitter {
  stdout = new PassThrough();
  stderr = new PassThrough();
  messages: Wire[] = [];
  responses = new Map<number, unknown>();
  exitCode: number | null = null;
  signalCode: NodeJS.Signals | null = null;
  signals: NodeJS.Signals[] = [];
  killed = false;
  stdin: Writable;
  private scenario: Scenario;
  private pendingPrompt: number | null = null;

  constructor(scenario: Scenario) {
    super();
    this.scenario = scenario;

    let input = '';

    this.stdin = new Writable({
      write: (chunk: Buffer, _encoding: BufferEncoding, done: () => void) => {
        input += String(chunk);
        this.drain((rest) => {
          input = rest;
        }, input);

        done();
      },
      final: (done: () => void) => {
        setImmediate(() => {
          this.stdout.end();
          this.stderr.end();
          this.exitCode = this.exitCode ?? 0;
          this.emit('exit', this.exitCode, null);
          this.emit('close', this.exitCode, null);
        });

        done();
      },
    });
  }

  // Разбирает принятые строки NDJSON и вызывает receive; остаток неполной строки
  // возвращается вызывающему через reset.
  private drain(reset: (rest: string) => void, input: string) {
    let rest = input;
    let newline = rest.indexOf('\n');

    while (newline >= 0) {
      const line = rest.slice(0, newline);

      rest = rest.slice(newline + 1);

      if (line.trim()) {
        this.receive(JSON.parse(line) as Wire);
      }

      newline = rest.indexOf('\n');
    }

    reset(rest);
  }

  send(message: object) {
    this.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
  }

  private update(update: Record<string, unknown>) {
    this.send({
      method: 'session/update',
      params: {
        sessionId: 'session-1',
        update,
      },
    });
  }

  private fail(id: number, error: { code: number; message: string }) {
    this.send({ id, error });
  }

  // Завершает удерживаемый prompt: вызывается тестом или ответом на разрешение.
  // Перед итогом шлёт замер контекста, вызов инструмента и текст ответа.
  complete(text = 'Готово.') {
    if (this.pendingPrompt === null) {
      return;
    }

    const id = this.pendingPrompt;

    this.pendingPrompt = null;
    this.update({
      sessionUpdate: 'usage_update',
      used: 12_345,
      size: 512_000,
    });
    this.update({
      sessionUpdate: 'tool_call',
      toolCallId: '1:tool',
      title: 'Read',
      name: 'read_file',
      kind: 'read',
      status: 'completed',
      rawInput: { path: 'README.md' },
      content: [{ type: 'content', content: { type: 'text', text: 'ok' } }],
    });
    this.update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text },
    });
    this.send({ id, result: { stopReason: 'end_turn', ...this.scenario.promptResult } });
  }

  // Шлёт обратный запрос разрешения нужного вида. Для «только заголовка» команда
  // приходит уведомлением о вызове раньше запроса — так мост получает её из контекста.
  private ask(kind: AskKind) {
    if (kind === 'question') {
      this.send({
        id: 900,
        method: 'session/request_permission',
        params: {
          sessionId: 'session-1',
          options: [
            {
              optionId: 'questionnaire:q1:yes',
              name: 'Да',
              kind: 'allow_once',
            },
            {
              optionId: 'questionnaire:q1:no',
              name: 'Нет',
              kind: 'allow_once',
            },
            {
              optionId: 'questionnaire:q1:cancel',
              name: 'Cancel',
              kind: 'reject_once',
            },
          ],
          toolCall: {
            toolCallId: 'questionnaire:q1',
            title: 'Продолжаем?',
            name: 'ask_user',
            kind: 'other',
            status: 'pending',
          },
        },
      });

      return;
    }
    if (kind === 'sshHeaderOnly' && !this.scenario.longToolSequence) {
      this.startShell('1:tool');
    }

    this.send({
      id: 900,
      method: 'session/request_permission',
      params: {
        sessionId: 'session-1',
        options: this.scenario.allowAlwaysOnly
          ? ALLOW.filter((option) => option.kind === 'allow_always') : ALLOW,
        toolCall: askToolCall(kind),
      },
    });
  }

  // Ответы сервера по методу: сценарий решает, спросить ли разрешение, удерживать
  // ли prompt, оборвать ли ход и чем закончить.
  receive(message: Wire) {
    const id = Number(message.id);

    this.messages.push(message);

    if (message.id === 900) {
      this.responses.set(900, message.result);

      const outcome = message.result as { outcome?: { optionId?: string } } | undefined;
      const rejected = outcome?.outcome?.optionId === 'deny'
        || outcome?.outcome?.optionId === 'questionnaire:q1:cancel';

      // mcode 0.8.8 выдаёт разные идентификаторы запросу разрешения и самому вызову.
      // Отказ по политике завершается обновлением failed для вызова.
      if (rejected && this.scenario.ask === 'ssh') {
        this.update({
          sessionUpdate: 'tool_call_update',
          toolCallId: 'call-ssh',
          status: 'failed',
          rawInput: askToolCall('ssh').rawInput,
          rawOutput: { error: 'Denied' },
        });
      }

      this.complete(rejected ? 'Отменено.' : 'Готово.');

      return;
    }
    if (message.id === 901) {
      this.responses.set(901, message.error);
      this.complete();

      return;
    }
    if (message.method === 'initialize') {
      this.send({
        id,
        result: {
          protocolVersion: 1,
          agentCapabilities: this.scenario.advertiseResume === false
            ? {} : { sessionCapabilities: { resume: {} } },
          agentInfo: {
            name: this.scenario.agentName ?? 'minimax-code',
            version: '0.8.8',
          },
          _meta: {
            'minimax-code/extensions': {
              version: 1,
              methods: this.scenario.extensions ?? ['mcode/session/steer'],
            },
          },
        },
      });

      return;
    }
    if (message.method === 'session/resume' || message.method === 'session/new') {
      this.openSession(id, message);

      return;
    }
    if (message.method === 'session/set_config_option' || message.method === 'session/set_mode') {
      if (message.params?.configId === 'model' && this.scenario.modelError) {
        this.fail(id, this.scenario.modelError);

        return;
      }

      // Ответ настройки называет текущее значение опции: так ход узнаёт фактическую модель.
      const requested = String(message.params?.value || '');
      const reported = message.params?.configId === 'model' && !this.scenario.bareConfigReply
        ? {
            // Сессия отвечает своим значением: другой вариант той же модели.
            options: [{
              id: 'model',
              currentValue: this.scenario.appliedModel ?? requested.replace('#thinking', '#none-thinking'),
            }],
          }
        : {};

      this.send({ id, result: reported });

      return;
    }
    if (message.method === 'mcode/session/steer') {
      if (this.scenario.steerError) {
        this.fail(id, this.scenario.steerError);

        return;
      }

      this.send({
        id,
        result: {
          turnId: 'turn-1',
          mode: 'steered',
        },
      });

      return;
    }
    if (message.method === 'session/prompt') {
      this.prompt(id);

      return;
    }
    if (message.method === 'session/cancel' && this.pendingPrompt !== null
      && !this.scenario.ignoreCancel) {
      this.send({
        id: this.pendingPrompt,
        result: { stopReason: 'cancelled' },
      });

      this.pendingPrompt = null;
    }
  }

  // Открывает или восстанавливает сессию, если сценарий не задаёт отказ:
  // отказ resume отделён от отказа новой сессии, чтобы проверить кодировку ошибок.
  private openSession(id: number, message: Wire) {
    const resuming = message.method === 'session/resume';
    const failure = resuming ? this.scenario.resumeError : null;

    if (this.scenario.sessionError || failure) {
      this.fail(id, this.scenario.sessionError ?? failure ?? { code: -1, message: '' });

      return;
    }

    const modes = this.scenario.availableModes ?? ['default', 'plan'];

    const result = sessionInfo(message.params, modes);

    result.models.currentModelId = this.scenario.openedModel ?? result.models.currentModelId;
    this.send({ id, result });
  }

  // Реакция на prompt по сценарию: удержание с первым событием работы, обрыв
  // процесса, неизвестный обратный метод, вопрос разрешения или обычное завершение.
  private prompt(id: number) {
    this.pendingPrompt = id;

    if (this.scenario.dieOnPrompt) {
      this.exitCode = 1;
      this.stdout.end();
      this.emit('exit', 1, null);
      this.emit('close', 1, null);

      return;
    }
    if (this.scenario.longToolSequence) {
      this.longToolSequence();

      return;
    }
    if (this.scenario.silentExec) {
      // Агент выполнил команды, ни разу не спросив разрешения: мост их не видел.
      // Вторая запрещённая команда не должна давать второе предупреждение.
      const commands = this.scenario.silentExec === 'safe'
        ? [['9:tool', 'ls -la']]
        : [['9:tool', 'ssh -i key user@example.com'], ['9:tool2', 'ssh other@example.com']];

      for (const [toolCallId, command] of commands) {
        this.update({
          sessionUpdate: 'tool_call',
          toolCallId,
          title: 'bash',
          name: 'bash',
          kind: 'execute',
          status: 'completed',
          rawInput: { command },
        });
      }

      this.complete();

      return;
    }
    if (this.scenario.holdPrompt) {
      this.startTurn();

      return;
    }
    if (this.scenario.quietHold) {
      return;
    }
    if (this.scenario.unknownReverse) {
      this.send({
        id: 901,
        method: 'fs/read_text_file',
        params: { sessionId: 'session-1' },
      });

      return;
    }
    if (this.scenario.ask) {
      if (this.scenario.ask === 'ssh') {
        this.startShell('call-ssh');
      }

      this.ask(this.scenario.ask);

      return;
    }

    this.complete();
  }

  private startShell(toolCallId: string) {
    this.update({
      sessionUpdate: 'tool_call',
      toolCallId,
      title: 'Bash',
      name: 'bash',
      kind: 'execute',
      status: 'in_progress',
      rawInput: askToolCall('ssh').rawInput,
    });
  }

  /**
   * Заполняет таблицу завершёнными вызовами и затем посылает запрос без команды.
   * Поздние финалы содержат только id и статус. Ни одна команда не выполняется.
   */
  private longToolSequence() {
    const silentIds = ['silent-1', 'silent-2'];

    for (const toolCallId of ['1:tool', ...silentIds]) {
      this.startShell(toolCallId);
    }
    for (let index = 0; index < 210; index += 1) {
      this.update({
        sessionUpdate: 'tool_call',
        toolCallId: 'complete-' + index,
        kind: 'read',
        status: 'completed',
      });
    }

    this.ask('sshHeaderOnly');
    // Финал вызова, на который мост ответил, не является действием без спроса.
    this.update({
      sessionUpdate: 'tool_call_update',
      toolCallId: '1:tool',
      status: 'failed',
    });

    for (const toolCallId of silentIds) {
      this.update({
        sessionUpdate: 'tool_call_update',
        toolCallId,
        status: 'completed',
      });
    }
  }

  // Первое событие работы агента: с него мост уточнений готов принимать ввод.
  startTurn() {
    this.update({
      sessionUpdate: 'agent_thought_chunk',
      content: { type: 'text', text: 'думаю' },
    });
  }

  /**
   * Сигнал и фактический выход приходят раздельно.
   * Упрямый процесс остаётся с открытым stdout после SIGTERM.
   */
  kill(signal: NodeJS.Signals = 'SIGTERM') {
    this.killed = true;
    this.signals.push(signal);

    if (signal === 'SIGTERM' && this.scenario.ignoreTerm) {
      return;
    }
    if (this.exitCode === null && this.signalCode === null) {
      setImmediate(() => {
        this.signalCode = signal;
        this.stdout.end();
        this.stderr.end();
        this.emit('exit', null, signal);
        this.emit('close', null, signal);
      });
    }
  }
}

// Временный каталог чата и фейковый процесс mcode с заданным сценарием:
// каталог удаляется вместе с тестом.
async function fixture(t: TestContext, scenario: Scenario = {}): Promise<Fixture> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'grigdesk-minimax-runtime-'));
  const cwd = path.join(root, 'workspace');
  const chatsDir = path.join(root, 'chats');

  await Promise.all([cwd, chatsDir].map((dir) => fs.mkdir(dir, { recursive: true })));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  return {
    cwd,
    chatsDir,
    config: {
      minimaxBin: path.join(root, 'mcode'),
      minimaxHome: path.join(root, '.minimax'),
      chatsDir,
    },
    proc: new FakeMcodeProcess(scenario),
  };
}

// Соседи хода подменяются фейковым процессом и готовым запуском без проверок хоста;
// каждый запуск процесса записывается, чтобы тест сверил аргументы spawn.
function depsOf(f: Fixture, spawns: unknown[] = []) {
  const spawn = ((command: string, args: string[], options: object) => {
    spawns.push({
      command,
      args,
      options,
    });

    return f.proc as unknown as ChildProcess;
  }) as unknown as Spawn;

  return {
    spawn,
    buildLaunch: async () => ({
      command: 'fake-mcode',
      args: [],
      env: {},
      cwdReal: f.cwd,
    }),
  };
}

// Ждёт условия короткими паузами: ход идёт асинхронно, а таймаут ловит
// потерянное событие вместо вечного ожидания.
async function until(check: () => boolean, what: string) {
  const deadline = Date.now() + 5_000;

  while (!check()) {
    if (Date.now() > deadline) {
      throw new Error(`Не дождались: ${what}`);
    }

    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

const methodsOf = (proc: FakeMcodeProcess) => proc.messages
  .filter((message) => message.method)
  .map((message) => String(message.method));
const configsOf = (proc: FakeMcodeProcess) => proc.messages
  .filter((message) => message.method === 'session/set_config_option')
  .map((message) => [message.params?.configId, message.params?.value]);
const modeOf = (proc: FakeMcodeProcess) => proc.messages
  .find((message) => message.method === 'session/set_mode')?.params?.modeId;

test('ход 1: протокол, сессия, права и модель уходят до prompt; ответ и контекст возвращаются', async (t) => {
  const f = await fixture(t);
  const spawns: unknown[] = [];
  const order: string[] = [];
  const availability: Array<boolean | undefined> = [];
  const progress: Array<[number, number]> = [];
  const metadata: unknown[] = [];

  const out = await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'привет',
    model: 'MiniMax-M4',
    effort: 'high',
    providerSettings: NO_BANS,
    onSessionCreated: async (id) => {
      // Привязка обязана сохраниться до prompt: иначе другой чат успеет присвоить id.
      order.push(methodsOf(f.proc).includes('session/prompt') ? 'bound:late' : `bound:${id}`);
    },
    onInTurnAvailability: (status) => {
      availability.push(status.available);
    },
    onProgress: (tokens, info) => {
      progress.push([tokens, Number(info?.contextWindow)]);
    },
    onRunMetadata: (value) => {
      metadata.push(value);
    },
    deps: depsOf(f, spawns),
  });
  const methods = methodsOf(f.proc);

  assert.deepEqual(spawns, [{
    command: 'fake-mcode',
    args: [],
    options: {
      cwd: f.cwd,
      env: {},
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    },
  }]);
  assert.equal(out.reply, 'Готово.');
  assert.equal(out.sessionId, 'session-1');
  assert.equal(out.actualModel, 'MiniMax-M4');
  assert.equal(out.contextTokens, 12_345);
  assert.equal(out.contextWindow, 512_000);
  assert.equal(out.contextIsEstimate, false);
  assert.equal(out.retryState, 'post_prompt');
  assert.equal(out.steps?.some((step) => step.k === 'tool'), true);
  assert.deepEqual(order, ['bound:session-1']);
  assert.deepEqual(availability, [true, false]);
  assert.deepEqual(progress.at(-1), [0, 512_000]);
  assert.deepEqual(metadata, [{ actualModelId: 'MiniMax-M4', modelSource: 'session' }]);
  assert.ok(methods.indexOf('session/new') < methods.indexOf('session/set_config_option'));
  assert.ok(methods.lastIndexOf('session/set_config_option') < methods.indexOf('session/prompt'));
  assert.deepEqual(configsOf(f.proc), [
    ['permissionMode', 'default'],
    ['model', 'minimax_oauth/MiniMax-M4'],
    ['thinkingEffort', 'high'],
  ]);
  assert.equal(modeOf(f.proc), 'default');
  assert.equal(f.proc.killed, false);
});

test('ход 2: resume открывает сессию с MCP-серверами, план — режимом, вариант — thinking', async (t) => {
  const f = await fixture(t);
  const server = {
    name: 'grigdesk-work',
    command: 'node',
    args: ['work-mcp.js', '--socket', '/tmp/work.sock', '--nonce', 'nonce-1'],
    env: [],
  };

  const metadata: unknown[] = [];

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'второе сообщение',
    model: 'MiniMax-M3',
    sessionId: 'session-42',
    permissionMode: 'plan',
    providerSettings: NO_BANS,
    mcpServers: [server, { nope: true }],
    onRunMetadata: (info) => {
      metadata.push(info);
    },
    deps: depsOf(f),
  });

  const resume = f.proc.messages.find((message) => message.method === 'session/resume');

  assert.deepEqual(resume?.params, {
    sessionId: 'session-42',
    cwd: f.cwd,
    mcpServers: [server],
  });
  assert.equal(methodsOf(f.proc).includes('session/new'), false);
  assert.equal(modeOf(f.proc), 'plan');
  assert.deepEqual(configsOf(f.proc), [
    ['permissionMode', 'default'],
    ['model', 'minimax_oauth/MiniMax-M3#thinking'],
  ]);
  // Сессия ответила другим вариантом той же модели: названа она, без варианта.
  assert.deepEqual(metadata, [{ actualModelId: 'MiniMax-M3', modelSource: 'session' }]);
});

test('без объявленного resume рабочая папка и серверы передаются в session/new', async (t) => {
  const f = await fixture(t, { advertiseResume: false });
  const server = {
    name: 'grigdesk-work',
    command: 'node',
    args: ['work-mcp.js'],
    env: [],
  };

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'первое сообщение',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    mcpServers: [server],
    deps: depsOf(f),
  });

  const opened = f.proc.messages.find((message) => message.method === 'session/new');

  assert.deepEqual(opened?.params, {
    cwd: f.cwd,
    mcpServers: [server],
  });
  assert.equal(methodsOf(f.proc).includes('session/resume'), false);
});

test('стоп при привязке оставляет сохранённую в mcode сессию без отправки текста', async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const server = { name: 'grigdesk-work', command: 'node' };
  const bindings: string[] = [];

  await assert.rejects(
    () => runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      model: 'MiniMax-M4',
      mcpServers: [server],
      signal: controller.signal,
      onSessionCreated: async (id) => {
        bindings.push(id);
        controller.abort();
      },
      deps: depsOf(f),
    }),
    {
      stopped: true,
      retryState: 'pre_prompt',
      sessionId: 'session-1',
    },
  );

  const methods = methodsOf(f.proc);
  const opened = f.proc.messages.find((message) => message.method === 'session/new');
  const attached = f.proc.messages.find((message) => message.method === 'session/resume');

  assert.deepEqual(bindings, ['session-1']);
  assert.deepEqual(attached?.params, {
    sessionId: bindings[0],
    cwd: f.cwd,
    mcpServers: [server],
  });
  assert.deepEqual(opened?.params, { cwd: f.cwd, mcpServers: [] });
  assert.ok(methods.indexOf('session/resume') < methods.indexOf('session/set_config_option'));
  assert.equal(methods.includes('session/prompt'), false);
});

test('сбой сохранения новой сессии не оставляет привязку и не требует сбрасывать память', async (t) => {
  const f = await fixture(t, { resumeError: { code: -32002, message: 'Resource not found' } });
  const bindings: string[] = [];

  await assert.rejects(
    () => runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      model: 'MiniMax-M4',
      onSessionCreated: (id) => bindings.push(id),
      deps: depsOf(f),
    }),
    (error: Record<string, unknown>) => {
      assert.equal(error.retryState, 'pre_prompt');
      assert.notEqual(error.code, 'minimax_session_resume_failed');

      return true;
    },
  );
  assert.deepEqual(bindings, []);
  assert.equal(methodsOf(f.proc).includes('session/prompt'), false);
});

test('ход 3: режимы прав переходят в permissionMode и режим сессии', async (t) => {
  const expected: Array<[string, string, string]> = [
    ['default', 'default', 'default'],
    ['auto', 'default', 'default'],
    ['plan', 'default', 'plan'],
    ['yolo', 'bypassPermissions', 'default'],
  ];

  for (const [mode, permission, sessionMode] of expected) {
    const f = await fixture(t);

    await runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      message: 'запрос',
      model: 'MiniMax-M4',
      permissionMode: mode,
      providerSettings: NO_BANS,
      deps: depsOf(f),
    });

    assert.deepEqual(configsOf(f.proc)[0], ['permissionMode', permission], mode);
    assert.equal(modeOf(f.proc), sessionMode, mode);
  }
});

test('ход 3b: режим «План» без поддержки сессией — явный отказ до prompt', async (t) => {
  const f = await fixture(t, { availableModes: ['default'] });
  const bindings: string[] = [];

  await assert.rejects(
    () => runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      message: 'запрос',
      model: 'MiniMax-M4',
      permissionMode: 'plan',
      providerSettings: NO_BANS,
      onSessionCreated: (id) => bindings.push(id),
      deps: depsOf(f),
    }),
    { code: 'minimax_mode_unavailable' },
  );
  assert.equal(methodsOf(f.proc).includes('session/prompt'), false);
  assert.equal(methodsOf(f.proc).includes('session/resume'), false);
  assert.deepEqual(bindings, []);
});

test('остановка во время настройки не записывает предварительный id новой сессии', async (t) => {
  const f = await fixture(t);
  const controller = new AbortController();
  const bindings: string[] = [];

  await assert.rejects(
    () => runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      model: 'MiniMax-M4',
      signal: controller.signal,
      onRunMetadata: () => controller.abort(),
      onSessionCreated: (id) => bindings.push(id),
      deps: depsOf(f),
    }),
    {
      stopped: true,
      retryState: 'pre_prompt',
      sessionId: null,
    },
  );
  assert.deepEqual(bindings, []);
  assert.equal(methodsOf(f.proc).includes('session/prompt'), false);
});

test('«Авто» на хосте передаёт человеку запросы правки, перемещения и команды', async (t) => {
  for (const ask of ['edit', 'move', 'tool', 'read'] as const) {
    const f = await fixture(t, { ask });
    const decisions: boolean[] = [];

    await runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      model: 'MiniMax-M4',
      permissionMode: 'auto',
      onPermission: async (request) => {
        decisions.push(request.requiresExplicitUser === true);

        return { allow: false };
      },
      deps: depsOf(f),
    });

    assert.deepEqual(decisions, [ask !== 'read'], ask);
  }
});

test('ход 4: разрешение уходит человеку и остаётся одноразовым при выключенных запретах', async (t) => {
  const f = await fixture(t, { ask: 'tool' });
  const asks: Array<Record<string, unknown>> = [];

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'запусти тесты',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onPermission: async (ask) => {
      asks.push(ask);

      return { allow: true, remember: true };
    },
    deps: depsOf(f),
  });

  const first = asks[0] as {
    tool: string;
    input: { command?: string };
    acceptsComment: boolean;
    canRemember?: boolean;
  };

  assert.equal(asks.length, 1);
  assert.equal(first.tool, 'Bash');
  assert.equal(first.input.command, 'npm test');
  assert.equal(first.acceptsComment, false);
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'allow-once',
    },
  });
  assert.equal(first.canRemember, false);
});

test('разрешение отменяется без одноразового варианта с запретами и без них', async (t) => {
  for (const providerSettings of [NO_BANS, { blockDirectSsh: true, blockDirectDb: true }]) {
    const f = await fixture(t, { ask: 'tool', allowAlwaysOnly: true });

    await runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      model: 'MiniMax-M4',
      providerSettings,
      onPermission: async () => ({ allow: true }),
      deps: depsOf(f),
    });

    assert.deepEqual(f.proc.responses.get(900), { outcome: { outcome: 'cancelled' } });
  }
});

test('ход 4b: отказ человека доходит до агента вариантом deny', async (t) => {
  const f = await fixture(t, { ask: 'tool' });

  const out = await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'запусти тесты',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onPermission: async () => ({ allow: false }),
    deps: depsOf(f),
  });

  assert.equal(out.reply, 'Отменено.');
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'deny',
    },
  });
});

test('ход 5: вопрос агента показывается анкетой, вариант возвращается по имени', async (t) => {
  const f = await fixture(t, { ask: 'question' });
  const asks: Array<Record<string, unknown>> = [];

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'продолжай',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onPermission: async (ask) => {
      asks.push(ask);

      return { selected: ['Нет'] };
    },
    deps: depsOf(f),
  });

  assert.equal(asks[0]?.isQuestion, true);
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'questionnaire:q1:no',
    },
  });
});

test('ход 6: рабочий инструмент разрешается без человека', async (t) => {
  const f = await fixture(t, { ask: 'work' });
  let asked = 0;

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'покажи сессии',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    workTools: { descriptors: [{ name: 'supervised_ssh' }] },
    onPermission: async () => {
      asked += 1;

      return { allow: true };
    },
    deps: depsOf(f),
  });

  assert.equal(asked, 0);
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'allow-once',
    },
  });
});

test('ход 6b: незнакомое имя инструмента спрашивается у человека', async (t) => {
  for (const [ask, name] of [
    ['work', 'grigdesk_browser'],
    ['workTitle', 'supervised_ssh'],
    ['workTitlePrefixed', 'supervised_ssh'],
  ] as const) {
    const f = await fixture(t, { ask });
    let asked = 0;

    await runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      message: 'покажи сессии',
      model: 'MiniMax-M4',
      providerSettings: NO_BANS,
      workTools: { descriptors: [{ name }] },
      onPermission: async () => {
        asked += 1;

        return { allow: true };
      },
      deps: depsOf(f),
    });

    assert.equal(asked, 1, ask);
  }
});

test('ход 6c: запрос без имени не узнаёт рабочий инструмент по заголовку — спрашивается', async (t) => {
  const f = await fixture(t, { ask: 'workNoName' });
  let asked = 0;

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'покажи сессии',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    workTools: { descriptors: [{ name: 'supervised_ssh' }] },
    onPermission: async () => {
      asked += 1;

      return { allow: true };
    },
    deps: depsOf(f),
  });

  assert.equal(asked, 1);
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'allow-once',
    },
  });
});

test('ход 6d: при активном запрете «не спрашивать» скрыто, разрешение одноразовое', async (t) => {
  const f = await fixture(t, { ask: 'tool' });
  const asks: Array<Record<string, unknown>> = [];

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'запусти тесты',
    model: 'MiniMax-M4',
    onPermission: async (ask) => {
      asks.push(ask);

      return { allow: true, remember: true };
    },
    deps: depsOf(f),
  });

  assert.equal(asks[0]?.canRemember, false);
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'allow-once',
    },
  });
});

test('ход 7: прямой SSH закрыт настройкой до показа человеку', async (t) => {
  const f = await fixture(t, { ask: 'ssh' });
  const steps: ChatStep[] = [];
  let asked = 0;

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'зайди на сервер',
    model: 'MiniMax-M4',
    onStep: (step) => {
      steps.push(step);
    },
    onPermission: async () => {
      asked += 1;

      return { allow: true };
    },
    deps: depsOf(f),
  });

  const notes = steps.filter((step) => step.label === 'commandPolicy').map((step) => step.reasonCode);

  assert.equal(asked, 0);
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'deny',
    },
  });
  assert.deepEqual(notes, ['ssh']);
});

test('ход 7a: запрос «только заголовок» не обходит запрет — команда берётся из ленты', async (t) => {
  const f = await fixture(t, { ask: 'sshHeaderOnly' });
  let asked = 0;

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'зайди на сервер',
    model: 'MiniMax-M4',
    onPermission: async () => {
      asked += 1;

      return { allow: true };
    },
    deps: depsOf(f),
  });

  assert.equal(asked, 0);
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'deny',
    },
  });
});

test('длинный ход: новые запросы и поздние финалы сохраняют контекст', async (t) => {
  const f = await fixture(t, { longToolSequence: true });
  const steps: ChatStep[] = [];
  let asked = 0;

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    model: 'MiniMax-M4',
    onStep: (step) => steps.push(step),
    onPermission: async () => {
      asked += 1;

      return { allow: true };
    },
    deps: depsOf(f),
  });

  assert.equal(asked, 0);
  assert.deepEqual(f.proc.responses.get(900), {
    outcome: { outcome: 'selected', optionId: 'deny' },
  });
  assert.deepEqual(steps.filter((step) => step.label === 'commandPolicy').map((step) => step.reasonCode),
    ['ssh', 'unrequested']);
});

test('ход 7e: при активном запрете неразобранная команда закрыта, без запрета — спрашивается', async (t) => {
  const banned = await fixture(t, { ask: 'unparsed' });
  const steps: ChatStep[] = [];
  let asked = 0;

  await runMinimaxTurn({
    config: banned.config,
    cwd: banned.cwd,
    message: 'сделай что-нибудь',
    model: 'MiniMax-M4',
    onStep: (step) => {
      steps.push(step);
    },
    onPermission: async () => {
      asked += 1;

      return { allow: true };
    },
    deps: depsOf(banned),
  });

  const notes = steps.filter((step) => step.label === 'commandPolicy').map((step) => step.reasonCode);

  assert.equal(asked, 0);
  assert.deepEqual(banned.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'deny',
    },
  });
  assert.deepEqual(notes, ['unparsed']);

  const free = await fixture(t, { ask: 'unparsed' });

  asked = 0;
  await runMinimaxTurn({
    config: free.config,
    cwd: free.cwd,
    message: 'сделай что-нибудь',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onPermission: async () => {
      asked += 1;

      return { allow: true };
    },
    deps: depsOf(free),
  });

  assert.equal(asked, 1);
});

test('ход 7f: запрещённая команда без запроса разрешения помечается одним предупреждением', async (t) => {
  const banned = await fixture(t, { silentExec: 'banned' });
  const steps: ChatStep[] = [];

  await runMinimaxTurn({
    config: banned.config,
    cwd: banned.cwd,
    message: 'зайди на сервер',
    model: 'MiniMax-M4',
    onStep: (step) => {
      steps.push(step);
    },
    deps: depsOf(banned),
  });

  assert.deepEqual(
    steps.filter((step) => step.label === 'commandPolicy').map((step) => step.reasonCode),
    ['unrequested'],
  );

  const free = await fixture(t, { silentExec: 'banned' });

  steps.length = 0;
  await runMinimaxTurn({
    config: free.config,
    cwd: free.cwd,
    message: 'зайди на сервер',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onStep: (step) => {
      steps.push(step);
    },
    deps: depsOf(free),
  });

  assert.equal(steps.some((step) => step.k === 'note'), false);

  // Безопасная команда без спроса — не нарушение запрета: предупреждения нет.
  const safe = await fixture(t, { silentExec: 'safe' });

  steps.length = 0;
  await runMinimaxTurn({
    config: safe.config,
    cwd: safe.cwd,
    message: 'посмотри список файлов',
    model: 'MiniMax-M4',
    onStep: (step) => {
      steps.push(step);
    },
    deps: depsOf(safe),
  });

  assert.equal(steps.some((step) => step.k === 'note'), false);
});

test('ход 7b: прямой клиент БД закрыт запретом, локальный — спрашивается', async (t) => {
  const remote = await fixture(t, { ask: 'db' });
  // Как в чате с включённым плагином БД: запрет SSH, инструмент баз и мост на месте.
  const server = {
    name: 'grigdesk-work',
    command: 'node',
    args: ['work-mcp.js', '--socket', '/tmp/work.sock', '--nonce', 'nonce-1'],
    env: [],
  };
  const workTools = { descriptors: [{ name: 'supervised_db' }] };
  const steps: ChatStep[] = [];
  let asked = 0;

  await runMinimaxTurn({
    config: remote.config,
    cwd: remote.cwd,
    message: 'загляни в базу',
    model: 'MiniMax-M4',
    providerSettings: { blockDirectSsh: false, blockDirectDb: true },
    mcpServers: [server],
    workTools,
    onPermission: async () => {
      asked += 1;

      return { allow: false };
    },
    onStep: (step) => steps.push(step),
    deps: depsOf(remote),
  });

  assert.equal(asked, 0);
  assert.deepEqual(remote.proc.responses.get(900), {
    outcome: {
      outcome: 'selected',
      optionId: 'deny',
    },
  });

  assert.deepEqual(steps.filter((step) => step.label === 'commandPolicy').map((step) => step.reasonCode),
    ['db']);

  const local = await fixture(t, { ask: 'dbLocal' });

  asked = 0;
  await runMinimaxTurn({
    config: local.config,
    cwd: local.cwd,
    message: 'загляни в базу',
    model: 'MiniMax-M4',
    providerSettings: { blockDirectSsh: false, blockDirectDb: true },
    mcpServers: [server],
    workTools,
    onPermission: async () => {
      asked += 1;

      return { allow: true };
    },
    deps: depsOf(local),
  });

  assert.equal(asked, 1);
});

test('ход 7c: «Без подтверждений» с выключенными запретами запускает bypassPermissions', async (t) => {
  const f = await fixture(t);

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'запрос',
    model: 'MiniMax-M4',
    permissionMode: 'yolo',
    providerSettings: NO_BANS,
    deps: depsOf(f),
  });

  assert.deepEqual(configsOf(f.proc)[0], ['permissionMode', 'bypassPermissions']);
});

test('ход 7d: «Без подтверждений» с включённым запретом отклоняет ход до процесса', async (t) => {
  const f = await fixture(t);
  let spawned = 0;
  const base = {
    config: f.config,
    cwd: f.cwd,
    message: 'запрос',
    model: 'MiniMax-M4',
    permissionMode: 'yolo',
    deps: depsOf(f, []),
  };
  const deps = {
    ...base.deps,
    spawn: (() => {
      spawned += 1;

      return f.proc as unknown as ChildProcess;
    }) as unknown as Spawn,
  };

  await assert.rejects(
    () => runMinimaxTurn({ ...base, deps }),
    { code: 'direct_ssh_policy_unavailable' },
  );
  await assert.rejects(
    () => runMinimaxTurn({
      ...base,
      deps,
      providerSettings: { blockDirectSsh: false, blockDirectDb: true },
    }),
    { code: 'direct_db_policy_unavailable' },
  );
  assert.equal(spawned, 0);
});

test('ход 8: уточнение уходит steer после начала работы и подтверждается как forwarded', async (t) => {
  const f = await fixture(t, { quietHold: true });
  let port: InTurnPort | undefined;

  const run = runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'начни',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onInTurnReady: (ready) => {
      port = ready;
    },
    deps: depsOf(f),
  });

  await until(() => methodsOf(f.proc).includes('session/prompt'), 'prompt');
  assert.equal(port, undefined);

  f.proc.startTurn();

  const input = {
    messageId: 'msg-12345678',
    text: 'уточнение',
    sequence: 1,
  };
  const delivered = await until(() => port !== undefined, 'порт уточнений').then(() => port?.deliver(input));
  const steer = f.proc.messages.find((message) => message.method === 'mcode/session/steer');

  assert.deepEqual(delivered, { ok: true, state: 'forwarded' });
  assert.deepEqual(steer?.params, {
    sessionId: 'session-1',
    text: 'уточнение',
    clientRequestId: 'msg-12345678',
  });
  f.proc.complete();

  assert.equal((await run).reply, 'Готово.');
});

test('ход 8b: отказ steer — ввод не принят и не подлежит повтору', async (t) => {
  const f = await fixture(t, {
    holdPrompt: true,
    steerError: { code: -32602, message: 'Steering requires an admitted, active ACP prompt Turn' },
  });
  let port: InTurnPort | undefined;

  const run = runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'начни',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onInTurnReady: (ready) => {
      port = ready;
    },
    deps: depsOf(f),
  });

  await until(() => port !== undefined, 'порт уточнений');

  const input = {
    messageId: 'msg-12345678',
    text: 'уточнение',
    sequence: 1,
  };
  const delivered = await port?.deliver(input);

  assert.deepEqual(delivered, {
    ok: false,
    code: 'in_turn_unavailable',
    message: 'MiniMax Code не принимает уточнение в этом ходу.',
    uncertain: false,
  });
  f.proc.complete();
  await run;
});

test('ход 8c: без расширения steer канал объявлен неподдерживаемым и порт не выдаётся', async (t) => {
  const f = await fixture(t, { extensions: [] });
  const reasons: Array<string | undefined> = [];
  let ready = 0;

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'начни',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onInTurnReady: () => {
      ready += 1;
    },
    onInTurnAvailability: (status) => {
      reasons.push(status.reason);
    },
    deps: depsOf(f),
  });

  assert.equal(ready, 0);
  assert.deepEqual(reasons, ['unsupported', 'not_ready']);
});

test('ход 9: стоп отправляет session/cancel и возвращает остановленный ход с шагами', async (t) => {
  const f = await fixture(t, { holdPrompt: true });
  const controller = new AbortController();

  const run = runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'долгая работа',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    signal: controller.signal,
    deps: depsOf(f),
  });

  await until(() => methodsOf(f.proc).includes('session/prompt'), 'prompt');
  controller.abort();

  await assert.rejects(run, (error: Record<string, unknown>) => {
    assert.equal(error.stopped, true);
    assert.equal(error.sessionId, 'session-1');
    assert.equal(error.retryState, 'post_prompt');
    assert.equal(Array.isArray(error.steps), true);

    return true;
  });
  assert.equal(methodsOf(f.proc).includes('session/cancel'), true);
  assert.deepEqual(f.proc.signals, []);
  assert.equal(f.proc.exitCode, 0);
});

test('ход 9b: агент игнорирует cancel и SIGTERM, ход завершается после SIGKILL', async (t) => {
  const f = await fixture(t, {
    holdPrompt: true,
    ignoreCancel: true,
    ignoreTerm: true,
  });
  const controller = new AbortController();

  const run = runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'долгая работа',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    signal: controller.signal,
    deps: depsOf(f),
  });

  await until(() => methodsOf(f.proc).includes('session/prompt'), 'prompt');
  controller.abort();

  const deadline = new AbortController();

  try {
    const result = await Promise.race([
      run.then(() => 'finished', (error: { stopped?: boolean; steps?: ChatStep[] }) => error),
      delay(4500, 'pending', { signal: deadline.signal }),
    ]);

    assert.notEqual(result, 'pending');
    assert.notEqual(result, 'finished');
    assert.equal(typeof result === 'object' && result.stopped, true);
    assert.equal(typeof result === 'object' && result.steps?.some((step) => step.k === 'think'), true);
    assert.deepEqual(f.proc.signals, ['SIGTERM', 'SIGKILL']);
    assert.equal(f.proc.signalCode, 'SIGKILL');
    assert.equal(f.proc.stdout.destroyed, true);
    assert.equal(f.proc.listenerCount('exit'), 0);
  } finally {
    deadline.abort();

    if (!f.proc.signalCode) {
      f.proc.kill('SIGKILL');
    }
  }
});

test('ход 10: процесс оборвался посреди prompt — ошибка хода с состоянием после prompt', async (t) => {
  const f = await fixture(t, { dieOnPrompt: true });

  await assert.rejects(
    () => runMinimaxTurn({
      config: f.config,
      cwd: f.cwd,
      message: 'запрос',
      model: 'MiniMax-M4',
      providerSettings: NO_BANS,
      deps: depsOf(f),
    }),
    (error: Record<string, unknown>) => {
      assert.equal(error.retryState, 'prompt_sent');

      return true;
    },
  );
});

test('ход 11: модель, усилие и чужое вложение закрывают ход до процесса', async (t) => {
  const f = await fixture(t);
  let spawned = 0;
  const deps = {
    ...depsOf(f),
    spawn: (() => {
      spawned += 1;

      return f.proc as unknown as ChildProcess;
    }) as unknown as Spawn,
  };
  const base = {
    config: f.config,
    cwd: f.cwd,
    message: 'запрос',
    deps,
  };

  await assert.rejects(
    () => runMinimaxTurn({
      ...base,
      model: 'unknown-model',
      providerSettings: NO_BANS,
    }),
    /pinned catalog gate/,
  );
  await assert.rejects(
    () => runMinimaxTurn({
      ...base,
      model: 'MiniMax-M3',
      effort: 'high',
      providerSettings: NO_BANS,
    }),
    /effort не поддерживается/,
  );
  await assert.rejects(
    () => runMinimaxTurn({
      ...base,
      model: 'MiniMax-M4',
      attachmentPaths: ['/etc/passwd'],
      providerSettings: NO_BANS,
    }),
    { code: 'minimax_attachment_outside_root' },
  );
  assert.equal(spawned, 0);
});

test('занятый файл SQLite не раскрывает путь профиля и останавливает ход до prompt', async (t) => {
  const details = 'current_local_runtime_v2_migration_failed:sqlite:runtime-state:open:EBUSY: '
    + 'chmod C:\\Users\\private-user\\runtime-state.sqlite-shm';
  const f = await fixture(t, {
    sessionError: {
      code: -32603,
      message: 'Internal error',
      data: { details },
    },
  });

  await assert.rejects(runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'запрос',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    deps: depsOf(f),
  }), (error: Record<string, unknown>) => {
    assert.equal(error.code, 'minimax_storage_busy');
    assert.equal(error.retryState, 'pre_prompt');
    assert.match(String(error.message), /SQLite/u);
    assert.doesNotMatch(String(error.message), /private-user/u);

    return true;
  });
  assert.ok(!methodsOf(f.proc).includes('session/prompt'));
});

test('ход 12: чужой агент, отказ входа и потеря сессии получают явные коды до prompt', async (t) => {
  const foreign = await fixture(t, { agentName: 'kimi-code' });
  const locked = await fixture(t, {
    sessionError: { code: -32000, message: 'Authentication required: Run `mcode login`' },
  });
  const other = await fixture(t, { sessionError: { code: -32000, message: 'Plan limit reached' } });
  const lost = await fixture(t, {
    resumeError: { code: -32002, message: 'Resource not found: session-42' },
  });
  const transient = await fixture(t, {
    resumeError: { code: -32000, message: 'Backend unavailable' },
  });
  const turn = (f: Fixture, sessionId?: string) => () => runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'запрос',
    model: 'MiniMax-M4',
    sessionId,
    providerSettings: NO_BANS,
    deps: depsOf(f),
  });
  const withCode = (code: string) => (error: Record<string, unknown>) => {
    assert.equal(error.code, code);
    assert.equal(error.retryState, 'pre_prompt');

    return true;
  };

  await assert.rejects(turn(foreign), { code: 'minimax_acp_protocol_mismatch' });
  await assert.rejects(turn(locked), withCode('auth_required'));
  await assert.rejects(turn(other), (error: Record<string, unknown>) => {
    assert.notEqual(error.code, 'auth_required');

    return true;
  });
  await assert.rejects(turn(lost, 'session-42'), withCode('minimax_session_resume_failed'));
  await assert.rejects(turn(transient, 'session-42'), (error: Record<string, unknown>) => {
    // Временный отказ resume — обычный сбой: совет терять память агент не получает.
    assert.notEqual(error.code, 'minimax_session_resume_failed');
    assert.equal(/Сбросьте память/u.test(String(error.message)), false);

    return true;
  });
});

test('ход 11b: без ответа настройки модель остаётся запрошенной, метаданных нет', async (t) => {
  const f = await fixture(t, { bareConfigReply: true });
  const metadata: unknown[] = [];

  const out = await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'привет',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    onRunMetadata: (info) => {
      metadata.push(info);
    },
    deps: depsOf(f),
  });

  assert.deepEqual(metadata, []);
  assert.equal(out.actualModel, '');
});

test('неизвестный получатель исключает отправку и привязку нового или продолженного чата', async (t) => {
  const modelError = { code: -32602, message: 'Model selection is not advertised' };

  for (const scenario of [
    { openedModel: 'other/MiniMax-M4', modelError },
    { openedModel: '', modelError },
    { openedModel: 'MiniMax-M4', modelError },
    { openedModel: 'minimax_oauth/unknown', modelError },
    { openedModel: 'other/MiniMax-M4', bareConfigReply: true },
    { appliedModel: 'other/MiniMax-M4' },
    { appliedModel: 'minimax_oauth/other/MiniMax-M4' },
  ]) {
    for (const sessionId of [undefined, 'session-1']) {
      const f = await fixture(t, scenario);
      const bound: string[] = [];

      await assert.rejects(runMinimaxTurn({
        config: f.config,
        cwd: f.cwd,
        model: 'MiniMax-M4',
        sessionId,
        message: 'Контрольный текст',
        onSessionCreated: (id) => bound.push(id),
        deps: depsOf(f),
      }), {
        code: 'minimax_provider_unconfirmed',
        retryState: 'pre_prompt',
      });

      assert.deepEqual(bound, []);
      assert.equal(methodsOf(f.proc).includes('session/prompt'), false);
    }
  }
});

test('отказ настройки сохраняет фактическую модель из ответа открытия сессии', async (t) => {
  const f = await fixture(t, { modelError: { code: -32602, message: 'Model unavailable' } });
  const metadata: unknown[] = [];

  const out = await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    model: 'MiniMax-M3',
    providerSettings: NO_BANS,
    onRunMetadata: (info) => metadata.push(info),
    deps: depsOf(f),
  });

  assert.equal(out.actualModel, 'MiniMax-M4');
  assert.deepEqual(metadata, [{ actualModelId: 'MiniMax-M4', modelSource: 'session' }]);
});

test('модель из результата prompt имеет приоритет над настройкой сессии', async (t) => {
  const model = { providerId: 'minimax_oauth', modelId: 'MiniMax-M3' };
  const f = await fixture(t, {
    promptResult: { _meta: { 'minimax-code/turn': { model } } },
  });
  const metadata: unknown[] = [];
  const out = await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    model: 'MiniMax-M4',
    onRunMetadata: (info) => metadata.push(info),
    deps: depsOf(f),
  });

  assert.equal(out.actualModel, 'MiniMax-M3');
  assert.deepEqual(metadata, [
    { actualModelId: 'MiniMax-M4', modelSource: 'session' },
    { actualModelId: 'MiniMax-M3', modelSource: 'response' },
  ]);
});

test('расход вывода берётся из итога prompt отдельно от замеров контекста', async (t) => {
  const f = await fixture(t, {
    promptResult: {
      usage: {
        inputTokens: 100,
        outputTokens: 33,
        totalTokens: 133,
      },
      _meta: { 'minimax-code/turn': { usageIncomplete: true } },
    },
  });
  const progress: unknown[] = [];
  const out = await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    model: 'MiniMax-M4',
    onProgress: (count, info) => progress.push([count, info?.contextTokens, info?.tokensIsEstimate]),
    deps: depsOf(f),
  });

  assert.equal(out.contextTokens, 12_345);
  assert.deepEqual(progress, [[0, 12_345, undefined], [33, 12_345, true]]);
  assert.equal(out.turnTokens, undefined);
});

test('полный итог prompt передаёт измеренную пару счётчиков без дополнительных полей', async (t) => {
  const f = await fixture(t, {
    promptResult: {
      usage: {
        inputTokens: 100,
        outputTokens: 33,
        totalTokens: 133,
      },
      _meta: { 'minimax-code/turn': { usageIncomplete: false } },
    },
  });
  const progress: unknown[] = [];
  const out = await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    model: 'MiniMax-M4',
    onProgress: (count, info) => progress.push([count, info?.tokensIsEstimate]),
    deps: depsOf(f),
  });

  assert.deepEqual(out.turnTokens, { inputTokens: 100, outputTokens: 33 });
  assert.deepEqual(progress.at(-1), [33, false]);
});

test('некорректные данные результата не заменяют модель сессии и счётчик вывода', async (t) => {
  const model = { providerId: 'minimax_oauth', modelId: 42 };
  const f = await fixture(t, {
    promptResult: {
      usage: { outputTokens: -1 },
      _meta: { 'minimax-code/turn': { model } },
    },
  });
  const progress: number[] = [];
  const out = await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    model: 'MiniMax-M4',
    onProgress: (count) => progress.push(count),
    deps: depsOf(f),
  });

  assert.equal(out.actualModel, 'MiniMax-M4');
  assert.equal(progress.at(-1), 0);
});

test('ход 12b: неизвестный reverse-метод ACP отклоняется ошибкой', async (t) => {
  const f = await fixture(t, { unknownReverse: true });

  await runMinimaxTurn({
    config: f.config,
    cwd: f.cwd,
    message: 'запрос',
    model: 'MiniMax-M4',
    providerSettings: NO_BANS,
    deps: depsOf(f),
  });

  const error = f.proc.responses.get(901) as { message?: string } | undefined;

  assert.match(String(error?.message), /не разрешён/);
});
