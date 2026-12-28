import QtQuick
import "../../state"

// Запись принадлежит окну. Подтверждение сохраняется и при переходе
// в соседнюю вкладку, повторный клик не создаёт вторую попытку.
Operation {
    id: session
    required property var desk
    required property var agent
    readonly property var reader: desk.readers.routeWrite
    property var task: null
    property string preferred: ""
    property string profile: ""
    property var pending: null
    property var result: null
    property var receipts: new Map()
    property var uncertain: new Set()
    property var preference: null
    property var choices: new Map()
    property var inputs: new Map()
    property var draftReady: null
    signal navigate(string section, var target)
    signal received(var query, var reply)
    running: !!pending

    // Запоминаем только уточнение серверной подсказки для того же источника,
    // группы, профиля и опубликованной версии в пределах этого подключения.
    function scope(ref, options) {
        if (!ref?.groupId || !options?.catalogHash || !options.routeSuggestion?.route) {
            return ""
        }
        return JSON.stringify([ref.source, ref.generation, ref.groupId, options.profile,
            options.catalogHash, options.routeSuggestion.route])
    }

    function suggestion(ref, options) {
        const saved = choices.get(scope(ref, options))
        if (saved && options?.routes?.includes(saved)) {
            return saved
        }
        return options?.routeSuggestion?.route || options?.defaultRoute || ""
    }

    function remember(ref, options, choice) {
        const key = scope(ref, options)
        if (!key) {
            return
        }
        const next = new Map(choices)
        if (choice) {
            next.set(key, choice)
        } else {
            next.delete(key)
        }
        choices = next
    }

    // Доска передаёт адрес и показанную задачу, без готовой команды
    // запуска. Профиль, доступные маршруты и условия перечитываются в разделе.
    function preview(ref, options) {
        if (running) {
            return
        }
        task = ref
        profile = options?.profile || ""
        preferred = suggestion(ref, options)
        navigate("routes", null)
    }

    function leaveTask(ref = task) {
        task = null
        preferred = ""
        profile = ""
        if (ref) {
            navigate("board", ref)
        }
    }

    function pipeline(query, reply) {
        task = null
        preferred = ""
        profile = ""
        navigate("pipeline", {
            id: query.task.id,
            profile: query.profile,
            attempt: reply.attempt || ""
        })
    }

    // Нельзя повторно опубликовать каталог, если предыдущая операция
    // осталась без квитанции. Проверка результата выполняет только чтение.
    function submit(query, suggestion = null) {
        const receipt = receipts.get(query.profile)
        if (pending || !desk.connected || (query.kind === "publish" && receipt)
                || (query.kind === "receipt" && (!receipt || receipt.operation !== query.operation))
                || (query.kind === "launch" && blocked(query.task))) {
            return false
        }
        preference = suggestion
        pending = Object.assign({module: "routes"}, query)
        reader.fetch(pending)
        return true
    }

    function address(ref) {
        return JSON.stringify([ref?.source, ref?.id])
    }

    function blocked(ref) {
        return uncertain.has(address(ref))
    }

    // Квитанция относится ко всему каталогу конкретного проекта.
    // Два проекта не могут снять блокировку публикации друг друга.
    function publication(query, reply) {
        const next = new Map(receipts)
        if (reply.operation) {
            next.set(query.profile, Object.assign({}, query, {
                kind: "receipt",
                operation: reply.operation
            }))
        } else {
            next.delete(query.profile)
        }
        receipts = next
    }

    // Запоминаем выбор после подтверждённой постановки. Ошибка проверки
    // формы не меняет рекомендацию у следующих задач.
    function accept(reply) {
        const query = pending
        const saved = preference
        pending = null
        preference = null
        if (!query) {
            return
        }
        if (query.kind === "publish" || query.kind === "receipt") {
            publication(query, reply)
        }
        if (reply.error === "routeUnknownLaunch") {
            uncertain = new Set(uncertain).add(address(query.task))
        } else if (saved && !reply.error) {
            remember(query.task, saved.options, saved.choice)
        }
        result = {query, reply}
        received(query, reply)
    }

    // При смене подключения ничего из редактора не должно стать данными
    // или подтверждением на другой машине с такими же именами проектов.
    function clear() {
        task = null
        preferred = ""
        profile = ""
        pending = null
        result = null
        preference = null
        receipts = new Map()
        uncertain = new Set()
        choices = new Map()
        inputs = new Map()
        draftReady = null
        agent.clear()
    }

    property Connections listener: Connections {
        target: session.reader
        function onReceived(reply) {
            session.accept(reply)
        }
    }
    property Connections feedback: Connections {
        target: session.agent
        function onSent(profile, key) {
            session.inputs.delete(key)
        }
        function onFinished(profile, request) {
            session.draftReady = {profile, request}
        }
    }
}
