pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ListView {
    id: list
    required property var panel
    readonly property var view: panel.view
    objectName: "route-steps"
    clip: true
    boundsBehavior: Flickable.StopAtBounds
    model: view.nodes
    currentIndex: (view.node?.order || 0) - 1
    highlightMoveDuration: 0
    ScrollBar.vertical: ScrollBar {}
    delegate: AbstractButton {
        id: row
        required property int index
        required property var modelData
        readonly property bool chosen: list.view.node?.id === modelData.id
        objectName: "route-row-" + modelData.id
        width: ListView.view.width
        implicitHeight: Skin.sizes.shortRow
        leftPadding: Skin.space.lg
        rightPadding: Skin.space.lg
        Accessible.name: modelData.label + " · " + list.view.executor(modelData)
        Accessible.checked: chosen
        onClicked: {
            list.view.choose(modelData.id)
            if (list.panel.height <= Skin.limits.pipelineTiny + Skin.sizes.heading) {
                list.panel.screen = "stage"
            }
        }
        background: ActionSurface {
            control: row
            selected: row.chosen
            Separator {
                visible: !row.chosen
                anchors.bottom: parent.bottom
                x: Skin.space.lg
                width: parent.width - 2 * x
            }
        }
        contentItem: RowLayout {
            spacing: Skin.space.lg
            Caption {
                text: String(row.index + 1).padStart(2, "0")
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            Glyph {
                name: list.view.symbol(row.modelData)
                ink: list.view.roleTone(row.modelData)
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: row.modelData.label
                font.pixelSize: Skin.text.label
                font.weight: row.chosen ? Skin.text.strong : Skin.text.regular
            }
            Caption {
                text: list.view.executor(row.modelData)
                color: list.view.roleTone(row.modelData)
                font.pixelSize: Skin.text.caption
            }
        }
    }
}
