# Что лежит в bin/: единая команда, агентские Go-утилиты, сервер, посредник и окно

В исходной копии сервер ставит `<корень>/bin/utilities` и `<корень>/bin` первыми в PATH
агента (`server/src/lib/cliPath.ts`). Тот же порядок использует `grigdesk_add_cli_paths`.
Исполняемые файлы в этих каталогах доступны агенту по имени. Раньше в `bin/` лежали `restart`, `release`, `launch`
и другие служебные скрипты: агент мог перезапустить сервер голым `restart`, а запрет в
профиле был записан по пути `bin/restart` и такой вызов не ловил.

| Файл | Зачем |
| --- | --- |
| `bin/utilities/ctl` | единая команда: окно, сервер, посредник, а также `desktop`, `tracker`, `pipeline`, `voice`, `mobile`, `release` |
| `bin/utilities/tracker` | задачи Б24 по имени для навыков и этапа SHIP фабрики: Go-бинарник из `utilities/tracker/`, вне git, до сборки отсутствует ([сборка](../b24/binary-cli.md)); ссылка `~/.local/bin/tracker` ведёт сюда |
| `bin/utilities/routes` | авторинг маршрутов: Go-бинарник 0755 из `utilities/routes/`, вне git; до сборки отсутствует ([сборка и команды](../pipeline/routes-cli.md)) |
| `bin/utilities/pipeline` | полный пульт конвейера: Go-бинарник из `utilities/pipeline/`, вне git; [команды, exact DTO и исходы](../pipeline/agent-cli.md) |
| `bin/factory` | локальный Go-кандидат из `utilities/factory/`, результат `grigdesk-ctl build factory`, вне git |
| `bin/utilities/voice` | ядро озвучки: Go-бинарник из `utilities/voice/`, вне git, до сборки отсутствует ([ядро озвучки](../media/voice-core.md)) |
| `bin/grigdesk-server` | автономный серверный ELF: 0755 после сборки, 0555 после установки; до установки отсутствует ([установщик и откат](../server/server-binary-install.md)) |
| `bin/grigdesk-server.grigdesk-server.json` | private SHA-квитанция серверного установщика, обычный файл 0600 |
| `bin/deepseek` | прежняя копия Harness, поставленная карточкой до npm-пакета: ELF 0755 или 0555, вне git; новая установка сюда не пишет, сервер выбирает её как внешнюю |
| `bin/deepseek.grigdesk-deepseek.json` | квитанция прежнего установщика DeepSeek, обычный файл 0600; только признак внешней копии, содержимое не читается |
| `bin/utilities/maintenance` | нативный helper для подписанной поставки |
| `bin/utilities/relay` | собранный посредник, вне git ([сборка](../mobile/relay-binary.md)) |
| `bin/qt-client/` | [Сборка Qt](qt-client.md#linux), включая `grigdesk-qt` и `libgrigdesk_core.so` |
| `bin/grigdesk.png` | иконка ярлыка и окна, создаваемая `client/brand/generate.py` |

В рабочих копиях после перехода на Qt могут остаться результаты прежних сборок,
включая `bin/grigdesk-app` и локальные настройки Android. Git продолжает игнорировать
их по точным путям. Сборка Qt и команда `open` не используют прежнее окно.

В папке исходников `bin/utilities/ctl build [all|server|qt|window|factory|apk]`
собирает выбранную цель. На Linux `all` запускает цепочки сервера, Qt
и Go-утилит. `window` означает `qt`. Отдельная цель `apk` собирает тот же клиент для Android.
Команда `bin/utilities/ctl open` запускает Qt. Сборка не перезапускает работающие
процессы. См. [порядок, кэш и отказы](../server/ctl-build.md).

В checkout `bin/utilities/ctl` появляется после явной сборки Go, как и остальные утилиты:

```bash
tools/build-go-utilities.sh "$PWD/bin/utilities"
```

`utilities/ctl/cmd/ctl` запускает команды из Go, а взаимодействие с окном и инструментами
разработки использует открытые входы в `deploy/` и `tools/`. Готовый файл требуется по
физическому пути. Например, `grigdesk-ctl pipeline` в checkout использует `bin/utilities/pipeline`,
а в регистрации — проверенный `current.server/bin/pipeline`.

`bash tools/server-sea-check` явно собирает прежний SEA-каталог и выполняет его изолированную
приёмку. Обычные `tools/release-check` и `tools/release` этот gate не вызывают:
[разделение путей выпуска](../server/sea-release-gate.md). Сборка и приёмка
[сервера одним ELF](../server/server-binary.md#сборка-и-приёмка) тоже выполняются отдельно.

Обычные команды пользователя — `grigdesk-ctl build qt`, `grigdesk-ctl build apk`,
`grigdesk-ctl release patch`. По пути, без единой команды, вызываются `tools/relay build`,
`tools/release-check`, `tools/upgrade-publish-contract` и `deploy/restart.sh`.

Allowlist каталога проверяется в `tests/docs/bin-layout.test.mts`.
Файлы Go могут отсутствовать до сборки. После сборки проверка допускает обычные исполняемые файлы.
Приватные квитанции серверного ELF и прежней копии Harness имеют права 0600.
Подписанная поставка выделяет собственные пути `server`, `control` и отдельный helper.

Harness обслуживается через [общий npm-пакет](../server/deepseek-binary-install.md).
