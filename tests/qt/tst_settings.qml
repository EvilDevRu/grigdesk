pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/settings" as SettingsUI
import "../../client/ui/theme"

TestCase {
    id: suite
    name: "SettingsDraft"

    component Channel: QtObject {
        property var calls: []
        signal received(var page)
        function reset() {
            calls = []
        }
        function fetch(request) {
            calls = calls.concat([request])
        }
    }

    Channel { id: reads }
    Channel { id: writes }
    Channel { id: storageChannel }

    Component {
        id: storageReview
        SettingsUI.StorageReview {
            property int tab: 0
            property var accepted
            pane: ({
                tab,
                visible: true,
                editing: true,
                section: "storage",
                labels: book.labels,
                session: form,
                actions: {ask: (title, detail, action, callback) => accepted = callback},
                desk: {
                    port: 1,
                    language: "ru",
                    readers: {storageAction: storageChannel}
                }
            })
        }
    }
    QtObject {
        id: profile
        property var prefs
        function apply(draft, save) {
            suite.verify(save)
            prefs = draft
        }
    }

    SettingsUI.SettingsSession {
        id: form
        reader: reads
        writer: writes
        profile: profile
    }

    // Только содержимое реестра участвует в переводе встроенных полей.
    // Внешние подписи намеренно совпадают с образцами в этом каталоге.
    function definitions(name, title, action, hint, prompt) {
        return {
            builtinPlugins: {sample: {name, fields: {model: {label: title}}}},
            builtinProviders: {agent: {}},
            pluginSlots: {
                provider: {
                    popover: {"after-bars": title}
                }
            },
            blockDirectSsh: action,
            blockDirectSshHint: hint,
            allowDirectSshConfirm: prompt
        }
    }

    SettingsUI.SettingsIndex {
        id: book
        desk: ({
            language: "en",
            catalogs: {settings: {
                ru: definitions("Видео", "Модель", "Запретить SSH", "Настройка исполнителя",
                    "Подтвердите действие"),
                en: definitions("Video", "Model", "Block SSH", "Agent preference", "Confirm action")
            }},
            labels: new Proxy({prefNone: "Пусто"}, {
                get: (labels, key) => labels[key] || String(key)
            }),
            profile
        })
        session: form
    }

    readonly property var pluginPane: ({
        book,
        session: form,
        labels: book.labels,
        section: "tools",
        tab: 0
    })
    Component {
        id: pluginForm
        SettingsUI.PluginFields {
            width: 827
            pane: suite.pluginPane
        }
    }

    Component {
        id: settingRow
        SettingsUI.SettingRow {
            width: 720
            pane: suite.pluginPane
        }
    }

    Component {
        id: fieldList
        SettingsUI.SettingsFields {
            width: 827
            pane: suite.pluginPane
            compactNumbers: true
        }
    }

    SignalSpy {
        id: saved
        target: form
        signalName: "saved"
    }

    SignalSpy {
        id: updated
        target: form
        signalName: "updated"
    }

    // В каждом тесте имитируется новое открытие клиента. Профиль хранится
    // отдельно от серверных ответов и не зависит от настроек машины.
    function init() {
        failOnWarning(/.*/)
        saved.clear()
        updated.clear()
        storageChannel.reset()
        profile.prefs = {theme: 0}
        form.start()
    }

    function cleanup() {
        Skin.appearance = Skin.options.defaults
        form.clear()
    }

    function read(name, values) {
        form.load(name)
        compare(form.reading.name, name)
        reads.received({values})
    }

    Component {
        id: speechCard
        SettingsUI.SpeechInstallation {
            id: card
            width: 800
            property var confirmed
            property var sent: []
            pane: ({
                visible: true,
                editing: true,
                busy: false,
                desk: {port: 1},
                labels: new Proxy({prefSpeechDownload: "Модель %1"}, {
                    get: (labels, key) => labels[key] || String(key)
                }),
                actions: {
                    ask: (title, detail, action, callback) => card.confirmed = callback,
                    run: (query, done) => {
                        card.sent = card.sent.concat([query])
                        done({unknown: true})
                    }
                },
                session: form
            })
        }
    }

    // Выбор в одной вкладке не меняет возможности другой. Вернувшись
    // к исходному движку, видим исходную модель без дополнительной записи.
    function test_independentSpeechEngines() {
        const drivers = speechCatalog()
        const values = {
            engine: "whisper",
            videoEngine: "tinyasr",
            model: "small",
            videoModel: "medium",
            language: "en",
            videoLanguage: ""
        }

        form.load("speech")
        reads.received({values, info: {drivers}})
        compare(book.voiceItems("engine").map(item => item.id), ["whisper", "tinyasr"])
        compare(book.voiceItems("videoEngine").map(item => item.id), ["whisper", "tinyasr"])
        compare(book.voiceItems("model").map(item => item.id), ["", "small", "medium"])
        compare(book.voiceItems("videoLanguage").map(item => item.id), ["", "uk", "ru", "auto"])
        verify(book.speechField("quality"))
        verify(!book.speechField("videoModel"))
        verify(book.speechField("device"))
        compare(book.speechComputeDrivers, ["Whisper"])

        form.put(book.field("engine", "speech"), "tinyasr")
        verify(!book.speechField("quality"))
        verify(!book.speechField("model"))
        verify(!book.speechField("device"))
        compare(book.speechComputeDrivers, [])
        verify(book.speechField("dictionary"))
        compare(form.value("speech", "model"), "small")

        form.put(book.field("videoEngine", "speech"), "whisper")
        verify(book.speechField("videoModel"))
        verify(book.speechField("device"))
        verify(!book.speechField("quality"))
        compare(form.value("speech", "videoModel"), "medium")

        form.put(book.field("engine", "speech"), "whisper")
        verify(book.speechField("quality"))
        form.apply()
        compare(form.sending.patch, {videoEngine: "whisper"})
        writes.received({values: {videoEngine: "whisper"}, info: {drivers}})
        compare(form.value("speech", "model"), "small")
        compare(form.value("speech", "videoModel"), "medium")
        verify(!form.dirty)
    }

    // Данные намеренно содержат разные списки языков и проверенных моделей.
    // Это проверяет использование ответов драйверов вместо статического списка.
    function speechCatalog() {
        return [{
            id: "whisper",
            label: "Whisper",
            scenarios: ["dictation", "video"],
            options: ["model", "quality", "compute", "vad", "dictionary"],
            models: ["small", "medium"],
            defaultModel: "medium",
            languages: ["en", "ru"],
            selected: {dictation: "small", video: "medium"},
            readyModels: ["small"]
        }, {
            id: "tinyasr",
            label: "Telegram TinyASR",
            scenarios: ["dictation", "video"],
            options: ["dictionary"],
            models: ["en-ru-uk"],
            defaultModel: "en-ru-uk",
            languages: ["uk", "ru", "auto"],
            selected: {dictation: "en-ru-uk", video: "en-ru-uk"},
            readyModels: []
        }]
    }

    // Два разных пакета одного движка не смешиваются. Начав с недостающей
    // модели встречи, повторно опрашиваем только свой журнал установки.
    function test_speechInstallationByDriver() {
        const drivers = speechCatalog()
        const values = {engine: "whisper", videoEngine: "whisper"}

        form.load("speech")
        reads.received({values, info: {drivers}})

        const card = createTemporaryObject(speechCard, suite, {driver: drivers[0]})
        tryVerify(() => !!form.reading)
        compare(form.reading.name, "speechInstallation:whisper")
        reads.received({info: {managed: true, installed: true}})
        compare(card.selected, "medium")
        verify(card.canStart)
        card.request("update", "Обновить")
        card.confirmed()
        compare(card.sent[0].target, "medium")
        compare(card.sent[0].id, "whisper")
        compare(form.reading.name, "speechInstallation:whisper")
        reads.received({info: {managed: true, installed: true, status: "running"}})

        const second = createTemporaryObject(speechCard, suite, {driver: drivers[1]})
        tryVerify(() => !!form.reading)
        compare(form.reading.name, "speechInstallation:tinyasr")
        reads.received({info: {managed: true, installed: false}})
        compare(second.selected, "en-ru-uk")
        verify(!second.canStart)
    }

    // Согласие требуется для каждой операции. Даже при потере ответа POST
    // только опрашиваем статус, а готовность читаем после завершения проверки.
    function test_speechInstallation() {
        form.load("speech")
        const info = {selected: "small", windows: true, ready: false}
        reads.received({values: {model: "small"}, info})
        const card = createTemporaryObject(speechCard, suite)
        verify(card)
        tryVerify(() => !!form.reading)
        compare(form.reading.name, "speechInstallation")
        reads.received({info: {managed: true, installed: false}})
        verify(card.canStart)
        card.request("install", "Установить")
        compare(card.sent.length, 0)
        card.confirmed()
        compare(card.sent[0].target, "small")
        compare(form.reading.name, "speechInstallation")
        reads.received({info: {managed: true, status: "running", stage: "model"}})
        verify(!card.canStart)
        const status = findChild(card, "speechStatus")
        compare(status.value, "prefSpeechModelLoading")
        form.load("speechInstallation", "", true)
        reads.received({info: {managed: true, installed: true, status: "succeeded"}})
        compare(form.reading.name, "speech")
        verify(!card.canStart)
        compare(status.value, "prefSpeechChecking")
        reads.received({values: {model: "small"}, info: Object.assign({}, info, {ready: true})})
        compare(card.sent.length, 1)
        verify(card.canStart)
        verify(card.status().includes("small"))
        card.request("uninstall", "Удалить")
        card.confirmed()
        compare(card.sent[1].target, "")
        compare(card.sent[1].action, "uninstall")
        reads.received({info: {managed: true, installed: false, status: "succeeded"}})
        compare(form.reading.name, "speech")
        compare(status.value, "loading")
        verify(!card.canStart)
        reads.received({values: {model: "small"}, info})
        compare(status.value, "prefNotInstalled")
        verify(card.canStart)
    }

    // Потеря ответа при повторном чтении не означает, что требуется
    // ещё одно обновление модели. Повторяем только чтение готовности.
    function test_speechRefreshFailure() {
        form.load("speech")
        const info = {selected: "medium", windows: true, ready: false}
        reads.received({values: {model: "medium"}, info})
        const card = createTemporaryObject(speechCard, suite)
        verify(card)
        tryVerify(() => !!form.reading)
        const status = findChild(card, "speechStatus")
        compare(status.value, "loading")
        reads.received({info: {managed: true, installed: true}})
        compare(status.value, "prefSpeechModelNeeded")
        verify(card.canStart)

        card.request("update", "Обновить")
        card.confirmed()
        compare(card.sent[0].target, "medium")
        reads.received({info: {managed: true, installed: true, status: "succeeded"}})
        compare(status.value, "prefSpeechChecking")
        reads.received({error: "invalid"})
        compare(status.value, "prefSpeechStatusUnknown")
        verify(!card.canStart)

        form.retry("speech")
        compare(form.reading.name, "speech")
        compare(status.value, "prefSpeechChecking")
        reads.received({values: {model: "medium"}, info: Object.assign({}, info, {ready: true})})
        compare(card.sent.length, 1)
        verify(status.value.includes("medium"))
        verify(card.canStart)
    }

    // Снимок привязан к активной странице. Позднее нажатие в старом
    // диалоге и опоздавший ответ просчёта не должны отправить удаление.
    function test_storageRelease() {
        const job = createTemporaryObject(storageReview, suite)
        job.start("preview")
        job.tab = 1
        storageChannel.received({operation: "first"})
        compare(storageChannel.calls[0].action, "release")
        compare(storageChannel.calls[0].id, "first")
        storageChannel.received({})
        verify(!job.active)

        job.tab = 0
        job.start("preview")
        storageChannel.received({operation: "second"})
        tryCompare(job, "request", "poll")
        storageChannel.received({info: {status: "done"}, values: {count: 1, bytes: 42, files: 1}})
        job.confirm()
        job.tab = 2
        storageChannel.received({})
        job.tab = 0
        job.accepted()
        verify(!job.active)
        compare(storageChannel.calls.length, 1)
        compare(storageChannel.calls[0].action, "release")
        compare(storageChannel.calls[0].id, "second")
    }

    // Пустой результат с ошибками чтения остаётся виден после снятия снимка.
    // При выборе другого срока нельзя выдавать прошлое предупреждение за новый расчёт.
    function test_storageEmptyPreview() {
        const job = createTemporaryObject(storageReview, suite)
        job.step = "preview"
        job.operation = "empty"
        job.send("poll")
        storageChannel.received({info: {status: "partial", errors: 1, skipped: 4}})
        compare(storageChannel.calls.length, 1)
        compare(storageChannel.calls[0].action, "release")
        storageChannel.received({})
        verify(!job.active)
        compare(job.plan, null)
        compare(job.error, "")
        compare(job.warning, "prefStorageEmptyPartial")
        job.days = "1"
        compare(job.warning, "")

        job.step = "preview"
        job.operation = "complete"
        job.send("poll")
        storageChannel.received({info: {status: "done", errors: 0, skipped: 4}})
        compare(job.notice, "prefStorageEmpty")
        compare(job.warning, "")
    }

    // Если часть папок доступна, оценка относится только к проверенной части.
    // Ошибки остаются в счётчике, а удаление по-прежнему требует подтверждения.
    function test_storagePartialSelection() {
        const job = createTemporaryObject(storageReview, suite)
        job.step = "preview"
        job.operation = "available"
        job.send("poll")
        storageChannel.received({
            info: {status: "partial", errors: 1},
            values: {count: 2, files: 3, bytes: 1024}
        })
        compare(job.plan.count, 2)
        compare(job.progress.errors, 1)
        compare(job.warning, "")
        compare(job.error, "")
        compare(storageChannel.calls.length, 1)
        compare(storageChannel.calls[0].action, "poll")
        job.discard()
        compare(storageChannel.calls[0].action, "release")
    }

    // Потеря доступа к снимку и занятость при повторном запуске отличаются.
    // В обоих случаях ждём новую сводку, сами расчёт не перезапускаем.
    function test_storagePreviewBusy() {
        const job = createTemporaryObject(storageReview, suite)
        job.step = "preview"
        job.operation = "previous"
        job.send("poll")
        storageChannel.received({error: "prefStoragePreviewLost"})
        compare(job.error, "prefStoragePreviewLost")
        compare(storageChannel.calls.length, 1)
        compare(storageChannel.calls[0].action, "release")
        storageChannel.received({error: "prefStoragePreviewLost"})
        reads.received({values: {}})
        compare(form.reading.name, "storageSummary")
        reads.received({info: {active: null}})

        job.start("preview")
        storageChannel.received({error: "prefStorageBusy"})
        compare(job.error, "")
        compare(job.notice, "prefStorageBusy")
        verify(!job.active)
        compare(storageChannel.calls.length, 0)
        reads.received({values: {}})
        compare(form.reading.name, "storageSummary")
    }

    // Неизвестный итог принятой уборки требует ручной сверки. Допустимо
    // перечитать сводку, автоматического повтора команды быть не должно.
    function test_storageLostResult() {
        const job = createTemporaryObject(storageReview, suite)
        job.step = "cleanup"
        job.operation = "in-progress"
        job.send("poll")
        storageChannel.received({error: "offline"})
        verify(!job.active)
        compare(job.error, "prefStorageUnknown")
        compare(storageChannel.calls.length, 0)
        compare(form.reading.name, "storage")
        reads.received({values: {}})
        compare(form.reading.name, "storageSummary")
    }

    // Недопустимая пара блокирует применение всего черновика независимо
    // от текущей вкладки. Исправление через другое поле снимает ошибку.
    function test_storageDraft() {
        form.load("storage")
        reads.received({
            info: {revision: 9},
            items: [{id: "a"}, {id: "b"}],
            values: {highGiB: 80, lowGiB: 60, "projectGiB/a": 5, "runGiB/a": 2, "runGiB/b": 0}
        })
        const high = book.field("highGiB", "storage")
        const low = book.field("lowGiB", "storage")
        form.put(high, 60)
        verify(!form.valid)
        compare(form.storageProblem("storage", low.key), "prefStorageBand")
        form.put(low, 0)
        verify(form.valid)
        form.put(high, 0)
        verify(form.valid)
        const quota = {resource: "storage", key: "projectGiB/a"}
        form.put(quota, 1)
        verify(!form.valid)
        compare(form.blocked[0].key, quota.key)
        form.put({resource: "storage", key: "runGiB/a"}, 1)
        verify(form.valid)
        form.apply()
        compare(writes.calls.length, 1)
        compare(writes.calls[0].revision, 9)
        compare(writes.calls[0].patch, {highGiB: 0, lowGiB: 0, "projectGiB/a": 1, "runGiB/a": 1})
        writes.received({
            error: "settingsConflict",
            info: {revision: 10},
            items: [{id: "a"}],
            values: {highGiB: 70, lowGiB: 60, "projectGiB/a": 5, "runGiB/a": 2}
        })
        compare(form.page("storage").items.length, 1)
        compare(form.value("storage", "runGiB/b"), undefined)
        verify(form.edit("storage", high.key).conflict)
        verify(!form.valid)
    }

    // У длинного пояснения остаётся место с обеих сторон даже при плотной раскладке.
    // На узкой форме под названием сначала идёт поле, затем пояснение.
    function test_settingRowSpacing() {
        read("storage", {temporaryHours: 24})
        const field = Object.assign({}, book.field("temporaryHours", "storage"), {
            title: "Временные файлы и кэш, ч",
            hint: "При нехватке места очистка возможна раньше. ".repeat(4)
        })
        const row = createTemporaryObject(settingRow, suite.Window.window.contentItem, {field})
        const input = findChild(row, "pref-temporaryHours")
        const hint = findChild(row, "prefHint-temporaryHours")

        verify(input && hint)
        for (const density of [0, 1, 2]) {
            Skin.appearance = Object.assign({}, Skin.options.defaults, {density})
            row.width = 827
            verify(hint.lineCount > 1)

            const bottom = hint.y + hint.height
            const inset = [Skin.space.lg, Skin.space.panel, Skin.space.xl][density]

            verify(row.height - bottom - Skin.sizes.border >= inset)
            verify(bottom - row.captionHeight >= inset)

            const inputTop = input.mapToItem(row, 0, 0).y

            form.put(field, "-", true)
            verify(input.invalid)
            compare(input.mapToItem(row, 0, 0).y, inputTop)
            form.undo(form.edit("storage", field.key))

            row.width = 292
            compare(input.width, row.width)
            verify(hint.y > input.mapToItem(row, 0, input.height).y)
            verify(row.height - hint.y - hint.height - Skin.sizes.border >= inset)
        }
    }

    // Скрытая последняя настройка не должна оставлять линию под предыдущей.
    // Проверяем перестроение колонки в обе стороны без пересоздания её полей.
    function test_visibleDividers() {
        read("storage", {enabled: true, temporaryHours: 24})
        const fields = [book.field("enabled", "storage"), book.field("temporaryHours", "storage")]
        const list = createTemporaryObject(fieldList, suite.Window.window.contentItem, {fields})
        const hint = findChild(list, "prefHint-enabled")
        const first = hint.parent
        const last = findChild(list, "prefHint-temporaryHours").parent

        tryCompare(last, "divider", false)
        verify(first.divider)
        last.visible = false
        tryCompare(first, "divider", false)

        list.width = 292
        last.visible = true
        tryCompare(first, "divider", true)
        verify(!last.divider)
        compare(hint.width, list.width)
    }

    function board(id) {
        const field = {resource: "trackers", type: "toggle", key: "driver/" + id, title: id}
        return createTemporaryObject(settingRow, suite, {field})
    }

    // Отмена первого включения не должна оставлять в черновике
    // выбор уже выключенной доски или посылать лишнюю запись.
    function test_firstBoard() {
        form.load("trackers")
        reads.received({
            items: [{id: "a"}],
            info: {enabledIds: []},
            values: {default: "", "driver/a": false}
        })
        const toggle = board("a")
        toggle.put(true)
        compare(form.value("trackers", "default"), "a")
        form.undo(form.edit("trackers", "driver/a"))
        compare(form.value("trackers", "default"), "")
        verify(!form.dirty)

        toggle.put(true)
        form.apply()
        compare(writes.calls[0].patch, {default: "a", "driver/a": true})
        writes.received({values: {default: "a", "driver/a": true}, info: {enabledIds: ["a"]}})
        compare(saved.count, 1)
        verify(!form.dirty)
    }

    // Порядок включения может отличаться от каталога. Смена основной
    // доски не выключает другие, откат возвращает прежнюю основную.
    function test_defaultBoard() {
        form.load("trackers")
        reads.received({
            items: [{id: "a"}, {id: "b"}, {id: "c"}],
            info: {enabledIds: ["c", "a", "b"]},
            values: {default: "b", "driver/a": true, "driver/b": true, "driver/c": true}
        })
        const toggle = board("b")
        toggle.put(false)
        compare(form.value("trackers", "default"), "c")
        form.undo(form.edit("trackers", "driver/b"))
        compare(form.value("trackers", "default"), "b")
        verify(!form.dirty)

        form.put(book.field("default", "trackers"), "c")
        compare(form.value("trackers", "default"), "c")
        const other = board("c")
        other.put(false)
        compare(form.value("trackers", "default"), "b")
        other.put(true)
        verify(!form.dirty)

        toggle.put(false)
        form.apply()
        compare(writes.calls[0].patch, {default: "c", "driver/b": false})
        compare(writes.calls[0].before, {default: "b", "driver/b": true})
    }

    function test_savedTrackerScope() {
        form.savedTrackers = ["a"]
        form.start()
        compare(form.savedTrackers, [])
    }

    // Дубликат запроса от другой вкладки должен использовать общий ответ.
    // Данные закрытого окна больше не участвуют в очереди следующего.
    function test_queueAndClose() {
        form.load("access", "first")
        form.load("access", "second")
        form.load("access", "first")
        compare(reads.calls.length, 1)
        reads.received({error: "offline"})
        compare(form.problem("access", "first"), "offline")
        compare(reads.calls.length, 2)
        compare(reads.calls[1].id, "second")
        form.clear()
        reads.received({info: {name: "second"}})
        verify(!form.ready("access", "second"))
    }

    // Сортировка свойств в JSON не меняет модель, а порядок панелей важен.
    // Повторная правка хранит исходное значение вплоть до возврата к нему.
    function test_nestedValue() {
        const original = {model: "one", provider: "agent"}
        const field = {resource: "plugins", entity: "sample", key: "sample/field/model"}
        read("plugins", {[field.key]: original})
        form.put(field, {provider: "agent", model: "one"})
        verify(!form.dirty)
        verify(!form.same(["left", "right"], ["right", "left"]))
        form.put(field, null)
        form.put(field, {provider: "agent", model: "other"})
        compare(form.edits[0].before, original)
        form.put(field, null)
        form.apply()
        writes.received({values: {[field.key]: null}})
        compare(saved.count, 1)
        verify(!form.dirty)
    }

    // Изменение, уже подтверждённое сервером, не повторяется при исправлении
    // следующего шага. Список полей устройства никогда не содержит ключей API.
    function test_partialSave() {
        const toggle = {resource: "plugins", key: "first/enabled", entity: "first"}
        const limit = {resource: "plugins", key: "first/field/limit", entity: "first"}
        read("plugins", {[toggle.key]: false, [limit.key]: 1})
        form.put({resource: "device", key: "theme"}, 2)
        form.put(toggle, true)
        form.put(limit, 3)
        form.apply()
        compare(writes.calls.length, 1)
        compare(writes.calls[0].patch, {[limit.key]: 3})
        writes.received({values: {[limit.key]: 3}})
        compare(writes.calls[1].patch, {[toggle.key]: true})
        writes.received({error: "offline", unknown: true})
        compare(form.edits.length, 2)
        compare(profile.prefs.theme, 0)
        compare(form.error, "settingsUnknown")
        compare(form.reading.name, "plugins")
        compare(updated.count, 1)
        verify(form.verifying)
        form.apply()
        compare(writes.calls.length, 2)
        reads.received({values: {[limit.key]: 3, [toggle.key]: true}})
        compare(form.edits.length, 1)
        compare(form.error, "")
        verify(!form.verifying)
        compare(updated.count, 2)
        form.apply()
        compare(saved.count, 1)
        compare(writes.calls.length, 2)
        compare(profile.prefs, {theme: 2})
    }

    // Ввод с ошибкой и параллельная правка не уходят на сервер вслепую.
    // Осознанный выбор своего варианта меняет базу для следующей сверки.
    function test_conflict() {
        const field = {resource: "prefs", key: "window"}
        read("prefs", {window: 10})
        form.put(field, "-", true)
        form.apply()
        verify(!form.valid)
        compare(writes.calls.length, 0)
        form.put(field, 20)
        form.apply()
        writes.received({error: "settingsConflict", values: {window: 30}})
        verify(form.blocked[0].conflict)
        form.keep(Object.assign({}, form.blocked[0]))
        verify(form.valid)
        form.apply()
        compare(writes.calls[1].before, {window: 30})
        writes.received({error: "settingsConflict", values: {window: 40}})
        form.undo(Object.assign({}, form.edits[0]))
        compare(form.value("prefs", "window"), 40)
        verify(!form.dirty)
        compare(saved.count, 0)
    }

    // На другой машине могли сменить модель, сохранив ту же скорость.
    // Повторная отправка требует решения человека даже при прежней скорости.
    function test_speedModelConflict() {
        read("prefs", {arbiterModel: "provider/first", arbiterSpeed: ""})
        form.put(book.field("arbiterSpeed", "prefs"), "fast")
        form.apply()
        compare(writes.calls[0].before, {arbiterModel: "provider/first", arbiterSpeed: ""})
        compare(writes.calls[0].patch, {arbiterModel: "provider/first", arbiterSpeed: "fast"})
        const values = {arbiterModel: "provider/second", arbiterSpeed: ""}
        writes.received({error: "settingsConflict", values})
        verify(!form.valid)
        form.keep(form.blocked[0])
        verify(form.valid)
        form.apply()
        compare(writes.calls[1].before, values)
        compare(writes.calls[1].patch, {arbiterModel: "provider/second", arbiterSpeed: "fast"})
    }

    // Прежняя пустая скорость не разрешает перенести ускорение, которое
    // выбрал кто-то другой, на новую модель автоматического названия.
    function test_modelSpeedConflict() {
        const before = {
            chatTitleModel: "provider/first",
            chatTitleEffort: "",
            chatTitleSpeed: ""
        }
        read("prefs", before)
        form.put(book.field("chatTitleModel", "prefs"), "provider/second")
        form.apply()
        compare(writes.calls[0].before, before)
        const values = Object.assign({}, before, {chatTitleSpeed: "fast"})
        writes.received({error: "settingsConflict", values})
        verify(!form.valid)
        form.undo(form.blocked[0])
        compare(form.value("prefs", "chatTitleModel"), "provider/first")
        compare(form.value("prefs", "chatTitleSpeed"), "fast")
    }

    // Удалённое поле не должно снова появиться при объединении ответа
    // с остальной схемой. Соседний плагин в том же ответе не участвует.
    function test_missingSetting() {
        const field = {resource: "plugins", entity: "first", key: "first/field/key"}
        const other = "second/enabled"
        read("plugins", {[field.key]: "a", [other]: true})
        form.put(field, "b")
        form.apply()
        writes.received({error: "settingsConflict", values: {"first/enabled": true}})
        verify(form.blocked[0].conflict)
        form.keep(form.blocked[0])
        verify(!form.valid)
        form.undo(form.blocked[0])
        compare(form.value("plugins", field.key), undefined)
        compare(form.value("plugins", other), true)
        verify(!form.dirty)
    }

    Component {
        id: catalogSearch
        SettingsUI.SettingsResults {
            width: 720
            pane: ({
                labels: book.labels,
                book,
                session: form,
                reviewing: false,
                machine: "Local",
                query: "sample-cli"
            })
        }
    }

    // Слова в запросе сверяются с той же строкой, которую рисует форма.
    // Дополнительное предупреждение нового сервера должно доходить без потерь.
    function test_agentDeclarations() {
        const card = {id: "agent", name: "Sample"}
        const entry = {
            key: "agent/blockDirectSsh",
            type: "toggle",
            label: "Запретить SSH",
            hint: "Настройка исполнителя",
            confirmOff: "Подтвердите действие"
        }
        card.settings = [entry]
        form.load("providers")
        reads.received({items: [card], values: {[entry.key]: true}})
        const field = book.dynamic(card, entry, "providers")
        compare(field.title, "Block SSH")
        compare(field.hint, "Agent preference")
        compare(book.results("Block SSH Sample").map(item => item.key), [entry.key])
        compare(book.results("agent preference").map(item => item.key), [entry.key])
        compare(book.confirmation(field, false), "Confirm action")
        compare(field.confirmOff, "Подтвердите действие")
        const changed = Object.assign({}, entry, {confirmOff: entry.confirmOff + " ещё раз"})
        const newer = book.dynamic(card, changed, "providers")
        compare(book.confirmation(newer, false), changed.confirmOff)
        compare(entry.label, "Запретить SSH")

        let seen = ""
        let accept
        const pane = Object.assign({}, pluginPane, {
            labels: {prefMissing: "Missing", prefConfirm: "Confirm"},
            actions: {
                ask: (title, message, action, callback) => {
                    seen = message
                    accept = callback
                }
            }
        })
        const row = createTemporaryObject(settingRow, suite, {pane, field})
        verify(row)
        row.put(false)
        compare(seen, "Confirm action")
        verify(!form.dirty)
        accept()
        form.apply()
        compare(writes.calls[0].input.confirm, entry.confirmOff)
    }

    // Совпадение имени или ключа не даёт внешнему модулю чужой перевод.
    // Изменённое на сервере описание и собственная подпись остаются дословными.
    function test_pluginDeclarations() {
        const plugin = {system: true, id: "sample", name: "Видео", description: "Новый текст"}
        const field = {key: "sample/field/model", label: "Модель", hint: "Другая подсказка"}
        const named = book.namedPlugin(plugin)
        compare(named.name, "Video")
        compare(named.description, plugin.description)
        const row = book.dynamic(named, field, "plugins")
        compare(row.title, "Model")
        compare(row.hint, field.hint)
        const foreign = Object.assign({}, plugin, {system: false})
        compare(book.namedPlugin(foreign).name, plugin.name)
        compare(book.dynamic(foreign, field, "plugins").title, field.label)
        compare(book.dynamic(named, Object.assign({}, field, {label: "prefNone"}), "plugins").title,
            "prefNone")
    }

    // Слоты в каталоге образуют вложенное дерево, а в форме имеют плоский ключ.
    // За пределами встроенного модуля и для новых подписей сохраняется текст сервера.
    function test_pluginSlotLabels() {
        const card = {
            system: true,
            id: "sample"
        }
        const item = {
            key: "sample/slot/provider.popover.after-bars",
            label: "Модель"
        }

        compare(book.dynamic(card, item, "plugins").title, "Model")
        card.system = false
        compare(book.dynamic(card, item, "plugins").title, "Модель")
        card.system = true
        item.label = "Новое описание"
        compare(book.dynamic(card, item, "plugins").title, "Новое описание")
        item.label = "Модель"
        item.key = "sample/slot/provider.popover.unknown"
        compare(book.dynamic(card, item, "plugins").title, "Модель")
        item.key = "another/slot/provider.popover.after-bars"
        compare(book.dynamic(card, item, "plugins").title, "Модель")
    }

    // До ответа последнего каталога пустая выдача ещё может измениться.
    // После загрузки исполнитель доступен по имени без повторного ввода запроса.
    function test_searchCatalogLoading() {
        const results = createTemporaryObject(catalogSearch, suite)
        verify(results)
        compare(results.resultCount, 0)
        const hint = findChild(results, "settingsSearchHint")
        verify(hint)
        compare(hint.title, "")
        compare(hint.text, book.labels.loading)
        reads.received({items: []})
        compare(hint.text, book.labels.loading)
        reads.received({items: [{id: "sample-cli", name: "Sample CLI"}]})
        compare(results.indexing, false)
        compare(results.resultCount, 1)
        compare(results.items[0].entity, "sample-cli")
        results.pane = Object.assign({}, results.pane, {query: "empty-catalog-query"})
        compare(results.resultCount, 0)
        compare(hint.title, book.labels.prefNoResults)
        compare(hint.text, book.labels.prefTryOther)
    }

    // В выдачу попадает подпись строкового параметра, а не его значение.
    // В сверке обычная строка видна, секрет маскируется независимо от значения.
    function test_searchAndDisplay() {
        const label = "Папка экспорта"
        const value = "synth-export-value"
        const field = {
            key: "sample/field/path",
            label,
            type: "string"
        }
        const card = {
            id: "sample",
            name: "Отчёты",
            description: "Еженедельная сводка",
            settings: [field]
        }
        form.load("plugins")
        reads.received({
            items: [card],
            values: {[field.key]: value}
        })
        compare(book.results(label).length, 1)
        compare(book.results(value).length, 0)
        compare(book.results(card.description).map(item => item.key), ["sample/enabled"])

        const ordinary = book.dynamic(card, field, "plugins")

        compare(book.pluginGroups(card, [ordinary]), [{rows: [ordinary]}])
        compare(book.display(ordinary, value), value)
        for (const spec of [{type: "secret"}, {secret: true}]) {
            const secret = book.dynamic(card, Object.assign({}, field, spec), "plugins")
            verify(secret.secret)
            compare(book.display(secret, value), "••••")
        }
    }

    // У сервера могут быть новые поля и другой порядок схемы.
    // При сужении формы сохраняем ввод и показываем пояснение на всю ширину.
    function test_pluginLayout() {
        const permission = {
            key: "docker/field/allowVolumeRemoval",
            label: "Удаление томов",
            type: "checkbox",
            hint: "Том может содержать данные. ".repeat(6)
        }
        const lines = {
            key: "docker/field/logTailLines",
            label: "Строк при открытии",
            type: "number"
        }
        const extra = {
            key: "docker/slot/menu",
            label: "Пункт меню",
            type: "checkbox"
        }
        const card = {
            id: "docker",
            name: "Docker",
            description: "Обзор контейнеров",
            system: true,
            settings: [lines, extra, permission]
        }

        read("plugins", {
            "docker/enabled": true,
            [permission.key]: false,
            [extra.key]: true,
            [lines.key]: 500
        })

        const editor = createTemporaryObject(pluginForm, suite.Window.window.contentItem, {card})

        verify(editor)
        tryVerify(() => editor.height > 0)

        const groups = editor.groups

        compare(groups.map(group => group.rows.map(field => field.key)),
            [[permission.key], [lines.key], [extra.key]])
        verify(groups[0].rows[0].confirmOn.endsWith(permission.hint))
        compare(book.pluginGroups(card, [lines]).map(group => group.title),
            [book.labels.prefDockerMonitoring])

        const toggle = findChild(editor, "pref-docker/enabled")
        const input = findChild(editor, "pref-" + lines.key)
        const note = findChild(editor, "prefHint-" + permission.key)
        const description = findChild(editor, "prefHint-docker/enabled")

        verify(toggle && description && note && input)
        compare(toggle.label, book.labels.prefDockerPlugin)
        compare(description.text, card.description)
        verify(description.parent.divider)
        compare(toggle.Accessible.description, card.description)
        tryCompare(input, "width", Skin.sizes.narrowField)
        waitForPolish(editor)
        verify(note.lineCount > 1)
        verify(note.parent.height - note.y - note.height >= Skin.space.settingsInset)

        const top = input.mapToItem(editor, 0, 0).y

        form.put(groups[1].rows[0], "-", true)
        tryCompare(input, "invalid", true)
        waitForPolish(editor)
        compare(input.mapToItem(editor, 0, 0).y, top)

        editor.width = 292
        tryCompare(input, "width", editor.width)
        compare(note.width, editor.width)
        compare(input.text, "-")

        editor.card = Object.assign({}, card, {settings: []})
        verify(!description.parent.divider)
    }

    // Отмена новой модели восстанавливает усилие и скорость прежней модели.
    // Остальные изменения в автоматизации остаются в черновике.
    function test_undoArbiterModel() {
        read("prefs", {
            arbiterModel: "provider/first",
            arbiterEffort: "high",
            arbiterSpeed: "fast",
            arbiterAuto: false
        })
        form.put(book.field("arbiterModel", "prefs"), "provider/second")
        form.put(book.field("arbiterEffort", "prefs"), "")
        form.put(book.field("arbiterSpeed", "prefs"), "")
        form.put(book.field("arbiterAuto", "prefs"), true)
        form.undo(form.edit("prefs", "arbiterModel"))
        compare(form.value("prefs", "arbiterModel"), "provider/first")
        compare(form.value("prefs", "arbiterEffort"), "high")
        compare(form.value("prefs", "arbiterSpeed"), "fast")
        compare(form.value("prefs", "arbiterAuto"), true)
        compare(form.edits.length, 1)
    }

    // В локальном профиле восстанавливается также режим доступа. Черновик
    // совпадает с исходным снимком даже при повторном выборе параметров.
    function test_undoPreferredModel() {
        profile.prefs = {
            preferred: "provider/first",
            preferredMode: "read",
            preferredEffort: "max",
            preferredSpeed: "ultrafast"
        }
        form.start()
        form.put(book.field("preferred"), "provider/second")
        form.put(book.field("preferredMode"), "")
        form.put(book.field("preferredEffort"), "high")
        form.put(book.field("preferredSpeed"), "standard")
        form.undo(form.edit("device", "preferred"))
        compare(form.draft, profile.prefs)
        compare(form.edits.length, 0)
    }

    // Стандартный режим без ускорения не требует отдельной строки.
    // Сброс сохранённого режима доступен даже при исчезновении модели.
    function test_speedOptions() {
        const standard = book.speeds({chatSpeedModes: ["standard"]})
        verify(!book.showSpeed(standard, ""))
        verify(book.showSpeed(book.speeds(null), "fast"))
        verify(book.showSpeed(book.speeds({chatSpeedModes: ["ultrafast"]}), ""))
        verify(book.unavailableSpeed(standard, "fast"))
        verify(!book.unavailableSpeed(standard, "standard"))
        verify(!book.unavailableSpeed(book.speeds(null), ""))
        verify(!book.unavailableSpeed(book.speeds({chatSpeedModes: ["ultrafast"]}), "ultrafast"))
    }

    // Успешное чтение обзора и ручная перепроверка сообщают об изменении
    // каталога. Ответ на событие и сетевой отказ не запускают повторную сверку.
    function test_providerRefresh() {
        read("providers", {})
        compare(updated.count, 1)
        compare(updated.signalArguments[0][0], "providers")

        form.load("providers", "", true)
        compare(reads.calls[1].action, "refresh")
        reads.received({error: "offline"})
        compare(updated.count, 1)

        form.retry("providers")
        compare(reads.calls[2].action, "refresh")
        reads.received({items: [{id: "qwen", available: true}]})
        compare(updated.count, 2)
        compare(updated.signalArguments[1][0], "providers")
        form.syncProviders()
        compare(reads.calls[3].action, "sync")
        reads.received({items: []})
        compare(updated.count, 2)
    }

    // Снимок из запроса, начатого до удаления, не должен ненадолго возвращать
    // прежние операции и модели. Даже при сбое нужен новый запрос.
    function test_installerDropsStaleCatalog() {
        form.load("providers")
        const old = {items: [{id: "tool", installed: true, version: "1"}]}

        reads.received(old)
        form.syncProviders()
        form.installationFinished()
        verify(!form.ready("providers"))
        reads.received(old)
        verify(!form.ready("providers"))
        compare(reads.calls.length, 3)
        compare(reads.calls[2].action, "sync")
        reads.received({error: "offline"})
        verify(!form.ready("providers"))
        compare(form.problem("providers"), "offline")

        form.retry("providers")
        reads.received({items: [{id: "tool", installed: false}]})
        verify(!form.page("providers").items[0].installed)
        form.installationFinished()
        verify(!form.ready("providers"))
        compare(reads.calls[4].action, "sync")
        reads.received(old)
        verify(form.page("providers").items[0].installed)
    }

    function test_providerEventDuringRead() {
        form.load("providers")
        form.syncProviders()
        form.syncProviders()
        compare(reads.calls.length, 1)

        reads.received({items: [{id: "tripo", accessReady: false}]})
        compare(reads.calls.length, 2)
        compare(reads.calls[1].action, "sync")

        reads.received({items: [{id: "tripo", accessReady: true}]})
        compare(reads.calls.length, 2)
        verify(form.page("providers").items[0].accessReady)
    }

    // При повторе проверки версий не подменяем её обнаружением моделей.
    // Оповещение каталога приходит один раз, черновик остаётся на месте.
    function test_versionCheck() {
        form.syncProviders()
        compare(reads.calls.length, 0)
        read("prefs", {showAllModels: false})
        form.put(book.field("showAllModels", "prefs"), true)
        read("providers", {})
        updated.clear()
        form.load("providers", "", true, "check")
        form.load("providers", "", true, "check")
        form.syncProviders()
        compare(reads.calls.length, 3)
        compare(reads.calls[2].action, "check")
        reads.received({error: "offline"})
        compare(form.problem("providers"), "offline")
        compare(updated.count, 0)
        form.retry("providers")
        compare(reads.calls[3].action, "check")
        reads.received({items: []})
        compare(updated.count, 1)
        compare(form.problem("providers"), "")
        form.syncProviders()
        compare(reads.calls[4].action, "sync")
        reads.received({items: []})
        compare(updated.count, 1)
        verify(form.value("prefs", "showAllModels"))
        verify(form.dirty)
        compare(writes.calls.length, 0)
    }

    // Отказ при записи не отменяет догрузку смежных разделов. После обрыва
    // прежде всего сверяется ресурс записи, не повторяя принудительный опрос.
    function test_pendingReads() {
        read("prefs", {window: 10})
        form.put({resource: "prefs", key: "window"}, 20)
        form.load("speech")
        form.load("providers")
        form.apply()
        writes.received({error: "offline", unknown: true})
        compare(reads.calls[0].resource, "prefs")
        compare(reads.calls[0].action, "")
        reads.received({values: {window: 10}})
        compare(reads.calls[1].resource, "speech")
        reads.received({error: "offline"})
        compare(reads.calls[2].resource, "providers")
        reads.received({items: []})
        verify(form.dirty)
        verify(form.valid)
        verify(!form.saving)
    }

    // Переключатель общий для всех исполнителей. Сюда нельзя подставлять
    // подсказку входа, в которой требуется имя конкретного сервиса.
    function test_usageRefreshHint() {
        const field = book.field("providerUsageAutoRefresh", "prefs")
        compare(field.hint, book.labels.prefQuotaAutoHint)
    }
}
