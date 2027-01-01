# Контракт профиля проекта

Обзор устройства и полный справочник параметров файлов, модельной политики и хуков —
[профили конвейера](../grigdesk/pipeline/project-profiles.md). Здесь описаны ограничения
исполняемого протокола; значения конкретных проектов принадлежат локальным профилям.

Профиль отделяет project-specific работу от движка. Для профиля `<name>` обязательны:

```text
profiles/<name>/
  profile.sh
  runners.env
  graph.json
  dashboard.env
```

Дополнительные скрипты стенда, демо и интеграций лежат в том же каталоге профиля.
Содержимое профилей разворачивается и резервируется как локальная конфигурация окружения,
отдельно от исходников движка. `/profiles/` в `.gitignore` относится к каталогу; при
размещении через символическую ссылку сама ссылка может отслеживаться Git, её внешнее
содержимое при этом не поставляется. Движок и тесты репозитория не должны зависеть
от наличия профилей с конкретными именами.

Go-кандидат проверяет тот же `profile.sh`, `graph.json` и `runners.env`.
`dashboard.env` обслуживает привычный резервный просмотрщик старых поставок.
В пробном Go-комплекте просмотр графа и журнала идёт через GrigDesk.
Импорт `delivery_contract` использует точный файл `$FACTORY_HOME/lib/delivery_contract.py`.

## Runner policy

`profiles/<name>/runners.env` — единственный project source для выбора ИИ и моделей. Без валидного
файла запуск останавливается до model call.

Минимум:

```text
RUNNERS_SCHEMA=1
CONFIG_REVISION=1
RUNNERS_COVERAGE=required
PROJECT_RUNNER_PRIMARY=claude
PROJECT_RUNNER_FAILOVER=codex
```

Настраивать нужно через CLI, чтобы сохранить revision/CAS:

```bash
bin/factory profile <name> runner show
bin/factory profile <name> runner set claude --failover codex
bin/factory profile <name> runner set REVIEW codex --failover claude
bin/factory profile <name> model set DEFAULT claude \
  family=opus version=latest effort=max
bin/factory profile <name> model set DEFAULT codex \
  family=sol version=latest effort=xhigh
```

Primary и failover по умолчанию задаёт проект. Настройки отдельного этапа
оператор меняет в карточке попытки.

Для [MiniMax Code](minimax.md) идентификатор исполнителя — `minimax`. Например,
`PROJECT_RUNNER_PRIMARY=minimax` выбирает его основным. Пара
`MODEL_DEFAULT_MINIMAX_EXACT=MiniMax-M4` и `MODEL_BUILD_MINIMAX_EFFORT=xhigh`
задаёт модель по умолчанию и усилие роли BUILD. Для M3 усилие оставляют пустым.

Task-level override можно закрепить уже на старте прогона:

```bash
bin/factory <TASK> start --profile <name> --route <route> --ticket-json <abs> \
  --runner-primary codex
```

Id валидируется по установленным адаптерам (та же выборка, что `factory runners`). Движок
пишет `RUNNER_OVERRIDE_PRIMARY=<id>` и `RUNNER_OVERRIDE_FAILOVER` — профильный failover без
выбранного id (task override целиком замещает пару primary/failover, профильный failover сам
не подмешивается). Флаг допустим только при `start`; override хранится в реестре задачи и
переживает resume. В GrigDesk тот же override выставляет селект исполнителя в форме запуска,
а выбор этапа — модалка узла. Сервер передаёт exact identity в
`factory TASK runner settings apply` с режимом `next` или `restart`.

Routing precedence:

```text
task-stage → task → profile-stage → profile-project
```

Модель задаётся семейством. `version=latest` обновляет actual id только внутри семейства;
неизвестный exact id движок не угадывает.

Route bundle хранит топологию отдельно от исполнителя, модели, effort и скорости. Исполняемый узел задаёт
`runKey`; по нему движок выбирает stage-policy `MODEL_<RUN_KEY>_<PROVIDER>_*` с fallback
на `MODEL_DEFAULT_<PROVIDER>_*` из `runners.env`. Поэтому опубликованный маршрут остаётся
provider-neutral, а смена модели, effort или скорости применяется без публикации новой схемы.

`MODEL_DEFAULT_<PROVIDER>_SPEED` задаёт режим проекта, `MODEL_<RUN_KEY>_<PROVIDER>_SPEED`
переопределяет его для роли. Пустая строка наследует следующую ступень. Явный `standard`
перекрывает ускорение, а локальный режим узла имеет приоритет над профилем. Codex
принимает `standard`, `fast`, `ultrafast`, Claude — `standard` и `fast`.
У остальных исполнителей ключ при запуске игнорируется.
`factory profile <name> model set <RUN_KEY|DEFAULT> <provider> speed=<режим>` использует
существующий writer и revision. `speed=` очищает выбранное значение.

Допустимые семейства объявляет сам раннер (`runner_<provider>_family_alias`), потому что без
каталога семейство уходит в CLI как имя модели: у `claude` это `opus|fable|sonnet|haiku`,
у `codex` семейных алиасов нет — там семейство обязано прийти из каталога.

**Порог автосжатия этапа** задаётся настройкой запуска `FACTORY_STAGE_AUTO_COMPACT`
в токенах (`0` — не вмешиваться). GrigDesk передаёт её явно, включая осознанный ноль.
Движок передаёт разрешённое число раннеру как `RUNNER_AUTO_COMPACT_WINDOW`.
В `core.sh` осталось резервное чтение `AUTO_COMPACT_WINDOW` из `runners.env`, но
текущий `profile_config_validate` этот ключ отвергает: добавлять его в валидный профиль
нельзя. Подробности — [ограничение настройки автосжатия](../grigdesk/pipeline/project-profiles.md#порог-автосжатия-текущее-ограничение).

После изменения runner/model policy нужен metadata-only preflight:

```bash
RUN_HOST_PREFLIGHT=1 bin/factory profile-check <name> --host-preflight
```

Он не отправляет prompt. Пока coverage отсутствует, просрочено или несовместимо, запуск
блокируется до model call. Внутри длинного маршрута корректный положительный снимок,
отказавший только по сроку, автоматически обновляется одним metadata-only preflight.
Перед продолжением проверяются исходная revision и новое текущее время. Отсутствие,
несовместимость, записанная недоступность и отказ перепроверки сохраняют остановку;
семейства моделей, цепочка исполнителей и TTL не меняются.

## Переменные `profile.sh`

| Переменная | Смысл |
|---|---|
| `PROFILE_NAME` | имя профиля |
| `PROFILE_CTX` | общий стек, правила и проектные запреты для agent context |
| `PROFILE_AGENT_CWD` | базовый рабочий каталог агента; route launcher закрепляет его по первому repository |
| `PROFILE_AGENT_DIRS` | дополнительные разрешённые каталоги |
| `PROFILE_TRIAGE_REPOS` | Исходные репозитории в формате `ключ:путь` для паспорта проекта и обновления Git при запуске. [Настройки профиля](../grigdesk/pipeline/project-profiles.md). |
| `PROFILE_AGENT_ALLOW` / `PROFILE_AGENT_DENY` | project-specific command policy |
| `PROFILE_SERVICE_HOST` | hostname без схемы и порта |
| `PROFILE_LOOP_MAX_ROUNDS` | потолок кругов маршрутов в режиме «цикл» (`loop`): целое 1..300, без строки — 20; пустое, 0, больше 300 и мусор — отказ до запуска модели. Читается при start/resume/gate, на обычные маршруты не влияет. Resume остановки `loop-ceiling` без подъёма потолка ничего не меняет и не запускает — задача остаётся ждать человека |

Topology и prompt-файлы не задаются shell-массивами или функциями профиля. Они читаются только
из опубликованного immutable route bundle. Обязательные workspace/stand hooks перечислены ниже
в разделе «Route protocol».

## Опциональные route hooks

Поставляемый [образец](../grigdesk/pipeline/profile-sample.md) использует два opt-in hook:

- `profile_stand_mode TASK` → `services|none`. Без hook действует прежний services и прежний
  TSV. Явное значение закрепляется строкой stand-mode в profile-contract.tsv; none допустим
  только для isolated, требует существующих пустых FE_PORT/API_PORT в env и даёт unavailable
  services. Health проверяет готовность копий, граф не содержит sandbox и progress стенда не создаётся.
- `profile_delivery_strategy TASK` → `commit|merge|pull-request`. Выбирается только при start,
  закрепляется вместе с точными actions в delivery.tsv и передаётся optional delivery.strategy.
  Resume читает pin. Соответствие действий: commit; commit+merge; commit+push+pull-request.
  Новая стратегия не выдаёт task-comment. Без hook сохраняется прежний publish-контракт;
  disabled/no-ship не получает стратегию, actions или targets.

Эти hooks не устанавливают профиль и не поднимают стенд. Команды проекта принадлежат
локальной конфигурации. В образце единственный ввод — project.json; shared требует оба
URL с одним хостом вида `http://<host>:<port>` без пути. UI без стенда требует человека.

| Хук | Назначение |
|---|---|
| `profile_stage_agent_allow <RUN_KEY>` | добавить узкому route-узлу project command |
| `profile_route_node_evidence_check ...` | trusted-проверка evidence exact run и снимок его артефактов |
| `profile_route_stage_tests ...` | [Обязательный набор на агентском этапе](#тесты-профиля-на-агентском-этапе) |
| `profile_route_audit_tests ...` | [Объявление и повтор тестов перед запуском аудитора](#независимый-повтор-тестов-в-аудите) |
| `profile_stage_result_check <TASK> <RUN_KEY>` | путь исполняемой предпроверки сдачи, которую `factory stage-result` вызывает до записи `done/skipped` |
| `profile_route_volatile_paths <TASK>` | runtime-пути проверочного инструментария, которые сторож `state-only` терпит |
| `profile_agent_control_start <TASK> <RUN_KEY>` / `profile_agent_control_stop <TASK> <RUN_KEY> <RC>` | Linux. Краткоживущий канал управления для точного этапа |
| `profile_agent_control_darwin_v1 <TASK> <RUN_KEY>` | macOS. Объявляет команды брокера и парного закрытия |

Канал macOS использует JSON с полями `version: 1`, `brokerArgv` и `closeArgv`.
Оба списка начинаются с проверенного абсолютного пути внутри профиля или
движка. Команды читают JSON-контекст через `GRIGDESK_PROFILE_CONTEXT_FD`.
В контексте есть task, attempt, stage, visit, ID канала, optional txid и
каталог интерфейса с его физической идентичностью. Брокер после готовности
пишет одну строку JSON с `version: 1` и `channelId` в `GRIGDESK_PROFILE_READY_FD`.
Команда закрытия получает дополнительно код исхода, фазу permit и проверенную
живую identity брокера, если она существует. Завершение подтверждается после
выхода сессии и освобождения ресурсов канала. Профиль без канала не объявляет
эти хуки.

Хуки выбора runner/model в `.sh` не являются частью контракта и runtime их не читает.

## Доступ агента

Доступ к путям и командам задаётся отдельно:

- `PROFILE_AGENT_CWD` — рабочий каталог;
- `PROFILE_AGENT_DIRS` — дополнительные каталоги вне cwd;
- `PROFILE_AGENT_ALLOW` — project-specific разрешённые команды;
- `PROFILE_AGENT_DENY` — project-specific запрещённые команды.

Общие безопасные команды остаются в `PROFILE_AGENT_ALLOW`. Разрешение, нужное только роли
узла, профиль возвращает построчно из необязательного
`profile_stage_agent_allow <RUN_KEY>`. В частности, delivery CLI (`gh`, tracker) выдаются
только `SHIP`, а не всему профилю: маршрут без `ship` не должен получить их ни на одном узле.
Это сужение команд, но не изоляция секретов — общий `HOME` и сетевой стек остаются отдельной
границей hardening.

Движок сам разрешает только scoped status API:

```text
"$FACTORY_STATUS_BIN" stage-result
"$FACTORY_STATUS_BIN" stage-progress
```

Topology, lifecycle, provenance и состояния узлов принадлежат движку и
обновляются с точной identity запуска.
Для Codex дополнительные каталоги переводятся в `--add-dir`; sandbox остаётся
`workspace-write`.

Для изолированного `workspace-write` у Codex движок открывает проверенные рабочие
копии всех репозиториев этой попытки. Опциональный хук
`profile_route_stage_output TASK ROUTE NODE RUN_KEY` возвращает одну строку
с ключом `testsDigest`, `report` либо `ship` или пустой ответ. Ошибка хука,
неизвестный ключ и отсутствие парного `profile_route_node_evidence_check`
останавливают подготовку. Передавать путь из профиля нельзя.

Для выбранного документа путь в `artifacts` совпадает с переменной
`FACTORY_STAGE_OUTPUT` в окружении агента. Предпроверка использует этот путь,
даже если в состоянии остался прежний документ. При `done` проверка профиля
получает через контекст закрытую копию. Сверяйте её с рабочими деревьями
и используйте переданный идентификатор запуска для закрепления снимка.
Окончательный файл публикует движок после успешной проверки.
См. [протокол и восстановление](../grigdesk/pipeline/isolated-stage-outputs.md).

Control hooks объявляются только парой. `start` обязан создать отдельный canonical
owner-only каталог mode `0700`, запустить trusted broker и экспортировать его как
`PROFILE_AGENT_CONTROL_DIR`; `stop` вызывается после любого результата runner-а и проверяет
безопасное завершение/cleanup. Это не writable workspace: restricted Codex проверяет exact
path/owner/mode/non-symlink, отклоняет пересечение с любым `--add-dir` и монтирует каталог
только как `read`. Project protocol внутри может использовать FIFO/regular lock: FIFO I/O и
`flock` работают через read-only bind, поэтому network proxy, localhost/TCP и AF_UNIX для
host-channel не нужны. Сам broker остаётся host-процессом с закрытым whitelist; каталог не
может выдавать агенту произвольный lifecycle API.

Go-движок на Linux вызывает обе функции в одной профильной оболочке. Канал живёт
на протяжении одного визита узла, включая повторы. При подтверждённом Stop хук
закрытия получает `130`. Ошибка закрытия прерывает продвижение графа.

Claude route runner доступен для любой native CLI, которая отвечает разборчивым номером
версии: изоляцию держат флаги запуска, а соблюдение контракта живым бинарём проверяет
`tools/claude-contract-smoke.mjs` (см. [ENGINE.md](ENGINE.md)). Engine передаёт
ему один файл `--settings` из приватного `CONTROL_DIR` (regular, owner-only, mode `0400`) и
запускает с `--setting-sources ''`, `--strict-mcp-config` без `--mcp-config`
и `--disable-slash-commands`. Так user/project/local settings, hooks, skills и произвольные
MCP не расширяют route policy; credential store при этом не отключается (`--bare` запрещён).
`--safe-mode` снят намеренно: агентам конвейера нужна память проекта (CLAUDE.md с
@-импортами знаний) из worktree, а hooks/skills/MCP остаются закрытыми перечисленными
флагами.
Файл требует native Bash sandbox `enabled=true`, `failIfUnavailable=true`, запрещает
unsandboxed escape hatch и не содержит `excludedCommands`. `CONTROL_DIR` закрыт одновременно
через `sandbox.filesystem.denyRead/denyWrite` и deny правил инструментов
`Read/Edit/Write/NotebookEdit`. Go создаёт этот файл на один запуск и объединяет базовые
правила с `PROFILE_AGENT_ALLOW`, `PROFILE_AGENT_DENY` и `profile_stage_agent_allow`.
Результат Claude поступает через приватную очередь точной эпохи. Она работает
и в shell, который CLI запускает без наследования дескриптора статуса.

Разрешение сверяется по префиксу строки, поэтому на проверочных этапах движок запрещает
запускатели чужих команд (`timeout`, `env`, `xargs`, `nohup`, `setsid`, `stdbuf`, `nice`,
`sudo`, `sh -c`, `bash -c`): иначе `timeout git commit …` проходит мимо запрета на коммит.
Запрет действует и на скрипты профиля — если проектной команде нужна обёртка, заворачивай её
внутрь своего скрипта и разрешай уже сам скрипт. Так же решается и обратная задача: команду
с обязательными переменными окружения (`E2E_BASE_URL=… npx playwright test`) одним префиксом
не выразить, поэтому её место — исполняемый файл профиля в `PROFILE_AGENT_ALLOW`. Иначе
проверяющий этап не найдёт разрешённой формы запуска e2e и примет падение спек на веру,
хотя на живом стенде они зелёные.

Route-узел с `policy.filesystem=state-only` защищается двумя слоями:

1. deny правил для очевидных writer/auto-fix команд;
2. точным host-снимком workspace до и после exact run.

При нарушении этап останавливается с `STALLED_HUMAN=1`. Движок ничего не откатывает:
обычный readonly guard не владеет изменением и не может безопасно отличить запись агента
от параллельной правки человека. Причину он называет в `t<TASK>.stages.log` строкой
`<RUN_KEY>: сторож state-only: узел <node> изменил рабочее дерево — <вид записи> <каталог> (<файлов>)`
и далее построчно; хеши и содержимое в журнал не попадают. Полный дифф снимков лежит рядом
с ними в `guards-v2/`.

Самое частое нарушение — не правка агента, а runtime-артефакт его же проверки: прогон e2e
переписывает storage state браузера или кладёт скриншоты в каталог, который проект не
игнорирует. Такие пути профиль объявляет хуком:

```text
profile_route_volatile_paths TASK
```

Хук печатает строки `имя-репозитория<TAB>относительный-путь` (файл или каталог); движок
разрешает имя в закреплённый workspace задачи. Untracked-файлы под объявленным путём в
снимок сторожа не попадают, поэтому их появление и перезапись узел не останавливают.
Послабление касается только того, чего git не отслеживает: tracked-файлы, index и
чувствительные файлы под тем же путём сторожатся как прежде. Абсолютный путь, `..`,
`.git` или неизвестное имя репозитория отвергают весь список (код 78) — сторож тогда
работает без послаблений. Объявление — знание профиля о проекте, а не способ выдать
проверяющему узлу право писать: правильный `.gitignore` проекта делает его ненужным.

Это backstop, а не самостоятельная host-level sandbox. Основную границу `state-only` обязан
обеспечивать runner, который физически не выдаёт source roots на запись; у Claude Bash-процессы
дополнительно исполняются только внутри обязательной native OS sandbox.

## Временная инструментация

Движок Go открывает, проверяет и восстанавливает транзакцию инструментации
по закреплённому scope. Этими операциями владеет журнал в
`utilities/factory/internal/state/instrumentation.go`.

Способ получения scope задаёт опубликованная topology, а не имя маршрута. Транзакционный
узел `instrument` означает `explicit`: вызывающий обязан передать точные repo-relative пути
на `start`, после чего scope закрепляется immutable-артефактом попытки. Для прочего
исторического `transactional-write` действует `derived`: движок собирает scope из diff перед
узлом. Без транзакционных узлов режим `disabled`, и явный scope отклоняется. Поэтому новый
алиас или переименование диагностического маршрута не требует изменений launcher-а, профиля
или GrigDesk; изменение самой topology меняет контракт и проверяется через `factory check`.

В isolated-режиме host выдаёт linked worktree только одной попытке и устанавливает
`FACTORY_INSTRUMENTATION_ISOLATION=exclusive-worktree-v1`. В explicit shared-режиме допустим
primary checkout с `exclusive-shared-checkout-v1`, но только после trusted-проверки exact durable
lease на workspace и стенд. Реестр аренды не передаётся provider-процессу.

До `begin` scope содержит точные абсолютные имена файлов. Пути с `..`, каталогами,
`.git` и symlink-родителями наружу отклоняются. `checkpoint` разрешает изменения только
в scope. `cleanup` сначала делает CAS-сверку ожидаемого workspace, затем восстанавливает
только файлы и index, которыми владеет транзакция, и доказывает возврат к baseline.
При параллельной правке возвращается конфликт, чужое содержимое не перезаписывается.
Перед первым restore durable-состояние меняется на `cleaning`; после падения повторный
cleanup принимает только покомпонентную смесь expected/baseline и безопасно продолжает.

Маркер строго task-specific: `FACTORY-TRACE:t<TASK>`. Старый маркер до начала или маркер
после cleanup считается ошибкой. Транзакция не открывается из произвольного agent prompt:
её жизненным циклом управляет host runtime после отдельного объявления scope.

Состояние транзакции, baseline и backups находятся под `FACTORY_CONTROL_ROOT`, а не
в provider-writable `STATE_DIR`. Эти каталоги не добавляются runner-у как writable roots.

Повтор транзакционного узла после cleanup получает новый ID, сохраняя завершённые
baseline и backups. Номер ID начинается с позиции stage-журнала и пропускает только
каталоги `completed`; действующая транзакция остаётся общей для `instrument` и `proof`.
Контекст и host begin выбирают один ID. Конфликтная или повреждённая история блокирует
повтор, а не скрывается новой транзакцией.

### Самодостаточное рабочее дерево — без общих inode

Сторож транзакции следит за трекаемыми файлами и объявленным scope. Игнорируемые git
файлы — логи, кэши, `vendor`, `node_modules`, `.env` — под наблюдение не попадают вовсе,
поэтому мусор работающего стенда его не касается и объявлять исключения не нужно.

Взамен профиль обязан отдавать рабочее дерево, правки в котором **не выходят за пределы
песочницы**. Практически это одно требование: не клонировать зависимости хардлинками.

`cp -al` делает каталог зависимостей песочницы и основного репозитория одними и теми же
файлами. Любая запись — прогон тестов, кэш инструмента, сборка — меняет их разом везде.
В наблюдавшемся прогоне тестовый раннер записал служебный файл при `nlink=7`: в основной
репозиторий и шесть соседних рабочих деревьев одновременно, то есть мог уронить чужую
транзакцию, к которой не имел никакого отношения.

Правильно — полная копия:

```sh
cp -a "$REPO/vendor" "$WORKTREE/vendor"     # не cp -al
```

На дереве в сотни мегабайт и десятки тысяч файлов полная копия занимает порядка секунды, а хардлинки — доли секунды.
На фоне многоминутного подъёма песочницы разница несущественна, а крупный `node_modules` и так копируется целиком — хардлинки
для него невозможны, часть файлов принадлежит uid контейнера.

Проверить это статически движок не может: рабочее дерево существует только под живую
задачу. Требование держится на профиле.

Чего сторож не делает и никогда не делал: он сравнивает две точки — `begin` и
`checkpoint`. Всё, что изменили и вернули между ними, для него не существует. Защитой
от намеренного подлога он не является, и строить её на нём не нужно.

> `PROFILE_VOLATILE_PATHS` отменён. Если переменная осталась в профиле — она мёртвая,
> движок её не читает. Почему список исключений оказался тупиком, расписано над
> снимок транзакции в `utilities/factory/internal/state/instrumentation.go`.

### `PROFILE_SERVICE_HOST` — под каким именем открывать стенд

Адрес стенда движок собирает сам: `http://<host>:<порт>` уезжает агенту в
`services.frontendUrl` и `services.apiUrl`. Порты приходят из закреплённого workspace contract,
а имя хоста — слово проекта:

```sh
PROFILE_SERVICE_HOST="localhost"   # умолчание: 127.0.0.1
```

Разница не косметическая. Приложение вправе решать «локальный запуск или прод» по
`window.location.hostname`, и тогда петлевой адрес переключает фронт в продовый режим:
другой эндпоинт авторизации, другой путь логина, поведение, которого в песочнице нет.
В одном прогоне приёмка открыла стенд по `127.0.0.1`, фронт ожидал `localhost`, счёл себя
production-сборкой, получил 401 и ушёл на отсутствующий в песочнице маршрут авторизации.
Гвард роутера дописывал `?redirect=` и перезагружал страницу заново — после десятков
витков браузер перестал отвечать, а узел `browser` исчерпал лимит без единого сценария.

Значение — голое имя хоста или адрес: без схемы, порта и слэшей (их добавляет движок).
Форму проверяет `factory profile-check`, чтобы ошибка не всплыла на живом прогоне.

## Route protocol: capability и workspace

Исполняемый движок один: `factory`. Профиль обязан заявить семантическую capability
`"route-v2"` в `graph.json`; профиль без неё не получает старый launcher или fallback,
а завершается fail-closed до lifecycle-действий.

### Вход в маршрут и отдельная разведка

Отдельный SCOUT принимает done с неблокирующими deferred и сохраняет весь вердикт
в immutable checkpoint schema 2. Находки передаются основным узлам и приёмке с явным
bootstrap-источником, без выдуманного sequence основного журнала. Failed, skipped
и host-generated exhausted исполняют закреплённый stop:human до основного cursor;
продолжение требует ответа на exact visit/hash. Поддерживается один scout/state-only,
другие bootstrap topology/actions отвергаются до модели.

Внутренний `route_v2_context_for_node TASK ATTEMPT NODE RUN_KEY OUTPUT [PHASE]`
получает phase=bootstrap от отдельной разведки; умолчание route сохраняет старые callers.
Ответ передаётся в evidence.bootstrapDecision и в служебном блоке полного вопроса/ответа
через FACTORY_STAGE_BOOTSTRAP_DECISION_FILE. Pin и опубликованные prompts не меняются.
Хранение, экспорт и человеческое решение —
[контракт результатов bootstrap](../grigdesk/pipeline/bootstrap-results.md).

У route-машины необязательное поле `bootstrap` принимает `required` (умолчание)
или `skip`. При `skip` движок не вызывает отдельного SCOUT и не создаёт фиктивный
результат разведки. Реестр и схема также не добавляют этот узел. Подготовка workspace,
health стенда, lease и проверка неизменяемых pin остаются обязательными.
Политика принадлежит route bundle: публикация нового current не меняет её у текущей попытки.

`entry` задаёт первый исполняемый узел основной части; он может находиться не в
начале `sequence.main`. Sequence задаёт порядок для `next`, `rewind` и полного reset,
а не подменяет entry. Все исполняемые узлы по-прежнему должны быть достижимы от entry.
Так цикл из автора и проверяющего может сначала проверить уже имеющийся результат,
вернуть незакрытые критерии автору и затем принять его работу тем же проверяющим.

Каждый запуск получает постановку и артефакты попытки. История произвольного чата
сама в маршрут не переносится: существенные решения и ссылки на прежнюю работу
должны быть переданы в исходной постановке. Между узлами задания, отчёты и findings
передаются через канонические артефакты и проверенную проекцию журнала.

### Декларация возможностей редактора

Редактор читает `routes/editor-capabilities.json` как данные, не исполняя `profile.sh`:

```json
{
  "schema": 1,
  "commands": [
    { "id": "project-check", "label": "Проверка проекта", "filesystem": ["state-only"] }
  ],
  "contextSections": [
    { "id": "projectChecklist", "label": "Правила проекта" }
  ]
}
```

Поля закрыты: `schema` равна 1, дополнительные поля, shell, аргументы команд и секреты
запрещены. Для command доступны только `state-only` и `workspace-write`; сам hook
`profile_route_command` по-прежнему проверяет ID по собственному allowlist. Файл можно
опустить: встроенные секции `factory context` и agent-маршруты остаются доступны, но
command без декларации не проходит editor-проверку. Неизвестная секция контекста также
блокирует editor-публикацию. Декларация подтверждает контракт профиля, а не успешность
реального вызова команды; её соответствие hook проверяет тест профиля.

Редактор проверяет зависимости опубликованного каталога. Старая переменная
`PROFILE_TRIAGE_ROUTES` не влияет на доступность маршрутов и их публикацию.
Хеш возможностей зависит от декларации, версии проверки и применимых настроек
исполнителя. Модели и бюджеты остаются в `runners.env`, в route bundle и ответ
редактора не копируются.

Обязательные хуки `profile.sh`:

| Хук | Возвращает |
|---|---|
| `profile_workspace_mode` | ровно `isolated` или `shared` |
| `profile_repositories TASK` | 1–16 строк `имя<TAB>source<TAB>workspace`; первый repo — основной cwd |
| `profile_project_context` | JSON ровно с `stack: string[]` и `guardrails: string[]` |
| `profile_source_branch TASK REPO` | закрепляемую ветку **этого** репозитория (`REPO` — имя из `profile_repositories`) |
| `profile_container TASK` | имя стенда/контейнера для typed context и resource lease |
| `profile_stand_alive TASK` | только health существующего стенда, без create/start/delete |

Для запуска publish-маршрутов из GrigDesk профиль обязан объявить
`profile_delivery_targets TASK`: по одной строке `имя-repo<TAB>целевая-ветка` для каждого
репозитория из `profile_repositories`. Это trusted-конфигурация GrigDesk, а не
редактируемый ввод браузера: сервер передаёт её движку явными `--delivery-target`.
Сам движок ветки по profile hook не угадывает; прямой CLI-запуск по-прежнему обязан
передать targets явно.

Опциональный `profile_delivery_actions TASK` перечисляет дополнительные действия
доставки — по одной строке на действие из словаря движка (сегодня это `task-comment`;
обязательная для publish тройка commit/push/pull-request профилем не отключается).
Каждое перечисленное действие GrigDesk передаёт движку его флагом (`--task-comment`),
неизвестное или повторное значение отклоняет запуск. Отсутствие хука или пустой вывод —
ничего дополнительного не разрешено. Как и targets, это trusted-конфигурация профиля:
набор действий принадлежит проекту, а не GrigDesk.

Опциональный `profile_stand_start TASK` поднимает процессы **существующего** стенда задачи:
после перезагрузки машины worktree и реестр песочницы на месте, а сервисов нет. Его зовёт
GrigDesk перед продолжением попытки, не движок, и только если стенд принадлежит задаче
(`stand-ownership task`), а `profile_stand_alive` не прошёл. После хука GrigDesk снова
проверяет `profile_stand_alive`. Отказ хука или молчащий стенд — продолжение не запускается,
человек видит причину. Хук идемпотентен, ничего не создаёт и не удаляет, без реестра
песочницы отказывает; вывод идёт человеку в причину отказа. Нет хука — движок решает сам,
как прежде (`docs/grigdesk/pipeline/stand-restore-on-resume.md`).

`source` всегда существует и каноничен. В `isolated` workspace — нормализованный
планируемый путь, строго не пересекающийся ни с одним source; его создаёт профильный
`up.sh`. В `shared` workspace обязан **точно совпадать** с source, быть существующим
primary Git checkout (`git-dir == git-common-dir`) и находиться на ветке из
`profile_source_branch`. Равенство путей никогда не выводится эвристикой и не разрешает
ослабить isolated-режим.

Новую ветку задачи в `isolated` профильный `up.sh` создаёт от интеграционной ветки source:
`origin/HEAD`, иначе `origin/master` или `origin/main`, а без ссылок origin — от HEAD.

Движок зовёт `profile_source_branch` **по разу на каждый репозиторий**, передавая его имя
вторым аргументом. Профиль, который второй аргумент игнорирует, объявляет одну ветку на
всех — так работали все профили до этого хука, и правки они не требуют. Расхождение веток
между репозиториями допустимо **только в `shared`**: там ветка описывает уже существующий
checkout человека, а у проекта из нескольких репозиториев каноничные ветки могут не
совпадать (`repo-a` использует `main`, `repo-b` — `master`). В `isolated` это имя вновь
создаваемой ветки задачи, одной на всю попытку, поэтому разные значения движок отвергает
fail-closed (код 78). Singleton `source-branch` в манифесте попытки и
`delivery.sourceBranch` в typed context — всегда ветка первого (основного) репозитория;
своя ветка каждого доступна агенту как `workspace.<repo>.branch`, а целевые ветки
доставки задаются отдельно через `profile_delivery_targets`.

`bin/factory profile-check --quick` сверяет фактический HEAD каждого shared checkout с его пином и
проверяет, что isolated-профиль закрепил одну ветку на все репозитории. Без этой сверки
расхождение всплывало только отказом движка на первом же действии по задаче — включая
приёмку уже сделанной работы.

### Ранняя готовность isolated workspace

На новом isolated-запуске движок передаёт `up.sh` опциональный
`FACTORY_BOOTSTRAP_WORKSPACE_ENV`. Это путь для атомарной записи полного env в том же формате,
что и окончательный `STATE_DIR/t<TASK>.env`; каталог создаёт движок под trusted control root.
Профиль записывает временный файл рядом и делает rename после окончания записи.

Публикация означает, что все рабочие деревья, зависимости, исходники, `.env.testing` и прочая
конфигурация готовы и больше не будут изменяться подготовкой. После неё `up.sh` может готовить
данные и запускать сервисы параллельно bootstrap. Игнорируемые runtime-файлы сервисов разрешены;
для остальных файлов у `state-only` guard есть только объявление `profile_route_volatile_paths`
(см. «Доступ агента»), и фоновая подготовка под него не подпадает. При необходимости установить другие
зависимости или закончить настройку файлов профиль откладывает публикацию либо не делает её.

Профиль продолжает тот же синхронный `up.sh` до готовности стенда и пишет окончательный env
в штатный реестр. Он должен совпасть с ранним env побайтово. Ранняя публикация не заменяет
успешный exit и `profile_stand_alive`: основной маршрут ждёт оба условия после bootstrap.
Не нужно самостоятельно запускать фоновые workflow или обновлять lifecycle-журнал — процессом
подготовки и его остановкой владеет движок. При отсутствии переменной или раннего файла профиль
сохраняет прежнее поведение. `shared` и продолжение существующей попытки эту оптимизацию не включают.

### Дополнительные хуки shared-профиля

Shared-профиль дополнительно реализует:

| Хук | Возвращает |
|---|---|
| `profile_service_ports TASK` | одна строка `FE_PORT<TAB>API_PORT` |
| `profile_exclusive_resources TASK` | стабильные строки ресурсов, включая exact `workspace:<path>` и `stand:<name>`; общий GPU объявляется одинаковым ключом |
| `profile_instrumentation_restored TASK SCOPE_FILE` | Linux. Синхронизация восстановленного scope и health действующего стенда. macOS в режиме `live-checkout` только проверяет health |
| `profile_instrumentation_restore_mode` | macOS. Возвращает `live-checkout` или `copy-snapshot` |
| `profile_instrumentation_restored_from_snapshot TASK MANIFEST SHA256` | macOS `copy-snapshot`. Синхронизирует указанные файлы или их отсутствие по readonly manifest, проверяет назначение и health, возвращает JSON `version: 1` и `appliedSHA256` |

Копирующий hook получает отдельный снимок подтверждённого baseline. `files`
описывает физический `repo`, `relative`, `type` и метаданные каждого объекта.
Для обычных файлов `source` относится к каталогу манифеста. Для ссылки цель
передаётся через `targetBase64`. `appliedSHA256` подтверждает эффект по той же
описи после чтения назначения. Само объявление режима проверяется до запуска.

Движок захватывает каждый exclusive resource CAS-арендой в trusted control root.
Аренда закреплена за exact task/attempt, переживает завершение foreground-команды и
human gates и снимается только после `completed` либо успешного `abandon`. Поэтому
обычный процессный `flock` не считается защитой shared checkout/GPU. `resume`, `gate`
и `goto` exact-проверяют владельца; `recover` получает новую аренду. При незавершённой
instrumentation или ошибке post-restore hook аренда остаётся занята.

Shared launcher не вызывает `up.sh`/`down.sh`, не создаёт task-env, worktree, контейнер
или volume силами профиля и не стартует остановленный стенд. Он только проверяет health
и атомарно пишет engine-owned projection `STATE_DIR/t<TASK>.env` с
`WORKSPACE_MODE=shared`, `STAND_OWNERSHIP=external`, service metadata и точными
`REPO_<N>_{NAME,SOURCE,WT,BRANCH}`. Этот файл не передаёт движку ownership внешнего
checkout/стенда; destructive sandbox endpoints обязаны его сохранять.

Для isolated `up.sh` пишет тот же generic repo-набор плюс `SB_K`,
`API_PORT`, `FE_PORT` и `SOURCE_BRANCH`; launcher exact-сверяет все значения. Старых
backend/frontend hooks и `BE_WT/FE_WT` fallback в исполняемом контракте нет.

Repo/project/mode/branch/stand/ports/resources закрепляются immutable artifact-ом
попытки. `resume` останавливается при любом дрейфе. Для маршрута с `ship` каждый
delivery target задаётся как `имя-repo=ветка` для имени из `profile_repositories`;
маршрут без `ship` не получает delivery actions. Typed context принимает список через
`factory context --repo имя:workspace:source:branch` и публикует его под именами профиля.
Трёхпольная форма без `branch` остаётся rolling-upgrade совместимостью для launcher-процесса,
который уже работал в момент замены отдельного `factory context`; тогда берётся общий
закреплённый `--source-branch`. Новые запуски всегда передают четырёхпольную форму.

Транзакционная instrumentation в isolated по-прежнему требует linked worktree. Primary
checkout разрешён только в explicit shared mode после проверки exact durable lease.
Cleanup использует прежний CAS и восстанавливает исходно dirty baseline побайтово; затем
обязателен `profile_instrumentation_restored`. Любая параллельная неизвестная правка или
ошибка sync останавливает попытку и ничего не перезаписывает молча.

В Go-кандидате Linux использует тот же хук `profile_instrumentation_restored TASK SCOPE_FILE`
для shared-стенда. Движок вызывает его после восстановления файлов и индекса и очищает
указатель на транзакцию после подтверждения хука и повторной проверки workspace.

Файловая политика узла дополнена явным разрешением браузера:
`policy.browser: forbid|allow` (умолчание `forbid`). Разрешение независимо от
`policy.filesystem` — узел приёмки бывает `state-only`, но браузер ему нужен, а
разведке и планированию он не положен даже при доступной записи. При `forbid`
движок кладёт `mcp__playwright*` в deny-правила запуска: браузер физически
недоступен агенту, а не «не рекомендован промптом».

Исполняемый узел route v2 обязан иметь `node.id == node.runKey.toLowerCase()`: GrigDesk и
trusted runtime выводят ключ ворот/статуса из этой связи и отклоняют неоднозначный bundle.
`timeoutClass` выбирается только из классов, известных движку. У маршрута с узлом `ship`
этот узел канонический (`SHIP`, tail, `workspace-write`, класс `delivery`, required context
`delivery`). Маршрут без `ship` не получает delivery-файл, actions или targets, а typed context
содержит `delivery.mode=disabled`.

Профиль может объявить `profile_route_node_evidence_check TASK ROUTE NODE RUN_KEY OUTCOME
RUN_ID CONTEXT_FILE`. Диспетчер вызывает его после runner и `state-only` guard для точного
`runId`; последний аргумент — owner-only typed context именно этого запуска. Ненулевой
результат превращает заявленный runner-ом `done/skipped` в `failed` с владельцем
`human`. Движок останавливает маршрут после первого отказа. Последняя непустая
строка вывода хука заменяет комментарий агента в `<RUN_KEY>_COMMENT` и попадает
в журнал стадий. Пиши диагноз последней строкой одной фразой.

Доверенные хуки `profile_route_command`, `profile_route_audit_tests` и `profile_route_node_evidence_check`
получают от движка `ROUTE_V2_ATTEMPT_DIR`, `ROUTE_V2_ROUTES_DIR`, `ROUTE_V2_PROFILE`
и `ROUTE_V2_ROUTE_HASH`. Значения берутся из проверенной попытки и заменяют
одноимённые переменные вызывающей оболочки. Для чтения файлов закреплённой ревизии
используй `$ROUTE_V2_ROUTES_DIR/$ROUTE_V2_PROFILE/$2/revisions/$ROUTE_V2_ROUTE_HASH`,
где второй позиционный аргумент — идентификатор маршрута. Текущий каталог может
измениться между запуском и продолжением.

Доверенные снимки такого hook должны лежать внутри `ROUTE_V2_ATTEMPT_DIR`/`FACTORY_CONTROL_ROOT`;
копия в provider-writable `STATE_DIR` может использоваться для отчёта и UI, но не как источник
истины следующей проверки. Проверка обязана связывать снимок с точным `runId` и не засчитывать
команду декларации evidence как чтение проверяемого исходника.

Той же проверке место и ДО сдачи: `profile_stage_result_check TASK RUN_KEY` печатает путь
исполняемого файла профиля (или ничего), движок отдаёт его агенту переменной
`FACTORY_STAGE_RESULT_CHECK`, а `factory stage-result` вызывает файл с аргументами `TASK RUN_KEY RESULT`
перед записью `done/skipped` (`failed` не проверяется). Ненулевой код — сдача отклонена: причина
из вывода файла показывается агенту, результат не записывается, агент правит и сдаёт снова в
том же заходе. Это не сторож, а его ранняя копия в руках агента: файл исполняется в оболочке
runner-а без хуков профиля и typed context, поэтому worktree и артефакты он находит сам по
`TASK`; недоступный файл сдачу не блокирует — доверенная проверка после runner-а остаётся
источником истины. Так закрыт живой случай: manifest тестов с FE unit-тестом, который VERIFY
не исполняет, отклонялся только post-mortem, и причину человек носил агенту сам.

Для `executor=command` профиль объявляет доверенный hook:

```text
profile_route_command TASK ROUTE NODE RUN_KEY COMMAND_ID CONTEXT_FILE
```

`COMMAND_ID` — только идентификатор из закреплённого bundle, не shell-строка. Профиль обязан
сопоставить его с заранее известной реализацией и отклонить всё остальное; движок никогда не
исполняет содержимое bundle через shell. Command-узел объявляет `fanout: single/1/forbid`,
нулевые `noResult`/`productFailure`/`providerFailure.attempts` и стратегию `none`. Допустимы
`state-only` и `workspace-write`; для проверок предпочтителен `state-only` со сторожем.
Проверка по diff обязана кормить инструменты только СУЩЕСТВУЮЩИМИ файлами: `git diff
--name-only HEAD` отдаёт и удалённые, а линтер или `php -l` на отсутствующем пути не «чист»,
а падает кодом инструмента — узел уходит к человеку с владельцем `environment` при живом
стенде. Либо `--diff-filter=ACMRT`, либо проверка `is_file()` перед вызовом.

Hook пишет в stdout ровно один JSON-объект:

```json
{
  "schema": 1,
  "outcome": "failed",
  "comment": "краткий итог",
  "failureOwner": "build",
  "findings": [{"id": "stable-contract-id", "summary": "проверяемое замечание"}]
}
```

Для `skipped` нужны `failureOwner: null` и пустой `findings`; `failed` требует владельца
и 1–32 findings с **уникальными** `id` (то же правило формы, что у `stage-result` ниже).

`done` может нести findings, но только отложенные — каждый с `"severity": "deferred"`.
Это приёмка с хвостом: работа принята, а найденное вне цели задачи уезжает к человеку на
ворота, не разворачивая сборку. Блокирующее замечание при `done` (явное `"blocking"` или
поле опущено) отвергается как противоречие. `failed` только с отложенными findings тоже
отвергается: отсутствие блокирующих findings не доказывает выполнение критериев и не
разрешает автоматически повышать исход до `done`. Отсутствие `severity` читается как `"blocking"`, поэтому
скрипты, написанные до появления поля, менять не нужно.
Ненулевой exit, лишние поля или невалидный JSON считаются отказом trusted
host-команды и не превращаются в продуктовый исход. Так детерминированные SHA/check/test
проверки выполняются до семантического LLM-review и не расходуют model call.

Цена нарушения — не «отклонённое поле», а вставший маршрут: вердикт разбирается ПОСЛЕ того,
как команда отработала и записала свои артефакты, поэтому непринятый JSON даёт
`dispatcher остановлен fail-closed (код 78)` на узле, который фактически выполнен. Узел не
коммитится, `STALLED_HUMAN=1`, `resume` упирается ровно в то же место — детерминированно,
без вмешательства человека маршрут не поедет. Диагностика: `t<TASK>.stages.log` — «код 78»
сразу за «узел <N>: подготовка к исполнению», при этом `t<TASK>.route-v2.log` пуст (модель не
звалась), а артефакты узла на диске свежие.

### Тесты профиля на агентском этапе

В изолированной задаче у агента основного маршрута с `filesystem: "state-only"` можно
задать `policy.profileTests`. Значение — идентификатор набора из профиля по шаблону
`^[a-z0-9][a-z0-9_-]{0,40}$`. Имя узла и наличие браузера значения не имеют.
Назначение запрещено для разведки, команд, ворот и этапов с правом записи.

```text
profile_route_stage_tests TASK ROUTE NODE RUN_KEY describe ID
profile_route_stage_tests TASK ROUTE NODE RUN_KEY run ID CONTEXT_FILE
```

- При старте и продолжении движок запрашивает описание каждого назначенного набора
  на достижимых этапах. `describe` работает до подготовки стенда, без контекста попытки
  и побочных эффектов, за 15 секунд. Верни код 0 и одну строку `ID<TAB>описание`
  в UTF-8. Описание занимает от 1 до 300 печатных символов. Отсутствие хука, пустой
  ответ, другой ID или отказ профиля блокируют запуск до первого исполнителя.
- При входе на этап движок вызывает `run` с проверенным ID и контекстом узла.
  Проверь допустимость набора повторно. Используй объявленные команды и ограничивай
  время выполнения. Сверяй задачу, рабочую копию, попытку, маршрут и этап. Права
  процесса агента остаются прежними. Рабочая копия должна остаться неизменной.
- Верни код 0 и один JSON-вердикт формы `profile_route_command`. В `comment` дай
  краткое описание охвата и ссылку на отчёт конкретного визита без секретов.
  При `done` и `skipped` укажи пустой `findings` и `failureOwner: null`.
  При `failed` передай владельца и блокирующие замечания. Обязательный пропуск
  не даёт закрыть этап положительным ответом агента. Движок фиксирует
  `failed/environment` с замечанием `profile-tests-skipped`.
- Явное назначение на `AUDIT` заменяет прежний повтор только для этого узла.
  Без нового поля остаётся прежний контракт. Не передавай пути или команды в политику.

Разбор [порядка вызовов](../grigdesk/pipeline/stage-checks.md) и
[пример с изменёнными тестами](../grigdesk/pipeline/profile-sample-checks.md).

### Независимый повтор тестов в аудите

Хук необязателен. Движок допускает его для `isolated` и агентского узла
`audit` с ключом `AUDIT` и политикой `state-only`. При такой конфигурации
хуки команды и проверки доказательств получают `ROUTE_V2_AUDIT_TESTS=1`,
иначе `0`. Признак описывает этап, наличие набора определяет сам профиль.

```text
profile_route_audit_tests TASK ROUTE audit AUDIT describe
profile_route_audit_tests TASK ROUTE audit AUDIT run ID CONTEXT_FILE
```

- `describe` работает без побочных эффектов и стенда, до 15 секунд.
  Пустой stdout и код 0 отключают повтор. Иначе верни одну строку
  `ID<TAB>описание` в UTF-8. ID соответствует `^[a-z0-9][a-z0-9_-]{0,40}$`,
  описание содержит до 300 печатных символов. Его увидят автор плана, скептик
  и аудитор. Для маршрутов без набора возвращай пустой ответ.
- `run` получает объявленный ID и путь к доверенному контексту конкретного
  визита. Сверяй задачу, маршрут, попытку, стенд и файлы тестов с закреплённым
  снимком. Профиль выбирает команду и аргументы, ограничивает время, отключает
  внешние уведомления и не меняет рабочую копию. Агент не передаёт команду.
  В общий журнал и модель передавай только краткие результаты без секретов.
- Верни код 0 и один JSON-вердикт формы `profile_route_command`. При `done`
  и `skipped` ожидаются `failureOwner: null` и пустой `findings`. При `failed`
  укажи владельца и блокирующие замечания. Ошибка запуска хука или разбора
  ответа останавливает выполнение до запуска агента.

Порядок вызовов, повторные попытки, фиксация результата и проверка неизменности
исходников описаны в [проверках этапов](../grigdesk/pipeline/stage-checks.md).

### Проверяющий command-узел вычитает унаследованные дефекты

Инструмент проверки шире задачи: линтер идёт по всему файлу, прогон — по всему spec-файлу,
сборка — по всему проекту. Дефект вне объёма задачи, существующий на базовой ревизии,
замечанием задачи не является и в `findings` не попадает **вовсе** — ни блокирующим, ни отложенным. `deferred` —
это хвост самой работы, который поедет к человеку на ворота; чужой давний дефект туда не
относится и делает хвост нечитаемым. Невыполненное требование самой задачи блокирует
и при красной базе; прошлый проверочный проход не заменяет базовую ревизию.

Порядок для профильного скрипта:

1. посчитать базовую ревизию задачи (обычно `git merge-base` рабочего дерева с интеграционной
   веткой) и положить её в typed context узла — движок про git не знает ничего и подсказать
   её не может;
2. прогнать ту же проверку на базовой ревизии, вычесть совпавшие дефекты по стабильному
   ключу инструмента (файл + правило + сигнатура), а не по номеру строки: строки едут;
3. где инструмент умеет охват по диффу — включить его и не платить за второй прогон;
4. унаследованное отдать отдельным списком в `comment` и в собственный артефакт-сводку;
5. если разделить нечем — сказать это в `comment` и не превращать неразделённое в
   блокирующие замечания.

Цена нарушения не «лишнее замечание», а вставший маршрут. Чужой дефект, поданный
блокирующим, разворачивает маршрут к автору; автор справедливо его не чинит; проверяющий
находит его снова; набор finding id не меняется, и runtime фиксирует `no-progress` и зовёт
человека. Цикл детерминированный — сам он не рассосётся. Пропущенный чужой дефект не стоит
ничего: он и так лежал в репозитории до задачи.

Тот же порядок обязателен и для проверяющих `executor=agent`: он записан в общем блоке
промпта этапа, чтобы правило было одно на оба
сорта узлов.

Поэтому диагностику (кто из провайдеров выпал, что пропущено) command-узел кладёт в `comment`
и в собственные артефакты-сводки, а `findings` отдаёт только вместе с `failed` и по одному на
причину: список «по одному finding на каждый выпавший элемент» ломается сам собой, как только
элементов становится двое — одинаковые `id` движок отвергает.

Контракт stdout проверяйте через выполнение командного узла на изолированном профиле.
Парсер вердиктов находится в `utilities/factory/internal/hooks/command.go`.

Схема profile-скрипта всегда шире контракта движка, и проверки одного лишь JSON на выходе
скрипта рассинхрон не ловят. На этом уже вставал боевой маршрут с кворумом нескольких мнений:
тест профиля прямо закреплял ассертом `done` с информационным `findings` — форму, которую
движок не принимает, — и маршрут останавливался каждый раз, когда один исполнитель не отвечал.

## Status protocol v2

Попытка этапа получает `run_id`, `epoch` и capability token через унаследованный FD.
На Darwin для прямого status-канала путь к проверенному читателю задаёт сам
host запуска. Профиль продолжает отдавать статус теми же командами.

Terminal результат:

```text
stage-result --task N --stage BUILD --run-id ... --epoch ... done
stage-result ... skipped "причина"
stage-result ... failed "причина"
stage-result ... --failure-owner build \
  --finding "stable-contract-id=краткое проверяемое замечание" failed "причина"
stage-result ... --finding-deferred "stable-id=дефект вне цели задачи" done "что принято"
```

Точную команду движок добавляет к prompt перед запуском. Профиль должен формулировать условия
`done`, `skipped` и `failed`, но не собирать run-id/token самостоятельно.

`--finding` и `--finding-deferred` различают вес замечания. Первое возвращает работу автору,
второе — нет: отложенная находка не открывает цикл ремонта, не участвует в сторожах топтания
и живёт до ворот приёмки, где движок выкладывает её человеку в `t<task>.deferred.md`. Отказ
из одних отложенных находок отклоняется, автоматического `done` нет. Блокирует нарушение
требования задачи или доказанная регрессия. Недоступность обязательной проверки не доказывает
дефект автора, но препятствует приёмке: `failed/environment`, `failed/human` при необходимом
решении либо штатный `skipped` с остановкой у человека. Только явное решение человека может
исключить критерий; зелёные тесты не заменяют недоступную обязательную браузерную проверку.

Typed `failed` допускает ровно одного владельца пачки:

- `build` — дефект реализации продукта;
- `tests` — неверный, нестабильный или неполный тест;
- `environment` — стенд, зависимости или локальная конфигурация;
- `plan` — неверное требование либо утверждённый план;
- `human` — корректный вариант требует решения человека.

Finding id имеет kebab-case формат и остаётся тем же при повторной проверке той же проблемы.
Менять id ради обхода лимита нельзя; исчезнувший finding не включается в новый вердикт.

Форма замечания ограничена, и границы жёсткие: `id` — kebab-case до 64 символов, уникальный
в пачке; `summary` — ОДНА строка 1..500 символов без переводов строки и управляющих символов;
замечаний 1..32. `summary` — ярлык замечания, а не разбор: доказательства, числа и цитаты
кладутся в файл этапа в `STATE_DIR`, на который ссылается причина. Нарушение любого правила —
отказ команды с кодом 2, и `stage-result` печатает в stderr НАЗВАННОЕ правило (какое поле,
какой замер, какой допуск). До появления этого сообщения скептик в одном прогоне 17 минут
не мог отчитаться из-за слишком длинного `summary`, угадывал причину пробными вызовами — и
терминальный исход узла закрыл случайный плейсхолдер из диагностического вызова.
Canonical verdict хранится в run capability record и immutable event, а не в свободных полях
pipeline. Старый `failed` без metadata остаётся совместимым для уже опубликованных prompts.

Agent/command node может объявить полный объект `onFailure` со всеми пятью владельцами.
При typed `failed` runtime выбирает этот переход; без `onFailure` либо для legacy failed
используется `on.failed`. В typed context производная проверенного hash-chain доступна как
`evidence.findings.open` и `evidence.findings.closed`: успешный повтор source-узла закрывает
его прежние findings, история при этом не переписывается.

Для нетерминальных данных есть `stage-progress`. Допустимы только:

- `ROUTE`, `ROUTE_BY`, `SIZE`, `TRIVIAL_ESCALATED`;
- `PLANS`, `SKEPTIC`, `VALIDATE`, `TRANSLATOR`.

Примеры формулировок prompt:

```text
Опубликуй ROUTE dev ROUTE_BY scout через добавленную stage-progress команду,
затем заверши stage-result done.

Опубликуй PLANS done SKEPTIC done VALIDATE done TRANSLATOR done,
затем заверши stage-result done.
```

`ROUTE_BY=human` может выставить только control path. Агенту разрешены `scout` и `escalation`.

Terminal result принимается compare-and-set только для активных `run_id + epoch + token`.
Поздний ответ предыдущей попытки отклоняется.

`retry.productFailure` — повтор текущего узла до применения перехода `on.failed`/`onFailure`.
Поэтому комбинация `productFailure > 0` и rewind проверочного failed запрещена для новых
typed-переходов: исправить вход
проверяющего может только узел-цель возврата, а повтор до rewind снова увидит прежний план,
тесты или diff. Для автора/BUILD допустим `productFailure > 0`, если его `failed` не ведёт
на другой узел и повтор действительно способен исправить собственный результат.

## Prompt этапа

Хороший prompt-файл исполняемого узла immutable bundle отвечает на четыре вопроса:

1. что сделать;
2. откуда взять вход и куда записать артефакт;
3. какой project-specific командой проверить результат;
4. при каких условиях завершить `done`, `skipped` или `failed`.

Общий служебный блок движка поверх prompt замыкает scope описанием и критериями задачи,
явными исключениями и прямыми решениями человека. Профильный prompt не должен объявлять
план, разведку, отчёт или finding самостоятельным источником требований. Каждое изменение,
тест и блокирующий finding связываются с точным критерием; остальное записывается как
неблокирующий `outside scope / follow-up` и не ведёт к rewind.

Проверяющий узел обычного маршрута на повторе сначала проверяет открытые findings,
исправления и их регрессии, сохраняет id одной проблемы и не переоткрывает закрытое без
новых доказательств. Новый доказанный дефект требования остаётся блокером на любом проходе:
пропуск при прошлом вердикте не является доказательством предсуществования на базе.
Он сдаётся через `failed` и `--finding`, а не deferred. Runtime ограничивает число ремонтов,
сохраняя failed-verdict и открытые findings при остановке у человека. Повтор owner + ids,
расширение набора, осцилляция и устойчивое ядро могут дать `no-progress`; hard limits и общий
бюджет остаются конечными. Остановка не является успешной приёмкой. Вкус и поведение сверх
задачи по-прежнему не блокируют. Автор включает `evidence` в requiredContext.

Из этого правила есть одно исключение, и профиль включает его сам. Замечание может нести
необязательный якорь (`--finding-anchor "id=путь"`), а вердикт — необязательный охват прохода
(`--reviewed "путь"`, до 64 путей). Новый id, чей якорь не значится ни в одном объявленном
охвате этой серии, движок считает первой встречей с артефактом, созданным во время ремонта, и
проводит обычный автоматический возврат вместо остановки. Prompt проверяющего узла, который
хочет такой автономии, обязан требовать обе метки: без `reviewed` отсев не включается вовсе,
а якорь на уже просмотренный путь оставляет прежнюю остановку. Формулировать в prompt честно —
объявлять просмотренным только то, что агент открывал: пропущенный файл нельзя будет назвать
новым, и маршрут встанет там, где мог бы доехать сам.

У маршрута с `loop` ведущий сам проверяет прогресс ремонта и уточняет задание в границах
постановки. На дуге lead → worker повторные и новые finding id не включают `no-progress`
или предел серии: все передачи ограничивает `PROFILE_LOOP_MAX_ROUNDS`. Стабильные id
сохраняются до закрытия требования; переименование ради продолжения не требуется.
Граница этапа проверяется по свежему результату исполнителя и точному списку закрываемых id.

Для проверочного этапа эти исходы обязаны различать дефект продукта и возможности runner-а:

- проверка реально запустилась и доказала дефект — `failed`;
- проверка прошла — `done`;
- проверка не смогла стартовать из-за sandbox/network/Docker/отсутствующего инструмента —
  `skipped` с точной причиной и списком непроверенного.

Недоступность среды резервного ИИ нельзя выдавать за дефект кода и возвращать в BUILD:
иначе совместимый failover формально срабатывает, но конвейер зацикливается на проверке,
которую этот runner физически не может выполнить.

То же правило действует для проверок внутри `BUILD`: невозможность запустить тест из-за
изоляции runner-а фиксируется как непроверенный риск, а не как доказанный дефект реализации.
Если линтер проверяет целые изменённые файлы, профиль обязан отделять новые нарушения от
долга в базовой версии. Ненулевой exit code без сравнения с baseline не является основанием
возвращать задачу в `BUILD`.

Следующий этап должен читать подготовленный артефакт, а не повторно сканировать весь проект.
Background workflow запускать нельзя: этап синхронный, а фоновой процесс осиротеет.

## Fanout

Fanout задаётся только в `node.fanout` immutable bundle. Runtime поддерживает
`single/1/forbid` и `parallel/N/{forbid|allow-single}` только для `state-only` agent-узлов.
`forbid` требует native capability `fanout` у выбранного runner. `allow-single` явно
деградирует к последовательному разбору независимых зон внутри того же run; это остаётся
одним terminal result и одним переходом route. Command-узел всегда single.

Параллельная запись в один workspace и параллельные замеры на одном shared-стенде запрещены:
server и engine отклоняют parallel при любой файловой политике кроме `state-only`. Максимум
исполнителей приходит из bundle, фактический fanout пишется движком в telemetry.

### Лимит времени этапа

У agent-узла `policy.timeoutClass` из закреплённого бандла выбирает порог простоя
и необязательный общий потолок для каждого запуска исполнителя. Владелец сервера
меняет значения через `GRIGDESK_FACTORY_AGENT_TIMEOUTS` в машинном `.env`.
Профиль выбирает класс при авторинге маршрута. Валидаторы отклоняют новый bundle
с неизвестным именем класса. Если при исполнении имя недоступно, движок пишет
предупреждение и применяет `standard`.

[Контракт таймаутов агентских узлов и таблица дефолтов](../grigdesk/pipeline/agent-timeouts.md).

## Схема GrigDesk

`profiles/<name>/graph.json` обязательна как явный capability/config marker. GrigDesk не строит
fallback-схему, а topology, подписи, переходы и optional outcomes читает из опубликованного
immutable route catalog.

До публикации профиль оставляет `capabilities: []`. Правильный порядок активации:

1. проверить source definition, prompts, переходы и no-ship topology локальным тестом профиля;
2. опубликовать bundle во временный store и перечитать каждый immutable hash;
3. выполнить CAS-публикацию в live catalog;
4. отдельным последним действием включить `"route-v2"` в `graph.json`.

Генератора shell-маршрутов и синхронизации route arrays с UI-графом нет.

### Профиль, который задач не ведёт

Проект в `profiles/` можно настроить только для чата. В этом случае профиль задаёт
контекст, пути исходных репозиториев и разрешения агента. Запуск маршрутов отключают
полем `graph.json`:

```json
{ "capabilities": [], "launchable": false }
```

`factory-check` тогда не требует от него route-хуков, стенда и runner config, а печатает одну
строку «профиль задач не ведёт» и не портит общий код возврата. Поле нужно именно проверке:
движок его не читает, и `factory start` откажет fail-closed сам — по отсутствующей capability.
Отсюда запрет: `launchable: false` вместе с `"route-v2"` в `capabilities` — ошибка проверки
(код 1). Иначе прогон бы шёл, а route и стенд оставались непроверенными; это хуже любого из
двух состояний по отдельности.

Появилось поле не для красоты вывода: пока его не было, `factory-check` без аргументов не мог
вернуть ноль ни при каком состоянии профилей — «ЕСТЬ ПРОБЛЕМЫ» перестало отличать сломанный
конвейер от профиля, у которого конвейера нет по замыслу, и проверку перестали читать. Вернуть
профилю запуск снятием этого поля нельзя: это работа «нового проекта»
([NEW-PROJECT.md](NEW-PROJECT.md)) — девять хуков, опубликованный бандл и решение про стенд.

## Debug

Debug не является profile hook:

```bash
bin/factory profile <name> debug set verbose --for 2h
bin/factory profile <name> debug clear
```

Настройка хранится отдельно от runner config, не меняет routing revision и не выдаёт агенту
новых прав. Prompt, credentials и capability token в trace не пишутся.
Глобальный уровень — верхний предел: профиль может сузить его, но не включить трассу
при глобальном `off` и не поднять уровень выше глобального.

## Проверка профиля

Без GrigDesk и model call:

```bash
bin/factory profile-check <name> --quick
```

На рабочем хосте перед первым запуском задачи:

```bash
RUN_HOST_PREFLIGHT=1 bin/factory profile-check <name> --host-preflight
```

Исходная сборка Go принимает `bin/factory profile-check <name> --quick` и
`RUN_HOST_PREFLIGHT=1 bin/factory profile-check <name> --host-preflight`. При опущенном имени
проверяются профили из выбранного `FACTORY_PROFILES_DIR`. `--quick` создаёт временные
state, config и XDG-каталоги на время проверки.

Проверки должны подтвердить:

- либо `launchable: false` — профиль честно не ведёт задач, проверки запуска пропущены;
- capability и обязательные workspace/stand hooks;
- canonical runner config;
- форму хоста стенда (`PROFILE_SERVICE_HOST`);
- model policy и coverage;
- metadata-only readiness рабочего хоста.

Schema, prompts, переходы и no-ship topology проверяет source-тест маршрутов профиля до
live-публикации.

## Host command готовности и восстановление перехода

Профильная проверка/ограниченный ремонт стенда объявляются как обычный commandId с
state-only capability. Hook проверяет task/attempt/workspace ownership до первого эффекта
и печатает command verdict; stdout обязательно проверяется настоящим `_route_v2_command_result`.
Маршрут задаёт возврат environment в эту команду явно. Агенту не выдаются Docker/DB права.

Сохранённым исходом agent/command и повторами записи владеет общий host runtime; профиль
не читает receipt как полномочие продвинуть курсор. Публичный API существующих hooks не
изменяется. Подробности: [pending transition](../grigdesk/pipeline/pending-transition-recovery.md).
