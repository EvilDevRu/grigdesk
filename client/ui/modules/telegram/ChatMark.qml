import QtQuick
import "../../components"
import "../../theme"

Rectangle {
    id: mark
    required property var entry
    readonly property var tints: [Skin.colors.accents[1], Skin.colors.ok, Skin.colors.accent,
        Skin.colors.pending, Skin.colors.accents[4]]
    readonly property color tint: entry?.thread ? Skin.colors.accent
        : tints[(entry?.position || 0) % tints.length] || Skin.colors.ok
    implicitWidth: Skin.sizes.avatar
    implicitHeight: implicitWidth
    radius: Skin.radius.card
    color: Qt.alpha(tint, 0.14)

    Glyph {
        name: mark.entry?.thread ? "topic" : mark.entry?.forum ? "allProjects"
            : mark.entry?.chat?.type === "private" ? "person" : mark.entry?.type && !mark.entry?.rule
                ? "chat" : "folder"
        ink: mark.tint
        size: Skin.sizes.iconTitle
        anchors.centerIn: parent
    }
}
