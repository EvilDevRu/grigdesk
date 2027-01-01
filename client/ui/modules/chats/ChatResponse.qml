pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var desk
    readonly property var labels: desk.labels
    readonly property var session: desk.session
    readonly property var pane: desk.controls
    readonly property var reply: pane.reply
    readonly property var agent: pane.modelInfo
    readonly property int inset: width < Skin.limits.form ? Skin.space.lg : Skin.space.xxl
    readonly property real naturalHeight: header.implicitHeight + fields.implicitHeight
        + Math.max(status.implicitHeight, Skin.sizes.button) + Skin.space.xxl * 3

    property var changes: []
    property bool saved: false

    signal dismissed()

    spacing: Skin.space.md

    function reset() {
        changes = []
        saved = false
        scroll.contentY = 0
        effort.expanded = effort.extra.includes(effort.value)
    }

    /**
     * Запоминаем каждое нажатие, даже если несколько изменений ушли вместе.
     * Плашку сохранения показываем только по квитанции последнего запроса.
     */
    function update(level, speed) {
        if (level === effort.value && speed === rate.value) {
            return
        }
        changes = changes.concat({
            effort: effort.value,
            speed: rate.value
        })
        saved = false
        pane.tune(level, speed)
    }

    function undo() {
        const previous = changes[changes.length - 1]
        changes = changes.slice(0, -1)
        saved = false
        pane.tune(previous.effort, previous.speed)
        effort.expanded = effort.extra.includes(previous.effort)
    }

    Connections {
        target: view.session
        enabled: view.visible
        function onCommitted(kind) {
            if (kind === "tuning" || (kind === "options" && view.pane.drafting)) {
                view.saved = true
            }
        }
        function onTuningFailed() {
            view.reset()
        }
    }

    RowLayout {
        id: header
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.lg
        Layout.leftMargin: view.inset
        Layout.rightMargin: Skin.space.lg
        Caption {
            Layout.fillWidth: true
            text: view.labels.replyTitle
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "closeResponse"
            description: view.labels.close
            symbol: "close"
            flatStyle: true
            onClicked: view.dismissed()
        }
    }
    Flickable {
        id: scroll
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        contentWidth: width
        contentHeight: fields.implicitHeight
        ScrollBar.vertical: ScrollBar {}

        ColumnLayout {
            id: fields
            enabled: view.pane.canEdit
            x: view.inset
            width: parent.width - x * 2
            spacing: Skin.space.xl
            ReplyChoices {
                id: effort
                Layout.fillWidth: true
                visible: !!choices.length
                desk: view.desk
                kind: "effort"
                choices: Array.from(view.agent?.efforts || [])
                value: view.reply.effort || ""
                onPicked: value => view.update(value, rate.value)
            }
            ReplyChoices {
                id: rate
                Layout.fillWidth: true
                visible: !!choices.length
                desk: view.desk
                kind: "speed"
                choices: Array.from(view.agent?.chatSpeedModes || [])
                value: view.reply.speed || ""
                onPicked: value => view.update(effort.value, value)
            }
        }
    }
    Separator {
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
    }
    RowLayout {
        id: status
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.bottomMargin: Skin.space.md
        Layout.minimumHeight: Skin.sizes.button
        spacing: Skin.space.md
        Glyph {
            name: view.saved ? "check" : "info"
            ink: view.saved ? Skin.colors.ok : Skin.colors.muted
            size: Skin.sizes.iconSmall
        }
        Caption {
            objectName: "responseStatus"
            Layout.fillWidth: true
            text: view.session.tuning || (view.pane.drafting && view.changes.length) ? view.labels.replySaving
                : view.saved ? view.labels.replySaved : view.labels.replyHint
            color: Skin.colors.muted
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        DeskButton {
            objectName: "undoResponse"
            visible: !!view.changes.length
            enabled: view.pane.drafting ? view.pane.canEdit : view.saved && view.session.editable
            text: view.labels.replyUndo
            symbol: "undo"
            ink: Skin.colors.accent
            flatStyle: true
            onClicked: view.undo()
        }
    }
}
