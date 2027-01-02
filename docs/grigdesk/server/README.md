# Сервер и доступ

- [Установщики Windows и macOS](desktop-installers.md) — обслуживание компонентов, проверка версии,
  модули Go, сверка копии DMG и пути пробной установки, Node.js и npm для исполнителей, Whisper для Windows
  и проверки прав на черновики Qt и занятости файлов перед сменой режима в GitHub Actions.

- [Профили доступа исполнителей: приватные ревизии, восстановление и сохранение прежнего .env](../chat/access-profile-rules.md)
- [Чтение аудио и видео для Qt, форматы и проверка области чата](../chat/assistant-media-links.md)

Читай при изменении запуска, установки, доступа, поставки и конфигурации сервера.

Запуск и юнит, авторизация, переменные машины, сеть.

Схема приложения и двух входов описана в [устройстве единого приложения](../overview/unified-client.md).

Читай перед правкой: `server/src/app.ts`, `server/src/plugins`, `server/src/modules/auth`, `bin`, `deploy`.

## Устройство

- [Серверный Chromium для чата и этапов, проверка обмена через сокет](agent-browser.md) —
  поиск Chrome, Edge и Chromium в Windows, запуск при открытии вкладки, требования к порту,
  [журнал запросов и ошибок](agent-browser.md#журнал-запросов-и-ошибок), эмуляция сети и видимости,
  [поиск иконок, рамка на копии кадра, клик и порядок строк](agent-browser.md#действия-по-ссылкам-снимка),
  CSV, отзыв прав, навигация и ручное управление из Qt.
- [Управление ворктри из Qt и проверка занятости перед удалением](../plugins/code-interface.md#управление-ворктри)
- [Чтение и запись UTF-8 по версии из редактора Qt](../plugins/code-interface.md#файлы-редактора-qt)
- [Проверка версии индекса перед коммитом из Qt](../plugins/code-review.md#подтверждение-коммита-в-редакторе-qt)
- [Выбор файлов Git и восстановление после отката или удаления](../plugins/code-review.md#возврат-файлов)
- [Серверные области каталога проектов и явное чтение архива](../overview/projects-api.md#жизненный-цикл)
- [Установка ретранслятора на VPS, прогресс передач, SSH, повторная проверка связи и восстановление службы](relay-setup.md),
  [локальная сборка и каналы dev и release](relay-setup.md#выбор-ретранслятора),
  [таймаут SSH и удаление остановленной попытки из списка Qt](relay-setup.md#клиенты-одного-задания).

- [Остановка до выхода ОС: независимые сторожа worker, потеря launcher, код 75 и поэтапный журнал](shutdown-watchdogs.md)
- [Изоляция исходящих интеграций: буферизованный HTTP, Windows-процесс и DNS для потоков](isolated-statistics-fetch.md)
- [Предел попыток happy-eyeballs: переключение между IPv4 и IPv6 в сервере и Harness](network-family-attempt-timeout.md)
- [Ротация stdout/stderr и проверка записей прежнего журнала окна](log-rotation.md)
- [Сжатие HTTP-ответов: выбор кодека, исключения для файлов и привязок, тумблер без перезапуска](http-compression.md)
- [Времена HTTP, ожидания, цикл событий, CPU и GC](runtime-performance.md)
- [Готовность API и фазы подготовки пакета, автоматического обновления схемы SQLite и восстановления результатов чатов](startup-phases.md)
- [Режим допуска GLM при выборе npm-версии Harness](server-install-glm-mode.md)
- [Условная правка .env: сверка прежнего значения под очередью писателя](env-file-expected-value.md)
- [Исходный PATH/prefix и приватная проверка Bash для внешних CLI](user-cli-parent-environment.md)
- [Подтверждение TLS-привязки, готовность relay и диагностика отказов](phone-pairing-confirmation.md)
- [Управляемый direct-вход, PHONE:2 и общий client relay](phone-access.md)
- [Первый импорт папки данных, синхронный граф и ленивый Go maintenance](early-data-home-imports.md)
- [Установка и обслуживание в Linux, офлайн-ZIP, .deb и проверка кандидата](lightweight-installer.md)
- [Darwin: проверка сервера, владение сессией Go-раннера и допуск обновления](darwin-process-identity.md)
- [История автономного установщика: потоковый хвост архивов, ограничение postject и проверка ELF](installer-archive-tail.md)
- [Подписанный канал сайта, защита от отката и подготовка справки RU/EN без SSH](site-release-channel.md)
- [Ручной выбор full/skip, причина, identity и запись решения в выпуске](release-test-selection.md)
- [Выбор установщиков и APK из dev, репетиция семи целей, переход на Qt и эмулятор](release-workflow-validation.md)
- [Stable из проверенных исходников: полный run, проверка пакетов и сверка Git-дерева](release-validation-reuse.md)
- [Фоновый реестр исполнителей, полный набор параметров при записи и порядок проверки сброса](providers-background-read.md)
- [Сборка на экране меню, отмена, итог и полный журнал](cli-build-interaction.md)
- [Пустой вызов CLI: меню или справка, открытие окна только по явному действию](cli-default-command.md)
- [Терминальное меню CLI: группы сборки, цели дистрибутива, папка dists и уборка](cli-terminal-menu.md)
- [Инвентаризация артефактов, расчёт по категории в ctl, защита папок запусков и кэша Node](artifacts-cleanup.md)
- [API хранилища для Qt и ctl, занятость, замер и расчёт уборки по действию и возрасту](storage-cleanup.md)
- [Настройки хранения, автоочистка прерванных ходов, резерв и квоты проектов](project-storage.md)
- [Оформление Go-меню: тёмная палитра, подменю, адаптация к размеру](cli-menu-rendering.md)
- [Общие экраны консоли: выбор, подтверждение, скрытый ввод и прогресс](cli-terminal-screens.md)
- [Распознавание и запуск ранее собранных переносимых комплектов](portable-bundle.md)
- [Каталог плагинов: автоматический выбор сайта и закрытый локальный API](../plugins/plugin-marketplace.md)
- [Сборка из исходников и авторизованная установка Harness через сервер](ctl-build.md)
- [Сборка Qt из меню Linux checkout, локальный CMake, запуск окна и сервера](ctl-build.md#настольный-qt-клиент)
- [Qt для Android в меню сборки и отдельной команде, папка dists и ошибки](ctl-build-apk.md)
- [Явный выбор сервера после сборки и проверка сохранённого пути](build-server-selection.md)
- [E0 без baseline: функциональные ворота, cold-порог и приватный HOME независимо от umask](server-binary-smoke-baseline.md)
- [Выбор ELF, SEA или исходников в Qt и восстановление прерванного выбора](server-binary-desktop.md)
- [Сервер одним ELF: I/D/R, argv, launcher, приёмка и действия владельца](server-binary.md)
- [Установка, private receipt и откат серверного ELF](server-binary-install.md)
- [Независимая установка сервера и внешних исполнителей](server-executor-install-guard.md)
- [PATH одиночного ELF: пользовательские CLI и nvm без ссылок](server-binary-path.md)
- [Go-фабрика, сборка, привязка попыток и завершение процессов профильных хуков](server-binary-factory.md)
- [Factory helpers, изоляция MiniMax Code в Docker, metadata и статус закреплённого запуска](server-binary-factory-helpers.md)
- [Host hooks DeepSeek и GLM в payload](server-binary-hooks.md)
- [Guard данных, внешние команды payload и выбор ELF Harness](server-binary-placement.md)
- [CJS payload и ленивый запуск приложения](server-binary-entry.md)
- [Ресурсы payload, документы маршрутов и пути установки](server-binary-paths.md)
- [Кэш payload, leases, чтение графа, перепривязка для арбитра и закрытие старых попыток](server-binary-cache.md)
- [Лишний `__pycache__` в поколении мешает подготовке сервера после запуска конвейера](stray-pycache-in-package.md)
- [Контракт metadata и CLI автономного сервера](server-binary-contract.md)
- [Внешний DeepSeek: опись SEA, обычный Node Factory и граница исходников](sea-deepseek-boundary.md)
- [Привязка полного приложения: TLS-сертификат, строка, QR и повтор потерянного ответа](device-pairing.md)
- [Версия API, заголовок, отпечаток общих контрактов и независимый сторож](api-version.md)
- [Отпечаток контрактов, опись инструментов и ресурсов справки, VERSION source-entry](source-metadata-checks.md)
- [Субъект устройства: реестр TLS-сокетов, приоритет авторизации и отзыв](client-device-principal.md)
- [Клиентский TLS-вход: явная настройка, scope, лимиты и изоляция отказов](client-listener.md)
- [Node SEA: готовый Linux-комплект, проверка, данные и ручной выбор версии](node-sea.md)
- [API пакетного сервера, TLS-вход и клиенты Qt](sea-unified-client.md)
- [Сборка ESM-помощников, проверка кэша npm, self-fork, worker ветки, TinyASR, медиа Qwen и Showcase](sea-helpers.md)
- [Состав серверного комплекта: ресурсы и PTY входа, production npm, native ABI и лицензии](sea-package.md)
- [Выпуск серверного SEA: Go-утилиты, опись обёрток, manifest, атомарная публикация и проверка архива](sea-release.md)
- [Обновление SEA-пакета: manifest status, ранние отказы и отделение source updater](sea-update-mode.md)
- [Пакет SEA и регистрация версии 3 для Qt](sea-desktop.md)
- [Запуск SEA, фазы LaunchAgent, проверка владельца перед остановкой](sea-launch.md)
- [Окружение SEA и проверка: пользовательский PATH, Python/npm и быстрый либо полный режим](sea-runtime-checks.md)
- [Изолированная SEA-приёмка: изолированная сеть, вход по ключу, каталог только для чтения и перенос](sea-isolation.md)
- [Отдельная приёмка SEA: сборка, полный slow gate, npm cache и коды отказа](sea-release-gate.md)
- [Зависимости SEA от хоста: системные библиотеки, Python, CLI и дополнительные runtime](sea-host-requirements.md)
- [Системные требования сервера, библиотеки Qt для .deb и CI, запуск AppImage без FUSE](binary-host-minimum.md)
- [Единая папка данных, резерв итогов чата, помесячные вложения, перенос, Qt на Android и копия обновлятора](data-home.md)
- [Сервер только API, собственное окно Qt, снимки и страницы плагинов](api-only-server.md)
- [Дочерний сервер Qt, назначение канала IPC, код 75 и журналы](desktop-owned-server.md)
- [Доступ приложения: локальный ключ, короткая сессия Qt и восстановление](desktop-only-access.md)
- [Единая команда: окно, запуск сервера со статусом JSON, связи посредников и защита хода агента](grigdesk-cli.md)
- [Локальный доступ: один HTTP-сокет и вход по ключу](loopback-access.md)
- [Удалённый доступ через посредника и его wire-протокол](../mobile/relay-deploy.md#wire-протокол-посредника) —
  основной HTTP остаётся на loopback; клиентский TLS-вход включается отдельно.
- [Авторизация и CLI-токен](authentication-and-cli-token.md)
- [Публикация ключа на диске, проверка UID и обмен на сессию](window-key.md)
- [Программная правка .env — только через общий писатель lib/envFile.ts](env-file-writer.md)
- [Проверка кандидата npm, переход с внешнего Harness и восстановление привязки](deepseek-binary-install.md)
- [Поставка Harness, сравнение версий-кандидатов, манифест и допуск GLM](deepseek-distribution-source.md), включая отдельный актив Windows
- [Обновление GrigDesk и сохранение отдельно установленного DeepSeek](deepseek-binary-update.md)

## Грабли

- [Зависший TCP DNS удерживает process.exit: нативный стек, повторение и границы диагноза](shutdown-dns-threadpool.md)
- [Версия продукта не закрепляется в host-скрипте: формат stable/dev и совместимость ELF](runtime-env-version-sync.md)
- [Ограничения отдельных бинарников, пути сервера и клиент Qt](portable-binary-layout.md)
- [Постоянный виртуальный вход helper исключает случайный путь staging из бандла](sea-helper-staging-comments.md)
- [«Встал агент», «упал прогон», «нет лимитов» — один корень: подсеть docker поверх VPN](docker-vpn-subnet-conflict.md)
- [Ворота VPN, проверка маршрута и сохранение из Qt](vpn-route-check.md)
- [Вход в GrigDesk: один пользователь, сессионная cookie, гард на ВЕСЬ /api](session-authentication.md)
- [Владельцы порта и сокета браузера, длинные пути данных и зависшая остановка](server-port-ownership.md)
- [Браузерный удалённый доступ снят; приложение использует отдельный туннель](remote-access-options.md)
- [Машинные переменные — .env в папке данных, общий для всех способов запуска](machine-environment.md)
- [Первичная настройка пароля снята](local-password-bootstrap.md)
- [Сервер — host-native, не контейнеризуется](host-native-runtime.md)
- [StartLimitIntervalSec=0 в юните GrigDesk — не украшение](systemd-start-limit.md)
- [Старт модуля не ждёт тяжёлых проб: лимит Fastify на плагин](plugin-start-timeout.md)
- [Повторный deploy/install.sh без флага включает автозапуск обратно](install-resets-autostart.md)
- [`node --watch` теряет импорт, на котором упал, и не поднимается после исправления](node-watch-lost-import.md)

## История решений

- [Обновление Local, Remote и Server](installed-release-updates.md) — версии компонентов при переходе
  с 0.2.0, совместимость API и подтверждение запуска Qt.
- [Общая настройка chatTitle и отдельный запрос названия чата](../chat/automatic-titles.md)
- [Среда профиля и сверка условий запуска с доски](../pipeline/qt-client.md#запуск-из-задачи)
- [Карта маршрутов и выбор текущей публикации или черновика](../pipeline/route-editor.md#просмотр-из-qt)
