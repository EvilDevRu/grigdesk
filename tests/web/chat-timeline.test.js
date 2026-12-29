import assert from 'node:assert/strict';
import test from 'node:test';
import { decodeChatWindow } from '../../web/src/shared/chatContracts.ts';
import { chatTimeline, createChatTimelineProjector, groupChatTimeline }
  from '../../web/src/views/chat/chatTimeline.ts';

const RUN = 'run-timeline';
const parent = {
  role: 'user',
  turnId: 'turn-timeline',
  text: 'Задача',
};
const reply = {
  role: 'assistant',
  kind: 'assistant-block',
  runId: RUN,
  assistantMessageId: 'answer-first',
  sequence: 1,
  text: 'Проверяю файл',
  complete: true,
};
const clarification = {
  role: 'user',
  kind: 'in-turn',
  runId: RUN,
  sequence: 2,
  messageId: 'question-one',
  text: 'А тесты?',
  receipt: { acceptedAt: 40 },
};
const answer = {
  ...reply,
  assistantMessageId: 'answer-second',
  sequence: 3,
  text: 'Запускаю тесты',
};
const steps = [
  {
    k: 'start',
    at: 10,
    model: 'test-model',
  },
  {
    k: 'tool',
    id: 'read-file',
    at: 20,
    title: 'Чтение файла',
  },
  {
    k: 'text',
    id: reply.assistantMessageId,
    at: 30,
    text: reply.text,
  },
  {
    k: 'think',
    at: 50,
    text: 'Проверка тестов',
  },
  {
    k: 'text',
    id: answer.assistantMessageId,
    at: 60,
    text: answer.text,
  },
  {
    k: 'tool',
    id: 'tests',
    at: 70,
    title: 'Тесты',
  },
];
const run = {
  runId: RUN,
  parentTurnId: parent.turnId,
  active: true,
  entries: [],
};

function labels(rows) {
  return rows.flatMap((row) => [
    ...row.steps.map((step) => step.title || step.text || step.k),
    ...(row.message.text ? [row.message.text] : []),
    ...(row.thinking ? ['Работает'] : []),
  ]);
}

test('копии из сохранённой истории дают одну строку на id, в том числе после обновления кэша', () => {
  const projector = createChatTimelineProjector();
  const newer = {
    ...clarification,
    receipt: { acceptedAt: 40, state: 'forwarded', revision: 2 },
  };
  const separate = { ...newer, messageId: 'question-two', sequence: 4 };
  const final = { ...answer, finalAssistantMessageId: answer.assistantMessageId, steps };
  const messages = [parent, clarification, answer, newer, separate, final];

  for (let pass = 0; pass < 2; pass += 1) {
    const rows = projector.project(messages, [], false, null);
    const questions = rows.filter((row) => row.message.kind === 'in-turn');
    const replies = rows.filter((row) => row.message.assistantMessageId === answer.assistantMessageId);

    assert.deepEqual(questions.map((row) => row.message.messageId), ['question-one', 'question-two']);
    assert.equal(questions[0].message.receipt.state, 'forwarded');
    assert.equal(replies.length, 1);
    assert.equal(replies[0].message.finalAssistantMessageId, answer.assistantMessageId);
    assert.equal(replies[0].index, 5);
    assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
  }
});

test('старт, действия и реплики образуют одну хронологию активного хода', () => {
  const messages = [parent, reply, clarification, answer];
  const snapshot = JSON.stringify({
    messages,
    steps,
    run,
  });
  const rows = chatTimeline(messages, steps, true, run);

  assert.deepEqual(labels(rows), [
    'Задача', 'start', 'Чтение файла', 'Проверяю файл', 'А тесты?',
    'Проверка тестов', 'Запускаю тесты', 'Тесты', 'Работает',
  ]);
  assert.equal(rows.filter((row) => row.heading).length, 1);
  assert.equal(JSON.stringify({
    messages,
    steps,
    run,
  }), snapshot);
});

test('обновление счётчика вытесненных шагов не переносит уточнение выше старых действий', () => {
  const cutoff = 400;
  const hidden = { k: 'note', truncated: true, at: cutoff, text: 'Ранние шаги скрыты' };
  const retained = Array.from({ length: cutoff - 1 }, (_, index) => ({
    k: 'tool', id: `old-${index}`, at: index + 1, title: `Старое действие ${index + 1}`,
  }));
  const chatMessage = { ...clarification, receipt: { acceptedAt: cutoff + 1 } };
  const messages = [parent, chatMessage];
  const latest = { k: 'tool', id: 'new', at: cutoff + 2, title: 'Новое действие' };
  const before = chatTimeline(messages, [hidden, ...retained], true, run);
  const buffered = [{ ...hidden, at: latest.at }, ...retained.slice(1), latest];
  const after = chatTimeline(messages, buffered, true, run);
  const saved = chatTimeline([...messages, {
    role: 'assistant', runId: RUN, text: 'Итог', steps: buffered,
  }], [], false, null);

  assert.deepEqual(labels(before).slice(-3), [retained.at(-1).title, chatMessage.text, 'Работает']);
  assert.equal(labels(after)[1], hidden.text);
  assert.deepEqual(labels(after).slice(-4), [retained.at(-1).title, chatMessage.text, latest.title, 'Работает']);
  assert.deepEqual(labels(saved).slice(-4), [retained.at(-1).title, chatMessage.text, latest.title, 'Итог']);
});

test('сохранённый ход сохраняет порядок и полный итог вне компактных реплик', () => {
  const final = {
    ...answer,
    assistantMessageId: 'answer-final',
    finalAssistantMessageId: 'answer-final',
    sequence: 4,
    text: 'Готово',
    steps,
    model: 'test-model',
  };
  const rows = chatTimeline([parent, reply, clarification, answer, final], [], false, null);

  assert.deepEqual(labels(rows), [
    'Задача', 'start', 'Чтение файла', 'Проверяю файл', 'А тесты?',
    'Проверка тестов', 'Запускаю тесты', 'Тесты', 'Готово',
  ]);
  assert.equal(rows.find((row) => row.message.text === 'Готово').compact, false);
  assert.equal(rows.find((row) => row.steps[0]?.k === 'start').live, true);
  assert.equal(rows.find((row) => row.steps[0]?.k === 'tool').live, false);
  assert.equal(rows.filter((row) => row.heading).length, 1);
});

test('дописанный черновик остаётся на прежнем месте и с тем же ключом', () => {
  const draft = {
    ...answer,
    startedAt: 60,
    complete: false,
  };
  const active = { ...run, entries: [draft] };
  const before = chatTimeline([parent, reply, clarification], steps, true, active);
  const after = chatTimeline([parent, reply, clarification, answer], steps, true, {
    ...active, entries: [{ ...draft, complete: true }],
  });

  assert.deepEqual(labels(before), labels(after));
  assert.deepEqual(before.map((row) => row.key), after.map((row) => row.key));
  assert.equal(after.filter((row) => row.message.text === answer.text).length, 1);
});

test('обновление инструмента и результат через реплику остаются при первом вызове', () => {
  const later = [
    ...steps,
    {
      k: 'tool',
      id: 'read-file',
      at: 80,
      title: 'Обновлённое чтение',
    },
    {
      k: 'res',
      id: 'read-file',
      at: 90,
      text: 'Прочитано',
    },
  ];
  const rows = chatTimeline([parent, reply, clarification, answer], later, true, run);
  const readRow = rows.find((row) => row.steps.some((step) => step.id === 'read-file'));

  assert.deepEqual(readRow.steps.map((step) => step.k), ['tool', 'tool', 'res']);
  assert.equal(rows.filter((row) => row.steps.some((step) => step.id === 'read-file')).length, 1);
});

test('блоки без времён из старой истории не поднимаются перед стартом', () => {
  const final = {
    role: 'assistant',
    runId: RUN,
    text: 'Готово',
    steps,
  };
  const missing = { ...reply, assistantMessageId: 'old-missing' };
  const rows = chatTimeline([parent, missing, answer, final], [], false, null);

  const text = labels(rows);

  assert.ok(text.indexOf('start') < text.indexOf(missing.text));
  assert.ok(text.indexOf(missing.text) < text.indexOf(answer.text));
  assert.equal(text.at(-1), 'Готово');
});

test('чужой ход с тем же id ответа и сообщение очереди не поглощаются текущим', () => {
  const earlier = {
    ...reply,
    runId: 'older-run',
    text: 'Прежний ответ',
  };
  const queued = {
    role: 'user',
    turnId: 'next-turn',
    queued: true,
    text: 'Следующая задача',
  };
  const rows = chatTimeline([earlier, parent, reply, queued], steps, true, run);

  assert.equal(labels(rows)[0], 'Прежний ответ');
  assert.equal(labels(rows).at(-1), 'Следующая задача');
  assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);
});

test('пустой живой ход встаёт после своего запроса, обычная история не меняется', () => {
  const older = {
    role: 'assistant',
    text: 'Раньше',
    steps: [{ k: 'start', at: 1 }],
  };
  const queued = {
    role: 'user',
    text: 'Следом',
    queued: true,
  };
  const rows = chatTimeline([older, parent, queued], steps.slice(0, 1), true, run);

  assert.deepEqual(labels(rows), ['start', 'Раньше', 'Задача', 'start', 'Работает', 'Следом']);
  assert.equal(rows[0].index, 0);
});

test('заметки подготовки остаются перед живым ходом и не уходят под его индикатор', () => {
  const note = { role: 'note', text: 'Новая сессия: профиль исполнителя изменился' };
  const nextNote = { role: 'note', text: 'Рабочая папка подготовлена' };
  const queued = {
    role: 'user',
    text: 'Следующая задача',
    queued: true,
  };
  const messages = [parent, note, nextNote, queued];
  const snapshot = JSON.stringify(messages);
  const projector = createChatTimelineProjector();

  for (const liveSteps of [[], steps.slice(0, 2)]) {
    const expected = [
      parent.text, note.text, nextNote.text,
      ...liveSteps.map((step) => step.title || step.k),
      'Работает', queued.text,
    ];

    assert.deepEqual(labels(chatTimeline(messages, liveSteps, true, run)), expected);
    assert.deepEqual(labels(projector.project(messages, liveSteps, true, run)), expected);
  }

  assert.equal(JSON.stringify(messages), snapshot);
});

test('заметка новой сессии сохраняет место до первой реплики, после неё и в истории', () => {
  const note = { role: 'note', text: 'Новая сессия: профиль исполнителя изменился' };
  const queued = {
    role: 'user',
    text: 'Следующая задача',
    queued: true,
  };
  const final = {
    ...answer,
    text: 'Готово',
    steps,
    finalAssistantMessageId: 'answer-final',
  };
  const projector = createChatTimelineProjector();
  const phases = [
    [[parent, note, queued], true],
    [[parent, note, reply, queued], true],
    [[parent, note, reply, final, queued], false],
  ];
  let noteKey;

  for (const [messages, sending] of phases) {
    const projected = projector.project(messages, steps, sending, run);

    for (const rows of [chatTimeline(messages, steps, sending, run), projected]) {
      const text = labels(rows);
      const noteRow = rows.find((row) => row.message === note);

      assert.deepEqual(text.slice(0, 3), [parent.text, note.text, 'start']);
      assert.equal(text.at(-1), queued.text);
      assert.equal(rows.filter((row) => row.message === note).length, 1);
      assert.equal(noteRow.index, 1);
      noteKey ??= noteRow.key;
      assert.equal(noteRow.key, noteKey);
    }
  }
});

test('индикатор остаётся в конце текущего запуска до первого шага и после реплики', () => {
  const empty = chatTimeline([parent], [], true, run);

  assert.equal(empty.length, 2);
  assert.equal(empty[1].heading, true);
  assert.equal(empty[1].current, true);
  assert.equal(empty[1].thinking, true);

  const started = chatTimeline([parent, reply], [], true, run);

  assert.equal(started.at(-2).message.text, reply.text);
  assert.equal(started.at(-1).thinking, true);
  assert.equal(started.filter((row) => row.thinking).length, 1);
});

test('линия объединяет ход с уточнениями, но не захватывает очередь и соседний запуск', () => {
  const older = {
    role: 'assistant',
    runId: 'previous-run',
    model: 'previous-model',
    text: 'Старый итог',
  };
  const final = {
    role: 'assistant',
    runId: RUN,
    model: 'test-model',
    text: 'Новый итог',
    steps,
  };
  const queued = {
    role: 'user',
    turnId: 'next-turn',
    text: 'Следующий запрос',
    queued: true,
  };
  const groups = groupChatTimeline(chatTimeline(
    [older, parent, reply, clarification, answer, final, queued], [], false, null,
  ));
  const turns = groups.filter((group) => group.turn);

  assert.equal(turns.length, 2);
  assert.deepEqual(turns.map((group) => group.agent.model), ['previous-model', 'test-model']);
  assert.deepEqual(labels(turns[1].rows), [
    'start', 'Чтение файла', 'Проверяю файл', 'А тесты?', 'Проверка тестов',
    'Запускаю тесты', 'Тесты', 'Новый итог',
  ]);
  assert.equal(groups.at(-1).turn, false);
  assert.equal(groups.at(-1).rows[0].message.text, queued.text);
});

test('активный шаг переиспользует исторические участки, а индексы и объекты обновляются', () => {
  const projector = createChatTimelineProjector();
  const final = {
    ...answer,
    steps,
    model: 'old-model',
    actualModel: 'old-actual',
    effort: 'low'
  };
  const history = [parent, reply, clarification, final];
  const active = { ...run, runId: 'new-run' };
  const before = projector.project(history, [], true, active);
  const replacement = {
    ...final,
    attachments: [{
    file: 'new-file'
  }],
    cost: 0.2
  };
  const after = projector.project([{ role: 'user', text: 'Вставка' },
    parent, reply, clarification, replacement], [{ k: 'think', text: 'Новый шаг' }], true, active);
  const oldSections = before.filter((row) => row.turnKey === RUN && row.steps.length);
  const newSections = after.filter((row) => row.turnKey === RUN && row.steps.length);

  assert.ok(oldSections.length > 0);
  assert.equal(oldSections.every((row, index) => row.steps === newSections[index].steps), true);
  assert.equal(after.find((row) => row.message === replacement).index, 4);
  assert.equal(after.find((row) => row.message === replacement).message.cost, 0.2);
  assert.equal(after.find((row) => row.message === clarification).index, 3);
});

test('снимок скаляров ловит правку receipt и финала на месте, новый массив и длину steps', () => {
  const projector = createChatTimelineProjector();
  const middle = { ...clarification, receipt: { acceptedAt: 40 } };
  const final = {
    ...answer,
    steps: [...steps],
    model: 'old',
    effort: 'low'
  };
  const history = [parent, reply, middle, final];
  const project = () => projector.project(history, [], false, null);
  let before = project();

  project();
  project();
  middle.receipt.acceptedAt = 65;

  const moved = project();

  assert.notEqual(labels(before).join('|'), labels(moved).join('|'));
  before = moved;
  final.actualModel = 'actual';
  final.effort = 'high';

  const metadata = project();

  assert.equal(metadata.find((row) => row.steps.length).message.actualModel, 'actual');
  assert.equal(metadata.find((row) => row.steps.length).message.effort, 'high');

  const oldSteps = before.find((row) => row.steps.length).steps;
  const metadataSteps = metadata.find((row) => row.steps.length).steps;

  assert.equal(oldSteps === metadataSteps, false);
  final.steps = [...final.steps];

  const replaced = project();

  const replacedSteps = replaced.find((row) => row.steps.length).steps;

  assert.equal(metadataSteps === replacedSteps, false);
  final.steps.push({ k: 'note', text: 'Дополнение' });
  assert.ok(labels(project()).includes('Дополнение'));
  projector.clear();
  assert.deepEqual(labels(project()), labels(chatTimeline(history, [], false, null)));
});

test('попадания в кэш не теряют реактивную подписку на вложенный receipt', async () => {
  const { computed, reactive } = await import('../../web/node_modules/vue/index.mjs');
  const middle = reactive({ ...clarification, receipt: { acceptedAt: 40 } });
  const history = reactive([parent, reply, middle, { ...answer, steps }]);
  const activeSteps = reactive([]);
  const projector = createChatTimelineProjector();
  const timeline = computed(() => projector.project(history, activeSteps, true, {
    ...run, runId: 'current-other',
  }));

  void timeline.value;

  for (let index = 0; index < 3; index += 1) {
    activeSteps.push({ k: 'note', text: 'Живой шаг' });
    void timeline.value;
  }

  const before = labels(timeline.value).join('|');

  middle.receipt.acceptedAt = 65;
  assert.notEqual(labels(timeline.value).join('|'), before);
});
test('неактивный прошлый запуск не тянет живую ленту к своей реплике', () => {
  const old = { role: 'assistant', text: 'Итог прошлого хода' };
  const rows = chatTimeline([parent, old], steps.slice(0, 1), true, { ...run, active: false });

  assert.deepEqual(labels(rows), ['Задача', 'Итог прошлого хода', 'start', 'Работает']);
});

test('фоновый запуск: живые шаги и итог B — одна группа в конце, A не якорь', () => {
  const finalA = {
    role: 'assistant',
    runId: RUN,
    text: 'Итог A',
    steps: [],
  };
  const live = [{ k: 'start', at: 100 }, {
    k: 'tool',
    id: 'bg-tool',
    at: 110,
    title: 'Фон',
  }];
  const finalB = {
    role: 'assistant',
    runId: 'run-bg',
    text: 'Итог B',
    steps: live,
  };
  const inactiveA = { ...run, active: false };
  const projector = createChatTimelineProjector();
  const phases = [
    ['до pending', [parent, finalA], true, 'run-bg'],
    ['pending до конца хода', [parent, finalA, finalB], true, 'run-bg'],
    ['после конца хода', [parent, finalA, finalB], false, ''],
  ];

  for (const [name, messages, sending, activeRunId] of phases) {
    const pure = chatTimeline(messages, live, sending, inactiveA, activeRunId);
    const cached = projector.project(messages, live, sending, inactiveA, activeRunId);

    for (const rows of [pure, cached]) {
      const text = labels(rows);

      assert.equal(text.filter((label) => label === 'Фон').length, 1, name);
      assert.equal(rows.filter((row) => row.thinking).length, sending ? 1 : 0, name);
      assert.ok(text.indexOf('Итог A') < text.indexOf('Фон'), name);

      if (sending) {
        assert.equal(rows.find((row) => row.thinking).turnKey, 'run-bg', name);
      }
    }

    assert.deepEqual(labels(cached), labels(pure), name);
  }
});

test('завершающийся управляемый запуск остаётся у своей реплики, хотя канал уже неактивен', () => {
  const queued = {
    role: 'user',
    turnId: 'next',
    text: 'Следом',
    queued: true,
  };
  const rows = chatTimeline([parent, queued], steps.slice(0, 1), true, { ...run, active: false }, RUN);

  assert.deepEqual(labels(rows), ['Задача', 'start', 'Работает', 'Следом']);
});

test('устаревший черновик store не перекрывает законченный блок истории', () => {
  const stale = {
    chatKey: 'chat-timeline',
    runId: RUN,
    assistantMessageId: reply.assistantMessageId,
    sequence: 1,
    revision: 1,
    text: 'Проверяю фа',
    complete: false,
    abandoned: true,
    startedAt: 1,
  };
  // Законченный блок в истории: серверная строка без complete (inTurnHistory.runMessages)
  // и строка, которую перенесло окно (materializeInTurnMessages), с complete: true.
  const server = {
    role: 'assistant',
    kind: 'assistant-block',
    runId: RUN,
    assistantMessageId: reply.assistantMessageId,
    sequence: 1,
    revision: 2,
    text: reply.text,
    serverCanonical: true,
  };

  for (const history of [server, { ...server, complete: true }]) {
    const rows = chatTimeline([parent, history], [], false, {
      ...run,
      active: false,
      entries: [stale],
    });
    const row = rows.find((item) => item.message.assistantMessageId === reply.assistantMessageId);

    assert.equal(row.message.text, reply.text);
    assert.notEqual(row.message.complete, false, 'черновик store не открывает законченный блок');
    assert.notEqual(row.message.abandoned, true, 'отметка store не обрывает законченный блок');
  }
});

test('дети и внуки остаются в участке запуска выше ответа и уточнения во всех режимах', () => {
    const launch = {
        k: 'tool',
        id: 'agent',
        name: 'Agent',
        title: 'Подзадача',
        at: 20
    };
    const child = {
        k: 'tool',
        id: 'child',
        parent: 'agent',
        title: 'Действие субагента',
        at: 50
    };
    const later = [
        steps[0], launch,
        {
            k: 'tool',
            id: 'main',
            title: 'Команда главного',
            at: 25
        },
        steps[2], child,
        {
            k: 'tool',
            id: 'grandchild',
            parent: 'child',
            title: 'Внук',
            at: 55
        },
        {
            k: 'res',
            id: 'grandchild',
            ok: true,
            text: 'Результат',
            at: 60
        },
        {
            k: 'tool',
            id: 'child',
            parent: 'agent',
            title: 'Обновлённое действие',
            at: 65
        },
        {
            k: 'tool',
            id: 'second',
            parent: 'agent',
            title: 'Второй ребёнок',
            at: 70
        },
    ];
    const final = {
        role: 'assistant',
        runId: RUN,
        text: 'Готово',
        steps: later,
        sequence: 3
    };
    const messages = [parent, reply, clarification];
    const snapshot = JSON.stringify({
        messages,
        later
    });
    const projector = createChatTimelineProjector();
    const active = projector.project(messages, later.slice(0, 5), true, run);
    const extended = projector.project(messages, later, true, run);
    const savedMessages = [...messages, final];
    const saved = projector.project(savedMessages, [], false, null);
    const restored = createChatTimelineProjector().project(
        JSON.parse(JSON.stringify(savedMessages)), [], false, null,
    );

    for (const rows of [active, extended, saved, restored]) {
        const section = rows.find((row) => row.steps.some((step) => step.id === launch.id));
        const replyIndex = rows.findIndex((row) => row.message.text === reply.text);
        const clarificationIndex = rows.findIndex((row) => row.message.text === clarification.text);

        assert.ok(rows.indexOf(section) < replyIndex);
        assert.ok(replyIndex < clarificationIndex);
        assert.ok(section.steps.some((step) => step === child || step.id === child.id));
        assert.equal(rows.filter((row) => row.steps.some((step) => step.parent === launch.id)).length, 1);
        assert.equal(section.key, active.find((row) => row.steps.includes(launch)).key);
    }

    const owner = extended.find((row) => row.steps.includes(launch));

    assert.deepEqual(
        owner.steps.filter((step) => step.id === 'grandchild').map((step) => step.k),
        ['tool', 'res'],
    );
    assert.equal(JSON.stringify({
        messages,
        later
    }), snapshot);
});

test('размышление сохраняет исходное время при переносе, а сироты не пересекают реплики и запуски', () => {
    const later = [
        {
            k: 'tool',
            id: 'agent',
            title: 'Запуск',
            at: 1000
        },
        {
            k: 'text',
            id: reply.assistantMessageId,
            text: reply.text,
            at: 2000
        },
        {
            k: 'tool',
            id: 'main',
            title: 'перед размышлением',
            at: 8000
        },
        {
            k: 'think',
            parent: 'agent',
            text: 'детское размышление',
            at: 10000
        },
        {
            k: 'tool',
            id: 'orphan',
            parent: 'missing',
            title: 'Сирота',
            at: 11000
        },
    ];
    const rows = chatTimeline([parent, reply], later, true, run);
    const thought = rows.flatMap((row) => row.steps).find((step) => step.k === 'think');

    assert.equal(thought.secs, 2);
    assert.deepEqual(rows.find((row) => row.steps.some((step) => step.id === 'main'))
        .steps.map((step) => step.id), ['main', 'orphan']);
    assert.ok(rows.findIndex((row) => row.steps.includes(thought))
        < rows.findIndex((row) => row.message.text === reply.text));
    assert.equal(Object.hasOwn(later[3], 'secs'), false);

    const firstInSection = chatTimeline([parent, reply], [later[0], later[1], later[3]], true, run);
    const firstThought = firstInSection.flatMap((row) => row.steps).find((step) => step.k === 'think');

    assert.equal(firstThought.secs, 0, 'перенос не добавляет время от нового соседа');

    const older = {
        role: 'assistant',
        runId: 'older',
        text: 'Раньше',
        steps: [later[0]]
    };
    const isolated = chatTimeline([older, parent, reply], [later[1], later[3]], true, run);
    const orphanThought = isolated.find((row) => row.steps.some((step) => step.k === 'think'));

    assert.equal(orphanThought.turnKey, RUN);
    assert.ok(isolated.indexOf(orphanThought) > isolated.findIndex((row) => row.message.text === reply.text));
});

test('история, прокрутка к началу хода и живой хвост сохраняют порядок накопительных шагов', () => {
  const block = {
    ...reply,
    serverCanonical: true,
    steps: structuredClone(steps.slice(0, 2)),
  };
  const last = [steps[0], steps[1], steps[3]];
  const final = {
    ...answer,
    kind: undefined,
    finalAssistantMessageId: answer.assistantMessageId,
    steps: structuredClone(last),
  };
  const projector = createChatTimelineProjector();
  const expected = [
    parent.text, 'start', 'Чтение файла', reply.text, clarification.text, 'Проверка тестов',
  ];

  assert.deepEqual(labels(projector.project([final], [], false, null)),
    ['start', 'Чтение файла', 'Проверка тестов', answer.text]);

  const older = [parent, block, clarification];

  assert.deepEqual(labels(projector.project([...older, final], [], false, null)), [...expected, answer.text]);
  assert.deepEqual(labels(projector.project(older, last, true, run)), [...expected, 'Работает']);
});

test('граница снимка учитывает число вытесненных шагов и точное пересечение', () => {
  const early = {
    k: 'think',
    text: 'Раньше',
    at: 20,
  };
  const late = {
    k: 'think',
    text: 'Позже',
    at: 60,
  };
  const marker = {
    k: 'note',
    truncated: true,
    dropped: 3,
    text: 'Скрыто три',
    at: 200,
  };
  const block = {
    ...reply,
    serverCanonical: true,
    steps: [{ ...marker, dropped: 2 }, { k: 'think', at: 10 }, early],
  };
  const final = {
    ...answer,
    kind: undefined,
    steps: [marker, { ...early }, late],
  };

  assert.deepEqual(labels(chatTimeline([block, clarification, final], [], false, null)),
    [marker.text, early.text, reply.text, clarification.text, late.text, answer.text]);

  const mismatched = {
    ...block,
    steps: [{ k: 'note', text: 'Иное' }],
    startedAt: 30,
  };

  assert.deepEqual(labels(chatTimeline([mismatched, final], [], false, null)),
    [marker.text, early.text, reply.text, late.text, answer.text]);
});

test('полностью вытесненный снимок заканчивается сразу за меткой нового окна', () => {
  const block = {
    ...reply,
    serverCanonical: true,
    steps: steps.slice(0, 2),
  };
  const last = [
    {
      k: 'note',
      truncated: true,
      dropped: 2,
      text: 'Скрыто два',
    },
    {
      k: 'think',
      at: 41,
      text: 'Новый шаг',
    },
  ];
  const expected = ['Скрыто два', reply.text, 'Новый шаг'];

  assert.deepEqual(labels(chatTimeline([block], last, true, run)), [...expected, 'Работает']);
  assert.deepEqual(labels(chatTimeline([block, {
    ...answer,
    kind: undefined,
    steps: structuredClone(last),
  }], [], false, null)), [...expected, answer.text]);
});

test('порядок полей события не меняет позицию блока, вложенные пути различаются', () => {
  const event = {
    k: 'tool',
    title: 'Проверка',
    files: ['src/demo.ts'],
    at: 11,
  };
  const block = {
    ...reply,
    serverCanonical: true,
    steps: [{
      k: 'tool',
      at: 11,
      files: [...event.files],
      title: event.title,
    }],
  };
  const last = [event, {
    k: 'think',
    at: 22,
    text: 'После',
  }];
  const final = {
    ...answer,
    kind: undefined,
    steps: last,
  };

  assert.deepEqual(labels(chatTimeline([block, final], [], false, null)),
    [event.title, reply.text, 'После', final.text]);

  block.steps[0].files[0] = 'src/incompatible.ts';

  assert.deepEqual(labels(chatTimeline([block, final], [], false, null)),
    [event.title, 'После', reply.text, final.text]);
});

test('после импорта место уточнения задаёт только совпавшая квитанция одного окна', () => {
  const saved = {
    ...clarification,
    receipt: undefined,
    sentAt: 101,
    serverCanonical: true,
  };
  const messages = [parent, reply, saved, {
    ...answer,
    finalAssistantMessageId: 'done',
    steps,
  }];
  const hash = 'a'.repeat(64);
  const row = {
    runId: RUN,
    messageId: saved.messageId,
    index: 2,
    sequence: 2,
    state: 'forwarded',
    revision: 3,
    acceptedAt: 40,
  };
  const window = {
    offset: 0,
    end: messages.length,
    total: messages.length,
    baseEnd: messages.length,
    hasOlder: false,
    before: null,
    historyEpoch: 0,
    baseHash: hash,
    prefixHash: hash,
  };

  for (const mismatch of [{ index: 1 }, { sequence: 5 }, { messageId: 'other' },
    { runId: 'another' }, { state: 'other' }, { acceptedAt: -1 }]) {
    decodeChatWindow({ ...window, receipts: [{ ...row, ...mismatch }] }, messages);
    assert.equal(messages.some((item) => item.receipt), false);
  }

  const decoded = decodeChatWindow({ ...window, receipts: [row] }, messages);
  const projector = createChatTimelineProjector();
  const timeline = labels(projector.project(messages, [], false, null));

  assert.deepEqual(decoded, window);
  assert.deepEqual(messages[2].receipt, {
    state: 'forwarded',
    revision: 3,
    acceptedAt: 40,
  });
  assert.ok(timeline.indexOf('Проверяю файл') < timeline.indexOf('А тесты?'));
  assert.ok(timeline.indexOf('А тесты?') < timeline.indexOf('Проверка тестов'));
  assert.equal(messages[2].sentAt, 101);
});
