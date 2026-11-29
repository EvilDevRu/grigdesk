# Устройство GrigDesk

Читай для выбора слоя, поиска общего кода, проверки сквозных контрактов и поддержки документации.

Слои, модули сервера, сквозные принципы и снятые решения.

## Контракты продукта

- [Удаление регистрации без удаления файлов и инфраструктуры](project-registration-deletion.md)
- [Фазы отказа удаления, исходная ошибка и безопасный повтор](project-deletion-failures.md)
- [Новые связи SSH/БД: строгая проверка внутри очереди регистрации](project-reference-validation.md)
- [Лицензия проекта: корневой MIT и лицензии сторонних компонентов](license.md)
- [Проекты и их репозитории](../guide/ru/projects.md)
- [Дополнительные runtime-контракты](../reference/runtime-contracts.md)

## Устройство

- [Руководство своего выпуска: безопасное чтение на Linux и macOS, API и оба языка в пакете](packaged-help.md)
- [Проекты и их репозитории — подробный контракт](projects-api.md) — пути фабрики и серверные области каталога.
- [Типизированные границы исполнителей и речи](typed-provider-speech-boundaries.md) — реестр, usage, плагины, оповещения и browser ports.

- [Поддержка документации: выборочное чтение, редакции RU/EN, актуальность и проверки](documentation-maintenance.md)
- [Публичный README: интеграции, сетевой установщик, офлайн-загрузки и английская справка](public-readme.md)
- [Правила контрибьютеров: английские коммиты и PR, примеры, шаблон и запрет трейлера соавторства](../../../CONTRIBUTING.md)
- [Общий потоковый codec payload ZIP](payload-archive.md)
- [Повторный захват каталога-блокировки после подтверждённой смерти владельца](directory-lock-recovery.md)
- [Единое приложение: оболочка, локальная труба и клиентский вход](unified-client.md)
- [Сохранённые старые имена: модуль переноса, чтение прежних данных и условия удаления](legacy-names.md)
- [Каталог общего кода: shared, контракт Harness, границы сред и инструменты](shared-code.md) — общий SEA-протокол отдельных CLI и граница аудиопакета voice.
- [Общая формула допуска GLM для сервера и установщика ELF](glm-compatibility-formula.md)
- [Общая конфигурация SEA, закреплённые Linux и Apple Silicon Node, подпись Mach-O](sea-build-assets.md)
- [Общий Go-модуль, сборка семи CLI и отдельная цель фабрики](go-utilities-build.md)
- [Учёт миграции на TypeScript: актуальная опись, снимок, совместимость и проверки](typescript-migration-state.md)
- [Типы чистых модулей web и локальных сторов](typed-pure-web-modules.md)
- [Типы и язык после объединения интерфейса](typed-web-i18n-integration.md)
- [Типы малых сетевых сторов и запуска web](typed-network-web-stores.md)
- [Отдельная среда AudioWorklet и компилируемый URL](typed-audio-worklet.md)
- [Типы компонентов web и проверки входящих данных](typed-web-boundaries.md)
- [Типы чата и живого конвейера](typed-chat-pipeline-boundaries.md)
- [Типы доски и карточки задачи: справочники, вложения и каталог запуска](typed-task-views.md)
- [Модули сервера (server/src/modules/)](server-modules.md)
- [Единая команда в bin/, сборка фабрики и проверка владельца при отмене dist check](bin-directory.md)
- [Слои](layers.md)

## Грабли

- [Никаких проектных хардкодов в коде](project-configuration-boundary.md)

## История решений

- [История: Перенос знаний из базы в файлы: происхождение и полнота исходного переноса](documentation-migration.md)
- [История: База знаний: как была устроена до переноса в docs/](knowledge-base-history.md)
- [История: Демо: удалено целиком](demo-removal.md)
- [История: Браузерный VS Code был и ВЫПИЛЕН: serve-web не видит git в worktree](browser-vscode-removal.md)

- [Подписанная опись, установка и процессное обновление](../server/installed-release-updates.md)
