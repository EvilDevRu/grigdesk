pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/settings" as Settings

TestCase {
    id: suite
    name: "AgentInstaller"
    when: windowShown
    visible: true
    width: 720
    height: 600

    readonly property var card: ({
        id: "agent",
        name: "Agent",
        version: "1.0",
        latest: "2.0",
        updateAvailable: true,
        installation: {
            lifecycleProtocol: 2,
            inventory: {selectedId: "a".repeat(64)},
            canUpdate: true,
            canReinstall: true
        }
    })
    readonly property var external: ({
        id: "agent",
        version: "0.2.5",
        latest: "0.2.8",
        updateAvailable: true,
        updateViaInstall: true,
        installation: {
            lifecycleProtocol: 2,
            canInstall: true
        }
    })
    readonly property var switchPlan: ({
        token: "switch",
        fromVersion: "0.2.5",
        targetVersion: "0.2.8",
        warnings: [{code: "distribution_switch_managed"}]
    })
    readonly property var job: ({
        id: "second",
        providerId: "agent",
        operation: "update",
        status: "running",
        stage: "download-install"
    })
    readonly property var plan: ({
        token: "one-time",
        command: "example",
        warnings: []
    })

    QtObject {
        id: reader
        property var sent: []
        signal received(var page)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            sent = []
        }
    }

    Settings.AgentInstaller {
        id: flow
        reader: reader
        available: true
        dialogOpen: false
        labels: new Proxy({}, {
            get: (labels, key) => String(key)
        })
    }

    Component {
        id: planDialog
        Settings.AgentInstallDialog {
            parent: suite
        }
    }

    SignalSpy {
        id: opened
        target: flow
        signalName: "present"
    }
    SignalSpy {
        id: completed
        target: flow
        signalName: "finished"
    }

    // Каждый сценарий начинает с новой машины. Таймеры и предыдущие
    // одноразовые планы не должны пережить границу подключения.
    function init() {
        failOnWarning(/.*/)
        flow.reset()
        flow.available = true
        opened.clear()
        completed.clear()
    }

    function cleanup() {
        flow.reset()
    }

    function recent(id, status = "succeeded") {
        return {
            active: null,
            recent: {
                agent: {
                    id,
                    status,
                    providerId: "agent",
                    operation: "update",
                    outcome: status === "succeeded" ? "updated" : null
                }
            }
        }
    }

    // Запуск содержит только подтверждение. Передавать строку команды,
    // изменённую цель или повторять нажатие после старта нельзя.
    function start() {
        flow.begin(card, "update")
        flow.begin(card, "reinstall")
        compare(opened.count, 1)
        compare(reader.sent.length, 1)
        compare(reader.sent[0].target, "update")
        compare(reader.sent[0].protocol, 2)
        compare(reader.sent[0].input, {installationId: card.installation.inventory.selectedId})
        reader.received({info: plan})
        verify(flow.busy && !flow.tracking)
        flow.inspect()
        flow.confirm()
        flow.confirm()
        flow.dismiss()
        verify(flow.tracking)
        compare(reader.sent.length, 2)
        compare(reader.sent[1].action, "start")
        compare(reader.sent[1].target, "update")
        compare(reader.sent[1].input, {token: plan.token})
    }

    // Уведомление о выпуске не заменяет разрешение сервера.
    // Отказ в подготовке не должен приводить к запуску команды.
    function test_capabilities() {
        const denied = Object.assign({}, card, {installation: {}})

        verify(!flow.canUpdate(denied))
        flow.begin(denied, "update")
        flow.begin(card, "uninstall")
        flow.available = false
        verify(!flow.canUpdate(card))
        flow.begin(card, "update")
        compare(reader.sent.length, 0)
        flow.available = true
        verify(flow.canUpdate(card))

        flow.begin(card, "update")
        verify(flow.busy)
        reader.received({error: "prefInstallHeld"})
        compare(flow.problem, "prefInstallHeld")
        flow.confirm()
        compare(reader.sent.length, 1)
        verify(!flow.busy)
    }

    // У актуального Harness поле latest может быть пустым, у CLI — совпадать с версией.
    // В обоих случаях оставляем обслуживание копии без повторной подготовки обновления.
    function test_currentOperations() {
        const installation = Object.assign({}, card.installation, {canUninstall: true})

        for (const latest of ["", card.version]) {
            const current = Object.assign({}, card, {latest, installation, updateAvailable: false})

            verify(!flow.canUpdate(current))
            compare(flow.operations(current).map(item => item.id), ["reinstall", "uninstall"])
            flow.begin(current, "update")
            compare(reader.sent.length, 0)
            compare(opened.count, 0)
        }
    }

    // Закрытие во время подготовки отзывает ответ. Закрытие уже
    // показанного плана тоже не должно вызвать установку.
    function test_cancelAndReconnect() {
        flow.begin(card, "update")
        flow.dismiss()
        reader.received({info: plan})
        verify(!flow.preview && !flow.busy)
        flow.begin(card, "reinstall")
        reader.received({info: plan})
        flow.dismiss()
        flow.confirm()
        compare(reader.sent.length, 1)
        flow.begin(card, "update")
        reader.received({info: plan})
        flow.reset()
        flow.confirm()
        verify(!flow.agent && !flow.preview && !flow.busy)
        compare(reader.sent.length, 0)
    }

    // Истечение срока не разрешает запуск. Для повтора нужен новый план
    // и отдельное подтверждение после получения ответа.
    function test_prepareTimeout() {
        flow.begin(card, "update")
        reader.received({error: "prefAgentPrepareTimeout"})
        compare(flow.problem, "prefAgentPrepareTimeout")
        verify(!flow.busy && !flow.tracking)
        flow.confirm()
        compare(reader.sent.length, 1)

        flow.dismiss()
        flow.begin(card, "update")
        compare(flow.problem, "")
        compare(reader.sent.length, 2)
        compare(reader.sent[1].action, "prepare")
        reader.received({info: plan})
        verify(flow.preview && !flow.tracking)
    }

    // Если подготовка уже подтвердила актуальную версию, не запускаем
    // задание и не предлагаем повторить проверку как неудачную операцию.
    function test_currentWithoutPlan() {
        const dialog = createTemporaryObject(planDialog, suite, {flow})

        flow.begin(card, "update")
        reader.received({info: {outcome: "current"}})
        dialog.showPlan()
        tryVerify(() => dialog.visible)
        verify(!flow.busy && !flow.problem && !flow.preview)
        compare(findChild(dialog, "agentInstallResult").title, "prefAgentCurrent")
        compare(findChild(dialog, "agentInstallResult").symbol, "check")
        compare(dialog.versions, card.version)
        verify(!findChild(dialog, "agentInstallRetry").visible)
        verify(!findChild(dialog, "agentInstallConfirm").visible)
        flow.confirm()
        flow.retry()
        compare(reader.sent.length, 1)
        compare(completed.count, 0)
        dialog.close()

        flow.begin(card, "reinstall")
        reader.received({error: "settingsConflict"})
        compare(flow.problem, "prefAgentPlanChanged")
        verify(!flow.upToDate)
    }

    // Старый протокол не содержит инвентаризации. При мгновенном
    // завершении обновляем каталог без запуска таймера ожидания.
    function test_immediate() {
        const legacy = Object.assign({}, card, {installation: {canUpdate: true}})

        flow.begin(legacy, "update")
        compare(reader.sent[0].protocol, 0)
        compare(reader.sent[0].input.installationId, "")
        reader.received({info: plan})
        flow.confirm()
        reader.received({info: recent("instant")})
        compare(flow.result().id, "instant")
        compare(flow.statusText(flow.result()), "prefAgentUpdated")
        compare(completed.count, 1)
        verify(completed.signalArguments[0][0])
        verify(!flow.poll.running && !flow.busy)
    }

    // Заменённая в каталоге карточка не меняет ни программу, ни протокол
    // открытого плана. При отказе старый токен больше не используется.
    function test_stalePlan() {
        const mutable = Object.assign({}, card)

        flow.begin(mutable, "update")
        reader.received({info: plan})
        mutable.id = "different"
        mutable.installation = {}
        flow.confirm()
        compare(reader.sent[1].id, card.id)
        compare(reader.sent[1].protocol, 2)
        reader.received({error: "settingsConflict"})
        compare(flow.problem, "prefAgentPlanChanged")
        compare(reader.sent[2].kind, "read")
        reader.received({info: recent("old")})
        flow.confirm()
        compare(reader.sent.length, 3)
        verify(!flow.result())
    }

    // Уведомление ведёт к установке общей копии. Проверяем маршрут обеих
    // стадий и отсутствие автоматического запуска до подтверждения.
    function test_switchToManaged() {
        verify(flow.canUpdate(external))
        compare(flow.operations(external).length, 1)
        compare(flow.operations(external)[0].text, "prefAgentUpdate")
        flow.begin(external, "update")
        compare(reader.sent[0].target, "install")
        compare(reader.sent[0].protocol, 2)
        compare(flow.verb, "prefAgentUpdate")
        reader.received({info: switchPlan})
        compare(reader.sent.length, 1)
        verify(flow.preview)
        flow.confirm()
        flow.confirm()
        compare(reader.sent.length, 2)
        compare(reader.sent[1].target, "install")
        compare(reader.sent[1].input, {token: "switch"})
    }

    // Если активная копия или версия разошлись с карточкой, кнопка
    // подтверждения не должна появиться даже при действующем токене.
    function test_switchPlanChanged() {
        for (const change of [{targetVersion: "0.2.4"}, {fromVersion: "0.2.8"}, {warnings: []}]) {
            flow.reset()
            flow.begin(external, "install")
            reader.received({info: Object.assign({}, switchPlan, change)})
            compare(flow.problem, "prefAgentPlanChanged")
            verify(!flow.preview)
            flow.confirm()
            compare(reader.sent.length, 1)
        }
    }

    // В одном плане могут быть коды без текста и сообщения старого сервера.
    // Проверяем реальные строки окна до подтверждения операции.
    function test_planWarnings() {
        const dialog = createTemporaryObject(planDialog, suite, {flow})
        const warnings = [
            {code: "distribution_shared", message: ""},
            {code: "distribution_switch_managed", message: ""},
            {code: "bundled_provider_node", message: "Node"},
            {code: "npm_prefix_fallback", message: "npm"},
            {code: "other", message: "Проверьте каталог."},
            {code: "other", message: "  "}
        ]

        flow.begin(card, "update")
        reader.received({info: Object.assign({}, plan, {warnings})})
        dialog.showPlan()
        tryCompare(dialog, "opened", true)

        const rows = findChild(dialog, "agentInstallWarnings")
        verify(rows.itemAt(0).visible && rows.itemAt(1).visible)
        compare(rows.itemAt(0).text, "prefAgentSharedHarness")
        compare(rows.itemAt(1).text, "prefAgentSwitchHarness")
        compare(rows.itemAt(2).text, "prefAgentUsesBundled")
        compare(rows.itemAt(3).text, "prefAgentUserPrefix")
        compare(rows.itemAt(4).text, "Проверьте каталог.")
        verify(!rows.itemAt(5).visible)
        dialog.close()
    }

    // Новая версия и готовность окружения проверяются независимо.
    // Незнакомый серверный этап оставляет общую подпись прогресса.
    function test_notices() {
        const updated = recent("result").recent.agent

        compare(flow.warnings(updated), "")
        updated.warnings = {models: true}
        updated.terminal = {status: "needs_setup"}
        compare(flow.warnings(updated), "prefAgentModelsWarning\nprefAgentTerminalWarning")
        compare(flow.statusText(updated), "prefAgentUpdated")
        compare(flow.statusText({status: "running", stage: "other"}), "prefAgentInstallBusy")
        compare(flow.statusText({status: "interrupted"}), "prefAgentInterrupted")
    }

    // Опрос чужого задания блокирует новый запуск до его завершения,
    // но его окончание не выдаётся за результат обновления этого окна.
    function test_otherWindow() {
        flow.inspect()
        reader.received({info: {active: job, recent: {}}})
        verify(flow.busy && !flow.working)
        flow.begin(card, "update")
        compare(reader.sent.length, 1)
        flow.inspect()
        reader.received({info: recent(job.id)})
        compare(completed.count, 1)
        verify(!completed.signalArguments[0][0])
        verify(!flow.result() && !flow.busy)
    }

    // Неопределённый ответ сервера разрешает только чтение состояния.
    // Даже похожий прошлый результат нельзя объявлять успешным стартом.
    function test_lostAcknowledgement() {
        start()
        reader.received({error: "offline", unknown: true})
        compare(flow.problem, "prefAgentUnknown")
        compare(reader.sent.length, 3)
        compare(reader.sent[2].kind, "read")
        reader.received({info: recent("old")})
        flow.confirm()
        verify(!flow.busy && !flow.result())
        compare(reader.sent.length, 3)
        compare(completed.count, 0)
    }

    // Опрос работает и после сворачивания. Выданная ранее успешная
    // операция не должна подменить ошибку нового задания.
    function test_backgroundPolling() {
        start()

        const previous = recent("first")

        reader.received({info: {active: job, recent: previous.recent}})
        verify(!flow.result() && flow.tracking && flow.poll.running)
        compare(flow.statusText(flow.active), "prefAgentDownloading")
        flow.begin(card, "update")
        flow.inspect()
        flow.inspect()
        compare(reader.sent.length, 3)
        compare(reader.sent[2].kind, "read")
        reader.received({error: "offline"})
        verify(!flow.poll.running)
        compare(flow.readError, "offline")
        flow.inspect()
        reader.received({info: recent("second", "failed")})
        compare(flow.readError, "")
        compare(flow.statusText(flow.result()), "prefAgentInstallFailed")
        compare(completed.count, 1)
        verify(!flow.tracking && !flow.busy)
    }

    // После ошибки опроса старый снимок нельзя снова принять
    // за действующее задание во время показа нового плана.
    function test_prepareAfterReadError() {
        start()
        reader.received({info: {active: job, recent: {}}})
        flow.inspect()
        reader.received({error: "offline"})
        flow.begin(card, "update")
        reader.received({info: plan})
        verify(flow.preview && !flow.poll.running && !flow.tracking)
        flow.dismiss()
        verify(!flow.busy)
    }
}
