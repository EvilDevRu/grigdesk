pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Column {
    id: form

    required property var page
    readonly property var labels: page.labels
    readonly property var editor: page.editor
    readonly property var draft: editor.draft
    readonly property var base: editor.base
    readonly property string problem: editor.outdated ? "pipeRunnerChanged" : editor.error || editor.conflict
    readonly property bool waiting: !editor.options && !editor.busy && !problem && !page.feed.writable
    readonly property bool retry: !!editor.uncertain || editor.dirty && editor.editable && !problem
    readonly property bool showSummary: !!editor.confirmed && (editor.dirty || !!page.actual)
    readonly property string inheritProvider: editor.options?.sources?.primary === "attempt"
        ? labels.pipeRunnerAttempt : labels.pipeRunnerInherit
    readonly property bool paired: width >= Skin.limits.form && editor.withSpeed
    readonly property bool accelerated: editor.speeds.length > 1 || !!draft?.speed
        && draft.speed !== "standard"
    readonly property var names: {
        const names = [""].concat(editor.providers)
        if (draft?.primary && !names.includes(draft.primary)) {
            names.push(draft.primary)
        }
        return names
    }
    spacing: page.pane.condensed ? Skin.space.sm : Skin.space.lg

    // Сброс поля независим от остальных. Даже пустое усилие сервиса
    // должно отличаться от наследования, поэтому у значений есть префикс.
    function items(key, values, inherited) {
        const first = {
            id: "",
            label: labels.pipeRunnerInherit + " · " + inherited
        }
        return [first].concat(values.map(value => ({
            id: "=" + value,
            label: page.describe(key, value)
        })))
    }

    RowLayout {
        width: parent.width
        spacing: Skin.space.sm
        RunText {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            heading: true
            text: form.editor.eligible ? form.labels.pipeRunnerNext : form.labels.pipeReadOnly
        }
        DeskButton {
            objectName: "pipeline-runner-refresh"
            visible: form.editor.eligible
            symbol: "refresh"
            flatStyle: true
            description: form.labels.reload
            enabled: !form.editor.busy && form.page.feed.writable
            onClicked: form.editor.load(true)
        }
    }
    RunText {
        visible: !form.editor.eligible || form.waiting
        text: form.editor.finished ? form.labels.pipeRunnerClosed : form.labels.pipeRunnerUnavailable
        color: Skin.colors.muted
    }
    Flow {
        width: parent.width
        visible: !!form.editor.options
        spacing: Skin.space.sm
        Repeater {
            model: form.names
            DeskButton {
                id: tile
                required property string modelData
                readonly property string provider: modelData || form.editor.options?.inherited.primary || ""
                objectName: "pipeline-provider-" + (modelData || "default")
                text: (modelData ? "" : form.inheritProvider + " · ") + form.page.name(provider)
                width: Math.min(implicitWidth, form.width)
                leftPadding: Skin.space.md + iconSize + Skin.space.sm
                rightPadding: Skin.space.lg
                selected: !!form.draft && modelData === (form.draft.primary ?? "")
                enabled: form.editor.canPick && (!modelData || form.editor.providers.includes(modelData))
                Accessible.checked: selected
                onClicked: form.editor.pick(modelData || null)
                ProviderIcon {
                    anchors.verticalCenter: parent.verticalCenter
                    x: Skin.space.md
                    size: tile.iconSize
                    provider: tile.provider
                }
            }
        }
    }
    GridLayout {
        visible: !!form.draft && !!form.editor.catalog
        width: parent.width
        columns: form.paired ? 2 : 1
        columnSpacing: Skin.space.lg
        rowSpacing: form.page.pane.condensed ? Skin.space.xs : Skin.space.md

        Field {
            Layout.columnSpan: parent.columns
            title: form.labels.pipeModel
            field: "model"
            values: form.editor.models.map(item => item.id)
        }
        Field {
            title: form.labels.effort
            field: "effort"
            values: form.editor.efforts
        }
        Field {
            visible: form.editor.withSpeed || !!form.draft?.speed
            title: form.labels.speed
            field: "speed"
            values: form.editor.speeds
        }
    }
    RunText {
        objectName: "pipeline-runner-confirmed"
        visible: form.showSummary
        compact: true
        text: form.editor.confirmed ? form.labels.pipeRunnerConfirmed.replace("{settings}",
            form.page.summary(form.editor.confirmed)) : ""
        color: form.editor.notice === "pipeRunnerSaved" ? Skin.colors.ok : Skin.colors.soft
    }
    RunText {
        visible: form.editor.catalogReady && !form.problem
        compact: true
        text: form.editor.withSpeed ? (form.accelerated ? form.labels.prefTitleSpeedHint
            : form.labels.pipeRunnerStandard) : form.labels.pipeRunnerNoSpeed
        color: Skin.colors.muted
    }
    RunText {
        objectName: "pipeline-runner-message"
        visible: !!text
        compact: true
        text: form.editor.channel.busy ? form.labels.pipeRunnerLoading
            : form.editor.saving ? form.labels.replySaving
            : form.problem ? form.labels[form.page.panel.writer.reason(form.problem)] || form.labels.invalid
            : form.editor.dirty ? form.labels.pipeRunnerUnsaved
            : form.showSummary && form.editor.notice === "pipeRunnerSaved" ? ""
            : form.labels[form.editor.notice] || ""
        color: form.editor.busy ? Skin.colors.muted : form.problem ? Skin.colors.warn
            : form.editor.dirty ? Skin.colors.pending : Skin.colors.ok
    }
    Flow {
        width: parent.width
        visible: !form.editor.busy && (!!form.editor.error || form.editor.dirty || form.editor.outdated)
        spacing: Skin.space.sm
        DeskButton {
            objectName: "pipeline-runner-retry"
            visible: form.retry || !!form.editor.error || form.editor.outdated
            enabled: form.page.feed.writable
            text: form.retry ? form.labels.pipeRunnerRetry : form.labels.reload
            symbol: "refresh"
            onClicked: form.editor.retry()
        }
        DeskButton {
            visible: form.editor.dirty && !form.editor.uncertain
            enabled: form.page.feed.writable
            text: form.labels.cancel
            flatStyle: true
            onClicked: form.editor.load(true, true)
        }
    }
    DeskButton {
        objectName: "pipeline-runner-restart"
        visible: form.editor.restartable
        enabled: form.editor.editable && !form.editor.dirty && !form.problem
        width: Math.min(implicitWidth, form.width)
        text: form.labels.pipeRunnerRestart
        symbol: "play"
        onClicked: form.page.confirmRestart()
    }

    component Field: ColumnLayout {
        id: fieldRow
        required property string title
        required property string field
        required property var values
        readonly property var current: form.draft?.[field] ?? null
        readonly property string fallback: form.page.describe(field, form.base?.[field])
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.preferredWidth: 1
        spacing: Skin.space.xs
        Caption {
            Layout.fillWidth: true
            text: fieldRow.title
            color: Skin.colors.soft
            font.weight: Skin.text.medium
            ToolTip.visible: labelHover.hovered
            ToolTip.delay: Skin.motion.hint
            ToolTip.text: fieldRow.current == null
                ? form.labels.pipeRunnerInherit : form.labels.pipeRunnerLocal
            HoverHandler {
                id: labelHover
            }
        }
        Choice {
            objectName: "pipeline-runner-" + fieldRow.field
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            label: fieldRow.title
            enabled: form.editor.editable && (fieldRow.field !== "speed" || form.editor.withSpeed)
            items: form.items(fieldRow.field, fieldRow.values, fieldRow.fallback)
            value: fieldRow.current == null ? "" : "=" + fieldRow.current
            displayText: currentIndex < 0 ? form.page.describe(fieldRow.field, fieldRow.current) : currentText
            onPicked: id => form.editor.update(fieldRow.field, id ? id.slice(1) : null)
        }
    }
}
