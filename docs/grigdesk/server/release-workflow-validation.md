# Общий релизный рецепт и workflow

`.github/workflows/grigdesk-release.yml` запускается вручную и сохраняет граф
`plan → server/qt → build → verify → publish`. Full — умолчание; skip требует причины,
reuse — подтверждённого успешного полного запуска тех же исходников.
Failed/cancelled job не становится skipped. [Правила выбора](release-test-selection.md).

Флаг `desktop` после плана дополнительно запускает [установщики Windows и macOS](desktop-installers.md).
Эти артефакты остаются в Actions. Состав комплекта для публикации на сайт при этом сохраняется.

## Один исполняемый набор

Команды принадлежат `tools/releaseRecipe.json`, lifecycle — `tools/releasePipeline.mts`.
Server вызывает группы prepare-server,prepare-build,server; qt — prepare-qt,prepare-build,qt;
build — build. Локальный `grigdesk-ctl dist build` выполняет тот же рецепт последовательно
в отдельных снимках. Обычный быстрый `build` этого полного прогона не делает.

`tools/ci/run-qt.sh test` собирает Linux-клиент с тестами в одноразовом каталоге,
проверяет ядро Go, запускает CTest и [сценарии с HTTP-сервером](../testing/unified-client-checks.md).
В режиме `build` компилируется только цель `grigdesk-qt`.

Рецепт включает server, shared, guide, voice, routes, Qt и профильные installer/dist проверки.
Native warmup и проверка cache-root идут до серверных тестов. Node-тесты проходят через
сторож памяти с RSS 4096 MiB и concurrency 2; код выхода является воротами.
Независимые проверки заканчиваются после отказа соседней, упаковка блокируется.
SIGINT/SIGTERM фиксируют 130/143, timeout — 124; завершение child с 0 этого не отменяет.
Общий helper проверяет PID/starttime, дожидается TERM, затем KILL и подтверждения завершения.
Runner выполняет один обход дерева процессов за раз. Список сохраняет живых потомков
и исходную идентичность корня, чтобы история завершённых PID не увеличивала время отмены.
Чужие процессы не сигналятся.

Каждый запуск сохраняет отдельный журнал и pipeline receipt. При failure Actions выгружает
их через always. Задание Qt на Ubuntu пишет полный stdout и stderr в `qt-console.log` в том же
артефакте. В журнал Actions попадают последние 16 KiB. CLI передаёт код квитанции через
`process.exitCode` и даёт Node завершить цикл событий и дописать отложенный вывод.
RecipeDigest покрывает canonical recipe,
runner, environment, provisioning и общий код управления процессами. Full verify требует
успешных исходов всех обязательных server/qt стадий с этим digest: одного receipt сборки
недостаточно.

## Подготовка

Версия Node читается из `server/build/node-runtime.json`; локально проверяется SHA того же
архива и извлекаются собственные Node/npm. Установка зависимостей и прогревы заданы рецептом.
Серверный Chromium загружается через Playwright в окружении сервера.
Для клиента отдельная npm-установка не нужна. Одноразовый раннер вызывает
`tools/ci/prepare-release-qt.sh --disposable-environment` для Qt 6.10.2,
включая Qt Multimedia. На этапе приёмки тот же скрипт с дополнительным
`--runtime-only` ставит [системные библиотеки](binary-host-minimum.md) из общего
списка .deb без SDK. Локальная сборка использует установленный SDK.
Если в указанном SDK или в каталоге поставки есть Qt Multimedia, сборщик до создания
AppImage проверяет библиотеку, QML-модуль и наличие плагина воспроизведения.
Для стабильного выпуска обязательны Qt Multimedia и непустой плагин
`plugins/multimedia/libffmpegmediaplugin.so`. Если файл модуля или его цель
после раскрытия ссылки пусты, упаковка останавливается до сжатия образа.
В сборке канала dev без Qt Multimedia сохраняется режим без встроенного плеера.

`tools/ci/prepare-appimage-runtime.sh` сверяет SHA-256 загрузчика AppImage для текущей
архитектуры перед упаковкой. Сборку и пробу описывает [контракт выпуска](installed-release-updates.md).

Локальный кэш Go-модулей для релизных утилит создаётся с правом удаления владельцем
сборки. Для кэша, заданного через `GOPATH` или `GOMODCACHE`, действуют обычные права Go.
Go-фикстуры фабрики компилируют свои бинарники с кэшем тестового запуска. Если
`GOCACHE` не задан, они выбирают стандартный каталог кэша до подмены `HOME`.
Состояние, рабочие деревья и готовые бинарники каждой фикстуры остаются отдельными.

`tools/ci/provision-ubuntu.sh --disposable-environment` готовит одноразовую Ubuntu 24.04.
В среду входят Playwright Chromium для серверных тестов, AppArmor для bubblewrap
и unshare, CMake, Ninja, OpenGL и SquashFS. Отключение изоляции Chromium не считается
успешной проверкой. Doctor и локальная сборка не вызывают sudo.

Подготовка проверяет ffmpeg, ffprobe, ripgrep и импорт Pillow для генерации растровых
значков. Серверный рецепт использует локальные фикстуры. Интеграционные случаи
с настоящим Harness запускаются с явным путём к файлу вне обязательного CI.
Срок compiled status MCP для настоящего
route loop составляет 180 секунд при общем сроке случая 190 секунд.

Удаление .NET/GHC/CodeQL остаётся отдельным github-hosted шагом с явным guard;
на рабочую ОС оно не переносится. Перед native-набором нужно 16 GiB свободного места.
Doctor проверяет инструменты, sandbox, браузер, место и ограничения фактического хоста.
Для серверного рецепта доступность пользовательского systemd проверяется до нативных тестов.
Произвольная локальная ОС не объявляется эквивалентной облачному runner.

## Доверие по jobs

Checkout закреплён на github.sha. Plan проверяет identity, происхождение main и full/skip/reuse
до ключей. Server/qt не получают релизных полномочий. Build получает только ключ подписи,
создаёт свежие компоненты, маленький shell installer, helper.gz и индекс формата 3.
В stable build Linux x64 добавляет офлайн-.deb и ZIP, в dev собирает сетевой .deb.
Свидетельство решения и receipts входят в артефакт.

Verify скачивает точный artifact ID build и проверяет подписи, SHA, описи, identity,
поля .deb и побайтное совпадение встроенных файлов stable ZIP и .deb с сырым комплектом.
`verified-proof.json` содержит SHA и размеры трёх публичных файлов Linux x64 для release
и пустой `publicAssets` для dev. Proof выгружается отдельно с ID в `proof_artifact_id`.
Затем выполняются реальные пробы сервера и установка local/remote/server в приватных HOME/XDG.
Для проверки окна используется `--grigdesk-release-probe`. Клиент загружает QML
с платформой offscreen. Для Linux формата 3 инструмент `verifyInstallation.mts`
распаковывает AppImage через `--appimage-extract` в приватную папку каждой проверки,
проверяет, что `AppRun` остаётся в этом дереве, и запускает его без FUSE и X11.
Проба сверяет версию и идентификатор выпуска с планом.
Полноценную приёмку графического сеанса на целевой ОС выполняют отдельно.
В `tests/server/verify-built-release.test.mts` переменная `GRIGDESK_TEST_QT_RELEASE=1`
включает сборку настоящего AppImage и пробу через установленную команду в тестовом профиле.
Для локальной проверки можно передать `GRIGDESK_QT_PREFIX` и абсолютный путь
`GRIGDESK_QT_CMAKE`. Сборка использует собственные папки программы и данных.
Серверные проверки и внешние исполнители не зависят от запуска окна.

Прямой publish из release workflow доступен для dev. Для нового stable
регламент требует общий promote с отдельным proof. Publish получает SSH-ключ
после успешных проверок и повторяет preflight publisher.
Он переносит те же байты без сборки и подписи. Повтор публикации использует сохранённый
artifact id. Порты берутся из секретов, пустое значение заменяется на 22.
Origin сборщика и publisher согласован через RELEASE_SITE_PUBLIC_ORIGIN.
Локальные кандидаты с тестовым ключом не публикуются.

## Выбор платформ

В форме **Run workflow** доступны флаги `linux`, `linux-arm64` и `android`.
Можно выбрать Linux x64 отдельно или все три флага вместе для канала `release`.
Задание `plan` проверяет сочетание до доступа к полномочиям подписи.
Неполный комплект не выдаётся за общий стабильный выпуск.

## Общий стабильный комплект в Actions

`tools/stablePlatformRelease.mts` задаёт четыре целевые платформы и шесть файлов.
Для Linux x64 это сетевой установщик, офлайн-ZIP и .deb, для Linux ARM64 — офлайн-ZIP,
для Android — APK по одному на ARM64 и x86_64. Установщик Linux выбирает архивы
для своей архитектуры, а Android использует собственную упаковку и подпись.

Задания `linux_arm64_verify` и `android_verify` используют
`.github/workflows/grigdesk-stable-native.yml`. `stable_assets` принимает
только подтверждённые результаты того же запуска, связанные с точным планом.
Два выходных артефакта имеют имена `grigdesk-stable-downloads-<run>-1`
и `grigdesk-stable-proof-<run>-1`. У каждого собственный идентификатор.

### Контракт нативных сборщиков

- `tools/ci/buildStableNative.mts` получает цель, план и каталог сборки.
- `tools/ci/verifyStableNative.mts` проверяет готовый набор файлов без повторной подписи.
- `tools/ci/linuxNative.mts` проверяет нативный Linux ARM64, SHA коммита, номер
  запуска и отпечаток плана. В комплекте восемь файлов из `offlinePackageFiles`,
  включая три архива и программу обслуживания.

Входы нативного задания реализованы для Linux ARM64. Для Android они останавливаются
с `stable_native_adapter_missing` до появления сборщика и проверяющего для общего
плана. Собрать APK отдельно можно штатным мобильным рецептом. Его результат
сам по себе не даёт разрешения публиковать общий комплект.
## Продвижение кандидата

`grigdesk-promote.yml` принимает source_run_id, artifact_id, channel, version, commit и digest.
GitHub API подтверждает успешный release-workflow того же репозитория и принадлежность artifact
запуску. Скачивание идёт по ID, затем verify повторяется до SSH. Пакеты сохраняют
исходные канал и подпись. Publish по умолчанию выключен.

Stable publish с точного checkout из актуального `main` требует `stable_proof_id`.
CLI проверяет отдельный артефакт `grigdesk-stable-proof-<run_id>-1`, успешный job
общей подготовки, шесть записей о файлах и байты Linux из build ID. Второй допуск
публикатора сравнивает proof с подписанным Linux manifest. На историческом checkout
сохраняется inspect. Публикация historical stable из актуального workflow закрыта.

[Порядок выпуска](../../releases.md).

Сайт синхронизируется и публикуется владельцем после выпуска приложения.
Retention хранит две последние лёгкие версии канала, исключая исторические полные комплекты.
[Детали установщика и хранения](lightweight-installer.md).

## Проверка конфигурации

```sh
actionlint .github/workflows/grigdesk-{release,promote,stable-native}.yml
```

Профильные workflow/checks/validation тесты проверяют граф, команды, receipts и границы ключей;
процессные тесты runner проверяют настоящие exit/cancel/timeout. Live Actions, платный допуск GLM,
GUI на чистой VM и публикация требуют отдельного поручения владельца.

Проверки workflow в `tests/server/release-workflow.test.js` и
`tests/relay/release-workflow.test.js` проверяют ручной запуск без `push` и состав выпуска; они не заменяют
валидацию доступности контекстов GitHub Actions. Уведомления настраиваются отдельно
в [GitHub Actions notifications](https://docs.github.com/en/subscriptions-and-notifications/how-tos/managing-github-actions-notifications).
