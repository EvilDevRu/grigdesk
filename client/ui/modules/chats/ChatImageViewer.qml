pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

// Отдельный экран в колонке разговора. Изображение остаётся собственностью
// делегата ленты и на время просмотра меняет только визуального родителя.
FocusScope {
    id: viewer
    required property var labels
    property Image frame: null
    readonly property alias surface: surface
    readonly property real fit: frame && frame.sourceSize.width > 0 && frame.sourceSize.height > 0
        ? Math.min(1, viewport.width / frame.sourceSize.width, viewport.height / frame.sourceSize.height) : 1
    readonly property real limit: Math.max(8, 1 / Math.max(fit, 0.001))
    property real zoom: 1
    property point offset: Qt.point(0, 0)

    objectName: "chatImageViewer"
    visible: !!frame

    function close() {
        frame = null
    }

    function reset() {
        zoom = 1
        offset = Qt.point(0, 0)
    }

    // Перемещение разрешено только по осям, где кадр выходит за границы
    // экрана. В остальных направлениях картинка остаётся по центру.
    function moveTo(x, y) {
        const dx = Math.max(0, (surface.width - viewport.width) / 2)
        const dy = Math.max(0, (surface.height - viewport.height) / 2)

        offset = Qt.point(Math.max(-dx, Math.min(dx, x)), Math.max(-dy, Math.min(dy, y)))
    }

    // Сохраняем точку картинки под курсором или между пальцами. При движении
    // обоих пальцев заодно с масштабом меняется и центр жеста.
    function zoomAt(value, point = viewport.center, previous = point) {
        const next = Math.max(1, Math.min(limit, value))
        const ratio = next / zoom
        const center = viewport.center
        const x = point.x - center.x - ratio * (previous.x - center.x - offset.x)
        const y = point.y - center.y - ratio * (previous.y - center.y - offset.y)

        zoom = next
        moveTo(x, y)
    }

    onFrameChanged: {
        reset()

        if (frame) {
            forceActiveFocus()
            InputMethod.hide()
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.margins: Skin.space.sm
            spacing: Skin.space.xs
            DeskButton {
                objectName: "chatCloseImage"
                symbol: "left"
                flatStyle: true
                description: viewer.labels.panelBack
                onClicked: viewer.close()
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: viewer.frame?.Accessible.name || viewer.labels.chatImage
                color: Skin.colors.soft
            }
            DeskButton {
                objectName: "chatZoomOut"
                symbol: "minus"
                flatStyle: true
                description: viewer.labels.chatImageZoomOut
                enabled: viewer.zoom > 1
                onClicked: viewer.zoomAt(viewer.zoom / 1.5)
            }
            DeskButton {
                objectName: "chatZoomReset"
                text: Math.round(viewer.fit * viewer.zoom * 100) + "%"
                flatStyle: true
                description: viewer.labels.chatImageFit
                onClicked: viewer.reset()
            }
            DeskButton {
                objectName: "chatZoomIn"
                symbol: "plus"
                flatStyle: true
                description: viewer.labels.chatImageZoomIn
                enabled: viewer.zoom < viewer.limit
                onClicked: viewer.zoomAt(viewer.zoom * 1.5)
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        Item {
            id: viewport
            objectName: "chatImageViewport"
            Layout.fillWidth: true
            Layout.fillHeight: true
            readonly property point center: Qt.point(width / 2, height / 2)
            clip: true
            onWidthChanged: viewer.reset()
            onHeightChanged: viewer.reset()

            Item {
                id: surface
                width: (viewer.frame?.sourceSize.width || 0) * viewer.fit * viewer.zoom
                height: (viewer.frame?.sourceSize.height || 0) * viewer.fit * viewer.zoom
                x: (viewport.width - width) / 2 + viewer.offset.x
                y: (viewport.height - height) / 2 + viewer.offset.y
            }
            PinchHandler {
                id: pinch
                target: null
                property real startZoom
                property point previousCenter
                onActiveChanged: {
                    startZoom = viewer.zoom
                    previousCenter = centroid.position
                }
                onUpdated: {
                    if (active) {
                        viewer.zoomAt(startZoom * activeScale, centroid.position, previousCenter)
                        previousCenter = centroid.position
                    }
                }
            }
            DragHandler {
                id: drag
                target: null
                enabled: !pinch.active && viewer.zoom > 1
                property point start
                onActiveChanged: start = viewer.offset
                onActiveTranslationChanged: {
                    if (active) {
                        viewer.moveTo(start.x + activeTranslation.x, start.y + activeTranslation.y)
                    }
                }
            }
            HoverHandler {
                cursorShape: drag.active ? Qt.ClosedHandCursor
                    : viewer.zoom > 1 ? Qt.OpenHandCursor : Qt.ArrowCursor
            }
            WheelHandler {
                target: null
                acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
                onWheel: event => {
                    const delta = event.angleDelta.y || event.pixelDelta.y

                    viewer.zoomAt(viewer.zoom * Math.pow(1.25, delta / 120), Qt.point(event.x, event.y))
                    event.accepted = true
                }
            }
            TapHandler {
                onDoubleTapped: point => viewer.zoomAt(viewer.zoom > 1 ? 1 : 2, point.position)
            }
        }
    }
}
