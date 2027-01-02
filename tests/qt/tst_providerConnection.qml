pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/settings" as Settings

TestCase {
    id: suite
    name: "ProviderConnection"
    when: windowShown
    visible: true
    width: 900
    height: 600

    property var sent: []
    property var reply: null
    property var acceptRemove: null
    property int refreshed: 0

    readonly property var labels: new Proxy({
        prefAgentInstall: "Установить",
        prefAgentLatest: "К установке {version}",
        prefAccess: "Доступ",
        prefModels: "Модели"
    }, {get: (values, key) => values[key] || String(key)})
    readonly property var waiting: ({
        id: "tripo",
        name: "Tripo",
        color: "",
        installed: true,
        available: false,
        connection: {
            secret: {env: "TRIPO_API_KEY", set: false, inFile: false},
            choice: {env: "TRIPO_REGION", value: "ov", options: [
                {value: "ov", label: "International"},
                {value: "cn", label: "China"}
            ]}
        }
    })
    readonly property var ready: Object.assign({}, waiting, {
        available: true,
        connection: Object.assign({}, waiting.connection, {
            secret: {env: "TRIPO_API_KEY", set: true, inFile: true}
        })
    })

    QtObject {
        id: actionPort
        property var unresolved: ({})
        property bool busy: false
        property var dialog: null
        property string error: ""
        property var confirmation: ({visible: false})
        function run(query, done) {
            suite.sent = suite.sent.concat([query])
            suite.reply = done
        }
        function ask(title, body, verb, execute) {
            suite.acceptRemove = execute
        }
    }

    QtObject {
        id: settingsPane
        property bool busy: false
        property var labels: suite.labels
        property var actions: actionPort
        property var session: ({syncProviders: () => suite.refreshed += 1})
        property var desk: ({
            port: 1,
            catalog: {refreshModels: () => suite.refreshed += 1},
            usageFeed: {invalidateAccount: id => suite.refreshed += 1}
        })
        function reveal(item) {}
    }

    QtObject {
        id: installFlow
        property bool busy: false
        property bool available: true
        function inspect() {}
        function operations(card) {
            return card.installation?.canReinstall ? [{
                id: "reinstall",
                text: "Переустановить"
            }] : []
        }
        function warnings() {
            return ""
        }
        function statusText() {
            return ""
        }
        function canUpdate(card) {
            return false
        }
        function begin(card, action) {
            suite.sent = suite.sent.concat([{resource: "installation", id: card.id, action}])
        }
    }

    Component {
        id: agentPage
        Settings.AgentSettings {
            id: page
            width: suite.width
            property var providerCard
            property int section: 0
            property var accessInfo
            property bool loadingProviders: false
            property bool catalogReady: true
            property bool loadingProfiles: false
            property var reads: []
            property string catalogProblem: ""
            pane: QtObject {
                property int tab: page.section
                property string provider: page.providerCard.id
                property string target: ""
                property string message: ""
                property var fields: []
                property bool busy: false
                property bool editing: false
                property var labels: suite.labels
                property var actions: actionPort
                property var session: ({
                    value: () => false,
                    loading: resource => resource === "providers" ? page.loadingProviders
                        : resource === "access" && page.loadingProfiles,
                    load: (resource, id, force) => {
                        page.reads = page.reads.concat([[resource, id, force]])
                    },
                    syncProviders: () => page.reads = page.reads.concat(["sync"]),
                    ready: resource => resource !== "providers" || page.catalogReady,
                    problem: resource => resource === "providers" ? page.catalogProblem : "",
                    page: resource => resource === "providers"
                        ? {items: page.catalogReady ? [page.providerCard] : []} : {info: page.accessInfo}
                })
                property var desk: ({
                    port: 1,
                    localMode: true,
                    settingsUpdated: resource => page.reads = page.reads.concat([resource]),
                    agentInstaller: installFlow,
                    usageFeed: {busy: false}
                })
            }
        }
    }

    // После установки список может надолго исчезнуть до окончания проверки моделей.
    // Пока нет карточек, объясняем ожидание. Готовые данные и отказ не перекрываем.
    function test_initialCatalogCheck() {
        const page = createTemporaryObject(agentPage, suite, {
            providerCard: waiting,
            catalogReady: false,
            loadingProviders: true
        })
        const progress = findChild(page, "agentCatalogProgress")

        verify(progress && progress.visible && progress.indeterminate)
        compare(progress.description, "prefAgentCatalogLoading")
        verify(!findChild(page, "retry-providers").visible)

        page.catalogReady = true
        verify(!progress.visible)
        verify(findChild(page, "settingsAgent-tripo").visible)

        page.catalogReady = false
        verify(progress.visible)
        page.loadingProviders = false
        page.catalogProblem = "offline"
        verify(!progress.visible)
        verify(findChild(page, "retry-providers").visible)
    }

    // Установку начинает общий обработчик обзора. То, как пакет попадает
    // на устройство с сервером, не должно менять действие или текст кнопки.
    function test_managedInstall() {
        const card = {
            id: "sample",
            name: "Sample",
            color: "",
            installed: false,
            distribution: {managed: true, ready: false, label: "GrigDesk · Sample"},
            installation: {canInstall: true, lifecycleProtocol: 2}
        }
        const page = createTemporaryObject(agentPage, suite, {providerCard: card})
        const button = findChild(page, "settingsAgentAction-sample")
        const calls = suite.sent.length

        verify(button.visible && button.enabled)
        compare(button.text, "Установить")
        button.clicked()
        compare(suite.sent.length, calls + 1)
        compare(suite.sent[calls].id, "sample")
        compare(suite.sent[calls].action, "install")
        compare(page.section, 0)
    }

    // Удаление программы сохраняет справочник сервера. В обзоре и на вкладке
    // моделей должны остаться только пригодные для использования варианты.
    function test_uninstall() {
        const card = {
            id: "minimax",
            name: "MiniMax Code",
            color: "",
            available: true,
            installed: true,
            version: "0.9.4",
            latest: "0.9.4",
            installation: {canInstall: true},
            models: [{id: "one"}, {id: "two"}, {id: "three"}]
        }
        const page = createTemporaryObject(agentPage, suite, {providerCard: card})

        compare(page.models.length, 3)
        page.providerCard = Object.assign({}, card, {installed: false, available: false, version: ""})
        compare(page.models.length, 0)
        compare(findChild(page, "settingsAgentVersion-minimax").text, "К установке 0.9.4")
        verify(findChild(page, "settingsAgentAction-minimax").visible)
        page.section = 2
        compare(page.models.length, 0)
    }

    // После ошибки запуска пакет остаётся виден в обзоре. Сохранённый вход
    // и старые модели не дают разрешения на создание чата.
    function test_packageProbeFailed() {
        const card = {
            id: "sample",
            name: "Sample",
            color: "",
            version: "1.2.3",
            latest: "2.0.0",
            installed: false,
            available: false,
            probeFailed: true,
            authLabel: "Уже вошли",
            models: [{id: "cached"}],
            installation: {canReinstall: true}
        }
        const page = createTemporaryObject(agentPage, suite, {providerCard: card})
        const row = findChild(page, "settingsAgent-sample")

        compare(row.status, "prefAgentProbeFailed")
        compare(row.detail, row.status)
        compare(page.models.length, 0)
        compare(findChild(page, "settingsAgentVersion-sample").text, "1.2.3")
        verify(!findChild(page, "settingsAgentAction-sample").visible)
        page.section = 4
        const note = findChild(page, "agentProbeHint")

        verify(note && note.visible)
        compare(note.text, "prefAgentProbeHint")
    }

    // Только явно объявленный ключ перевода меняет подпись поля.
    // Подпись старого сервера остаётся текстом даже при совпадении с ключом.
    function test_accessLabels() {
        const method = {
            id: "token",
            kind: "api-key",
            label: "Standard",
            labelKey: "prefProfileStandardApi",
            limitation: "Original",
            limitationKey: "prefProfileCliLimit"
        }
        const page = createTemporaryObject(agentPage, suite, {
            providerCard: {id: "agent", name: "Agent", color: "", accessProfiles: {supported: true}},
            accessInfo: {methods: [method], profiles: []},
            section: 1
        })
        const add = findChild(page, "settingsAddProfile")
        verify(add.enabled)
        add.clicked()
        const dialog = actionPort.dialog
        try {
            compare(dialog.method.label, suite.labels.prefProfileStandardApi)
            compare(dialog.method.limitation, suite.labels.prefProfileCliLimit)
            const fields = [
                {id: "key", kind: "secret", label: "Original", labelKey: "prefCredentialKey"},
                {id: "region", kind: "text", label: "prefAccess"}
            ]
            dialog.resume({methodId: "token", state: "pending", step: {kind: "fields", fields}})
            const input = findChild(dialog.contentItem, "settingsCredential-key")
            compare(input.placeholderText, suite.labels.prefCredentialKey)
            compare(input.echoMode, TextInput.Password)
            const legacy = findChild(dialog.contentItem, "settingsCredential-region")
            compare(legacy.placeholderText, "prefAccess")
        } finally {
            dialog.close()
        }
    }

    function test_profileSync_data() {
        return [{tag: "rename"}, {tag: "delete"}, {tag: "activate"}]
    }

    // Запись уже обновила нужные кэши на сервере. Проверяем, что Qt перечитывает
    // список и запрашивает обычную синхронизацию, без повторного запуска всех CLI.
    function test_profileSync(data) {
        const card = {
            id: "agent",
            name: "Agent",
            color: "",
            installed: true,
            available: true,
            accessProfiles: {supported: true}
        }
        const info = {
            revision: 3,
            switchAllowed: true,
            activeProfileId: "a",
            methods: [{
                id: "cli",
                label: "CLI",
                kind: "cli"
            }],
            profiles: ["a", "b"].map(id => ({
                id,
                name: id,
                revision: 1,
                methodId: "cli",
                authState: "ready"
            }))
        }
        const page = createTemporaryObject(agentPage, suite, {
            providerCard: card,
            accessInfo: info,
            section: 1
        })
        const button = findChild(page, data.tag + "-b")

        verify(button.enabled && button.visible)
        button.clicked()

        if (data.tag === "rename") {
            actionPort.dialog.proceed()
        } else {
            const confirm = acceptRemove

            verify(typeof confirm === "function")
            confirm()
        }

        const complete = reply

        compare(sent[0].action, data.tag)
        verify(typeof complete === "function")
        complete({})

        compare(page.reads[0], ["access", "agent", true])
        verify(page.reads.includes("sync"))
        verify(page.reads.includes("access"))
        compare(page.reads.length, 3)
    }

    // Старая установка могла выбрать стандартный CLI даже без входа.
    // Проверяем переходы в той же строке, когда меняется реальное состояние.
    function test_selectedWithoutAccess() {
        const card = {
            id: "kimi",
            name: "Kimi Code",
            color: "",
            available: false,
            installed: false,
            accessProfiles: {supported: true}
        }
        const info = {
            activeProfileId: "a",
            switchAllowed: true,
            methods: [{id: "cli", label: "CLI", kind: "cli"}],
            profiles: [{id: "a", name: "CLI", methodId: "cli", authState: "ready"}]
        }
        const page = createTemporaryObject(agentPage, suite, {
            providerCard: card,
            accessInfo: info,
            section: 1
        })
        const state = findChild(page, "profileStatus-a")

        verify(state && state.visible)
        compare(state.text, "prefNotInstalled")
        page.providerCard = Object.assign({}, card, {probeFailed: true})
        compare(findChild(page, "profileStatus-a").text, "prefAgentProbeFailed")
        page.providerCard = Object.assign({}, card, {installed: true})
        compare(findChild(page, "profileStatus-a").text, "prefNeedsLogin")
        page.loadingProviders = true
        compare(findChild(page, "profileStatus-a").text, "prefProfileChecking")
        page.loadingProviders = false
        page.catalogProblem = "offline"
        compare(findChild(page, "profileStatus-a").text, "prefProfileUnknown")
        page.catalogProblem = ""
        page.providerCard = Object.assign({}, card, {installed: true, available: true})
        compare(findChild(page, "profileStatus-a").text, "prefProfileActive")
        page.loadingProfiles = true
        compare(findChild(page, "profileStatus-a").text, "prefProfileChecking")
        verify(!findChild(page, "rename-a").enabled)
        page.loadingProfiles = false
        compare(findChild(page, "profileStatus-a").text, "prefProfileActive")
    }

    Component {
        id: overview
        Settings.AgentOverviewRow {
            width: parent.width
            divided: false
            agents: ({
                labels: suite.labels,
                pane: settingsPane,
                installer: installFlow,
                choose: () => {},
                status: () => "Нужен вход",
                modelsFor: () => [],
                openConnection: card => form.start(card)
            })
        }
    }

    Settings.ProviderConnection {
        id: form
        parent: suite
        pane: settingsPane
    }

    function init() {
        sent = []
        refreshed = 0
        reply = null
        acceptRemove = null
    }

    function cleanup() {
        form.close()
        tryCompare(form, "visible", false)
    }

    function test_overview_data() {
        return [{tag: "wide", width: 820}, {tag: "narrow", width: 345}]
    }

    // Обзор открывает форму одним кликом на обеих ширинах. Закрытие,
    // ошибка и редактирование региона проверяются на запросах Qt.
    function test_overview(data) {
        const row = createTemporaryObject(overview, suite, {card: waiting, width: data.width})
        const activate = findChild(row, "settingsAgentAction-tripo")
        const access = findChild(row, "settingsAgentAccess-tripo")
        verify(activate.visible && activate.enabled && !access.enabled)
        mouseClick(activate)
        tryCompare(form, "opened", true)

        const key = findChild(form, "providerConnectionKey")
        const proceed = findChild(form, "settingsDialogProceed")
        const cancel = findChild(form, "settingsDialogCancel")
        verify(!proceed.enabled)
        key.text = "fixture-secret"
        mouseClick(cancel)
        tryCompare(form, "opened", false)
        compare(sent.length, 0)
        compare(key.text, "")

        mouseClick(activate)
        tryCompare(form, "opened", true)
        key.text = "fixture-secret"
        mouseClick(proceed)
        compare(sent[0], {
            resource: "providerCredentials",
            action: "save",
            id: "tripo",
            input: {TRIPO_API_KEY: "fixture-secret", TRIPO_REGION: "ov"}
        })
        reply({error: "prefCredentialWriteFailed"})
        verify(form.opened)
        compare(key.text, "fixture-secret")
        mouseClick(proceed)
        reply({info: {saved: true}})
        tryCompare(form, "opened", false)
        compare(refreshed, 3)

        row.card = ready
        verify(!activate.visible && access.enabled)
        mouseClick(access)
        tryCompare(form, "opened", true)
        findChild(form, "providerConnectionChoice").picked("cn")
        mouseClick(proceed)
        compare(sent[2].input, {TRIPO_REGION: "cn"})
        reply({info: {saved: true}})
        tryCompare(form, "opened", false)

        mouseClick(access)
        tryCompare(form, "opened", true)
        mouseClick(findChild(form, "providerConnectionRemove"))
        compare(sent.length, 3)
        verify(typeof acceptRemove === "function")
        acceptRemove()
        compare(sent[3].action, "remove")
        compare(sent[3].input, {})
        reply({info: {saved: true}})
        tryCompare(form, "opened", false)
        row.card = waiting
        verify(activate.visible && activate.enabled && !access.enabled)
    }

    // MiniMax и Kimi используют тот же слот действия и оставляют CLI
    // установщику. Действие подключения от этих строк не вызывается.
    function test_cliRows() {
        for (const id of ["minimax", "kimi"]) {
            const row = createTemporaryObject(overview, suite, {
                card: {id, color: "", installed: false, installation: {canInstall: true}},
                width: 345
            })
            const button = findChild(row, "settingsAgentAction-" + id)
            verify(button.visible && button.enabled)
            button.forceActiveFocus()
            keyClick(Qt.Key_Space)
            compare(sent[sent.length - 1], {resource: "installation", id, action: "install"})
            verify(!form.visible)
            row.visible = false
        }
    }
}
