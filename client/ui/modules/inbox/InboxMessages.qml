pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ListView {
    id: thread
    objectName: "inbox-messages"
    required property InboxState controller
    readonly property bool compact: width < Skin.limits.conversation
    readonly property var labels: controller.labels
    readonly property var authors: Array.from(new Set(model.map(row => row.author?.name)))
    readonly property var snapshot: controller.card
    property string shown: ""
    property real offset: 0

    model: []
    clip: true
    topMargin: compact ? Skin.space.lg : Skin.space.section
    bottomMargin: topMargin
    spacing: compact ? Skin.space.panel : Skin.space.xxl
    ScrollBar.vertical: ScrollBar {}

    // Перед заменой модели сохраняем положение в этой же переписке.
    // Пересчёт высоты сообщений завершается после замены делегатов.
    onSnapshotChanged: {
        const same = snapshot && snapshot.ref === shown
        offset = same ? Math.max(0, contentY - originY + topMargin) : 0
        shown = snapshot?.ref || ""
        model = snapshot?.messages || []
        if (same) {
            Qt.callLater(restore)
        }
    }

    // Укоротившуюся после обновления переписку ограничиваем её новой высотой,
    // чтобы под последним сообщением не оставалось пустого экрана.
    function restore() {
        if (!offset || !count) {
            return
        }
        forceLayout()
        const limit = Math.max(0, contentHeight + topMargin + bottomMargin - height)
        contentY = originY - topMargin + Math.min(limit, offset)
    }

    delegate: RowLayout {
        id: row
        required property int index
        required property var modelData
        readonly property var decision: modelData.decision
        readonly property bool marked: thread.controller.selection.includes(modelData.messageRef)
        readonly property bool editable: !thread.controller.readOnly && !decision

        width: thread.width
        spacing: thread.compact ? Skin.space.compact : Skin.space.lg

        Item {
            visible: !thread.controller.readOnly
            Layout.preferredWidth: Skin.touch ? Skin.sizes.avatar : Skin.sizes.swatch
            Layout.preferredHeight: Skin.sizes.button
            Layout.alignment: Qt.AlignTop

            AbstractButton {
                id: check
                objectName: "inbox-check-" + row.index
                readonly property bool selected: row.marked
                anchors.fill: parent
                visible: row.editable
                enabled: !thread.controller.blocked
                Accessible.role: Accessible.CheckBox
                Accessible.checked: selected
                Accessible.name: thread.labels.inboxSelect + " " + (row.index + 1)
                onClicked: thread.controller.toggle(row.modelData.messageRef)

                contentItem: Item {
                    Rectangle {
                        anchors.centerIn: parent
                        width: Skin.sizes.iconTitle
                        height: width
                        radius: Skin.radius.button
                        color: check.selected ? Skin.colors.accent : Skin.colors.panel
                        border.width: check.selected && !check.visualFocus ? 0 : Skin.sizes.border
                        border.color: check.hovered || check.visualFocus ? Skin.colors.ink : Skin.colors.muted
                        Glyph {
                            visible: check.selected
                            anchors.centerIn: parent
                            size: Skin.sizes.iconSmall
                            name: "check"
                            ink: Skin.colors.accentInk
                        }
                    }
                }
            }
            Rectangle {
                visible: !!row.decision
                anchors.centerIn: parent
                width: Skin.sizes.iconTitle
                height: width
                radius: width / 2
                color: Qt.alpha(Skin.colors.ok, 0.12)
                Glyph {
                    anchors.centerIn: parent
                    size: Skin.sizes.iconSmall
                    name: row.decision?.status === "skipped" ? "close" : "check"
                    ink: Skin.colors.ok
                }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            IncomingMessage {
                id: message
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                entry: row.modelData
                labels: thread.labels
                authorIndex: thread.authors.indexOf(row.modelData.author?.name)
                TapHandler {
                    enabled: row.editable && !thread.controller.blocked
                    onTapped: thread.controller.toggle(row.modelData.messageRef)
                }
            }
            DeskButton {
                objectName: "inbox-task-link-" + row.index
                visible: !!row.decision?.taskUrl
                enabled: thread.controller.desk.localMode
                Layout.leftMargin: message.compact ? 0 : Skin.sizes.avatar + Skin.space.lg
                Layout.minimumWidth: 0
                symbol: "external"
                text: "#" + (row.decision?.taskId || "")
                flatStyle: true
                onClicked: thread.controller.sourceReader.openWebLink(row.decision.taskUrl)
            }
            DeskButton {
                objectName: "inbox-reset-" + row.index
                visible: !thread.controller.readOnly && row.decision?.status === "skipped"
                enabled: !thread.controller.blocked
                Layout.leftMargin: message.compact ? 0 : Skin.sizes.avatar + Skin.space.lg
                Layout.minimumWidth: 0
                symbol: "back"
                text: thread.labels.inboxReset
                flatStyle: true
                onClicked: thread.controller.ask("reset", row.modelData)
            }
        }
    }
}
