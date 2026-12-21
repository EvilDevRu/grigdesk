import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: result
    required property var row
    readonly property bool headline: !!row.heading

    height: Math.max(headline ? Skin.sizes.panelGroup : Skin.sizes.shortRow,
        line.implicitHeight + Skin.space.xl)
    color: headline ? Skin.colors.hover : "transparent"
    Separator {
        width: parent.width
        anchors.bottom: parent.bottom
    }
    RowLayout {
        id: line
        anchors.verticalCenter: parent.verticalCenter
        x: Skin.space.md
        width: parent.width - x * 2
        spacing: Skin.space.row

        DockerSignal {
            visible: !!result.row.state
            running: result.row.state === "running"
            problem: result.row.state === "paused"
        }
        Glyph {
            visible: result.row.ok !== undefined
            name: result.row.ok ? "check" : "info"
            ink: result.row.ok ? Skin.colors.ok : Skin.colors.warn
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.micro
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: result.row.heading || result.row.name || ""
                font.weight: Skin.text.strong
                color: result.headline ? Skin.colors.soft : Skin.colors.ink
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            Caption {
                visible: !!result.row.info
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: result.row.info || ""
                font.family: result.row.state ? Skin.text.mono : Skin.text.family
                font.pixelSize: Skin.text.caption
                color: result.row.ok === false ? Skin.colors.warn : Skin.colors.muted
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
        Caption {
            visible: !!result.row.detail
            text: result.row.detail || ""
            color: Skin.colors.soft
            font.pixelSize: Skin.text.caption
        }
    }
}
