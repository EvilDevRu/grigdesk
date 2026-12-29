pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: kit
    required property var labels
    required property var draft
    signal change(string key, var value)
    signal reveal(Item element)

    readonly property bool compact: width < Skin.limits.panel
    readonly property var states: ["kitReady", "kitBusy", "kitEmpty", "kitError"]
    property string stateKey: states[0]
    property int progress: 65
    property bool accented: true
    property string notification: ""
    property string exampleTitle: labels.kitExample

    spacing: compact ? Skin.space.md : Skin.space.lg

    component Heading: Caption {
        Layout.fillWidth: true
        font.pixelSize: Skin.text.label
        font.weight: Skin.text.strong
    }

    component Note: Caption {
        Layout.fillWidth: true
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }

    component Card: PopupSurface {
        id: card
        default property alias elements: body.data
        readonly property int inset: kit.compact ? Skin.space.lg : Skin.space.xl
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        Layout.preferredWidth: 1
        color: Skin.colors.panel
        implicitHeight: body.implicitHeight + inset * 2

        ColumnLayout {
            id: body
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.top: parent.top
            anchors.margins: card.inset
            spacing: Skin.space.row
        }
    }

    GridLayout {
        Layout.fillWidth: true
        columns: kit.compact ? 1 : 3
        columnSpacing: Skin.space.lg
        rowSpacing: Skin.space.sm
        Repeater {
            model: ["theme", "rounding", "density"]
            GridLayout {
                id: field
                required property string modelData
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredWidth: 1
                columns: kit.compact ? 2 : 1
                rowSpacing: Skin.space.sm
                columnSpacing: Skin.space.md
                Note {
                    text: kit.labels[field.modelData]
                }
                StyleChoice {
                    objectName: "kit-" + key
                    Layout.maximumWidth: kit.compact ? Skin.sizes.narrowField : Infinity
                    key: field.modelData
                    draft: kit.draft
                    labels: kit.labels
                    onChange: (field, next) => kit.change(field, next)
                }
            }
        }
    }
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        Caption {
            text: kit.labels.accent
            color: Skin.colors.soft
        }
        AccentPicker {
            prefix: "kit-"
            Layout.preferredWidth: Skin.sizes.formField
            Layout.maximumWidth: Skin.sizes.formField
            labels: kit.labels
            draft: kit.draft
            onPick: index => kit.change("tint", index)
        }
        Item { Layout.fillWidth: true }
        Caption {
            visible: !kit.compact
            color: Skin.colors.accent
            font.weight: Skin.text.medium
            text: String(Skin.colors.accent).toUpperCase()
        }
    }
    Note { text: kit.labels.kitHint }

    Card {
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.lg
            Avatar {
                project: "grigdesk"
                title: "GrigDesk"
                size: Skin.sizes.navigation
            }
            ColumnLayout {
                Layout.fillWidth: true
                spacing: Skin.space.xs
                PanelTitle {
                    Layout.fillWidth: true
                    title: kit.labels.kitTitle
                    compact: true
                    multiline: true
                }
                Note {
                    text: Skin.text.family + "  ·  " + Math.round(Skin.zoom * 100) + "%  ·  "
                        + kit.labels[Skin.options.weights[kit.draft.weight]]
                }
            }
            RowLayout {
                visible: !kit.compact
                spacing: Skin.space.sm
                Repeater {
                    model: [Skin.colors.accent, Skin.colors.ok, Skin.colors.pending, Skin.colors.warn]
                    Dot {
                        required property color modelData
                        color: modelData
                        implicitWidth: Skin.sizes.iconDetail
                    }
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Caption {
                visible: !kit.compact
                Layout.fillWidth: true
                text: kit.labels.agents
                color: Skin.colors.soft
            }
            Repeater {
                model: ProviderMarks.items
                ProviderIcon {
                    required property var modelData
                    provider: modelData.id
                    size: Skin.sizes.iconAction
                    Accessible.name: provider
                }
            }
        }
    }
    GridLayout {
        Layout.fillWidth: true
        columns: kit.compact ? 1 : 2
        columnSpacing: Skin.space.lg
        rowSpacing: Skin.space.lg
        Card {
            Heading { text: kit.labels.kitActions }
            EditableCaption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                labels: kit.labels
                actionName: "kit-rename"
                fieldName: "kit-title"
                value: kit.exampleTitle
                onSubmitted: next => {
                    kit.exampleTitle = next || kit.labels.kitExample
                    finish()
                }
            }
            Search {
                id: example
                objectName: "kit-input"
                Layout.fillWidth: true
                clearLabel: kit.labels.clear
                searchIcon: false
                placeholderText: kit.labels.kitText
                maximumLength: 80
                onAccepted: showNotice.click()
            }
            RowLayout {
                spacing: Skin.space.md
                DeskButton {
                    id: showNotice
                    objectName: "kit-show"
                    primary: kit.accented
                    symbol: "info"
                    text: kit.labels.kitShow
                    onClicked: {
                        kit.notification = example.text.trim() || kit.exampleTitle
                        kit.reveal(notice)
                    }
                }
                DeskButton {
                    enabled: false
                    text: kit.labels.kitDisabled
                }
            }
            RowLayout {
                Layout.fillWidth: true
                Caption {
                    Layout.fillWidth: true
                    text: kit.labels.kitToggle
                    wrapMode: Text.Wrap
                }
                DeskToggle {
                    objectName: "kit-toggle"
                    label: kit.labels.kitToggle
                    checked: kit.accented
                    onClicked: kit.accented = !kit.accented
                }
            }
        }
        Card {
            Heading { text: kit.labels.kitStates }
            Choice {
                objectName: "kit-state"
                Layout.fillWidth: true
                label: kit.labels.kitStates
                items: kit.states.map(key => ({
                    id: key,
                    label: kit.labels[key]
                }))
                value: kit.stateKey
                onPicked: id => kit.stateKey = id
            }
            EmptyList {
                visible: kit.stateKey !== "kitReady"
                Layout.fillWidth: true
                Layout.preferredHeight: Skin.sizes.shortRow
                labels: kit.labels
                busy: kit.stateKey === "kitBusy"
                failure: kit.stateKey === "kitError" ? "offline" : ""
                actionName: "kit-retry"
                actionText: failure ? kit.labels.retry : ""
                onTriggered: kit.stateKey = "kitReady"
            }
            RowLayout {
                visible: kit.stateKey === "kitReady"
                Layout.fillWidth: true
                spacing: Skin.space.sm
                Caption {
                    Layout.fillWidth: true
                    text: kit.labels.kitProgress
                    color: Skin.colors.soft
                }
                Caption {
                    text: kit.progress + "%"
                    color: Skin.colors.accent
                }
                Repeater {
                    model: ["minus", "plus"]
                    DeskButton {
                        required property string modelData
                        readonly property int delta: modelData === "plus" ? 5 : -5
                        objectName: "kit-" + modelData
                        symbol: modelData
                        description: kit.labels.kitProgress + (delta > 0 ? " +" : " ") + delta + "%"
                        enabled: kit.progress + delta >= 0 && kit.progress + delta <= 100
                        onClicked: kit.progress += delta
                    }
                }
            }
            ProgressTrack {
                objectName: "kit-progress"
                Layout.fillWidth: true
                value: kit.progress / 100
                visible: kit.stateKey === "kitReady"
            }
            RowLayout {
                visible: kit.stateKey === "kitReady"
                Layout.fillWidth: true
                spacing: Skin.space.sm
                Caption {
                    Layout.fillWidth: true
                    text: kit.labels.boardTimer
                    color: Skin.colors.soft
                }
                Glyph {
                    name: "clock"
                    ink: Skin.colors.ok
                    size: Skin.sizes.iconDetail
                }
                TimerValue {
                    id: exampleTimer
                    readonly property double started: Math.floor(Date.now() / 1000)
                    task: ({started})
                    now: Date.now()
                    Timer {
                        interval: 1000
                        repeat: true
                        running: exampleTimer.visible
                        onTriggered: exampleTimer.now = Date.now()
                    }
                }
            }
            RowLayout {
                id: tabs

                property bool sessions: false

                Layout.fillWidth: true
                spacing: Skin.space.xs
                Accessible.role: Accessible.PageTabList
                Accessible.name: kit.labels.ssh

                Caption {
                    Layout.fillWidth: true
                    text: kit.labels.ssh
                    color: Skin.colors.soft
                }
                ListTab {
                    Layout.minimumWidth: 0
                    KeyNavigation.right: sessionsTab
                    compact: true
                    title: kit.labels.sshServersTab
                    number: 5
                    chosen: !tabs.sessions
                    onClicked: tabs.sessions = false
                }
                ListTab {
                    id: sessionsTab
                    Layout.minimumWidth: 0
                    compact: true
                    title: kit.labels.sshSessionsTab
                    number: 2
                    chosen: tabs.sessions
                    onClicked: tabs.sessions = true
                }
            }
        }
    }
    Notice {
        id: notice
        objectName: "kit-notice"
        visible: !!kit.notification
        Layout.fillWidth: true
        message: kit.notification
        closeLabel: kit.labels.close
        tone: Skin.colors.ok
        onDismiss: kit.notification = ""
    }
}
