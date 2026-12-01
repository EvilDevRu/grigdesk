# Этап фабрики на GLM: политика, ход и host-wrapper

Обычный чат GLM не меняется: прежний JSON политики без поля `consumer`, approval `ask`
и собственные ревизии профиля и политики.
Этап фабрики — отдельный потребитель со своими ревизиями
`grigdesk-glm-factory-profile-v3`/`grigdesk-glm-factory-policy-v5`; допуск сборки DSH
проверяется прежней формулой identity для режима `api`.

Флаг хоста `GRIGDESK_GLM_FACTORY_NATIVE_TOOLS=1` передаётся в окружение этапа
из настроек службы. Wrapper добавляет `nativeTools: true` в контекст этапа,
а документ политики расширяет раздел `native`. Совместимый ELF применяет native gate
и единый набор инструментов также в базовом профиле. [Настройка и ограничения](../pipeline/glm-state-artifacts.md).

## Политика этапа

- `glmFactoryPolicy`: оба файловых режима используют sandbox `workspace-write`;
  у `state-only` cwd и workspaceRoot равны физическому `STATE_DIR`, у `workspace-write` — cwd проекта.
  Расширение песочницы отклоняется. Без проектного MCP DSH применяет `approval: never`.
  При выданном MCP разовые решения этого сервера доставляются через `approval: ask`.
  Другой файловый режим даёт `glm_factory_policy_unsupported`.
- Документ политики hook пишет только хост: `{format:1, consumer:'factory', filesystem,
  rawTools}`, где rawTools — ровно `mcp__factory-status__stage_progress` и `stage_result`.
  Только у `state-only` обязательно дополнительное поле `stateDir` — физический корень записи.
  Hook различает потребителя до разбора: документ с ключом `consumer` идёт только в строгий
  parser этапа; лишний ключ, неполный или повторный inventory — отказ (exit 2).
- Решение этапа: статус — по точному имени (похожий префикс `factory-status-extra` запрещён),
  `ask_user_question` требует `interaction: true`. В `state-only` разрешены `write`/`edit` только внутри
  `stateDir` без символических ссылок, shell проходит строгую политику прямого SSH и клиентов БД
  и файловую песочницу DSH. Контракт — [GLM и артефакты state-only](../pipeline/glm-state-artifacts.md).
  Общий базовый набор разрешает `web_search` и `web_fetch`:
  [провайдеры и границы веб-инструментов](glm-web-tools.md).

## Ход этапа

- `runGlmTurn` принимает этап только с `factory:true` и typed `factoryContext` хоста: task,
  stage, run, epoch, файловый режим и единственный статусный MCP с абсолютной командой и
  совпадающими `FACTORY_RUN_*` в env. Без контекста, с чужим MCP, с sessionId, с чатовым
  режимом прав, с пустым или неизвестным режимом доступа (`glm_factory_mode_unsupported`),
  scoped или untrusted — отказ до процесса и prompt. С 29.10.2026 (factory-policy-v2,
  решение владельца) этапу разрешены оба режима службы — `api` и `coding-plan`: конвейер
  работает и на подписке, ключ активного режима подставляет `buildGlmChildEnv`.
- У `state-only` в контексте обязателен абсолютный `stateDir`, полученный wrapper-ом от
  раннера. Runtime выбирает его как рабочий каталог, даже если исходный cwd указывает на проект.
- Узел `workspace-write` на Linux с расширенным профилем получает дополнительные физические
  корни из `GRIGDESK_GLM_FACTORY_WRITE_DIRS`, заданной службой по точному ключу этапа. Они
  передаются в песочницу DSH. Пересечение с каталогами состояния, контроля и рантайма
  останавливает запуск до обращения к модели.
- `factory-status` монтируется с `failOnStartupError`, без переподключения. Его потеря —
  `glm_mcp_not_ready`, вызов без дескриптора hook — `glm_policy_hook_missing`.
- `GRIGDESK_GLM_FACTORY_PROJECT_MCP='{"IMPLEMENT":"example"}'` разрешает выбранный
  stdio MCP из `.mcp.json` для одного ключа этапа. Требуются Linux, `workspace-write`,
  расширенный профиль и канал решений. Служебные имена зарезервированы. Окно этапа
  принимает одно решение на запуск и отдельное решение на каждый вызов. При отказе
  запуска процесс MCP и ход модели не стартуют. Доступ есть только у корневой сессии.
- `GRIGDESK_GLM_FACTORY_INTERACTION=1` на Linux открывает вопросы при включённом
  `GRIGDESK_GLM_FACTORY_NATIVE_TOOLS=1`. Ответ связан с задачей, попыткой, узлом, run,
  epoch и разовым идентификатором вопроса. Сервер перед выдачей и записью решения
  проверяет текущую попытку и живого исполнителя через Go. Документы обмена лежат в
  `FACTORY_CONTROL_ROOT` вне корней записи этапа. Стоп отменяет ожидание, ответ по прежнему
  идентификатору отклоняется. Срок прогона включает время ожидания. Нативный план для
  отдельного stage key задаётся через `GRIGDESK_GLM_FACTORY_PLAN_STAGE`. Подтверждение
  плана проходит тем же каналом.
- `GRIGDESK_GLM_FACTORY_SCHEDULE_STAGE=IMPLEMENT` даёт штатное расписание одному
  ключу этапа при включённом расширенном профиле. Сроки и вызовы принадлежат этому
  запуску. Узел ждёт запланированные поручения в своём процессе и в пределах
  исходного таймаута. Стоп прерывает и таймер, и начатый ход. Новая попытка получает
  отдельное расписание. Повторяющееся поручение удерживает узел, пока агент его
  не приостановит, не удалит или не завершится правило.
- Home этапа — в `RUN_DIR/glm/runtime`, перенос прежних chat homes не выполняется.

## Host-wrapper и metadata

- `server/scripts/glmRunner.mts` (`runGlmFactory`) разделяет с DeepSeek общий модуль
  `server/src/lib/factoryProviderRunner.ts`: пары argv, private prompt в RUN_DIR, identity
  этапа из env, allowlist env статусного MCP, private `last.md`, вырезание ключей из ошибок.
  Режим доступа — режим службы (`api` или `coding-plan`, factory-policy-v2): ключ активного
  режима подставляет `buildGlmChildEnv`. Сверка
  `--runtime-identity`/`--runtime-version` с закреплённым ELF — до prompt (`glm_runtime_changed`).
  После SIGTERM/SIGINT событие `result` не публикуется. События инструментов содержат id
  вызова, ссылку на родительский вызов и исход. Аргументы и ответы остаются в журнале DSH.
- `server/scripts/glmRuntimeInfo.mts --probe` проверяет допуск режима службы (`api` или
  `coding-plan`) по metadata ELF. Проба выводит версию без запуска Harness.
  `runnerVersion` = версия DeepSeek-runner + `.p<packageId>` + обе ревизии этапа.
- `factory-runner-models` читает модели и уровни из `session/modelCatalog` выбранной
  сборки Harness. Для чтения запускается временный профиль на loopback без ключа,
  сессии, MCP и обращения к модели.
- Каталог этапа содержит модели маршрута zai с объявленными уровнями. Базовые версии
  сортируются от новой к старой, варианты идут далее. `default` берёт первую модель
  каталога, пустой уровень — штатный `high`. Перед prompt выбранную пару подтверждает
  `session/selectModel` того Harness, который выполняет этап.
- Оба скрипта — helpers каталога (`glm-runner` main, `glm-runtime-info` script) с обёртками
  прежних путей `server/scripts/*.mts` в staging; из перенесённого R без `server/src` probe
  возвращает версию, а runner без ключа API даёт `wrapper_error` `glm_key_missing`.

Проверено unit- и процессными тестами на фейковом транспорте DSH и metadata-двойнике ELF.
Раннер Go, настоящие ходы на собранном ELF и статус в ledger проверяются отдельно.
