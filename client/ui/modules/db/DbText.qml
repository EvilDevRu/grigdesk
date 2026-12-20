pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Caption {
    Layout.fillWidth: true
    color: Skin.colors.muted
    wrapMode: Text.Wrap
    elide: Text.ElideNone
    lineHeight: Skin.text.reading
}
