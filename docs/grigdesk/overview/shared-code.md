# Каталог общего кода

Перед новой мелкой функцией проверь этот каталог и найди реализацию через `rg` по указанной
папке. Повтор во втором месте — повод сравнить входы, выходы, ошибки и крайние случаи и
вынести общую функцию. Если поведение уже есть в стандартной библиотеке среды, используй её.
Похожие функции с разными контрактами объединяются только с явным параметром или остаются
раздельными; совпадения текста недостаточно.

## Границы

- `shared/<область>/` — контракты и правила одной предметной области, общие для Node и браузера.
  Папка выбирается по владельцу на сервере; потребители не меняют принадлежность правила.
- `shared/lib/<тема>.ts` — мелкие функции без предметной области, доступные во всех средах.
- `shared/node/<тема>.ts` — общие функции только для Node. Браузер не импортирует их напрямую или транзитивно.
- `server/src/lib/` — серверные сервисы, права, файловое состояние, lifecycle и интеграции,
  которым не нужен общий контракт с другими пакетами.
- `client/core/` — подключение, состояние и данные разделов Qt на Go.
- `client/ui/` — страницы, общие элементы QML и переходы между ними.
- `tests/helpers/<тема>/` и `tests/*/helpers/` — фикстуры и поддержка тестов. Тестовые
  помощники не становятся зависимостью продукта и не кладутся в `shared/`.

Состояние конкретного окна живёт в клиенте. Общие структуры для Go и контракты
TypeScript должны согласовываться с API. Их совместимость проверяют примеры
в `tests/qt/` с настоящими ответами тестового сервера.

В `shared/` нет импортов собственного кода за его пределами и сторонних пакетов. Node built-ins
разрешены только в `shared/node/`; зависимости пакетов со своим `node_modules` передаются
параметром. Импорт общего модуля не запускает процессы, таймеры или файловые операции.
Синтаксис совместим со снятием типов Node: без enum, namespace и parameter properties.
`shared/package.json` сохраняет ESM-границу. Общего barrel на все области нет: потребитель
импортирует нужный модуль, чтобы не включать посторонние области в сборку.

## Клиент на Go и Qt Quick

Повторное использование между Linux и Android описано в [архитектуре клиента](qt-client.md).
В `client/core/application/registry.go` регистрируются разделы и их обработчики.
`internal/directory` задаёт правила каталога, `internal/navigation` собирает меню,
`internal/chat` хранит правила разговора. В `modules/chats/submit` определён порядок
сохранения и запуска. Транспорт, подписки SSE и привязка команд находятся в `platform/`.
В `modules/editor` находятся проверка области файловых запросов и привязка файлов хода
к рабочим копиям. Редактор и [конвейер](../pipeline/qt-client.md) используют
`internal/linechanges` для расчёта блоков различий и `ui/components/DiffRows.qml`
для их показа. В `ui/components/` модель `GitFileGroup` строит дерево из снимка Git,
`GitFileList` сохраняет прокрутку при сворачивании и показывает выбранный файл при смене вида.
`FileTreeRow` и `FileBadge` оформляют папки и типы файлов.
В `client/editor/` общая для документа и сравнения фабрика
`highlightSource` выбирает доступную подсветку по имени файла и теме окна.
`platform/connection` и `ui/state/Computers.qml` ведут выбор машины до входа и в шапке окна.
Для запуска службы на Linux `utilities/ctl/desktop` использует общие проверки установки и CLI.
Метод `installation.Executable.CommandContext` передаёт дочернему процессу уже проверенный файл.
Оболочка `client/ui/shell/` загружает страницы из `modules/`. Для повторного использования
служат каталог, события и фоновые операции в `state/` и готовый список `components/PanelList.qml`.
В строках лимитов и настройках исполнителей работает общий `modules/settings/AgentInstaller.qml`.
Он получает разрешённые действия из `internal/directory.Installation`, показывает план
в `AgentInstallDialog.qml` и следит за [операцией на сервере](qt-client.md#настройки-устройства-и-сервера).
У страницы с обычной шапкой используйте `PanelHeader.qml`. В собственной шапке
со вкладками или фильтрами берите заголовок `PanelTitle.qml` и блок кнопок `PanelActions.qml`.
Для правки на месте `EditableCaption.qml` переключает подпись и поле ввода.
Владелец передаёт отображаемый текст и редактируемое значение отдельно,
обрабатывает `submitted` и вызывает `finish()` после записи. Примеры есть
в [шапке чата](qt-chat.md#название-чата) и UI Kit.
Поле `Search.qml` выбирает между `fullHint` и `shortHint` по ширине надписи и сохраняет
полное имя для программ чтения с экрана. При `busy` вместо лупы появляется кольцо,
неподвижное при отключённых анимациях. Крестик очистки сохраняет прозрачный фон при
наведении и нажатии. У `StateMessage` надпись загрузки можно задать через `busyText`,
как в [поиске чатов](qt-chat.md#поиск-по-списку-чатов).
Для пустого списка с кнопкой сброса или повтора
используйте `EmptyList.qml`. Он размещает `StateMessage` и кнопку в доступной области.
`ListTab.qml` выводит вкладку с необязательными значком и счётчиком в проектах и SSH.
Владелец передаёт название, число и состояние выбора, а также обрабатывает нажатие.
В UI Kit пример переключает вкладки SSH с демонстрационными счётчиками.
В каталогах SSH и БД `SessionPicker.qml` группирует строки по проектам через
`groupByProject` и позволяет выбрать одну из нескольких сессий профиля.
`ConnectionGroup.qml` выводит заголовок с иконкой, счётчиком и отметкой проекта чата.
Ширина названия `titleWidth` позволяет совместить счётчик с колонкой каталога.
По умолчанию он стоит рядом с текстом. Состав и сворачивание группы задаёт каталог раздела.
В `client/terminal/` находятся
эмулятор, экран и связь с каналом терминала. В `platform/terminal` находятся обмен
байтами и размерами окна и консоль примера для выбранной машины, SSH и Docker.
Для вставки из буфера в терминал машины и Docker служит `components/TerminalPaste.qml`. Идентификаторы
сессий и маршруты проверяют сами модули. `client/feedReader.cpp` передаёт в Qt
пакеты подписок на изменения [чатов](qt-chat.md), журнал и статистику
[Docker](qt-client.md#правая-панель-docker). Модули реализуют `application.Feed`
с чтением следующего пакета и явной отменой ожидания.
В `ui/theme/` общая точка входа `Skin` связывает профиль, размеры, палитру и шрифты.
В `ui/components/` находятся кнопки, поля, списки, переключатели, уведомления и состояния.
`state/NotificationQueue.qml` различает активные записи и их всплывающие копии по ключу
версии. `components/NotificationCard.qml` размещает заголовок, текст и кнопки владельца
как в списке, так и в тосте. Их использует [очередь чатов Qt](qt-chat.md#оповещения-о-запросах-чатов).
Внутри модуля чатов `ChatRequestView` и `ChatRequestButtons` общие для оповещений
и карточки над полем сообщения. `ChatSshApproval` показывает
[команду SSH](qt-chat.md#разрешение-на-команду-ssh) через `ChatCommandPreview`,
остальные запросы используют `ChatRequestDetails`. В обоих местах `ChatRequestForm` использует
`ChatRequestOption` для выбора ответа. `ChatRequestFooter` закрепляет прогресс и действия
под прокручиваемыми вопросами. Черновики ответов хранятся в `ChatRequests`.
`ChatWheelHandler` обслуживает прокрутку ленты и областей карточки SSH.
Он дополняет штатную прокрутку Qt для тачпадов, передающих только смещение в пикселях без фазы.
`components/GrigDeskMark.qml` выводит [«Стрижа»](qt-client.md#окно) через `Glyph` в цвете
`Skin.colors.accent`. Градиент в `shell/WindowBar.qml` использует `Skin.colors.windowGlow`.
В шапке подключения `shell/DesktopLogo.qml` знак соседствует с надписью
`StartupWordmark.qml`. На заставке Linux используется только `StartupWordmark.qml`.
Мастер `client/brand/icon.svg` задаёт фон для Linux и Android отдельно от силуэта.
В заголовках и разделе «О клиенте» используйте `Qt.application.displayName`.
Разделы [Telegram и Входящие](qt-client.md#telegram-и-входящие) используют общую проекцию
`core/incoming`, подписку `state/InboxWatch.qml` и запись через `state/ChannelWriter.qml`.
В обоих разделах работают `components/IncomingMessage.qml`, `components/TelegramMark.qml`
и проверка адреса источника в `services/Format.qml`.
Карточка, создание задачи и редактор ролика используют общее поле `MultilineInput.qml`.
`platform/transport.Binary` передаёт бинарный ответ в рамках текущей сессии.
Для [презентаций](qt-client.md#презентации) `Stream` проверяет длину из карточки,
для [аудио и видео в чате](qt-chat.md#аудио-и-видео) `DownloadMedia` сверяет заголовок и размер.
Типы хранятся в `shared/chat/audioFormats.json` и `shared/chat/videoFormats.json`.
Чат и встречи используют общий плеер `components/MediaSurface.qml`,
`components/MediaSlider.qml` для ползунка и `Format.mediaTime` для времени записи.
Просмотр наборов изображений без модального слоя даёт `components/ImageGallery.qml`:
список кадров задаёт владелец, [черновик чата](../chat/qt-draft-images.md) открывает
панель над полем ввода. Из шапки, меню и компактной строки открывается
`modules/chats/WorkspacePicker.qml` с правилами выбора из `WorkspaceModel.qml`.
Компоненты `WorkspaceList.qml` и `WorkspaceRow.qml` отвечают за списки и строки всех трёх
вкладок. Репозитории и ворктри используют общий поиск и независимую прокрутку.
Примеры в `modules/settings/UiKit.qml` используют эти же компоненты.
В `ui/services/Commands.qml` собраны клавиши и их подписи, в `Format.qml` — местные
даты, время, экранирование подсказок и выделение ссылок и команд из сообщений.
`Format.binarySize` переводит байты в двоичные единицы для Docker и хранилища.
Подписи единиц и язык разделителя передаёт вызывающая панель.
`ui/services/DeviceProfile.qml` хранит один экземпляр `Profile` для окна подключения
и рабочего окна. Его настройки содержат в том числе акцент и язык устройства.
Карточка, доска и верхняя панель используют `Format.elapsed` для длительности сессии.
Он использует `Format.duration` для полных часов, минут и секунд. В отсчёте Codex
`ResetSummary.qml` выделяет полные сутки и передаёт остаток в `Format.duration`.
`ui/components/TimerValue.qml` отвечает за её моноширинную подпись в списке и шапке.
Доска, очередь конвейера и шапка окна используют `ui/services/RunStatus.qml` для подписей,
значков и цветов состояния. Оконный `ui/state/TaskRuns.qml` ведёт счётчики и индекс открытых
попыток по источнику и номеру. Он использует одно ожидание изменений через
`ui/state/PipelineWatch.qml` для всех трёх представлений.
`ui/components/ModelPicker.qml` и `ModelPickerState.qml` отвечают за группы, поиск
и избранное в чате и [настройках](qt-client.md#модели-в-настройках).
Ограничение `untrustedOnly` сужает исходный список до вычисления групп и результатов.
Чат, настройки и редактор исполнителя этапа используют `ui/services/RunnerLabels.qml` для подписей
усилия и скорости. Схема конвейера берёт там же режим ускорения для подсказки этапа.
Списки доступных значений определяют собственные каталоги исполнителей.
Правила добавления компонентов описаны
в разделе [Оформление](qt-client.md#оформление).
В Linux, Windows и macOS `shell/WindowChrome.qml` управляет перемещением, изменением размера
и кнопками главного окна, отделяемых инструментов и окна запуска.

## Области

| Папка | Содержимое | Среды |
|---|---|---|
| `chat/` | История и контекст чата, форматы записей, исполнители, модели и прогноз лимитов | Node, браузер, Go |
| `pipeline/` | Маршруты, граф, ожидание, активность задачи и каталог стадий | Node, браузер |
| `tasks/` | Собственные задачи, источник доски и полные ссылки задач | Node, браузер |
| `trackers/` | Контракты драйверов и полки задач с её снимками | Node, браузер |
| `inbox/` | Общий автомат входящих и источник GitHub Issues | Node, браузер |
| `telegram/` | Состояние Telegram, подключение и политика источников | Node, браузер |
| `media/` | Контракты встреч, файлов и обработки речи | Node, браузер |
| `studio3d/` | DTO capability поставщиков, поля, единицы цены и нормализация значений; продуктовый каталог принадлежит плагину | Node, типы SDK |
| `plugins/` | Общие контракты плагинов и установки, нормализация значений установки | Node, браузер |
| `hotkeys/` | Чистые нормализация, причины ограничений и canonical guard сочетаний | Node, браузер |
| `plugins/slots/` | Типы, имена и подписи слотов | Node, браузер |
| `plugins/code/` | Контракт плагина «Код» | Node, браузер |
| `plugins/db/` | Контракты подключений, сессий и результатов баз данных | Node, браузер |
| `plugins/docker/` | Контракт раздела Docker | Node, браузер |
| `plugins/documents/` | Контракт просмотра документов | Node, браузер |
| `plugins/sandboxes/` | Контракт стендов и песочниц | Node, браузер |
| `plugins/showcase/` | Презентации: сцены, цепочки, таймлайн, озвучка и синхронизация | Node, браузер |
| `plugins/ssh/` | Контракты SSH, сессий и доверия ключам хостов | Node, браузер |
| `runtime/desktopRuntime.ts`, `runtime/windowKeyPath.ts` | Описание локального сервера и путь ключа окна | Node |
| `i18n/` | Чистый переводчик, descriptors, каталоги RU/EN, LocaleSource и Intl; [История. контракт](../ui-history/interface-language.md) | Node, браузер |
| `browser/` | Типы команд, ограничения и доступ к [серверному браузеру](../server/agent-browser.md) | Node, браузер |
| `client/` | Подключение приложений: версия API, строка привязки, API оболочки | Node, браузер |
| `mobile/` | DTO и проверка публичных параметров задания установки ретранслятора | Node, браузер |
| `help/` | Корпус справки, ограниченный поиск, порционное чтение и контекстные ссылки | Node, браузер |
| `runtime/` | Папка данных, настройки, готовность, проекты, обновление и версии интерфейса | Node, браузер |
| `web-log/` | Контракты журнала, шаблоны API-маршрутов и уровни диагностики | Node, браузер |
| `lib/` | Независимые от области общие функции | Node, браузер |
| `node/` | Общие функции файлов, потоков и других Node API | Только Node |

## Общие модули

Для небольших HTTP(S)-ответов статистики используется `server/src/lib/isolatedFetch.ts`:
одноразовый Node, отмена с завершением процесса, 15 секунд и предел 2 МиБ.
Плагинам тот же транспорт доступен как `options.core.fetch`.

[Бюджет Harness]: ../chat/qwen-integration-boundaries.md#окно-контекста-и-лимит-ответа

| Модуль | Назначение |
|---|---|
| `server/src/lib/modelTokenLimits.ts` | `resolveModelTokenLimits` независимо выбирает проверенные окно и потолок ответа по приоритету источников. `openAiModelTokenLimits` читает записи OpenAI-совместимого `/models` |
| `server/src/lib/modelsDev.ts` | `readModelsDevCatalog` читает публичные данные провайдера по точному ID и адресу Chat Completions. Общий кэш объединяет запросы, при временном отказе сохраняет только лимиты |
| `qwen/catalog.ts` | Паспорт модели и уровни усилия. Лимиты из `tokenLimits.ts` и `modelTokenLimits.ts` |
| `qwen/tokenLimits.ts` | `qwenRequestBudget` задаёт [бюджет Harness] по лимитам модели, усилию и конвейеру |
| `server/src/lib/trackers/taskDiscussion.ts` | Адрес внешней задачи в чате, ограничения контекста и проверка версии исходной постановки перед запуском ([обсуждение](../chat/chat-task-actions.md)) |
| `server/src/lib/projects/profileRepos.ts` | Репозитории профиля для паспорта, рабочих папок и обновления Git при запуске ([источники путей](projects-api.md)) |
| `server/src/lib/chat/visionModel.ts` | Выбор vision-модели из живого каталога провайдера по `inputModalities`: первая чат-пригодная запись, без модели в UI |
| `server/src/lib/runnerState.ts` | `profileRunnerSpeed` проверяет скорость в настройках профиля и графе |
| `server/src/lib/chat/speed.ts` | `prepareChatSpeed` проверяет скорость до запуска, `applyChatSpeed` сразу применяет её к копии параметров исполнителя |
| `server/src/lib/chat/visionRoots.ts:chatVisionRoots` | Корни vision-инструмента: рабочая область разговора, вложения и только собственные артефакты запусков; общая папка артефактов прав чтения не даёт |
| `shared/node/windowsProtectedFiles.ts` | `readWindowsContainedBytes` читает через фабрику ограниченный префикс текста или весь [файл изображения](../chat/assistant-image-links.md) по проверенному дескриптору Windows |
| `shared/runtime/storageCleanup.ts` | Контракты [хранилища проекта](../server/project-storage.md), действия, выбор категорий, настройки машины и расчёт резерва для хода |
| `shared/node/storageFolders.ts` | Проверка и удаление тем и запусков по дескрипторам, учёт общих inode в серверном API, ctl и при автоматической очистке |
| `shared/node/artifactLocks.ts` | Блокировки сборок, проверка владельцев, исключения для файлов зависимостей и защита связанных ворктри |
| `server/src/lib/storageCleanup.ts` | [Общий сервис окна и ctl](../server/storage-cleanup.md), снимки, выбор категории, расчёт, проверка подтверждения, исполнение и журнал |
| `server/src/lib/storageBudget.ts` | Общая ревизия настроек машины и отдельных проектов, выдача резерва и контроль квот |
| `server/src/lib/qwen/workspace.ts:resolveQwenWorkspace` | Общая для адаптера и runtime проверка физических рабочих корней Qwen, сортировка и удаление повторов, отказ корня внутри скрываемых `.env`/`.qwen` |
| `server/src/lib/qwen/steps.ts:createQwenSteps`, `createQwenTextSteps` | Раздельные буферы участников, parent инструментов, id смыслового блока и однократный flush при границе/выходе; общий `foldChatSteps` отображает legacy-дельты по capability адаптера |
| `browser/serverBrowserContracts.ts` | Список серверных вкладок, снимки и закрытый набор действий человека из панели Qt |
| `browser/browserContract.ts`, `browser/browserActions.ts`, `browser/browserTool.ts`, `browser/browserLimits.ts` | Проверка адресов HTTP(S), допустимые действия, схема инструмента и срок простоя вкладок |
| `server/src/lib/browser/browserResult.ts` | Публичные коды отказов, поля ответа и проверка снимков для чата, CLI и MCP |
| `plugins/providerUsageResources.ts` | Проверка JSON-ресурсов фонового плагина, безопасных ссылок и собственных переводов для всплывашки исполнителя |
| `plugins/sandboxes/serviceHost.ts` | Проверка имени хоста стенда без схемы, порта и пути; профиль на сервере и ссылки в браузере |
| `chat/chatPermissionModes.ts` | Маркер явного выбора режима конкретного чата и server-owned action-матрица work tools |
| `pipeline/stageRunnerSettings.ts` | Строгие exact DTO редактора этапа и общая проверка пары model/effort | Node, браузер |
| `pipeline/arbiterConversation.ts` | StopIdentity, лимиты, строгий ответ арбитра, допустимые действия и отзыв решения. В истории есть автор и внутреннее решение ворот, отдельной команды клиента для него нет |
| `server/src/lib/executors/scopedDsh.ts`, `server/src/lib/deepseek/abortableOperation.ts` | Общий одноразовый профиль DSH для scoped triage и отдельного текстового model-only; proof, cleanup и отмена ожидания caller без остановки shared metadata probe ([контракт](../chat/dsh-model-only.md)) |
| `server/src/lib/mcpEnvironment.ts` | Окружение MCP: ACP-пары → объект, готовый объект без изменений; используют Kimi host и DeepSeek, пустое поле решает адаптер |
| `lib/errors.ts` | Строковый code, message с fallback и отдельное преобразование Error/String |
| `web-log/webLogContracts.ts` | `sanitizeWebLogError`: безопасные имена, категории и кадры ресурсов сборки до записи исключения |
| `lib/delay.ts` | Пауза с отменой самим signal.reason; обычная Node-пауза — node:timers/promises |
| `lib/text.ts` | UTF-16 границы, лексический порядок, текст unknown, URI и JSON Pointer |
| `node/payloadCache.ts` | Atomic extraction, package lock, полный verifier и kernel fingerprints; политика marker задаётся адаптером |
| `node/payloadArchive.ts` | Индекс и потоковая проверка ZIP; error и ZIP ports передаёт пакет |
| `node/files.ts` | ENOENT→null, временная папка, fsync; read-only modes готового дерева без обхода symlinks |
| `node/logArchives.ts` | Потоковый gzip, восстановление raw, импорт прежнего .1 и снимки чтения по inode |
| `node/rotatingLog.ts` | Общий Writable для stdout/stderr: ротация по размеру и пределы числа, возраста и объёма архивов |
| `tools/goReleaseUtility.mts` | [Сборка семи утилит на Go](go-utilities-build.md), включая ретранслятор, и проверка версии, платформы и среды выполнения каждого файла выпуска |
| `node/seaBuild.ts` | Имя архива Node, SEA config и потоковая загрузка; инструменты сборки остаются у пакетов |
| `node/nodeRuntime.ts` | Манифест Node 24, кэш архива с SHA-256, `SEA_FUSE`, защита файлов под контролем Git и атомарная публикация серверного SEA |
| `node/seaRuntime.ts` | Проверка готового R без boot: startup для окна, полный хеш для выбора пакета |
| `runtime/serverBinary.ts` | Чистый decoder публичной metadata одиночного ELF: identity, Node/ABI, capabilities, без приватного индекса |
| `node/serverBinaryRuntime.ts` | Пробы ELF, prepare/release и удержание preparation при запуске; [контракт launcher](../server/server-binary.md#launcher-ipc-и-кэш) |
| `node/packagedEnvironment.ts` | Окружение детей SEA: свой Node запасным, Python без pyc, глобальный npm вне R; с готовыми каталогами CLI — общий порядок PATH |
| `node/bundleLayout.ts` | Чтение квитанции и определение корня установки до загрузки конфигурации сервера |
| `node/cliPathOrder.ts` | Синхронный [порядок PATH packaged-запуска](../server/server-binary-path.md) без файлового discovery в раннем графе |
| `node/userCliPaths.ts` | Однократный поиск CLI: явный список, умолчания, nvm без shell rc; совместимый экспорт порядка PATH |
| `node/packageTests.ts` | Выбор *.test.mts и запуск пакетов Б24/DeepSeek через общий сторож памяти |
| `node/helpSources.ts` | Компиляция закрытого guide и проверка revision пакета справки |
| `lib/shellQuote.ts` | Один буквальный shell-аргумент для команд, включая транзакцию публикации |
| `plugins/ssh/sessionLabels.ts` | Одинаковые подписи SSH-вкладок в панели и подтверждениях чата |
| `node/hash.ts` | SHA256 байтов и потокового файла; отдельно короткий хеш JSON.stringify без канонизации |
| `node/factorySnapshotHash.ts` | Прежний fingerprint factory: SHA256 JSON с рекурсивной сортировкой ключей через localeCompare и сохранением порядка массивов; общий для сервера и pipeline |
| `node/deepSeekRelease.ts` | Manifest внешнего Harness, выбор платформы и сверка SHA-256 |
| `node/glmCompatibility.ts` | Прежняя формула compatibility GLM для сервера и установщика ELF |
| `node/installerArchiveTail.ts` | Потоковое размещение и чтение архивов за ELF установщика: подписанные размеры/SHA, O_NOFOLLOW и эксклюзивная копия |
| `node/binaryInstall.ts` | Общий протокол установщиков: O_NOFOLLOW copy/fsync, inode/SHA, uid/mode receipt, approved CAS и target lock; формат ELF, backup и admission задают потребители ([сервер](../server/server-binary-install.md)) |
| `node/readContainedText.ts` | Ограниченное чтение обычного текста внутри корня без вложенных симлинков; core API 2 и Showcase |
| `node/directoryLock.ts` | Mkdir-lock с PID/starttime, своим release, [повтором после reclaim](directory-lock-recovery.md) без ожидания и барьерами уборки |
| `node/artifactsCleanup.ts` | Явная возрастная уборка и узкая retention тестов DeepSeek: общие defaults, preview, lock/cache-защиты и отчёт |
| `node/artifactRemoval.ts` | Единый fd родителя для candidate lock/release, atomic quarantine и проверки inode удаляемого дерева |
| `runtime/nodeVersion.ts` | Общая чистая политика версий Node без чтения процесса вызывающего |
| `lib/objects.ts` | Проверки прототипа/массива и преобразования unknown; разные политики пустого значения |
| `lib/contractDecoders.ts` | Проверка сетевого JSON с выводом типов и ошибкой вызывающей области |
| `lib/canonicalJson.ts` | Сортировка ключей JSON для отпечатков; порядок массивов сохраняется |

Структуру, внешние зависимости и циклы между областями держит
`tests/docs/shared-layout.test.mts`.
Платформенные глобали общего кода проверяет рекурсивный сторож миграции.

Общие функции одной области не требуют нового межпакетного модуля. Проверка WAV и
атомарная публикация звука принадлежат `utilities/voice/internal/wav`.

## Выпуск и обычная установка

`shared/runtime/productReleaseVersion.ts` сравнивает X.Y.Z и X.Y.Z-dev.N отдельно от
stable-only v1 и plugin comparator. `installedUpdateContracts.ts` описывает компоненты,
версии и требования к API. Совместимость при переключении проверяет Go maintenance.
Проверки прежнего формата хранятся в `tests/fixtures/release-v2/`. Там собраны
запуск и откат версии 2, чтение её поколений, проверка источника выпуска,
блокировка установки и проверка архива приложения macOS.
Тестовый CLI распознаёт переносимый комплект в `tests/fixtures/legacy-ctl/cli/window.ts`.

Общие проверки канала и подписи, чтение установки и журналы расположены
в `shared/node`. `bundleLayout.ts` читает описание установленного выпуска
на раннем этапе запуска сервера. `installedServer.ts` проверяет владельцев,
активность и готовность к остановке. Подготовку и применение нового поколения
выполняет `utilities/maintenance/`. Окно для Linux собирает `tools/buildQtRelease.mts`.

См. [контракт обновления и границы приёмки](../server/installed-release-updates.md).
