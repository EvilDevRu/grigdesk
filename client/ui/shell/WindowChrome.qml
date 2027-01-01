pragma ComponentBehavior: Bound
import QtQuick
import "../components"
import "../theme"

Item {
    id: chrome
    required property Window frame
    required property var labels
    required property bool systemFrame
    required property real barHeight
    property string closeLabel: labels.close

    readonly property bool integrated: Skin.desktopWindowChrome && !systemFrame
    readonly property bool maximized: frame.visibility === Window.Maximized
    readonly property int buttonWidth: width / Skin.zoom < Skin.limits.windowButtons
        ? Skin.sizes.compactWindowButton : Skin.sizes.windowButton
    readonly property int inset: integrated ? controls.implicitWidth : 0
    readonly property real header: Math.round(barHeight * Skin.zoom)
    readonly property int grip: 5
    readonly property int corner: 10

    anchors.fill: parent
    z: 5
    visible: integrated

    // При отмене предпросмотра Qt восстанавливает исходные флаги конкретного окна.
    // На Android привязка ни разу не включается.
    Binding {
        target: chrome.frame
        property: "flags"
        when: chrome.integrated
        value: Qt.Window | Qt.FramelessWindowHint | Qt.WindowMinMaxButtonsHint | Qt.WindowCloseButtonHint
    }

    /**
     * Двойной щелчок и кнопка следуют фактическому состоянию окна.
     * Поэтому изменение размера через клавиатуру или системное меню тоже учитывается.
     */
    function toggleSize() {
        if (maximized || frame.visibility === Window.FullScreen) {
            frame.showNormal()
        } else {
            frame.showMaximized()
        }
    }

    // Подложка принимает только нажатия, которые не забрали кнопки панели.
    // Начало движения после порога оставляет первый щелчок для двойного нажатия.
    MouseArea {
        id: title
        objectName: "windowDrag"
        parent: chrome.parent
        z: -1
        visible: chrome.visible
        width: chrome.width
        height: chrome.header
        acceptedButtons: Qt.LeftButton
        property point origin
        property bool moving: false
        onPressed: mouse => {
            moving = false
            origin = Qt.point(mouse.x, mouse.y)
        }
        onPositionChanged: mouse => {
            const distance = Math.abs(mouse.x - origin.x) + Math.abs(mouse.y - origin.y)
            if (pressed && !moving && distance >= Skin.hints.startDragDistance) {
                moving = true
                chrome.frame.startSystemMove()
            }
        }
        onDoubleClicked: chrome.toggleSize()
    }

    component WindowButton: DeskButton {
        id: button
        property bool closing: false
        readonly property bool emphasized: hovered || down
        width: chrome.buttonWidth
        height: chrome.barHeight
        flatStyle: true
        iconSize: Skin.sizes.iconButton
        ink: closing && emphasized ? Skin.colors.closeInk
            : emphasized || chrome.frame.active ? Skin.colors.ink : Skin.colors.muted
        background: ActionSurface {
            control: button
            radius: 0
            hoverColor: button.closing ? Skin.colors.closeHover : Skin.colors.hover
        }
    }

    Row {
        id: controls
        objectName: "windowControls"
        anchors.right: parent.right
        scale: Skin.zoom
        transformOrigin: Item.TopRight
        Separator {
            vertical: true
            anchors.verticalCenter: parent.verticalCenter
        }
        WindowButton {
            objectName: "windowMinimize"
            description: chrome.labels.minimizeWindow
            symbol: "minus"
            onClicked: chrome.frame.showMinimized()
        }
        WindowButton {
            objectName: "windowMaximize"
            description: chrome.maximized ? chrome.labels.restoreWindow : chrome.labels.maximizeWindow
            symbol: chrome.maximized ? "restore" : "window"
            onClicked: chrome.toggleSize()
        }
        WindowButton {
            objectName: "windowClose"
            closing: true
            description: chrome.closeLabel
            symbol: "close"
            iconSize: Skin.sizes.iconTitle
            onClicked: chrome.frame.close()
        }
    }

    // Кромки измеряются в координатах окна, независимо от масштаба содержимого.
    // На углу передаём обе смежные грани одной системной операции.
    Repeater {
        model: chrome.integrated && chrome.frame.visibility === Window.Windowed ? [
            Qt.LeftEdge, Qt.TopEdge, Qt.RightEdge, Qt.BottomEdge,
            Qt.TopEdge | Qt.LeftEdge, Qt.TopEdge | Qt.RightEdge,
            Qt.BottomEdge | Qt.LeftEdge, Qt.BottomEdge | Qt.RightEdge
        ] : []
        delegate: MouseArea {
            id: edge
            required property int modelData
            readonly property bool horizontal: !!(modelData & (Qt.LeftEdge | Qt.RightEdge))
            readonly property bool vertical: !!(modelData & (Qt.TopEdge | Qt.BottomEdge))
            readonly property bool fromLeft: !!(modelData & Qt.LeftEdge)
            readonly property bool fromTop: !!(modelData & Qt.TopEdge)
            readonly property int thickness: horizontal && vertical ? chrome.corner : chrome.grip
            property bool manualResize: false
            property point pressPosition
            property rect pressGeometry

            objectName: "windowEdge-" + modelData
            width: horizontal ? thickness : chrome.width - 2 * chrome.corner
            height: vertical ? thickness : chrome.height - 2 * chrome.corner
            x: !horizontal ? chrome.corner : fromLeft ? 0 : chrome.width - width
            y: !vertical ? chrome.corner : fromTop ? 0 : chrome.height - height
            cursorShape: !horizontal ? Qt.SizeVerCursor : !vertical ? Qt.SizeHorCursor
                : fromLeft === fromTop ? Qt.SizeFDiagCursor : Qt.SizeBDiagCursor
            acceptedButtons: Qt.LeftButton
            onPressed: mouse => {
                const frame = chrome.frame
                edge.manualResize = !frame.startSystemResize(edge.modelData)
                if (edge.manualResize) {
                    edge.pressPosition = edge.mapToGlobal(mouse.x, mouse.y)
                    edge.pressGeometry = Qt.rect(frame.x, frame.y, frame.width, frame.height)
                }
            }

            // Cocoa не запускает системное изменение размера из клиентской области.
            // Глобальные координаты не зависят от края, который движется вместе с указателем.
            onPositionChanged: mouse => {
                if (!edge.pressed || !edge.manualResize) {
                    return
                }

                const frame = chrome.frame
                const start = edge.pressGeometry
                const cursor = edge.mapToGlobal(mouse.x, mouse.y)
                const dx = cursor.x - edge.pressPosition.x
                const dy = cursor.y - edge.pressPosition.y
                const width = edge.horizontal ? Math.max(frame.minimumWidth,
                    Math.min(frame.maximumWidth, Math.round(start.width + (edge.fromLeft ? -dx : dx))))
                    : start.width
                const height = edge.vertical ? Math.max(frame.minimumHeight,
                    Math.min(frame.maximumHeight, Math.round(start.height + (edge.fromTop ? -dy : dy))))
                    : start.height
                const x = edge.fromLeft ? start.x + start.width - width : start.x
                const y = edge.fromTop ? start.y + start.height - height : start.y

                frame.setGeometry(x, y, width, height)
            }
        }
    }
}
