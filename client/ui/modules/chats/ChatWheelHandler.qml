import QtQuick

// Колесо и жесты с фазой обрабатывает сам Flickable. Когда тачпад
// передаёт только пиксели без фазы, Qt пропускает движение.
WheelHandler {
    required property Flickable viewport

    signal scrolling(real delta)
    signal upward(bool manual)

    acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
    blocking: false

    function boundedY(value) {
        const top = viewport.originY - viewport.topMargin
        const bottom = viewport.originY + viewport.contentHeight - viewport.height
        return Math.max(top, Math.min(bottom, value))
    }

    onWheel: event => {
        const delta = event.angleDelta.y || event.pixelDelta.y
        const manual = !event.angleDelta.y && event.pixelDelta.y !== 0 && event.phase === 0

        scrolling(delta)
        if (manual) {
            viewport.contentY = boundedY(viewport.contentY - delta)
        }
        if (delta > 0) {
            upward(manual)
        }
    }
}
