pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../theme"

// Общая карточка списка и тоста. Участок для клика лежит под содержимым,
// поэтому кнопки решения никогда не вызывают закрытие по клику на фон.
FocusScope {
    id: card

    required property string title
    required property string subtitle
    required property string message
    required property string symbol
    required property color tone
    required property bool toast
    required property string closeLabel
    property bool busy: false
    property alias actions: footer.data

    signal dismiss()
    signal inspect()

    implicitHeight: body.implicitHeight + 2 * Skin.space.lg
    Accessible.role: Accessible.AlertMessage
    Accessible.name: [title, subtitle, message].join(" · ")

    HoverHandler {
        id: hover
    }
    Timer {
        interval: Skin.motion.toast
        running: card.toast && card.visible && card.Window.active && !card.busy
            && !hover.hovered && !card.activeFocus
        onTriggered: card.dismiss()
    }

    Rectangle {
        anchors.fill: parent
        color: Skin.colors.panel
        radius: Skin.radius.notice
        border.color: Qt.alpha(card.tone, card.toast || hover.hovered ? 0.62 : 0.24)
    }
    MouseArea {
        anchors.fill: parent
        cursorShape: Qt.PointingHandCursor
        onClicked: card.toast ? card.dismiss() : card.inspect()
    }
    ColumnLayout {
        id: body
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Skin.space.lg
        spacing: Skin.space.md

        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Glyph {
                name: card.symbol
                ink: card.tone
                size: Skin.sizes.iconTitle
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: Skin.space.micro
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: card.title
                    maximumLineCount: 1
                    font.weight: Skin.text.strong
                    font.pixelSize: Skin.text.label
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: card.subtitle
                    maximumLineCount: 1
                    color: card.tone
                    font.pixelSize: Skin.text.caption
                }
            }
            DeskButton {
                visible: card.toast
                symbol: "close"
                description: card.closeLabel
                flatStyle: true
                onClicked: card.dismiss()
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: !!text
            text: card.message
            color: Skin.colors.soft
            wrapMode: Text.Wrap
            maximumLineCount: 3
        }
        RowLayout {
            id: footer
            Layout.fillWidth: true
            spacing: Skin.space.md
        }
    }
}
