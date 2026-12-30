pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../theme"

ComboBox {
    id: box
    required property string label
    required property var items
    required property string value
    property real cornerRadius: Skin.radius.choice
    property bool flatStyle: false
    signal picked(string id)

    model: items || []
    textRole: "label"
    valueRole: "id"
    currentIndex: model.findIndex(item => item.id === value)
    displayText: currentIndex < 0 ? (value || "—") : currentText
    onActivated: index => picked(model[index].id)
    Accessible.name: label
    implicitHeight: flatStyle ? Skin.sizes.button : Skin.sizes.field
    implicitWidth: Skin.sizes.choiceWidth
    leftPadding: flatStyle ? Skin.space.sm : Skin.space.lg
    rightPadding: flatStyle ? Skin.space.section : Skin.space.gutter
    contentItem: Caption {
        text: box.displayText
        color: !box.enabled ? Skin.colors.muted : box.flatStyle ? Skin.colors.soft : Skin.colors.ink
    }
    indicator: Glyph {
        name: "arrow"
        size: box.flatStyle ? Skin.sizes.iconDetail : Skin.sizes.icon
        ink: box.flatStyle ? Skin.colors.muted : Skin.colors.soft
        anchors.right: parent.right
        anchors.rightMargin: box.flatStyle ? Skin.space.xs : Skin.space.inlineGap
        anchors.verticalCenter: parent.verticalCenter
    }
    background: FieldSurface {
        highlighted: box.hovered
        radius: box.cornerRadius
        focused: box.visualFocus || box.popup.opened
        color: highlighted ? Skin.colors.hover : box.flatStyle ? "transparent" : Skin.colors.base
        border.width: box.flatStyle && !focused ? 0 : Skin.sizes.border
    }
    popup: Popup {
        y: box.height + Skin.space.xs
        width: box.flatStyle ? Math.max(box.width, box.implicitWidth) : box.width
        implicitHeight: Math.min(contentItem.implicitHeight + padding * 2, Skin.sizes.choicePopupMaxHeight)
        padding: Skin.space.tool
        margins: Skin.space.md
        background: PopupSurface {
            radius: Skin.radius.menu
        }
        contentItem: ListView {
            clip: true
            implicitHeight: contentHeight
            currentIndex: box.highlightedIndex
            model: box.popup.visible ? box.delegateModel : null
            ScrollBar.vertical: ScrollBar {}
        }
    }
    delegate: ItemDelegate {
        id: entry
        required property int index
        required property var modelData
        width: box.popup.availableWidth
        height: box.height
        contentItem: Caption {
            text: entry.modelData.label
            color: entry.index === box.currentIndex ? Skin.colors.accent : Skin.colors.ink
        }
        background: ActionSurface {
            control: entry
            highlighted: entry.hovered || entry.index === box.highlightedIndex
            radius: Skin.radius.menuItem
        }
    }
}
