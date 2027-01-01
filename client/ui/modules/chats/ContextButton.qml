import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: button
    required property var desk
    required property bool brief
    property bool iconOnly: false
    readonly property var session: desk.session
    readonly property var dialog: desk.contextDialog
    readonly property string title: desk.labels.context + " " + session.contextPercent
    objectName: "context"
    implicitHeight: Skin.sizes.button
    horizontalPadding: iconOnly ? (implicitHeight - Skin.sizes.icon) / 2
        : brief ? Skin.space.xs : Skin.space.md
    Accessible.name: session.compacting ? desk.labels.chatTurnCompact : title
    Accessible.description: (dialog.canChange ? desk.labels.compact + "\n" : "") + desk.labels.contextDetails
    ToolTip.text: Accessible.name + (session.compacting ? "" : "\n" + Accessible.description)
    ToolTip.visible: hovered && !dialog.visible && !dialog.prompt.visible
    ToolTip.delay: Skin.motion.hint

    onClicked: dialog.request("compact")
    onPressAndHold: dialog.show()
    Keys.onMenuPressed: dialog.show()
    TapHandler {
        acceptedButtons: Qt.RightButton
        onTapped: button.dialog.show()
    }

    background: ActionSurface {
        control: button
        radius: Skin.radius.choice
    }
    contentItem: RowLayout {
        spacing: Skin.space.tool
        ContextRing {
            objectName: "contextRing"
            session: button.session
        }
        Caption {
            visible: !button.iconOnly
            font.pixelSize: Skin.text.caption
            text: button.brief ? button.session.contextPercent : button.title
            color: button.session.compacting ? Skin.colors.accent
                : button.session.nearLimit ? Skin.colors.warn : Skin.colors.muted
        }
    }
}
