pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Flow {
    id: chips
    required property var files
    spacing: Skin.space.sm

    Repeater {
        model: chips.files
        delegate: Rectangle {
            id: file
            required property string fileName

            width: Math.min(chips.width, contents.implicitWidth + Skin.space.xxl)
            height: contents.implicitHeight + 2 * Skin.space.sm
            border.color: Skin.colors.line
            radius: Skin.radius.md
            color: Skin.colors.side
            RowLayout {
                id: contents
                anchors.centerIn: parent
                width: Math.max(0, parent.width - Skin.space.xxl)
                spacing: Skin.space.sm
                Glyph {
                    name: /\.(png|jpe?g|gif|webp)$/i.test(file.fileName) ? "image"
                        : /\.(csv|xlsx?|tsv)$/i.test(file.fileName) ? "tableGrid" : "file"
                    ink: Skin.colors.accent
                    size: Skin.sizes.iconSmall
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: file.fileName
                    color: Skin.colors.soft
                    font.pixelSize: Skin.text.caption
                    elide: Text.ElideNone
                    wrapMode: Text.Wrap
                }
            }
        }
    }
}
