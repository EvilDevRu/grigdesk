import QtQuick

QtObject {
    id: feed

    required property var host
    readonly property var desk: host.nav.desk
    readonly property var readers: desk.readers
    readonly property var writer: desk.pipelineWriter
    readonly property string writing: owns(writer.pending) ? writer.pending.kind : ""
    readonly property bool removing: writing === "down"
    readonly property bool stopping: writing === "stop" || !writer.running && online
        && !queue.error && !graph.error && (stopSent || owner?.manual === "stopping")
    readonly property bool online: desk.connected
    readonly property var rows: queue.reply?.rows || []
    readonly property var card: graph.reply?.card || null
    readonly property var current: card?.nodes.find(item => item.id === card.current) || null
    readonly property var node: card?.nodes.find(item => item.id === chosen) || current
    readonly property var agents: card?.nodes.filter(item => item.kind === "agent") || []
    readonly property bool following: !chosen || chosen === current?.id
    readonly property var doc: document.reply
    readonly property var diff: changes.display?.changes
    readonly property var journal: activity.display?.journal
    readonly property var discussion: conversation.reply?.discussion
    readonly property bool arbiter: card?.command === "arbiter"
    readonly property bool gate: card?.command === "gate"
    readonly property bool consistent: active && online && !writer.running
        && !queue.error && !graph.error
        && !!card && !card.blocked && !card.readOnly && !card.preparing
        && !!owner && !owner.readOnly && !owner.preparing
        && owner.manual !== "stopping" && owner.live === card.live
    readonly property bool verified: consistent && !rechecking
    readonly property bool ready: verified && !owner.arbitrating
    readonly property bool canChange: consistent && !owner.arbitrating
        && !!card.command && !card.terminal && !owner.terminal
    readonly property bool writable: canChange && !rechecking
    readonly property bool canStopArbiter: verified && !card.terminal && !owner.terminal
        && arbiter && following && !history && tab === "arbiter" && !conversation.error
        && discussion?.state === "analyzing" && !!discussion.id && !!discussion.readingId
        && !discussion.readOnly
    readonly property var closure: owner && !owner.readOnly && !card?.readOnly ? card?.closure : null
    readonly property bool canClose: ready && !!closure && !!revision && !history && !card.live
        && (owner.terminal ? owner.state === card.terminal : !card.terminal)
        && !["analyzing", "applying"].includes(discussion?.state)
    readonly property bool canStop: writable && !history && !!current && card.live && card.command === "stop"
    readonly property bool canStopFirst: canStop && !!closure
    readonly property bool reviewActive: ["analyzing", "applying"].includes(discussion?.state)
    // Завершение разбора не обязано менять курсор. На вкладке результата
    // дочитываем начатую операцию, даже если в очереди она уже завершена.
    readonly property bool reviewOnResult: tab === "result" && arbiter && following && !history
        && (reviewActive || !!owner?.arbitrating)
    readonly property bool analyzing: !history && reviewActive && (tab === "arbiter" || reviewOnResult)
    readonly property string tab: selectedTab || (arbiter && following ? "arbiter" : "result")
    readonly property bool pending: !following
        && ["pending", "idle", "skip", "skipped"].includes(node?.status)
    readonly property string docName: pending ? "" : node?.document || ""
    readonly property string docKey: JSON.stringify([node?.id, node?.key, docName])
    readonly property bool needsChanges: tab === "changes" || tab === "result" && node?.id === "gate_accept"
    readonly property string revision: card?.revision || ""
    readonly property var available: {
        const names = ["result"]
        if (arbiter || history) {
            names.push("arbiter")
        }
        names.push("changes", "journal")
        if (agents.length) {
            names.push("runners")
        }
        return names
    }

    property bool active: false
    property bool deferred: false
    property bool rechecking: false
    property bool stopSent: false
    property string savedRunner: ""
    property bool manual: false
    property var owner: null
    property string chosen: ""
    property string selectedTab: ""
    property string history: ""
    property string proposalId: ""
    property string loadedDoc: ""
    signal listed()
    signal written(var query, var result)

    // Смена задачи, попытки или подключения отменяет весь набор чтений.
    // Результат решения обрабатывает один долгоживущий PipelineWriter.
    function select(row) {
        savedRunner = ""
        stopSent = false
        rechecking = false
        editor.reset()
        owner = row
        graph.reset()
        clearExtras()
        chosen = ""
        selectedTab = ""
        if (active && row) {
            if (online) {
                graph.load(address("card"))
            } else {
                graph.error = "offline"
            }
        } else {
            complete()
        }
    }

    // При новой ревизии той же попытки оставляем только видимый текст.
    // Подтверждение, обсуждение и выбор предложения принадлежат одному визиту.
    function clearExtras(keep = false) {
        document.reset(keep && tab === "result" && !!docName && docKey === loadedDoc)
        changes.reset(keep && needsChanges)
        activity.reset(keep && (tab === "journal" || tab === "result" && card.live && following))
        conversation.reset()
        history = ""
        proposalId = ""
    }

    function address(kind) {
        return {
            module: "pipeline",
            kind,
            task: owner.id,
            profile: owner.profile,
            attempt: owner.attempt,
            revision
        }
    }

    function owns(request) {
        return !!owner && request?.task === owner.id && request.profile === owner.profile
            && request.attempt === owner.attempt
    }

    // На каждом канале одновременно выполняется максимум одно чтение.
    // Частые события объединяются в одно отложенное обновление.
    function refresh(explicit = false) {
        if (!active || !online) {
            return
        }
        manual = manual || explicit
        if (queue.busy || graph.busy || writer.running) {
            deferred = true
            return
        }
        deferred = false
        queue.load({
            module: "pipeline",
            kind: "list"
        }, true)
    }

    // Данные строки обновляются, даже когда выбор сохранился.
    // Для скрытой на телефоне карточки достаточно обновления очереди.
    function loadCard(row) {
        owner = row
        if (row && !graph.busy) {
            graph.load(address("card"), true)
        } else if (!row) {
            complete()
        }
    }

    function complete() {
        if (deferred && active) {
            Qt.callLater(feed.refresh)
        }
    }

    // При быстром изменении головы граф и материалы обновляются вместе.
    // Самостоятельно выбранный прошлый этап оставляем на экране.
    function received(previous) {
        rechecking = false
        stopSent = false
        savedRunner = ""
        if (!card || !owner) {
            clearExtras()
            complete()
            return
        }
        if (revision !== previous) {
            if (chosen && !card.nodes.some(item => item.id === chosen)) {
                chosen = ""
            }
            if (history) {
                selectedTab = ""
            }
            clearExtras(!!previous && !!revision && !card.readOnly && !card.blocked)
        }
        if (!available.includes(selectedTab)) {
            selectedTab = ""
        }
        loadExtras(manual)
        manual = false
        complete()
    }

    // Документ привязан к узлу, изменения — ко всей рабочей копии.
    // На приёмке список файлов виден сразу, в остальных случаях по запросу.
    function loadExtras(force = false) {
        if (!active || !online || !owner || !card || rechecking || graph.error) {
            return
        }
        if (docName && tab === "result") {
            if (force || !document.reply || document.error || card.live) {
                const request = address("document")
                request.document = docName
                loadedDoc = docKey
                document.load(request, true)
            }
        }
        if (needsChanges) {
            if (force || !changes.reply || changes.error || card.live) {
                changes.load(address("changes"), true)
            }
        }
        if (tab === "journal" && (force || !activity.reply || card.live || activity.error)
                || card.live && tab === "result" && following) {
            activity.load(address("journal"), true)
        }
        if (reviewOnResult || tab === "arbiter" && (!history || force || !discussion || conversation.error)) {
            loadDiscussion()
        }
        if (tab === "runners") {
            editor.load(force)
        }
    }

    // Повторное чтение истории сохраняет её адрес, текущий же
    // диалог всегда заново определяется по активной остановке.
    function loadDiscussion() {
        if (active && online && owner && card && !rechecking && (history || arbiter)) {
            const request = address("discussion")
            request.conversation = history
            conversation.load(request, true)
        }
    }

    // Переход на активный узел возобновляет слежение за курсором.
    // Если материал другой, отзыв старого запроса предшествует загрузке.
    function choose(id, settings = tab === "runners") {
        const old = docKey
        const keepEditor = settings && agents.some(item => item.id === id)
        chosen = !keepEditor && current?.id === id ? "" : id
        selectedTab = keepEditor ? "runners" : ""
        if (old !== docKey) {
            document.reset()
        }
        if (history) {
            history = ""
            conversation.reset()
        }
        loadExtras()
    }

    function openHistory(id) {
        conversation.reset()
        history = id
        show("arbiter")
    }

    // Выход из исторического обсуждения снимает его адрес.
    // Следующее открытие арбитра относится уже к текущей остановке.
    function show(name) {
        if (name !== "arbiter" && history) {
            conversation.reset()
            history = ""
        }
        // Пока открыты настройки, смена текущего этапа по SSE не должна
        // переносить редактирование на следующего исполнителя.
        if (name === "runners" && node?.kind === "agent") {
            chosen = node.id
        } else if (chosen === current?.id) {
            chosen = ""
        }
        selectedTab = name
        loadExtras()
    }

    // После подтверждённого next редактор получил новую ревизию и каталог.
    // Только следующая правка того же узла может идти параллельно сверке графа.
    function afterWrite(query, result) {
        if (!active) {
            return
        }
        const settings = query.kind === "runnerSave"
        const accepted = settings && editor.acceptWrite(query, result)
        if (!accepted || tab !== "runners") {
            written(query, result)
        }
        if (owns(query)) {
            // Между ответом на остановку и свежим графом панель сохраняет
            // состояние отправленной команды, даже если сеть медленная.
            stopSent = query.kind === "stop" && !result.error && result.notice === "pipeStopping"
            savedRunner = accepted && query.change.mode === "next" && query.revision === revision
                && !result.error && result.notice === "pipeRunnerSaved" && result.settings?.models?.length
                ? result.settings.nextId || "" : ""
            rechecking = true
            queue.cancel()
            graph.cancel()
            if (!settings) {
                for (const extra of [document, changes, activity, conversation]) {
                    extra.reset()
                }
            }
        }
        refresh(!settings)
    }

    // При обрыве связи сохраняем карточку и введённый текст, снимаем
    // права на запись до свежего списка и графа. Записью владеет окно.
    function reconnect() {
        if (!active) {
            return
        }
        if (!online) {
            savedRunner = ""
            rechecking = !!owner
            editor.cancel()
            for (const channel of [queue, graph, document, changes, activity, conversation]) {
                channel.cancel()
            }
            queue.error = "offline"
            return
        }

        refresh(true)
    }

    onOnlineChanged: reconnect()

    function start() {
        active = true
        reconnect()
    }

    // Чтения и таймеры живут только до выхода из раздела.
    // Уведомление о завершении уже отправленной команды получит окно.
    function stop() {
        active = false
        deferred = false
        manual = false
        queue.reset()
        select(null)
    }

    property RunRead queue: RunRead {
        reader: feed.host.reader
        onFinished: {
            feed.listed()
            if (error) {
                feed.complete()
            }
        }
    }
    property RunRead graph: RunRead {
        reader: feed.readers.pipeCard
        onFinished: (request, result) => feed.received(request.revision)
    }
    property RunRead document: RunRead { reader: feed.readers.pipeDoc }
    property RunRead changes: RunRead { reader: feed.readers.pipeDiff }
    property RunRead activity: RunRead { reader: feed.readers.pipeLog }
    property RunRead conversation: RunRead { reader: feed.readers.pipeDiscussion }
    property RunnerEditor editor: RunnerEditor { feed: feed }

    property Connections actions: Connections {
        target: feed.writer
        function onFinished(query, result) {
            feed.afterWrite(query, result)
        }
    }
    property Timer live: Timer {
        interval: 3500
        repeat: true
        running: feed.active && feed.online && feed.desk.localMode && !!feed.card && !feed.writer.running
            && !feed.rechecking && !feed.graph.error && !feed.queue.error
            && (feed.analyzing || feed.card.live
                && (feed.tab === "journal" || feed.tab === "result" && feed.following))
        onTriggered: {
            if (feed.analyzing) {
                feed.loadDiscussion()
            } else {
                feed.activity.load(feed.address("journal"), true)
            }
        }
    }
}
