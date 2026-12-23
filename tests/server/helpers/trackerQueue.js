import { selectTracker, trackerFixture } from './trackerFixture.js';
import { copyStockPackage } from './trackerPackage.js';

/**
 * Сессионные запросы штатного Б24 используют host.serial настоящего runtime.
 * Подменяем только транспорт портала. У токенного API Discript нет общей сессии.
 */
export async function legacyQueueAdapter(operation, t) {
  const fixture = await trackerFixture(t, {
    setup: copyStockPackage,
    fetch: async (url) => {
      switch (new URL(url).pathname) {
        case '/':
          return new Response('bitrix_sessid:"fixture"', {
            headers: { 'set-cookie': 'PHPSESSID=fixture; Path=/' },
          });
        case '/rest/tasks.task.get':
          await operation('detail');
          throw new Error('Ожидаемый отказ транспорта');
        case '/rest/user.current':
          await operation('dashboard');

          return Response.json({ result: { ID: '7' } });
        case '/rest/tasks.task.list':
          return Response.json({ result: { tasks: [] } });
        case '/rest/tasks.task.complete':
          await operation('complete');

          return Response.json({ result: true });
        default:
          throw new Error('Неожиданный запрос к тестовому порталу');
      }
    },
  });

  if (!fixture) {
    return null;
  }

  await selectTracker(fixture, 'grigdesk-b24', {
    'grigdesk-b24': {
      baseUrl: 'https://portal.fixture',
      authMode: 'password',
      login: 'fixture-user',
      password: 'fixture-password',
    },
  });

  return fixture.tracker;
}
