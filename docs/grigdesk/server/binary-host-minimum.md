# Системные требования Linux

## Приложение с Qt

Для клиента Qt на Linux x64 нужна glibc 2.34 и новее, для отдельного сервера достаточно
2.28. На Linux ARM64 общий минимум составляет 2.39. Индекс и скрипт установки получают
минимум сервера из `linuxGlibc` в `tools/installBootstrap.mts`. Сценарий `installBootstrap.sh`
проверяет архитектуру и версию glibc до загрузки. В режимах `local` и `remote` он
учитывает требования Qt. Для .deb их всегда учитывает `debDependencies`.

Приложение поставляется в AppImage. Для обычного запуска нужны графическая сессия,
доступ к `/dev/fuse` и `fusermount3` или `fusermount` в PATH. Закреплённый
[загрузчик Type 2](https://github.com/AppImage/type2-runtime/releases/tag/20251108)
поддерживает распаковку через `APPIMAGE_EXTRACT_AND_RUN=1`. Для этого нужны свободное
место и возможность запускать программы из временной папки. Приёмка использует
`--appimage-extract` и запускает `AppRun --grigdesk-release-probe` с платформой Qt offscreen.

Qt Quick, платформенные модули, QML и ядро Go находятся внутри образа. Системные
библиотеки OpenGL, EGL, XCB, XKB, Wayland, D-Bus, звука, шрифтов и сети перечислены
в `qtRuntimePackages` из `tools/linuxOfflinePackage.mts`. Этот список используют
сборщик .deb, проверка поля `Depends` и подготовка машин CI для обеих архитектур.
Графический стек и FUSE не нужны для отдельного сервера.

## Сервер и утилиты

Фактические зависимости отдельного ELF видны в `readelf --version-info` и `readelf -d`.
Требования отдельного сервера и ретранслятора могут отличаться от требований
полной поставки. Ограничения сборки сервера описаны в [формате ELF](server-binary.md).

[Ретранслятор](../mobile/relay-binary.md) для Linux x64 собирается на Go с `CGO_ENABLED=0`
в `tools/build-go-utilities.sh` и `tools/goReleaseUtility.mts`. У статического ELF нет
зависимости от Node.js или системной glibc. Это можно проверить командами
`file bin/utilities/relay` и `readelf -d bin/utilities/relay`.
[Мастер установки на VPS](relay-setup.md) отдельно проверяет glibc 2.28 или новее
и набор системных библиотек в `server/src/lib/mobile/relayDeployment/preflight.ts`.

Остальные зависимости возможностей (Python, OpenSSL, ffmpeg, браузер, CLI исполнителей)
перечислены в [зависимостях от хоста](sea-host-requirements.md).
