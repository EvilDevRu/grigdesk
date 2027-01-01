# GitHub Issues

Канал принимает новые Issues (`issues/opened`) из одного репозитория на `github.com`.
Каждое обращение сразу образует отдельную карточку (`settleMs=0`). Запросы на слияние,
комментарии, правки и вложения не обрабатываются.
Правило связывает идентификатор репозитория с проектом GrigDesk.
Параметры задачи на доске задаются отдельно и необязательны.

У rule есть отдельный additive opt-in `agentSearch`.

Этот opt-in относится только к будущему внешнему корпусу GitHub.

Старый файл без поля и новое правило
нормализуются в `agentSearch: false`; человеческий Inbox от него не зависит. Обычный
`PUT /api/github/rules` не принимает это поле и при редактировании kind/B24 сохраняет
его текущее server-owned значение; перенос rule в другой project fail-closed сбрасывает
opt-in. Переключение доступно только отдельной ручкой
`PUT /api/github/rules/agent-search` с exact `repositoryId`, boolean `enabled` и CAS по
`expectedPolicyFingerprint`, полученному из `GET /api/github/rules`. Canonical SHA-256
fingerprint включает account, repository и всю нормализованную policy, в том числе
`agentSearch`; stale форма получает `409 github_rules_stale_policy`. Этот CAS-контракт не
подменяет будущие durable policy epoch и `PolicyScopeFence`: до их появления агентский
поиск по внешнему корпусу не считается готовым к production.

`POST /api/github/connect` проверяет repository через authenticated REST, использует
immutable `repository.id`, создаёт управляемый webhook только на operator-owned HTTPS
callback и завершает connection лишь после signed ping на
`POST /hooks/github/:ingressRef`. HMAC-SHA256 проверяется по exact raw body до JSON parse.
Ingress также сверяет hook ID, target/repository ID, generation и delivery GUID.

Dedupe durable по двум ключам: transport `X-GitHub-Delivery` и semantic
`repository.id + issue.id`. После connect/start и затем раз в пять минут bounded REST
reconciliation восстанавливает потерянные webhook deliveries; pull requests отбрасываются.
При недостижимой сохранённой boundary cursor не продвигается и канал становится degraded.
Issues REST возвращает mutable текущую проекцию: обычный edit уже известного issue является
semantic duplicate/no-op. Первый принятый snapshot остаётся immutable, archive sequence и
activation не двигаются, а повторная reconciliation продолжает работу без ложного conflict.

Disconnect немедленно закрывает локальный ingress, затем удаляет только сохранённый remote
hook. Если GitHub недоступен, состояние становится `remote_cleanup_pending`; повторный
disconnect повторяет cleanup. Operator-only `POST /api/github/force-forget` требует
`{"confirmOrphanHook":true}` и допускает оставшийся remote orphan hook. Account data purge
в v1 отсутствует.

Для подключения задайте в `GRIGDESK_GITHUB_WEBHOOK_BASE_URL` публичный HTTPS-адрес
без параметров и фрагмента, например `https://example.org/hooks/github`.
Сервер добавляет к нему только `/<ingressRef>`. Адреса по умолчанию нет.
Для одного репозитория нужен fine-grained PAT с правами Metadata read, Issues read
и Webhooks write. Установка и тесты не создают вебхук на GitHub.

## Проверка приёма

В разделе «Настройки → Интеграции → GitHub» клиент Qt позволяет подключить, проверить
и отключить репозиторий (`client/core/modules/settings/channels.go`). Формы правила
и переключателя приёма GitHub в Qt нет. Переключение приёма в `client/core/incoming/read.go`
доступно только для Telegram.

Проверить настройки можно тремя запросами к API сервера с авторизацией.

1. В `GET /api/github/status` проверьте `fullName` и `connection`. После подписанного
   подтверждения ожидается `connected`. Без сохранённого подключения фоновая сверка
   пропускает запуск (`GitHubConnection.tick` в `server/src/lib/github/connection.ts`).
2. В `GET /api/github/rules` должно быть правило для этого репозитория с действующим
   проектом. При пустом массиве `rules` архив не попадает в очередь. Правило задаётся через
   `PUT /api/github/rules`.
3. В `GET /api/inbox/status` найдите канал `github`. Для новых обращений нужны
   `plugin: enabled`, `connection: connected` и `participation: active`.
   Приём включается отдельно через `POST /api/inbox/channels/github/activate`
   с текущей `activationVersion`. Обращения, открытые до первого включения,
   [остаются за границей приёма](activation-and-decisions.md).

До первого подключения статус очереди может показать `degraded` с ошибкой
`channel_disconnected`. Сверьте его со статусом GitHub. Если там `configured: false`
и `connection: disconnected`, серверу ещё неоткуда получать Issues.

Отсутствие вебхука у репозитория исключает немедленную доставку. Если подключение
уже было подтверждено и сохранено, сверка через REST может продолжать получать Issues.
Проверять доставку следует по новому issue, созданному после включения приёма.
Условия отбора проверяют `tests/server/github-inbox-channel.test.js`,
подключение и сверку — `tests/server/github-connection.test.js` и
`tests/server/github-reconciler.test.js`.
