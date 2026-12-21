import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: note

    property string symbol: "info"
    property string title: ""
    property string text: ""
    property color ink: Skin.colors.accent
    property bool subtle: false
    readonly property int inset: subtle ? 0 : Skin.space.panel
    implicitHeight: row.implicitHeight + 2 * inset
    Layout.fillWidth: true
    color: subtle ? "transparent" : Qt.alpha(ink, 0.07)
    radius: Skin.radius.lg
    border.color: subtle ? "transparent" : Qt.alpha(ink, 0.2)

    RowLayout {
        id: row
        x: note.inset
        y: note.inset
        width: Math.max(0, note.width - note.inset * 2)
        spacing: Skin.space.lg
        Glyph {
            visible: !!note.symbol
            name: note.symbol
            ink: note.ink
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            Caption {
                Layout.fillWidth: true
                visible: !!note.title
                text: note.title
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            Caption {
                Layout.fillWidth: true
                visible: !!note.text
                text: note.text
                color: Skin.colors.soft
                lineHeight: Skin.text.reading
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
    }
}
