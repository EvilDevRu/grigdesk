# Самостоятельная поставка DeepSeek

GrigDesk запускает один отдельно установленный автономный файл `deepseek`. Внутри находятся pinned worker Node,
Harness, web/ACP-мосты, native modules, плагин GLM и лицензии. Default и явный
`GRIGDESK_DEEPSEEK_BIN` принимают только совместимый ELF GrigDesk с metadata;
stock `dsh`, поиск в PATH и режимы `installed`/`external` не поддерживаются.

ELF собирает и публикует [grigdesk-dsh](../../../server/deepseek-distribution.json).
В GrigDesk откройте «Настройки → ИИ-исполнители → Исполнители → DeepSeek, GLM или Qwen → Обзор».
Все три карточки обслуживают один пакет `@grigdesk/dsh` и используют путь ELF,
возвращённый им через `current/deepseek`. Прежняя копия с квитанцией учитывается как внешняя. Команда `grigdesk-ctl deepseek install` открывает этот же план.
Во время загрузки и проверки кандидата новые ходы видят прежний ELF.
Успешная проверка разрешает пакету переключить `current`. При отказе выбор сохраняется.
[Обслуживание пакета](../server/deepseek-binary-install.md).

Распакованные ресурсы находятся в приватном `runtimes/deepseek/packages/<packageId>` папки
данных; home разговора — отдельно, `<runtimeHome>/chats/<sha256(chatKey)>`. Совместимые
A→B→A сохраняют сессию и память модели. Нечитаемый номер журнала вызывает новую сессию
с заметкой, сохраняя ленту; пропавший или повреждённый журнал даёт отказ. Старые homes до перехода на
ELF остаются на диске. Текущие запуски используют стабильный путь чата.

GLM допускается по metadata конкретного выпуска и серверной политике режимов/ревизий.
Совместимость с произвольным будущим upstream не обещается. Новый compatibility требует
выпуска с допуском нужного режима. Offline-проверки используют синтетические ключи.

Рабочий хост — Linux x64/glibc. Системный Node для Harness не нужен; shell, работоспособный
bubblewrap и средства управляемых команд по-прежнему нужны. Холодный запуск распаковывает
payload. Тёплый сверяет состав и fingerprints; `--verify` всегда считает полные хэши.
Пакет хранит скачанные версии для отката. Каталог кэша запущенных чатов
остаётся в папке данных GrigDesk.

Изолированная копия server/shared/engine с одним ELF выполняет DeepSeek и GLM с resume и
Factory metadata probe без source package, tools, upstream snapshot и legacy runtime tree.
Поведенческая граница закреплена `tests/server/deepseek-boundary.test.js`.
