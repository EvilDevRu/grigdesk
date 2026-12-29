# Выбор серверного SEA для окна

Здесь сохранён контракт прежнего каталога R и перехода с исходников.
Выбор одиночного ELF описан в [обзоре](server-binary.md) и [контракте v4](server-binary-desktop.md).

Обновлённое окно читает descriptor версии 3:

```json
{ "version": 3, "kind": "sea", "root": "/physical/release", "home": "/data/grigdesk" }
```

Версии 1/2 сохраняют прежний source-запуск. В v3 пути выводятся из раскладки:
сервер — `R/server/grigdesk-server`, Node для помощников — `R/runtime/node/bin/node`.
При выборе `bin/utilities/ctl desktop use-server /path/to/release`
проверяется пригодность каталога R. После успешной записи клиент Qt
может запускать этот сервер с родительским каналом. Окно загружает QML
из своих ресурсов независимо от расположения сервера.

Для возврата к исходникам используй `desktop use-source <root> --node <node>`
в рабочей копии. Сохрани прежнюю папку данных при смене сервера.
[Порядок записи и проверки](server-binary-desktop.md) общий с ELF.
См. [контракт сервера](sea-unified-client.md) и [испытание каталога](sea-isolation.md).
