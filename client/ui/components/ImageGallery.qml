import QtQuick
import QtQuick.Layouts
import "../theme"

/**
 * Панель-галерея изображений без модального слоя: кадры списка, стрелки,
 * счётчик и закрытие. Маленький кадр показывается в исходном размере,
 * большой вписывается в панель с сохранением пропорций. Список задаёт
 * владелец, поэтому панель переиспользуется для любых наборов картинок.
 */
Rectangle {
    id: gallery
    property var images: []
    property int index: 0
    required property var labels
    readonly property var current: images[index] || ({})
    signal closed()

    objectName: "imageGallery"
    implicitHeight: Skin.sizes.imageGallery
    radius: Skin.radius.card
    border.color: Skin.colors.line
    color: Skin.colors.side
    clip: true

    onVisibleChanged: {
        if (visible) {
            forceActiveFocus()
        }
    }
    onImagesChanged: {
        if (!images.length) {
            if (visible) {
                gallery.closed()
            }

            return
        }

        index = Math.max(0, Math.min(index, images.length - 1))
    }
    Keys.onPressed: event => {
        if (event.key === Qt.Key_Left) {
            index = Math.max(0, index - 1)
            event.accepted = true
        } else if (event.key === Qt.Key_Right) {
            index = Math.min(images.length - 1, index + 1)
            event.accepted = true
        } else if (event.key === Qt.Key_Escape) {
            gallery.closed()
            event.accepted = true
        }
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Skin.space.sm
        spacing: Skin.space.sm
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Glyph {
                name: "image"
                ink: Skin.colors.muted
                size: Skin.sizes.iconSmall
            }
            Caption {
                objectName: "galleryName"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: gallery.current.name || ""
                color: Skin.colors.soft
                font.weight: Skin.text.strong
            }
            Caption {
                objectName: "galleryCount"
                visible: gallery.images.length > 1
                text: (gallery.index + 1) + " / " + gallery.images.length
                color: Skin.colors.muted
            }
            DeskButton {
                objectName: "galleryPrev"
                visible: gallery.images.length > 1
                flatStyle: true
                symbol: "left"
                description: gallery.labels.previous
                enabled: gallery.index > 0
                onClicked: {
                    gallery.index = Math.max(0, gallery.index - 1)
                    gallery.forceActiveFocus()
                }
            }
            DeskButton {
                objectName: "galleryNext"
                visible: gallery.images.length > 1
                flatStyle: true
                symbol: "right"
                description: gallery.labels.next
                enabled: gallery.index < gallery.images.length - 1
                onClicked: {
                    gallery.index = Math.min(gallery.images.length - 1, gallery.index + 1)
                    gallery.forceActiveFocus()
                }
            }
            DeskButton {
                objectName: "galleryClose"
                flatStyle: true
                symbol: "close"
                description: gallery.labels.close
                onClicked: gallery.closed()
            }
        }
        Item {
            id: canvas
            Layout.fillWidth: true
            Layout.fillHeight: true
            Image {
                id: picture
                objectName: "galleryImage"
                property real frameWidth: 0
                property real frameHeight: 0
                readonly property real fit: frameWidth > 0
                    ? Math.min(1, canvas.width / frameWidth, canvas.height / frameHeight) : 1
                anchors.centerIn: parent
                width: frameWidth > 0 ? frameWidth * fit : implicitWidth
                height: frameHeight > 0 ? frameHeight * fit : implicitHeight
                source: gallery.current.source || ""
                sourceSize: Qt.size(Skin.sizes.imagePreview, Skin.sizes.imagePreview)
                fillMode: Image.Stretch
                asynchronous: true
                cache: false
                Accessible.name: gallery.current.name || ""
                // implicitWidth после загрузки — реальный кадр декодирования,
                // sourceSize остаётся запрошенным пределом и для масштаба не годится.
                onStatusChanged: {
                    if (status === Image.Ready) {
                        frameWidth = implicitWidth
                        frameHeight = implicitHeight
                    } else {
                        frameWidth = 0
                        frameHeight = 0
                    }
                }
            }
            Caption {
                anchors.centerIn: parent
                visible: picture.status === Image.Loading
                text: gallery.labels.loading
                color: Skin.colors.muted
            }
            Caption {
                anchors.centerIn: parent
                visible: picture.status === Image.Error
                text: gallery.labels.chatImageMissing
                color: Skin.colors.muted
            }
        }
    }
}