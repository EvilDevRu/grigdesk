pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

AbstractButton {
    id: header
    required property var catalog
    required property var group
    readonly property var pane: catalog.pane
    readonly property string title: group.key || pane.labels.dockerStandalone

    objectName: "docker-group-" + group.key
    Accessible.name: title + " · " + pane.fmt.group(group.all)
    onClicked: catalog.toggle(group.key)
    background: ActionSurface {
        control: header
        idle: Skin.colors.side
        radius: 0
        Separator {
            anchors.bottom: parent.bottom
            width: parent.width
        }
    }
    contentItem: RowLayout {
        spacing: Skin.space.md
        Glyph {
            Layout.leftMargin: header.catalog.inset - Skin.space.micro
            name: "arrow"
            size: Skin.sizes.iconDetail
            rotation: header.group.closed ? -90 : 0
        }
        Glyph {
            name: "layers"
            size: Skin.sizes.iconButton
        }
        Caption {
            Layout.minimumWidth: 0
            text: header.title
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.strong
        }
        Caption {
            text: header.pane.fmt.group(header.group.all, header.catalog.compact)
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Item {
            Layout.fillWidth: true
        }
        DeskButton {
            objectName: "docker-project-" + header.group.key
            visible: !!header.group.key
            Layout.rightMargin: header.catalog.inset
            flatStyle: true
            symbol: "more"
            description: header.pane.labels.dockerActions.replace("{name}", () => header.title)
            enabled: header.pane.writable
            onClicked: header.pane.actions.project(this, header.group)
        }
    }
}
