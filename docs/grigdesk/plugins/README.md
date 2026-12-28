# Плагины

Читай при изменении API плагинов, установки пакетов и встроенных инструментов.

SSH, просмотр документов, «Код», стенды и песочницы, презентации.

Читай перед правкой: `server/src/modules/ssh`, `server/src/lib/ssh`, `server/src/lib/documents`, `server/src/modules/code`, `server/src/lib/sandboxes`, `server/src/lib/showcase`.

## Контракты продукта

Документация Studio3D поставляется самим плагином в `docs/README.md`. Ключи и протокол
Tripo остаются в ядре; библиотека, заказы, просмотр и экспорт принадлежат плагину.

- [Манифест v1: декларации, активация, иконки, галерея и несовместимость](manifest-v1.md)
- [Контракт автора пользовательского плагина: манифест, панель, серверное ядро, TS, установка и замена](author-contract.md)
- [Чувствительные файлы предпросмотра: объявленный код и метаданные пакета](plugin-sensitive-files.md)
- [Плагины: слоты, размещения и область](../guide/ru/plugins.md)
- [Плагин «Код»](../guide/ru/code.md)
- [Раздел «Песочницы»](../guide/ru/sandboxes.md)
- [Раздел «Презентации»](../guide/ru/showcase.md)
- [Плагин «Докер»](../guide/ru/docker.md)

## Устройство

- [Ветка единственного стенда: выбор, команды запуска, возврат на dev, журнал и защита агентов](code-branch-runtime.md)
- [Официальные пакеты: скрытие общих предупреждений при сохранении проверок и подтверждения](official-install-notices.md)
- [Git в фоне: fast-forward, fetch, завершение после закрытия панели и свежий tracking](code-git-notifications.md)
- [Read-only diff: исходные координаты, Worker, отложенный resize, настройки и навигация блоков](code-diff-view.md)
- [Проверка Git-изменений: fingerprints, частичный индекс, scoped actions и ignore](code-review.md)
- [Ресурсы фонового плагина во всплывашке исполнителя: JSON, переводы и отмена](server-provider-resources.md)
- [Включение, обновление и откат без перезапуска: собственный router, onClose и поколения ESM](plugin-hot-runtime.md)
- [Резервное обновление при следующем запуске: подтверждение, отмена и проверка до import](plugin-update-on-restart.md)
- [Общий git-установщик драйверов: отдельная политика пакета, цель, журнал и HTTP](driver-installer-policy.md)
- [Устанавливаемые драйверы БД: Git, SPI, возможности для Qt и recovery](db-engine-install.md)
- [Снос ручного стенда без журнала: явный выбор профиля и проверка владельца](manual-sandbox-removal.md)
- [Пакет типов: переносимые декларации, подключение, совместимость и пример TS/Vue](plugin-types.md)
- [Серверные сервисы core: проекты, единая среда с защищёнными путями, песочницы и model-only](plugin-core-runtime.md)
- [Сборка деклараций: файловые ссылки и видимая пометка служебных экспортов](plugin-types-declarations.md)
- [Модульные панели v1: фасады Vue/UI, контекст, ошибки и карта сборки окна](plugin-ui-modules.md)
- [Сервисы модуля v1: binary API, настройки, события, уведомления, intents и холодная загрузка чата](plugin-module-services.md)
- [Серверные оповещения: generation, snapshot, dedup/импорт прежнего seen, темы и RU/EN](plugin-notifications.md)
- [Отдельный background entry: boot без панели, готовность, retry и очистка эпохи](plugin-background.md)
- [Отзыв модуля после выключения в другом окне: каталог через общий SSE](plugin-module-catalog-sync.md)
- [Открытая модульная панель: ввод и подписки после восстановления связи оболочки](plugin-panel-reconnect.md)
- [Каталог сайта, происхождение и единый раздел плагинов](plugin-marketplace.md)
- [Единый каталог v1: история версий и изображения detail](catalog-schema.md)
- [Выбор сайта каталога, согласование снимков и изоляция DNS при отказе](catalog-failover.md)
- [Локальный резерв каталога: последний хост, каналы и ограничения HTTP](catalog-loopback-fallback.md)
- [Каталог и протокол Tripo: фасад, владельцы полей, цен, запросов и ответов](tripo-module-boundaries.md)
- [Границы установки: публикация, runtime lease и общие значения DTO](plugin-install-module-boundaries.md)
- [Установка из git: версии, проверка пакета, обновление, откат и восстановление](user-plugin-install.md)
- [Удаление пользовательского пакета: несовместимые пакеты, identity recovery и сохранение данных](user-plugin-removal.md)
- [Установка v1: проверка модуля, доверие, обновление и единый каталог](plugin-module-install.md)
- [Installer boot: пути, VERSION, SYSTEM, owner lock и recovery до import](plugin-install-boot.md)
- [Runtime lease, drain, объявленные входы v1, поколения модуля и строгий HTTP установки](plugin-install-runtime.md)
- [Сервис подготовки: владение Git/npm на Linux и macOS, managed update и rollback](user-plugin-install-service.md)
- [Замена папок: durable intent, identity resolver, cleanup и process-crash barriers](user-plugin-apply-recovery.md)
- [Подготовка npm: реальный offline fixture, изоляция config и durable state](user-plugin-npm-state.md)
- [Пакет до npm: метаданные Git, безопасные пути, manifest, lock graph и digest](user-plugin-package-validation.md)
- [Git-источник: точный тег, tree до checkout, закрытая конфигурация и NUL diff](user-plugin-git-source.md)
- [Команды подготовки: durable ACK, группы потомков и предел рабочего каталога](plugin-command-supervisor.md)
- [Плагины GrigDesk: встроенные включены по умолчанию, сохранённый выбор имеет приоритет](plugin-architecture.md)
- [Иконки плагинов: файл манифеста, резервный знак и единые размеры картинок и SVG](plugin-icons.md)
- [Runtime пользовательского плагина: загрузка, авторизация и границы долгих заданий](user-plugin-runtime.md)
- [Серверный набор ядра: возможности без ключей, изолированная сеть, identity flock, события и допуск](server-core-api.md)
- [Ошибки проверки настроек и серверных входов: собственные коды, HTTP 409 и точная причина](plugin-change-errors.md)
- [Документация пользовательского плагина: постоянное место docs/README.md, подсказка хода и право чтения (Qwen: read-only в песочнице, overlay в «Хосте»)](plugin-docs.md)
- [Источник рассказа: задача Б24, комментарий, нормализация и вход сборки](showcase-story-source.md)
- [Настройки роликов: начало работы, состояния компонентов и альтернативные голоса](showcase-settings.md)
- [Источник, подключение цели и начало работ: взаимный допуск, перепроверка пересъёмки и владельцы ответов](showcase-source-admission.md)
- [Просмотр документов, область чата и ссылки на папки запусков](documents.md)
- [Tripo API v3: каталог, uploads, пулы, ошибки, прайс и грабли форматов](tripo-api.md)
- [SSH-плагин: проверка ключа, таймауты транспорта, сессии, файлы и подтверждения](ssh.md)

## Грабли

- [Базы: даты, срез результата, профиль чтения, отмена и повреждённый аудит](db-human-query-pitfalls.md)
- [npm ci: ignore-scripts не закрывает запуск через project .npmrc](npm-install-config.md)
- [Параллельные записи журнала песочницы теряли общий временный файл на rename](sandbox-journal-concurrency.md)
- [«Сборка остановлена. locator.waitFor: Timeout…» у «Собрать ролик» = продолжение ждало каркас экрана, с которого предыдущая сцена ушла; страницы фичи не было в карте — теперь экраны находятся сами](showcase-scene-navigation.md)
- [Адрес стенда: прямой порт текущего хоста](sandbox-host-resolution.md)
- [Хост профиля в ссылках на стенд и локальная авторизация](sandbox-profile-host.md)
- [Выполненный прогон shared-профиля не уходил с экрана: закрывать было нечем](shared-run-dismissal.md)
- [Ролик презентации из одинаковых кадров = карта экранов профиля не знала фичи, а отказ записи спрятала цепочка](showcase-screen-discovery.md)
- [Чтение git из GrigDesk: diff HEAD — не вся правда, а не-ASCII путь приезжает байтами](git-diff-and-path-encoding.md)
- [«Код» замерзает на новом репозитории = тысячи файлов в индексе, все каталоги раскрыты](code-large-change-list.md)
- [SSH-плагин закрывается на каждой границе](ssh-access-boundaries.md)
- [Проверка изменений: ровные панели, компактные меню, просмотрено, замечания и выбор](code-review-ui.md)
- [Плагин «Код»: метаданные Git, чтение diff и частичного индекса по выбранному пути, вкладки и поиск истории](code-interface.md)
- [Создание и удаление Git-ворктри, занятость чатами и проверка реестра стендов](code-interface.md#управление-ворктри)
- [Запись файла по версии и права на запись в редакторе Qt](code-interface.md#файлы-редактора-qt)
- [Проверка индекса Git при коммите и генерации сообщения в Qt](code-review.md#подтверждение-коммита-в-редакторе-qt)
- [Плагин «Докер» — подробный контракт](docker-contract.md) и [панель Qt](../overview/qt-client.md#правая-панель-docker)
- [Плагины: слоты, размещения, уведомление об изменении и область](placements.md)
- [Раздел «Песочницы» — подробный контракт](sandbox-operations.md)
- [«Презентации» в Qt и веб-клиенте, голоса, таймлайн и монтаж без стенда](showcase-reference.md)
