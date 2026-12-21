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
    readonly property var caps: detailCaps || driver.caps
    readonly property var item: detail || task
    readonly property bool readonlyMode: !!driver.error || !driver.source || !!feed.error
    readonly property bool writable: !!detail && !loading && !failure && board.writable(task)
    readonly property string stateKind: item.kind || task.kind
    readonly property bool review: stateKind === "my_review" && caps.review
    readonly property bool done: stateKind === "done"
    readonly property var studio: board.host.nav.desk.showcase
    readonly property bool canPresent: done && !!studio?.available && !readonlyMode
    readonly property bool complete: !done && !review && stateKind !== "await_acceptance" && caps.complete
    readonly property var tabs: [
        {key: "overview", label: labels.boardOverview},
        {key: "comments", label: labels.boardDiscussion},
        {key: "analysis", label: labels.boardAssessment}
    ].filter(option => option.key !== "comments" || caps.comments)
    property string tab: "overview"
    property var detail: null
    property var detailCaps: null
    property var comments: null
    property var analysis: null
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
        detail = null
        detailCaps = null
        comments = null
        analysis = null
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
        failure = ""
        reader.fetch(feed.address(driver, "detail", task.id))
        if (tab !== "overview") {
            loadTab(tab)
        }
    }

    // Сброс очереди защищает оценку от запоздавшего ответа обсуждения.
    // Ранее прочитанная вкладка остаётся доступной при потере связи.
    function loadTab(key) {
        tab = key
        extra.reset()
        waiting = key !== "overview" && !readonlyMode
        extraError = ""
        if (waiting) {
            extra.fetch(feed.address(driver, key, task.id))
        }
    }

    // Комментарий очищаем только после подтверждения. Новая оценка
    // загружается независимо от описания и статуса открытой задачи.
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
        if (query.kind === "analyze" && tab === "analysis") {
            loadTab("analysis")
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
            pane.loading = false
            pane.failure = reply.error || ""
            if (reply.task?.id === pane.task.id) {
                pane.detail = reply.task
                pane.detailCaps = reply.capabilities
                if (pane.task.fresh && !pane.seenSent) {
                    pane.seenSent = pane.board.act(pane.task, "seen")
                }
            } else if (!pane.failure) {
                pane.failure = "invalid"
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
            if (pane.tab === "comments") {
                pane.comments = Array.from(reply.rows || [])
            } else if (pane.tab === "analysis") {
                pane.analysis = reply.analysis || null
            }
        }
    }
    Timer {
        id: revert
        interval: Skin.motion.copied
        onTriggered: pane.copied = false
    }
    Timer {
        running: pane.tab === "analysis" && !pane.waiting && !pane.readonlyMode && !pane.extraError
            && ["queued", "running"].includes(pane.analysis?.state)
        interval: 4000
        onTriggered: pane.loadTab("analysis")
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
        RowLayout {
            visible: pane.readonlyMode || !!pane.failure
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.xl
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.sm
            Glyph {
                name: "info"
                size: Skin.sizes.iconDetail
                ink: Skin.colors.pending
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: pane.failure ? pane.board.message(pane.failure) : !pane.driver.source
                    ? pane.labels.boardReadOnly : pane.driver.name + " · " + pane.labels.boardLocked
                font.pixelSize: Skin.text.caption
                color: Skin.colors.pending
                wrapMode: Text.Wrap
                maximumLineCount: 2
            }
            DeskButton {
                symbol: "refresh"
                description: pane.labels.retry
                flatStyle: true
                onClicked: pane.feed.retry(pane.driver.id)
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
                    Layout.minimumWidth: 0
                    text: modelData.label + (modelData.key === "comments" && pane.comments?.length
                        ? "  " + pane.comments.length : "")
                    enabled: !pane.readonlyMode || modelData.key === "overview"
                        || !!pane[modelData.key]
                    symbol: modelData.key === "analysis" && pane.width > Skin.limits.narrowBar ? "spark" : ""
                    iconSize: Skin.sizes.iconSmall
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
        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Skin.space.lg
            spacing: Skin.space.sm
            visible: pane.readonlyMode || pane.driver.hasShelf || pane.review || pane.complete
                || (pane.done && pane.caps.renew) || pane.canPresent
            Caption {
                visible: pane.readonlyMode
                Layout.fillWidth: true
                text: pane.board.view.sourceHint(pane.driver)
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            DeskButton {
                objectName: "board-shelf"
                visible: !pane.readonlyMode && pane.driver.hasShelf
                enabled: pane.writable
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
                visible: !pane.readonlyMode && pane.review
                enabled: pane.writable
                Layout.minimumWidth: 0
                text: pane.labels.boardDisapprove
                onClicked: pane.board.ask(pane.task, "disapprove", text)
            }
            DeskButton {
                objectName: "board-transition"
                visible: !pane.readonlyMode
                    && (pane.review || pane.complete || (pane.done && pane.caps.renew))
                enabled: pane.writable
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
                enabled: pane.writable && !!pane.studio?.writable && !pane.studio.failed
                Layout.minimumWidth: 0
                primary: true
                symbol: "showcase"
                text: pane.labels.filmFromTask
                onClicked: pane.present()
            }
        }
    }
}
