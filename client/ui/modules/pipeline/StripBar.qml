import QtQuick
import QtQuick.Controls.Basic
import "../../theme"

ScrollBar {
    policy: size < 1 ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
    height: Skin.sizes.stroke
    padding: 0

    contentItem: Rectangle {
        radius: Skin.radius.sm
        color: Skin.colors.muted
        opacity: 0.6
    }
}
