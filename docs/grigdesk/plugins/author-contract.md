# Пользовательские плагины

Плагин — пакет с plugin.json по [единому манифесту v1](manifest-v1.md).
API всегда равен 1, обязательны id, description, файловая icon, entrypoints и contributes.
Версия для установки равна тегу vX.Y.Z, минимум приложения — engines.grigdesk.

```json
{
  "id": "my-service",
  "api": 1,
  "name": "Мой сервис",
  "version": "1.0.0",
  "description": "Сервер и данные исполнителя",
  "icon": "assets/icon.png",
  "entrypoints": {
    "server": "runtime/main.ts"
  },
  "contributes": {
    "panels": [],
    "slots": [{ "slot": "provider.popover.after-bars", "kind": "provider-usage", "default": true }],
    "settings": [], "commands": [], "themes": []
  },
  "gallery": { "screenshots": [] },
  "install": { "npm": [] }
}
```

Путь к серверному модулю js/mjs/ts задаёт `entrypoints.server`. Пути принадлежат пакету,
без ссылок, скрытых компонентов, выхода из каталога и node_modules. Иконка в формате
PNG/JPEG/WebP ограничена 256 КиБ. Допускается до шести скриншотов по 4 МиБ, SVG не принимается.

Окно Qt использует встроенные разделы из локального реестра. Данные и настройки
серверного плагина отделены от кода окна. Укажите настройки в `contributes.settings`,
источник данных об использовании — в `contributes.slots`. Для нового встроенного
экрана требуется выпуск клиента. Манифест v1 сохраняет поддержку полей
`entrypoints.web` и `contributes.panels` существующих пакетов на сервере.
Qt не исполняет JavaScript, Vue или произвольный QML плагина.

Пользовательский пакет по умолчанию выключен; выбор человека хранится в prefs.
Первое включение и обновление подключают код без перезапуска. Старые пакеты остаются
видны как несовместимые с причиной, не исполняются и переустанавливаются новым форматом.
Docs/README.md внутри пакета содержит документацию автора для агентов.

## Типы и пример

Соберите `@grigdesk/plugin-types`, подключите его как зависимость разработки
и проверьте плагин в отдельном проекте. Команда, `import type`, совместимость
и проверяемый [пример](../../../packages/plugin-types/example/README.md)
описаны в [контракте пакета типов](plugin-types.md).

## Серверный набор ядра

Default-export получает прежние `config`, `prefs`, `plugin`, `prefix`, `dataDir`, mutable
`lifecycle` и новое поле `core`. Поддержаны async-функция `(fastify, options)` и callback
`(fastify, options, done)`. Используйте обычную encapsulation Fastify без `fastify-plugin`:
scope наследует декораторы приложения и общий auth guard. Для действий только человека
проверяйте `request.authKind === 'session'` в своём handler.

| Метод `options.core` | Контракт |
|---|---|
| `await getProviders(type)` | Только возможности исполнителей этого типа. Сейчас поддержан `3d`; остальные типы дают `[]`. |
| `emit(event, data?)` | Общий SSE `plugin-event`, тело `{pluginId, event, data}`. Ядро подставляет id; отсутствующие данные становятся `null`. |
| `withPathLock(key, asyncTask)` | Та же очередь по ключу, что у ядра; освобождается после завершения задачи. |
| `await acquireKernelFileLock(options)` | Штатный kernel flock; ручка содержит `release()`, `assertHeld()`, `assertPathIdentity()`, `inheritedFd()`. |
| `documents.roots(scope?)` | Актуальные корни экземпляра DocumentReader приложения. |
| `documents.resolveAbsolute(path, scope?)` | Безопасный перевод абсолютного пути в DocumentRef. |
| `documents.read({source, path})` | Чтение текста внутри разрешённого корня; `path` относительный. |
| `documents.readAsset({source, path})` | Чтение изображения с теми же файловыми границами. |
| `project(id)`, `sandboxes()`, `holdSandbox(task)` | Сервисы проекта и песочниц приложения для объявленного сервера. |
| `readSourceText(root, relative, limit)`, `lock(directory)`, `digest(value)` | Ограниченное чтение кода, mkdir-lock и SHA256 канонического JSON. |
| `validateModel(ref)`, `modelText(input)` | Проверка и вызов model-only транспорта без coding tools или cwd. |
| `parseByteRange(header, size)` | Один диапазон `{start, end}`, `'invalid'` для невыполнимого или `null` для неизвестной формы. |

Новые серверные сервисы входят в `options.core`. Перед использованием проверяйте
наличие нужных методов: в старой сборке расширение может отсутствовать. Отдельного
`hostServices` не требуется. Контракт вызовов, квитанций и файловых границ —
[серверные сервисы](plugin-core-runtime.md).

`getProviders('3d')` возвращает фасады `studio3d`, без полей адаптера, входа и ключей.
Публичные данные фасада заморожены; методы сохраняют `this` исходного исполнителя.
`snapshot()` возвращает замороженный `{accountKey, billingUrl}` без credentials. Передавайте
именно этот объект в `isCurrent`, `balance`, `history`, `prepare`, `send`, `poll`: копия,
JSON или снимок другого плагина/исполнителя дают TypeError. Повторный `getProviders` того же
core сохраняет пригодность снимка. Необязательные методы могут отсутствовать.

Имя `emit` — непустая строка до 128 символов без управляющих знаков. Перевод строки
отклоняется; данные не могут заменить имя SSE или id плагина. Например:

```js
export default async function plugin(fastify, { core }) {
  fastify.get('/readme', async () => {
    const document = await core.withPathLock('example:readme', async () => {
      return core.documents.read({ source: 'grigdesk', path: 'README.md' });
    });

    core.emit('document-read', { size: document.size });

    return document;
  });
}
```

Читатель использует живые корни приложения; добавлять их через core нельзя. При отсутствии
reader или общего SSE вызов явно отказывает. Файловый замок принимает `{lockPath, mode?,
timeoutMs?, ...}`; `mode` — `exclusive` или `shared`. Освобождайте ручку в `finally`,
не удаляйте lock-файл. Очередь `withPathLock` действует внутри процесса, flock — между
участниками файлового протокола. Плагин не импортирует исходники ядра самостоятельно.

## Выключение и проверка настроек

У загруженного плагина тумблер сразу закрывает новые API/static/WebSocket-запросы:
404 `{error: 'plugin_disabled', message: 'Плагин выключен.'}`. Уже принятые streams/WS
не обрываются. Повторное включение открывает тот же runtime; выгрузки кода нет.
Необязательные `lifecycle.onDisable()` и `lifecycle.onEnable()` вызываются после принятой
смены состояния, по одному разу; при boot и повторе того же значения уведомления нет.
Их Promise не удерживает HTTP, ошибки журналируются. Остановка фона принадлежит плагину;
`core.emit` остаётся доступным и после выключения.

Выключенный при boot плагин не импортируется заранее. Первое включение готовит сервер
до записи enabled и открывает его сразу после успешного сохранения. `needsRestart` в GET каталога
и ответе toggle отражает состояние текущего процесса. Здоровый загруженный плагин не требует
рестарта, а несовместимый API или конфликт серверных входов требуют исправления пакета.
Ручная правка prefs не переключает admission: используйте API настроек или перезапуск.

`lifecycle.prepareChange(change, signal)` необязателен. Он получает копию `{enabled?;
values?}`; `values` уже отфильтрованы по схеме, числа нормализованы, defaults добавлены.
Запрос только с placements не вызывает проверку. Для отказа можно бросить понятную 4xx-ошибку
с `statusCode`, строковым `code` из строчных латинских букв/подчёркиваний и `message`:

```js
options.lifecycle.prepareChange = async (change, signal) => {
  if (signal.aborted || Number(change.values?.limit) > 10) {
    throw Object.assign(new Error('Выберите лимит не больше десяти.'), {
      statusCode: 409,
      code: 'limit_too_large',
    });
  }
};
```

Отказ с HTTP 409 и собственным кодом, как в примере, окно показывает с причиной сервера
как «Не удалось применить изменения». Код `revision_conflict` обозначает конфликт версий
настроек; для обычного отказа проверки используйте свой код.

Без ресурсной подготовки допустим `undefined`. Иначе верните весь transition:
`{commit(), async rollback(), async afterCommit()}`. Порядок: prepare → запись свежих prefs
→ синхронный не бросающий commit → смена допуска/уведомление → afterCommit. До commit
подготовка не меняет действующий runtime; ошибка записи вызывает один rollback.
Неверная форма transition отвергается до записи. Неизвестное исключение даёт безопасный
409 `plugin_change_rejected` без текста исключения; настройки и допуск прежние.

Prepare ограничен 5000 мс: 409 `plugin_change_timeout`, signal прерывается. Поздний transition
получает только rollback; поздняя ошибка обработана. До завершения подготовки и подтверждённого
cleanup другая смена настроек, тумблер или замена файлов получают busy. При вечной подготовке
или неудачном rollback нужен ручной перезапуск — это написано в `plugin_change_busy`.
AfterCommit ждут до 5000 мс: затем HTTP отвечает успехом, prefs уже сохранены, а reservation
удерживается до завершения Promise. Его ошибка журналируется и не отменяет commit.

Общий Apply сохраняет settings перед enabled отдельными запросами. Отказ тумблера не
откатывает предыдущий успешный запрос settings. После замены пакета installed/blocked
можно записать настройки и enabled, но старый validator и hooks не вызываются, gate не открывается.
Выключение не выдаёт lease автоматически. При отсутствии prepareReplace ядро отдельно
закрывает собственный Fastify плагина и дожидается его onClose перед заменой файлов.

## Сервер на TypeScript

Объявите путь в entrypoints.server. Для TypeScript используется native стирание типов
Node: явные расширения относительных imports, стираемый синтаксис без enum, namespace
с кодом и parameter properties. Relative imports и top-level await поддержаны. Соседние
необъявленные серверные файлы не исполняются и не создают конфликт имён.

## Документация

Документация плагина живёт в нём самом, а не в GrigDesk: она приезжает с пакетом и
уходит вместе с ним. Структура всегда одна:

```text
docs/
  README.md        — оглавление
  <тема>.md        — документы
```

GrigDesk сам находит `docs/README.md` у включённых плагинов и в каждом ходе чата
называет агенту путь к оглавлению вместе с именем и описанием из манифеста. Выключил
или удалил плагин — его документация из подсказки исчезла. Агент Claude получает
право читать `docs/` без вопроса человеку, даже если разговор идёт в другой папке.

Оглавление устроено как README областей `docs/grigdesk/`: заголовок, строка о том, что
делает плагин, затем разделы «Контракты», «Устройство», «Грабли» — по строке-ссылке
на документ. Документ — один факт или контракт, имя — короткое английское
`kebab-case.md`, текст — русский. Ссылки только относительные: установленная копия
лежит не там, где репозиторий. Документация едет на любую установку, поэтому в ней
нет секретов, путей и имён конкретной машины. `docs/` — обычная папка, `README.md` —
обычный файл: ссылка на их месте не принимается. Устройство —
[документация плагина](plugin-docs.md).

## Версия для установки из git

Установщик принимает манифест v1 с независимо объявленными сервером и модулем. Неверный модуль отвергается
с понятным `manifest_invalid`; любые ресурсы модуля внутри `node_modules` запрещены.
JS, CSS и переводы считаются кодом, исполняемым GrigDesk. Предпросмотр предупреждает
о выполнении модуля в главном окне с сессией человека и доступом к любому API.

Манифест может указать `engines: { "grigdesk": ">=X.Y.Z" }` и
`install: { "npm": [".", "server"] }`. Каждый выбранный каталог содержит
`package.json` и `package-lock.json` v2/v3. Без `install.npm` корневой lockfile
выбирает корень автоматически. Runtime dependencies требуют lockfile; Git/file/URL
зависимости и workspaces не поддержаны. Npm scripts при подготовке не исполняются.
Пакет повторно проверяется после npm; подробности и пределы —
[контракт установки](user-plugin-install.md).

Публикуйте тег `vX.Y.Z`, совпадающий с `version` в `plugin.json`; предпочтителен
аннотированный тег. Установленную копию не правят: разработка и выпуск версии
происходят в репозитории плагина. Рекомендуемый `.gitignore`:

```gitignore
node_modules/
__pycache__/
.runtime/
.env
.env.*
```

## Данные и остановка для замены

`options.dataDir` — отдельный каталог для долговечных данных, браузеров и cache.
Он остаётся на месте при update/rollback. `options.lifecycle` — mutable объект:
`busyReason` служит диагностикой, `prepareReplace(signal)` возвращает удерживаемый
lease. Плагин с фоновой работой обязан закрыть новый допуск, остановить своих
workers/внешних CLI и дождаться завершения до возврата lease. Один busyReason
этого не делает. Без prepareReplace ядро получает lease через закрытие собственного
Fastify; автор обязан освобождать все свои ресурсы в onClose. При ошибке import/register
живой замены нет. Подробности — [управляемый runtime](plugin-hot-runtime.md).

Пример для плагина **без фоновых работ**; `replacing` также проверяют его изменяющие
handlers перед новым действием:

```js
let replacing = false;

options.lifecycle.busyReason = () => null;
options.lifecycle.prepareReplace = async (signal) => {
  if (signal.aborted || replacing) {
    throw new Error('Замена сейчас недоступна.');
  }

  replacing = true;

  return {
    async finish(outcome) {
      if (outcome === 'reverted') {
        replacing = false;
      }
    },
  };
};
```

`installed` и `blocked` сохраняют остановку до перезапуска. Не переносите этот
пример на измеритель с процессами: его атомарная остановка и восстановление —
отдельный контракт. Подробнее — [runtime lease](plugin-install-runtime.md).
