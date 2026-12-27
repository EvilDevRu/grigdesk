pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

// Вопрос управляет выбором через общий черновик. У всей строки одна
// область нажатия и одно состояние для мыши, клавиатуры и экранного диктора.
DeskButton {
    id: option

    property bool multiple: false
    property string explanation: ""

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    verticalPadding: Skin.space.sm
    implicitHeight: Math.max(Skin.sizes.button, captions.implicitHeight + topPadding + bottomPadding)
    flatStyle: true
    ink: selected ? Skin.colors.accent : Skin.colors.ink
    Accessible.role: multiple ? Accessible.CheckBox : Accessible.RadioButton
    Accessible.description: explanation
    Accessible.checkable: true
    Accessible.checked: selected

    contentItem: RowLayout {
        spacing: Skin.space.md

        Rectangle {
            Layout.alignment: option.explanation ? Qt.AlignTop : Qt.AlignVCenter
            Layout.topMargin: option.explanation ? Skin.space.hairline : 0
            implicitWidth: Skin.sizes.iconSmall
            implicitHeight: implicitWidth
            radius: option.multiple ? Skin.radius.sm : width / 2
            color: option.selected && option.multiple ? Skin.colors.accent : "transparent"
            border.color: option.selected ? Skin.colors.accent : Skin.colors.muted
            border.width: Skin.sizes.stroke

            Rectangle {
                anchors.centerIn: parent
                visible: option.selected && !option.multiple
                width: parent.width / 2
                height: width
                radius: width / 2
                color: Skin.colors.accent
            }
            Glyph {
                anchors.centerIn: parent
                visible: option.selected && option.multiple
                name: "check"
                ink: Skin.colors.accentInk
                size: Skin.sizes.iconDetail
                strokeWidth: Skin.sizes.strongStroke
            }
        }
        Column {
            id: captions

            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: Math.max(title.implicitWidth, note.implicitWidth)
            spacing: Skin.space.micro

            Caption {
                id: title
                width: captions.width
                text: option.text
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                color: option.ink
                font.weight: option.explanation ? Skin.text.strong
                    : option.selected ? Skin.text.medium : Skin.text.regular
            }
            Caption {
                id: note
                width: captions.width
                visible: !!text
                text: option.explanation
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                color: Skin.colors.soft
                font.pixelSize: Skin.text.caption
            }
        }
    }
}
