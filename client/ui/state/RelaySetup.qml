import QtQuick

QtObject {
    id: flow

    required property var reader
    required property int port

    property string serverFp: ""
    property var relays: []
    property var jobs: []
    property var job: null
    property var target: null
    property string screen: ""
    property string pending: ""
    property string error: ""
    property bool disconnected: false

    readonly property bool active: !!screen
    readonly property bool busy: !!pending
    readonly property bool connecting: pending === "probe" || pending === "credentials"
    // Установка резервирует выключенный маршрут до запуска службы.
    // В списке он представлен заданием, пока проверка связи не закончена.
    readonly property var listedRelays: relays.filter(link => link.enabled
        || !jobs.some(item => item.relayId === link.id && !["failed", "interrupted"].includes(item.state)))
    readonly property string phase: job?.state || screen
    readonly property bool replacing: job?.hostKey?.decision === "replace_required"
    readonly property bool waiting: ["preflight", "installing", "verifying"].includes(phase)
    readonly property var inputStates: ["draft", "awaiting_host_key", "awaiting_credentials",
        "awaiting_confirmation"]
    readonly property bool cancellable: inputStates.includes(phase)
    readonly property bool finished: ["failed", "interrupted", "recovery_required"].includes(phase)

    signal clearSecret()
    signal submitSecret()
    signal editRequested(var previous)
    signal inviteRequested(string relayId)

    // При закрытии оставляем на сервере уже принятое задание. Локально
    // обрываем опрос, стираем поля и запрещаем переход по запоздалому ответу.
    function clear() {
        pending = ""
        reader.reset()
        clearSecret()
        job = null
        target = null
        screen = ""
        error = ""
        jobs = []
        disconnected = false
    }

    // Вне мастера не запрашиваем журнал заданий и не создаём код.
    // Короткое чтение обновляет подпись даже при повторном открытии меню.
    function refresh() {
        clear()
        relays = []
        serverFp = ""
        if (port) {
            send("status")
        }
    }

    // Статус на кнопке мог устареть, пока меню оставалось на экране.
    // Список заданий и маршрутов для продолжения запрашиваем заново.
    function open() {
        if (port) {
            clear()
            serverFp = ""
            relays = []
            screen = "list"
            send("list")
        }
    }

    // Исправление адреса начинает отдельную попытку. Старый снимок
    // нужен форме только для подстановки открытых параметров.
    function edit(previous = null) {
        clearSecret()
        job = null
        error = ""
        screen = "setup"
        editRequested(previous)
    }

    function resume(item) {
        job = item
        screen = "job"
        send("get")
    }

    // Убираем только попытки новой установки до резервирования маршрута.
    // Состояния проверки и восстановления требуют отдельного продолжения.
    function removable(item) {
        return item?.mode === "setup" && !item.relayId
            && (inputStates.includes(item.state) || ["failed", "interrupted"].includes(item.state))
    }

    // Подтверждение относится к видимой строке или открытой карточке.
    // Сервер повторно проверит ревизию, в том числе при работе с двух устройств.
    function removeAttempt(selected) {
        const item = screen === "list" ? jobs.find(row => row.id === selected.id) : job
        if (busy || !removable(item) || item.expectedServerFp !== serverFp
            || item.id !== selected.id || item.revision !== selected.revision
            || selected.expectedServerFp !== serverFp) {
            return
        }
        job = item
        screen = "remove"
        send("cancel")
    }

    function askDisconnect(link) {
        clear()
        target = link
        screen = "disconnect"
    }

    function disconnectRelay() {
        if (screen === "disconnect" && target && !error) {
            send("disconnect", {
                relayId: target.id,
                relayFp: target.fp,
                "public": {host: target.host, port: target.port}
            })
        }
    }

    // Каждое действие относится к снимку, который видел человек.
    // Пароль и ключ проходят исключительно через отдельный вход моста.
    function send(kind, values = {}) {
        if (busy || !port || (!active && kind !== "status")) {
            return
        }

        pending = kind
        error = ""
        reader.fetch(Object.assign({}, values, {
            module: "relay",
            kind,
            serverFp,
            id: job?.id || "",
            revision: job?.revision || 0
        }))
    }

    function trust() {
        if (phase === "awaiting_host_key") {
            send("host-key", {
                decision: replacing ? "replace" : "trust",
                challengeId: job.hostKey.challengeId
            })
        }
    }

    // Секрет не висит в свойстве модели при ожидании ответа. Go заново
    // читает ревизию, адрес и отпечаток перед передачей реквизитов серверу.
    function login(password, key) {
        if (!port || busy || phase !== "awaiting_credentials") {
            return
        }
        const query = {
            module: "relay",
            kind: "credentials",
            id: job.id,
            revision: job.revision,
            ssh: job.ssh,
            fingerprint: job.hostKey.fingerprint,
            serverFp,
            useKey: !!key
        }
        error = ""
        pending = "credentials"
        const accepted = key ? reader.loginRelayKey(query, key, password) : reader.login(query, password)
        clearSecret()
        if (!accepted) {
            pending = ""
            error = key ? "relayKeyFile" : "relayBadCredentials"
        }
    }

    // Новый VPS и новое задание требуют нового ввода. В частности, после
    // смены ключа или восстановления окна пароль нельзя отправить автоматически.
    function acceptJob(next, kind) {
        const previous = job
        const keyChanged = kind === "host-key" && next?.state === "awaiting_credentials"
            && next.hostKey?.fingerprint !== previous?.hostKey?.fingerprint
        if (!next || keyChanged || next.expectedServerFp !== serverFp || (previous
            && (next.id !== previous.id || next.revision < previous.revision
                || next.ssh.host !== previous.ssh.host || next.ssh.port !== previous.ssh.port
                || next.ssh.user !== previous.ssh.user || next["public"].host !== previous["public"].host
                || next["public"].port !== previous["public"].port))) {
            clearSecret()
            error = "relayChanged"
            return
        }

        if (kind === "cancel" && screen === "remove") {
            if (next.error?.code === "deployment_cancelled") {
                open()
            } else {
                error = "relayChanged"
            }
            return
        }

        const trusted = previous && next.revision === previous.revision + 1
            && ((kind === "probe" && next.hostKey?.decision === "accepted")
                || (kind === "host-key" && !replacing))
        job = next
        screen = "job"
        if (next.state === "draft" && ["create", "retry"].includes(kind)) {
            send("probe")
        } else if (next.state === "awaiting_credentials" && trusted) {
            submitSecret()
        } else if (next.state === "ready") {
            clearSecret()
            send("status")
        } else if (next.error?.code === "deployment_cancelled" || next.error?.code === "host_key_rejected") {
            refresh()
        } else if (next.state !== "awaiting_host_key" || replacing || kind !== "probe") {
            clearSecret()
        }
    }

    // Готовность установки и доступность канала проверяются раздельно.
    // Только текущий совместимый маршрут можно передать обычной выдаче QR.
    function acceptStatus(page, kind) {
        if (serverFp && page.serverFp !== serverFp) {
            error = "relayNoServer"
            return
        }
        serverFp = page.serverFp
        relays = page.relays || []
        if (kind === "disconnect") {
            clear()
            disconnected = true
        } else if (kind === "list") {
            jobs = page.jobs || []
            if (!relays.length && !jobs.length) {
                edit()
            }
        } else if (job?.state === "ready") {
            const item = relays.find(row => row.id === job.relayId && row.available
                && row.host === job["public"].host && row.port === job["public"].port)
            if (item) {
                inviteRequested(item.id)
            } else {
                error = "relayNotOnline"
            }
        }
    }

    // После ошибки записи не повторяем команду. Разрешаем человеку
    // перечитать состояние и продолжить с подтверждённого сервером шага.
    function receive(page) {
        const kind = pending
        pending = ""
        if (page.error) {
            clearSecret()
            error = page.error
        } else if (["status", "list", "disconnect"].includes(kind)) {
            acceptStatus(page, kind)
        } else {
            acceptJob(page.job, kind)
        }
    }

    onPortChanged: {
        if (active || busy || serverFp) {
            clear()
            serverFp = ""
            relays = []
        }
    }

    readonly property Connections result: Connections {
        target: flow.reader
        function onReceived(page) {
            if (flow.busy) {
                flow.receive(page)
            }
        }
    }

    readonly property Timer poll: Timer {
        interval: flow.phase === "installing" ? 350 : 1000
        running: flow.active && flow.waiting && !flow.busy && !flow.error
        onTriggered: flow.send("get")
    }
}
