import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { mkdtemp, mkdir, rm, stat, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import { readActivity, readAgentLive, readRunSilence } from '../../server/src/lib/factoryCli.ts';
import { readProcessIdentity } from '../../server/src/lib/speech/modelJobsProcess.ts';

test('лента GLM показывает инструменты, завершение и конкретный отказ wrapper-а', async (t) => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-activity-glm.'));

  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const runDir = path.join(stateDir, 'logs', 'runs', 't46', 'BUILD', 'run-glm');
  const registry = {
    RUN_PROTOCOL: '2',
    BUILD: 'running',
    ACTIVE_RUN_BUILD: 'run-glm',
  };
  const modelRef = '["zai","glm-5.3"]';
  const input = {
    stateDir,
    task: '46',
    registry,
  };

  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'meta.env'), `RUNNER=glm\nMODEL=${modelRef}\n`);
  await writeFile(path.join(runDir, 'events.jsonl'), '');

  // Даже до первой записи wrapper-а подпись модели приходит из meta.env.
  assert.equal(readAgentLive(input).model, 'glm-5.3');

  const events = [
    { event: 'glm_start', model: modelRef },
    { event: 'tool_result' },
    { event: 'tool_call', name: 'read' },
    { event: 'tool_call', name: 'shell' },
    { event: 'tool_result' },
  ];
  const writeEvents = () => writeFile(path.join(runDir, 'events.jsonl'),
    events.map((event) => JSON.stringify(event)).join('\n') + '\n');

  await writeEvents();

  assert.deepEqual(readAgentLive(input).actions.map(({ name, status }) => ({ name, status })), [
    { name: 'read', status: 'run' },
    { name: 'shell', status: 'done' },
  ]);

  events.push(
    { event: 'tool_result' },
    {
      event: 'wrapper_error',
      code: 'glm_key_missing',
      message: 'GLM недоступен: проверь карточку',
    },
  );
  await writeEvents();

  const live = readAgentLive(input);

  assert.equal(live.model, 'glm-5.3');
  assert.deepEqual(live.actions, [
    {
      type: 'tool',
      ts: null,
      name: 'read',
      status: 'done',
    },
    {
      type: 'tool',
      ts: null,
      name: 'shell',
      status: 'done',
    },
    {
      type: 'error',
      ts: null,
      status: 'error',
      text: 'GLM недоступен: проверь карточку (glm_key_missing)',
    },
  ]);

  // Начальное событие называет модель и в окне между созданием run и записью meta.env.
  await rm(path.join(runDir, 'meta.env'));
  assert.equal(readAgentLive(input).model, 'glm-5.3');

  events.push({ event: 'result', stopReason: 'end_turn' });
  await writeEvents();
  assert.equal(readAgentLive(input).actions.length, 3);

  events.push(
    { event: 'tool_call', id: 'own', name: 'bash' },
    { event: 'tool_call', id: 'parallel', name: 'write' },
    { event: 'tool_result', id: 'own', ok: true },
    { event: 'tool_result', id: 'other-run', ok: true },
    { event: 'job_settled', jobId: 'job-owned', parent: 'own', status: 'completed' },
  );
  await writeEvents();
  assert.deepEqual(readAgentLive(input).actions.slice(-3).map(({ id, status, parent }) => [id, status, parent]), [
    ['own', 'done', undefined], ['parallel', 'run', undefined], ['job-owned', 'done', 'own'],
  ]);

  events.push(
    {
      event: 'tool_call',
      id: 'progress',
      name: 'mcp__factory-status__stage_progress',
    },
    {
      event: 'tool_result',
      id: 'progress',
      ok: false,
      statusFailure: 'status_progress_own_stage',
    },
    {
      event: 'tool_call',
      id: 'verdict',
      name: 'mcp__factory-status__stage_result',
    },
    {
      event: 'tool_result',
      id: 'verdict',
      ok: false,
      statusFailure: 'произвольный текст',
    },
  );
  await writeEvents();
  assert.deepEqual(readAgentLive(input).actions.slice(-2).map(({ status, desc }) => [status, desc]), [
    ['error', 'Исход текущего этапа принимается через stage_result.'],
    ['error', undefined],
  ]);
});

test('activity follows the active run and renders Codex JSONL events', async (t) => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-activity.'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const runId = 'run-codex-1';
  const runDir = path.join(stateDir, 'logs', 'runs', 't41', 'REVIEW', runId);
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'meta.env'), [
    'SCHEMA=1',
    'RUNNER=codex',
    'MODEL=gpt-5.6-sol',
    '',
  ].join('\n'));
  await writeFile(path.join(runDir, 'events.jsonl'), [
    JSON.stringify({ type: 'thread.started', thread_id: 'thread-1' }),
    JSON.stringify({
      type: 'item.completed',
      item: { id: 'item-1', type: 'agent_message', text: 'Проверяю изменённые файлы.' },
    }),
    JSON.stringify({
      type: 'item.started',
      item: {
        id: 'item-2',
        type: 'command_execution',
        command: '/bin/bash -lc "npm test"',
        status: 'in_progress',
      },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item-2',
        type: 'command_execution',
        command: '/bin/bash -lc "npm test"',
        status: 'failed',
      },
    }),
    JSON.stringify({
      type: 'item.started',
      item: { id: 'item-3', type: 'collab_tool_call', tool: 'wait', status: 'in_progress' },
    }),
    JSON.stringify({
      type: 'item.completed',
      item: {
        id: 'item-4',
        type: 'file_change',
        changes: [{ path: '/workspace/src/activity.js', kind: 'update' }],
        status: 'completed',
      },
    }),
    '',
  ].join('\n'));

  const registry = {
    WF_STATUS: 'running',
    REVIEW: 'running',
    ACTIVE_RUN_REVIEW: runId,
    MODEL_ACTUAL_REVIEW: 'gpt-5.6-sol',
  };
  const activity = readActivity({ stateDir, task: '41', registry });
  const live = readAgentLive({ stateDir, task: '41', registry });

  assert.equal(activity.journalFresh, true);
  assert.equal(Number.isInteger(activity.journalAgeSec), true);
  assert.equal(activity.journalAgeSec < 2, true);
  assert.equal(live.model, 'gpt-5.6-sol');
  assert.deepEqual(live.actions.map(({ type, status }) => ({ type, status })), [
    { type: 'text', status: undefined },
    { type: 'tool', status: 'error' },
    { type: 'tool', status: 'run' },
    { type: 'tool', status: 'done' },
  ]);
  assert.equal(live.actions[0].text, 'Проверяю изменённые файлы.');
  assert.equal(live.actions[1].name, 'Команда');
  assert.match(live.actions[1].desc, /npm test/);
  assert.equal(live.actions[2].name, 'Ожидание субагентов');
  assert.equal(live.actions[3].name, 'Изменение файлов');
  assert.equal(live.actions[3].desc, '/workspace/src/activity.js');
});

// ACTIVE_RUN не чистят после этапа: это ещё и fencing-токен, сброс эпохи воскресил бы
// убитый ход. Значит непустой ключ у не бегущего этапа — расписка о прошлом, и брать
// с него свежесть журнала нельзя. Иначе на штатной паузе у ворот модалка показывает
// давнюю запись BUILD отменённой попытки, и это читается как «агент завис».
test('a stale ACTIVE_RUN of a finished stage is not mistaken for live activity', async (t) => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-activity-stale.'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const staleDir = path.join(stateDir, 'logs', 'runs', 't42', 'BUILD', 'run-abandoned');
  await mkdir(staleDir, { recursive: true });
  await writeFile(path.join(staleDir, 'events.jsonl'), `${JSON.stringify({ type: 'thread.started' })}\n`);
  const stale = new Date(Date.now() - 676 * 60 * 1000);
  await utimes(path.join(staleDir, 'events.jsonl'), stale, stale);

  // orch.log предыдущего поколения лежит рядом и переживает recovery — на v2 он тоже
  // не источник активности, иначе цифра просто сменится на другую, столь же чужую.
  await writeFile(path.join(stateDir, 'logs', 't42.orch.log'), `${JSON.stringify({ type: 'assistant' })}\n`);

  const registry = {
    WF_STATUS: 'running',
    RUN_PROTOCOL: '2',
    SKEPTIC: 'done',
    BUILD: 'pending',
    ACTIVE_RUN_SKEPTIC: '',
    ACTIVE_RUN_BUILD: 'run-abandoned',
    GATE_PLAN: 'waiting',
  };
  const paused = readActivity({ stateDir, task: '42', registry });
  assert.equal(paused.journalAgeSec, null);
  assert.equal(paused.journalFresh, false);
  assert.deepEqual(readAgentLive({ stateDir, task: '42', registry }).actions, []);

  // Тот же реестр, но этап действительно бежит — свежесть берётся с его собственного хода.
  const runDir = path.join(stateDir, 'logs', 'runs', 't42', 'BUILD', 'run-live');
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'events.jsonl'), `${JSON.stringify({ type: 'thread.started' })}\n`);
  const live = readActivity({
    stateDir,
    task: '42',
    registry: { ...registry, BUILD: 'running', ACTIVE_RUN_BUILD: 'run-live' },
  });
  assert.equal(live.journalFresh, true);
  assert.equal(live.journalAgeSec < 2, true);
});

// TERM (выключили машину, остановили прогон) оставляет этап `running`, а ACTIVE_RUN —
// ссылкой на убитый ход, пока следующий не зарегистрируется. Утром после «Продолжить»
// возраст журнала убитого хода звенел «молчит 599 мин» над ходом, который только стартует.
// Молчать может лишь ход, чей раннер жив: PID и STARTTIME из meta.env совпали с /proc.
test('a run whose runner is gone is not read as silence', async (t) => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-silence-gone.'));

  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const runDir = path.join(stateDir, 'logs', 'runs', 't45', 'SOL_BUILD', 'run-killed');
  const eventsFile = path.join(runDir, 'events.jsonl');
  const killedAt = new Date(Date.now() - 600 * 60 * 1000);

  await mkdir(runDir, { recursive: true });
  await writeFile(eventsFile, `${JSON.stringify({ type: 'item.completed' })}\n`);
  await utimes(eventsFile, killedAt, killedAt);

  const registry = {
    WF_STATUS: 'running',
    RUN_PROTOCOL: '2',
    SOL_BUILD: 'running',
    ACTIVE_RUN_SOL_BUILD: 'run-killed',
  };
  const read = {
    stateDir,
    task: '45',
    registry,
  };
  const self = readProcessIdentity(process.pid);
  const passport = (pid, starttime) => writeFile(path.join(runDir, 'meta.env'), [
    'SCHEMA=2',
    'RUNNER=codex',
    `PID=${pid}`,
    `STARTTIME=${starttime}`,
    '',
  ].join('\n'));

  // Раннер завершился: процесса с этим номером больше нет.
  await passport(spawnSync('true').pid, self.starttime);
  assert.equal(readRunSilence(read), null);

  // Машину перезагрузили: номер достался другому процессу, время старта не совпало.
  await passport(process.pid, `${self.starttime}0`);
  assert.equal(readRunSilence(read), null);
  assert.equal(readActivity(read).journalAgeSec, null);

  // Тот же ход с живым раннером молчит честно — по возрасту журнала.
  await passport(process.pid, self.starttime);

  const silence = readRunSilence(read);

  assert.equal(silence?.stage, 'SOL_BUILD');
  assert.equal(silence.sec >= 600 * 60, true);
  assert.equal(silence.tool, null);
});

test('стоп и продолжение отбрасывают старый журнал Go даже без PID и STARTTIME раннера', async (t) => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-resumed-silence.'));

  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const stageDir = path.join(stateDir, 'logs', 'runs', 't45', 'BUILD');
  const oldRun = path.join(stageDir, 'old');
  const oldEvents = path.join(oldRun, 'events.jsonl');
  const oldTime = new Date(Date.now() - 20 * 60 * 1000);
  const registry = {
    RUN_PROTOCOL: '2',
    BUILD: 'running',
    ACTIVE_RUN_BUILD: 'old',
    ACTIVE_EPOCH_BUILD: '1',
  };
  const input = { stateDir, task: 45, registry };

  await mkdir(oldRun, { recursive: true });
  await writeFile(oldEvents, '{}\n');
  await utimes(oldEvents, oldTime, oldTime);
  assert.ok(readRunSilence(input)?.sec >= 1200);
  assert.equal(readRunSilence({ ...input, registry: { ...registry, STOPPED_SIGNAL: '1' } }), null);

  const journal = await stat(oldEvents);
  const start = String(Math.floor(journal.birthtimeMs || journal.mtimeMs) + 1);
  const resumed = { ...registry, ORCH_STARTED_AT_MS: start };

  assert.equal(readRunSilence({ ...input, registry: resumed }), null);
  assert.equal(readRunSilence({ ...input, journalSinceMs: Number(start) }), null);
  await writeFile(path.join(oldRun, 'meta.env'), 'SOURCE=runtime\nMETA_COMPLETE=1\n');
  assert.equal(readRunSilence(input), null);

  const newRun = path.join(stageDir, 'new');
  const newEvents = path.join(newRun, 'events.jsonl');

  // Времена рождения двух файлов на диске должны различаться и при грубых метках ОС.
  await pause(20);
  await mkdir(newRun);
  await writeFile(newEvents, '{}\n');

  const { mtimeMs } = await stat(newEvents);

  assert.deepEqual(readRunSilence({
    ...input,
    registry: { ...resumed, ACTIVE_RUN_BUILD: 'new', ACTIVE_EPOCH_BUILD: '2' },
    now: mtimeMs,
  }), { stage: 'BUILD', sec: 0, tool: null, epoch: 2 });
});

/** Хартбит Claude CLI: печатается раз в 30 секунд на КАЖДЫЙ висящий вызов. */
function heartbeat(id, tool, sec) {
  return JSON.stringify({
    type: 'tool_progress',
    tool_use_id: `${id}-heartbeat-${sec / 30}`,
    tool_name: tool,
    parent_tool_use_id: null,
    elapsed_time_seconds: sec,
    heartbeat: true,
  });
}

// Хартбиты обновляют mtime журнала, поэтому свежесть файла перестала значить «агент
// работает»: в регрессионном сценарии браузерная приёмка долго стояла на мёртвой странице, а
// GrigDesk всё это время писал «агент пишет». Молчание считаем по последней осмысленной
// записи, длительность берём из самого хартбита — он её и сообщает.
test('a tail of heartbeats reads as silence and names the hanging tool', async (t) => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-silence.'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const runDir = path.join(stateDir, 'logs', 'runs', 't43', 'BROWSER', 'run-browser-1');
  await mkdir(runDir, { recursive: true });
  // Висят сразу два вызова (модель попросила инструменты пачкой) — честный ответ по
  // старшему из них, поэтому хартбиты идут вперемешку и последним лежит младший.
  const beats = [];
  for (let sec = 30; sec <= 600; sec += 30) {
    beats.push(heartbeat('toolu_click', 'mcp__playwright__browser_click', sec + 1080));
    beats.push(heartbeat('toolu_snap', 'mcp__playwright__browser_snapshot', sec));
  }
  await writeFile(path.join(runDir, 'events.jsonl'), [
    JSON.stringify({ type: 'assistant', timestamp: new Date().toISOString(), message: { content: [] } }),
    ...beats,
    '',
  ].join('\n'));

  const registry = {
    WF_STATUS: 'running',
    RUN_PROTOCOL: '2',
    BROWSER: 'running',
    ACTIVE_RUN_BROWSER: 'run-browser-1',
  };
  assert.deepEqual(readRunSilence({ stateDir, task: '43', registry }), {
    stage: 'BROWSER',
    sec: 1680,
    tool: 'mcp__playwright__browser_click',
  });

  const activity = readActivity({ stateDir, task: '43', registry });
  assert.equal(activity.journalFresh, false);
  assert.equal(activity.journalAgeSec, 1680);
  assert.equal(activity.silentTool, 'mcp__playwright__browser_click');
});

// Обратная сторона того же правила: вызов ответил, ход снова заговорил — молчание
// обнулилось, хотя хартбиты никуда из журнала не делись.
test('a meaningful record after the heartbeats ends the silence', async (t) => {
  const stateDir = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-silence-over.'));
  t.after(() => rm(stateDir, { recursive: true, force: true }));

  const runDir = path.join(stateDir, 'logs', 'runs', 't44', 'BROWSER', 'run-browser-2');
  await mkdir(runDir, { recursive: true });
  await writeFile(path.join(runDir, 'events.jsonl'), [
    heartbeat('toolu_click', 'mcp__playwright__browser_click', 1500),
    heartbeat('toolu_click', 'mcp__playwright__browser_click', 1530),
    JSON.stringify({ type: 'user', timestamp: new Date().toISOString(), message: { content: [] } }),
    '',
  ].join('\n'));

  const registry = {
    WF_STATUS: 'running',
    RUN_PROTOCOL: '2',
    BROWSER: 'running',
    ACTIVE_RUN_BROWSER: 'run-browser-2',
  };
  const silence = readRunSilence({ stateDir, task: '44', registry });
  assert.equal(silence.sec < 2, true);
  assert.equal(silence.tool, null);
  assert.equal(readActivity({ stateDir, task: '44', registry }).journalFresh, true);
});
