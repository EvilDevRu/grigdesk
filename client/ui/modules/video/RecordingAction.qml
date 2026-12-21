pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

DeskButton {
    id: action
    required property var session
    readonly property var queue: session.queue
    readonly property var labels: session.labels
    objectName: visible ? "videoStart" : ""
    implicitHeight: Skin.sizes.navigation
    symbol: queue.ready ? "forward" : queue.error && queue.started ? "refresh" : "play"
    primary: true
    enabled: !queue.processing && !queue.inspecting && !!queue.parts.length
        && !session.settingsLoading && session.settingsError !== "videoDisabled"
    text: queue.ready ? labels.videoToReview : queue.processing
        ? (queue.active?.jobId ? labels.videoProcessing : labels.videoStarted)
        + "  " + (queue.current + 1) + "/" + queue.parts.length
        : queue.error && queue.started ? labels.retry : labels.videoStart
    font.pixelSize: Skin.text.label
    labelWeight: Skin.text.bold
    onClicked: queue.ready ? session.go(1) : queue.start()
}
