pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Caption {
    Layout.fillWidth: true
    color: Skin.colors.muted
    font.weight: Skin.text.bold
    font.capitalization: Font.AllUppercase
    font.pixelSize: Skin.text.overline
    font.letterSpacing: Skin.text.tracking
}
