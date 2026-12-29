# Сервер и доступ

- [Профили доступа исполнителей: приватные ревизии, восстановление и сохранение прежнего .env](../chat/access-profile-rules.md)
- [Чтение аудио и видео для клиента Qt с проверкой области чата](../chat/assistant-media-links.md)

Читай при изменении запуска, установки, доступа, поставки и конфигурации сервера.

Запуск и юнит, авторизация, переменные машины, сеть.

Схема приложения и двух входов описана в [устройстве единого приложения](../overview/unified-client.md).

Читай перед правкой: `server/src/app.ts`, `server/src/plugins`, `server/src/modules/auth`, `bin`, `deploy`.

## Устройство

- [Общая настройка chatTitle и отдельный запрос названия чата](../chat/automatic-titles.md)
- [Серверный Chromium для чата и этапов](agent-browser.md) — выбор режима, требования к порту,
  навигация и ручное управление из Qt.
- [Управление ворктри из Qt и проверка занятости перед удалением](../plugins/code-interface.md#управление-ворктри)
- [Чтение и запись UTF-8 по версии из редактора Qt](../plugins/code-interface.md#файлы-редактора-qt)
- [Проверка версии индекса перед коммитом из Qt](../plugins/code-review.md#подтверждение-коммита-в-редакторе-qt)
- [Серверные области каталога проектов и явное чтение архива](../overview/projects-api.md#жизненный-цикл)
- [Установка ретранслятора на VPS, прогресс передач, SSH, повторная проверка связи и восстановление службы](relay-setup.md),
  [локальная сборка и каналы dev и release](relay-setup.md#выбор-ретранслятора),
  [таймаут SSH и удаление остановленной попытки из списка Qt](relay-setup.md#клиенты-одного-задания).

- [Остановка до выхода ОС: независимые сторожа worker, потеря launcher, код 75 и поэтапный журнал](shutdown-watchdogs.md)
- [Изоляция исходящих интеграций: буферизованный HTTP, DNS для потоков и восстановление](isolated-statistics-fetch.md)
- [Предел попыток happy-eyeballs: переключение между IPv4 и IPv6 в сервере и Harness](network-family-attempt-timeout.md)
- [Ротация stdout/stderr, служебные события при выключенной диагностике и журнал окна](log-rotation.md)
- [Сжатие HTTP-ответов: выбор кодека, исключения для файлов и привязок, тумблер без перезапуска](http-compression.md)
- [Времена HTTP, ожидания, цикл событий, CPU и GC](runtime-performance.md)
- [Готовность API и фазы подготовки пакета, автоматического обновления схемы SQLite и восстановления результатов чатов и запуска триажа](startup-phases.md)
- [Режим допуска GLM при выборе npm-версии Harness](server-install-glm-mode.md)
- [Условная правка .env: сверка прежнего значения под очередью писателя](env-file-expected-value.md)
- [Исходный PATH/prefix и приватная проверка Bash для внешних CLI](user-cli-parent-environment.md)
- [Подтверждение TLS-привязки, готовность relay и диагностика отказов](phone-pairing-confirmation.md)
- [Управляемый direct-вход, PHONE:2 и общий client relay](phone-access.md)
- [Первый импорт папки данных, синхронный граф и ленивый Go maintenance](early-data-home-imports.md)
- [Shell-установщик, офлайн-ZIP и .deb для Linux x64, пути установки Apple Silicon и доверие dist](lightweight-installer.md)
- [Локальная сборка Windows x64 из Linux, офлайн-установка Windows x64 и ARM64, перенос чатов и приёмка](windows-offline-installation.md)
- [Darwin: владение сессией Go-раннера, закрытие прежнего канала и допуск обновления](darwin-process-identity.md)
- [История автономного установщика: потоковый хвост архивов, ограничение postject и проверка ELF](installer-archive-tail.md)
- [Подписанный канал сайта, защита от отката, офлайн-приёмка и справка RU/EN](site-release-channel.md)
- [Ручной выбор full/skip, причина, identity и запись решения в выпуске](release-test-selection.md)
- [Release workflow, офлайн-трасса, подготовка Go-модулей, Keychain, mTLS и нативная приёмка](release-workflow-validation.md) — [ограничения выпуска для Android и Linux ARM64](release-workflow-validation.md#ограничения-полного-выпуска).
- [Stable из проверенных исходников: полный run, проверка пакетов и сверка Git-дерева](release-validation-reuse.md)
- [Фоновый реестр исполнителей: бюджет 1,2 с, сохранение карточек при переименовании, wait и refresh](providers-background-read.md)
- [Сборка на экране меню, отмена, итог и полный журнал](cli-build-interaction.md)
- [Пустой вызов CLI: меню или справка, открытие окна только по явному действию](cli-default-command.md)
- [Терминальное меню CLI: группы сборки, цели дистрибутива, папка dists и уборка](cli-terminal-menu.md)
- [Уборка через ctl, выбор завершённых и прерванных запусков, сборок, подтверждение, инвентаризация и блокировки](artifacts-cleanup.md)
- [Хранилище GrigDesk, общий сервис окна и ctl, учёт по проектам и отчёт автоочистки](storage-cleanup.md)
- [Выбор запусков по чатам, оценка общих блоков, проверка копий, сроки хранения и квоты](project-storage.md)
- [Оформление Go-меню: тёмная палитра, подменю, адаптация к размеру](cli-menu-rendering.md)
- [Общие экраны консоли: выбор, подтверждение, скрытый ввод и прогресс](cli-terminal-screens.md)
- [Переносимая папка: свежая сборка, архив, первый запуск и меню](portable-bundle.md)
- [Каталог плагинов: автоматический выбор сайта и закрытый локальный API](../plugins/plugin-marketplace.md)
- [Сборка из исходников и авторизованная установка Harness через сервер](ctl-build.md)
- [Сборка Qt из меню Linux checkout, локальный CMake, запуск окна и обработка его завершения](ctl-build.md#настольный-qt-клиент)
- [Android APK в меню сборки и отдельной команде, папка dists и ошибки](ctl-build-apk.md)
- [Полная сборка привязывает окно к новому серверу при следующем запуске](build-server-selection.md)
- [E0 без baseline: функциональные ворота, cold-порог и приватный HOME независимо от umask](server-binary-smoke-baseline.md)
- [Выбор ELF/R/source и владение preparation в окне](server-binary-desktop.md)
- [Сервер одним ELF: I/D/R, argv, launcher, обслуживание истории, приёмка и действия владельца](server-binary.md)
- [Установка, private receipt и откат серверного ELF](server-binary-install.md)
- [Независимая установка сервера и внешних исполнителей](server-executor-install-guard.md)
- [PATH одиночного ELF: пользовательские CLI и nvm без ссылок](server-binary-path.md)
- [Go-фабрика, сборка, сохранение привязки попыток и владение процессами](server-binary-factory.md)
- [Factory helpers, изоляция MiniMax Code в Docker, metadata и статус закреплённого запуска](server-binary-factory-helpers.md)
- [Host hooks DeepSeek и GLM в payload](server-binary-hooks.md)
- [Guard данных, внешние команды payload и выбор ELF Harness](server-binary-placement.md)
- [CJS payload и ленивый запуск приложения](server-binary-entry.md)
- [Ресурсы payload, документы маршрутов и пути установки](server-binary-paths.md)
- [Кэш и закрепление запуска, проверка прав Windows, чтение графа и закрытие старых попыток](server-binary-cache.md)
- [Лишний `__pycache__` в поколении ломает prepare и установку окна; источник — юниты конвейера](stray-pycache-in-package.md)
- [Контракт metadata и CLI автономного сервера](server-binary-contract.md)
- [Внешний DeepSeek: опись SEA, обычный Node Factory и граница исходников](sea-deepseek-boundary.md)
- [Привязка полного приложения: TLS-сертификат, строка, QR и повтор потерянного ответа](device-pairing.md)
- [Версия API, заголовок, отпечаток общих контрактов и независимый сторож](api-version.md)
- [Карта маршрутов и выбор текущей публикации или черновика](../pipeline/route-editor.md#просмотр-из-qt)
- [Среда профиля и сверка условий запуска с доски](../pipeline/qt-client.md#запуск-из-задачи)
- [Сверка попытки и порта при закрытии конвейера из Qt](../pipeline/qt-client.md#закрытие-конвейера-и-снос-стенда)
- [Отпечаток контрактов, переменные хоста, опись helpers и VERSION source-entry](source-metadata-checks.md)
- [Субъект устройства: реестр TLS-сокетов, приоритет авторизации и отзыв](client-device-principal.md)
- [Клиентский TLS-вход: явная настройка, scope, лимиты и изоляция отказов](client-listener.md)
- [Переход на GrigDesk: подготовка, brandMove, журнал, откат и второй этап](brand-migration.md)
- [Node SEA: Linux-комплект с worker истории, проверка, данные и ручной выбор версии](node-sea.md)
- [SEA и единое приложение: труба UI, TLS-вход, устройства и общий модал настроек](sea-unified-client.md)
- [Сборка ESM-помощников: контекст, self-fork, worker истории чатов, worker ветки, медиа Qwen и Showcase](sea-helpers.md)
- [Состав серверного комплекта: ресурсы и PTY входа, production npm, native ABI и лицензии](sea-package.md)
- [Выпуск серверного SEA: Go-утилиты, опись обёрток, manifest, атомарная публикация и проверка архива](sea-release.md)
- [Обновление SEA-пакета: manifest status, ранние отказы и отделение source updater](sea-update-mode.md)
- [Окно с SEA-сервером: descriptor v3, выбор пакета, профили и возврат](sea-desktop.md)
- [Запуск SEA, фазы LaunchAgent, проверка владельца перед остановкой](sea-launch.md)
- [Окружение SEA и проверка: пользовательский PATH, Python/npm и быстрый либо полный режим](sea-runtime-checks.md)
- [Изолированная SEA-приёмка: закрытый checkout, host Node stub, ход и ответ в истории, read-only R и перенос](sea-isolation.md)
- [Отдельная приёмка SEA: сборка, полный slow gate, npm cache и коды отказа](sea-release-gate.md)
- [Зависимости SEA от хоста: системные библиотеки, Python, CLI и дополнительные runtime](sea-host-requirements.md)
- [Требования к glibc, статическая сборка ретранслятора и libfuse.so.2 для AppImage](binary-host-minimum.md)
- [Единая папка данных, база, правила Git и резерв итогов чата, помесячные вложения, перенос, Android и копия обновлятора](data-home.md)
- [Сервер только API: встроенный интерфейс, снимки и страницы плагинов](api-only-server.md)
- [Дочерний сервер приложения: выход из Qt с ожиданием процесса, владение по IPC, код 75, обновление и журналы Qt и Electron](desktop-owned-server.md)
- [Доступ приложения: ключ, сессии, восстановление и авторизованная dev-проверка](desktop-only-access.md)
- [Единая команда: окно, запуск сервера со статусом JSON, связи посредников и защита хода агента](grigdesk-cli.md)
- [Локальный доступ: один HTTP-сокет и вход по ключу](loopback-access.md)
- [Удалённый доступ через посредника и его wire-протокол](../mobile/relay-deploy.md#wire-протокол-посредника) —
  основной HTTP остаётся на loopback; клиентский TLS-вход включается отдельно.
- [Авторизация и CLI-токен](authentication-and-cli-token.md)
- [Ключ локального окна: пути Linux и macOS, UID на Android и обмен на сессию](window-key.md)
- [Программная правка .env — только через общий писатель lib/envFile.ts](env-file-writer.md)
- [Проверка кандидата npm до переключения Harness и восстановление привязки](deepseek-binary-install.md)
- [Поставка Harness: точная версия npm, манифест и допуск GLM](deepseek-distribution-source.md)
- [Обновление GrigDesk и сохранение отдельно установленного DeepSeek](deepseek-binary-update.md)

## Грабли

- [Зависший TCP DNS удерживает process.exit: нативный стек, повторение и границы диагноза](shutdown-dns-threadpool.md)
- [Версия продукта не закрепляется в host-скрипте: формат stable/dev и совместимость ELF](runtime-env-version-sync.md)
- [Плоская папка бинарников: descriptor окна, корень установки, deploy и JSON](portable-binary-layout.md)
- [Постоянный виртуальный вход helper исключает случайный путь staging из бандла](sea-helper-staging-comments.md)
- [«Встал агент», «упал прогон», «нет лимитов» — один корень: подсеть docker поверх VPN](docker-vpn-subnet-conflict.md)
- [Ворота VPN при запуске и их независимость от маршрута к ретранслятору](vpn-route-check.md)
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

- [Установка и обновление](installed-release-updates.md) — Go maintenance, владелец AppImage, повтор до Stop и восстановление handoff
