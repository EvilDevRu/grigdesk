# Минимум системы для собранных файлов и окна

Проверенные сборки `grigdesk-server`, `b24` и `deepseek` динамически связаны
с glibc. По таблице символов (`objdump -T`) старшая требуемая версия — `GLIBC_2.28`,
для libstdc++ — `GLIBCXX_3.4.21`. Значит, на системе со старшей glibc ниже 2.28 они
не загрузятся; это нижняя граница, а не проверенный запуск на такой системе.

[Ретранслятор](../mobile/relay-binary.md) для Linux x64 собирается на Go с `CGO_ENABLED=0`
в `tools/build-go-utilities.sh` и `tools/goReleaseUtility.mts`. У статического ELF нет
зависимости от Node.js или системной glibc. Это можно проверить командами
`file bin/utilities/relay` и `readelf -d bin/utilities/relay`.
[Мастер установки на VPS](relay-setup.md) отдельно проверяет glibc 2.28 или новее
и набор системных библиотек в `server/src/lib/mobile/relayDeployment/preflight.ts`.

В поставке со скриптом Linux x64 окно `desktop/GrigDesk` собрано как AppImage.
Старшая версия символов glibc для Qt 6.10.2 в проверенном комплекте — `GLIBC_2.34`.
Системные зависимости Qt для X11, Wayland, OpenGL и звука перечислены в
`debDependencies` в `tools/buildDeb.mts`. Серверу без окна они не нужны.
Runtime AppImage не связан с libfuse статически,
а загружает `libfuse.so.2` через `dlopen` при старте. Без этой библиотеки AppImage
завершается до запуска окна, и при двойном щелчке человек не видит никакого сообщения.
На Ubuntu 22.04 и новее `libfuse2` (на 24.04 — `libfuse2t64`) по умолчанию не стоит.
Обход без установки пакета — флаг `--appimage-extract-and-run`: runtime распаковывает
образ во временный каталог и запускает его без FUSE.

Это поведение прежнего runtime: electron-builder 26.15.3 по умолчанию берёт набор
`toolsets.appimage: "0.0.0"` (legacy fuse2). Бета-наборы `1.0.2` и `1.0.3` ставят runtime
type2 от 20251108. Он ищет в PATH setuid-root `fusermount` или `fusermount3` и `libfuse.so.2`
не требует, но сам на распаковку при отказе FUSE не переходит: печатает «Cannot mount
AppImage» и завершается. Для небазовых наборов electron-builder также перестаёт по умолчанию
добавлять `--no-sandbox` в desktop entry, поэтому запуск окна с ними проверяется отдельно.

Остальные зависимости возможностей (Python, OpenSSL, ffmpeg, браузер, CLI исполнителей)
перечислены в [зависимостях от хоста](sea-host-requirements.md).
