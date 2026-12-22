pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: sample
    objectName: "settingsPreview"
    required property var pane
    readonly property var labels: pane.labels
    readonly property var draft: pane.draft
    readonly property bool stacked: width < Skin.limits.panel
    readonly property bool compact: pane.height < Skin.limits.settingsPreview
    readonly property bool chats: pane.section === "messages"
    readonly property bool list: chats && pane.tab === 2
    readonly property int inset: Skin.space.xl

    spacing: Skin.space.md

    RowLayout {
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.button
        DeskButton {
            id: toggle
            objectName: "settingsPreviewToggle"
            Layout.leftMargin: -Skin.space.compact
            Layout.minimumWidth: 0
            flatStyle: true
            checkable: true
            checked: !sample.compact
            ink: hovered ? Skin.colors.accent : Skin.colors.ink
            symbol: checked ? "arrow" : "right"
            text: sample.labels.prefPreview
            font.pixelSize: Skin.text.brand
            labelWeight: Skin.text.strong
        }
        Item { Layout.fillWidth: true }
        DeskButton {
            visible: !sample.chats
            objectName: "section-uiKit"
            flatStyle: true
            ink: Skin.colors.accent
            text: sample.labels.uiKit + "   ›"
            onClicked: sample.pane.go("uiKit")
        }
    }
    Rectangle {
        visible: toggle.checked
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        // На телефоне показываем одну половину образца. Вторую измеряем
        // при той же ширине, чтобы переключение не сдвигало начало формы.
        implicitHeight: Math.max(listView.implicitHeight + 2 * Skin.space.lg,
            transcript.implicitHeight + 2 * sample.inset)
        color: Skin.colors.base
        radius: Skin.radius.lg
        border.color: Skin.colors.line

        Rectangle {
            id: left
            height: parent.height
            width: sample.stacked ? parent.width
                : Math.max(Skin.sizes.settingsMenu, Math.round(parent.width * 0.4))
            visible: !sample.stacked || sample.list
            color: Skin.colors.side
            border.color: Skin.colors.line
            topLeftRadius: parent.radius
            bottomLeftRadius: parent.radius
            topRightRadius: sample.stacked ? parent.radius : 0
            bottomRightRadius: topRightRadius

            ColumnLayout {
                id: listView
                x: Skin.space.md
                anchors.verticalCenter: parent.verticalCenter
                width: parent.width - 2 * x
                spacing: Skin.space.xs
                RowLayout {
                    Layout.fillWidth: true
                    Layout.leftMargin: Skin.space.md
                    Layout.rightMargin: Skin.space.md
                    Layout.bottomMargin: Skin.space.sm
                    Caption {
                        Layout.fillWidth: true
                        text: sample.labels.chats
                        font.weight: Skin.text.strong
                        font.pixelSize: Skin.text.label
                    }
                    Glyph {
                        name: "plus"
                        ink: Skin.colors.muted
                    }
                }
                Repeater {
                    model: ["codex", "claude"]
                    Rectangle {
                        id: tile
                        required property int index
                        required property string modelData
                        Layout.fillWidth: true
                        implicitHeight: Math.max(Skin.sizes.button, lines.implicitHeight
                            + 2 * Skin.space.message)
                        color: index ? "transparent" : Skin.colors.active
                        radius: Skin.radius.card
                        RowLayout {
                            id: lines
                            anchors.verticalCenter: parent.verticalCenter
                            x: Skin.space.md
                            width: parent.width - 2 * x
                            spacing: Skin.space.md
                            ProviderIcon {
                                provider: tile.modelData
                                size: Skin.sizes.iconTitle
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                // Отключение фрагмента ответа не должно сдвигать
                                // переключатель под курсором вместе со всей формой.
                                Layout.preferredHeight: title.implicitHeight
                                    + (tile.index ? 0 : excerpt.implicitHeight + spacing)
                                spacing: Skin.space.tiny
                                Caption {
                                    id: title
                                    Layout.fillWidth: true
                                    text: tile.index ? sample.labels.prefExampleOther
                                        : sample.labels.prefExampleTitle
                                    font.weight: tile.index ? Skin.text.regular : Skin.text.strong
                                    color: tile.index ? Skin.colors.soft : Skin.colors.ink
                                }
                                Caption {
                                    id: excerpt
                                    Layout.fillWidth: true
                                    visible: sample.draft.preview && !tile.index
                                    font.pixelSize: Skin.text.caption
                                    color: Skin.colors.soft
                                    text: (sample.draft.modelsInList ? "Codex  ·  " : "")
                                        + sample.labels.prefExampleAnswer
                                }
                            }
                        }
                    }
                }
            }
        }
        Item {
            id: thread
            anchors.right: parent.right
            width: sample.stacked ? parent.width : parent.width - left.width
            height: parent.height
            visible: !sample.stacked || !sample.list

            ColumnLayout {
                id: transcript
                x: sample.inset
                anchors.verticalCenter: parent.verticalCenter
                width: Math.max(0, parent.width - 2 * x)
                spacing: Skin.space.message
                Rectangle {
                    Layout.alignment: Qt.AlignRight
                    Layout.maximumWidth: transcript.width
                    implicitWidth: question.implicitWidth + Skin.space.section
                    implicitHeight: question.implicitHeight + Skin.space.xl
                    color: Skin.colors.bubble
                    radius: Skin.radius.message
                    Caption {
                        id: question
                        anchors.centerIn: parent
                        width: parent.width - Skin.space.section
                        text: sample.labels.prefExampleUser
                        wrapMode: Text.Wrap
                        font.pixelSize: sample.draft.size
                    }
                }
                RowLayout {
                    spacing: Skin.space.md
                    ProviderIcon {
                        provider: "codex"
                        size: Skin.sizes.icon
                    }
                    Caption {
                        text: "Codex"
                        font.weight: Skin.text.strong
                    }
                    Caption {
                        visible: sample.draft.time
                        text: "14:32"
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.meta
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    font.pixelSize: sample.draft.size
                    text: sample.labels.prefExampleAnswer
                    wrapMode: Text.Wrap
                }
            }
        }
    }
}
