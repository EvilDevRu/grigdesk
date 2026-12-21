pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: area
    required property var session
    signal browse()

    implicitHeight: Skin.sizes.videoDrop
    color: drop.containsDrag ? Skin.colors.active : Skin.colors.side
    radius: Skin.radius.card
    border.width: Skin.sizes.border
    border.color: drop.containsDrag ? Skin.colors.accent : Qt.alpha(Skin.colors.accent, 0.38)

    DropArea {
        id: drop
        anchors.fill: parent
        enabled: area.session.queue.editable
        onEntered: drag => drag.accepted = drag.hasUrls
        onDropped: drop => {
            if (drop.hasUrls) {
                area.session.queue.inspect(drop.urls)
                drop.accept(Qt.CopyAction)
            }
        }
    }

    ColumnLayout {
        anchors.centerIn: parent
        width: parent.width - Skin.space.xl * 2
        spacing: Skin.space.lg
        Glyph {
            Layout.alignment: Qt.AlignHCenter
            name: "upload"
            ink: Skin.colors.accent
            size: Skin.sizes.machineIcon
        }
        Caption {
            Layout.fillWidth: true
            horizontalAlignment: Text.AlignHCenter
            wrapMode: Text.Wrap
            text: Skin.touch ? area.session.labels.videoNoSelection : area.session.labels.videoDrop
            font.pixelSize: Skin.text.compactTitle
            font.weight: Skin.text.strong
        }
        Caption {
            Layout.alignment: Qt.AlignHCenter
            text: area.session.labels.videoLimit
            color: Skin.colors.muted
        }
        DeskButton {
            objectName: "videoBrowse"
            Layout.alignment: Qt.AlignHCenter
            symbol: "folder"
            text: area.session.queue.inspecting
                ? area.session.labels.loading : area.session.labels.videoBrowse
            enabled: area.session.queue.editable
            onClicked: area.browse()
        }
    }
}
