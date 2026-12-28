pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: footer

    required property var desk
    required property string path
    required property bool compact
    readonly property var labels: desk.labels
    signal copied()
    spacing: Skin.space.row
    onPathChanged: feedback.stop()

    component Keycap: Rectangle {
        property string key: ""
        property string symbol: ""
        implicitHeight: Skin.space.xxl
        implicitWidth: Math.max(implicitHeight, caption.implicitWidth + Skin.space.row)
        radius: Skin.radius.xs
        color: Skin.colors.panel
        border.color: Skin.colors.line
        border.width: Skin.sizes.border
        Caption {
            id: caption
            anchors.centerIn: parent
            text: parent.key
            color: Skin.colors.soft
            font.pixelSize: Skin.text.meta
        }
        Glyph {
            anchors.centerIn: parent
            name: parent.symbol
            size: Skin.sizes.iconDetail
        }
    }

    Timer {
        id: feedback
        interval: Skin.motion.copied
    }
    Rectangle {
        Layout.fillWidth: true
        implicitHeight: Skin.sizes.field + Skin.space.xs
        radius: Skin.radius.field
        color: footer.path ? Skin.colors.base : "transparent"
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: Skin.space.lg
            anchors.rightMargin: Skin.space.xs
            spacing: Skin.space.md
            visible: !!footer.path
            Glyph {
                name: "folder"
                size: Skin.sizes.iconSmall
                ink: Skin.colors.muted
            }
            Caption {
                id: address
                objectName: "editor-scope-path"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: footer.path
                font.family: Skin.text.mono
                font.pixelSize: Skin.text.caption
                color: Skin.colors.soft
                elide: Text.ElideMiddle
                ToolTip.visible: truncated && hover.hovered
                ToolTip.text: Format.tooltip(text)
                ToolTip.delay: Skin.motion.hint
                HoverHandler { id: hover }
            }
            DeskButton {
                objectName: "editor-scope-copy"
                flatStyle: true
                symbol: feedback.running ? "check" : "copy"
                description: feedback.running ? footer.labels.copied : footer.labels.editorScopeCopy
                ink: feedback.running ? Skin.colors.ok : Skin.colors.muted
                onClicked: {
                    footer.desk.readers.editorScope.copy(footer.path)
                    feedback.restart()
                    footer.copied()
                }
            }
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm
        RowLayout {
            visible: !footer.compact && !Skin.touch
            spacing: Skin.space.sm
            Keycap { symbol: "up" }
            Keycap { symbol: "down" }
            Caption {
                text: footer.labels.editorScopeSelect
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
            Keycap {
                Layout.leftMargin: Skin.space.lg
                key: Commands.send(false)
            }
            Caption {
                text: footer.labels.editorScopeOpen
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
            Keycap {
                Layout.leftMargin: Skin.space.lg
                key: Commands.cancelKey
            }
            Caption {
                text: footer.labels.close
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
        }
        Item { Layout.fillWidth: true }
        Glyph {
            name: "laptop"
            size: Skin.sizes.iconSmall
            ink: Skin.colors.muted
        }
        Caption {
            Layout.minimumWidth: 0
            text: footer.desk.machines
                ? footer.desk.machines.title(footer.desk.machines.current, footer.labels)
                : footer.desk.port ? footer.labels.thisComputer : footer.labels.demo
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
        }
    }
}
