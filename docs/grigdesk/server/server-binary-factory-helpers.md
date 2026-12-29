# Factory helpers и статусный протокол payload

В helper catalog зарегистрированы deepseek-runtime-info и factory-status-mcp как script,
deepseek-runner — как main с сохранением runDeepSeekFactory. Main helpers также экспортируют
объявленные bindings. Прямой source guard runner не использует top-level await, поэтому
тот же wrapper можно включить в CJS verification graph без второго запуска CLI.

Compatibility manifest выпускает script import wrappers прежних путей
server/scripts/deepseekRunner.mts и deepseekRuntimeInfo.mts только в staging.
Настоящий Bash runner вызывает probe/catalog через эти wrappers в перенесённом R с пробелами.
Metadata не требует prompt или API key; host contract включён в ресурсы поставки.
Packaged wrapper по умолчанию выбирает binary, без отсутствующего source distribution marker.

Вложенный status MCP выбирается через helperCommand: R/runtime/node/bin/node и
R/server/runtime/helpers/factory-status-mcp.mjs. Env whitelist сохраняет только статусные
поля, включая FACTORY_LOOP_ROLE; ключ провайдера туда не передаётся.

Stage_result принимает nextStage:boolean, stageClosed:string[] и stageSummary:string.
FactoryStatusBoundaryArgs проверяет полный failed result ведущего lead, список закрываемых id
и однострочный summary. Обычный result сохраняет пустые дополнительные argv.
Поля передаются отдельными argv без shell, наряду с findings/deferred/anchors/reviewed.
Hook marker и authority CAS остаются отдельными проверками.

Собранный MCP проверен на настоящем route loop: пять передач, три границы стадий,
закрытие находки исполнителя и выход на gate_accept. Source status-request consumer
применяет deferred requests настоящим run-state writer; неверный token, старый epoch
и чужой run-id сохраняют active record. Сама постановка deferred request не означает,
что authority уже приняла результат.

Helper `factory-runner-models` собирает metadata конвейерных моделей и индивидуальных
уровней effort без model call и записи реестра чатов. Совместимый wrapper
`server/scripts/factoryRunnerModels.mts` относителен перемещаемому комплекту; callback
раннера использует Node закреплённого runtime. Контракт и состав проверки —
[модель и effort этапа](../pipeline/node-model-and-effort.md).

Помощник `minimax-runner` проверяет и запускает [MiniMax Code](../../engine/minimax.md)
в закреплённой поставке. Проверка `--probe` доходит до ACP initialize без обращения
к модели. Во время хода `work-mcp` соединяет песочницу с `factory-status-mcp` и
отдельным исполнителем команд. Копию внешнего CLI защищает общий с
`factory-runner-models` механизм `providerInstall/factoryCliLease.ts`.
В Docker отдельный `minimax-container` работает как PID 1 внутри Linux-контейнера.
Серверные манифесты `resources.json` и `binary-resources.json` включают рецепт
`server/build/minimax/Dockerfile` с `package.json` и `package-lock.json` из той же папки.
Владелец сервера собирает образ один раз до запуска этапов.
В Windows те же помощники запускаются из исходных входов серверного архива.

`factory-run-usage` запускается закреплённым Node в отдельном процессе после
закрытия дерева Codex или Claude. Go передаёт открытый файл событий и каталог
запуска в FD 3 и 4. Помощник сверяет inode и стабильность источника и возвращает
канонический документ. Публикация и связь с lifecycle принадлежат движку.

Статусный writer выбирается для конкретного запуска. Для Bash он получает helper из
`R/engine/lib` закреплённого поколения. Для Go broker использует назначенный хостом
бинарник и подкоманды `stage-progress` и `stage-result`. В контекст запроса Go входит
идентификатор попытки. Оба входа MCP передают тот же argv без shell и прежний
ответ, а доверенный consumer отдельно утверждает результат очереди.

Предпросмотр, пробный шаг, встроенные возможности и подтверждение публикации
передаются выбранному движку редактора. Пустая поставка возвращает
`routes_engine_unavailable` (HTTP 503).

Relocation-фикстура metadata helper подключает `server/node_modules` отдельно от
серверных исходников: зависимости npm остаются внешними по общему контракту helper.
`jsonc-parser` и `yaml` требуются графу Qwen даже при чтении metadata Codex. Проверка
по-прежнему не копирует `server/src`; состав npm-поставки проверяется отдельным SEA gate.
