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
        function canUpdate(card) {
            return false
        }
        function begin(card, action) {
            suite.sent = suite.sent.concat([{resource: "installation", id: card.id, action}])
        }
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
