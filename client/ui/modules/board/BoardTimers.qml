import QtQuick

// Вне доски окну нужна только сводка. При открытой доске источником
// становится её полный снимок, в том числе скрытые фильтрами строки.
QtObject {
    id: state
    required property var reader
    required property var watcher
    required property var writer
    required property var board
    required property int port
    required property bool active

    property bool initialized: false
    property bool reading: false
    property bool checking: false
    property bool incomplete: false
    property var rows: []
    property var paused: null
    readonly property var single: !incomplete && rows.length === 1 ? rows[0] : null
    readonly property var task: paused || single
    readonly property bool writing: affectsTimers(writer.pending)
    readonly property bool pending: matches(writer.pending)
        && ["pause", "start"].includes(writer.pending.kind)
    readonly property bool writable: !!task && !writer.running && !checking && active
        && (!board || currentOwner())
    readonly property bool refreshing: !!task && active && !checking && !!board
        && board.feed.checking(task.driver) && board.feed.matches(board.feed.source(task.driver), task)
    signal openRequested(var address)

    function affectsTimers(query) {
        return !!query && ["pause", "start", "stop", "complete", "approve", "disapprove", "renew"]
            .includes(query.kind)
    }

    function matches(query) {
        return !!task && !!query && query.id === task.id && query.driver === task.driver
            && query.source === task.source && query.generation === task.generation
    }

    function currentOwner() {
        const owner = board.feed.source(task.driver)
        return board.feed.writable(owner) && board.feed.matches(owner, task)
    }

    // Не передаём в запись заголовок, имя доски или время. Полный адрес
    // сверяется в Go с контекстом трекера непосредственно перед командой.
    function toggle() {
        if (!writable) {
            return false
        }

        return writer.submit({
            module: "board",
            kind: paused ? "start" : "pause",
            driver: task.driver,
            source: task.source,
            generation: task.generation,
            id: task.id
        })
    }

    function forget() {
        undo.stop()
        paused = null
    }

    function cancel() {
        reader.reset()
        reading = false
    }

    // Каталог мог измениться между двумя событиями. Даже если номер тот же,
    // кнопку продолжения нельзя оставлять для прежнего подключения.
    function clear() {
        cancel()
        forget()
        checking = false
        incomplete = false
        rows = []
    }

    // После команды нужен новый снимок. Фоновый запрос, начатый до записи,
    // может вернуть предыдущее состояние даже после успешного ответа на POST.
    function read(background) {
        if (!active || board || writing || (reading && background)) {
            return
        }

        cancel()
        reading = true
        reader.fetch({module: "board", kind: "timers", background})
    }

    function accept(items, partial) {
        checking = false
        incomplete = partial
        rows = items
        if (partial || rows.length) {
            forget()
        }
    }

    // Досрочный ответ одной из веток ещё не означает, что таймер единственный.
    // Дожидаемся конца общей загрузки, не повторяя запрос через сводку.
    function fromBoard() {
        const feed = board.feed
        const view = board.view
        const items = view.timerRows.map(row => Object.assign(feed.address(row.driver, "", row.id), {
            name: row.driver.name,
            title: row.title,
            key: row.key,
            started: row.started,
            elapsed: row.elapsed
        }))

        if (paused && !feed.matches(feed.source(paused.driver), paused)) {
            forget()
        }
        accept(items, view.timersIncomplete)
    }

    // На паузе держим один адрес всего несколько секунд. Для неизвестного
    // результата запрашиваем состояние, повторная команда не отправляется.
    function finished(query, reply) {
        if (!affectsTimers(query)) {
            return
        }

        if (reply.error === "expired" || reply.error === "access") {
            clear()
        } else if (!reply.error && query.kind === "pause" && single && matches(query)) {
            paused = single
            rows = []
            undo.restart()
        } else {
            forget()
        }

        if (!board) {
            checking = !paused
            read(false)
        }
    }

    function watch() {
        if (active && port !== 0) {
            watcher.fetch({module: "board", kind: "watch"})
        }
    }

    // Одно ожидание общего SSE принадлежит окну. Открытая доска по сигналу
    // обновляет свои ветки сама. В остальных разделах достаточно сводки.
    function refresh(changed) {
        if (changed) {
            clear()
        }
        if (board) {
            if (changed || !board.feed.busy) {
                board.feed.refresh(true)
            }
        } else {
            read(true)
        }
        watch()
    }

    // Пока окно свёрнуто, останавливаем ожидание и чтение сводки. При
    // возвращении сначала перепроверяем оставшийся на экране снимок.
    function restart() {
        if (!initialized) {
            return
        }

        watcher.reset()
        retry.stop()
        cancel()
        checking = true
        if (active) {
            refresh(false)
        }
    }

    onActiveChanged: restart()
    onWritingChanged: {
        if (initialized && writing) {
            cancel()
            if (paused && matches(writer.pending)) {
                undo.stop()
            }
        }
    }
    onPortChanged: {
        if (initialized) {
            clear()
            restart()
        }
    }
    onBoardChanged: {
        if (initialized) {
            cancel()
            checking = true
            if (!board) {
                read(true)
            } else if (!board.feed.busy && board.feed.active && !board.feed.deferred) {
                fromBoard()
            }
        }
    }
    Component.onCompleted: {
        initialized = true
        restart()
    }

    property Connections snapshot: Connections {
        target: state.reader
        function onReceived(reply) {
            if (!state.reading || state.board) {
                return
            }
            state.reading = false
            if (reply.error) {
                state.clear()
                state.incomplete = reply.error !== "expired" && reply.error !== "access"
                return
            }
            state.accept(Array.from(reply.rows), !!reply.unavailable?.length)
        }
    }
    property Connections boardEvents: Connections {
        target: state.board?.feed || null
        function onSettled() {
            state.fromBoard()
        }
        function onInvalidated(id) {
            if (state.task?.driver === id || state.rows.some(row => row.driver === id)) {
                state.clear()
            }
        }
    }
    property Connections commands: Connections {
        target: state.writer
        function onFinished(query, reply) {
            state.finished(query, reply)
        }
    }
    property Connections events: Connections {
        target: state.watcher
        function onReceived(reply) {
            if (reply.error) {
                state.retry.restart()
                return
            }
            state.refresh(!!reply.changed)
        }
    }
    property Timer retry: Timer {
        interval: 30000
        onTriggered: state.refresh(false)
    }
    property Timer undo: Timer {
        interval: 6000
        onTriggered: state.forget()
    }
}
