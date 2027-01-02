import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, rmdir } from 'node:fs/promises';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { TestContext } from 'node:test';

import type { FastifyInstance } from 'fastify';

import { AuthStore } from '../../../server/src/lib/authStore.ts';
import { createBrowserService } from '../../../server/src/lib/browser/browserService.ts';
import type { FactoryBrowserAuthority } from '../../../server/src/lib/browser/factoryBrowserIdentity.ts';
import { browserRelaySocket } from '../../../server/src/lib/browser/factoryBrowserRuntime.ts';
import browserModule from '../../../server/src/modules/browser/index.ts';
import authPlugin from '../../../server/src/plugins/auth.ts';

const require = createRequire(new URL('../../../server/package.json', import.meta.url));
const Fastify = require('fastify');

export const real = process.env.GRIGDESK_TEST_SERVER_CHROMIUM === '1';

/**
 * Изолированные данные, владелец и сессия позволяют проверять те же пути,
 * что у клиента. Тест не обращается к работающей установке или платным моделям.
 * Порт 1 включает фильтрацию сети без пересечения с портом локального сайта.
 */
export async function serverBrowserFixture(t: TestContext,
  authority?: FactoryBrowserAuthority, port = 1,
) {
  const root = await mkdtemp(path.join(await realpath(tmpdir()), 'server-browser-'));
  const app = Fastify({ logger: false });
  const authStore = new AuthStore({
    sessionsPath: path.join(root, 'sessions.json'),
    legacyAccountPath: path.join(root, 'account.json'),
  });
  const cookie = 'grigdesk_sid=' + authStore.createSession().id;
  const service = await createBrowserService({
    dataHome: root,
    artifactsDir: root,
    port,
    authority: authority ?? {
      controlRoot: root,
      trusted: async () => {
        throw new Error('test');
      },
    },
  });
  const owner = JSON.stringify(['chat', null, 'own', null]);
  const other = JSON.stringify(['chat', null, 'other', null]);
  let current = true;

  const unregisterChat = service.owners.register('chat', {
    owner: async (key) => key === 'own' && current ? owner : key === 'other' ? other : null,
  });

  await app.register(authPlugin, {
    authStore,
    internalToken: 'internal',
    cliToken: 'cli',
  });
  await app.register(browserModule, service);
  t.after(async () => {
    await app.close();
    await service.close();

    const file = browserRelaySocket(root);

    if (file && !file.startsWith(root + path.sep)) {
      await rmdir(path.dirname(file));
    }

    await rm(root, { recursive: true, force: true });
  });

  const request = (
    suffix = '',
    payload?: unknown,
    headers: Record<string, string> = { cookie },
  ) => app.inject({
    method: payload === undefined ? 'GET' : 'POST',
    url: '/api/browser/' + suffix,
    headers,
    payload,
  });
  const invoke = (input: unknown) => service.access.invoke(owner, input) as Promise<any>;

  return {
    service,
    root,
    app: app as FastifyInstance,
    invoke,
    request,
    other,
    unregisterChat,
    cookie,
    remove: () => {
      current = false;
    },
  };
}

/**
 * Только loopback и временный контекст. Второй адрес той же страницы
 * обозначает смену origin, для которой требуется ручное продолжение.
 */
export async function serverBrowserSite(t: TestContext, redirect = '', visits?: string[]) {
  const server = createServer((request, reply) => {
    visits?.push(request.url ?? '');

    if (request.url === '/redirect' && redirect) {
      reply.writeHead(302, { location: redirect });
      reply.end();

      return;
    }

    reply.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });

    if (request.url === '/session' || request.url === '/fresh') {
      reply.end(`<!doctype html><body><script>
        document.body.innerText = document.cookie || 'clean'
        document.cookie = 'visited=true'
      </script></body>`);

      return;
    }

    if (request.url === '/ws' && redirect) {
      const endpoint = JSON.stringify(redirect.replace('http:', 'ws:'));

      reply.end(`<!doctype html><body><script>
        const socket = new WebSocket(${endpoint})
        socket.onclose = () => { document.body.innerText = 'closed' }
      </script></body>`);

      return;
    }

    if (request.url === '/icons') {
      reply.end(`<!doctype html><style>
        section { display: flex; gap: 4px }
        section div { cursor: pointer; width: 32px; height: 32px }
      </style><section>
        <div><svg width="32" height="32"><circle cx="16" cy="16" r="13"/></svg></div>
        <div><svg width="32" height="32"><rect width="32" height="32"/></svg></div>
      </section><output></output><script>
        const output = document.querySelector('output');
        document.querySelectorAll('section div').forEach((icon, index) => {
          icon.addEventListener('click', event => {
            output.textContent += event.isTrusted ? 'click-' + index : 'script';
          });
        });
      </script>`);

      return;
    }

    if (request.url === '/pointer') {
      reply.end(`<!doctype html><body>
        <button role="combobox"><span>Режим</span></button><button hidden role="option">Выбрать</button>
        <p>Пока закрыто</p><script>
          const trigger = document.querySelector('[role=combobox]')
          const option = document.querySelector('[role=option]')
          const result = document.querySelector('p')
          let opened = 0
          let picked = 0
          trigger.addEventListener('pointerdown', event => {
            if (event.isTrusted && event.pointerType === 'mouse' && event.button === 0) {
              opened++
              option.hidden = false
            }
          })
          option.addEventListener('click', event => {
            if (!event.isTrusted) return
            picked++
            result.textContent = 'Открытий ' + opened + ', выборов ' + picked
            history.pushState({}, '', '/picked')
          })
        </script>`);

      return;
    }

    if (request.url === '/record') {
      reply.end(`<!doctype html><body><button>Выход</button><script>
        document.querySelector('button').onclick = async () => {
          await fetch('/api/logout?marker=private', { method: 'POST' })
          console.error("TypeError: Cannot read properties of null (reading 'private')")
          location.assign('/login')
        }
      </script></body>`);

      return;
    }

    if (request.url?.startsWith('/conditions')) {
      reply.end(`<!doctype html><body><button>Запрос</button><main></main><p></p><script>
        const status = document.querySelector('main')
        const result = document.querySelector('p')
        const record = () => {
          status.textContent = [navigator.onLine, document.hidden, document.visibilityState].join('/')
        }
        addEventListener('online', record)
        addEventListener('offline', record)
        document.addEventListener('visibilitychange', record)
        document.querySelector('button').onclick = async () => {
          result.textContent = 'pending'
          try {
            await fetch('/probe', { cache: 'no-store' })
            result.textContent = 'connected'
          } catch {
            result.textContent = 'unreachable'
          }
        }
        record()
      </script></body>`);

      return;
    }

    if (request.url === '/qt') {
      reply.end(`<!doctype html><meta charset="utf-8"><style>
        body{margin:0;display:grid;place-items:center;height:100vh;background:#f0f3f8;
          font:24px system-ui;color:#162543}
        main{background:white;border:1px solid #d5dce8;border-radius:20px;padding:48px;width:640px}
        h1{font-size:36px;margin:0 0 24px}input{width:100%;font:inherit;box-sizing:border-box;
          padding:18px;border:2px solid #5648ca;border-radius:10px}
        p{margin:24px 0 0;color:#455475}b{color:#16876b}</style>
        <main><h1>Проверка формы на стенде</h1><input placeholder="Имя получателя"
        oninput="document.querySelector('b').textContent=this.value">
        <p>Получатель · <b>пока не указан</b></p></main>`);

      return;
    }

    reply.end(`<!doctype html><style>body{margin:0;height:3000px}input{width:240px;height:60px}</style>
      <input aria-label="Поле"><button>Готово</button>
      <select><option>Первый</option><option>Второй</option></select>
      <p>Проверка</p><script>
      const field = document.querySelector('input')
      const result = document.querySelector('p')
      document.querySelector('button').onclick = () => {
        result.textContent = field.value + document.querySelector('select').value
        console.log('Готово')
      }
      </script>`);
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());

  const address = server.address();

  assert.ok(address && typeof address !== 'string');

  return 'http://127.0.0.1:' + address.port + '/';
}
