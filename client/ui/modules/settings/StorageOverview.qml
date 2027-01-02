pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    required property var summary
    readonly property var labels: pane.labels
    readonly property var job: pane.storage
    readonly property var settings: pane.session.page("storage")
    readonly property var disk: settings.info?.disk
    readonly property var inventory: summary?.inventory
    readonly property var artifacts: inventory?.areas?.find(area => area.kind === "artifacts")
    readonly property bool compact: width < Skin.limits.boardCompact
    readonly property string serverJob: summary?.previewBusy ? "preview" : summary?.active?.kind || ""
    readonly property bool ready: !!pane.desk.port && !!summary && !serverJob
        && !job.active && !pane.busy && !pane.session.loading("storageSummary")
    readonly property var last: summary?.maintenance
    readonly property var manual: summary?.latestCleanup
    readonly property string autoState: settings.values?.enabled ? labels.prefStorageOn : labels.prefDisabled
    readonly property bool waitingForServer: !!serverJob && !job.active
    readonly property string operation: job.step || serverJob
    readonly property string waiting: operation === "inventory" ? labels.prefStorageMeasuring
        : operation === "cleanup" ? labels.prefStorageCleaning
        : waitingForServer ? labels.prefStorageWaiting : labels.prefStoragePreparing

    spacing: Skin.space.lg

    // Результат с пропусками не выдаём за полностью успешную очистку.
    // Объём ручной уборки берём из журнала, а не из предварительной оценки.
    function outcome(row, automatic) {
        if (!row) {
            return "—"
        }
        if (row.status === "working") {
            return labels.prefStorageCleaning
        }
        if (row.status === "error" || row.status === "interrupted") {
            return labels.prefStorageFailed
        }
        const amount = automatic ? row.removedBytes : row.bytes
        return labels.prefStorageOutcome.replace("{size}", job.size(amount))
            .replace("{skipped}", row.skipped).replace("{errors}", row.errors)
    }

    // Если замер или уборка шли при открытии окна, дожидаемся только
    // завершения известной операции. Чтение сводки не запускает новых задач.
    Timer {
        interval: 2500
        repeat: true
        running: view.visible && view.waitingForServer
        onTriggered: view.pane.session.load("storageSummary", "", true)
    }

    SettingsCard {
        spacing: Skin.space.md
        RowLayout {
            Layout.fillWidth: true
            Caption {
                objectName: "storageFree"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.weight: Skin.text.strong
                font.pixelSize: Skin.text.brand
                text: view.disk ? view.labels.prefStorageCapacity
                    .replace("{free}", view.job.size(view.disk.freeBytes))
                    .replace("{total}", view.job.size(view.disk.totalBytes)) : view.labels.prefStorageNoDisk
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            DeskButton {
                objectName: "storageRefresh"
                description: view.labels.prefRefresh
                symbol: "refresh"
                flatStyle: true
                enabled: !view.job.active && !view.pane.session.loading("storage")
                    && !view.pane.session.loading("storageSummary")
                onClicked: view.job.refresh()
            }
        }
        ProgressTrack {
            Layout.fillWidth: true
            objectName: "storageDiskUsage"
            clip: true
            visible: !!view.disk?.totalBytes
            value: view.disk?.totalBytes ? 1 - view.disk.freeBytes / view.disk.totalBytes : 0
        }
        GridLayout {
            Layout.fillWidth: true
            columns: view.compact ? 1 : 2
            columnSpacing: Skin.space.lg
            rowSpacing: Skin.space.sm
            Caption {
                objectName: "storageMeasured"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: view.artifacts ? view.labels.prefStorageMeasured
                    .replace("{size}", view.job.size(view.artifacts.bytes))
                    .replace("{time}", Format.date(view.inventory.measuredAt)
                        + " " + Format.time(view.inventory.measuredAt)) : view.labels.prefStorageNoScan
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            DeskButton {
                objectName: "storageMeasure"
                symbol: "db"
                text: view.labels.prefStorageMeasure
                enabled: view.ready
                onClicked: view.job.start("inventory")
            }
        }
        GridLayout {
            Layout.fillWidth: true
            visible: !!view.inventory?.parts
            columns: view.compact ? 2 : 4
            columnSpacing: Skin.space.md
            rowSpacing: Skin.space.lg
            Repeater {
                model: [
                    {id: "results", title: view.labels.prefStorageResults},
                    {id: "temporary", title: view.labels.prefStorageTemp},
                    {id: "cache", title: view.labels.prefStorageCache},
                    {id: "other", title: view.labels.prefStorageOther}
                ]
                ColumnLayout {
                    id: part
                    required property var modelData
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.preferredWidth: 1
                    spacing: Skin.space.xs
                    Caption {
                        Layout.fillWidth: true
                        text: part.modelData.title
                        color: Skin.colors.muted
                        wrapMode: Text.Wrap
                    }
                    Caption {
                        objectName: "storageSize-" + part.modelData.id
                        Layout.fillWidth: true
                        font.weight: Skin.text.strong
                        font.pixelSize: Skin.text.label
                        text: view.job.size(view.inventory?.parts?.[part.modelData.id])
                    }
                }
            }
        }
        SettingsHint {
            visible: !!view.inventory?.stale || !!view.artifacts?.partial
            text: view.artifacts?.partial ? view.labels.prefStoragePartial : view.labels.prefStorageStale
            ink: Skin.colors.pending
            subtle: true
        }
    }

    SettingsCard {
        spacing: Skin.space.md
        GridLayout {
            Layout.fillWidth: true
            columns: view.compact ? 1 : 2
            columnSpacing: Skin.space.lg
            rowSpacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                font.weight: Skin.text.strong
                font.pixelSize: Skin.text.label
                text: view.labels.prefStorageManual
                wrapMode: Text.Wrap
            }
            Choice {
                objectName: "storageCategory"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.maximumWidth: view.compact ? Infinity
                    : Skin.sizes.settingsChoice + Skin.sizes.narrowField
                label: view.labels.prefStorageManual
                items: view.job.options
                value: view.job.category
                enabled: !view.job.active
                onPicked: id => view.job.category = id
            }
            Caption {
                Layout.fillWidth: true
                text: view.labels.prefStorageOlderDays
                wrapMode: Text.Wrap
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.md
                Search {
                    objectName: "storageAgeDays"
                    Layout.preferredWidth: Skin.sizes.narrowField
                    searchIcon: false
                    clearLabel: view.labels.clear
                    Accessible.name: view.labels.prefStorageOlderDays
                    Accessible.description: ageHint.text
                    inputMethodHints: Qt.ImhDigitsOnly
                    enabled: !view.job.active
                    invalid: !view.job.validDays
                    text: view.job.days
                    onTextEdited: view.job.days = text
                    onCleared: view.job.days = ""
                    onActiveFocusChanged: {
                        if (activeFocus) {
                            view.pane.reveal(this)
                        }
                    }
                }
                Caption {
                    id: ageHint
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    color: view.job.validDays ? Skin.colors.muted : Skin.colors.warn
                    text: view.job.category === "completed" ? view.labels.prefStorageRequiredAge
                        : view.job.category === "interrupted" ? view.labels.prefStorageInterruptedAge
                        : view.labels.prefStorageOptionalAge
                }
            }
        }
        SettingsHint {
            subtle: true
            symbol: view.job.wholeRun ? "alert" : "info"
            text: view.job.selection.hint
            ink: view.job.wholeRun ? Skin.colors.warn : Skin.colors.accent
        }
        SettingsHint {
            objectName: "storageJobReport"
            visible: !!text
            title: view.job.plan ? view.job.estimate : ""
            text: view.job.error || view.job.warning || (view.job.plan ? view.labels.prefStorageProtection
                : view.job.running ? view.waiting : view.waitingForServer ? "" : view.job.notice)
            ink: view.job.error ? Skin.colors.warn
                : view.job.warning ? Skin.colors.pending : Skin.colors.accent
        }
        SettingsHint {
            objectName: "storageServerJob"
            visible: view.waitingForServer
            text: view.waiting
            ink: Skin.colors.accent
        }
        ProgressTrack {
            Layout.fillWidth: true
            visible: view.job.running || view.waitingForServer
            clip: true
            description: view.waiting
            indeterminate: true
            value: 0
        }
        SettingsDetail {
            visible: !!view.job.progress && view.job.step === "preview"
            title: view.labels.prefStorageChecked.replace("{count}", view.job.progress?.scannedFiles || 0)
            value: view.labels.prefStorageIssues.replace("{skipped}", view.job.progress?.skipped || 0)
                .replace("{errors}", view.job.progress?.errors || 0)
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            DeskButton {
                objectName: "storagePreview"
                visible: !view.job.active
                text: view.labels.prefStoragePreview
                symbol: "clean"
                enabled: view.ready && view.job.validDays
                onClicked: view.job.start("preview")
            }
            DeskButton {
                objectName: "storageClean"
                visible: !!view.job.plan
                Layout.maximumWidth: view.width * 0.6
                text: view.labels.prefStorageClean
                primary: true
                onClicked: view.job.confirm()
            }
            DeskButton {
                objectName: "storageCancel"
                visible: view.job.step === "preview" && !!view.job.operation
                text: view.labels.cancel
                flatStyle: true
                onClicked: view.job.discard()
            }
        }
    }

    SettingsCard {
        spacing: Skin.space.sm
        RowLayout {
            Layout.fillWidth: true
            Caption {
                objectName: "storageAutoStatus"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.weight: Skin.text.strong
                font.pixelSize: Skin.text.label
                text: view.labels.prefStorageAuto + " · " + view.autoState
                wrapMode: Text.Wrap
            }
            DeskButton {
                objectName: "storageConfigure"
                text: view.labels.prefStorageConfigure
                symbol: "right"
                flatStyle: true
                ink: Skin.colors.accent
                onClicked: view.pane.go("storage", 1)
            }
        }
        SettingsDetail {
            title: view.labels.prefStorageLast
            value: view.last ? Format.date(view.last.at) + " " + Format.time(view.last.at)
                : view.labels.prefStorageNoHistory
        }
        SettingsDetail {
            visible: !!view.last
            title: view.labels.prefStorageCleaned.replace("{count}", view.last?.cleaned || 0)
                .replace("{interrupted}", view.last?.interruptedCleaned || 0)
            value: view.outcome(view.last, true)
            ink: view.last?.errors ? Skin.colors.warn : Skin.colors.ink
        }
        SettingsHint {
            visible: !!view.last?.shortfall
            subtle: true
            ink: Skin.colors.pending
            text: view.labels.prefStorageShortfall
        }
        SettingsDetail {
            visible: !!view.manual
            title: view.labels.prefStorageLastManual
            value: view.outcome(view.manual, false)
            ink: view.manual?.errors ? Skin.colors.warn : Skin.colors.ink
        }
    }
}
