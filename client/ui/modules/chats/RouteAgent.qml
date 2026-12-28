import QtQuick
import "../../state"

// Редактор использует штатный диалог проекта. Запись переживает уход
// со страницы, а смена компьютера очищает адресата и незавершённый ввод.
Operation {
    id: agent
    required property var desk
    required property var requests
    required property var imageViewer
    readonly property Component requestPanel: Component {
        ChatRequestPanel {
            objectName: "route-chat-request"
            requests: agent.requests
            chatId: agent.chat?.id || ""
            labels: agent.labels
            imageViewer: agent.imageViewer
            conversationVisible: agent.desk.visible && visible
        }
    }
    readonly property var reader: desk.readers.routeAgent
    readonly property var labels: desk.labels
    readonly property bool waiting: !!chat?.id && requests.waitingIds.has(chat.id)
    readonly property bool busy: !!action || !!turn
    readonly property bool ready: !busy && !!chat && !error && !occupied && form.valid
    readonly property var models: desk.catalog.choices.filter(entry => !chat?.modelRef?.provider
        || desk.catalog.modelByKey(entry.id)?.provider === chat.modelRef.provider)
    readonly property var modes: form.selectableModes.map(item => ({
        id: item.id,
        label: item.label || item.name || item.id
    }))
    property string profile: ""
    property var chat: null
    property string action: ""
    property string error: ""
    property string turn: ""
    property bool occupied: false
    property string answer: ""
    property string question: ""
    property var request: null
    property bool finishing: false
    signal sent(string profile, string key)
    signal finished(string profile, var request)
    signal openChat(var chat)
    running: ["routeOpen", "options", "send", "stop"].includes(action)
    property ChatForm form: ChatForm {
        catalog: agent.desk.catalog
        chat: agent.chat || {}
    }

    // Чтение можно отменить при смене проекта. Уже принятый сервером
    // ход остаётся в своём диалоге и обнаружится при следующем входе.
    function clear() {
        reader.reset()
        poll.stop()
        profile = ""
        chat = null
        answer = ""
        question = ""
        action = ""
        turn = ""
        error = ""
        request = null
        occupied = false
        finishing = false
    }

    // Только явное открытие редактора создаёт или восстанавливает чат.
    // При повторном входе в ходе подготовки сохраняем контроль за тем же ходом.
    // После сбоя опроса повтор относят к принятому запросу: его итог снова
    // сообщит редактору перечитать карту.
    function open(id) {
        if (!id || !desk.localMode || running || !desk.connected) {
            return
        }
        if (profile === id && (turn || busy)) {
            return
        }
        const saved = profile === id && error ? request : null
        clear()
        request = saved
        profile = id
        query("routeOpen")
    }

    function query(kind, fields = {}) {
        action = kind
        reader.fetch(Object.assign({
            module: "chats",
            kind,
            chatId: chat?.id || "",
            revision: chat?.revision || 0,
            routeProfile: profile
        }, fields))
    }

    // Параметры модели подтверждены той же формой, что у обычного чата.
    // Сменить провайдера со сбросом истории можно только в полной карточке.
    function ask(value) {
        if (!ready || value.profile !== profile || !value.text.trim() || !desk.connected) {
            return
        }
        request = Object.assign({acknowledged: false}, value)
        const options = form.options()
        if (desk.catalog.key(options.modelRef) !== desk.catalog.key(chat.modelRef)
                || options.effort !== chat.effort || options.speed !== chat.speed
                || options.mode !== chat.mode) {
            query("options", {options})
        } else {
            query("send", {text: value.text})
        }
    }

    // Принимаем последние реплики только из окна проверенного сервером чата.
    // Промежуточный текст с описанием операции не заменяет итоговый ответ.
    function history(reply) {
        chat = reply.chat
        const rows = Array.from(reply.rows || [])
        const last = rows.slice().reverse().find(row => !row.intermediate
            && ["error", "assistant", "user"].includes(row.role))
        const user = rows.slice().reverse().find(row => row.role === "user")
        question = user?.text || ""
        answer = last?.role === "user" ? "" : last?.text || ""
        if (chat.modelRef?.provider) {
            form.prepare("options", null, "")
        } else {
            form.prepare("new", null, desk.prefs.preferred || "", desk.prefs)
            form.section = "options"
        }
        if (finishing) {
            finishing = false
            const completed = request
            request = null
            if (!answer) {
                error = "routeAgentFailed"
            }
            if (completed) {
                finished(profile, completed)
            }
        } else {
            query("active")
        }
    }

    // При неопределённом результате отправки оставляем текст до сверки
    // с сервером. Принятый ход очищает своё поле только один раз.
    function acknowledge() {
        if (request && !request.acknowledged) {
            request.acknowledged = true
            sent(profile, request.key)
        }
    }

    // Не повторяем отправку при обрыве связи. Опрос идёт по уже
    // выпущенному turnId, даже если на сервере открылась новая сессия.
    function receive(reply) {
        const kind = action
        action = ""
        if (!kind) {
            return
        }
        if (reply.error) {
            error = turn ? "routeAgentUnknown" : reply.error
            // Ход уже принят сервером: запрос нужен после повтора, чтобы
            // завершение снова привело к чтению карты. Отказ самой отправки
            // оставляет текст в поле и связи не сохраняет.
            if (!turn) {
                request = null
            }
            turn = ""
            finishing = false
            return
        }
        switch (kind) {
        case "routeOpen":
        case "history":
            history(reply)
            break
        case "active":
            occupied = !!reply.live?.busy
            turn = reply.live?.turnId || ""
            break
        case "options":
            chat = reply.chat
            query("send", {text: request.text})
            break
        case "send":
            turn = reply.turnId
            occupied = true
            question = request.text
            answer = ""
            if (reply.state !== "checking") {
                acknowledge()
            }
            break
        case "poll":
        case "stop":
            if (reply.state === "done") {
                turn = ""
                occupied = false
                finishing = true
                acknowledge()
                query("history")
            }
            break
        }
        if (turn || (occupied && !action)) {
            poll.restart()
        }
    }

    property Timer poll: Timer {
        interval: 1150
        onTriggered: {
            if (agent.turn) {
                agent.query("poll", {turnId: agent.turn})
            } else if (agent.occupied) {
                agent.query("active")
            }
        }
    }
    property Connections listener: Connections {
        target: agent.reader
        function onReceived(reply) {
            agent.receive(reply)
        }
    }
}
