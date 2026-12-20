pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: log
    required property var pane
    required property var row
    readonly property var labels: pane.labels
    readonly property var job: row.job
    readonly property var reader: pane.host.reader
    readonly property string identity: job ? row.key + "/" + job.action + "/" + job.startedAt : ""
    readonly property bool compact: width < Skin.limits.sandboxDetails
    readonly property bool active: !!identity && expanded && pane.mounted && visible
    readonly property double elapsed: job ? (row.running ? pane.view.now : Date.parse(job.finishedAt))
        - Date.parse(job.startedAt) : NaN
    readonly property string summary: !job ? "" : pane.view.operation(job) + " · "
        + (row.running ? labels.sandboxWorking : row.failed && job.state === "failed"
            ? labels.sandboxFailed : labels.sandboxDone)
        + (elapsed >= 0 ? " · " + pane.view.duration(elapsed) : "")
    property bool expanded: !compact || row.running || row.history || job?.state === "failed"
    property bool tall: false
    property bool fetching: false
    property bool readingActiveJob: false
    property bool ready: false
    property var result: null
    property string failure: ""
    property double checked: 0

    visible: !!job && !row.ambiguous
    spacing: Skin.space.md

    /**
     * При смене задания отзываем прежнее чтение даже для того же номера.
     * Путь журнала и идентификатор процесса клиенту не нужны.
     */
    function reset() {
        reader.reset()
        result = null
        failure = ""
        fetching = false
        checked = 0
        tall = false
        expanded = Qt.binding(() => !log.compact || log.row.running || log.row.history
            || log.job?.state === "failed")
        Qt.callLater(load)
    }

    /**
     * В раскрытой секции обновляем хвост вместе с прогрессом и ещё раз
     * по завершении. Закрытая секция не читает вывод работающего процесса.
     */
    function load(force = false) {
        if (!active || fetching || pane.session.failure || (checked && !force)) {
            return
        }
        checked = Date.now()
        readingActiveJob = row.running
        fetching = true
        reader.fetch({
            module: "sandboxes",
            kind: "log",
            task: row.task,
            action: job.action
        })
    }

    Component.onCompleted: {
        ready = true
        reset()
    }
    onIdentityChanged: {
        if (ready) {
            reset()
        }
    }
    onActiveChanged: {
        if (ready && active) {
            Qt.callLater(load)
        } else if (ready && fetching) {
            reader.reset()
            fetching = false
            checked = 0
        }
    }
    Connections {
        target: log.pane.session
        function onRefreshed() {
            if (log.result?.state === "running" && !log.row.running) {
                log.load(true)
            } else if (log.row.running && Date.now() - log.checked >= 2000) {
                log.load(true)
            }
        }
    }
    Connections {
        target: log.reader
        /**
         * Ответ может прийти уже после завершения задания. Тогда запрашиваем
         * финальные строки ещё раз, пока секция журнала остаётся открытой.
         */
        function onReceived(reply) {
            if (!log.fetching || !log.active) {
                return
            }
            log.fetching = false
            log.failure = reply.error || ""
            log.result = reply.log || null
            if (log.readingActiveJob && !log.row.running && log.result?.state === "running") {
                log.load(true)
            }
        }
    }

    GridLayout {
        Layout.fillWidth: true
        columns: log.compact ? 2 : 3
        columnSpacing: Skin.space.sm
        rowSpacing: 0
        Disclosure {
            objectName: "sandbox-log"
            text: log.labels.sandboxLog
            expanded: log.expanded
            onClicked: log.expanded = !log.expanded
        }
        Caption {
            Layout.columnSpan: log.compact ? 2 : 1
            Layout.row: log.compact ? 1 : 0
            Layout.column: log.compact ? 0 : 1
            Layout.maximumWidth: log.compact ? log.width : log.width * 0.52
            text: log.summary
            font.pixelSize: Skin.text.caption
            color: log.row.running ? Skin.colors.accent
                : log.job?.state === "failed" ? Skin.colors.warn : Skin.colors.ok
        }
        RowLayout {
            Layout.row: 0
            Layout.column: log.compact ? 1 : 2
            visible: log.expanded
            spacing: 0
            DeskButton {
                objectName: "sandbox-log-refresh"
                flatStyle: true
                description: log.labels.reload
                enabled: !log.fetching && !log.pane.session.failure
                symbol: "refresh"
                onClicked: log.load(true)
            }
            CopyValue {
                objectName: "sandbox-log-copy"
                pane: log.pane
                value: log.result?.text || ""
            }
            DeskButton {
                objectName: "sandbox-log-expand"
                flatStyle: true
                description: log.tall ? log.labels.sandboxCollapse : log.labels.sandboxExpand
                symbol: log.tall ? "restore" : "maximize"
                onClicked: log.tall = !log.tall
            }
        }
    }
    Caption {
        Layout.fillWidth: true
        visible: log.expanded && !!log.result?.truncated
        text: log.labels.sandboxTruncated
        color: Skin.colors.pending
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        font.pixelSize: Skin.text.caption
    }
    Rectangle {
        Layout.fillWidth: true
        Layout.preferredHeight: log.tall ? Math.max(Skin.sizes.sandboxLog, log.pane.height * 0.62)
            : Math.min(Skin.sizes.sandboxLog,
                Math.max(Skin.sizes.row, output.contentHeight + Skin.space.gutter))
        visible: log.expanded
        color: Skin.colors.rail
        radius: Skin.radius.card
        border.color: Skin.colors.line
        border.width: Skin.sizes.border

        Flickable {
            id: scroll
            anchors.fill: parent
            anchors.margins: Skin.space.md
            contentWidth: width
            contentHeight: output.height
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            ScrollBar.vertical: ScrollBar {}
            TextEdit {
                id: output
                objectName: "sandbox-log-output"
                x: Skin.space.xs
                width: parent.width - Skin.space.md
                readOnly: true
                selectByMouse: true
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                font.family: Skin.text.mono
                font.pixelSize: Skin.text.caption
                color: log.failure ? Skin.colors.warn : Skin.colors.soft
                selectionColor: Skin.colors.accent
                selectedTextColor: Skin.colors.accentInk
                text: log.failure ? log.labels[log.failure] || log.labels.sandboxLogMissing
                    : log.result?.text || (log.fetching ? log.labels.loading : log.labels.sandboxEmptyLog)
                function follow() {
                    if (log.active && !scroll.moving && !selectedText) {
                        scroll.contentY = Math.max(0, scroll.contentHeight - scroll.height)
                    }
                }
                onTextChanged: Qt.callLater(follow)
            }
        }
    }
}
