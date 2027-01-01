pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: pane
    objectName: "board-detail"
    required property var board
    required property var task
    readonly property var labels: board.labels
    readonly property var feed: board.feed
    readonly property var driver: task.driver
    readonly property var reader: feed.readers.boardDetail
    readonly property var extra: feed.readers.boardExtra
    readonly property string uid: task.uid
    readonly property var detail: snapshot?.task || null
    readonly property var caps: snapshot?.capabilities || driver.caps
    readonly property var comments: discussion ? Array.from(discussion.rows || []) : null
    readonly property var item: detail || task
    readonly property bool readonlyMode: !!driver.error || !driver.source || !!feed.error
    readonly property bool writable: !!detail && !loading && !failure && board.writable(task)
    readonly property bool refreshing: !!detail && !failure && feed.checking(driver.id, loading)
    readonly property bool refreshingComments: !!detail && !!discussion && !failure && !extraError
        && feed.checking(driver.id, loading || waiting)
    readonly property string stateKind: item.kind || task.kind
    readonly property bool review: stateKind === "my_review" && !!caps.review
    readonly property bool done: stateKind === "done"
    readonly property var studio: board.host.nav.desk.showcase
    readonly property bool canPresent: done && !!studio?.available && !readonlyMode
    readonly property bool complete: !done && !review && stateKind !== "await_acceptance" && !!caps.complete
    readonly property bool canTransition: review || complete || (done && !!caps.renew)
    readonly property var tabs: [
        {key: "overview", label: labels.boardOverview},
        {key: "comments", label: labels.boardDiscussion}
    ]
    property string tab: "overview"
    property var snapshot: null
    property var discussion: null
    property string failure: ""
    property string extraError: ""
    property bool loading: false
    property bool waiting: false
    property bool seenSent: false
    property bool ready: false
    property bool copied: false

    color: Skin.colors.side

    // Новая карточка отзывает ответы обеих очередей. При обновлении
    // того же снимка описание остаётся на экране до готовности замены.
    function changeTask() {
        reader.reset()
        extra.reset()
        loading = false
        waiting = false
        seenSent = false
        snapshot = null
        discussion = null
        failure = ""
        extraError = ""
        copied = false
        tab = "overview"
        reload()
    }

    // В режиме чтения оставляем ранее полученный текст в карточке.
    // После восстановления связи запрашиваем также открытую вкладку.
    function reload() {
        if (readonlyMode) {
            reader.reset()
            extra.reset()
            loading = false
            waiting = false
            return
        }
        loading = true
        const request = feed.address(driver, "detail", task.id)
        request.previousSnapshot = snapshot?.snapshotId || ""
        reader.fetch(request)
        if (tab !== "overview") {
            loadTab(tab)
        }
    }

    // Смена вкладки отменяет прежнее чтение комментариев.
    // Ранее прочитанная вкладка остаётся доступной при потере связи.
    function loadTab(key) {
        tab = key
        extra.reset()
        waiting = key !== "overview" && !readonlyMode
        if (waiting) {
            const request = feed.address(driver, key, task.id)
            request.previousSnapshot = discussion?.snapshotId || ""
            extra.fetch(request)
        }
    }

    // Черновик комментария остаётся на месте до подтверждения записи.
    // Отметка чтения относится только к текущей карточке.
    function finished(query, reply) {
        if (reply.error) {
            return
        }
        if (reply.personal?.seen?.ids[task.id]) {
            seenSent = true
        }
        if (query.kind === "comment") {
            extraPane.item?.clearComment()
        }
    }

    function copyTitle() {
        reader.copy(driver.name + " " + task.ref + " · " + item.title)
        copied = true
        revert.restart()
    }

    // Снимок карточки ограничен тем, что человек увидит в форме. Серверное поле
    // taskId адресует основную доску, поэтому номера других источников не подставляем.
    function present() {
        if (!canPresent || !writable || !studio.writable || studio.failed) {
            return
        }
        const primary = feed.primary === driver.id && /^[0-9]{1,12}$/.test(item.id)
        board.host.events.presentTask({
            taskId: primary ? item.id : "",
            label: driver.name + " · " + task.ref,
            project: item.project || task.project,
            title: item.title,
            description: item.description || ""
        })
    }

    Component.onCompleted: {
        ready = true
        changeTask()
    }
    onUidChanged: {
        if (ready) {
            changeTask()
        }
    }
    onReadonlyModeChanged: {
        if (ready && readonlyMode) {
            reload()
        }
    }
    Connections {
        target: pane.reader
        function onReceived(reply) {
            if (!pane.loading || pane.readonlyMode) {
                return
            }
            const valid = reply.unchanged ? !!pane.detail : reply.task?.id === pane.task.id
            if (valid && !reply.error && !reply.unchanged) {
                pane.snapshot = reply
            }
            // Снимаем предупреждение только после подтверждения данных.
            // Иначе во время каждого повтора успевают появиться прежние команды.
            pane.failure = reply.error || (valid ? "" : "invalid")
            pane.loading = false
            if (!pane.failure && pane.task.fresh && !pane.seenSent) {
                pane.seenSent = pane.board.act(pane.task, "seen")
            }
        }
    }
    Connections {
        target: pane.extra
        function onReceived(reply) {
            if (!pane.waiting || pane.readonlyMode) {
                return
            }
            pane.waiting = false
            pane.extraError = reply.error || ""
            if (pane.tab === "comments" && !reply.unchanged && pane.extraError !== "offline") {
                pane.discussion = pane.extraError ? null : reply
            }
        }
    }
    Timer {
        id: revert
        interval: Skin.motion.copied
        onTriggered: pane.copied = false
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: pane.board.detailOnly ? Skin.space.sm : Skin.space.xl
            Layout.rightMargin: Skin.space.md
            Layout.topMargin: Skin.space.row
            spacing: Skin.space.micro
            DeskButton {
                objectName: "board-back"
                visible: pane.board.detailOnly
                symbol: "back"
                flatStyle: true
                description: pane.labels.boardBack
                onClicked: pane.board.goBack()
            }
            TaskIdentity {
                feed: pane.feed
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                task: pane.task
            }
            TaskStar {
                objectName: "board-detail-star"
                board: pane.board
                task: pane.task
            }
            DeskButton {
                objectName: "board-copy"
                symbol: pane.copied ? "check" : "copy"
                flatStyle: true
                description: pane.copied ? pane.labels.copied : pane.labels.boardCopy
                onClicked: pane.copyTitle()
            }
            DeskButton {
                objectName: "board-detail-close"
                visible: !pane.board.detailOnly
                symbol: "close"
                flatStyle: true
                description: pane.labels.close
                onClicked: pane.board.goBack()
            }
        }
        Caption {
            objectName: "board-detail-title"
            Layout.fillWidth: true
            Layout.margins: Skin.space.xl
            Layout.topMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.lg
            text: pane.item.title
            font.pixelSize: Skin.text.title
            font.weight: Skin.text.strong
            wrapMode: Text.Wrap
            maximumLineCount: 3
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.xs
            Repeater {
                model: pane.tabs
                delegate: DeskButton {
                    required property var modelData
                    objectName: "board-tab-" + modelData.key
                    visible: modelData.key !== "comments" || !!pane.caps.comments
                    Layout.minimumWidth: 0
                    text: modelData.label + (modelData.key === "comments" && pane.comments?.length
                        ? "  " + pane.comments.length : "")
                    enabled: !pane.readonlyMode || modelData.key === "overview"
                        || !!pane[modelData.key]
                    font.pixelSize: Skin.text.caption
                    selected: pane.tab === modelData.key
                    tabStyle: true
                    flatStyle: true
                    onClicked: pane.loadTab(modelData.key)
                }
            }
            Item { Layout.fillWidth: true }
        }
        Separator { Layout.fillWidth: true }
        TaskOverview {
            visible: pane.tab === "overview"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            pane: pane
        }
        Loader {
            id: extraPane
            active: pane.tab !== "overview"
            visible: active
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            sourceComponent: TaskExtra { detail: pane }
        }
        Separator { Layout.fillWidth: true }
        // Во время сбоя занимаем место заблокированных команд внизу.
        // Начало описания остаётся на месте и после восстановления связи.
        RowLayout {
            id: warning
            visible: pane.readonlyMode || !!pane.failure
            Layout.fillWidth: true
            Layout.margins: Skin.space.lg
            spacing: Skin.space.sm
            Glyph {
                name: "info"
                size: Skin.sizes.iconDetail
                ink: Skin.colors.pending
            }
            Caption {
                objectName: "board-detail-error"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: pane.failure ? pane.board.message(pane.failure) : !pane.driver.source
                    ? pane.labels.boardReadOnly : pane.labels.boardLocked + "\n"
                        + pane.board.view.sourceHint(pane.feed.source(pane.driver.id) || pane.driver)
                font.pixelSize: Skin.text.caption
                color: Skin.colors.pending
                wrapMode: Text.Wrap
                maximumLineCount: 2
            }
            DeskButton {
                objectName: "board-detail-retry"
                enabled: !pane.loading && !pane.feed.reading && !pane.feed.source(pane.driver.id)?.loading
                symbol: "refresh"
                description: pane.labels.retry
                flatStyle: true
                onClicked: pane.feed.retry(pane.driver.id)
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Skin.space.lg
            spacing: Skin.space.sm
            visible: !warning.visible && (pane.driver.hasShelf || pane.canTransition || pane.canPresent)
            DeskButton {
                objectName: "board-shelf"
                visible: pane.driver.hasShelf
                enabled: pane.writable
                refreshing: pane.refreshing
                symbol: "shelf"
                flatStyle: false
                selected: pane.task.shelved
                description: pane.task.shelved ? pane.labels.boardUnshelf : pane.labels.boardShelf
                text: pane.review || pane.width < Skin.limits.narrowBar
                    || (pane.canPresent && pane.width < Skin.limits.phone) ? "" : description
                onClicked: pane.board.act(pane.task, "shelf", {
                    title: pane.item.title,
                    value: !pane.task.shelved
                })
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "board-disapprove"
                visible: pane.review
                enabled: pane.writable
                refreshing: pane.refreshing
                Layout.minimumWidth: 0
                text: pane.labels.boardDisapprove
                onClicked: pane.board.ask(pane.task, "disapprove", text)
            }
            DeskButton {
                objectName: "board-transition"
                visible: pane.canTransition
                enabled: pane.writable
                refreshing: pane.refreshing
                primary: !pane.canPresent
                symbol: pane.done ? "refresh" : "check"
                text: pane.canPresent && pane.width < Skin.limits.form ? "" : actionLabel
                description: actionLabel
                readonly property string actionLabel: pane.review ? pane.labels.boardApprove
                    : pane.done ? pane.labels.boardRenew : pane.labels.boardComplete
                readonly property string actionName: pane.review ? "approve"
                    : pane.done ? "renew" : "complete"
                onClicked: pane.board.ask(pane.task, actionName, actionLabel)
            }
            DeskButton {
                objectName: "board-present"
                visible: pane.canPresent
                readonly property bool available: !!pane.studio?.writable && !pane.studio.failed
                enabled: pane.writable && available
                refreshing: pane.refreshing && available
                Layout.minimumWidth: 0
                primary: true
                symbol: "showcase"
                text: pane.labels.filmFromTask
                onClicked: pane.present()
            }
        }
    }
}
