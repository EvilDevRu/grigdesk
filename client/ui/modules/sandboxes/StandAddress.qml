import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: box
    required property var pane
    required property string title
    required property string address
    required property string symbol
    required property string kind
    readonly property bool external: pane.desk.localMode

    implicitHeight: Skin.sizes.row + Skin.space.panel
    color: open.hovered ? Skin.colors.hover : Skin.colors.side
    radius: Skin.radius.card
    border.width: Skin.sizes.border
    border.color: open.visualFocus ? Skin.colors.accent : Skin.colors.line

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: Skin.space.xl
        anchors.rightMargin: Skin.space.md
        spacing: Skin.space.xs
        AbstractButton {
            id: open
            objectName: "sandbox-open-" + box.kind
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.fillHeight: true
            Accessible.name: box.title + " " + box.address
            ToolTip.visible: hovered
            ToolTip.delay: Skin.motion.hint
            ToolTip.text: Format.tooltip(box.address)
            onClicked: {
                if (box.external) {
                    box.pane.openLink(box.address)
                } else {
                    copy.clicked()
                }
            }
            contentItem: RowLayout {
                spacing: Skin.space.lg
                Glyph {
                    name: box.symbol
                    size: Skin.sizes.iconTitle
                    ink: Skin.colors.accent
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.micro
                    RowLayout {
                        spacing: Skin.space.sm
                        Caption {
                            text: box.title
                            font.pixelSize: Skin.text.label
                            font.weight: Skin.text.strong
                        }
                        Glyph {
                            visible: box.external
                            name: "detach"
                            size: Skin.sizes.iconDetail
                            ink: Skin.colors.muted
                        }
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        color: Skin.colors.accent
                        text: box.address
                        elide: Text.ElideMiddle
                        font.family: Skin.text.mono
                        font.underline: open.hovered && box.external
                    }
                }
            }
        }
        CopyValue {
            id: copy
            objectName: "sandbox-copy-" + box.kind
            pane: box.pane
            value: box.address
        }
    }
}
