pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: identity
    required property var task
    required property BoardFeed feed
    property bool project: false
    property int size: Skin.text.caption
    spacing: Skin.space.sm

    SourceMark { sourceInfo: identity.feed.source(identity.task.driver.id) }
    Glyph {
        visible: !!identity.task.driver.error || !identity.task.driver.source
        name: "info"
        ink: Skin.colors.pending
        size: Skin.sizes.iconDetail
    }
    // Длинные названия уступают место номеру задачи и индикаторам.
    // Для очень длинного ключа оставляем видимыми начало и конец.
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: Math.min(implicitWidth, font.pixelSize * 3)
        Layout.maximumWidth: Math.min(implicitWidth, Skin.sizes.narrowField)
        text: identity.task.driver.name
        color: Skin.colors.soft
        font.pixelSize: identity.size
    }
    Caption {
        id: ref
        Layout.fillWidth: true
        Layout.minimumWidth: Math.min(implicitWidth, font.pixelSize * 4)
        Layout.maximumWidth: implicitWidth
        elide: Text.ElideMiddle
        text: identity.task.ref
        color: Skin.colors.muted
        font.pixelSize: identity.size
    }
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: identity.project && identity.task.project ? " ·  " + identity.task.project : ""
        color: Skin.colors.muted
        font.pixelSize: identity.size
    }
}
