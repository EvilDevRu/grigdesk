import QtQuick
import QtQuick.Controls.Basic
import "../theme"

TextField {
    id: field
    required property string clearLabel
    property real cornerRadius: Skin.radius.field
    property bool invalid: false
    property bool searchIcon: true
    property bool busy: false
    property bool clearOnEscape: searchIcon
    property string fullHint: ""
    property string shortHint: ""

    signal cleared()

    implicitHeight: Skin.sizes.field
    leftPadding: searchIcon ? Skin.space.lg * 3 : Skin.space.lg
    rightPadding: clearButton.visible ? clearButton.width + Skin.space.tiny : Skin.space.lg
    maximumLength: 256
    selectByMouse: true
    color: Skin.colors.ink
    placeholderTextColor: Skin.colors.muted
    selectionColor: Skin.colors.accent
    selectedTextColor: Skin.colors.accentInk
    placeholderText: shortHint && hintWidth.advanceWidth > width - leftPadding - rightPadding
        ? shortHint : fullHint
    Accessible.name: fullHint || placeholderText
    TextMetrics {
        id: hintWidth
        text: field.fullHint
        font: field.font
    }
    background: FieldSurface {
        focused: field.activeFocus
        invalid: field.invalid
        radius: field.cornerRadius
    }
    Glyph {
        id: icon
        objectName: field.objectName + "-icon"
        visible: field.searchIcon
        anchors.verticalCenter: parent.verticalCenter
        x: Skin.space.itemInset
        name: field.busy ? "loader" : "search"
        size: Skin.sizes.iconSmall
        ink: field.busy ? Skin.colors.accent : Skin.colors.muted
        RotationAnimation on rotation {
            running: icon.visible && field.busy && Skin.motion.spin > 0
            from: 0
            to: 360
            duration: Skin.motion.spin
            loops: Animation.Infinite
            onStopped: icon.rotation = 0
        }
    }
    DeskButton {
        id: clearButton
        objectName: field.objectName + "-clear"
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        width: height
        symbol: "close"
        description: field.clearLabel
        visible: !field.readOnly && field.text.length > 0
        flatStyle: true
        background: ActionSurface {
            control: clearButton
            highlighted: false
        }
        onClicked: {
            field.clear()
            field.cleared()
        }
    }
    Keys.onEscapePressed: event => {
        if (!clearOnEscape) {
            event.accepted = false
        } else if (text) {
            clear()
        } else {
            focus = false
        }
    }
}
