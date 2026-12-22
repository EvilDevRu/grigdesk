pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: picture
    required property var desk
    required property var part
    readonly property var labels: desk.labels
    property url resource
    property bool deferred: !!part.deferred
    readonly property bool pending: deferred && !!resource.toString()
    readonly property bool ready: preview.status === Image.Ready
        && (preview.sourceSize.width > 1 || preview.sourceSize.height > 1)
    readonly property string title: part.alt
        || (ready || pending ? labels.chatImage : labels.chatImageMissing)

    objectName: "messageImage"
    implicitHeight: frame.height + footer.implicitHeight + 2 * Skin.space.sm
    radius: Skin.radius.card
    border.color: Skin.colors.line
    color: Skin.colors.side

    Component.onCompleted: {
        resource = desk.readers.history.chatImage(picture, desk.chatId, part.path)
    }

    Item {
        id: frame
        width: parent.width
        height: picture.ready ? Math.min(Skin.sizes.chatImage,
            preview.sourceSize.height * Math.min(1, width / preview.sourceSize.width)) : 0
        Image {
            id: preview
            parent: viewer.visible ? canvas : frame
            anchors.fill: parent
            visible: picture.ready
            source: picture.deferred ? "" : picture.resource
            asynchronous: true
            cache: false
            fillMode: Image.PreserveAspectFit
            Accessible.name: picture.title
        }
        HoverHandler {
            cursorShape: Qt.PointingHandCursor
        }
        TapHandler {
            onTapped: viewer.open()
        }
    }

    RowLayout {
        id: footer
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.leftMargin: Skin.space.lg
        anchors.rightMargin: Skin.space.md
        anchors.top: frame.bottom
        anchors.topMargin: Skin.space.sm
        spacing: Skin.space.md
        Glyph {
            name: "image"
            ink: Skin.colors.muted
            size: Skin.sizes.iconSmall
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: preview.status === Image.Loading ? picture.labels.loading : picture.title
            color: Skin.colors.soft
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        DeskButton {
            objectName: picture.pending ? "chatLoadImage" : ""
            visible: picture.pending
            flatStyle: true
            text: picture.labels.chatImageLoad
            symbol: "download"
            onClicked: picture.deferred = false
        }
        DeskButton {
            objectName: "chatOpenImage"
            visible: picture.ready
            flatStyle: true
            description: picture.labels.chatImageOpen
            symbol: "expand"
            onClicked: viewer.open()
        }
    }

    Sheet {
        id: viewer
        targetWidth: Math.max(0, availableWidthUnits - Skin.space.gutter)
        targetHeight: Math.max(0, availableHeightUnits - Skin.space.gutter)
        contentItem: ColumnLayout {
            spacing: Skin.space.md
            RowLayout {
                Layout.fillWidth: true
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: picture.title
                    font.weight: Skin.text.strong
                    font.pixelSize: Skin.text.brand
                }
                DeskButton {
                    objectName: "chatCloseImage"
                    flatStyle: true
                    description: picture.labels.close
                    symbol: "close"
                    onClicked: viewer.close()
                }
            }
            Item {
                id: canvas
                Layout.fillWidth: true
                Layout.fillHeight: true
            }
        }
    }
}
