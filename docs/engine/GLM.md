# GLM на этапах Factory: контракт раннера и границы

GLM исполняет этапы конвейера на ELF пакета `@grigdesk/dsh` по настроенному пути. Go-раннер
`utilities/factory/internal/runner/glm.go` запускает host-wrapper `server/scripts/glmRunner.mts`.
Общий порядок добавления раннера — [ADDING-RUNNER.md](ADDING-RUNNER.md); политика этапа и
ход GLM — [этап конвейера GLM](../grigdesk/chat/glm-factory-stage.md).

## Что объявляет раннер

| Метод | Поведение |
| --- | --- |
| Проверка допуска | `glmRuntimeInfo.mts --probe` проверяет режим службы (`api` или `coding-plan`) по metadata ELF. Go распознаёт несовместимость поставки по кодам `deepseek_binary_incompatible`, `glm_runtime_incompatible`, `glm_plugin_missing`. |
| Каталог | `factory-runner-models` читает модели маршрута `zai` и их уровни через локальный `session/modelCatalog` выбранного Harness. |
| Значения по умолчанию | `FAMILY=default` выбирает первую модель из каталога, модели базовых версий идут от новой к старой. `EFFORT=high`. |
| Запуск | Режим службы `api` или `coding-plan`. `state-only` ограничивает запись `STATE_DIR`, `workspace-write` разрешает запись в cwd проекта. |
| Классификация | `0→ok`, `124→timeout`, остальные коды процесса дают `unknown`. |

Версия раннера — `<runtimeVersion DSH>.p<packageId>.<ревизия профиля>.<ревизия политики этапа>`.
Замена ELF или ревизий меняет её, поэтому прежнее покрытие даёт `runtime_changed`, а не
продолжение на другой поставке.

Если закреплённый helper уже отвергает поставку на preflight, маркер позволяет серверу
один раз перепривязать рантайм при resume с сохранением попытки и курсора. Полный
контракт и граница с обычной недоступностью —
[несовместимость поставки раннера](../grigdesk/pipeline/runner-supply-incompatibility.md).

## Запуск этапа

Движок выбирает закреплённые ELF, Node и wrapper. Wrapper проверяет маршрут модели и
identity рантайма, затем `session/selectModel` проверяет модель и уровень перед отправкой
prompt. Prompt — private-файл `RUN_DIR/glm/prompt.md`, home этапа —
`RUN_DIR/glm/runtime`. Ключ, prompt и status identity в argv не попадают;
`RUNNER_GLM_ADD_DIRS` — только prompt-контекст, не writable root DSH.

При `state-only` Go-раннер передаёт wrapper-у `--mode state-only` и физический
`STATE_DIR` как `--cwd`. Wrapper закрепляет его в `factoryContext.stateDir`; runtime
использует этот каталог как cwd и workspaceRoot DSH с approval `never`. Native
`write`/`edit` разрешены hook только внутри этого корня, без символических ссылок;
shell за его пределами ограничен песочницей. Подробности и проверки обязательных
артефактов — [GLM и артефакты state-only](../grigdesk/pipeline/glm-state-artifacts.md).

Node и ELF — общая host-поставка DSH: `GRIGDESK_DEEPSEEK_NODE_BIN`/`NODE_BIN` и
`GRIGDESK_DEEPSEEK_BIN`, кэш — `GRIGDESK_DEEPSEEK_CACHE_DIR`. Отдельного CLI `glm` нет:
basename `glm|glm-*` заблокирован OFFLINE_GUARD, а `tests/engine/fakes/bin/glm` — tripwire `97`.

## Окружение и ключи этапа

Сервер передаёт движку `GRIGDESK_GLM_API_MODE` (только `api`/`coding-plan`, иначе пусто) и
host-owned пути: PATH с каталогом установки первым, Node и ELF DSH, кэш, `FACTORY_HOME`,
профили. `extraEnv` их не подменяет и не может внести модельный ключ. `ZAI_API_KEY`,
`ZAI_CODING_API_KEY` и `DEEPSEEK_API_KEY` идут юниту файлом `route-secrets.env` 0600,
отвязанному процессу — его окружением (оба ключа Z.ai — с 29.10.2026: этапу разрешён
Coding Plan, ключ режима подставляет wrapper); служебный `GRIGDESK_GLM_ROUTE_KEY`
этапам не передаётся.

Go-кандидат вызывает metadata helper из закреплённой поставки с общим Node и ELF DSH.
Оба ключа Z.ai получает только wrapper GLM, metadata-проба получает профиль режима и пути.

При `RUN_HOST_PREFLIGHT=1 bin/factory profile-check <profile> --host-preflight`
фабрика проверяет GLM тем же вызовом `runner.Preflight`, включая случай, когда он
только резервный. Режим доступа задаётся через `GRIGDESK_GLM_API_MODE` в окружении
проверки. При отсутствии допустимого режима помощник возвращает `glm:access_mode`.
Проверка не запускает модель и не меняет настройки профиля.

## Классификация и диагностика

Живой spike GLM этапа не выполнялся, платный live запрещён. Поэтому ни одна сигнатура не
переключает провайдера: 401 до и после работы, 429, 413, обрыв потока и ошибки wrapper-а
остаются `unknown`. Offline-fixtures `tests/engine/fixtures/classifiers/glm-*` помечены
`SOURCE=fixture`. Отказ wrapper-а (`wrapper_error`) попадает в `FAILURE_CODE/MESSAGE/DETAIL`
через retained finalizer `runtime-usage.mjs`; код вне `^[a-z][a-z0-9_]{0,63}$` становится
`unknown`, секреты в сообщении скрываются. Карточка остановки (`runnerStall.ts`) читает
mirror, а у старых запусков — то же событие из `events.jsonl`. Usage dialect — `glm-jsonl-unknown`: расход
`unavailable/missing`, не нулевой billing.

## Проверки

Допуск поставки проверяет `utilities/factory/internal/engine/preflight_test.go`. Каталог
и probe покрывают `tests/server/factory-stage-runner-models.test.js` и
`tests/server/glm-factory-wrapper.test.js`. Ход GLM этапа с настоящим Harness и локальной
модельной фикстурой проверяет `tests/server/glm-runner-contract.test.js`.
