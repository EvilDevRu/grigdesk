# Почему в узле видны не все исполнители

Каталог чатов и каталог конвейера имеют разные границы. Наличие карточки в
«Настройки → Исполнители» не означает, что движок умеет запускать её в узле.

## Каталог конвейера

`GET /api/factory/runners` вызывает `listInstalledRunners` из
`server/src/lib/runnersCatalog.ts`. Функция читает имена `*.sh` из
`config.factoryRunnersDir` либо `<factoryHome>/lib/runners`, исключает служебные
`index`, `policy`, `catalog` и проверяет формат id. Проверки ключа, CLI и допуска
runtime здесь нет: «установлен» означает наличие модуля раннера.

В дереве движка есть `claude.sh`, `codex.sh`, `deepseek.sh`, `kimi.sh`, `glm.sh`, `qwen.sh`.
Endpoint назначения проверяет каталог раннеров; отдельная регистрация карточки
исполнителя в чате сама по себе не создаёт поддержку конвейера.

## Состояние узла меняет список

Редактор этапа использует exact API `runner/options` и `runner/settings`. У pending,
остановленного и работающего этапа установленный кандидат проверяется по execution plan,
coverage и metadata раннера. Выбор вне прежней цепочки допустим только после такого допуска.
У работающего этапа сохранение будущего не останавливает процесс; явный restart после
предупреждения допускает того же исполнителя с другой парой model/effort.

Read-only попытки сохраняют просмотр. Старый закреплённый runtime без capability
`stage-runner-settings-v1` не получает новую команду; интерфейс показывает причину.
Прежние `runner/override` и `runner/switch` сохраняют контракт: аварийное live-switch
действие допускает только резерв текущей цепочки. Это отдельная кнопка, а не сохранение
черновика модели. Каталог чатов не доказывает доступность исполнителя конвейера.

Options грузятся при открытии, смене кандидата и явном повторе. Они не входят в общий
SSE/graph loader. Сохранённый недоступный id остаётся видимым с причиной; пустой каталог
не выдаётся за успешный выбор. История продолжает читать собственную telemetry запусков.
Полный контракт — [модель и effort](node-model-and-effort.md).

## Граница GLM

`engine/lib/runners/glm.sh` вызывает host-wrapper `glmRunner.mts` поверх того же
отдельного DeepSeek ELF. Этап поддерживает только Обычный API; каталог моделей
статичен. Node, ELF и кэш приходят из `GRIGDESK_DEEPSEEK_*`.

`server/src/lib/glm/runtime.ts` принимает `factory: true` только с проверенным
контекстом task/stage/run/epoch. Узел `state-only` получает `read-only`, узел
`workspace-write` — запись в рабочей папке; оба работают с `approval: never`.
Вопрос получает отказ без ожидания человека. Монтируется только host-owned
`factory-status` с точными `stage_progress` и `stage_result`; текст модели не
завершает этап. Fanout и native resume не объявлены. Сигнатуры GLM не переключают
исполнителя автоматически.

`routeLaunchEnv` передаёт режим GLM и пути хоста в обе ветки отвязанного запуска.
Transient-юнит получает `DEEPSEEK_API_KEY` и `ZAI_API_KEY` только через
`route-secrets.env` с режимом 0600. Ключ Coding Plan не передаётся, ключи в argv
не попадают. Проверка systemd-run исполняет команду с окружением, собранным с нуля.

## Проверки

Qwen использует общий бинарник DeepSeek Harness и helper `qwen-runner`.
Параметры моделей берутся из каталога выбранного сервиса.
[Контракт Qwen в конвейере](../../engine/qwen.md).

- `tests/server/runners-catalog.test.js` — обнаружение модулей, включая DeepSeek.
- `tests/server/factory-runner-override.test.js` — назначение DeepSeek, границы
  активного и остановленного этапов, вызов canonical CLI.
- `tests/web/pipeline-runner-override.component.test.js` — разные действия в
  состояниях узла, сохранение модалки и отображение выбора.
- `tests/engine/integration/runtime-switch.sh` — CAS, однократное потребление
  switch, DeepSeek как цель и завершение собственного дерева процессов.
- `tests/server/binary/factory.test.mts` — настоящие упакованные этапы и status MCP,
  оба режима GLM, nvm-only Codex через dispatcher, EnvironmentFile и продолжение
  попытки через authenticated API нового ELF и возврат к обновлённому source.

Эти границы описывают код, а не состояние конкретного открытого пользователем
прогона. Отсутствие DeepSeek в остановленном узле требует проверки ответа каталога,
источника `factoryHome` и версии загруженного интерфейса.
