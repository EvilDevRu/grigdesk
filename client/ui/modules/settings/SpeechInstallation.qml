pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view

    required property var pane
    readonly property var labels: pane.labels
    readonly property var speech: pane.session.page("speech").info || ({})
    readonly property var job: state.page.info || ({})
    readonly property bool running: job.status === "running"
    readonly property bool changed: pane.session.edits.some(edit => edit.resource === "speech")
    readonly property bool reading: state.loading || !state.ready || pane.session.loading("speech")
    readonly property bool readFailed: !!state.problem || !!pane.session.problem("speech")
    readonly property bool canStart: !pane.busy && !running && !changed && !!job.managed
        && !reading && !readFailed && !!speech.selected
    readonly property string problem: failure()

    spacing: Skin.space.md

    // Закрытие страницы не отменяет серверную операцию. При возврате
    // запрашиваем её итог, даже если в памяти сохранилось предыдущее состояние.
    Component.onCompleted: Qt.callLater(state.refresh)

    function failure() {
        if (job.status === "interrupted") {
            return labels.prefSpeechInterrupted
        }
        if (job.status !== "failed") {
            return ""
        }
        if (job.dependency === "ffmpeg") {
            return labels.prefSpeechFfmpeg
        }
        return job.dependency === "python_venv" ? labels.prefSpeechPython : labels.prefSpeechFailed
    }

    // Установщик и готовность модели читаются разными запросами. До ответа
    // второго нельзя предлагать ещё одно обновление или показывать старую модель.
    function status() {
        if (readFailed) {
            return labels.prefSpeechStatusUnknown
        }
        if (running) {
            if (job.stage === "model") {
                return labels.prefSpeechModelLoading
            }
            return job.stage === "verification" ? labels.prefSpeechChecking : labels.prefAgentInstallBusy
        }
        if (reading) {
            return job.installed ? labels.prefSpeechChecking : labels.loading
        }
        if (speech.ready) {
            return labels.prefReady + " · " + speech.selected
        }
        return job.installed && job.managed ? labels.prefSpeechModelNeeded : labels.prefNotInstalled
    }

    // Состояние после POST всегда читаем отдельно. Потеря ответа не должна
    // повторно запускать установку или удаление окружения.
    function request(operation, verb) {
        const remove = operation === "uninstall"
        const target = remove ? "" : speech.selected
        const body = remove ? labels.prefSpeechUninstall : labels.prefSpeechDownload.arg(target)
        const session = pane.session
        pane.actions.ask(verb + " · " + labels.prefLocalSpeech, body, verb, () => {
            pane.actions.run({resource: "speechInstallation", action: operation, target}, () => {
                session.load("speechInstallation", "", true)
            })
        })
    }

    SettingsResource {
        id: state
        pane: view.pane
        resource: "speechInstallation"
    }
    Timer {
        interval: 1800
        repeat: true
        running: view.running && view.visible && view.pane.editing && !state.problem
        onTriggered: state.refresh()
    }
    SettingsCard {
        SettingsDetail {
            objectName: "speechStatus"
            title: view.labels.prefLocalSpeech
            value: view.status()
        }
        SettingsDetail {
            visible: !view.speech.windows
            title: view.labels.prefCuda
            value: ({
                ready: view.labels.prefReady,
                no_device: view.labels.prefCudaNo,
                missing_library: view.labels.prefCudaMissing,
                probe_failed: view.labels.prefCudaUnknown
            })[view.speech.cuda] || "—"
        }
        SettingsHint {
            visible: !!text
            text: view.problem || (view.changed ? view.labels.prefSpeechApply
                : state.ready && !view.job.managed && view.pane.desk.port ? view.labels.prefSpeechExternal
                : view.speech.windows ? view.labels.prefSpeechWindows : "")
            ink: view.problem ? Skin.colors.warn : Skin.colors.accent
        }
        Flow {
            visible: !!view.job.managed && !!view.pane.desk.port
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm
            DeskButton {
                objectName: "speechInstall"
                enabled: view.canStart
                symbol: "download"
                text: view.job.installed ? view.labels.prefAgentUpdate : view.labels.prefAgentInstall
                onClicked: view.request(view.job.installed ? "update" : "install", text)
            }
            DeskButton {
                objectName: "speechRemove"
                visible: !!view.job.installed
                enabled: view.canStart
                symbol: "trash"
                text: view.labels.prefAgentRemove
                onClicked: view.request("uninstall", text)
            }
        }
    }
}
