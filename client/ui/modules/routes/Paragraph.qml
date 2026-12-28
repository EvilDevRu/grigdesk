import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Caption {
    Layout.fillWidth: true
    Layout.minimumWidth: 0
    wrapMode: Text.Wrap
    elide: Text.ElideNone
    lineHeight: Skin.text.reading
    color: Skin.colors.soft
}
