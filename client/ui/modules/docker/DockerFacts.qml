pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ListView {
    id: facts
    required property var pane
    required property var rows
    readonly property bool slim: width < Skin.limits.dockerSlim

    objectName: "docker-facts"
    model: rows
    boundsBehavior: Flickable.StopAtBounds
    clip: true
    ScrollBar.vertical: ScrollBar {}
    delegate: Item {
        id: record
        required property var modelData
        width: facts.width
        height: field.implicitHeight + Skin.space.lg * 2

        GridLayout {
            id: field
            anchors.verticalCenter: parent.verticalCenter
            x: facts.pane.inset
            width: parent.width - x * 2
            columns: facts.slim ? 1 : 2
            rowSpacing: Skin.space.xs
            columnSpacing: Skin.space.md
            Caption {
                Layout.preferredWidth: Skin.sizes.dockerPorts
                text: record.modelData.label
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: record.modelData.value
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    font.family: Skin.text.mono
                    font.pixelSize: Skin.text.caption
                }
                DeskButton {
                    visible: !!record.modelData.port
                    flatStyle: true
                    symbol: facts.pane.canOpen(facts.pane.selected, record.modelData.port) ? "detach" : "copy"
                    description: (symbol === "copy" ? facts.pane.labels.dockerCopyPort
                        : facts.pane.labels.dockerOpenPort)
                        .replace("{port}", record.modelData.port?.published)
                    onClicked: facts.pane.visit(facts.pane.selected, record.modelData.port)
                }
                DeskButton {
                    visible: !record.modelData.port
                    flatStyle: true
                    symbol: "copy"
                    description: facts.pane.labels.copy
                    onClicked: facts.pane.host.reader.copy(record.modelData.value)
                }
            }
        }
        Separator {
            anchors.bottom: parent.bottom
            width: parent.width
        }
    }
}
