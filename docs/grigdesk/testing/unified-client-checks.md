# Проверка клиентов GrigDesk

Для ядра, CLI и сценариев окна используй [сборку с тестами](../overview/qt-client.md#linux).
Поставь `-DBUILD_TESTING=ON`. Переменная `BUILD` ниже содержит абсолютный путь к этой сборке.
При выполнении команд из корня репозитория подготовь зависимости сервера
через `npm --prefix server ci`. Для полного набора Qt служит `bash tools/ci/run-qt.sh test`.
Сценарий использует временный каталог, выполняет проверки Go без `-race`, затем CTest
и тесты с сервером. Вручную можно разделить шаги и включить детектор гонок.

Для повторения раскладки Linux из [Actions](../server/release-workflow-validation.md#подготовка)
проверьте через `fc-match 'Noto Sans'`, что система нашла именно Noto Sans.
Подстановка другого шрифта меняет ширину названий и высоту строк в узком окне.
Для проверки `client_version` нужна также системная библиотека PipeWire 0.3.
Запуск службы звука для этого теста не требуется.

```bash
go test -race -p=2 ./client/core/... ./utilities/ctl/... ./utilities/internal/installation/...
go vet ./client/core/... ./utilities/...
cmake --build "$BUILD" --parallel 3
ctest --test-dir "$BUILD" --output-on-failure
```

Для [проверок редактора](README.md#редактор-qt) после смены размера окна сверяйте положение
кнопки внутри ленты. В Qt Quick признак видимости может появиться до завершения раскладки.

В `qt_smoke sideMenus` при переходе из проектов к чатам заголовок уже может иметь
ненулевой размер на прежнем месте. Дождитесь, пока поле поиска, заголовок проекта
и вкладка активных чатов одновременно видны и идут сверху вниз без перекрытий.
Только после этой проверки снимайте панель `search-project`.

CTest запускает сцены Qt и проверяет состояние QML. Сквозные тесты соединяют
собранные приложения с локальными HTTP-фикстурами. Укажите все пути ниже.
Без `GRIGDESK_QT_TEST_CHAT` проверка общения двух окон через сервер будет пропущена.

```bash
NODE_TEST_MAX_RSS_MB=4096 \
GRIGDESK_QT_TEST_ROUTES="$BUILD/qt_routes_test" \
GRIGDESK_QT_TEST_CHAT="$BUILD/qt_chat_test" \
GRIGDESK_QT_TEST_TELEGRAM="$BUILD/qt_smoke" \
GRIGDESK_QT_TEST_SANDBOX_BINARY="$BUILD/qt_smoke" \
GRIGDESK_QT_PROJECTS_BINARY="$BUILD/qt_projects_test" \
GRIGDESK_QT_TEST_BINARY="$BUILD/qt_editor_test" \
GRIGDESK_QT_DOCKER_BINARY="$BUILD/qt_docker_test" \
GRIGDESK_QT_SHOWCASE_TEST_BINARY="$BUILD/qt_showcase_test" \
bash tests/run-node-tests-safe.sh --test --test-concurrency=1 \
  tests/qt/*.test.mjs tests/server/showcase-qt.test.mts
```

Для проверки [панели БД](../overview/qt-client.md#правая-панель-бд) на настоящей
локальной MySQL нужен работающий Docker с локальным образом `mysql:8.0.45`.
Передайте путь к `qt_smoke` только этому тесту. Без переменной тест пропускается.

```bash
NODE_TEST_MAX_RSS_MB=4096 GRIGDESK_QT_DB_BINARY="$BUILD/qt_smoke" \
  bash tests/run-node-tests-safe.sh --test --test-concurrency=1 tests/qt/database-server.test.mjs
```

Тест создаёт одноразовую базу в памяти, публикует порт только на loopback и поднимает
обработчики Fastify с тестовым чатом. Штатный клиент проходит вход, свойства, связи,
страницы, фильтр, вкладки, проверку SQL и передачу только отмеченных полей. Затем
проверяются отзыв, правка ячейки и конкурентное изменение. Контейнер удаляется
после прогона. Для снимков укажите каталог в `GRIGDESK_QT_SNAPSHOTS`.

Для проверки встроенной справки `qt_smoke guideReader` открывает оглавление,
поиск и настройки в демонстрационном режиме. Сквозной сценарий `guideFromChat`
требует `GRIGDESK_QT_TEST_CHAT` и `tests/qt/chat-server.test.mjs`. Он открывает
ссылку из сообщения через живой HTTP-обработчик справки тестового сервера.
Некорректный каталог, ограничение размера и отсутствие перевода отдельно
проверяет `go test ./client/core/modules/workspace -run Guide`.

Для раздела [«Хранилище»](../overview/qt-client.md#хранилище-в-настройках) служат
`go test ./client/core/modules/settings`, `tests/qt/tst_settings.qml` и сценарии
`qt_smoke settingsStorage settingsSections settingsPhone guideReader` в окружении
CTest. Первый сценарий с `StorageFixture` использует одноразовый HTTP-сервер
и синтетические цифры. Он проверяет отсутствие обхода при входе, отдельный замер,
отмену и подтверждение расчёта, возврат к неверной квоте и одну запись настроек.
С реальными каталогами приложения он не работает. Операции над временными деревьями
проверены [серверными сценариями](../server/project-storage.md#проверки).

Для Android сначала выполни `tools/mobile check`, затем `grigdesk-ctl build apk`.
Проверяй [APK для каждой ABI](../mobile/android-build.md) и отдельно
[работу на телефоне](../mobile/checks.md). Сборка APK не подтверждает
работу камеры, виджета, разрешений или локальной службы на устройстве.

## Рамка окна на компьютере

`tst_profile.qml` проверяет выбор рамки по идентификаторам платформ Qt для Linux,
Windows, macOS и Android. Этот тест можно выполнить на одном компьютере.

Профильные сценарии `qt_smoke` с окружением `chats` из CTest:
`windowChrome`, `resizeWithoutWindowManager`, `windowFramePreference`, `clientOnly`
и `automaticConnection`. Они проверяют кнопки и двойной щелчок, зоны захвата,
изменение геометрии при недоступной системной операции, узкую шапку, возврат инструмента
с прежним поиском, предпросмотр, отмену и чтение сохранённой рамки в окне запуска.

В оконной сессии проверьте отдельно перетаскивание за свободную шапку, изменение размера
за края и углы, сворачивание, разворачивание и восстановление, закрытие и возврат инструмента.
Повторите переключение рамки с открытым отдельным окном. Фиксируйте результаты отдельно
для Windows, Wine, macOS и Linux, поскольку системные операции выполняет оконная платформа Qt.

## Поставка и совместимость

Тесты прежних установок используют `tests/fixtures/release-v2/` и
`tests/fixtures/legacy-ctl/`. В частности, `tests/server/macos-app-archive.test.mts`
проверяет чтение архивов того формата. Поддерживаемые цели нового выпуска указаны
в [описании сборки](../server/release-workflow-validation.md).

Команды `npm --prefix server test` и проверка выпуска запускают
`tests/server/release-qt-build.test.mts` для проверки контракта сборщика Linux.
В `tests/server/verify-built-release.test.mts` тестовый AppImage распаковывает
`AppRun`, как при проверке пакета без FUSE. Тест проверяет три режима установки.
В [установленном выпуске](../server/installed-release-updates.md) проба
`--grigdesk-release-probe` должна запустить QML без реального профиля и вернуть
версию и идентификатор выпуска. Отдельно проверяй запуск, вход, смену машины,
повторное открытие и остановку собственного сервера. Проверка с подставным
исполнителем не подтверждает работу VPN, внешнего провайдера или физического устройства.
