import QtQuick
import QtQuick.Layouts
import "../theme"

Rectangle {
    id: notice
    required property string message
    required property string closeLabel
    property color tone: Skin.colors.warn
    signal dismiss()

    color: Skin.colors.panel
    border.color: tone
    radius: Skin.radius.notice
    implicitHeight: row.implicitHeight + Skin.space.md * 2

    RowLayout {
        id: row
        anchors.fill: parent
        anchors.margins: Skin.space.md
        spacing: Skin.space.md
        Glyph {
            Layout.leftMargin: Skin.space.xs
            name: "info"
            ink: notice.tone
        }
        Caption {
            Layout.fillWidth: true
            text: notice.message
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        DeskButton {
            description: notice.closeLabel
            symbol: "close"
            flatStyle: true
            onClicked: notice.dismiss()
        }
    }
}
