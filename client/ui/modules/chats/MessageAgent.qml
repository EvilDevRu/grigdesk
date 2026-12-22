pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

RowLayout {
    id: author
    required property var message
    readonly property var labels: message.desk.labels
    readonly property var catalog: message.desk.catalog
    readonly property bool system: message.role !== "assistant" && message.role !== "error"
    readonly property bool failed: message.role === "error"
    readonly property string modelId: message.modelName || message.actualModel
    readonly property var model: catalog.chatModel(message.provider, modelId)
    readonly property string provider: message.provider || model?.provider || ""
    readonly property string title: model?.providerName || icon.mark?.name || provider || labels.assistant
    readonly property string modelLabel: model?.name || modelId
    readonly property color ink: failed ? Skin.colors.warn : system ? Skin.colors.muted : icon.ink
    readonly property int tile: message.narrow ? Skin.sizes.avatarRow : Skin.sizes.avatar

    spacing: Skin.space.lg

    Rectangle {
        implicitWidth: author.tile
        implicitHeight: author.tile
        color: Qt.alpha(author.ink, 0.1)
        radius: Skin.radius.avatar(width)
        border.color: Qt.alpha(author.ink, 0.17)
        ProviderIcon {
            id: icon
            objectName: "messageProvider-" + author.message.index
            visible: !author.system && (!author.failed || !!author.provider)
            anchors.centerIn: parent
            provider: author.provider
            providerColor: author.model?.providerColor || ""
            size: author.message.narrow ? Skin.sizes.avatarGroup : Skin.sizes.avatarSmall
        }
        Glyph {
            visible: !icon.visible
            anchors.centerIn: parent
            name: author.failed ? "alert" : "chat"
            ink: author.ink
        }
    }
    Caption {
        objectName: "messageAuthor-" + author.message.index
        Layout.maximumWidth: author.message.width * (author.modelLabel ? 0.44 : 0.7)
        text: author.system ? author.labels.chatSystem
            : author.failed && !author.provider ? author.labels.chatError : author.title
        color: author.failed ? Skin.colors.warn : Skin.colors.ink
        font.pixelSize: Skin.text.brand
        font.weight: Skin.text.bold
    }
    Caption {
        objectName: "messageModel-" + author.message.index
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: author.modelLabel !== author.title ? author.modelLabel : ""
        color: Skin.colors.muted
        font.pixelSize: Skin.text.body
    }
    MessageCopy {
        visible: !!author.message.text && !author.message.latest
        opacity: author.message.hovering || Skin.touch || visualFocus || hovered ? 1 : 0
        desk: author.message.desk
        source: author.message.text
    }
    DeskButton {
        visible: !!author.message.text && !author.message.latest && author.message.role === "assistant"
            && !author.message.desk.selected?.archived && !author.message.desk.session.posting
        opacity: author.message.hovering || Skin.touch || visualFocus || hovered ? 1 : 0
        implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatarSmall
        flatStyle: true
        symbol: "reply"
        iconSize: Skin.sizes.iconSmall
        description: author.labels.chatReply
        onClicked: author.message.reply(author.message.text)
    }
    Caption {
        visible: author.message.stamp
        text: Format.time(author.message.sentAt)
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
    }
}
