pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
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
    readonly property bool shortView: pane.height < Skin.limits.shortSheet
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
    ]

    clip: true
    boundsBehavior: Flickable.StopAtBounds
    contentHeight: body.implicitHeight + 2 * body.y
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
        y: info.shortView ? Skin.space.md : Skin.space.xl
        spacing: info.shortView ? Skin.space.sm : Skin.space.lg

        ColumnLayout {
            Layout.fillWidth: true
            spacing: info.shortView ? Skin.space.xs : Skin.space.sm
            Repeater {
                model: info.properties.length
                delegate: RowLayout {
                    id: field
                    required property int index
                    readonly property var modelData: info.properties[index]
                    Layout.fillWidth: true
                    // При паузе трекер может дописать пояснение к статусу.
                    // Резервируем вторую строку до первого ответа таймера.
                    Layout.minimumHeight: modelData.key === "status" && info.pane.caps.timer
                        ? Math.max(Skin.sizes.avatarSmall, Math.ceil(metrics.height) * 2)
                        : Skin.sizes.avatarSmall
                    spacing: Skin.space.md
                    FontMetrics {
                        id: metrics
                        font: value.font
                    }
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
                        id: value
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
            Layout.minimumWidth: 0
            Layout.preferredWidth: 0
            pane: info.pane
            run: info.run
        }
        TaskTimer {
            Layout.fillWidth: true
            pane: info.pane
        }
        StateMessage {
            visible: info.pane.loading && !info.pane.detail
            Layout.fillWidth: true
            labels: info.labels
            busy: true
        }
        ColumnLayout {
            objectName: "board-description"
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
                    background: ActionSurface {
                        control: point
                        refreshing: point.focus && info.pane.refreshing && !!info.pane.caps.checklist
                    }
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
