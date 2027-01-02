pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view

    required property var pane
    required property bool video
    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property var driver: pane.book.speechDriver(video)
    readonly property string scenario: video ? "video" : "dictation"
    readonly property bool supported: !!driver?.scenarios.includes(scenario)
    readonly property bool customModel: !!driver?.options.includes("model")
    readonly property string modelKey: video ? "videoModel" : "model"
    readonly property string qualityKey: video ? "videoQuality" : "quality"
    readonly property string model: (customModel && session.value("speech", modelKey))
        || driver?.selected[scenario] || ""
    readonly property bool pending: customModel && !session.value("speech", modelKey)
        && (!!session.edit("speech", qualityKey) || !!session.edit("speech", modelKey))
    readonly property bool ready: supported && !!driver.readyModels?.includes(model)
    readonly property bool needsTools: video && ready && !pending
        && !session.edits.some(edit => edit.resource === "speech")
        && session.page("speech").info?.videoReady === false

    spacing: Skin.space.md

    SettingsDetail {
        visible: view.supported && !view.pending
        title: view.labels.prefSpeechPackage
        value: view.model + " · " + (view.ready ? view.labels.prefReady : view.labels.prefNotInstalled)
        ink: view.ready ? Skin.colors.ink : Skin.colors.warn
    }
    SettingsHint {
        visible: !!text
        text: !view.supported ? view.labels.prefSpeechUnsupported
            : view.pending ? view.labels.prefSpeechPresetPending
            : view.needsTools ? view.labels.prefSpeechFfmpeg
            : !view.pane.desk.port ? view.labels.prefSpeechDemo
            : !view.ready ? view.labels.prefSpeechPrepare : ""
        ink: view.needsTools || !view.supported ? Skin.colors.warn : Skin.colors.accent
    }
    DeskButton {
        objectName: "speechModelsLink"
        Layout.maximumWidth: view.width
        text: view.labels.prefVoiceModels
        symbol: "right"
        onClicked: view.pane.go("speech", 2)
    }
}
