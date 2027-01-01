import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../services"
import "../theme"

Button {
    id: button
    property real cornerRadius: Skin.radius.button
    property bool selected: false
    property bool primary: false
    property color primaryColor: Skin.colors.accent
    property color outline: "transparent"
    // При фоновой перепроверке видимой команды сохраняем её яркость.
    // Обработку мыши и клавиатуры по-прежнему определяет enabled.
    property bool refreshing: false
    property bool flatStyle: false
    property color hoverColor: Skin.colors.hover
    property bool dropdown: false
    property bool dropdownOpen: false
    property bool tabStyle: false
    property bool alignLeft: false
    property string symbol: ""
    property bool filledSymbol: false
    property color symbolInk: ink
    // Необязательная миниатюра вместо значка: чипы вложений показывают кадр.
    property url thumbnail: ""
    property int iconSize: Skin.sizes.iconButton
    property int labelWeight: tabStyle ? Skin.text.tab : Skin.text.regular
    readonly property alias labelFont: caption.font
    property string description: text
    property color ink: primary ? Skin.colors.accentInk : selected ? Skin.colors.accent
        : hovered ? Skin.colors.ink : flatStyle ? Skin.colors.muted : Skin.colors.soft

    implicitHeight: Skin.sizes.button
    implicitWidth: text ? contentItem.implicitWidth + leftPadding + rightPadding : implicitHeight
    leftPadding: text ? (flatStyle ? Skin.space.compact : Skin.space.lg) : 0
    rightPadding: leftPadding
    opacity: enabled || refreshing ? 1 : primary ? Skin.sizes.disabledPrimary : Skin.sizes.disabled
    Accessible.name: description
    ToolTip.visible: hovered && description !== text && !!description
    ToolTip.text: Format.tooltip(description)
    ToolTip.delay: Skin.motion.hint

    background: ActionSurface {
        control: button
        refreshing: button.refreshing
        primary: button.primary
        primaryColor: button.primaryColor
        outline: button.outline
        selected: button.selected && !button.tabStyle
        hoverColor: button.hoverColor
        idle: button.flatStyle ? "transparent" : Skin.colors.panel
        radius: button.cornerRadius
        Rectangle {
            visible: button.tabStyle && button.selected
            anchors.bottom: parent.bottom
            x: button.leftPadding
            width: Math.max(0, parent.width - button.leftPadding - button.rightPadding)
            height: Skin.sizes.emphasis
            color: Skin.colors.accent
            radius: Skin.radius.underline
        }
    }
    contentItem: Item {
        implicitWidth: content.implicitWidth
        implicitHeight: content.implicitHeight
        RowLayout {
            id: content
            anchors.verticalCenter: parent.verticalCenter
            x: button.alignLeft ? 0 : (parent.width - width) / 2
            width: Math.min(implicitWidth, parent.width)
            spacing: Skin.space.sm
            Item {
                id: thumb
                visible: !!button.thumbnail.toString() && thumbPicture.status === Image.Ready
                implicitWidth: button.iconSize
                implicitHeight: button.iconSize
                Image {
                    id: thumbPicture
                    objectName: button.thumbnail.toString() ? "deskButtonThumb" : ""
                    anchors.fill: parent
                    source: button.thumbnail
                    sourceSize: Qt.size(button.iconSize * 2, button.iconSize * 2)
                    fillMode: Image.PreserveAspectFit
                    asynchronous: true
                    smooth: true
                }
            }
            Glyph {
                visible: !!button.symbol && !thumb.visible
                name: button.symbol
                size: button.iconSize
                ink: button.symbolInk
                filled: button.filledSymbol
            }
            Caption {
                id: caption
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !!button.text
                text: button.text
                font.pixelSize: button.font.pixelSize
                font.weight: button.labelWeight
                color: button.ink
            }
            Glyph {
                visible: button.dropdown
                name: "arrow"
                rotation: button.dropdownOpen ? 180 : 0
                size: Skin.sizes.iconArrow
                ink: button.ink
            }
        }
    }
}
