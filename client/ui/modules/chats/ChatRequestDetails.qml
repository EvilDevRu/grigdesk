pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view

    required property ChatRequests requests
    required property var labels
    required property var entry
    required property ChatImageViewer imageViewer
    property string prefix: ""

    readonly property bool question: entry.kind === "question"
    readonly property int inset: prefix ? Skin.space.lg : 0

    Layout.fillWidth: true
    Layout.fillHeight: true
    Layout.minimumWidth: 0
    Layout.minimumHeight: 0
    spacing: 0

    Flickable {
        id: scroll

        property Item target

        objectName: view.prefix ? "requestScroll" : "requestDetailsScroll"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        // В оповещениях используем правый отступ окна для полосы прокрутки.
        // У встроенной карточки такой же отступ предусмотрен внутри тела.
        Layout.rightMargin: view.inset - Skin.space.lg
        implicitHeight: contentHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        contentWidth: width
        contentHeight: body.implicitHeight + Skin.space.lg
        ScrollBar.vertical: ScrollBar {
            policy: !view.question ? ScrollBar.AsNeeded
                : scroll.contentHeight > scroll.height ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
            opacity: !view.question || active || hovered ? 1 : Skin.sizes.disabled
        }

        /**
         * При раскрытии поля и переключении клавиатурой оставляем в кадре
         * активный элемент. Координаты нужны после пересчёта высоты анкеты.
         */
        function reveal() {
            if (!target?.activeFocus || !target.visible || height <= 0) {
                return
            }

            const top = target.mapToItem(contentItem, 0, 0).y
            const below = top + target.height + Skin.space.sm - height
            const next = Math.min(top, Math.max(contentY, below))

            contentY = Math.max(0, Math.min(next, contentHeight - height))
        }

        onContentHeightChanged: Qt.callLater(reveal)
        onHeightChanged: Qt.callLater(reveal)

        ColumnLayout {
            id: body

            x: view.inset
            width: Math.max(0, scroll.width - x - Skin.space.lg)
            spacing: Skin.space.lg
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                color: Skin.colors.accent
                visible: !view.prefix
                text: view.requests.subject(view.entry, view.labels)
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            Caption {
                objectName: view.prefix + "requestDestination"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !!text
                text: view.entry.destination || ""
                color: Skin.colors.pending
                font.weight: Skin.text.strong
                wrapMode: Text.WrapAnywhere
                elide: Text.ElideNone
            }
            Caption {
                objectName: view.prefix + "requestBody"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !!text
                text: view.entry.details || ""
                font.family: view.entry.directory || view.entry.kind === "ssh"
                    ? Skin.text.mono : Skin.text.family
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !!text
                text: view.entry.directory
                    ? view.labels.requestDirectory.replace("{folder}", view.entry.directory) : ""
                color: Skin.colors.muted
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !!text
                text: view.entry.reason || ""
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            ChatRequestButtons {
                fullDetails: true
                requests: view.requests
                labels: view.labels
                Layout.alignment: Qt.AlignRight
                entry: view.entry
                prefix: view.prefix || "detail-"
            }
            Repeater {
                model: view.entry.choices || []
                delegate: DeskButton {
                    required property var modelData
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: modelData.label
                    enabled: view.requests.canAnswer
                    onClicked: view.requests.send(view.entry, {
                        choice: modelData.id,
                        allow: ["allow_once", "allow_always"].includes(modelData.kind)
                    })
                }
            }
            ChatRequestForm {
                id: fields
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: view.question
                requests: view.requests
                prefix: view.prefix
                labels: view.labels
                request: view.entry
                imageViewer: view.imageViewer
                enabled: view.requests.canAnswer
                onReveal: control => {
                    scroll.target = control
                    Qt.callLater(scroll.reveal)
                }
                onSubmit: reply => view.requests.send(view.entry, reply)
            }
        }
    }

    Loader {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        active: view.question
        visible: active
        sourceComponent: ChatRequestFooter {
            form: fields
        }
    }
}
