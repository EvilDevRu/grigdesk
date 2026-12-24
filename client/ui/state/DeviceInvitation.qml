import QtQuick

QtObject {
    id: flow

    required property var reader
    required property int port

    property string mode: ""
    property string pending: ""
    property string error: ""
    property var listener: null
    property string choice: ""
    property var options: []
    property var selection: ({})
    property string preferredRelay: ""
    property bool viaRelay: false
    property bool connected: false
    property bool progressError: false

    readonly property bool active: !!mode
    readonly property bool phone: mode === "phone"
    readonly property bool busy: !!pending

    signal setupNeeded()

    readonly property PairingCode code: PairingCode {
        reader: flow.reader
        onExpired: flow.error = flow.phone ? "inviteExpired" : "pairExpired"
    }

    // Вне открытой выдачи очередь не получает запросов. При сбросе PageReader
    // отзывает и работу, и её отложенный результат до следующего открытия.
    function clear() {
        pending = ""
        code.clear()
        reader.reset()
        mode = ""
        error = ""
        listener = null
        choice = ""
        options = []
        selection = {}
        preferredRelay = ""
        viaRelay = false
        connected = false
        progressError = false
    }

    // Открытие общего меню никогда не выпускает код. Только нажатие
    // «Телефон» запрашивает QR, «Компьютер» сначала читает доступные адреса.
    function start(kind, relayId = "") {
        if (!port || busy || (active && !error)) {
            return
        }

        clear()
        mode = kind
        if (phone) {
            if (relayId) {
                preferredRelay = relayId
                viaRelay = true
                selection = {relay: relayId}
            }
            issuePhone()
        } else {
            send("listener", {
                kind: "read",
                resource: "devices"
            })
        }
    }

    // Вторая отправка разрешена только после ответа на первую. Статус
    // телефона получает эта же очередь, но только после выдачи кода.
    function send(operation, query) {
        if (!active || !port || busy || code.available || connected) {
            return
        }

        error = ""
        pending = operation
        reader.fetch(Object.assign({module: "settings"}, query))
    }

    // Когда сервер уточняет сначала сеть, затем ретранслятор, сохраняем
    // первый ответ. Список настроенных путей не меняется.
    function issuePhone(id = "") {
        if (!phone || busy || (choice && !id)) {
            return
        }

        if (choice) {
            selection = Object.assign({}, selection, {[choice]: id})
        }
        choice = ""
        options = []
        send("phone", {
            kind: "action",
            resource: "phonePairing",
            input: selection
        })
    }

    function issueComputer(input) {
        if (listener) {
            send("computer", {
                kind: "action",
                resource: "devices",
                action: "pair",
                input
            })
        }
    }

    // Отказ в выдаче не повторяем автоматически. При необходимости уточнения
    // показываем только список, полученный для текущей машины.
    function receive(reply) {
        const step = pending
        pending = ""

        if (step === "phone" && reply.error === "inviteUnavailable" && !reply.unknown
                && !preferredRelay && !selection.network && !selection.relay) {
            // На чистой машине сразу предлагаем ввод VPS. Само открытие
            // формы не начинает ни проверку SSH, ни установку.
            setupNeeded()
        } else if (reply.error) {
            error = reply.unknown ? "inviteUnknown"
                : ["expired", "rejected"].includes(reply.error) ? "inviteRejected" : reply.error
        } else if (step === "listener") {
            if (reply.info.listener?.state === "online") {
                listener = reply.info.listener
            } else {
                error = "inviteDirectOff"
            }
        } else if (reply.info.select) {
            choice = reply.info.select
            options = reply.items
        } else if (preferredRelay && reply.info.includedRelayId !== preferredRelay) {
            error = "inviteUnavailable"
        } else {
            viaRelay = !!reply.info.includedRelayId
            code.show(reply.info)
        }
    }

    // Успех принадлежит номеру попытки и только ему. Кратковременный отказ
    // опроса не выпускает новый код, утрата авторизации удаляет старый.
    function progress(reply) {
        if (reply.error === "access" || reply.error === "revoked") {
            code.clear()
            error = reply.error
            return
        }

        progressError = !!reply.error
        if (reply.info?.status === "connected") {
            code.clear()
            connected = true
        } else if (reply.info?.status === "expired" || reply.error === "expired") {
            code.clear()
            error = "inviteExpired"
        }
    }

    onPortChanged: {
        if (active) {
            clear()
        }
    }

    property Connections response: Connections {
        target: flow.reader
        function onReceived(reply) {
            if (flow.busy) {
                flow.receive(reply)
            }
        }
    }

    property OperationMonitor monitor: OperationMonitor {
        reader: flow.reader
        interval: 2000
        request: flow.code.value?.attemptId ? {
            module: "settings",
            resource: "phonePairing",
            id: flow.code.value.attemptId
        } : null
        onReceived: reply => flow.progress(reply)
    }
}
