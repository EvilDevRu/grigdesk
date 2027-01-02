pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view

    required property var pane
    property var driver: null
    readonly property string driverId: driver?.id || ""
    readonly property string title: driver?.label || labels.prefLocalSpeech
    readonly property var labels: pane.labels
    readonly property var speech: pane.session.page("speech").info || ({})
    readonly property var values: pane.session.page("speech").values || ({})
    readonly property bool dictation: !!driver && values.engine === driverId
    readonly property bool meeting: !!driver && values.videoEngine === driverId
        && driver.scenarios.includes("video")
    readonly property var targets: models()
    readonly property string selected: targets.find(model => !driver?.readyModels?.includes(model))
        || targets[0] || ""
    readonly property bool prepared: driver ? !!driver.readyModels?.includes(selected) : !!speech.ready
    readonly property var job: state.page.info || ({})
    readonly property bool running: job.status === "running"
    readonly property bool changed: pane.session.edits.some(edit => edit.resource === "speech")
    readonly property bool reading: state.loading || !state.ready || pane.session.loading("speech")
    readonly property bool readFailed: !!state.problem || !!pane.session.problem("speech")
    readonly property bool installing: running || !!speech.drivers?.some(item =>
        pane.session.page("speechInstallation", item.id).info?.status === "running")
    readonly property bool canStart: !pane.busy && !installing && !changed && !!job.managed
        && !reading && !readFailed && !!selected
    readonly property string problem: failure()

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    spacing: Skin.space.md

    // Закрытие страницы не отменяет серверную операцию. При возврате
    // запрашиваем её итог, даже если в памяти сохранилось предыдущее состояние.
    Component.onCompleted: Qt.callLater(state.refresh)

    /**
     * Если нужны две разные модели, после проверки первой кнопка предлагает
     * вторую. Общая модель обоих сценариев скачивается один раз.
     */
    function models() {
        if (!driver) {
            return [speech.selected || ""]
        }

        const result = []
        if (dictation) {
            result.push(driver.selected.dictation)
        }
        if (meeting && !result.includes(driver.selected.video)) {
            result.push(driver.selected.video)
        }
        return result.length ? result : [driver.defaultModel]
    }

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
        if (prepared) {
            return labels.prefReady + " · " + targets.join(", ")
        }
        return job.installed && job.managed ? labels.prefSpeechModelNeeded : labels.prefNotInstalled
    }

    // Состояние после POST всегда читаем отдельно. Потеря ответа не должна
    // повторно запускать установку или удаление окружения.
    function request(operation, verb) {
        const remove = operation === "uninstall"
        const target = remove ? "" : selected
        const body = remove ? labels.prefSpeechUninstall : labels.prefSpeechDownload.arg(target)
        const session = pane.session
        const id = driverId
        const query = {
            resource: "speechInstallation",
            id,
            action: operation,
            target
        }
        pane.actions.ask(verb + " · " + title, body, verb, () => {
            pane.actions.run(query, () => {
                session.load("speechInstallation", id, true)
            })
        })
    }

    SettingsResource {
        id: state
        pane: view.pane
        resource: "speechInstallation"
        entity: view.driverId
    }
    Timer {
        interval: 1800
        repeat: true
        running: view.running && view.visible && view.pane.editing && !state.problem
        onTriggered: state.refresh()
    }
    SettingsCard {
        SettingsDetail {
            objectName: "speechStatus" + view.driverId
            title: view.title
            value: view.status()
        }
        SettingsDetail {
            visible: view.dictation
            title: view.labels.prefVoice
            value: view.driver?.selected.dictation || ""
        }
        SettingsDetail {
            visible: view.meeting
            title: view.labels.prefMeetings
            value: view.driver?.selected.video || ""
        }
        SettingsDetail {
            visible: view.driver ? view.driver.options.includes("compute") : !view.speech.windows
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
                : view.speech.windows && !view.driver ? view.labels.prefSpeechLegacyWindows : "")
            ink: view.problem ? Skin.colors.warn : Skin.colors.accent
        }
        Flow {
            visible: !!view.job.managed && !!view.pane.desk.port
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm
            DeskButton {
                objectName: "speechInstall" + view.driverId
                enabled: view.canStart
                symbol: "download"
                text: (view.job.installed ? view.labels.prefAgentUpdate : view.labels.prefAgentInstall)
                    + (view.driver && !view.prepared ? " · " + view.selected : "")
                onClicked: view.request(view.job.installed ? "update" : "install", text)
            }
            DeskButton {
                objectName: "speechRemove" + view.driverId
                visible: !!view.job.installed
                enabled: view.canStart
                symbol: "trash"
                text: view.labels.prefAgentRemove
                onClicked: view.request("uninstall", text)
            }
        }
    }
}
