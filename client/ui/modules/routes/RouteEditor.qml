pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RouteForm {
    id: edit
    readonly property var agent: panel.session.agent
    readonly property bool demo: feed.demo
    readonly property bool fresh: panel.creating
    readonly property bool cause: !fresh && view.route === "debug"
        && !view.nodes.some(step => step.origin === "gate_cause")
    readonly property bool added: !cause && view.rows.some(row => row.id === "test-first")
    readonly property string example: cause ? labels.routeTryCause : labels.routeTryTest
    readonly property string key: panel.inputKey
    readonly property bool owner: agent.profile === feed.profile
    readonly property bool active: owner && !demo
    readonly property bool readOnlyMode: /^read(-only)?$/.test(agent.form.mode)
    heading: fresh ? labels.routeAskHeading : labels.routeAskTitle + " · " + (view.row?.title || view.route)
    description: demo ? labels.routeAskDemo : labels.routeAskHint
    submitName: "route-ask"
    submitIcon: demo ? "routes" : "up"
    submitText: demo ? labels.routeAskSample
        : active && agent.answer ? labels.routeAskReply : labels.routeAskDraft
    allowed: feed.canWrite && (demo ? !added : active && agent.ready && !!prompt.text.trim())
    onAccepted: send()

    // В сообщении явно обозначаем выбранный маршрут и черновик. Описание
    // задачи из трекера не подставляется в инструкцию агенту автоматически.
    function send() {
        if (demo) {
            view.focus = ""
            view.search = ""
            feed.send({kind: "sample", route: cause ? "cause" : "test-first"})
            return
        }
        const lines = [fresh ? labels.routeAgentRequest
            : labels.routeAgentEdit.replace("{route}", view.route)]
        const draft = feed.book.draft
        if (draft) {
            lines.push(labels.routeAgentDraft.replace("{draft}", draft.id)
                .replace("{revision}", draft.revision))
        }
        lines.push("", prompt.text.trim())
        agent.ask({
            profile: feed.profile,
            before: feed.book.latest,
            key,
            text: lines.join("\n")
        })
    }

    Connections {
        target: edit.agent
        function onSent(profile, key) {
            if (edit.active && key === edit.key) {
                prompt.text = ""
            }
        }
    }

    fields: [
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Glyph {
                name: "sandboxes"
                ink: Skin.colors.accent
            }
            Paragraph {
                text: (edit.feed.catalog.project(edit.feed.profile)?.title || edit.feed.profile)
                    + "  ·  " + edit.labels.routeStand + " · " + edit.view.standLabel()
                font.weight: Skin.text.strong
            }
        },
        Paragraph {
            visible: edit.active && edit.feed.book?.source.mode === "profile-script"
            text: edit.labels.routeAgentFiles
            color: Skin.colors.pending
        },
        Paragraph {
            visible: edit.active && !!edit.agent.answer
            text: edit.labels.routeAskLatest
            color: Skin.colors.accent
            font.weight: Skin.text.strong
        },
        Paragraph {
            objectName: "route-agent-answer"
            visible: edit.active && !!edit.agent.answer
            text: edit.agent.answer
        },
        Paragraph {
            visible: edit.active && (edit.agent.busy || edit.agent.occupied || !!edit.agent.error)
            text: edit.agent.error ? edit.labels[edit.agent.error] || edit.labels.routeUnavailable
                : edit.agent.waiting ? edit.labels.routeAgentPending
                : edit.agent.turn ? edit.labels.routeAgentRunning
                : edit.agent.occupied ? edit.labels.routeAgentBusy : edit.labels.loading
            color: edit.agent.error || edit.agent.waiting ? Skin.colors.warn : Skin.colors.accent
        },
        Loader {
            active: edit.active && edit.agent.waiting
            visible: active
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.maximumHeight: edit.height * 0.6
            sourceComponent: edit.agent.requestPanel
        },
        MultilineInput {
            id: prompt
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredHeight: Skin.sizes.routePrompt
            visible: !edit.demo && !edit.agent.turn
            enabled: edit.active && !edit.agent.running
            fieldName: "route-request"
            label: edit.fresh ? edit.labels.routeAskPlaceholder : edit.labels.routeChangePrompt
            Component.onCompleted: text = edit.panel.session.inputs.get(edit.key) || ""
            onTextChanged: {
                if (edit.active && !edit.agent.busy) {
                    edit.panel.session.inputs.set(edit.key, text)
                }
            }
        },
        Paragraph {
            visible: edit.demo || (edit.active && !!edit.agent.turn)
            text: edit.demo ? (edit.added ? edit.labels.routeAskDemoDone : edit.example) : edit.agent.question
            color: Skin.colors.ink
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.strong
        },
        RowLayout {
            visible: edit.active && !!edit.agent.chat && !edit.agent.turn
            Layout.fillWidth: true
            spacing: Skin.space.md
            Choice {
                objectName: "route-agent-model"
                label: edit.labels.model
                items: edit.agent.models
                value: edit.agent.form.modelKey
                enabled: !edit.agent.busy
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                onPicked: id => {
                    edit.agent.form.choose(id)
                    edit.agent.form.mode = edit.agent.form.defaultMode()
                }
            }
            Choice {
                objectName: "route-agent-mode"
                visible: items.length > 0
                label: edit.labels.mode
                items: edit.agent.modes
                value: edit.agent.form.mode
                enabled: !edit.agent.busy
                Layout.preferredWidth: edit.narrow ? Skin.sizes.narrowField : Skin.sizes.choiceWidth
                Layout.minimumWidth: 0
                onPicked: id => edit.agent.form.mode = id
            }
        },
        Paragraph {
            visible: edit.active && !!edit.agent.chat && !edit.agent.busy
            text: !edit.agent.form.agent ? edit.labels.noModel
                : !edit.agent.form.valid ? edit.labels.chooseMode
                : edit.readOnlyMode ? edit.labels.routeAskRead : edit.labels.routeAskScope
            color: !edit.agent.form.valid || edit.readOnlyMode ? Skin.colors.pending : Skin.colors.muted
        },
        RowLayout {
            visible: edit.active
            Layout.fillWidth: true
            DeskButton {
                objectName: "route-agent-chat"
                visible: !!edit.agent.chat
                Layout.minimumWidth: 0
                symbol: "chat"
                text: edit.labels.routeAgentOpen
                ink: Skin.colors.accent
                onClicked: edit.agent.openChat(edit.agent.chat)
            }
            DeskButton {
                objectName: "route-agent-retry"
                visible: !!edit.agent.error
                text: edit.labels.retry
                symbol: "refresh"
                onClicked: edit.agent.open(edit.feed.profile)
            }
            DeskButton {
                objectName: "route-agent-stop"
                visible: !!edit.agent.turn
                enabled: !edit.agent.action
                symbol: "stop"
                text: edit.labels.stop
                onClicked: edit.agent.query("stop", {turnId: edit.agent.turn})
            }
            Item { Layout.fillWidth: true }
        }
    ]
}
