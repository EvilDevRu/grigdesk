import QtQuick

QtObject {
    id: machines
    required property var reader
    property bool blocked: false
    property bool dictating: false
    property var computers: []
    property bool hiddenLocal: false
    property int removing: 0
    property int current: 0
    property int target: 0
    property int port: 0
    property string task: ""
    property bool ownsServer: false
    property bool waiting: false
    property bool pairing: false
    property string preview: ""
    property string pairingName: ""
    property var directAddresses: []
    property string relayAddress: ""
    property string problem: ""
    property string outage: ""

    readonly property bool online: !!current && !outage
    readonly property bool checking: task === "ping" || task === "recover"
    readonly property bool busy: waiting || (!!task && !checking)
    readonly property bool switching: busy && !["preview", "cancel", "remove"].includes(task)
    readonly property bool loading: !pairing && !problem && !current
    readonly property bool canChange: !blocked && !dictating && !busy
    readonly property bool hasScanner: typeof reader.scanPairing === "function"

    signal activated(int port)
    signal restored()
    signal disconnected()

    function computer(id) {
        return computers.find(row => row.id === id)
    }

    // Одинаковое имя у нескольких компьютеров не позволяет выбрать нужный.
    // Показываем адрес до переключения только в этом случае.
    function title(id, labels) {
        if (id === 1) {
            return labels.thisComputer
        }
        const item = computer(id)
        if (!item) {
            return "GrigDesk"
        }

        const duplicate = item.name === labels.thisComputer
            || computers.some(other => other.id !== id && other.name === item.name)
        return duplicate ? item.address : item.name
    }

    function explanation(reason, id, labels) {
        if (reason === "offline" && id < 0) {
            return labels.computerOffline.replace("{name}", () => title(id, labels))
        }
        return labels[reason] || labels.invalid
    }

    /**
     * Действие человека вытесняет фоновые проверки. Сначала отзываем
     * маршрут ответа в очереди, затем освобождаем задачу контроллера.
     */
    function cancelCheck() {
        if (checking) {
            reader.reset()
            task = ""
        }
    }

    // Маршрут ответа и текущая задача меняются вместе, чтобы поздний
    // ответ проверки не принялся за ответ на новое действие.
    function request(kind, id = target) {
        cancelCheck()
        task = kind

        if (kind === "preview") {
            reader.previewPairing()
        } else {
            reader.fetch({
                module: "connection",
                kind: kind,
                target: id
            })
        }
    }

    function start() {
        problem = ""
        request("discover")
    }

    /**
     * Переход на другую машину недоступен во время записи или диктовки.
     * Повтор входа на ту же машину нужен даже при незавершённом ходе.
     */
    function choose(id) {
        if (busy || dictating || (blocked && id !== current)) {
            return
        }
        target = id
        problem = ""
        pairing = false
        request(blocked ? "ping" : "connect")
    }

    // В меню выбранная машина может отличаться от цели неудачного перехода.
    // На экране запуска уход прерывает восстановление недоступной машины.
    function disconnectComputer() {
        const id = current || target

        if (canChange && id) {
            request("disconnect", id)
        }
    }

    function removeComputer(id) {
        if (canChange && computer(id)) {
            request("remove", id)
        }
    }

    // Сначала закрываем рабочую область со старым ключом черновиков.
    // Удаление другой записи обновляет только список доступных компьютеров.
    function updateSelection(page) {
        if (page.error) {
            problem = page.error
            return
        }

        if (!page.port) {
            if (current) {
                disconnected()
            }

            pairing = true
            current = 0
            port = 0
            outage = ""
        }

        target = current
        problem = ""
        computers = page.computers || []
        hiddenLocal = !!page.hiddenLocal
    }

    function add() {
        if (canChange) {
            cancelCheck()
            problem = ""
            pairing = true
        }
    }

    function paste() {
        if (pairing && canChange) {
            problem = ""
            request("preview")
        }
    }

    /**
     * Сканер отдаёт результат в ту же очередь предпросмотра, что и вставка.
     * До возврата камеры нельзя запустить вторую привязку или сменить машину.
     */
    function scan(prompt) {
        if (!hasScanner || !pairing || !canChange || preview) {
            return
        }
        cancelCheck()
        problem = ""
        task = "preview"
        reader.scanPairing(prompt)
    }

    function confirm() {
        if (preview && canChange) {
            request("pair")
        }
    }

    /**
     * Отмена уничтожает ожидающую привязку в ядре. При первом запуске
     * остаётся экран вставки, при добавлении из меню — прежний выбор.
     */
    function cancel() {
        if (busy) {
            return
        }
        problem = ""
        if (preview) {
            preview = ""
            pairingName = ""
            directAddresses = []
            relayAddress = ""
            request("cancel")
        }
        pairing = !current && !target
        if (!current && target) {
            problem = outage
        }
    }

    // Обновление рабочих разделов нужно только при выходе из состояния
    // обрыва. Успешные фоновые проверки сами по себе ничего не перечитывают.
    function health(reason) {
        const previous = outage
        outage = reason
        if (target === current && !pairing) {
            problem = ""
        }
        if (previous && !outage) {
            restored()
        }
    }

    /**
     * Сначала меняется подтверждённый профиль. Пока ответ не получен,
     * не трогаем очереди разделов, их выбор, положение списков и черновики.
     */
    function complete(page) {
        // Даже после выбора удалённого профиля окно может владеть
        // локальным сервером. Перед остановкой ядро проверит владельца ещё раз.
        ownsServer = !!page.ownsServer
        const command = task
        task = ""
        const failure = page.error || ""

        if (command === "disconnect" || command === "remove") {
            updateSelection(page)
            return
        }
        if (command === "ping") {
            if (failure !== "offline" || outage !== "startTimeout") {
                health(failure)
            }
            return
        }
        // Отмена уже вернула пользователя на прежний экран. Подтверждение
        // очистки кода не должно заменять его причину отказа пустым ответом.
        if (command === "cancel") {
            return
        }
        if (command === "preview" || command === "pair") {
            preview = page.preview || ""
            pairingName = page.computer || ""
            directAddresses = page.direct || []
            relayAddress = page.relay || ""
            problem = failure
            if (command !== "pair" || failure) {
                return
            }
        }
        if (page.computers || command === "discover") {
            hiddenLocal = !!page.hiddenLocal
            computers = page.computers || []
        }
        waiting = !!page.waiting
        if (waiting) {
            delay.restart()
            return
        }
        if (failure) {
            if (command === "recover" && failure === "offline" && problem === "startTimeout") {
                return
            }
            problem = failure
            if (!current || target === current) {
                outage = failure
            }
            return
        }
        if (command === "discover") {
            target = page.target || 0
            if (target) {
                choose(target)
            } else {
                pairing = true
            }
            return
        }
        if (!page.port || !page.target) {
            problem = "invalid"
            return
        }

        const same = port === page.port
        target = page.target
        current = target
        port = page.port
        pairing = false
        problem = ""
        outage = ""
        activated(port)
        if (same) {
            restored()
        }
    }

    property Connections listener: Connections {
        target: machines.reader
        function onReceived(page) {
            machines.complete(page)
        }
    }

    property Timer delay: Timer {
        interval: 400
        onTriggered: machines.request("wait")
    }

    // Не повторяем коды и отказы доступа. При кратком обрыве соединения
    // восстанавливаем только ту машину, которую выбрал человек.
    property Timer monitor: Timer {
        interval: 5000
        running: !machines.removing && !machines.task && !machines.waiting && !machines.pairing
            && ((machines.current && ["", "offline", "startTimeout"].includes(machines.outage))
                || (!machines.current && ["offline", "startTimeout"].includes(machines.problem)))
        onTriggered: machines.request(machines.current ? "ping" : "recover")
    }
}
