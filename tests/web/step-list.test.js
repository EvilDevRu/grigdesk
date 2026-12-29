process.env.NODE_ENV = 'test';

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { readFile } from 'node:fs/promises';

import { STEP_IMAGE_TEXT } from '../../shared/chat/chatSteps.ts';
import { deepSeekToolResultStep, deepSeekToolStep } from '../../server/src/lib/deepseek/steps.ts';
import { compileVue, webFile } from './helpers/compile-vue.js';
import { createUiBrowser } from './helpers/ui-components.js';

const STEP_LIST_PATH = webFile('src/views/chat/StepList.vue');
const ACTION_STYLES_PATH = webFile('src/styles/components/actions.css');

let browser;
let StepList;
let mount;

before(async () => {
  browser = await createUiBrowser();
  StepList = await compileVue(STEP_LIST_PATH, {
    stubs: {
      '../../ui': `
        export * from './src/ui.ts';
        import { setUiLocale } from './src/ui.ts';
        globalThis.__stepListSetLocale = setUiLocale;
      `,
    },
  });
  ({ mount } = await import('../../web/node_modules/@vue/test-utils/dist/vue-test-utils.esm-bundler.mjs'));
});

after(async () => {
  delete globalThis.__stepListSetLocale;
  await browser.close();
});

/**
 * Все сценарии живут в одном документе, который запоминает Vue runtime.
 * Каждый mount прикреплён к DOM и обязательно размонтируется по завершении теста.
 */
async function mountStepList(t, steps, props = {}) {
  const wrapper = mount(StepList, {
    props: {
      live: true,
      steps,
      ...props,
    },
    attachTo: browser.document.querySelector('#mount'),
  });

  t.after(() => wrapper.unmount());

  return wrapper;
}

test('StepList раскрывает Bash-команду целиком, не ограничиваясь заголовком', async (t) => {
  const command = 'node --test very-long-test-name.js && printf "виден конец команды"';
  const wrapper = await mountStepList(t, [{
    k: 'tool',
    name: 'Bash',
    title: 'node --test very-long-test-name.js…',
    command,
  }]);

  assert.equal(wrapper.find('.body.command').exists(), false);
  assert.equal(wrapper.find('.ttl').attributes('title'), undefined);
  await wrapper.find('.head').trigger('click');
  assert.equal(wrapper.find('.body.command').text(), command);
});

test('StepList показывает Bash-запись файлов знаком правки и полными путями', async (t) => {
  // Codex на ultrafast пишет код через `cat > P <<EOF`. Сервер называет файлы в `files`,
  // а свёрнутый заголовок — только имена; без знака правки такая строка читалась как
  // обычная команда, и ход выглядел бездействием.
  const wrapper = await mountStepList(t, [{
    k: 'tool',
    id: 'shell-write-1',
    name: 'Bash',
    title: '→ 2 файл: a.ts, journal.md',
    files: ['/tmp/run/src/a.ts', '/tmp/run/journal.md'],
    command: "/bin/bash -lc \"cat > /tmp/run/src/a.ts <<'EOF'\nexport const a = 1;\nEOF\"",
  }]);

  const head = wrapper.find('.head');

  assert.ok(head.classes('write'), 'строка записи получает класс правки, а не терминала');
  assert.ok(!head.classes('bash'), 'класс терминала не дублируется поверх знака правки');
  assert.equal(wrapper.find('.nm').text(), 'Bash', 'имя инструмента остаётся честным — это shell');
  assert.equal(wrapper.find('.body.files').exists(), false);

  await head.trigger('click');

  assert.equal(
    wrapper.find('.body.files').text(),
    '/tmp/run/src/a.ts\n/tmp/run/journal.md',
    'раскрытие показывает полные пути записанных файлов',
  );
});

test('StepList не меняет вид Bash без files и Edit с files', async (t) => {
  const wrapper = await mountStepList(t, [
    {
      k: 'tool',
      id: 'plain-1',
      name: 'Bash',
      title: 'ls',
      command: 'ls',
    },
    {
      k: 'tool',
      id: 'edit-1',
      name: 'Edit',
      title: 'x.ts',
      files: ['x.ts'],
      changes: [],
    },
  ]);
  const heads = wrapper.findAll('.head');

  assert.ok(heads[0].classes('bash'), 'обычный Bash остаётся терминалом');
  assert.ok(heads[1].classes('write'), 'Edit остаётся правкой');
});

test('StepList склеивает старые текстовые дельты по capability без изменения истории', async (t) => {
  const steps = [
    { k: 'think', text: 'Один' },
    { k: 'think', text: ' цельный' },
    { k: 'think', text: ' блок.' },
    { k: 'text', text: 'Полный' },
    { k: 'text', text: ' ответ.' },
    {
      k: 'think',
      id: 'new-block-1',
      text: 'Новый блок.',
    },
    {
      k: 'think',
      id: 'new-block-2',
      text: 'Ещё один блок.',
    },
  ];
  const before = JSON.stringify(steps);
  const wrapper = await mountStepList(t, steps, { legacyTextDeltas: true });
  const rows = wrapper.findAll('.step');

  assert.equal(rows.length, 4, 'Три старые дельты стали одним блоком, новые id не склеены');
  assert.equal(wrapper.find('.say').text(), 'Полный ответ.');
  await rows[0].find('.head').trigger('click');
  assert.equal(rows[0].find('pre').text(), 'Один цельный блок.');
  assert.equal(JSON.stringify(steps), before, 'Проекция не переписывает исходные шаги');

  await wrapper.setProps({ legacyTextDeltas: false });
  assert.equal(wrapper.findAll('.step').length, steps.length, 'Остальные адаптеры сохраняют свой контракт');
});

test('StepList сохраняет полноширинную компактную строку внутри UiDisclosureButton', async (t) => {
  const [component, actions] = await Promise.all([
    readFile(STEP_LIST_PATH, 'utf8'),
    readFile(ACTION_STYLES_PATH, 'utf8'),
  ]);

  assert.match(
    actions,
    /\.ui-disclosure-button\s*>\s*\.ui-button__content\s*\{[^}]*width:\s*100%/s,
  );
  assert.match(
    actions,
    /\.ui-disclosure-button\s+\.ui-button__label\s*\{[^}]*display:\s*inline-flex/s,
  );
  assert.match(
    actions,
    /\.ui-disclosure-button--compact,[^{]*\{[^}]*min-height:\s*0[^}]*padding:\s*3px 4px/s,
  );
  assert.match(component, /density="compact"/);
  assert.match(component, /\.step-disclosure\s*\{[^}]*width:\s*100%/s);
});

test('StepList не схлопывает пункты обновлённого плана в одну строку', async (t) => {
  const component = await readFile(STEP_LIST_PATH, 'utf8');

  assert.match(component, /\.note\s*\{[^}]*white-space:\s*pre-line/s);
  assert.match(component, /\.note\s*\{[^}]*overflow-wrap:\s*anywhere/s);
});

test('StepList обновляет строку вызова, а не заводит вторую', async (t) => {
  // Исполнитель досылает подробности того же вызова (растущий патч) отдельным шагом
  // с тем же id: две строки читались бы как два разных действия.
  const wrapper = await mountStepList(t, [
    { k: 'tool', id: 'fc-1', name: 'Edit', title: 'a.py', files: ['a.py'] },
    { k: 'tool', id: 'fc-1', name: 'Edit', title: '3 файлов', files: ['a.py', 'b.py', 'c.py'] },
    { k: 'res', id: 'fc-1', ok: true, text: '' },
  ]);

  const rows = wrapper.findAll('.step.tool');
  assert.equal(rows.length, 1);
  assert.equal(wrapper.find('.ttl').text(), '3 файлов');
  assert.equal(wrapper.find('.mark').text(), '✓');
});

test('StepList заменяет ожидание результатом сразу, пока ход агента продолжается', async (t) => {
  const steps = [
    { k: 'tool', id: 'success', name: 'grigdesk_browser', title: 'Снимок страницы' },
    { k: 'tool', id: 'failure', name: 'grigdesk_browser', title: 'Нажатие' },
    { k: 'tool', id: 'pending', name: 'grigdesk_browser', title: 'Прокрутка' },
  ];
  const wrapper = await mountStepList(t, steps);
  const rows = wrapper.findAll('.step.tool');

  assert.equal(rows[0].find('.mark.run').text(), '…');

  await wrapper.setProps({
    steps: [
      ...steps,
      { k: 'res', id: 'success', ok: true, text: 'Готово' },
      { k: 'res', id: 'failure', ok: false, text: 'Элемент исчез' },
    ],
  });

  for (const [index, symbol] of ['✓', '✕', '…'].entries()) {
    assert.deepEqual(rows[index].findAll('.mark').map((mark) => mark.text()), [symbol]);
  }
  assert.equal(rows[1].find('.step-failure').text(), 'Элемент исчез');

  await wrapper.setProps({ live: false });
  await wrapper.find('.summary-disclosure').trigger('click');

  assert.deepEqual(wrapper.findAll('.mark').map((mark) => mark.text()), ['✓', '✕']);
});

test('StepList показывает статус Bash в строке и сохраняет вывод в раскрытии', async (t) => {
  const output = '# GrigDesk — общие правила\n\nСодержимое файла';
  const wrapper = await mountStepList(t, [
    { k: 'tool', id: 'new-command', name: 'Bash', title: 'cat CLAUDE.md' },
    { k: 'res', id: 'new-command', name: 'Bash', ok: false, exitCode: 1, text: output },
    { k: 'tool', id: 'old-command', name: 'Bash', title: 'cat CLAUDE.md' },
    { k: 'res', id: 'old-command', ok: false, text: output },
    { k: 'res', id: 'evicted-command', name: 'Bash', ok: false, exitCode: 127, text: 'command not found' },
  ], { live: false });

  await wrapper.get('.summary-disclosure').trigger('click');
  const rows = wrapper.findAll('.step');

  assert.deepEqual(rows.map((row) => row.get('.step-failure').text()), [
    'Код завершения 1',
    'Команда завершилась с ошибкой',
    'Код завершения 127',
  ]);
  for (const [index, row] of rows.entries()) {
    assert.deepEqual(row.findAll('.mark').map((mark) => mark.text()), ['✕']);
    await row.get('.step-disclosure').trigger('click');
    assert.equal(row.get('.body.res').text(), index === 2 ? 'command not found' : output);
    assert.equal(row.get('.body.res').classes('bad'), false);
  }
});

test('StepList показывает итог, чей вызов вытеснен из ленты', async (t) => {
  // Окно ленты выбрасывает начало длинного хода вместе со строкой инструмента.
  // Осиротевший результат раньше рисовался пустой строкой без разметки.
  const wrapper = await mountStepList(t, [
    { k: 'res', id: 'ушедший-вызов', ok: false, text: 'exit code 1', lines: 1 },
  ]);

  const row = wrapper.find('.step.res');
  assert.equal(row.exists(), true);
  assert.match(row.text(), /Итог/);
  assert.equal(wrapper.find('.mark.bad').text(), '✕');
  await wrapper.find('.head').trigger('click');
  assert.equal(wrapper.find('.body.res').text(), 'exit code 1');
});

test('StepList объединяет выход обычного Bash GLM с карточкой в живой и сохранённой ленте', async (t) => {
  const command = 'printf test; exit 7';
  const firstCall = { k: 'tool', id: 'first', name: 'Bash', title: command, preview: command };
  const firstNote = {
    k: 'note',
    parent: 'first',
    jobId: 'bash-1111111111111111',
    jobStatus: 'completed',
    text: `${command} · completed · exit code: 7`,
  };
  const firstResult = { k: 'res', id: 'first', ok: true, text: 'test\n[exit code: 7]' };
  const steps = [
    firstCall,
    firstNote,
    firstResult,
    { ...firstCall, id: 'second' },
    { ...firstResult, id: 'second', text: 'длинный вывод…' },
    {
      ...firstNote,
      parent: 'second',
      jobId: 'bash-2222222222222222',
      name: 'Bash',
      jobDetail: 'exit code: 7',
    },
    { k: 'tool', id: 'third', name: 'Bash', title: 'printf', preview: 'printf' },
    {
      ...firstNote,
      parent: 'third',
      jobId: 'bash-3333333333333333',
      name: 'Bash',
      jobDetail: 'exit code: 0',
    },
    { k: 'res', id: 'third', ok: true, text: 'test\n[exit code: 0]' },
  ];
  const before = JSON.stringify(steps);
  const wrapper = await mountStepList(t, [firstCall, firstNote]);

  assert.equal(wrapper.findAll('.step').length, 1);
  assert.equal(wrapper.get('.step-failure').text(), 'Код завершения 7');

  await wrapper.setProps({ steps, live: false });
  await wrapper.get('.summary-disclosure').trigger('click');

  const rows = wrapper.findAll('.step');
  assert.equal(rows.length, 3);
  assert.deepEqual(rows.map((row) => row.get('.mark').text()), ['✕', '✕', '✓']);

  for (const row of rows) {
    await row.get('.step-disclosure').trigger('click');
  }

  assert.deepEqual(rows.map((row) => row.get('.body.res').text()), ['test', 'длинный вывод…', 'test\n[exit code: 0]']);
  assert.equal(JSON.stringify(steps), before);
});

test('StepList сохраняет итог отдельного Bash в фоне и сиротскую запись', async (t) => {
  const command = 'sleep 2';
  const jobId = 'bash-1111111111111111';
  const receipt = { k: 'note', jobId, jobStatus: 'completed', text: `${command} · completed · exit code: 0` };
  const tool = { k: 'tool', id: 'bash', name: 'Bash', title: command, preview: command };
  const wrapper = await mountStepList(t, [
    tool,
    { k: 'res', id: tool.id, ok: true, text: `started background job ${jobId}` },
    { ...receipt, parent: tool.id },
    { ...tool, id: 'promoted' },
    { k: 'res', id: 'promoted', ok: true, jobId: 'bash-2222222222222222', text: 'длинный вывод…' },
    { ...receipt, parent: 'promoted', name: 'Bash', jobId: 'bash-2222222222222222', jobDetail: 'exit code: 0' },
    { ...receipt, parent: 'evicted', jobId: 'bash-3333333333333333' },
  ]);

  assert.equal(wrapper.findAll('.step.tool').length, 2);
  assert.deepEqual(wrapper.findAll('.step > .note').map((note) => note.text()), [
    'completed · exit code: 0',
    'completed · exit code: 0',
    `${command} · completed · exit code: 0`,
  ]);
});

test('StepList рисует вложенным шаг субагента, а не правку с путём файла', async (t) => {
  const wrapper = await mountStepList(t, [
    { k: 'tool', id: 'edit-1', name: 'Edit', title: 'a.ts', sub: '/repo/src/a.ts', diff: { old: 'a', new: 'b' } },
    { k: 'tool', id: 'task-1', name: 'Task', title: 'подзадача', sub: 'general-purpose' },
    { k: 'tool', id: 'inner-1', name: 'Bash', title: 'ls', command: 'ls', parent: 'task-1' },
    // Сохранённая до разделения полей лента: вложенность ехала булевым sub.
    { k: 'tool', id: 'old-1', name: 'Bash', title: 'pwd', command: 'pwd', sub: true },
  ]);
  const rows = wrapper.findAll('.step');

  // `sub` с путём — подпись, а не вложенность: правка в корне хода стоит в общем ряду.
  assert.equal(rows[0].classes().includes('nested'), false, 'правка с путём файла нарисована вложенной');
  assert.equal(rows[1].classes().includes('nested'), false, 'вызов Task нарисован вложенным');
  assert.equal(rows[2].classes().includes('nested'), true, 'шаг субагента не нарисован вложенным');
  assert.equal(rows[3].classes().includes('nested'), true, 'старая лента потеряла вложенность');

  // В раскрытии булев признак путём не показывается.
  await rows[3].find('button').trigger('click');
  assert.equal(rows[3].find('.path').exists(), false, 'булев sub показан как путь «true»');
  await rows[0].find('button').trigger('click');
  assert.equal(rows[0].find('.path').text(), '/repo/src/a.ts');
});

test('StepList переводит статусы политики и сохраняет исходный текст старых шагов', async (t) => {
  globalThis.__stepListSetLocale('en');
  t.after(() => globalThis.__stepListSetLocale('ru'));

  const notices = ['unrequested', 'ssh', 'db', 'unparsed'].map((reasonCode) => ({
    k: 'note',
    label: 'commandPolicy',
    reasonCode,
    name: 'MiniMax Code',
  }));
  const wrapper = await mountStepList(t, [
    ...notices,
    { k: 'note', text: 'Ранее сохранённая заметка' },
    { k: 'note', text: 'core.chatCommandPolicySsh' },
    {
      k: 'note',
      label: 'commandPolicy',
      reasonCode: 'future',
      text: 'External text',
    },
  ]);

  assert.deepEqual(wrapper.findAll('.step > .note').map((note) => note.text()), [
    'MiniMax Code ran a command without requesting permission. The command restriction did not apply.',
    'The direct SSH restriction blocked the command.',
    'The direct database client restriction blocked the command.',
    'The command could not be parsed. The active restriction blocked it.',
    'Ранее сохранённая заметка',
    'core.chatCommandPolicySsh',
    'External text',
  ]);
});

test('StepList не сдвигает служебную строку вдвое', async (t) => {
  const component = await readFile(STEP_LIST_PATH, 'utf8');

  // Внешний .step носит класс вида шага, поэтому общий селектор .note давал служебной
  // строке padding-left дважды: отметка повтора стояла правее соседних стартов.
  assert.match(component, /\.step\s*>\s*\.note\s*\{[^}]*padding:\s*2px 4px 2px 26px/s);
  assert.doesNotMatch(component, /^\.note\s*\{/m);
});

/**
 * Строка Read с растром и успешным итогом — тот случай, ради которого лента показывает
 * картинку. Путь лежит в рабочей папке чата, итог несёт общую заглушку нормализатора.
 */
function imageRead(res = {}, tool = {}) {
  return [
    {
      k: 'tool',
      id: 'read-1',
      name: 'Read',
      title: 'shot.png',
      sub: '/repo/.state/artifacts/shot.png',
      ...tool,
    },
    {
      k: 'res',
      id: 'read-1',
      ok: true,
      text: STEP_IMAGE_TEXT,
      ...res,
    },
  ];
}

test('StepList не вешает справку на строку действия', async () => {
  const component = await readFile(STEP_LIST_PATH, 'utf8');

  assert.doesNotMatch(component, /<UiTooltip|v-tooltip/);
});

test('StepList показывает рассмотренную картинку через маршрут рабочей папки чата', async (t) => {
  const wrapper = await mountStepList(t, imageRead(), { chatId: 'chat 1' });

  assert.equal(wrapper.find('.step-image').exists(), false);
  await wrapper.get('.step-disclosure').trigger('click');

  const src = '/api/chat/chat%201/image?path=%2Frepo%2F.state%2Fartifacts%2Fshot.png';

  assert.equal(wrapper.get('.step-image img').attributes('src'), src);
  assert.equal(wrapper.get('.step-image img').attributes('alt'), 'shot.png');
  assert.equal(wrapper.get('.step-image').attributes('href'), src);
  assert.equal(wrapper.find('.body.res').exists(), false, 'рядом с картинкой осталась заглушка');
  assert.equal(wrapper.get('.path').text(), '/repo/.state/artifacts/shot.png');
});

test('StepList показывает картинку только у Read с успешным итогом в чате', async (t) => {
  const cases = [
    ['без итога', imageRead().slice(0, 1)],
    ['итог с ошибкой', imageRead({ ok: false, text: 'File does not exist.' })],
    ['без чата', imageRead(), ''],
    ['не Read', imageRead({}, { name: 'Write' })],
  ];

  for (const [name, steps, chatId = 'c1'] of cases) {
    const wrapper = await mountStepList(t, steps, { chatId });

    await wrapper.get('.step-disclosure').trigger('click');
    assert.equal(wrapper.find('.step-image').exists(), false, name);
    assert.equal(wrapper.find('.step-image-missing').exists(), false, name);
  }
});

test('StepList показывает read_image DeepSeek как картинку и сохраняет отказ инструмента', async (t) => {
  const file = '/work/artifacts/снимок экрана.png';
  const callId = 'deepseek-image';
  const tool = deepSeekToolStep('read_image', { file_path: file }, callId);

  for (const isError of [false, true]) {
    const result = deepSeekToolResultStep({
      message: {
        source: { callId },
        content: [{
          type: 'tool-result',
          toolCallId: callId,
          isError,
          content: isError
            ? [{ type: 'text', text: 'Файл не найден' }]
            : [{ type: 'image', data: 'байты не должны попадать в ленту' }],
        }],
      },
    });
    const wrapper = await mountStepList(t, [tool, result], { chatId: 'deepseek-chat' });

    assert.equal(wrapper.find('.step-image').exists(), false);
    await wrapper.get('.step-disclosure').trigger('click');
    assert.equal(wrapper.get('.path').text(), file);
    assert.equal(wrapper.find('.step-image').exists(), !isError);
    assert.equal(wrapper.text().includes('байты не должны попадать в ленту'), false);

    if (isError) {
      assert.equal(wrapper.get('.body.res').text(), 'Файл не найден');
    } else {
      const src = `/api/chat/deepseek-chat/image?path=${encodeURIComponent(file)}`;

      assert.equal(wrapper.get('.step-image img').attributes('src'), src);
      assert.equal(wrapper.get('.step-image img').attributes('alt'), 'снимок экрана.png');
      assert.equal(wrapper.find('.body.res').exists(), false);
    }
  }
});

test('StepList показывает сгенерированную картинку у строки GenerateImage', async (t) => {
  const steps = imageRead({}, {
    name: 'GenerateImage',
    title: 'Рыжий кот',
    sub: '/home/u/.codex/generated_images/t-1/exec-1.png',
  });
  const wrapper = await mountStepList(t, steps, { chatId: 'c1' });

  await wrapper.get('.step-disclosure').trigger('click');

  const src = '/api/chat/c1/image?path=%2Fhome%2Fu%2F.codex%2Fgenerated_images%2Ft-1%2Fexec-1.png';

  assert.equal(wrapper.get('.step-image img').attributes('src'), src);
  assert.equal(wrapper.find('.body.res').exists(), false, 'рядом с картинкой осталась заглушка');
});

test('StepList показывает картинку результата инструмента через защищённый маршрут', async (t) => {
  const steps = [
    {
      k: 'tool',
      id: 'screenshot',
      name: 'grigdesk_browser',
      title: 'Снимок страницы',
      sub: 'dynamic',
      imagePath: '/artifacts/tool-images/screenshot.jpg',
    },
    {
      k: 'res',
      id: 'screenshot',
      ok: true,
      text: STEP_IMAGE_TEXT,
    },
  ];
  const wrapper = await mountStepList(t, steps, { chatId: 'c1' });

  assert.equal(wrapper.find('.step-image').exists(), false);
  await wrapper.get('.step-disclosure').trigger('click');
  assert.equal(wrapper.find('.step-image img').exists(), true);
  assert.equal(wrapper.get('.step-image img').attributes('src'),
    '/api/chat/c1/image?path=%2Fartifacts%2Ftool-images%2Fscreenshot.jpg');
  assert.equal(wrapper.find('.body.res').exists(), false);

  await wrapper.setProps({ steps: JSON.parse(JSON.stringify(steps)), live: false });
  await wrapper.get('.summary-disclosure').trigger('click');
  assert.equal(wrapper.find('.step-image img').exists(), true);
});

test('StepList не загружает картинку результата при отказе или неподходящем пути', async (t) => {
  const cases = [
    { imagePath: 'https://example.test/image.jpg' },
    { imagePath: '/api/image.jpg' },
    { imagePath: '/artifacts/image.svg' },
    { imagePath: '/artifacts/image.jpg', ok: false },
  ];

  for (const { imagePath, ok = true } of cases) {
    const steps = imageRead({ ok }, { name: 'grigdesk_browser', imagePath });
    const wrapper = await mountStepList(t, steps, { chatId: 'c1' });

    await wrapper.get('.step-disclosure').trigger('click');
    assert.equal(wrapper.find('.step-image').exists(), false, imagePath);
  }
});

test('StepList заменяет неотданную картинку честной подписью', async (t) => {
  const wrapper = await mountStepList(t, imageRead(), { chatId: 'c1' });

  await wrapper.get('.step-disclosure').trigger('click');
  await wrapper.get('.step-image img').trigger('error');
  assert.equal(wrapper.find('.step-image').exists(), false);
  assert.equal(wrapper.get('.step-image-missing').text(), 'Изображение недоступно');
  assert.equal(wrapper.find('.body.res').exists(), false);
});

test('StepList собирает досланных детей под Agent и сохраняет раскрытие нижних строк', async (t) => {
    const steps = [
        {
            k: 'tool',
            id: 'agent',
            name: 'Agent',
            title: 'Проверка',
            sub: 'Explore',
            preview: 'Найди причину'
        },
        {
            k: 'tool',
            id: 'main',
            name: 'Bash',
            title: 'main',
            command: 'pwd'
        },
        {
            k: 'think',
            at: 1000,
            text: 'нижнее размышление'
        },
        {
            k: 'res',
            id: 'lost',
            ok: true,
            text: 'нижний результат'
        },
    ];
    const snapshot = JSON.stringify(steps);
    const wrapper = await mountStepList(t, steps);
    const main = wrapper.findAll('.step.tool')[1];
    const thinking = wrapper.get('.step.think');
    const result = wrapper.get('.step.res');

    await main.get('button').trigger('click');
    await thinking.get('button').trigger('click');
    await result.get('button').trigger('click');

    const controls = [main, thinking, result].map((row) => row.get('button').attributes('aria-controls'));
    const child = {
        k: 'tool',
        id: 'child',
        name: 'Read',
        title: 'child',
        parent: 'agent'
    };
    const later = [...steps, child];

    await wrapper.setProps({
        steps: later
    });
    assert.deepEqual(
        wrapper.findAll('.step.tool .ttl').map((row) => row.text()),
        ['Проверка', 'child', 'main'],
    );

    const finalSteps = [
        ...later,
        {
            k: 'tool',
            id: 'second',
            name: 'Bash',
            title: 'second',
            parent: 'agent'
        },
        {
            k: 'tool',
            id: 'child',
            name: 'Read',
            title: 'child updated',
            parent: 'agent'
        },
        {
            k: 'res',
            id: 'child',
            ok: true,
            text: 'прочитано'
        },
    ];

    await wrapper.setProps({
        steps: finalSteps
    });
    assert.deepEqual(wrapper.findAll('.step.tool .ttl').map((row) => row.text()), [
        'Проверка', 'child updated', 'second', 'main',
    ]);
    assert.equal(wrapper.findAll('.step.tool')[1].get('.mark').text(), '✓');
    assert.equal(main.get('.body.command').text(), 'pwd');
    assert.equal(thinking.get('.body').text(), 'нижнее размышление');
    assert.equal(result.get('.body').text(), 'нижний результат');
    assert.deepEqual(
        [main, thinking, result].map((row) => row.get('button').attributes('aria-controls')),
        controls,
    );
    assert.equal(wrapper.findAll('.step.tool')[0].get('svg.ico').attributes('stroke'), 'currentColor');
    await wrapper.findAll('.step.tool')[0].get('button').trigger('click');
    assert.equal(wrapper.get('.path').text(), 'Explore');
    assert.equal(wrapper.get('.body-wrap .body').text(), 'Найди причину');
    assert.equal(JSON.stringify(steps), snapshot);
    await wrapper.setProps({
        live: false
    });
    await wrapper.get('.summary-disclosure').trigger('click');

    const titles = wrapper.findAll('.step.tool .ttl').map((row) => row.text());
    const restored = await mountStepList(t, JSON.parse(JSON.stringify(finalSteps)), {
        live: false
    });

    await restored.get('.summary-disclosure').trigger('click');
    assert.deepEqual(restored.findAll('.step.tool .ttl').map((row) => row.text()), titles);
});

test('StepList сохраняет время прихода, результат и повторы при группировке двух уровней', async (t) => {
    const steps = [
        {
            k: 'tool',
            id: 'agent',
            name: 'Task',
            title: 'Запуск',
            at: 1000
        },
        {
            k: 'tool',
            id: 'main',
            name: 'Bash',
            title: 'main',
            at: 2000
        },
        {
            k: 'tool',
            id: 'inner',
            name: 'Agent',
            title: 'Второй уровень',
            parent: 'agent',
            at: 3000
        },
        {
            k: 'note',
            text: 'повтор',
            parent: 'agent',
            at: 4000
        },
        {
            k: 'note',
            text: 'повтор',
            parent: 'agent',
            at: 5000
        },
        {
            k: 'res',
            id: 'inner',
            ok: true,
            text: 'готово',
            at: 6000
        },
        {
            k: 'think',
            text: 'смотрю',
            parent: 'inner',
            at: 10000
        },
        {
            k: 'tool',
            id: 'last',
            name: 'Read',
            title: 'последний',
            parent: 'agent',
            at: 11000
        },
    ];
    const wrapper = await mountStepList(t, steps);

    assert.deepEqual(wrapper.findAll('.step').map((row) => row.find('.ttl').exists()
        ? row.get('.ttl').text() : row.text()), [
        'Запуск', 'Второй уровень', 'Размышление · 6 с', 'повтор ×2', 'последний', 'main',
    ]);
    assert.equal(wrapper.findAll('.step.tool')[1].get('.mark').text(), '✓');
    assert.equal(wrapper.findAll('.step.nested').length, 4);
});

test('StepList оставляет сирот и старую вложенность на месте среди корневых шагов', async (t) => {
    const steps = [
        {
            k: 'tool',
            name: 'Bash',
            title: 'до',
            command: 'pwd'
        },
        {
            k: 'tool',
            name: 'Read',
            title: 'сирота',
            parent: 'вытеснен'
        },
        {
            k: 'tool',
            name: 'Edit',
            title: 'после',
            sub: '/repo/a.ts'
        },
        {
            k: 'think',
            text: 'старая запись',
            sub: true
        },
    ];
    const wrapper = await mountStepList(t, steps);

    assert.deepEqual(wrapper.findAll('.step.tool .ttl').map((row) => row.text()), ['до', 'сирота', 'после']);
    assert.deepEqual(wrapper.findAll('.step').map((row) => row.classes().includes('nested')), [
        false, true, false, true,
    ]);
});
