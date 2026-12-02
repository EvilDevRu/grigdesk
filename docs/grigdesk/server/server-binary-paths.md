# Ресурсы payload и физическая установка

Контекст payload задаёт физические bundleFile и binary до загрузки приложения.
`createRuntimePaths` берёт ресурсный R от server/payload.cjs, Node от
R/runtime/node/bin/node, installationBin от физического внешнего ELF и installationRoot
от его родителя. Относительные пути отвергаются. Cwd и обычный process.execPath
не определяют R или I.

Source и прежний SEA сохраняют installationRoot=R, installationBin=R/bin.
Helper вычисляет R по собственному URL. Новый host-owned GRIGDESK_SERVER_BINARY
передаёт ему I; без этой переменной helper сохраняет прежний контракт SEA.
Окружение не переключает режим сборки на source. Ключ включён в HOST_ENV_SUFFIXES.

Документы чата маршрутов лежат в R/docs с исходными относительными путями.
Оба allowlist копируют набор из `shared/pipeline/routeAgentDocs.ts`. Payload проверяет
наличие этих файлов и границу каталога docs. Сервер отдаёт абсолютные пути от R, а
`routes` берёт из bin установки. В исходниках CLI лежит в `bin/utilities`.

[Контекст чата маршрутов](../pipeline/route-management.md) · [Авторинг](../pipeline/route-editor.md)
