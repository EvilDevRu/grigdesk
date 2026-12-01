# Разрешение FAMILY по каталогу CLI: алиасы Codex исчезли из каталога

Проверено 30.11.2026 на стенде конвейера: задача `1022` профиля `arsenkin`, узел `PLAN`,
исполнитель Codex, политика `MODEL_DEFAULT_CODEX_FAMILY=sol`, `VERSION=latest`, `EFFORT=xhigh`,
`SPEED=ultrafast`.

## Симптом

Узел падает через 12 секунд после запуска, в `events.jsonl`:

```text
Model metadata for `sol` not found. Defaulting to fallback metadata
The 'sol' model is not supported when using Codex with a ChatGPT account.
turn.failed
```

В `stderr.log` перед этим: «Режим скорости из профиля недоступен. Узел запущен на обычной
скорости», в lifecycle — `requestedModel: "sol"`, `resolvedModel: "sol"`, `family: null`.
Скорость при этом была доступна: `GET /api/tasks/:id/runner/options` отдавал
`gpt-6.2-sol` с `speedModes: [standard, fast, ultrafast]`.

## Причина

Движок никогда не разрешал `FAMILY` сам: `InheritedParameters` возвращал значение ключа
`MODEL_*_FAMILY` как строку, адаптер передавал его в `codex exec -m <строка>`, а разрешение
`sol → gpt-6.2-sol` делал сам CLI по алиасам каталога. 30.11.2026 в `models_cache.json`
Codex (`codex-cli 0.172.0`) у всех моделей `aliases: null` — алиасы из каталога исчезли.
24.11 тот же профиль с тем же CLI ещё разрешался. Второй симптом — следствие первого:
`checkCandidateSpeed` искал в каталоге `ID == "sol"`, не находил и резал `ultrafast`.

Шаг «resolve family policy against local catalog» был заявлен в
[ENGINE.md](../../engine/ENGINE.md), но в Go-движке не реализовывался.

## Исправление

`internal/runner/resolveCandidateModel` (вызов в `Dispatch` сразу после `prepareCandidate`,
до проверки скорости):

- действует только для исполнителей с id-каталогом (`codex`, `claude`) и только когда профиль
  задал `FAMILY`; `EXACT` по-прежнему закрепляет id без каталога, даже устаревший;
- `runner.ResolveCatalogModel` (`model_catalog.go`): точный id или алиас каталога возвращаются как есть,
  иначе запрос читается как семейство — записи вида `префикс-версия[-семейство]` (`gpt-6.2-sol`),
  `latest` или пустая версия выбирает старшую версию по числовым сегментам (6.10 новее 6.9),
  точная версия — эту запись; записи без версии (`gpt-reserve`) семейством не считаются;
- отсутствующее семейство — `model_unavailable`, недоступный каталог — `metadata_unavailable`;
  оба — ошибка префлайта: кандидат не запускается с именем семейства, дальше решает политика
  резерва (`runner_preflight_unavailable`/`incompatible` с причиной в тексте);
- lifecycle и usage пишут `requestedModel` (запрос профиля), `resolvedModel` (факт) и
  `family` (имя семейства, если оно разрешалось).

Барьеры: `internal/runner/model_catalog_test.go` — правила резолвера, числовое сравнение
версий, разрешение с фиктивным каталогом, боевой путь со снимком CLI (`ultrafast` подтверждается
для точного id), границы шага (`EXACT`, `glm`, пустая модель).

## Редактор настроек этапа применяет тот же резолвер

Правка 01.12.2026: резолвер вынесен в общий `runner.ResolveCatalogModel` и применяется
не только в `Dispatch`, но и в exact CLI настроек этапа (`internal/cli/stage_runner_settings.go`).
До этого карточка узла расходилась с запуском: профиль `MODEL_DEFAULT_CODEX_FAMILY=sol` без
`EXACT` показывал в окне узла `sol`, запуск шёл на `gpt-9.1-sol`, а «Сохранить» с изменённым
только effort отвечало 409 `model_unavailable: модель "sol" недоступна` — валидатор искал
`sol` среди точных id и алиасов (у Codex алиасов нет).

- `view` (`options`/`apply`/`show`) разворачивает семейство в `Inherited` и `Effective`
  тем же шагом, что и Dispatch: точный id и алиас — как есть, семейство — старшая запись
  с учётом `VERSION`; `EXACT` профиля не трогается (`InheritedModelExact`).
- `apply` (`validateStageSettingsPair`) принимает сохранённый выбор узла и изменённый
  только effort: эффективная модель резолвится до сверки каталога, поэтому пара
  `sol + effort` проходит как `gpt-9.1-sol`; неизвестное семейство по-прежнему даёт
  `model_unavailable` — запись остаётся согласованной с префлайтом запуска.
- Пустой или недоступный каталог в `show` оставляет профильное значение как есть:
  чтение карточки обязано работать и без metadata; `options`/`apply` по-прежнему
  отказываются с `metadata_unavailable` (код 69).

Барьер: `internal/cli/stage_runner_settings_test.go` — `view` с `FAMILY` без `EXACT`
показывает разрешённый id в `Inherited`/`Effective`, `EXACT` не трогается, apply
с изменённым только effort проходит, семейство в выборе узла разворачивается,
неизвестное семейство даёт конфликт.

## Что не менялось

`VARIANT` каталог Codex не раскрывает — движок его не разрешает. Для `deepseek`/`glm`/`qwen`
и `kimi` модель по-прежнему собирается `selectDefaultModel` из их фиксированных каталогов.
Скорость по-прежнему требует подтверждения `features list` закреплённой копии CLI.
