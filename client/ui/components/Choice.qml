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
    signal picked(string id)

    model: items || []
    textRole: "label"
    valueRole: "id"
    currentIndex: model.findIndex(item => item.id === value)
    displayText: currentIndex < 0 ? (value || "—") : currentText
    onActivated: index => picked(model[index].id)
    Accessible.name: label
    implicitHeight: Skin.sizes.field
    implicitWidth: Skin.sizes.choiceWidth
    leftPadding: Skin.space.lg
    rightPadding: Skin.space.gutter
    contentItem: Caption {
        text: box.displayText
        color: box.enabled ? Skin.colors.ink : Skin.colors.muted
    }
    indicator: Glyph {
        name: "arrow"
        anchors.right: parent.right
        anchors.rightMargin: Skin.space.inlineGap
        anchors.verticalCenter: parent.verticalCenter
    }
    background: FieldSurface {
        highlighted: box.hovered
        radius: box.cornerRadius
        focused: box.visualFocus || box.popup.opened
    }
    popup: Popup {
        y: box.height + Skin.space.xs
        width: box.width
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
        width: box.width - box.popup.padding * 2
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
