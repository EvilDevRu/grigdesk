# Тесты и проверка

Читай при выборе тестовой среды, настройке фикстуры и диагностике ложного результата проверки.

Веб-тесты на happy-dom, Playwright и ловушки, из-за которых тест врёт.

Читай перед правкой: `tests`.

`bash tests/run-go-utilities.sh` собирает CLI во временном каталоге и прогоняет
HTTP, TLS, сигналы и синтетический синтез через сторож памяти.

Тесты [отдельного клиента Go и Qt Quick](../overview/qt-client.md) включают пакеты
`client/core/...`, проверку состояния в `tests/qt/` и сценарии окна через CTest.
Тесты Go контролируют границы импортов, пути экранов и подписки на события.
Привязку проверяют на общем наборе строк и временном сервере с взаимным TLS.
Сценарии запуска используют изолированные XDG и HOME, синтетическую установку и временный порт.
`tst_connections.qml` проверяет выбор машины, отказ при переключении и восстановление связи.
`TestViewStyles` проверяет литералы оформления, включая неявные размеры от 100,
и дубли базовых элементов QML. В `tst_style.qml` проверяются радиусы, контраст,
плотность, анимации, клавиши и форматы.
Сценарии `uiKit` и `styleProfile` проверяют предпросмотр, отмену, сохранение
после перезапуска и ограничение масштаба 150 % в низком окне. У каждого сценария
`qt_smoke` свой профиль. `reopen` сохраняет настройки и читает их новым движком.
Проверки геометрии ждут раскладки при запуске offscreen. Снимки включаются отдельно
переменной `GRIGDESK_QT_SNAPSHOTS`.

Отдельная группа CTest `docker` запускает `qt_docker_test`. Она проверяет док,
графики по выбранной записи, паузу и копирование журнала, доступ к терминалу,
подтверждение полного состава Compose при фильтре, перенос панели в отдельное окно,
остановку и повторный запуск, ресурсы и отчёт очистки. В `tst_docker.qml` проверяются
границы поиска по времени, отзыв подписки и защита от повторной команды.
В `client/core/modules/docker` временная сессия проверяет HTTP, потоки логов,
статистики и терминала, отмену и частичные отказы. В `TestRemoteDocker` временный
сервер требует сертификат клиента и проверяет прямое подключение. После снятия
выбора профиля прежний номер больше не открывает каналы. Реальный демон не требуется.

Для сквозной проверки после сборки Linux укажите путь к тому же тесту Qt.
Нужны зависимости `server/`. Временный Fastify подключает штатный модуль Docker,
выдаёт изолированную оконную сессию и подменяет только клиент Engine.
Проверяются журнал и сопоставление со статистикой, сведения, получение вывода
терминала, остановка проекта, удаление свободного образа без принуждения
и отчёт при частичном отказе очистки. Панель закрывается и открывается
во время удаления образа. Запоздалый список не должен возвращать этот образ.
Без переменной тест пропускается.

```bash
GRIGDESK_QT_DOCKER_BINARY="$OUT/linux/qt_docker_test" \
  bash tests/run-node-tests-safe.sh --test tests/qt/docker-server.test.mjs
```

В `tst_sandboxes.qml` проверяются состояния стендов, события и обработка ошибочных ответов.
В `qt_smoke` сценарий `sandboxNavigation` проверяет поиск, карточки и узкое окно,
`sandboxLifecycle` проверяет фоновый подъём и подтверждение удаления.
`sandboxEditor` проверяет смену рабочей копии с несохранённым файлом, `sandboxAppearance`
проверяет смену языка и темы. Для запуска через Fastify после сборки `qt_smoke`
и установки зависимостей сервера выполните команду ниже.
Тест создаёт временный ключ, локальный сервер, профиль со скриптами и реестр в каталоге
теста. Контейнеры и рабочие профили не используются.

```bash
GRIGDESK_QT_TEST_SANDBOX_BINARY="$OUT/linux/qt_smoke" \
  bash tests/run-node-tests-safe.sh --test tests/qt/sandboxes-server.test.mjs
```

Для лимитов исполнителей `TestUsageRequests` проверяет пассивное чтение и адресный
POST в изолированной сессии, а тесты `internal/directory` проверяют проценты,
балансы и свежесть. В `tst_providerUsage.qml` и `tst_usagePopup.qml` проверяются
отзыв запросов, пауза сервера, положение панели и повтор после отказа.
Сценарий `providerLimits` в `qt_smoke` открывает панель, обновляет строку демо
и проверяет прокрутку в окне 320×340 и масштаб 150 %. Обращения к реальным
аккаунтам, платные запросы и проверка на физическом устройстве в сценарий не входят.

Сценарий `resources` открывает шкалы CPU и RAM, проверяет узкую шапку, подписи,
закрытие панели, возврат фокуса и доступность кнопок окна при трёх активных операциях.
В `tst_resources.qml` проверяются минутная история,
порог нагрузки, смена порта, остановка опроса и восстановление после ошибки.
Тесты `TestResources*` в `client/core/modules/workspace` проверяют чтение снимка
по временной сессии, разделение ОЗУ и подкачки, выбор диска и неполные данные.

Сценарии `boardViews` и `boardActions` проверяют список и канбан одного набора задач,
узкое окно, поиск, создание и изменения в карточке. В `tst_panels.qml` раздельные ответы
драйверов проверяют частичный отказ, очистку старого владельца и уход до конца записи.
Дополнительно проверяются отметка в строке с одинаковыми номерами разных источников,
обновление выбранной колонки телефона и возврат к списку из тысячи задач без дат.
Неоднозначный ответ на отметку просмотра проверяется до повторного чтения ветки и
карточки. Число команд `seen` остаётся равным одному. Сценарий комментария удерживает
ответ до перехода на «Оценку» и проверяет пустое поле и недоступность отправки после
возврата в «Обсуждение». В `boardViews` окно 1200×800 при масштабе 110 % проверяет
сохранение последней колонки канбана при открытии и закрытии карточки после прокрутки.
Там же ввод с клавиатуры и сброс
фильтров проверяют очистку поля поиска. В QML-тестах проверяются также вертикальное
смещение колонки после обновления и переход к непустой колонке после фильтрации на телефоне.
Временный сервер Go проверяет маршруты, поколение, личные метки, полку и отмену SSE.

Сценарий `boardTimers` проверяет паузу и продолжение из чата без смещения кнопки,
сохранение черновика, переход к задаче, временную выборку в списке и канбане,
возврат поиска и размещение таймеров между лимитами и ресурсами при ширине 320.
В `runningInstallation` таймер приходит от временного HTTP-сервера. В `automaticConnection`
проверяются отключение паузы при обрыве связи и её возврат после повторного чтения.
В `tst_boardTimers.qml` проверяются доступное
имя счётчика при нехватке места, отмена чтений, однократная запись, срок продолжения
и расчёт времени свыше суток. В `tst_panels.qml` два источника с одним номером проверяют
адрес паузы и отказ от перехода к другому поколению. Тесты Go в `timers_linux_test.go`
проверяют контракт [сводки](../b24/task-timer-summary.md) и задачи без исполнителя.
Сценарии используют временные фикстуры и демоданные. Проверка на рабочем портале
и физическом телефоне в эти тесты не входит.

[Проверка серверного Chromium](../server/agent-browser.md#проверка) охватывает очередь,
параллельное открытие, вкладку сохранённого чата и этапа, смену проекта,
ручной ввод в Qt и продолжение после закрытия окна.

Тесты Qt проверяют раздельные фильтры, прокрутку, выгрузку экранов и фоновые операции.
Для Linux проверяются кнопки окна, смена рамки, её сохранение и повторное отделение панели.
Тесты `client/core/modules/ssh` проверяют на временном HTTP-сервере вход по ключу окна,
доверие ключу SSH, двоичное тело пароля, отзыв доступа, SSE и WebSocket.
В `qt_smoke` сценарии `terminalScreen`, `sshPanel`, `sshExchange`, `sshProfiles`
и `sshSessionLife` проверяют сетку, вход, обмен с чатом и жизненный цикл на примере.
В `tst_session.qml` проверяется отмена цитаты с сохранением вложений.

## Проекты Qt

`qt_projects_test` проверяет каталог, карточку, редактирование паспорта, импорт иконки,
навигацию в чат и редактор, узкое окно и подтверждения. Сценарий `manyCopies` проверяет
сортировку и фильтры на 11 папках, `layout` проверяет светлую тему и масштаб 150 %.
Для поиска сбоев первого открытия редактора запускайте `qt_projects_test navigation:demo`
несколько раз отдельными процессами. Для снимков укажите каталог в `GRIGDESK_QT_SNAPSHOTS`.
После [сборки Qt с тестами](../overview/qt-client.md#linux)
из корня репозитория запустите проверку с временным сервером.

```bash
GRIGDESK_QT_PROJECTS_BINARY="$OUT/linux/qt_projects_test" \
  bash tests/run-node-tests-safe.sh --test tests/qt/projects-server.test.mjs
```

Фикстура поднимает Fastify на локальном порту с временным ключом и создаёт
репозиторий с дополнительными рабочими копиями и профиль фабрики. Сценарий проверяет
статусы Git, переход в чат и редактор выбранной копии, конфликт ревизий, блокировку
архива по связям, восстановление и удаление тестовой регистрации.

Для правок модели и исполнителя используется штатный движок из `testFactoryBinary()`.
По умолчанию тест собирает его в одноразовой папке. В `FACTORY_TEST_BINARY` можно
передать путь к готовому бинарнику. После записи сверяются файлы временного профиля,
включая переменную, уровень усилий, скорость и резервного исполнителя.

## Видео в Qt

После сборки [клиента Qt](../overview/qt-client.md#linux) с `BUILD_TESTING=ON`
запустите `ctest --test-dir "$BUILD" -R '^(video|state)$' --output-on-failure`, где
`BUILD` указывает на каталог сборки. Группа `video` проверяет три шага встречи, узкое окно,
возврат из чата, поиск, выбор файлов, правки и явное подтверждение отправки.
Группа `state` включает сценарии очереди и потери подтверждения в `tests/qt/tst_video.qml`.

Сценарий `localRecording` создаёт короткую запись с помощью команды `ffmpeg` и загружает две части
через локальный тестовый сервер с изолированным профилем. С Qt Multimedia он проверяет декодирование
кадра и переход между частями. При отсутствии команды сценарий пропускается.
Тесты `go test ./client/core/...` проверяют потоковую передачу, форматы ответов, права и поколение
доски. Внешний трекер, оплачиваемая модель и доступ к файлам пользователя для этих проверок не нужны.

## Редактор Qt

`qt_editor_test` проверяет вкладки, ввод, несколько курсоров, историю отмены,
подсветку, сравнения, смену папки, перенос в черновик, файлы хода и узкое окно.
Для проверки LSP добавьте каталог с `qmlls` из Qt 6.10 в PATH и установите
`GRIGDESK_QT_TEST_QMLLS=1`. По умолчанию тест не запускает языковые серверы.

После сборки [клиента Qt](../overview/qt-client.md#linux) с тестами запустите
сквозную проверку из корня репозитория.

```bash
GRIGDESK_QT_TEST_BINARY="$OUT/linux/qt_editor_test" \
  bash tests/run-node-tests-safe.sh --test tests/qt/editor-server.test.mjs
```

Фикстура использует временный ключ окна и временный порт. Модуль кода Fastify
обслуживает зарегистрированный Git worktree с пробелом в пути. Проверяются обновление
чистого файла, конфликт версий, сохранение CRLF и BOM, перенос блока в индекс,
передача версии индекса, локальный коммит, поиск и сравнение ветки.
После закрытия окна сверяются байты,
состояние Git и неизменность основной копии. Без пути к бинарнику тест пропускается.

## Грабли

- [Порог переполнения подключений: реальные размеры сегментов вместо фиксированных 160 px](access-profile-overflow-geometry.md)
- [Тестовый конвейер: Bash/systemd, управляемый CLI, права проверяющего и аренды](../pipeline/stand-empty-editor-acceptance.md)
- [JVM смены маршрута: стандартное окружение, честный skip и обязательный Java-прогон](relay-route-jvm-launcher.md)
- [Happy-dom: отключённый CSS посылает преждевременный error](happy-dom-disabled-css-transport.md) — проверяемый HTTP receipt перед load/error.
- [Happy DOM: условие после :root применяется без проверки атрибута](happy-dom-root-selector.md)
- [Navigator.locks Node и удержанный ответ фикстуры окна](node-navigator-locks.md)
- [Happy DOM: первое несовпадение media не вызывает change без начального resize](happy-dom-media-initial-state.md)
- [Teleport: defer откладывает монтаж, но не смену назначения](teleport-defer-update.md)
- [Happy DOM: :root внутри media и проверяемая запись html:root](happy-dom-root-media.md)
- [Happy DOM: корневой touch-атрибут и устаревший computed style](happy-dom-root-attribute-cache.md)
- [Параметры test runner: concurrency перед списком файлов](node-test-option-order.md)
- [Happy DOM: старый computedStyle после изменения viewport и способ сбросить кэш](happy-dom-media-cache.md)
- [Режим HTML предпросмотра: doctype и ложный отступ формы](preview-document-mode.md)
- [Три описи browser-тестов: запуск, typecheck и снимок миграции](browser-test-inventory.md)
- [Native bridge и отложенные Vue runtime imports в типизированной mounted fixture](browser-viewport-types.md)
- [Timeout генерируемого child может скрывать SyntaxError](generated-fixture-syntax.md)
- [Готовность маршрутизатора перед повторной навигацией](router-ready-navigation.md)
- [Native-пробы режимов Codex: loopback, отсутствие CLI, очистка RPC и граница вложенной песочницы](codex-permission-mode-fixtures.md)
- [Изолированный Codex: необязательный вопрос при точном наборе host tools](codex-untrusted-optional-question.md)
- [Проверки Harness: локальные фикстуры и интеграция с явным ELF](deepseek-test-gates.md)
- [Источник поставки Harness: версия npm и совместимость манифеста](../server/deepseek-distribution-source.md)
- [Подтверждение установки: прежняя всплывашка тоже имеет role=dialog](provider-confirmation-target.md)
- [Проверки единого приложения и границы автоматической приёмки](unified-client-checks.md)
- [API Android в JVM-тестах: Files и checked JSONException](android-test-sdk-api.md)
- [Нормализованные поля в фикстурах песочниц](normalized-sandbox-fixtures.md)
- [Vue scoped CSS: :global с хвостом заменяет весь селектор](vue-global-selector.md)
- [Подмена Python os.open и очистка TemporaryDirectory через dir_fd](python-open-fixture.md)
- [Фикстуры трекеров и оболочки: external, удалённая собственная доска, транспорт и ApiError](tracker-dev-fixtures.md)
- [Loading-фикстуры: Pinia меток источника, точный выбор драйвера, порты App, настоящие хосты Docker/Доски и геометрия загрузки](tracker-loading-fixtures.md)
- [Снимок после recovery нового владельца для проверки повторного close установщика](installer-recovery-close-snapshot.md)
- [Арбитр: кнопка resume появляется раньше окончательного сообщения о запуске](arbiter-resume-observation.md)
- [Общий выбор в фикстурах: видимый список, native adapter, touch-площадка, видимый checkbox и required](select-fixtures.md)
- [Отказ запуска браузера оставляет Vite открытым](browser-fixture-startup-cleanup.md) —
  ранняя регистрация и закрытие браузера/Vite до удаления кэша и корня артефактов.

- [Замер press включает остановку драйвера, если HTTP-приёмник делит его Node event loop](chat-performance-isolation.md)
- [Унаследованный ELF меняет установку CLI-фикстуры после переноса helper-а](cli-helper-binary-environment.md)
- [Сроки загрузки Vite и действий Playwright, готовность форм после 401 и матрица реле](browser-navigation-timeout.md)
- [Типы тестов установки: реестр без UI, Fastify, опись выпуска и TCP-адрес фикстуры](provider-install-type-boundaries.md)
- [Изолированные HTTP-фикстуры чата: типы multipart и WebSocket без импорта приложения](http-fixture-fastify-types.md)
- [Source-фикстуры с установленным ELF и trusted файлы legacy /gate](source-runtime-fixtures.md)
- [Нативная приёмка Gate: неблокирующее чтение и отмена на FD контекста](../server/release-workflow-validation.md#доверие-по-jobs)
- [Зависимости потребительских тестов YAML и плагины из проверенного payload](source-runtime-dependencies.md)
- [Проверка допуска GLM на готовом ELF и отрицательные фикстуры](glm-release-admission-fixture.md)
- [Фикстуры GLM: smoke, изолированный CLI, model-only, команды и frozen admission](glm-smoke-mode-fixtures.md)
- [Родитель фикстуры в артефактах: создание и GRIGDESK_ARTIFACTS_DIR без пути машины](artifact-fixture-parent.md)
- [Реальный GLM: policy и home фикстуры вне системного tmp, скрываемого песочницей](glm-sandbox-fixture-root.md)
- [Короткий engine-фильтр может совпасть с именем checkout](engine-filter-path.md)
- [Временные папки тестов при явном TMPDIR, сторож с setsid на Darwin и предел Unix-сокета](node-guard-temp-root.md)
- [Transition-stub создаёт inert-предка Teleport-модалки в тесте фокуса](modal-transition-stub.md)
- [Фикстуры чистой установки: import closure, tracker, metadata и независимость от CI PATH/версии](clean-checkout-shared-sources.md)
- [Общий Node-модуль не должен попадать в браузерную программу типов по шаблону](shared-node-typecheck.md)
- [Суффиксы Vite в проверке путей и транзитивной границы shared/node](vite-import-suffixes.md)
- [Каталог инструментов не тянет Vue-панели; реестр компилируется с подменами](lazy-panel-imports.md)
- [Лишнее поле прошло схему Fastify: removeAdditional требует проверки propertyNames](fastify-extra-body-fields.md)
- [Единая команда: песочница, стабы, PTY, termios и ветки b24](cli-sandbox.md)
- [Проверка типов UI должна видеть импортируемые JS-сторы](ui-typecheck-js-imports.md)
- [Типизированные модули, Vite URL и lazy-компоненты в unit-загрузчиках](typed-vite-unit-loaders.md)
- [Сторожи исходника: TS, поколения трекера, baseline фильтров, квот и внешних stores](typed-source-contracts.md)
- [Проверка lazy-маршрутов учитывает многострочные объекты и связь пути с компонентом](router-lazy-route-checks.md)
- [ResizeObserver окна happy-dom нужно перенести в глобальное окружение теста](happy-dom-resize-observer.md)
- [Изолированный UI preview: область наблюдения Vite и доступ Chromium к loopback](isolated-ui-preview.md)
- [Electron проверяется в одноразовой сессии D-Bus и GNOME Keyring](electron-keyring-isolation.md)
- [Изолированное окружение Electron требует явного backend связки ключей](isolated-electron-password-store.md)
- [Изолированная сессия вернула 1 при PASS внутри = портал документов не снял FUSE-точку doc](isolated-session-doc-portal.md)
- [Локальное окно: наблюдение событий, запрет SW, настоящий вход и SSE](desktop-window-e2e.md)
- [Готовый пакет окна: spawn без inspector, fuses и постоянная шифрованная cookie](desktop-window-package.md)
- [E2E старта окна: ожидание local и входа, мягкий срок, изолированные фикстуры и выход](desktop-startup-e2e.md)
- [SEA GUI-фикстура: явный выбор местной машины до ожидания рабочего экрана](sea-desktop-fixture.md)
- [Горячая клавиша меню не срабатывает в тесте = Playwright не доводит клавиши до главного процесса Electron](electron-synthetic-keys.md)
- [Файл теста висит до таймаута = в Node остался открытый BroadcastChannel](node-broadcast-channel.md)
- [Сквозные фикстуры чата: завершение SSE, ожидание состояния и закрытие окна до сервера](window-store-fixture-close.md)
- [Версия шапки фикстуры фиксируется до нормализации store](chat-fixture-head-version.md)
- [Фикстуры чата: meta до boot, история, ACK окна и завершение очереди](chat-catalog-fixtures.md)
- [Очистка фикстуры: hooks, ChildProcess exit, Qwen Host до удаления home, dispose writer и фоновые ходы Telegram](node-test-hook-cleanup.md)
- [Проверка старта сервера использует своё состояние](boot-smoke-state-isolation.md)
- [Тест ждёт сигнал HTTP-фикстуры после отказа исходного хода](async-fixture-producer-failure.md)
- [Намеренное удержание хода расходует общий срок тестовой фикстуры](fixture-held-turn-deadline.md)
- [IPC-барьер может не удержать child до аварийной остановки](ipc-barrier-lifetime.md)
- [Порядок событий проверяется при доставке, а не после опроса](event-order-observer.md)
- [Точное время рендера зависит от подготовки стенда без фиксированных часов](wall-clock-render-fixture.md)
- [Офлайн providers: models/adapters, карточки с профилями доступа, native route и бюджет снимка](providers-offline-fixtures.md)
- [Веб-тест монтирует SFC дважды — а работает со сторами первого теста](sfc-store-isolation.md)
- [SFC-бандлы: переиспользование, ранний unmount и очистка дочерних emit Test Utils](sfc-bundle-memory.md)
- [Всплывашка открывается только в первом тесте файла = Vue запомнил document первого окна](vue-document-cache.md)
- [Модалка «не открылась» в веб-тесте = стаб Teleport работает только при NODE_ENV=test](teleport-test-environment.md)
- [Сторож, читающий текст задачи, ловит фикстуру, а не страницу](fixture-text-false-positives.md)
- [Тест прошёл по другой причине — правило не проверено вовсе](behavioral-test-coverage.md)
- [Импорты UI и node:test: полный набор экспортов подмены и настоящий routeProviders](view-stub-exports.md)
- [Проверки после перевода: подмены locale/Vue, URL справки, VPN DTO, DOM и heap](translated-ui-contracts.md)
- [Фикстуры App и настроек: lazy-модули, UI-фасад, stores и clientScope](settings-window-test-stubs.md)
- [Двойник dock store включает ограничение ширины](tool-host-test-store.md)
- [Однострочные пояснения функций прошли незамеченными = сторож читаемости видел только TS в web/](readability-guard-scope.md)
- [DOM equality: скалярные сравнения, старый снимок Android, AST-сторож и общий бюджет памяти](happy-dom-assert-memory.md)
- [Фоновый Bash может сделать проверку SIGINT ложно красной](background-sigint.md)
- [Пауза в TAP-выводе не доказывает зависание тестов](buffered-test-progress.md)
- [Замок полного прогона в папке данных, отдельный файл на рабочее дерево](full-suite-lock.md)
- [Playwright падает до первой спеки: в общем кэше нет ревизии chromium под версию проекта](playwright-browser-revision.md)
- [Перенаправленный XDG_CACHE_HOME прячет браузеры Playwright](playwright-xdg-cache.md)
- [Снимок миграции: удалённые файлы и пути тестовых фикстур](migration-inventory-snapshot.md)
- [Тест проходит из корня, но падает из папки своего пакета](package-test-working-directory.md)
- [Протокольные проверки трекера: отдельный пакет и его session/API-контракт](tracker-driver-package.md)
- [Нет соседнего пакета драйвера: skip; неверный явный путь: ошибка](tracker-package-skips.md)
- [Настройки роняют вкладку headless-проверки = нужен полный Chromium](headless-shell-settings-crash.md)
- [Живой замер production-сборки: посредник с CLI-токеном и что под ним не открывается](live-ui-cli-proxy.md)
- [Тест ждёт `OK`, а утилита пишет `ЦЕЛ` = вывод coreutils переведён на язык машины](coreutils-locale.md)
- [settings-modal-browser-fixture.md](settings-modal-browser-fixture.md) — изолированный стенд общего модала настроек.

- [Сданные GREEN/RED, проверки updater и закрепление снимка TESTS](release-update-stage-order.md)

- [Релизный рецепт, изоляция dependency cache от уборки тестов и установка](../server/lightweight-installer.md).

Серверные Qwen native/Host проверки и закреплённая CI-среда описаны в [workflow выпуска](../server/release-workflow-validation.md).
