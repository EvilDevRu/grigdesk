pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Flickable {
    id: info
    objectName: "board-overview"
    required property var pane
    readonly property var board: pane.board
    readonly property var view: board.view
    readonly property var labels: pane.labels
    readonly property var item: pane.item
    readonly property var task: pane.task
    readonly property var lane: view.lanes[view.lane(pane.stateKind)]
    readonly property var due: view.due(item.deadline ? item : task, board.today)
    readonly property var run: view.runFor(task)
    readonly property var checks: item.checks || []
    readonly property var points: checks.filter(point => point.depth > 0)
    readonly property int checked: points.filter(point => point.complete).length
    readonly property var properties: [
        {
            key: "status",
            title: labels.boardStatus,
            symbol: "clock",
            value: item.status || task.status || lane.label,
            ink: lane.color
        },
        {
            key: "group",
            title: labels.project,
            symbol: "folder",
            value: item.project || task.project
        },
        {
            key: "person",
            title: labels.boardResponsible,
            symbol: "person",
            value: task.roles.includes("mine") ? labels.boardYou : item.responsible || task.responsible
        },
        {
            key: "date",
            title: labels.boardDeadline,
            symbol: "calendar",
            value: due.text,
            ink: due.color
        }
    ].concat(run ? [{
        key: "pipeline",
        title: labels.pipeline,
        symbol: "pipeline",
        value: run.detail,
        ink: run.ink
    }] : [])

    clip: true
    boundsBehavior: Flickable.StopAtBounds
    contentHeight: body.implicitHeight + 2 * Skin.space.xl
    ScrollBar.vertical: ScrollBar {}
    Connections {
        target: info.pane
        function onUidChanged() {
            info.contentY = 0
        }
    }

    ColumnLayout {
        id: body
        width: parent.width - 2 * Skin.space.xl
        x: Skin.space.xl
        y: Skin.space.xl
        spacing: Skin.space.lg

        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Repeater {
                model: info.properties
                delegate: RowLayout {
                    id: field
                    required property var modelData
                    Layout.fillWidth: true
                    Layout.minimumHeight: Skin.sizes.avatarSmall
                    spacing: Skin.space.md
                    TaskLine {
                        Layout.fillWidth: false
                        Layout.preferredWidth: Math.min(body.width * 0.39, Skin.sizes.taskDue)
                        symbol: field.modelData.symbol
                        label: field.modelData.title
                    }
                    Glyph {
                        visible: field.modelData.key === "status"
                        name: info.lane.symbol
                        ink: info.lane.color
                        size: Skin.sizes.iconDetail
                    }
                    TaskPerson {
                        visible: field.modelData.key === "person"
                        task: info.task
                        labels: info.labels
                    }
                    Caption {
                        objectName: "board-field-" + field.modelData.key
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: field.modelData.value || "—"
                        color: field.modelData.ink || Skin.colors.soft
                        wrapMode: Text.Wrap
                        maximumLineCount: 3
                    }
                }
            }
        }

        TaskRoute {
            Layout.fillWidth: true
            pane: info.pane
        }
        Rectangle {
            visible: !!info.pane.caps.timer && (!info.pane.done || !!info.item.running)
            Layout.fillWidth: true
            implicitHeight: Math.max(Skin.sizes.heading, timerGrid.implicitHeight + 2 * Skin.space.sm)
            color: Skin.colors.base
            border.color: Skin.colors.line
            radius: Skin.radius.card
            GridLayout {
                id: timerGrid
                anchors.fill: parent
                anchors.leftMargin: Skin.space.lg
                anchors.rightMargin: Skin.space.sm
                columns: clock.implicitWidth + actions.implicitWidth + columnSpacing <= width ? 2 : 1
                columnSpacing: Skin.space.sm
                rowSpacing: Skin.space.xs
                RowLayout {
                    id: clock
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.sm
                    Glyph {
                        name: "clock"
                        size: Skin.sizes.iconSmall
                        ink: info.item.running ? Skin.colors.ok : Skin.colors.muted
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: Skin.space.micro
                        Caption {
                            objectName: "board-time-label"
                            visible: !!info.item.timerKnown
                            text: !info.item.running ? info.labels.boardTracked
                                : info.item.started ? info.labels.boardSession : info.labels.boardTimer
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                        }
                        Caption {
                            objectName: "board-time-value"
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: info.item.timerKnown ? Format.elapsed(info.item, info.board.now)
                                : info.labels.boardTimerUnknown
                            font.pixelSize: info.item.timerKnown ? Skin.text.compactTitle : Skin.text.caption
                            font.weight: Skin.text.strong
                            color: info.item.running ? Skin.colors.ok : Skin.colors.soft
                            wrapMode: Text.WordWrap
                        }
                    }
                }
                RowLayout {
                    id: actions
                    visible: !!info.item.timerKnown && !info.pane.readonlyMode
                    Layout.alignment: Qt.AlignRight
                    spacing: Skin.space.sm
                    DeskButton {
                        objectName: "board-timer"
                        enabled: info.pane.writable
                        symbol: info.item.running ? "pause" : "play"
                        text: info.item.running ? info.labels.boardPause : info.labels.boardStart
                        onClicked: info.board.act(info.task, info.item.running ? "pause" : "start")
                    }
                    DeskButton {
                        objectName: "board-stop"
                        visible: !!info.item.running
                        enabled: info.pane.writable
                        symbol: "stop"
                        flatStyle: true
                        description: info.labels.boardStop
                        onClicked: info.board.act(info.task, "stop")
                    }
                }
            }
        }
        StateMessage {
            visible: info.pane.loading && !info.pane.detail
            Layout.fillWidth: true
            labels: info.labels
            busy: true
        }
        ColumnLayout {
            visible: !!info.item.description
            Layout.fillWidth: true
            spacing: Skin.space.md
            Caption {
                text: info.labels.boardDescription
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: info.item.description || ""
                lineHeight: Skin.text.reading
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
        ColumnLayout {
            visible: info.points.length > 0
            Layout.fillWidth: true
            spacing: Skin.space.micro
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Caption {
                    Layout.fillWidth: true
                    text: info.labels.boardChecklist
                    font.pixelSize: Skin.text.label
                    font.weight: Skin.text.strong
                }
                ProgressTrack {
                    Layout.preferredWidth: Skin.sizes.taskPerson
                    value: info.checked / Math.max(1, info.points.length)
                }
                Caption {
                    objectName: "board-check-progress"
                    text: info.checked + " " + info.labels.boardOf + " " + info.points.length
                    font.pixelSize: Skin.text.meta
                    color: Skin.colors.soft
                }
            }
            Repeater {
                model: info.checks
                delegate: AbstractButton {
                    id: point
                    required property var modelData
                    readonly property bool heading: modelData.depth === 0
                    objectName: "board-check-" + modelData.id
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.leftMargin: Math.max(0, Math.min(modelData.depth - 1, 4)) * Skin.space.lg
                    implicitHeight: Math.max(Skin.sizes.button, contentItem.implicitHeight + Skin.space.md)
                    visible: !heading
                    enabled: !heading && info.pane.writable && !!info.pane.caps.checklist
                    checked: !heading && modelData.complete
                    Accessible.role: heading ? Accessible.StaticText : Accessible.CheckBox
                    Accessible.name: modelData.title
                    Accessible.checked: checked
                    onClicked: info.board.act(info.task, "check", {item: modelData.id, value: !checked})
                    background: ActionSurface { control: point }
                    contentItem: RowLayout {
                        spacing: Skin.space.md
                        Rectangle {
                            visible: !point.heading
                            implicitWidth: Skin.sizes.iconSmall
                            implicitHeight: implicitWidth
                            radius: Skin.radius.xs
                            color: point.checked ? Skin.colors.accent : "transparent"
                            border.color: point.checked ? Skin.colors.accent : Skin.colors.muted
                            Glyph {
                                visible: point.checked
                                anchors.centerIn: parent
                                name: "check"
                                ink: Skin.colors.accentInk
                                size: Skin.sizes.iconDetail
                            }
                        }
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: point.modelData.title
                            wrapMode: Text.Wrap
                            elide: Text.ElideNone
                            font.weight: point.heading ? Skin.text.strong : Skin.text.regular
                            font.strikeout: point.checked
                            color: point.checked ? Skin.colors.muted : Skin.colors.soft
                        }
                    }
                }
            }
        }
    }
}
