pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

DeskButton {
    id: button
    required property var session
    readonly property int count: session.drafts.length
    readonly property bool suggest: !count && !!session.modelName && !!session.clock.cues.length
        && !session.planError
    objectName: visible ? "videoToTasks" : ""
    primary: true
    enabled: !session.planning && !session.target.writing
    symbol: session.planning || suggest ? "spark" : count ? "forward" : "plus"
    text: session.planning ? session.labels.videoPlanning
        : count ? session.labels.videoToTasks + " (" + count + ")"
        : suggest ? session.labels.videoSuggest : session.labels.videoNewDraft
    labelWeight: Skin.text.strong
    font.pixelSize: Skin.text.label
    onClicked: suggest ? session.plan() : session.go(2)
}
