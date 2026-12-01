# Сирота запуска: маркер после смерти юнита и витрина в архиве

Симптом (30.11.2026, задача #NNNN профиля со слотами, Linux, packaged-сервер). Первый
`launch` вернул 500 «factory: состояние попытки изменилось: задача уже имеет активную
попытку» (юнит вышел с 73, реестра нет, слот освобождён). Каждый следующий `launch`,
включая `autoStart:false`, отвечал 409 `run_exists` «Предыдущий запуск уже передан движку,
но его trusted identity ещё не подтверждена» — до перезапуска сервера; `close`/`stop`/
`sandbox/down` отвечали 404 `not_found`. Ранее тот же день: `launch` вернул `started` +
«демон не подтвердил PID за 10с», юнит 16 минут поднимал стенд и прогнал PLAN до
`exhausted`, `state/t<TASK>.pipeline` не появился, слот 0 остался reserved.

## Причина 1 — маркер без пути снятия (сервер)

`taskLaunchPending` ставится до `spawnRouteEngine` и снимался только по подтверждённой
identity, доверенным состояниям реестра и четырём доказанным отказам до side effect.
Ветка `unitExited` (юнит вышел, identity не подтверждена) снимала лишь новую резервацию
слота, а `inspectLaunchState` при отсутствии реестра проверяла живость юнита только без
резервации: осиротевшая резервация превращала `absent` в вечный `bootstrap`.

Решение — [контракт запуска](launch-state-contract.md#снятие-fail-closed-маркера):
`unitExited` снимает маркер и резервацию независимо от `slot.source` и пишет level 40 с
`task`, `rc`, хвостом журнала и `markerCleared: true`; инспектор всегда проверяет юнит,
а мёртвый юнит с резервацией старше окна bootstrap (`RESERVATION_TTL_MS`) — доказанная
сирота (`absent`, `orphan: true`); `close`/`stop` отвечают `ok` тому же признаку.

## Причина 2 — витрина писалась в архив (движок, `internal/state/projection.go`)

`findProjection` читает активный `t<TASK>.pipeline`, а при его отсутствии — архивный
`archive/t<TASK>.pipeline` (route reconstruction после архива). `projectionWriter.write`
публиковал витрину в найденный путь целиком. После `sandbox/retry` (abandon → down →
`archiveTaskFiles` переносит старую витрину в archive → новый start) активного файла нет,
архивный есть — и новая попытка все 16 минут писала проекцию в архив. Доказательство:
`stat` архивного файла — birth 21:26:32 (его создал ручной `abandon`), хотя попытка
началась в 20:42; в файле `ATTEMPT_ID` новой попытки, `PLAN=exhausted`, `ORCH_PID=` пуст.

Серверной гонки нет: `/sandbox/down` и `/sandbox/retry` awaited `archiveTaskFiles`
до ответа HTTP и до нового `start`. Исправление — `write` читает и публикует только
активный файл; архивный остаётся замороженным следом прежней попытки и не отдаёт свои
поля новой. Тест `TestProjectionWriteNeverTargetsArchive` (`go test ./internal/state/`)
падает на прежнем коде с «активная витрина не создана».

## Проверка

- Сервер: `tests/server/factory-launch-orphan.test.js` — отказ 73 без реестра → маркер
  снят, слот свободен, повтор доходит до движка; мёртвая сирота → `close`/`stop` ok и
  резервация снята; свежая резервация держит fail-closed (`not_found`, 409 `run_exists`);
  после `started` с мёртвым юнитом старая резервация пропускает повтор.
  `tests/server/fixtures/factory-launch-preparation.mjs`: `runner_preflight_failed` с
  мёртвым юнитом снимает pending. Живой юнит без реестра по-прежнему 409 —
  `factory-launch-runner.test.js` «два start одной задачи сериализованы».
- Движок: `go test ./internal/state/ ./internal/engine/` зелёные с правкой.
- Непроверено: живая воспроизводка на packaged-сервере (нужен ручной перезапуск сервера
  и новая сборка движка в пакете). Ledger-сирота — попытка в control-ledger без проекции —
  с 01.12.2026 гасится сервером штатным abandon при close/stop
  ([контракт запуска](launch-state-contract.md#признак-мёртвой-сироты-в-lifecycle));
  тест `factory-launch-orphan.test.js` закрывает сценарий: abandon в `factory.calls`,
  повторный launch доходит до движка.

## Комментарии трекера в тикете — тот же день

Оба тикета задачи собрались без секции `[Комментарии к задаче из трекера]`, хотя
`GET /api/tracker/<driver>/task/<id>/comments` возвращал 29 комментариев, а предупреждения
«комментарии для тикета не получены» в журнале не было. Разбор: `resolveTaskTarget` отдаёт
в `sourceTracker` адресный `TrackerFacade` (`forDriver`) с рабочими `capabilities()` и
`taskPageData()` — packaged-режим после рестарта тут ни при чём; драйвер (установленный
v0.2.1 и рабочая копия) при таймауте бросает `TrackerError` 502, а не пустой список —
таймаут был бы виден как предупреждение. Молчаливыми были три ветки `ticketSections`:
трекер не выбран, `capabilities.comments === false` и «драйвер вернул пусто / всё
отфильтровано». Теперь каждая пишется level 30 с `task`, `source` (trackerId), `comments`
и `reason` (`no_tracker` | `comments_unsupported` | `empty` | `all_filtered`); отказ
драйвера, как и раньше, level 40, а его текст уезжает полем `warnings` в ответ `launch`.
Проверки — `factory-launch-orphan.test.js` (четыре сценария ticketSections). Структурированный
журнал packaged-сервера после рестарта 21:18 в `state/grigdesk-server.log` не писался, поэтому
какая из веток сработала 21:20, по журналу не восстановить.
