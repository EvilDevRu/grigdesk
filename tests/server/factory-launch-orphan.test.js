// Fail-closed маркер запуска (taskLaunchPending) обязан сниматься, когда движок
// доказуемо не дошёл до реестра: юнит вышел, а слот и маркер больше никому не нужны.
// 30.11.2026 задача #1022 отвечала run_exists до перезапуска сервера после отказа 73.
// Здесь же — секция комментариев трекера в тикете: пустая секция обязана быть видимой.
import assert from 'node:assert/strict';
import test from 'node:test';
import { access, mkdir, readFile, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';

import { ATTEMPT, factoryLaunchFixture as fixture } from './helpers/factoryLaunch.js';


const missing = (file) => access(file).then(() => false, () => true);

const LAUNCH_PAYLOAD = {
  profile: 'demo',
  route: 'feature',
  title: 'Проверка сироты запуска',
  description: 'Запуск, который движок не довёл до реестра.',
  sourceUrl: 'https://example.test/tasks/42',
  acceptanceCriteria: [],
};

const COMMENT_EMPTY_REASONS = ['empty', 'all_filtered', 'no_tracker', 'comments_unsupported'];

// Окно bootstrap профиля — срок жизни резервации 45 мин; 46 минут — заведомо старше.
const STALE_RESERVATION_MS = 46 * 60 * 1000;

async function systemdStarts(file) {
  return (await readFile(file, 'utf8')).trim().split('\n').filter(Boolean).length;
}

async function writeReservation(file, task, ageMs) {
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify({
    task,
    k: 1,
    at: Date.now() - ageMs,
  }));
}

test('движок отказал до реестра (73): маркер снят, слот свободен, повтор не запирается', async (t) => {
  // Юнит зарегистрирован и тут же вышел с 73, реестра нет. Прежде маркер оставался:
  // второй launch отвечал run_exists, хотя попытки не существовало.
  const { app, root, systemdCalls, logs } = await fixture(t, {
    refusal: 'factory: состояние попытки изменилось: задача уже имеет активную попытку',
    withSlots: true,
    captureLogs: true,
  });
  const slotFile = path.join(root, 'state', 'slots', 't42.json');

  const first = await app.inject({
    method: 'POST',
    url: '/api/tasks/42/launch',
    payload: LAUNCH_PAYLOAD,
  });

  assert.equal(first.statusCode, 500, first.body);
  assert.equal(first.json().outcome, 'invalid');
  assert.match(first.json().message, /состояние попытки изменилось/);
  assert.equal(await missing(path.join(root, 'state', 't42.pipeline')), true, 'реестра нет');
  assert.equal(await missing(slotFile), true, 'резервация слота снята независимо от source');

  const cleared = logs.find((entry) => entry.level === 40 && entry.markerCleared === true);

  assert.ok(cleared, 'журнал молчал: нужен level 40 с признаком markerCleared');
  assert.equal(cleared.task, '42');
  assert.equal(cleared.rc, 73, 'код выхода юнита прочитан из systemd');
  assert.equal(cleared.registry, false);
  assert.match(cleared.tail, /состояние попытки изменилось/);

  const second = await app.inject({
    method: 'POST',
    url: '/api/tasks/42/launch',
    payload: LAUNCH_PAYLOAD,
  });

  assert.notEqual(second.json().error, 'run_exists', 'второй launch обязан дойти до движка');
  assert.equal(second.statusCode, 500, second.body);
  assert.equal(await systemdStarts(systemdCalls), 2, 'повтор действительно передан движку');
});

test('мёртвая сирота без реестра: осиротевшая резервация снята, close и stop отвечают ok', async (t) => {
  // Сценарий close: старая резервация на диске, реестра и ledger-попытки нет.
  const closedView = await fixture(t, { unitActive: false, captureLogs: true });
  const slotFile = path.join(closedView.root, 'state', 'slots', 't43.json');

  await writeReservation(slotFile, '43', STALE_RESERVATION_MS);

  const closed = await closedView.app.inject({ method: 'POST', url: '/api/tasks/43/close' });

  assert.equal(closed.statusCode, 200, closed.body);
  assert.equal(closed.json().ok, true);
  assert.equal(closed.json().orphan, true);
  assert.equal(closed.json().attempt, null, 'ledger-попытки не было — abandon не вызывался');
  assert.equal(await missing(slotFile), true, 'осиротевшая резервация снята');

  const orphan = closedView.logs.find((entry) => entry.level === 30 && entry.markerCleared === true);

  assert.ok(orphan, 'признак сироты записан в журнал');
  assert.equal(orphan.task, '43');

  // Сценарий stop — на отдельной сироте: после close резервация уже снята, и честный
  // ответ повторного close/stop — 404 not_found (задача закрыта в предыдущем шаге).
  const stoppedView = await fixture(t, { unitActive: false });
  const stopSlot = path.join(stoppedView.root, 'state', 'slots', 't43.json');

  await writeReservation(stopSlot, '43', STALE_RESERVATION_MS);

  const stopped = await stoppedView.app.inject({ method: 'POST', url: '/api/tasks/43/stop' });

  assert.equal(stopped.statusCode, 200, stopped.body);
  // Строгий декодер выхода приложения допускает только ключи ok,outcome.
  assert.deepEqual(Object.keys(stopped.json()).sort(), ['ok', 'outcome']);
  assert.deepEqual(stopped.json(), { ok: true, outcome: 'not_running' });
  assert.equal(await missing(stopSlot), true, 'резервация снята и при stop');

  const repeat = await stoppedView.app.inject({ method: 'POST', url: '/api/tasks/43/stop' });

  assert.equal(repeat.statusCode, 404, repeat.body);
  assert.equal(repeat.json().error, 'not_found', 'после снятия следов честный ответ — 404');
});

test('ledger-сирота: close гасит попытку abandon, повторный launch доходит до движка', async (t) => {
  // Попытка записана в control-ledger, проекции реестра нет. Прежде close отвечал ok
  // БЕЗ abandon: следующий launch получал 73 и запирал задачу до перезапуска сервера.
  const { app, root, factoryCalls, systemdCalls } = await fixture(t, {
    refusal: 'factory: состояние попытки изменилось: задача уже имеет активную попытку',
    withSlots: true,
    ledgerTask: '49',
  });

  const first = await app.inject({
    method: 'POST',
    url: '/api/tasks/49/launch',
    payload: { ...LAUNCH_PAYLOAD, sourceUrl: 'https://example.test/tasks/49' },
  });

  assert.equal(first.statusCode, 500, first.body);

  const closed = await app.inject({ method: 'POST', url: '/api/tasks/49/close' });

  assert.equal(closed.statusCode, 200, closed.body);
  assert.equal(closed.json().ok, true);
  assert.equal(closed.json().attempt, 'abandoned', 'ledger-попытка погашена штатным abandon');

  const calls = await readFile(factoryCalls, 'utf8');

  assert.match(calls,
    new RegExp(`^49 abandon --profile demo --attempt ${ATTEMPT} --reason `, 'mu'),
    'abandon вызван тем же путём, что обычный close');

  // Попытка погашена: следующий запуск обязан дойти до движка и подтвердиться,
  // а не упираться в 73 «задача уже имеет активную попытку».
  await unlink(path.join(root, 'preflight-fails'));

  const second = await app.inject({
    method: 'POST',
    url: '/api/tasks/49/launch',
    payload: { ...LAUNCH_PAYLOAD, sourceUrl: 'https://example.test/tasks/49' },
  });

  assert.equal(second.statusCode, 200, second.body);
  assert.equal(second.json().outcome, 'launched');
  assert.equal(await systemdStarts(systemdCalls), 2, 'повтор передан движку после abandon');
});

test('ledger-сирота stop: попытка гасится abandon, ответ ровно ok,outcome not_running', async (t) => {
  const { app, factoryCalls } = await fixture(t, {
    refusal: 'factory: состояние попытки изменилось: задача уже имеет активную попытку',
    withSlots: true,
    ledgerTask: '50',
  });

  await app.inject({
    method: 'POST',
    url: '/api/tasks/50/launch',
    payload: { ...LAUNCH_PAYLOAD, sourceUrl: 'https://example.test/tasks/50' },
  });

  const stopped = await app.inject({ method: 'POST', url: '/api/tasks/50/stop' });

  assert.equal(stopped.statusCode, 200, stopped.body);
  assert.deepEqual(Object.keys(stopped.json()).sort(), ['ok', 'outcome']);
  assert.deepEqual(stopped.json(), { ok: true, outcome: 'not_running' });

  const calls = await readFile(factoryCalls, 'utf8');

  assert.match(calls,
    new RegExp(`^50 abandon --profile demo --attempt ${ATTEMPT} --reason `, 'mu'),
    'stop тоже обязан погасить открытую попытку ledger');
});

test('задача никогда не запускалась: close и stop отвечают прежний 404 not_found', async (t) => {
  const { app } = await fixture(t, { unitActive: false });

  for (const url of ['/api/tasks/52/close', '/api/tasks/52/stop']) {
    const response = await app.inject({ method: 'POST', url });

    assert.equal(response.statusCode, 404, response.body);
    assert.equal(response.json().error, 'not_found');
  }
});

test('битый ledger-сирота: чистый ok запрещён, ответ называет ledgerOpen и причину', async (t) => {
  const { app, config } = await fixture(t, {
    refusal: 'factory: состояние попытки изменилось: задача уже имеет активную попытку',
    withSlots: true,
    ledgerTask: '53',
  });
  const broken = path.join(config.factoryControlDir, 'protocol-v2', 'tasks', 't53', 'attempts',
    ATTEMPT, 'attempt.json');

  await unlink(broken);

  for (const url of ['/api/tasks/53/close', '/api/tasks/53/stop']) {
    const response = await app.inject({ method: 'POST', url });

    assert.equal(response.statusCode, 409, response.body);
    assert.equal(response.json().error, 'attempt_integrity_failed');
    assert.equal(response.json().ledgerOpen, true, 'явный признак неоткрытого ledger в ответе');
    assert.match(response.json().message, /Control-ledger задачи не читается/);
  }
});

test('свежая резервация при мёртвом юните держит fail-closed: close остаётся not_found', async (t) => {
  // Окно bootstrap не истекло: юнит мог ещё не зарегистрироваться, сиротой не считается.
  const { app, root } = await fixture(t, { unitActive: false });
  const slotFile = path.join(root, 'state', 'slots', 't43.json');

  await writeReservation(slotFile, '43', 1000);

  const closed = await app.inject({ method: 'POST', url: '/api/tasks/43/close' });

  assert.equal(closed.statusCode, 404, closed.body);
  assert.equal(closed.json().error, 'not_found');
  assert.equal(await missing(slotFile), false, 'свежая резервация не тронута');
});

test('после started с мёртвым юнитом: свежая резервация держит fail-closed, старая пропускает',
  async (t) => {
    // Юнит прожил окно подтверждения и вышел, не написав реестр. Маркер стоит.
    const { app, root, systemdCalls } = await fixture(t, { publishRegistry: false, withSlots: true });
    const payload = { ...LAUNCH_PAYLOAD, sourceUrl: 'https://example.test/tasks/44' };

    const first = await app.inject({
      method: 'POST',
      url: '/api/tasks/44/launch',
      payload,
    });

    assert.equal(first.statusCode, 200, first.body);
    assert.equal(first.json().outcome, 'started');
    assert.equal(first.json().slot.k, 1);

    await writeFile(path.join(root, 'unit-state'), 'inactive\n');

    const slotFile = path.join(root, 'state', 'slots', 't44.json');

    assert.equal(await missing(slotFile), false, 'резервация запуска ещё на диске');

    const held = await app.inject({
      method: 'POST',
      url: '/api/tasks/44/launch',
      payload,
    });

    assert.equal(held.statusCode, 409, held.body);
    assert.equal(held.json().error, 'run_exists');
    assert.equal(await systemdStarts(systemdCalls), 1, 'fail-closed не передал повтор движку');

    // Окно bootstrap истекло: мёртвый юнит + старая резервация = доказанная сирота.
    await writeReservation(slotFile, '44', STALE_RESERVATION_MS);

    // Сбой шины и переходное состояние не подтверждают смерть юнита.
    for (const state of ['bus-error', 'activating']) {
      await writeFile(path.join(root, 'unit-state'), state + '\n');

      const pending = await app.inject({
        method: 'POST',
        url: '/api/tasks/44/launch',
        payload,
      });

      assert.equal(pending.statusCode, 409, pending.body);
      assert.equal(pending.json().error, 'run_exists');
      assert.equal(await systemdStarts(systemdCalls), 1, 'неподтверждённый выход удерживает запуск');
      assert.equal(await missing(slotFile), false, 'неподтверждённый выход удерживает резерв');
    }

    await writeFile(path.join(root, 'unit-state'), 'unknown\n');

    const retried = await app.inject({
      method: 'POST',
      url: '/api/tasks/44/launch',
      payload,
    });

    assert.notEqual(retried.json().error, 'run_exists', 'сирота не держит задачу');
    assert.equal(retried.statusCode, 500, retried.body);
    assert.equal(await systemdStarts(systemdCalls), 2, 'повтор передан движку');
  });

const trackerWith = (taskPageData) => ({
  sourceUrl: (id) => `https://portal.test/tasks/${id}`,
  captureContext: () => ({
    trackerId: 'grigdesk-b24-discript',
    revision: 1,
  }),
  taskPageData,
});

test('ticketSections: драйвер вернул комментарии — секция в тикете есть, диагностика молчит',
  async (t) => {
    const { app, config, logs } = await fixture(t, {
      captureLogs: true,
      tracker: trackerWith(async () => ({
        comments: [
          {
            text: 'Ответ человека по PLAN: делаем полную историю',
            author: 'Автор',
            isSystem: false,
          },
          {
            text: 'Служебный комментарий',
            author: 'Система',
            isSystem: true,
          },
        ],
      })),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/45/launch',
      payload: { ...LAUNCH_PAYLOAD, sourceUrl: 'https://example.test/tasks/45' },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().outcome, 'launched');
    assert.equal(response.json().warnings, undefined);

    const ticket = JSON.parse(await readFile(path.join(config.ticketsDir, 't45.ticket.json'), 'utf8'));

    assert.match(ticket.description, /\[Комментарии к задаче из трекера\]/);
    assert.match(ticket.description, /Ответ человека по PLAN/);
    assert.doesNotMatch(ticket.description, /Служебный комментарий/);
    assert.equal(logs.some((entry) => COMMENT_EMPTY_REASONS.includes(entry.reason)), false);
  });

test('ticketSections: драйвер вернул пусто — секции нет, level 30 называет число и источник',
  async (t) => {
    const { app, config, logs } = await fixture(t, {
      captureLogs: true,
      tracker: trackerWith(async () => ({
        comments: [],
      })),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/46/launch',
      payload: { ...LAUNCH_PAYLOAD, sourceUrl: 'https://example.test/tasks/46' },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().outcome, 'launched');
    assert.equal(response.json().warnings, undefined, 'пустой список — не отказ драйвера');

    const ticket = JSON.parse(await readFile(path.join(config.ticketsDir, 't46.ticket.json'), 'utf8'));

    assert.doesNotMatch(ticket.description, /Комментарии к задаче из трекера/);

    const empty = logs.find((entry) => entry.level === 30 && entry.reason === 'empty');

    assert.ok(empty, 'пустая секция молчала: нужен level 30 с reason=empty');
    assert.equal(empty.task, '46');
    assert.equal(empty.comments, 0);
    assert.equal(empty.source, 'grigdesk-b24-discript');
  });

test('ticketSections: все комментарии отфильтрованы — reason=all_filtered с исходным числом',
  async (t) => {
    const { app, logs } = await fixture(t, {
      captureLogs: true,
      tracker: trackerWith(async () => ({
        comments: [
          {
            text: 'Служебный',
            author: 'Система',
            isSystem: true,
          },
          {
            text: '',
            author: 'Автор',
            isSystem: false,
          },
        ],
      })),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/47/launch',
      payload: { ...LAUNCH_PAYLOAD, sourceUrl: 'https://example.test/tasks/47' },
    });

    assert.equal(response.statusCode, 200, response.body);

    const filtered = logs.find((entry) => entry.level === 30 && entry.reason === 'all_filtered');

    assert.ok(filtered, 'отфильтрованная секция молчала');
    assert.equal(filtered.comments, 2);
    assert.equal(filtered.kept, 0);
  });

test('ticketSections: драйвер отказал — level 40 и предупреждение уезжает в ответ запуска',
  async (t) => {
    // Таймаут транспорта драйвер оборачивает в TrackerError: это отказ, а не пустой список.
    const { app, config, logs } = await fixture(t, {
      captureLogs: true,
      tracker: trackerWith(async () => {
        throw new Error('Не удалось выполнить запрос Discript CRM');
      }),
    });

    const response = await app.inject({
      method: 'POST',
      url: '/api/tasks/48/launch',
      payload: { ...LAUNCH_PAYLOAD, sourceUrl: 'https://example.test/tasks/48' },
    });

    assert.equal(response.statusCode, 200, response.body);
    assert.equal(response.json().outcome, 'launched');
    assert.deepEqual(response.json().warnings,
      ['комментарии из трекера не получены, агент их не увидит: Не удалось выполнить запрос Discript CRM']);

    const ticket = JSON.parse(await readFile(path.join(config.ticketsDir, 't48.ticket.json'), 'utf8'));

    assert.doesNotMatch(ticket.description, /Комментарии к задаче из трекера/);

    const failed = logs.find((entry) => entry.level === 40 && entry.source === 'grigdesk-b24-discript');

    assert.ok(failed, 'отказ драйвера без level 40 и источника');
    assert.match(failed.err, /Discript CRM/);
  });
