# Браузер этапа конвейера

Доступ этапа требует одновременно маршрута `grigdesk`, закреплённого `policy.browser=allow`,
точную активную attempt/run identity и действующий browser token. Параметры модели
не выбирают задачу, проект, attempt или машину. Protected binding, live process identity
и trusted ledger сверяются вместе; stale active не подменяет новый attempt.

## Подготовка и транспорт

Reservation объединяет статусный и browser runtime. Launcher готовит transport до fork,
публикует binding и запускает relay до CONT. Завершение, TERM, fault и runtime switch
убирают только собственные capability/relay. Forbid не получает descriptor, nonce и relay.
Текущая старая pinned попытка без browser helper capability не получает её задним числом.

Capability writer закрывает `control/runs` и каталог задачи до `0700`, включая каталоги,
созданные прежним движком под групповой umask. Browser reader права не исправляет.
Publisher повторяет только `browser_run_stale`, максимум три раза с паузой 100 мс.
Отказ publisher или отсутствие подтверждённого readiness останавливают launcher до CONT
кодом 79: агент не запускается, курсор и бюджет повторов узла сохраняются для resume.
Код helper из `relay.log` передаётся в комментарий узла и журнал стадий; карточка остановки
показывает инфраструктурную причину без фиктивного вердикта агента.

Выбранный runtime передаёт GRIGDESK_BROWSER_NODE, GRIGDESK_BROWSER_HELPER и
GRIGDESK_BROWSER_RELAY_SOCKET. Они перечислены в HOST_ENV_SUFFIXES, который используется
диагностикой старых имён окружения.

На Windows у фабрики пока отсутствует приватный транспорт для запуска
браузера из этапа. Сервер запускается без Unix listener и оставляет
поля браузерного helper пустыми. Регистрация окон и доступ через HTTP
по-прежнему используют общий broker.

Claude/Codex/Kimi используют factory-browser CLI и приватный mailbox/socket.
JSON request не передаёт секрет в argv. Codex получает ровно необходимые readonly roots,
mailbox и evidence root; canonical shell exemption допускает только точную команду,
не chains. FD9 binding reader не сдвигает status FD7. Prompt не содержит token.
Режим проверяется launcher и повторно bridge; ошибка чтения не подменяется режимом grigdesk.
Go на Linux передаёт инструкцию CLI и браузерное окружение после подтверждения
relay. В legacy mode исполнитель получает исходный prompt и стартует без browser capability.
Encrypted `host.ready` содержит lease на две секунды, обновляемый каждые 500 мс независимо
от socket request. Отсутствующий или просроченный readiness до запроса даёт
`browser_transport_dead` в CLI и MCP, без чтения host PID из песочницы агента.
Legacy readiness не требует живого relay: он штатно завершается после выбора legacy.
После публикации запроса потерянный ответ сохраняет `outcome_unknown`, без повтора эффекта.

DeepSeek/GLM используют host-owned factory-status MCP вне tool sandbox. Инструмент
браузера добавляется условно к точному inventory разрешённого этапа. Child env получает
nonce после общей фильтрации окружения, но MCP YAML, overlay, hooks и model context его
не сериализуют. State-only filesystem этим не расширяется. Реальный pinned stdio
проверяется отдельно от synthetic dispatch.

Qwen и [MiniMax Code](../../engine/minimax.md) на Linux используют тот же relay
и хостовый `factory-status` MCP. Браузерный nonce получает только хостовый helper.
Процесс внутри bwrap обращается к нему через приватный рабочий IPC
(`server/src/lib/factory/statusIpc.ts`). Доступно имя `mcp__factory-status__grigdesk_browser`,
когда helper объявил инструмент для текущего запуска. Снимки остаются изображениями,
коды отказа передаются в JSON. `state-only` ограничивает файлы, браузер проверяется
по политике узла и действующей попытке.

## Прекращение доступа

Broker проверяет proof при enqueue, выдаче и принятии результата. Pause, terminal,
удаление, смена visit/node/attempt/epoch, смерть процесса и PID reuse запрещают новые
команды и результаты старого запуска. Одна уже выданная native-команда может закончиться
до deadline 15 секунд; человеческий local revoke блокирует следующие CDP-эффекты.
Автоматического повтора click/submit после потери ответа нет.

Маршрут `grigdesk` обслуживают два взаимоисключающих исполнителя. В режиме Electron
отсутствие живого окна даёт отказ. В [серверном режиме](../server/agent-browser.md)
очередь исполняет команды в Chromium на хосте. Окно Qt можно закрыть или открыть
во время работы этапа. Панель показывает номер задачи, доступ принадлежит конкретной
попытке. Смена исполнителя отзывает очередь. Автоматического перехода в `legacy`
или создания туннеля к стенду нет. Открытие ссылки человеком не выдаёт доступ этапу.

## Поставка и проверки

SEA helper manifest включает factory-browser с явным main/export и нужными resources.
Проверяются source entry, relocation helper build и packaged fixture. Тест выдачи
полномочий использует Go-писатель `BeginRun` и закрытые каталоги `control/runs`.
Сценарий с Chromium проверяет сокет, отдельный снимок этапа и отказ после смены попытки.
`tests/run-all.sh` дополнительно запускает
browser-*.test.mts для desktop/server/web, factory-browser-*.test.mts и open-stand.test.mts
через memory guard с concurrency=2. JS-тесты UI/chat wiring входят в прежние npm globs.
Electron smoke запускается отдельно от worker cache/profile тестов.
Сквозная проба Go проходит HTTP-ворота, pinned relay и одну запись результата.
Для DeepSeek и GLM модель заменена loopback endpoint, для Codex, Claude и Kimi
её заменяет тестовый CLI. Права Codex дополнительно проверяются нативной песочницей.

Смежные контракты: [доступ в чате](../chat/browser-access.md),
[native-окно и настройки](../web/browser-workspace.md),
[упакованные helpers](../server/server-binary-factory-helpers.md).
Разбор отказа до первого запроса — [права control и стартовый барьер](browser-launch-permissions.md).

Новый open собственной вкладки после технической смены host может восстановить
доступ с новой grantEpoch. Старые команды и proof остаются недействительными;
ручные revoke/pause и human-вкладки требуют явного решения человека.
