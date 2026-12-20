pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../theme"

ComboBox {
    id: box
    required property string label
    required property var items
    required property string value
    signal picked(string id)

    model: items || []
    textRole: "label"
    valueRole: "id"
    currentIndex: model.findIndex(item => item.id === value)
    displayText: currentIndex < 0 ? (value || "—") : currentText
    onActivated: index => picked(model[index].id)
    Accessible.name: label
    implicitHeight: Skin.field
    implicitWidth: 188
    leftPadding: 12
    rightPadding: 32
    contentItem: Caption {
        text: box.displayText
        color: box.enabled ? Skin.ink : Skin.muted
    }
    indicator: Glyph {
        name: "arrow"
        anchors.right: parent.right
        anchors.rightMargin: 9
        anchors.verticalCenter: parent.verticalCenter
    }
    background: Rectangle {
        color: box.hovered ? Skin.hover : Skin.base
        radius: 8
        border.color: box.visualFocus || box.popup.opened ? Skin.accent : Skin.line
    }
    popup: Popup {
        y: box.height + 4
        width: box.width
        implicitHeight: Math.min(contentItem.implicitHeight + 10, 260)
        padding: 5
        margins: 8
        background: Rectangle {
            color: Skin.side
            border.color: Skin.line
            radius: 9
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
        width: box.width - 10
        height: box.height
        contentItem: Caption {
            text: entry.modelData.label
            color: entry.index === box.currentIndex ? Skin.accent : Skin.ink
        }
        background: Rectangle {
            color: entry.hovered || entry.index === box.highlightedIndex ? Skin.hover : "transparent"
            radius: 6
        }
    }
}
