pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: actions
    required property var panel
    required property bool compact
    readonly property var labels: panel.labels
    readonly property var feed: panel.feed
    readonly property var view: panel.view
    readonly property var session: panel.session
    readonly property bool tiny: width < Skin.limits.boardCompact
    readonly property bool plain: !feed.editing && !feed.preview && !feed.book?.legacy
    readonly property bool waiting: session.agent.profile === feed.profile && !!session.agent.turn
    readonly property string key: JSON.stringify([feed.profile, feed.draft, view.route])
    readonly property bool cause: !feed.demo || (view.route === "debug"
        && !view.nodes.some(step => step.origin === "gate_cause"))
    spacing: Skin.space.sm

    Caption {
        visible: !!actions.feed.book?.legacy
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: actions.labels.routeOldServer
        wrapMode: Text.Wrap
        color: Skin.colors.muted
    }
    RowLayout {
        visible: actions.feed.preview
        Layout.fillWidth: true
        spacing: Skin.space.md
        DeskButton {
            objectName: "route-preview-env"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            flatStyle: true
            alignLeft: true
            leftPadding: 0
            symbol: "sandboxes"
            text: actions.tiny ? "" : actions.labels.routeEnv + "  ·  " + actions.view.standLabel()
            description: actions.labels.routeEnv
            onClicked: actions.panel.screen = "info"
        }
        DeskButton {
            visible: !actions.tiny
            text: actions.labels.cancel
            flatStyle: true
            onClicked: actions.panel.goBack()
        }
        DeskButton {
            objectName: "route-prepare"
            primary: true
            enabled: actions.feed.canWrite && !!actions.view.row
            text: actions.labels.routePrepare
            symbol: "forward"
            onClicked: actions.panel.screen = "setup"
        }
    }
    RowLayout {
        visible: actions.feed.editing
        Layout.fillWidth: true
        spacing: Skin.space.md
        DeskButton {
            objectName: "route-refine"
            enabled: actions.feed.canWrite && !actions.session.agent.running
            symbol: "spark"
            text: actions.tiny ? "" : actions.labels.routeRefine
            description: actions.labels.routeRefine
            flatStyle: true
            ink: Skin.colors.accent
            onClicked: actions.panel.edit(false)
        }
        Item { Layout.fillWidth: true }
        DeskButton {
            visible: !actions.tiny
            text: actions.labels.cancel
            flatStyle: true
            onClicked: actions.feed.changeDraft("")
        }
        DeskButton {
            objectName: "route-review"
            enabled: !actions.feed.busy
            text: actions.labels.routeReview
            symbol: "changes"
            primary: true
            onClicked: actions.panel.screen = "review"
        }
    }
    FieldSurface {
        id: field
        visible: actions.plain
        Layout.fillWidth: true
        implicitHeight: actions.compact ? Skin.sizes.shortRow : Skin.sizes.heading
        focused: prompt.activeFocus
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: Skin.space.xl
            anchors.rightMargin: Skin.space.lg
            spacing: Skin.space.md
            Glyph {
                name: "spark"
                ink: Skin.colors.accent
            }
            Search {
                id: prompt
                objectName: "route-prompt"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                searchIcon: false
                leftPadding: 0
                maximumLength: 4000
                clearLabel: actions.labels.clear
                text: actions.session.inputs.get(actions.key) || ""
                fullHint: actions.waiting ? actions.labels.routeAgentRunning
                    : actions.compact ? actions.labels.routeDiscuss : actions.labels.routeChangePrompt
                readOnly: actions.feed.demo || actions.waiting
                background: Item {}
                onTextEdited: actions.session.inputs.set(actions.key, text)
                onCleared: actions.session.inputs.delete(actions.key)
                onAccepted: actions.panel.edit(false, text.trim())
                TapHandler {
                    enabled: actions.feed.demo || actions.waiting
                    onTapped: actions.panel.edit(false)
                }
            }
            DeskButton {
                objectName: "route-edit"
                enabled: !actions.feed.busy && !actions.session.agent.running
                description: actions.labels.routeDiscuss
                primary: true
                symbol: prompt.text.trim() ? "up" : "chat"
                onClicked: actions.panel.edit(false, prompt.text.trim())
            }
        }
    }
    RowLayout {
        visible: actions.plain && !actions.compact
        Layout.fillWidth: true
        spacing: Skin.space.lg
        Caption {
            text: actions.feed.demo ? actions.labels.routeDemo : actions.labels.routeExample
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
        }
        Repeater {
            model: [actions.cause ? actions.labels.routeTryCause : actions.labels.routeTryCheck,
                actions.feed.demo ? actions.labels.routeTestFirst : actions.labels.routeTryEnd]
            DeskButton {
                required property int index
                required property string modelData
                objectName: "route-example-" + index
                visible: !actions.feed.demo || index === 1 || actions.cause
                Layout.minimumWidth: 0
                implicitHeight: Skin.sizes.button - Skin.space.sm
                text: modelData
                ink: Skin.colors.accent
                onClicked: actions.panel.edit(actions.feed.demo && index === 1, modelData)
            }
        }
        Item { Layout.fillWidth: true }
    }
}
