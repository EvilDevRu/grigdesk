pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../theme"

Sheet {
    id: pane
    required property var reader
    required property var labels
    property string phase: ""
    property string failure: ""
    property var rows: []
    readonly property bool asking: phase === "confirm"
    readonly property bool failed: phase === "failed"
    readonly property bool busy: !!phase && !asking && !failed
    readonly property bool queued: rows.some(item => item.kind === "queued")
    readonly property bool pipelines: rows.some(item => item.kind === "pipeline")
    readonly property bool chats: rows.some(item => ["chat", "background"].includes(item.kind))
    readonly property string stage: phase === "inspect" ? labels.exitInspect
        : phase === "stop" ? (pipelines ? labels.exitPipelines : labels.exitInspect)
        : labels.exitServer

    signal accepted()

    targetWidth: 584
    targetHeight: body.implicitHeight + 2 * padding
    closePolicy: asking || failed ? Popup.CloseOnEscape : Popup.NoAutoClose

    // Запрос идёт отдельно от подключений и фонового опроса. Повторный
    // системный крестик не подтверждает вопрос и не запускает второй Stop.
    function begin() {
        if (phase) {
            return
        }
        rows = []
        failure = ""
        request("inspect")
    }

    function request(kind) {
        phase = kind
        reader.fetch({module: "desktopExit", kind: kind})
    }

    function cancel() {
        if (asking || failed) {
            close()
        }
    }

    onClosed: phase = ""

    Connections {
        target: pane.reader

        // Дожидаемся ответа о завершении процесса. После сбоя даём
        // повторить проверку или явно выйти без подтверждения результата.
        function onReceived(page) {
            if (page.phase === "done") {
                pane.accepted()
                return
            }
            if (page.phase === "drain") {
                const stopped = pane.rows.filter(row => row.kind === "pipeline")
                pane.rows = (page.rows || []).concat(stopped)
                pane.request("drain")
                return
            }
            pane.rows = page.rows || []
            pane.failure = pane.labels[page.error] || pane.labels.exitInspectFailed
            pane.phase = page.phase === "confirm" ? "confirm" : "failed"
            pane.open()
        }
    }

    Timer {
        interval: 350
        running: pane.busy && !pane.visible
        onTriggered: pane.open()
    }

    contentItem: ColumnLayout {
        id: body
        spacing: Skin.space.xl

        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                font.pixelSize: Skin.text.dialogTitle
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                text: pane.asking ? pane.labels.exitQuestion
                    : pane.failed ? pane.labels.exitProblem : pane.labels.exitProgress
            }
            DeskButton {
                visible: !pane.busy
                flatStyle: true
                symbol: "close"
                description: pane.labels.cancel
                onClicked: pane.cancel()
            }
        }
        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: details.implicitHeight
            contentHeight: details.implicitHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}

            ColumnLayout {
                id: details
                width: scroll.width
                spacing: Skin.space.lg
                Caption {
                    Layout.fillWidth: true
                    color: pane.failed ? Skin.colors.warn : Skin.colors.soft
                    wrapMode: Text.Wrap
                    text: pane.failed ? pane.failure : pane.asking ? pane.labels.exitHint : pane.stage
                }
                Rectangle {
                    visible: !!pane.rows.length
                    Layout.fillWidth: true
                    implicitHeight: list.implicitHeight + Skin.space.md * 2
                    radius: Skin.radius.card
                    color: Skin.colors.base
                    border.color: Skin.colors.line
                    border.width: Skin.sizes.border
                    Column {
                        id: list
                        anchors.centerIn: parent
                        width: parent.width - Skin.space.panel * 2
                        Repeater {
                            model: pane.rows
                            delegate: Column {
                                id: entry
                                required property int index
                                required property var modelData
                                readonly property string kind: modelData.kind
                                readonly property bool task: kind === "pipeline"
                                readonly property bool waiting: kind === "queued"
                                readonly property string category: task ? pane.labels.pipeline
                                    : waiting ? pane.labels.exitQueue : kind === "background"
                                    ? pane.labels.exitBackground : pane.labels.exitChat
                                width: list.width

                                Separator {
                                    width: parent.width
                                    visible: entry.index > 0
                                }
                                RowLayout {
                                    width: parent.width
                                    spacing: Skin.space.lg
                                    Glyph {
                                        name: entry.task ? "pipeline" : entry.waiting ? "changes"
                                            : entry.kind === "background" ? "bolt" : "chat"
                                        ink: entry.task ? Skin.colors.ok : entry.waiting
                                            ? Skin.colors.pending : Skin.colors.accent
                                    }
                                    ColumnLayout {
                                        Layout.fillWidth: true
                                        Layout.minimumWidth: 0
                                        Layout.topMargin: Skin.space.md
                                        Layout.bottomMargin: Skin.space.md
                                        spacing: Skin.space.micro
                                        Caption {
                                            Layout.fillWidth: true
                                            font.weight: Skin.text.strong
                                            text: entry.modelData.title || pane.labels.newChat
                                        }
                                        Caption {
                                            Layout.fillWidth: true
                                            font.pixelSize: Skin.text.caption
                                            color: Skin.colors.muted
                                            text: [entry.category, entry.modelData.detail]
                                                .filter(Boolean).join(" · ")
                                        }
                                    }
                                    Caption {
                                        readonly property bool done: entry.task && pane.phase === "drain"
                                        visible: !pane.failed
                                        Layout.maximumWidth: entry.width * 0.4
                                        wrapMode: Text.Wrap
                                        color: done ? Skin.colors.ok : entry.waiting
                                            ? Skin.colors.pending : Skin.colors.soft
                                        text: done ? pane.labels.pipeStopped
                                            : entry.waiting ? pane.labels.exitWaiting
                                            : pane.phase === "drain" || pane.phase === "stop" && entry.task
                                            ? pane.labels.exitStopping : pane.labels.working
                                    }
                                }
                            }
                        }
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    visible: pane.asking && pane.chats
                    wrapMode: Text.Wrap
                    text: pane.labels.exitResumeHint
                    color: Skin.colors.soft
                }
                Caption {
                    Layout.fillWidth: true
                    visible: pane.asking && pane.queued
                    wrapMode: Text.Wrap
                    text: pane.labels.exitQueueHint
                    color: Skin.colors.pending
                }
            }
        }
        ProgressTrack {
            Layout.fillWidth: true
            visible: pane.busy
            value: 0
            indeterminate: true
            description: pane.stage
        }
        GridLayout {
            visible: !pane.busy
            Layout.alignment: Qt.AlignRight
            columns: pane.narrow ? 1 : 3
            rowSpacing: Skin.space.md
            columnSpacing: Skin.space.md
            DeskButton {
                Layout.fillWidth: pane.narrow
                text: pane.labels.cancel
                onClicked: pane.cancel()
            }
            DeskButton {
                Layout.fillWidth: pane.narrow
                visible: pane.failed
                text: pane.labels.retry
                onClicked: pane.request("inspect")
            }
            DeskButton {
                objectName: "confirmExit"
                Layout.fillWidth: pane.narrow
                primary: pane.asking
                text: pane.failed ? pane.labels.exitAnyway : pane.labels.exitStop
                onClicked: pane.failed ? pane.accepted() : pane.request("stop")
            }
        }
    }
}
