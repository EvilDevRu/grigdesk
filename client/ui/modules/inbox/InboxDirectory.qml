pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: view
    required property InboxState controller
    readonly property var labels: controller.labels
    readonly property string problem: controller.listFailure && controller.matches.length
        ? labels[controller.listFailure] || labels.invalid : controller.partial ? labels.inboxPartial
        : controller.truncated ? labels.tgPartial : ""
    property real offset: controller.memory.target ? 0 : controller.memory.offset || 0
    property string locateRef: ""

    color: Skin.colors.side
    clip: true

    // Сохраняем положение между снимками очереди. При переходе из
    // переписки нужная строка может находиться за пределами экрана.
    function restore() {
        if (!controller.mounted || !list.count) {
            return
        }
        list.forceLayout()
        const limit = Math.max(0, list.contentHeight - list.height)
        list.contentY = list.originY + Math.min(limit, offset)
        const index = controller.matches.findIndex(row => row.ref === locateRef)
        if (index >= 0) {
            list.positionViewAtIndex(index, ListView.Contain)
            locateRef = ""
        }
        remember()
    }

    function remember() {
        offset = Math.max(0, list.contentY - list.originY)
    }

    Connections {
        target: view.controller.host
        function onLeaving() {
            view.remember()
            view.controller.memory.offset = view.offset
        }
    }
    Connections {
        target: view.controller
        function onLocate(ref) {
            view.locateRef = ref
            if (!ref) {
                view.offset = 0
            }
            Qt.callLater(view.restore)
        }
        function onSearchChanged() {
            view.offset = 0
            view.locateRef = ""
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        Search {
            id: search
            objectName: "section-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.margins: Skin.space.xl
            Layout.bottomMargin: Skin.space.md
            placeholderText: view.labels.inboxSearch
            clearLabel: view.labels.clear
            text: view.controller.search
            onTextChanged: view.controller.search = text
            onAccepted: {
                if (view.controller.matches.length) {
                    view.controller.open(view.controller.matches[0])
                }
            }
        }
        Choice {
            objectName: "inbox-chat-filter"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.leftMargin: Skin.space.xl
            Layout.rightMargin: Skin.space.xl
            Layout.bottomMargin: Skin.space.panel
            label: view.labels.tgChats
            items: view.controller.chatOptions
            value: view.controller.chatFilter
            onPicked: id => view.controller.filterChat(id)
        }
        Caption {
            visible: !!view.problem && (list.count > 0 || view.controller.filtered)
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.xl
            Layout.rightMargin: Skin.space.xl
            Layout.bottomMargin: Skin.space.md
            text: view.problem
            color: Skin.colors.pending
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        ListView {
            id: list
            objectName: "section-list"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            model: view.controller.matches
            clip: true
            spacing: Skin.space.tiny
            ScrollBar.vertical: ScrollBar {}
            onMovementEnded: view.remember()
            onModelChanged: Qt.callLater(view.restore)

            StateMessage {
                visible: !list.count
                anchors.centerIn: parent
                width: parent.width - Skin.space.xxl
                failure: view.controller.listFailure
                busy: view.controller.listing
                labels: view.labels
                filtered: view.controller.filtered
                emptyText: view.problem || (view.controller.history
                    ? labels.inboxNoHistory : labels.inboxEmpty)
            }

            delegate: AbstractButton {
                id: row
                required property var modelData
                required property int index
                readonly property bool picked: !view.controller.single
                    && view.controller.target?.ref === modelData.ref
                readonly property bool split: modelData.remaining > 0 && modelData.remaining < modelData.total
                readonly property double stamp: modelData.lastAt * 1000
                readonly property string caption: !modelData.remaining ? view.labels.tgReviewed
                    : split ? view.labels.inboxRemaining.replace("{count}", modelData.remaining)
                        .replace("{total}", modelData.total)
                    : view.labels.tgMessageCount.replace("{count}", modelData.total)

                objectName: "section-row-" + index
                width: list.width
                implicitHeight: contentItem.implicitHeight + verticalPadding * 2
                verticalPadding: Skin.space.lg
                horizontalPadding: Skin.space.panel
                Accessible.name: [modelData.label, modelData.source, modelData.title, caption].join(" · ")
                onClicked: view.controller.open(modelData)

                background: ActionSurface {
                    control: row
                    selected: row.picked
                    radius: Skin.radius.card

                    Rectangle {
                        visible: row.picked
                        y: Skin.space.compact
                        width: Skin.space.tiny
                        height: parent.height - y * 2
                        color: Skin.colors.accent
                        radius: Skin.radius.mark
                    }
                    Separator {
                        anchors.bottom: parent.bottom
                        x: row.horizontalPadding
                        width: parent.width - x * 2
                        visible: !row.picked && row.index < list.count - 1
                            && view.controller.matches[row.index + 1]?.ref !== view.controller.target?.ref
                    }
                }
                contentItem: ColumnLayout {
                    spacing: Skin.space.compact

                    RowLayout {
                        Layout.fillWidth: true
                        spacing: Skin.space.md
                        InboxMark {
                            channel: row.modelData.channel
                        }
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: row.modelData.source || row.modelData.label
                            color: row.picked ? Skin.colors.accent : Skin.colors.soft
                            font.weight: Skin.text.medium
                        }
                        Glyph {
                            visible: row.modelData.files
                            name: "clip"
                            size: Skin.sizes.iconDetail
                            ink: Skin.colors.muted
                        }
                        Caption {
                            visible: row.stamp > 0
                            text: Format.sameDate(row.stamp, Date.now()) ? Format.time(row.stamp)
                                : Format.date(row.stamp, true)
                            font.pixelSize: Skin.text.caption
                            color: Skin.colors.muted
                        }
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: row.modelData.title
                        font.pixelSize: Skin.text.label
                        font.weight: Skin.text.strong
                        wrapMode: Text.Wrap
                        maximumLineCount: 2
                    }
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: Skin.space.md
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: view.controller.projectTitle(row.modelData.project)
                            font.pixelSize: Skin.text.caption
                            color: Skin.colors.muted
                        }
                        Dot {
                            visible: row.split
                            color: Skin.colors.pending
                        }
                        Caption {
                            objectName: "inbox-count-" + row.index
                            text: row.caption
                            color: !row.modelData.remaining ? Skin.colors.ok
                                : row.split ? Skin.colors.pending
                                : row.picked ? Skin.colors.accent : Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                        }
                    }
                }
            }
        }
    }
}
