import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Sheet {
    id: popup

    required property var pane
    required property string title
    property alias body: content.data
    property string verb: ""
    property string reject: pane.labels.cancel
    property bool allowed: true
    property bool dismissWhileBusy: false
    readonly property var actions: pane.actions
    readonly property var labels: pane.labels
    signal proceed()
    signal dismiss()

    targetWidth: Skin.sizes.usageWidth
    targetHeight: Math.min(Skin.sizes.settingsHeight, layout.implicitHeight + 2 * padding)
    closePolicy: Popup.NoAutoClose

    onAboutToShow: {
        actions.error = ""
        actions.dialog = popup
        scroll.contentY = 0
    }

    onClosed: {
        if (actions.dialog === popup) {
            actions.dialog = null
            actions.error = ""
        }
    }

    Shortcut {
        sequences: Commands.back.concat([Commands.cancelKey])
        enabled: popup.visible && (!popup.actions.busy || popup.dismissWhileBusy)
            && !popup.actions.confirmation.visible
        onActivated: popup.dismiss()
    }
    contentItem: ColumnLayout {
        id: layout
        spacing: Skin.space.xl

        Caption {
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: popup.title
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
        }
        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: content.implicitHeight
            contentHeight: content.implicitHeight
            contentWidth: width
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}

            ColumnLayout {
                id: content
                width: scroll.width
                spacing: Skin.space.lg
                enabled: !popup.actions.busy
            }
        }
        Caption {
            visible: !!popup.actions.error
            Layout.fillWidth: true
            text: visible ? popup.labels[popup.actions.error] || popup.labels.invalid : ""
            wrapMode: Text.Wrap
            color: Skin.colors.warn
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "settingsDialogCancel"
                visible: !!popup.reject
                enabled: !popup.actions.busy || popup.dismissWhileBusy
                text: popup.reject
                onClicked: popup.dismiss()
            }
            DeskButton {
                objectName: "settingsDialogProceed"
                visible: !!popup.verb
                Layout.maximumWidth: popup.availableWidth - Skin.sizes.narrowField
                primary: true
                enabled: popup.allowed && !popup.actions.busy
                text: popup.actions.busy ? popup.labels.prefBusy : popup.verb
                onClicked: popup.proceed()
            }
        }
    }
}
