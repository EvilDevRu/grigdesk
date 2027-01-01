pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "ProviderUsage"

    component Reader: QtObject {
        property var sent: []
        property int revoked: 0

        signal received(var page)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            revoked++
        }
    }

    Reader { id: stub }
    Reader { id: models }
    Reader { id: workspace }
    Reader { id: live }

    State.ProviderUsage {
        id: usage
        reader: stub
        active: false
    }

    State.Catalog {
        id: catalog
        reader: models
        workspaceReader: workspace
    }

    function init() {
        usage.active = false
        catalog.watcher = null
        usage.watcher = null
        stub.sent = []
        stub.revoked = 0
        live.sent = []
        live.revoked = 0
        models.sent = []
        workspace.sent = []
    }

    /**
     * Проекты доступны во время долгой проверки исполнителей. Иконки
     * появляются по ответу каталога без действий в чате и без запроса квот.
     */
    function test_coldStart() {
        catalog.refresh(true)
        compare(models.sent, [{module: "catalog", kind: "list"}])
        compare(workspace.sent, [{module: "catalog", kind: "workspace"}])
        workspace.received({rows: {projects: [{id: "alpha"}], tasks: [{id: "12"}]}})
        verify(!catalog.workspaceFetching)
        compare(catalog.projects[0].id, "alpha")
        verify(catalog.fetching)
        compare(catalog.providers.length, 0)

        models.received({rows: {models: [{provider: "A", id: "one"}]}})
        verify(!catalog.fetching)
        compare(catalog.providers[0].id, "A")
        compare(catalog.tasks[0].id, "12")
        compare(models.sent.length, 1)
        compare(stub.sent.length, 0)

        catalog.refresh()
        models.received({error: "offline"})
        workspace.received({rows: {projects: [{id: "beta"}]}})
        compare(catalog.error, "offline")
        compare(catalog.providers[0].id, "A")
        compare(catalog.projects[0].id, "beta")

        catalog.refresh(true)
        compare(catalog.providers.length, 0)
        compare(catalog.projects.length, 0)
        models.received({rows: {}})
        workspace.received({rows: {}})
        compare(catalog.error, "")
        compare(catalog.providers.length, 0)
        compare(models.sent.length, 3)
    }

    // Первая проверенная карточка открывает параметры чата до общего ответа.
    // Сброс доступа отзывает её, а поздний ответ не подменяет готовый список.
    function test_firstChatModel() {
        catalog.watcher = live
        catalog.refresh(true)
        const first = {
            models: [{provider: "A", id: "one", extra: true}],
            showAllModels: true
        }
        catalog.showChatModels(first)
        verify(catalog.fetching && catalog.partial)
        compare(catalog.choices[0].id, "A/one")
        live.received({sync: true, accessChanged: "A"})
        compare(catalog.models.length, 0)
        catalog.showChatModels(first)
        models.received({rows: {models: [{provider: "B", id: "two"}]}})
        verify(!catalog.partial && !catalog.fetching)
        catalog.showChatModels(first)
        compare(catalog.choices[0].id, "B/two")
        catalog.refreshModels()
        catalog.showChatModels(first)
        compare(catalog.choices[0].id, "B/two")
        models.received({rows: {models: []}})
    }

    // В течение подключения список не пропадает при сверке и сетевой ошибке.
    // Смена машины и успешный пустой ответ полностью заменяют прежнее меню.
    function test_warmCatalog() {
        catalog.watcher = live
        catalog.refresh(true)
        live.received({sync: true})
        const rows = {
            topbar: [{id: "A"}, {id: "B"}],
            models: [{provider: "A", id: "one"}, {provider: "B", id: "one"}]
        }
        models.received({rows})
        live.received({sync: true})
        verify(catalog.fetching)
        compare(catalog.choices.map(item => item.id), ["A/one", "B/one"])
        models.received({error: "offline"})
        compare(catalog.choices.map(item => item.id), ["A/one", "B/one"])
        live.received({sync: true})
        models.received({rows: {topbar: [], models: []}})
        compare(catalog.choices.length, 0)
        compare(catalog.providers.length, 0)
        models.received({rows})
        catalog.refresh(true)
        compare(catalog.choices.length, 0)
        compare(catalog.providers.length, 0)
        compare(models.sent.length, 3)
        live.received({sync: true})
        models.received({rows: {}})
    }

    // При смене доступа или установки другого исполнителя не забываем.
    // Команды и действия прежнего профиля недоступны даже при ошибке сверки.
    function test_revokeProvider() {
        catalog.watcher = live
        const rows = {
            topbar: [{id: "A"}, {id: "B"}],
            updates: [{id: "A"}, {id: "B"}],
            commands: {A: [{cmd: "/one"}], B: [{cmd: "/two"}]},
            models: [{provider: "A", id: "one"}, {provider: "B", id: "one"}]
        }
        for (const change of [{accessChanged: "A"}, {installation: "A"}]) {
            catalog.refresh(true)
            live.received({sync: true})
            models.received({rows})
            live.received(Object.assign({sync: true}, change))
            verify(catalog.partial && catalog.fetching)
            compare(catalog.choices.map(item => item.id), ["B/one"])
            compare(catalog.providers.map(item => item.id), ["B"])
            compare(Object.keys(catalog.commands), ["B"])
            verify(!catalog.upgradeTargets.has("A") && catalog.upgradeTargets.has("B"))
            models.received({error: "offline"})
            compare(catalog.choices.map(item => item.id), ["B/one"])
        }
    }

    /**
     * Сверка после входа и повторная проверка не трогают проекты и квоты.
     * Ошибка связи сохраняет точку, переход на другую машину её убирает.
     */
    function test_catalogUpdates() {
        catalog.watcher = live
        catalog.refresh(true)
        verify(catalog.fetching)
        compare(live.sent, [{module: "catalog", kind: "watch"}])
        live.received({sync: true})
        compare(models.sent.length, 1)

        const target = {
            id: "A",
            version: "2.0",
            latest: "2.1",
            installation: {canUpdate: true}
        }

        models.received({rows: {
            models: [{provider: "A", id: "one", providerUpdate: true}],
            updates: [target]
        }})
        verify(catalog.providers[0].updateAvailable)
        verify(catalog.providers[0].installation.canUpdate)
        compare(catalog.providers[0].version, "2.0")
        compare(catalog.providers[0].latest, "2.1")

        live.received({sync: true})
        models.received({error: "offline"})
        verify(catalog.providers[0].updateAvailable)
        verify(catalog.providers[0].installation.canUpdate)
        compare(workspace.sent.length, 1)
        compare(stub.sent.length, 0)

        catalog.refresh(true)
        compare(catalog.providers.length, 0)
        compare(catalog.upgradeTargets.size, 0)
        live.received({error: "offline"})
        compare(models.sent.length, 3)
        models.received({rows: {models: [{provider: "A", id: "one"}]}})
        verify(!catalog.providers[0].updateAvailable)
        verify(!catalog.providers[0].installation)
        catalog.retry.stop()
    }

    // Список панели не ограничен моделями чата. При ошибке сохраняем оба
    // списка, смена машины сбрасывает значки и разрешённые обновления.
    function test_topbar() {
        catalog.refresh(true)
        const topbar = [
            {id: "qwen", name: "Qwen", updateAvailable: true},
            {id: "tripo", name: "Tripo"}
        ]
        const updates = [{id: "qwen", installation: {canUpdate: true}}]
        models.received({rows: {topbar, updates}})
        compare(catalog.choices.length, 0)
        compare(catalog.chatProviders.length, 0)
        compare(catalog.providers.map(p => p.id), ["qwen", "tripo"])
        verify(catalog.providers[0].installation.canUpdate)
        verify(catalog.providers[0].updateAvailable)

        catalog.refreshModels()
        models.received({error: "offline"})
        compare(catalog.providers.length, 2)
        catalog.refreshModels()
        models.received({rows: {topbar, models: [{provider: "qwen", id: "one"}]}})
        compare(catalog.choices.length, 1)
        compare(catalog.chatProviders.map(p => p.id), ["qwen"])
        compare(catalog.providers.length, 2)
        verify(!catalog.providers[0].installation)

        catalog.refreshModels()
        models.received({rows: {topbar: []}})
        compare(catalog.providers.length, 0)
        models.received({rows: {topbar, updates}})
        catalog.refresh(true)
        compare(catalog.providers.length, 0)
        compare(catalog.upgradeTargets.size, 0)
        compare(stub.sent.length, 0)
    }

    /**
     * Ключ исполнителя отделён от подписи и идентификатора модели.
     * В деморежиме порядок иконок определяется первым появлением в каталоге чата.
     */
    function test_providers() {
        catalog.models = [
            {provider: "A", id: "shared", providerName: "Agent", providerColor: "#00ffee"},
            {provider: "B", id: "shared"},
            {provider: "A", id: "extra"}
        ]

        compare(catalog.providers.length, 2)
        compare(catalog.providers[0].name, "Agent")
        compare(catalog.providers[0].id, "A")
        compare(catalog.providers[0].color, "#00ffee")
        compare(catalog.providers[1].name, "B")

        catalog.models = []
        compare(catalog.providers.length, 0)
    }

    /**
     * При входе уходит один запрос к кэшу. Повторный клик во время замера
     * игнорируется. Замеры соседей сохраняются без изменений.
     */
    function test_refresh() {
        usage.refresh("a")
        compare(stub.sent.length, 0)
        usage.active = true
        usage.refresh("a")
        usage.load()
        compare(stub.sent.length, 1)
        compare(stub.sent[0].module, "usage")
        compare(stub.sent[0].kind, "list")

        const previous = {measuredAt: 10}
        stub.received({rows: {a: previous}})
        usage.refresh("b")
        usage.refresh("b")
        usage.refresh("a")
        compare(stub.sent.length, 2)
        compare(stub.sent[1].kind, "refresh")
        compare(stub.sent[1].providerId, "b")
        compare(usage.checking, "b")
        stub.received({rows: {b: {measuredAt: 20}}})
        compare(usage.readings.get("a"), previous)
        compare(usage.readings.get("b").measuredAt, 20)
        verify(!usage.busy)

        usage.refresh("a")
        stub.received({error: "offline"})
        verify(usage.readings.get("a").stale)
        compare(usage.readings.get("a").measuredAt, 10)
        compare(usage.readings.get("b").measuredAt, 20)

        usage.refresh("a")
        stub.received({rows: {}})
        verify(!usage.readings.get("a"))
    }

    /**
     * Отсчёт соблюдает паузу вендора. Ни истечение времени, ни исчезновение
     * панели не отправляют запросов, и запоздалый результат не возвращает строки.
     */
    function test_pauseAndClose() {
        usage.active = true
        const later = Date.now() + 60000
        stub.received({rows: {
            a: {retryAt: later},
            b: {state: "unsupported"}
        }})

        usage.refresh("a")
        usage.refresh("b")
        compare(stub.sent.length, 1)
        const row = {lines: [{resetsAt: later}]}
        verify(!usage.expired(row))
        usage.now = later
        verify(usage.expired(row))
        verify(usage.expired({expiresAt: later - 1}))
        compare(stub.sent.length, 1)

        usage.refresh("a")
        compare(stub.sent.length, 2)
        usage.active = false
        compare(stub.revoked, 1)
        verify(!usage.busy)
        stub.received({rows: {a: {measuredAt: 100}}})
        compare(usage.readings.size, 0)
        usage.active = true
        compare(stub.sent[2].kind, "list")
    }

    /**
     * Открытая панель подписывается на общий поток и принимает полные карты
     * без запроса к кэшу. Ручная проверка и её ошибка остаются поверх карты.
     * Разрыв потока повторяет подписку, вход в поток — пассивную сверку.
     */
    function test_liveUpdates() {
        usage.watcher = live
        usage.active = true
        compare(live.sent.length, 1)
        compare(live.sent[0].module, "usage")
        compare(live.sent[0].kind, "watch")
        compare(stub.sent.length, 0)
        live.received({sync: true})
        compare(stub.sent.length, 1)
        stub.received({rows: {a: {measuredAt: 10}, b: {measuredAt: 10}}})

        live.received({rows: {a: {measuredAt: 20}, b: {measuredAt: 30}}})
        compare(usage.readings.get("a").measuredAt, 20)
        compare(usage.readings.get("b").measuredAt, 30)
        compare(stub.sent.length, 1)

        usage.refresh("a")
        live.received({rows: {a: {measuredAt: 40}, b: {measuredAt: 50}}})
        compare(usage.readings.get("b").measuredAt, 50)
        compare(usage.readings.get("a").measuredAt, 20)
        stub.received({rows: {a: {measuredAt: 60}, b: {measuredAt: 50}}})
        compare(usage.readings.get("a").measuredAt, 60)

        usage.refresh("b")
        stub.received({error: "offline"})
        live.received({rows: {a: {measuredAt: 70}, b: {measuredAt: 80}}})
        compare(usage.readings.get("a").measuredAt, 70)
        compare(usage.readings.get("b").state, "failed")
        compare(usage.readings.get("b").measuredAt, 50)

        live.received({error: "offline"})
        verify(usage.retry.running)
        live.received({sync: true})
        compare(stub.sent[stub.sent.length - 1].kind, "list")

        // Запоздалый пассивный ответ не откатывает карту, принятую из потока,
        // пока кэш летел: сверка после разрыва остаётся пассивной.
        stub.received({rows: {a: {measuredAt: 70}, b: {measuredAt: 50}}})
        usage.load()
        live.received({rows: {a: {measuredAt: 90}, b: {measuredAt: 90}}})
        stub.received({rows: {a: {measuredAt: 1}}})
        compare(usage.readings.get("a").measuredAt, 90)

        usage.active = false
        compare(live.revoked, 1)
        verify(!usage.retry.running)
    }

    /**
     * Сбой первого чтения допускает повтор только пассивного запроса.
     * Пустой серверный кэш уже разрешает проверку отдельного аккаунта.
     */
    function test_retry() {
        usage.active = true
        stub.received({error: "offline"})
        verify(usage.failed)
        usage.refresh("a")
        compare(stub.sent.length, 1)

        usage.load()
        compare(stub.sent[1].kind, "list")
        stub.received({rows: {}})
        verify(!usage.failed)
        usage.refresh("a")
        compare(stub.sent[2].providerId, "a")
    }
}
