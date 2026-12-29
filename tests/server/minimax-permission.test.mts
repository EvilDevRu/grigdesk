import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isMinimaxQuestion,
  isMinimaxWorkToolRequest,
  minimaxPermissionPresentation,
  minimaxPolicyDenial,
  minimaxShellCommand,
  minimaxUnparsedCommand,
  selectMinimaxPermissionOutcome,
} from '../../server/src/lib/minimax/permission.ts';
import type {
  MinimaxActionPresentation,
  MinimaxQuestionPresentation,
} from '../../server/src/lib/minimax/permission.ts';

const ONCE = {
  optionId: 'allow-once',
  name: 'Allow once',
  kind: 'allow_once',
};
const ALWAYS = {
  optionId: 'allow-always',
  name: 'Always allow',
  kind: 'allow_always',
};
const DENY = {
  optionId: 'deny',
  name: 'Deny',
  kind: 'reject_once',
};

const EDIT = {
  sessionId: 'session-1',
  options: [ONCE, DENY],
  toolCall: {
    toolCallId: '1:tool',
    title: 'Edit file',
    name: 'edit_file',
    kind: 'edit',
    status: 'pending',
    rawInput: { path: 'server/src/app.ts' },
    content: [
      {
        type: 'diff',
        path: 'server/src/app.ts',
        oldText: 'a\n',
        newText: 'b\n',
      },
      {
        type: 'content',
        content: { type: 'text', text: 'Requesting approval to edit a file' },
      },
    ],
  },
};

const QUESTION = {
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
      name: 'Reply in chat instead',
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
};

test('разрешение: команда, путь и дифф разбираются в читаемые поля всплывашки', () => {
  const bash = minimaxPermissionPresentation({
    sessionId: 'session-1',
    options: [ONCE, DENY],
    toolCall: {
      toolCallId: '2:tool',
      title: 'Bash',
      name: 'Bash',
      kind: 'execute',
      status: 'pending',
      rawInput: { command: 'npm test' },
      content: [{ type: 'content', content: { type: 'text', text: 'run tests' } }],
    },
  }) as MinimaxActionPresentation;
  const edit = minimaxPermissionPresentation(EDIT) as MinimaxActionPresentation;
  // Контекст из уведомления того же toolCallId дополняет запрос без kind и аргументов.
  const bare = minimaxPermissionPresentation(
    {
      options: [ONCE, DENY],
      toolCall: {
        toolCallId: '3:tool',
        title: 'Bash',
      },
    },
    {
      kind: 'execute',
      rawInput: { command: 'ls' },
    },
  ) as MinimaxActionPresentation;

  assert.equal(bash.isQuestion, false);
  assert.equal(bash.acceptsComment, false);
  assert.equal(bash.tool, 'Bash');
  assert.deepEqual(bash.input, {
    kind: 'execute',
    description: 'run tests',
    command: 'npm test',
  });
  assert.equal(edit.input.file_path, 'server/src/app.ts');
  assert.deepEqual(edit.input.diff, {
    old: 'a\n',
    new: 'b\n',
  });
  assert.equal(edit.input.command, undefined);
  assert.deepEqual(bare.input, {
    kind: 'execute',
    description: '',
    command: 'ls',
  });
});

test('правка из rawInput сохраняет пустую сторону и пробелы, явный diff важнее', () => {
  const rawInput = {
    file_path: 'src/hello.ts',
    old_string: '  hello\n',
    new_string: '',
  };
  const edit = minimaxPermissionPresentation({
    toolCall: {
      name: 'edit',
      kind: 'edit',
      rawInput,
    },
  }) as MinimaxActionPresentation;
  const preview = minimaxPermissionPresentation({
    toolCall: { ...EDIT.toolCall, rawInput },
  }) as MinimaxActionPresentation;

  assert.equal(edit.input.file_path, 'src/hello.ts');
  assert.deepEqual(edit.input.diff, { old: '  hello\n', new: '' });
  assert.equal(preview.input.file_path, 'server/src/app.ts');
  assert.deepEqual(preview.input.diff, { old: 'a\n', new: 'b\n' });
});

test('вопрос агента: варианты перечислены, свой текст и мультивыбор не предлагаются', () => {
  assert.equal(isMinimaxQuestion(QUESTION), true);
  assert.equal(isMinimaxQuestion(EDIT), false);

  const question = minimaxPermissionPresentation(QUESTION) as MinimaxQuestionPresentation;
  const first = question.questions[0];

  assert.equal(question.isQuestion, true);
  assert.equal(question.acceptsText, false);
  assert.equal(question.questions.length, 1);
  assert.equal(first?.question, 'Продолжаем?');
  assert.equal(first?.multiSelect, false);
  assert.equal(first?.allowFreeText, false);
  assert.deepEqual(
    first?.options.map((option) => option.label),
    ['Да', 'Нет'],
  );
});

test('ответ всплывашки становится outcome ACP: allow_once и отказ', () => {
  const withAlways = {
    ...EDIT,
    options: [ONCE, ALWAYS, DENY],
  };

  assert.deepEqual(selectMinimaxPermissionOutcome(withAlways, { allow: true }), {
    outcome: {
      outcome: 'selected',
      optionId: 'allow-once',
    },
  });
  assert.deepEqual(
    selectMinimaxPermissionOutcome(withAlways, { allow: true, remember: true }),
    {
      outcome: {
        outcome: 'selected',
        optionId: 'allow-once',
      },
    },
  );
  assert.deepEqual(selectMinimaxPermissionOutcome(EDIT, { allow: false }), {
    outcome: {
      outcome: 'selected',
      optionId: 'deny',
    },
  });
  assert.deepEqual(selectMinimaxPermissionOutcome(EDIT, null), {
    outcome: {
      outcome: 'selected',
      optionId: 'deny',
    },
  });
});

test('ответ на вопрос выбирает именованный вариант, чужой текст — отмену', () => {
  assert.deepEqual(selectMinimaxPermissionOutcome(QUESTION, { selected: ['Нет'] }), {
    outcome: {
      outcome: 'selected',
      optionId: 'questionnaire:q1:no',
    },
  });
  assert.deepEqual(selectMinimaxPermissionOutcome(QUESTION, { selected: ['свой текст'] }), {
    outcome: {
      outcome: 'selected',
      optionId: 'questionnaire:q1:cancel',
    },
  });
});

test('рабочий инструмент узнаётся по имени и префиксу сервера, неизвестное не разрешается', () => {
  const work = new Set(['supervised_ssh', 'grigdesk_browser']);
  // Запрос без вариантов достаточно для распознавания имени: варианты роли не играют.
  const request = (name: string) => ({
    toolCall: {
      toolCallId: 'x',
      name,
      title: name,
    },
  });

  assert.equal(isMinimaxWorkToolRequest(request('supervised_ssh'), work), true);
  assert.equal(
    isMinimaxWorkToolRequest(request('mcp__grigdesk-work__grigdesk_browser'), work),
    true,
  );
  assert.equal(isMinimaxWorkToolRequest(request('grigdesk-work.supervised_ssh'), work), true);
  assert.equal(isMinimaxWorkToolRequest(request('Bash'), work), false);
  assert.equal(isMinimaxWorkToolRequest(request('mcp__grigdesk-work__unknown_tool'), work), false);
  assert.equal(isMinimaxWorkToolRequest(request('supervised_ssh'), new Set()), false);
  // Заголовок пишет модель: без префикса сервера он рабочий инструмент не называет.
  assert.equal(
    isMinimaxWorkToolRequest({
      toolCall: {
        toolCallId: 'x',
        name: 'Bash',
        title: 'supervised_ssh',
      },
    }, work),
    false,
  );
  // Имя инструмента есть и рабочим инструментом не является: заголовок с префиксом
  // сервера (его пишет модель) инструментом не делает.
  assert.equal(
    isMinimaxWorkToolRequest({
      toolCall: {
        toolCallId: 'x',
        name: 'Bash',
        title: 'mcp__grigdesk-work__supervised_ssh',
      },
    }, work),
    false,
  );
  // Имени нет вовсе — заголовок инструментом не считается: вызов уйдёт человеку.
  assert.equal(
    isMinimaxWorkToolRequest({
      toolCall: {
        toolCallId: 'x',
        title: 'mcp__grigdesk-work__supervised_ssh',
      },
    }, work),
    false,
  );
});

test('готовый outcome ядра проходит насквозь без перевода в вариант агента', () => {
  assert.deepEqual(
    selectMinimaxPermissionOutcome(EDIT, { outcome: { outcome: 'cancelled' } }),
    { outcome: { outcome: 'cancelled' } },
  );
});

test('глобальный вариант никогда не заменяет одноразовое разрешение', () => {
  const asked = {
    ...EDIT,
    options: [ONCE, ALWAYS, DENY],
  };
  const presentation = minimaxPermissionPresentation(asked) as MinimaxActionPresentation;

  assert.equal(presentation.canRemember, false);
  assert.deepEqual(
    selectMinimaxPermissionOutcome(asked, { allow: true, remember: true }),
    { outcome: { outcome: 'selected', optionId: 'allow-once' } },
  );
  // Без одноразового варианта запрос отменяется.
  const alwaysOnly = {
    ...asked,
    options: [ALWAYS, DENY],
  };

  assert.deepEqual(
    selectMinimaxPermissionOutcome(alwaysOnly, { allow: true }),
    { outcome: { outcome: 'cancelled' } },
  );
});

test('политика читает контекст вызова и закрывает неразобранную команду', () => {
  const policy = {
    blockDirectSsh: true,
    blockDirectDb: true,
  };
  // Запрос «только заголовок»: команда уже пришла уведомлением того же вызова.
  const headerOnly = {
    toolCall: {
      toolCallId: 'x',
      title: 'Bash',
    },
  };
  const context = {
    kind: 'execute',
    name: 'bash',
    rawInput: { command: 'ssh user@example.com' },
  };

  assert.equal(minimaxPolicyDenial(headerOnly, policy), null);
  assert.equal(minimaxPolicyDenial(headerOnly, policy, context), 'ssh');
  assert.equal(
    minimaxUnparsedCommand(
      {
        toolCall: {
          toolCallId: 'y',
          name: 'bash',
          kind: 'execute',
          rawInput: {},
        },
      },
      policy,
    ),
    true,
  );
  assert.equal(
    minimaxUnparsedCommand(
      {
        toolCall: {
          toolCallId: 'y',
          name: 'edit_file',
          kind: 'edit',
          rawInput: {},
        },
      },
      policy,
    ),
    false,
  );
  assert.equal(
    minimaxUnparsedCommand(
      {
        toolCall: {
          toolCallId: 'y',
          name: 'bash',
          kind: 'execute',
          rawInput: {},
        },
      },
      { blockDirectSsh: false },
    ),
    false,
  );
});

test('политика команды: прямой SSH и удалённый клиент БД закрываются, остальное идёт дальше', () => {
  const policy = {
    blockDirectSsh: true,
    blockDirectDb: true,
  };
  // Запрос инструменты оболочки: kind и команду выставляет сам сервер mcode.
  const request = (command: string, kind = 'execute') => ({
    toolCall: {
      toolCallId: 'x',
      name: 'Bash',
      kind,
      rawInput: { command },
    },
  });

  assert.equal(minimaxPolicyDenial(request('ssh user@example.com'), policy), 'ssh');
  assert.equal(minimaxPolicyDenial(request('mysql -h db.example.com'), policy), 'db');
  assert.equal(minimaxPolicyDenial(request('mysql -u root'), policy), null);
  assert.equal(minimaxPolicyDenial(request('npm test'), policy), null);
  assert.equal(minimaxPolicyDenial(request('ssh user@example.com', 'read'), policy), null);
  assert.equal(
    minimaxShellCommand({
      toolCall: {
        name: 'edit_file',
        kind: 'edit',
        rawInput: { command: 'ssh x' },
      },
    }),
    '',
  );
  assert.equal(
    minimaxShellCommand({
      toolCall: {
        name: 'bash',
        rawInput: { cmd: 'ls' },
      },
    }),
    'ls',
  );
});
