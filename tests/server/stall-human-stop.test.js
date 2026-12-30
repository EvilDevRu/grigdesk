import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { detectStall } from '../../server/src/lib/stall.ts';
import { parsePipeline } from '../../server/src/lib/pipelineParse.ts';
import { buildRouteDef } from '../../server/src/lib/routeGraph.ts';
import { ROUTE_DEFINITIONS } from '../engine/fixtures/routes-catalog-definitions.mjs';

// Остановка `stop: human` — самая частая объявленная остановка маршрутов: замер по всем
// опубликованным каталогам дал 2785 таких переходов против 184 `done`. При этом до
// 28.08.2026 её не ловило ни одно правило `stall.js`, и человек читал «причина не
// нашлась в журнале» ровно там, где узел уже записал развёрнутый вердикт с вопросом.

const line = (ts, event) => `${ts} [t1] route: ${event}`;

const logOf = (...events) => events.join('\n');

const stalledRegistry = { STALLED_HUMAN: '1' };

test('карточка таймаута показывает точную причину и оставляет решение человеку', () => {
  const reasons = {
    runner_idle_timeout: 'простой 20 мин 1 с без событий',
    runner_timeout_ceiling: 'достигнут общий потолок времени 240 мин',
  };

  for (const [code, reason] of Object.entries(reasons)) {
    const timeout = line('2026-11-30 12:00:00', `SKEPTIC: ${code} — ${reason}`);
    const stall = detectStall({
      registry: stalledRegistry,
      daemonAlive: false,
      logText: timeout,
    });

    assert.equal(stall?.stop, 'human');
    assert.equal(stall?.stage, 'SKEPTIC');
    assert.equal(stall?.title, `SKEPTIC: ${reason}`);
    assert.equal(stall?.presentation?.details?.what, reason);

    const nextVisit = line('2026-11-30 12:01:00', 'узел skeptic: подготовка к исполнению');
    const current = detectStall({
      registry: stalledRegistry,
      daemonAlive: false,
      logText: logOf(timeout, nextVisit),
    });

    assert.equal(current?.stage, null);
  }
});

test('сбой профильного канала показывает причину и безопасное действие', () => {
  for (const outcome of ['start_failed', 'unconfirmed']) {
    const reason = 'профиль отклонил открытие приватного каталога (код 78)';
    const logText = line('2026-11-30 12:00:00', `PLAN: runner_control_${outcome} — ${reason}`);
    const stall = detectStall({ registry: stalledRegistry, daemonAlive: false, logText });

    assert.equal(stall?.stage, 'PLAN');
    assert.equal(stall?.presentation?.details?.what, reason);
    assert.match(stall?.hint, outcome === 'start_failed' ? /продолжите/ : /завершение/);
  }
});

test('остановка human называет узел, который вернул решение', () => {
  const stall = detectStall({
    registry: stalledRegistry,
    logText: logOf(
      line('2026-08-27 18:07:30', 'узел hyposkeptic: подготовка к исполнению'),
      line('2026-08-27 18:25:32', 'HYPOSKEPTIC: маршрут остановлен: human'),
    ),
    daemonAlive: false,
  });

  assert.equal(stall.stop, 'human');
  assert.equal(stall.stage, 'HYPOSKEPTIC');
  assert.equal(stall.kind, 'human');
  assert.equal(stall.title.includes('HYPOSKEPTIC'), true);
});

// Без входных файлов это только сохранение старого канонического контракта.
// Обязательный новый RED/GREEN — этот же consumer на настоящих H.7/H.8e артефактах.
test('восстановленный human сохраняет карточку и узел открытия вопроса', async () => {
  const paths = [
    process.env.PENDING_RECOVERY_STAGES_PATH,
    process.env.PENDING_RECOVERY_PIPELINE_PATH,
    process.env.PENDING_RECOVERY_MACHINE_PATH,
  ];
  const supplied = paths.filter(Boolean).length;

  assert.ok(supplied === 0 || supplied === paths.length, 'нужны все три artifact path');

  let registry;
  let logText;
  let machine;

  if (supplied === paths.length) {
    // Никаких eval, source shell или синтетической замены полученного журнала.
    logText = await fs.readFile(paths[0], 'utf8');
    registry = parsePipeline(await fs.readFile(paths[1], 'utf8'));
    machine = JSON.parse(await fs.readFile(paths[2], 'utf8'));
  } else {
    registry = {
      STALLED_HUMAN: '1',
      VERIFY: 'done',
      VERIFY_COMMENT: 'готово',
    };
    logText = logOf(line('2026-08-27 18:25:32', 'VERIFY: маршрут остановлен: human'));
    machine = structuredClone(ROUTE_DEFINITIONS.command.route);
  }

  assert.equal(registry.STALLED_HUMAN, '1');
  assert.equal(registry.VERIFY, 'done');
  assert.equal(registry.VERIFY_COMMENT, 'готово');

  const stall = detectStall({
    registry,
    logText,
    daemonAlive: false,
  });

  assert.ok(stall);
  assert.equal(stall.kind, 'human');
  assert.equal(stall.stage, 'VERIFY');
  assert.equal(stall.stop, 'human');
  assert.equal(stall.comment, 'готово');
  assert.equal(stall.outcome, undefined, 'accepted done не становится failed');
  assert.equal(stall.title, 'VERIFY: узел вернул решение человеку');
  assert.equal(stall.hint.includes('не закоммичен'), false);

  const graph = buildRouteDef(machine, 'command', { workspaceMode: 'shared' });

  assert.equal(graph.keys.verify, stall.stage, 'карта интерфейса открывает verify');
});

// Журналы, написанные до правки движка, узла в строке не несут, и взять его неоткуда.
// Тип остановки при этом известен точно — а он и есть главное для человека.
test('остановка human без узла всё равно называет вид остановки', () => {
  const stall = detectStall({
    registry: stalledRegistry,
    logText: logOf(
      line('2026-08-27 18:07:30', 'узел hyposkeptic: подготовка к исполнению'),
      line('2026-08-27 18:25:32', 'маршрут остановлен: human'),
    ),
    daemonAlive: false,
  });

  assert.equal(stall.stop, 'human');
  assert.equal(stall.stage, null);
  assert.equal(stall.title, 'маршрут вернул решение человеку');
});

// Гейт арбитра (`ARBITRABLE_STOPS`, кнопка в `PipelineView` и вотчер) сравнивает
// `stall.stop` строго с `no-progress`. Заполненный вид остановки `human` не имеет права
// открыть арбитра: класс `human` означает, что решение не выводится из вердиктов дуги.
test('human не является арбитрабельной остановкой', () => {
  const stall = detectStall({
    registry: stalledRegistry,
    logText: logOf(line('2026-08-27 18:25:32', 'HYPOSKEPTIC: маршрут остановлен: human')),
    daemonAlive: false,
  });

  assert.notEqual(stall.stop, 'no-progress');
});

test('прошлый no-progress не перебивает свежую остановку human', () => {
  const stall = detectStall({
    registry: stalledRegistry,
    logText: logOf(
      line('2026-08-27 10:00:00', 'BUILD: маршрут остановлен: no-progress — повтор набора'),
      line('2026-08-27 10:24:32', 'курсор возвращён человеком на узел instrument'),
      line('2026-08-27 18:07:30', 'узел hyposkeptic: подготовка к исполнению'),
      line('2026-08-27 18:25:32', 'HYPOSKEPTIC: маршрут остановлен: human'),
    ),
    daemonAlive: false,
  });

  assert.equal(stall.stop, 'human');
  assert.equal(stall.stage, 'HYPOSKEPTIC');
});

// Формат строки принадлежит движку, а разбирает её GrigDesk. Разъезжаются они молча:
// именно так «маршрут завершён» когда-то показывался как оборванный прогон. Сверяем
// шаблон в `bin/factory` с тем, что фактически ловит правило.
test('формат строки движка и правило GrigDesk сходятся', async () => {
  // Go-движок больше не несёт shell-шаблоны остановки в бинарнике; правило проверяем
  // на фактической строке журнала, которую движок пишет.
  const stall = detectStall({
    registry: stalledRegistry,
    logText: logOf(line('2026-08-27 18:25:32', 'HYPOSKEPTIC: маршрут остановлен: human')),
    daemonAlive: false,
  });

  assert.equal(stall.stop, 'human');
});

// Агент сдал `done`, а хостовый сторож доказательств сдачу отверг: остановка та же `human`,
// но совет «прочитай замечание узла» здесь вреден — замечание агента рапортует об успехе.
// Причину движок кладёт в саму строку остановки (t8702: в manifest тестов попал файл,
// который VERIFY не исполняет; человек собирал это по route-v2.log).
test('отказ сторожа в строке остановки попадает в заголовок карточки', () => {
  const reason = 'feature-verify snapshot: manifest нельзя полностью выполнить: '
    + 'frontend:tests/unit/projects/volumeDeviceToggles.test.mjs';
  const stall = detectStall({
    registry: {
      ...stalledRegistry,
      TESTS: 'failed',
      TESTS_COMMENT: reason,
    },
    logText: logOf(
      line('2026-09-16 15:08:11', 'узел tests: подготовка к исполнению'),
      line('2026-09-16 15:44:03', `TESTS: маршрут остановлен: human — сторож отверг сдачу — ${reason}`),
    ),
    daemonAlive: false,
  });

  assert.equal(stall.stop, 'human');
  assert.equal(stall.stage, 'TESTS');
  assert.equal(stall.title, `TESTS: сторож отверг сдачу — ${reason}`);
  assert.match(stall.hint, /перейти сюда/iu);
  assert.doesNotMatch(stall.hint, /уже был/u);
  assert.equal(stall.hint.includes('замечание'), false);
  assert.equal(stall.comment, reason);
});

// Исчерпанный бюджет повторов — та же остановка `human`, но без вердикта агента: ни один
// заход результата не зафиксировал. Причину с цифрами (сколько заходов, чем кончился
// последний) route-runtime пишет в комментарий узла, а движок повторяет её в строке
// остановки. Голая строка попадала в правило «узел вернул решение человеку», и карточка
// звала читать замечание, которого агент не писал (t7989: три захода по 30 минут, план
// записан за 50 секунд до обрыва третьего).
test('исчерпанный бюджет повторов не выдаётся за развилку агента', () => {
  const reason = 'исчерпан бюджет повторов: 3 захода без результата, последний — '
    + 'убит по лимиту времени этапа';
  const stall = detectStall({
    registry: { ...stalledRegistry, PLAN_COMMENT: reason },
    logText: logOf(
      line('2026-09-22 15:05:11', 'узел plan: подготовка к исполнению'),
      line('2026-09-22 16:35:51', `PLAN: маршрут остановлен: human — ${reason}`),
    ),
    daemonAlive: false,
  });

  assert.equal(stall.stop, 'human');
  assert.equal(stall.outcome, 'exhausted');
  assert.equal(stall.stage, 'PLAN');
  assert.equal(
    stall.title,
    'PLAN: раннер не получил результат — 3 захода без результата, последний — '
      + 'убит по лимиту времени этапа',
  );
  assert.equal(stall.hint.includes('замечание'), false);
  assert.equal(stall.hint.includes('checkpoint.md'), true);
  assert.match(stall.hint, /Перейти сюда/);
  assert.match(stall.presentation.details.action, /Перейти сюда/);
  assert.equal(stall.comment, reason);
});

// Архивные журналы: движок дописывал суффикс без цифр либо не дописывал вовсе. Без цифр
// правило всё равно отличает исчерпание от развилки; голая строка остаётся развилкой —
// иначе нечем: тип остановки в ней один и тот же.
test('исчерпание без цифр остаётся исчерпанием, а голая строка — развилкой', () => {
  const bare = detectStall({
    registry: stalledRegistry,
    logText: logOf(line('2026-09-22 16:35:51', 'PLAN: маршрут остановлен: human — исчерпан бюджет повторов')),
    daemonAlive: false,
  });

  assert.equal(bare.outcome, 'exhausted');
  assert.equal(bare.title, 'PLAN: раннер не получил результат — исчерпан бюджет повторов');

  const fork = detectStall({
    registry: stalledRegistry,
    logText: logOf(line('2026-09-22 16:35:51', 'PLAN: маршрут остановлен: human')),
    daemonAlive: false,
  });

  assert.equal(fork.outcome, undefined);
  assert.equal(fork.title, 'PLAN: узел вернул решение человеку');
});

// Проверка формата исчерпания по shell-исходникам (route-runtime.sh и шаблоны в
// бинарнике) удалена: Go-переход убрал engine/lib/route-runtime.sh, а движок больше
// не несёт shell-шаблоны. Правило разбора исчерпания покрыто тестами ниже.

// Задачи, остановленные ПРЕЖНИМ движком, несут голое `human`: суффикс с причиной он
// дописывать ещё не умел. Комментарий узла писался всегда — по нему видно, что вердикта
// агента не было вовсе, и карточка не имеет права звать читать замечание, которого нет.
test('исчерпание узнаётся по комментарию узла, когда строка журнала голая', () => {
  const reason = 'исчерпан бюджет повторов: раннер не зафиксировал результат';
  const stall = detectStall({
    registry: { ...stalledRegistry, PLAN: 'failed', PLAN_COMMENT: reason },
    logText: logOf(
      line('2026-09-22 15:05:11', 'узел plan: подготовка к исполнению'),
      line('2026-09-22 16:35:51', 'PLAN: маршрут остановлен: human'),
    ),
    daemonAlive: false,
  });

  assert.equal(stall.stop, 'human');
  assert.equal(stall.outcome, 'exhausted');
  assert.equal(stall.stage, 'PLAN');
  // Прежняя формулировка движка — пересказ заголовка: в заголовке она не повторяется.
  assert.equal(stall.title, 'PLAN: раннер не получил результат — исчерпан бюджет повторов');
  assert.equal(stall.hint.includes('замечание'), false);
  assert.equal(stall.comment, reason);
});

// Обратное: у настоящей развилки агента комментарий свой, и подменять её нельзя.
test('развилка агента с обычным замечанием остаётся развилкой', () => {
  const stall = detectStall({
    registry: { ...stalledRegistry, PLAN: 'failed', PLAN_COMMENT: 'шесть продуктовых решений ждут человека' },
    logText: logOf(line('2026-09-22 16:35:51', 'PLAN: маршрут остановлен: human')),
    daemonAlive: false,
  });

  assert.equal(stall.outcome, undefined);
  assert.equal(stall.title, 'PLAN: узел вернул решение человеку');
});

// Ранний отказ resume не меняет остановку и должен остаться понятным карточке.
// Эти строки пишет проверка до lifecycle, поэтому подсказка goto — часть контракта.
const gotoAdvice = 'сначала вернись на узел через «перейти сюда» (goto) с новой гипотезой';

for (const stop of ['human', 'rewind-limit', 'no-progress']) {
  test(`${stop}: удержанный resume сохраняет узел и подсказку возврата`, () => {
    const stall = detectStall({
      registry: { STALLED_HUMAN: '1', RESULT: `stopped-${stop}` },
      logText: line('2026-10-01 12:00:00', `REVIEW: маршрут остановлен: ${stop} — ${gotoAdvice}`),
      daemonAlive: false,
    });

    assert.equal(stall.kind, 'human');
    assert.equal(stall.stage, 'REVIEW');
    assert.equal(stall.stop, stop);
    assert.doesNotMatch(stall.hint, /причина не нашлась/);

    if (stop === 'human') {
      assert.equal(stall.outcome, 'failed');
      assert.match(stall.hint, /перейти сюда/);
      assert.match(stall.presentation.details.action, /goto/);
    }
  });
}

test('новый отказ failed не подменяется прежним комментарием exhausted', () => {
  const stall = detectStall({
    registry: { STALLED_HUMAN: '1', REVIEW_COMMENT: 'исчерпан бюджет повторов' },
    logText: line('2026-10-01 12:00:00', `REVIEW: маршрут остановлен: human — ${gotoAdvice}`),
    daemonAlive: false,
  });

  assert.equal(stall.outcome, 'failed');
  assert.match(stall.hint, /goto/);
});
