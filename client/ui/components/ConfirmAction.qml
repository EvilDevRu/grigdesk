import QtQuick
import QtQuick.Layouts
import "../theme"

Sheet {
    id: dialog
    required property var labels
    required property string prefix
    property string title: ""
    property string body: ""
    property string action: ""
    property bool destructive: false
    property var callback: null
    targetWidth: Skin.sizes.editorMin + Skin.space.gutter * 2
    targetHeight: Math.min(content.implicitHeight + 2 * padding, Skin.sizes.editorMin)

    /**
     * Повторно используемый диалог получает новую операцию вместе с её описанием.
     * Длинный список файлов всегда начинается с первой строки.
     */
    function show(title, body, action, callback, destructive = false) {
        dialog.title = title
        dialog.body = body
        dialog.action = action
        dialog.callback = callback
        dialog.destructive = destructive
        scroll.contentY = 0
        open()
    }
    onClosed: callback = null

    contentItem: ColumnLayout {
        id: content
        spacing: Skin.space.xl
        Caption {
            Layout.fillWidth: true
            text: dialog.title
            font.pixelSize: Skin.text.title
            font.weight: Skin.text.strong
            wrapMode: Text.Wrap
        }
        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: details.implicitHeight
            contentHeight: details.implicitHeight
            clip: true
            Caption {
                id: details
                width: parent.width
                text: dialog.body
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: dialog.prefix + "-cancel"
                text: dialog.labels.cancel
                onClicked: dialog.close()
            }
            DeskButton {
                objectName: dialog.prefix + "-confirm"
                Layout.maximumWidth: dialog.availableWidth - Skin.sizes.narrowField
                text: dialog.action
                primary: true
                primaryColor: dialog.destructive ? Skin.colors.warn : Skin.colors.accent
                onClicked: {
                    const run = dialog.callback
                    dialog.close()
                    run()
                }
            }
        }
    }
}
