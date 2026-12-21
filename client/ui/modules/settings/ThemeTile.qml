pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: tile
    required property int number
    required property string title
    required property bool chosen
    required property var app
    readonly property bool small: app.phone

    implicitHeight: small ? Skin.sizes.themeSmall : Skin.sizes.themeTile
    objectName: "theme-" + number
    Accessible.name: title
    Accessible.checked: chosen
    onClicked: app.change("theme", number)

    component MiniWindow: Rectangle {
        id: mini
        required property int tone
        readonly property Colors palette: Colors {
            theme: mini.tone
            hints: Skin.hints
            tint: Skin.colors.tint
            customAccent: Skin.colors.customAccent
        }
        readonly property color accent: palette.accent
        readonly property color bar: palette.panel
        readonly property color near: palette.line
        readonly property color dim: Qt.alpha(palette.muted, 0.44)
        color: palette.base
        radius: Skin.radius.button

        Rectangle {
            width: parent.width * 0.32
            height: parent.height
            color: mini.bar
            topLeftRadius: mini.radius
            bottomLeftRadius: mini.radius

            Column {
                anchors.fill: parent
                anchors.margins: Math.round(mini.height * 0.1)
                spacing: Math.round(mini.height * 0.08)
                Row {
                    spacing: Skin.space.tiny
                    Repeater {
                        model: 3
                        Rectangle {
                            required property int index
                            width: 4
                            height: 4
                            radius: Skin.radius.xs
                            color: index ? mini.dim : mini.accent
                        }
                    }
                }
                Repeater {
                    model: [0.98, 0.8, 0.95, 0.63]

                    Rectangle {
                        required property int index
                        required property real modelData
                        width: parent.width * modelData
                        height: index ? 3 : 7
                        radius: Skin.radius.xs
                        color: index ? mini.dim : Qt.alpha(mini.accent, 0.37)
                        Rectangle {
                            visible: parent.index === 0
                            width: 2
                            height: 7
                            radius: Skin.radius.mark
                            color: mini.accent
                        }
                    }
                }
            }
        }

        Item {
            id: right
            x: parent.width * 0.38
            y: parent.height * 0.12
            width: parent.width * 0.56
            height: parent.height * 0.76

            Rectangle {
                height: 4
                width: parent.width * 0.44
                radius: Skin.radius.xs
                color: mini.palette.muted
            }
            Rectangle {
                width: parent.width * 0.65
                height: parent.height * 0.22
                anchors.right: parent.right
                y: parent.height * 0.23
                radius: Skin.radius.sm
                color: Qt.alpha(mini.accent, 0.4)
                Rectangle {
                    anchors.centerIn: parent
                    radius: Skin.radius.mark
                    width: parent.width * 0.74
                    height: 2
                    color: mini.accent
                }
            }
            Rectangle {
                y: parent.height * 0.54
                width: parent.width * 0.72
                height: 3
                radius: Skin.radius.xs
                color: mini.dim
            }
            Rectangle {
                y: parent.height * 0.66
                width: parent.width * 0.48
                height: 3
                radius: Skin.radius.xs
                color: mini.dim
            }
            Rectangle {
                width: parent.width
                height: parent.height * 0.21
                anchors.bottom: parent.bottom
                radius: Skin.radius.sm
                color: mini.bar
                border.color: mini.near
                Rectangle {
                    anchors.right: parent.right
                    anchors.rightMargin: Skin.space.tiny
                    anchors.verticalCenter: parent.verticalCenter
                    width: height
                    height: parent.height - 5
                    radius: Skin.radius.xs
                    color: mini.accent
                }
            }
        }
        Rectangle {
            anchors.fill: parent
            color: "transparent"
            border.color: mini.near
            radius: mini.radius
        }
    }

    padding: small ? Skin.space.md : Skin.space.row
    background: ActionSurface {
        control: tile
        selected: tile.chosen
        idle: Skin.colors.side
        border.color: tile.chosen || tile.visualFocus ? Skin.colors.accent : Skin.colors.line
        border.width: tile.chosen ? Skin.sizes.emphasis : Skin.sizes.border
        radius: Skin.radius.lg
    }
    contentItem: ColumnLayout {
        spacing: tile.small ? Skin.space.sm : Skin.space.md

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true

            MiniWindow {
                id: scene
                anchors.fill: parent
                tone: tile.number === 2 ? 1 : tile.number
            }
            Item {
                visible: tile.number === 2
                clip: true
                anchors.left: parent.left
                width: Math.round(parent.width / 2)
                height: parent.height
                MiniWindow {
                    width: scene.width
                    height: scene.height
                    tone: 0
                }
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.micro
            Layout.preferredHeight: Skin.sizes.iconTitle
            spacing: Skin.space.xs

            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: tile.title
                color: tile.chosen ? Skin.colors.accent : Skin.colors.ink
                font.weight: tile.chosen ? Skin.text.strong : Skin.text.regular
            }
            Dot {
                visible: tile.chosen
                implicitWidth: Skin.sizes.iconButton

                Glyph {
                    anchors.centerIn: parent
                    name: "check"
                    size: Skin.sizes.iconDetail
                    strokeWidth: Skin.sizes.strongStroke
                    ink: Skin.colors.accentInk
                }
            }
        }
    }
}
