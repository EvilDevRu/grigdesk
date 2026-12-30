# Кэш серверного payload

Обозначения I/D/R, команды prepare/verify/prune и границы владения процессами собраны
в [обзоре одиночного ELF](server-binary.md). Установка и сохранение backup —
[отдельный контракт](server-binary-install.md); ручная уборка ниже не заменяет откат.

Общий `shared/node/payloadCache.ts` публикует приватный staging под package lock:
сначала файлы, затем внутренние ссылки, полный SHA/size/mode/composition verify и marker,
после этого atomic rename. Поколения имеют root 0700, файлы 0444/0555 и marker 0600.
На macOS режим новой ссылки зависит от umask. Распаковщик применяет режим из описи
к самой ссылке через `lchmod` перед проверкой состава.
Данные сервера выбирают `D/runtimes/server`, API cache override отсутствует.

Marker format 2 связывает packageId, payloadSha256 и bigint lstat fingerprints:
ino, size, mode, mtimeNs, ctimeNs. Warm проверяет полный состав и fingerprints без
открытия ZIP и без hashes файлов. Изменение ctime либо явный fullVerify вызывает полный
пересчёт; snapshot повторно проверяется после чтения bytes.

Сервер восстанавливает отсутствующий, неразбираемый или несовместимый marker после полного
verify. Чужая identity, marker-link, повреждённые bytes и лишние файлы дают именованный отказ;
готовое поколение не удаляется. DeepSeek adapter сохраняет строгий отказ для повреждённого marker.
Обновление marker идёт через существующий inode с O_NOFOLLOW под package lock.

`afterReady` вызывается под тем же lock до возврата как нового, так и прогретого поколения.
Он позволяет опубликовать владение процессом без окна между готовностью и освобождением lock.

## Владение процессами и попытками

`binary/leases.ts` создаёт lease формата 1 в `leases/<packageId>/<UUID>.json` (0600).
`materializeWithLease` публикует её в `afterReady`, удерживая lock распаковщика. Prepare
принадлежит PID/starttime родителя probe. Launcher под тем же package lock добавляет себя,
отправляет exact IPC ACK и после spawn добавляет worker. Координатор снимает только свою
identity; cleanup launcher не снимает worker. Проверка `/proc/<pid>/stat` отличает PID reuse,
zombie и отсутствующий PID от временной ошибки доступа. Неизвестное состояние сохраняет R.

Попытка получает durable reservation до запуска engine: host сначала сохраняет registry
`state/control-roots.json`, затем `CONTROL/server-runtimes/reservations/<UUID>.json` и индекс.
Смерть PID и возраст не снимают reservation. Движок сам генерирует attempt ID; после
публикации immutable attempt directory, до active pointer он вызывает `factory-runtime-pin`.
Helper проверяет checksum и exact identity read-only, публикует authority pin через CAS,
затем производный индекс `attempt-pins/<scope>/<attempt>.json`, после этого снимает reservation.
Ошибка bind оставляет orphan directory и reservation и не допускает первый provider.

Authority находится в `CONTROL/server-runtimes/<scope>/<attempt>.json`, вне provider state.
Scope — SHA256 canonical JSON именованных физических control/state/profile roots. Pin не
меняет attempt, catalog, route, cursor или result. GC перечитывает все зарегистрированные
roots; потеря derived index не означает отсутствие pin. Ошибка чтения прежнего root и
потеря registry означают keep. Только проверенный immutable terminal (`finished`/`abandoned`)
освобождает reference. Legacy/source pins имеют nullable packageId и не удаляются GC.

`--release-preparation` подтверждает полную kernel identity координатора. Повтор после ACK
сохраняет server owners и успешен по квитанции `state/released-leases/<id>/<token>.json`.
Случайный чужой token без квитанции получает отказ. Квитанции не удерживают поколения.
Host helper в режиме `run` записывает lease scope leader и engine child; переживший сервер
движок сохраняет собственное владение. Эти metadata не передаются через публичный API.

## Продолжение после смены сервера

Перед командой существующей попытки `prepareFactoryRouteLaunch` проверяет authority pin.
Для исполнения маршрута engine, его `FACTORY_HOME`, helper Node и resources берутся из одного
закреплённого runtime.
Пути внешних CLI, profiles, control и provider state остаются общими. Настройки окружения и
`extraEnv` не подменяют закреплённый runtime. Синхронный gate и отвязанный resume используют
одну границу выбора; новая попытка резервирует текущую поставку.
На macOS читающий `work-time` для графа пользуется тем же выбором без публикации pin.
Если затем `goto` отклонён из-за незавершённой очистки, закрепление не появляется.

Если закреплённый движок возвращает `runner_preflight_incompatible`, сервер один раз
снимает pin и повторяет resume на текущей поставке. Основание — строгие маркеры
несовместимости поставки от **всех** недоступных кандидатов блокирующих цепочек.
Смешанный отказ (например, несовместимость и отсутствие ключа) остаётся обычным
`runner_preflight_unavailable` и не снимает закрепление.

`unpinFactoryRuntimeAttempt` под global GC lock и lock scope удаляет authority pin,
производный индекс, пережившую reservation и ссылки реестра этой попытки. Повтор
идемпотентен. Следующий resolver закрепляет текущий runtime; attempt ID, каталог,
маршрут, каталог попытки, курсор и решения ворот сохраняются. Второй отказ возвращается
человеку; start и `gate --commit-only` автоматической перепривязки не получают.
Контракт маркера, коды GLM и граница старых поставок —
[несовместимость поставки раннера](../pipeline/runner-supply-incompatibility.md).
Исправное, но отставшее закрепление снимает человек через
[ручную перепривязку](../pipeline/runtime-rebind.md) (`/api/tasks/<id>/runtime-rebind`).
При ожидающем автоматическом решении тот же запрос готовит новое закрепление
до повторной проверки возможностей. Рабочий процесс для этого не запускается.

При `abandon` с проверенным пином снятого с поставки движка сервер выбирает текущий Go
с его helper и процессной lease. Движок проверяет точную попытку и её маршрут под замком
оркестратора и записывает terminal. Пин прежней поставки сохраняется. Проверенная
терминальная запись освобождает ссылку для GC. На macOS запуск остаётся в управляемой
сессии и требует завершённой очистки и отсутствия незаконченной миграции пина.

Первое безопасное продолжение legacy/source проверяет trusted protocol v2 и checksum identity,
затем создаёт sidecar через host CAS. Для внешнего legacy R/source packageId=null. Оно не переписывает старые attempt/catalog/route bytes.
Отсутствующий ожидаемый pin и несовместимый protocol дают typed-отказ до мутации ворот.
Возврат поддерживает обновлённый source с этим reader-контрактом.

В серверной поставке Windows сохраняется раскладка исходников с локальной
`bin/factory.exe`. При выборе исполнителя и продолжении попытки сервер
проверяет физические пути к Node и фабрике с расширением `.exe`. Протокол
и документы попытки должны иметь DACL только для чтения владельцем. Каталоги,
реестр и привязки проверяет та же фабрика по открытым дескрипторам.
Она синхронизирует файл до переименования. На Windows синхронизация каталога
не применяется, как и в `host.SyncDirectory`. Отсутствие записи отличается
от отказа проверки существующего файла.

## Ручная уборка

`pruneServerCache` вызывается только явной командой `--cache-prune --json`.
`recordServerRuntimeUsage` записывает lastUsed в `state/usage.json`; run обновляет current/previous,
prepare только отмечает использование. Usage вызывается после materialize и вне package lock.
Инициализированные registry и usage имеют отдельные маркеры: утрата истории не означает пустой кэш.

GC удерживает global lock, затем package lock и повторно проверяет usage, leases, reservation
и authority всех зарегистрированных roots. Current/previous сохраняются всегда. Более старое
поколение удаляется только после семи полных суток без использования и без защиты.
Неизвестные owner, root, index, protocol, terminal или symlink дают `unknown` и сохраняются.
Hash terminal не заменяет проверку его закрытой схемы и exact task/attempt identity.

Удаление начинается с rename в собственный private `.trash` под package lock. После rename
новый launcher создаёт R заново либо уже удерживает lease; второй GC перечитывает защиту.
При ошибке удаления целый trash возвращается на место. Частичный trash остаётся приватным
для разбора и никогда не объявляется готовым поколением. Backup ELF, profiles и chats уборка
не затрагивает. Ответ содержит deleted, retained с причиной и unknown; автоматического GC нет.
