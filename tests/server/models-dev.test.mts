import assert from 'node:assert/strict';
import test from 'node:test';

import { createModelsDevCatalog } from '../../server/src/lib/modelsDev.ts';

const route = 'https://models.example.test/v1';
const minute = 60_000;

/**
 * Фиктивная карточка содержит все независимые типы данных справочника.
 * Числа бюджета рассуждений и входа не совпадают с окном и ответом.
 */
function documentFor(baseUrl = route) {
  return {
    id: 'vendor',
    models: {
      future: {
        id: 'future',
        api: { 'chat-completions': { base_url: baseUrl } },
        limit: {
          context: 240_000,
          input: 230_000,
          output: 40_000,
        },
        modalities: { input: ['image/png'] },
        capabilities: {
          reasoning: {
            supported: true,
            effort: ['high'],
            budget: { max: 1_000 },
          },
        },
      },
    },
  };
}

test('models.dev разделяет запросы, а при сбое временно сохраняет только лимиты', async () => {
  let time = 0;
  let calls = 0;
  let response = () => Response.json(documentFor());

  const read = createModelsDevCatalog(async (url, init) => {
    calls++;
    assert.equal(url, 'https://models.dev/experimental/v2.0/providers/vendor.json');
    assert.deepEqual(init, { redirect: 'error' });

    return response();
  }, () => time);
  const [first, concurrent] = await Promise.all([read('vendor', route), read('vendor', route)]);

  assert.equal(first, concurrent);
  assert.equal(calls, 1);

  const future = first.get('future');

  assert.ok(future);
  assert.equal(future.image, true);
  assert.deepEqual(future.reasoning?.effort, ['high']);

  const limits = { context: 240_000, maxOutput: 40_000 };

  assert.deepEqual(future.limits, limits);
  response = () => new Response(null, { status: 503 });
  time = 9 * minute;
  assert.equal(await read('vendor', route), first);
  time = 10 * minute;
  assert.deepEqual((await read('vendor', route)).get('future'), { limits });
  assert.equal(calls, 2);
  assert.equal((await read('vendor', 'https://another.example.test/v1')).size, 0);
  time += 30_000;
  assert.deepEqual((await read('vendor', route)).get('future'), { limits });
  assert.equal(calls, 3, 'Повторное чтение в течение минуты не делает нового запроса');

  response = () => {
    throw new Error('offline');
  };
  time = 30 * minute - 1;
  assert.deepEqual((await read('vendor', route)).get('future'), { limits });
  time++;
  assert.equal((await read('vendor', route)).size, 0, 'Сбой не продлевает срок исходного ответа');

  const updated = documentFor();

  updated.models.future.limit.output = 23_000;
  response = () => Response.json(updated);
  time += minute;
  assert.equal((await read('vendor', route)).get('future')?.limits?.maxOutput, 23_000);
});

test('models.dev отвергает чужой маршрут и не восстанавливает отозванные сведения', async () => {
  const wrongId = documentFor();

  wrongId.models.future.id = 'different';

  for (const invalid of [
    () => Response.json({ ...documentFor(), id: 'other' }),
    () => Response.json(documentFor('https://another.example.test/v1')),
    () => Response.json(wrongId),
    () => Response.json({ id: 'vendor', models: {} }),
    () => new Response(null, { status: 404 }),
    () => new Response('bad document'),
  ]) {
    let time = 0;
    let response = () => Response.json(documentFor());
    const read = createModelsDevCatalog(async () => response(), () => time);

    assert.equal((await read('vendor', route)).size, 1);
    time += 10 * minute;
    response = invalid;
    assert.equal((await read('vendor', route)).size, 0);
    time += 10 * minute;
    response = () => new Response(null, { status: 503 });
    assert.equal((await read('vendor', route)).size, 0);
  }
});
