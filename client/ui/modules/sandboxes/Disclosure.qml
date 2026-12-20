import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ItemDelegate {
    id: control
    required property bool expanded
    property color ink: Skin.colors.ink

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    implicitHeight: Skin.sizes.button
    padding: 0
    Accessible.name: text
    background: ActionSurface {
        control: control
    }
    contentItem: RowLayout {
        spacing: Skin.space.sm
        Glyph {
            name: "arrow"
            size: Skin.sizes.iconSmall
            ink: Skin.colors.muted
            rotation: control.expanded ? 0 : -90
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: control.text
            color: control.ink
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.strong
        }
    }
}
