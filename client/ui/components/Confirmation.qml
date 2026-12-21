import QtQuick
import QtQuick.Layouts
import "../theme"

Sheet {
    id: popup
    required property var labels
    property string title: ""
    property string hint: ""
    property string action: ""
    property var callback: null
    targetWidth: Skin.sizes.taskDetail + Skin.space.gutter * 2
    targetHeight: body.implicitHeight + padding * 2

    // Действие живёт только до закрытия текущего вопроса. Отказ и выход
    // системной кнопкой назад не вызывают сохранённую функцию.
    function ask(question, explanation, accept, proceed) {
        title = question
        hint = explanation
        action = accept
        callback = proceed
        open()
    }

    onClosed: callback = null
    contentItem: ColumnLayout {
        id: body
        spacing: Skin.space.xl
        Caption {
            Layout.fillWidth: true
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
            text: popup.title
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        Flickable {
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: explanation.implicitHeight
            contentHeight: explanation.implicitHeight
            clip: true
            Caption {
                id: explanation
                width: parent.width
                text: popup.hint
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "confirm-cancel"
                text: popup.labels.cancel
                onClicked: popup.close()
            }
            DeskButton {
                objectName: "confirm-accept"
                text: popup.action
                primary: true
                Layout.minimumWidth: 0
                onClicked: {
                    const proceed = popup.callback
                    popup.close()
                    if (proceed) {
                        proceed()
                    }
                }
            }
        }
    }
}
