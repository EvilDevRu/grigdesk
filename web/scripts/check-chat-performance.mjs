#!/usr/bin/env node

// Проверяем отдельно получение страниц и вычисление строк web-клиента.
// Здесь нет браузера, сетевой задержки и оценки времени отрисовки Vue.

import assert from 'node:assert/strict';
import test from 'node:test';

import { jsonRequest, listFixture } from '../../tests/server/helpers/chat-list.js';
import { performanceData } from '../../tests/web/fixtures/chat-performance/data.mjs';
import { createChatTimelineProjector } from '../src/views/chat/chatTimeline.ts';

const samples = Number(process.env.CHAT_PERFORMANCE_SAMPLES || 20);

assert.ok(Number.isSafeInteger(samples) && samples > 0 && samples <= 1000);

for (const legacy of [false, true]) {
  const format = legacy ? 'legacy' : 'modern';

  test(`Лента ${format} — окна, черновик и повторная проекция`, async (t) => {
    const { sessions, activeId } = performanceData(legacy);
    const { app } = await listFixture(t, sessions);
    const route = `/api/chat/store/chat/${activeId}`;
    const first = performance.now();
    const last = await jsonRequest(app, 'GET', route + '?window=1');
    const open = performance.now() - first;
    const draft = 'Следующий шаг';
    const patch = { patch: { draft } };
    const written = performance.now();

    await jsonRequest(app, 'PATCH', route, patch);

    const ack = performance.now() - written;
    const repeated = await jsonRequest(app, 'GET', route + '?window=1');

    assert.equal(repeated.chat.draft, draft);
    assert.notEqual(repeated.version, last.version);
    assert.deepEqual(repeated.window, last.window);
    assert.deepEqual(repeated.chat.messages, last.chat.messages);

    const projector = createChatTimelineProjector();
    const history = [...last.chat.messages];
    const pageTimes = [];
    let window = last.window;
    let projected = 0;

    // На каждом шаге строим ленту из уже загруженных страниц, как при прокрутке.
    // Курсор был выдан до PATCH. Номера должны стыковаться и после изменения карточки.
    while (true) {
      const start = performance.now();

      projector.project(history, [], false, null, '', window.offset);
      projected += performance.now() - start;

      if (!window.before) {
        break;
      }

      const request = performance.now();
      const page = await jsonRequest(app, 'GET', route + '?window=1&before=' + window.before);

      pageTimes.push(performance.now() - request);
      assert.equal(page.window.end, window.offset);
      assert.ok(page.window.offset < window.offset);

      history.unshift(...page.chat.messages);
      window = page.window;
    }

    assert.equal(window.offset, 0);
    assert.equal(history.length, last.window.total);
    assert.deepEqual(history, sessions[0].messages);
    assert.equal(history.reduce((n, m) => n + (m.steps?.length || 0), 0), 7500);

    const cold = performance.now();
    const rows = createChatTimelineProjector().project(history, [], false, null);
    const coldProjection = performance.now() - cold;
    const visible = rows.reduce((n, row) => n + row.steps.length, 0);
    const warm = [];

    // У каждого современного хода первый текстовый шаг уже показан блоком.
    // Проверяем все остальные шаги и ключи, в том числе у одинаковых ответов.
    assert.equal(visible, legacy ? 7500 : 7450);
    assert.equal(new Set(rows.map((row) => row.key)).size, rows.length);

    const cached = projector.project(history, [], false, null);

    for (let i = 0; i < samples; i++) {
      const start = performance.now();
      const next = projector.project(history, [], false, null);

      warm.push(performance.now() - start);
      assert.equal(next.length, rows.length);

      for (const [index, row] of next.entries()) {
        assert.equal(row.key, rows[index].key);

        if (row.steps.length) {
          assert.equal(row.steps === cached[index].steps, true);
        }
      }
    }

    t.diagnostic('MEASURE ' + JSON.stringify({
      node: process.version,
      format,
      open,
      ack,
      patchBytes: Buffer.byteLength(JSON.stringify(patch)),
      pageTimes,
      projected,
      coldProjection,
      warm,
      visible,
    }));
  });
}
