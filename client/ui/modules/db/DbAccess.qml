pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"
import "../../services"

DbForm {
    id: view
    required property var pane
    readonly property var db: pane.db
    readonly property var labels: pane.labels
    readonly property var session: db.session
    readonly property var access: session?.chatAccess
    readonly property bool allowed: !!session?.agentAllowed
    readonly property bool eligible: !!session?.readOnlyActive && session.role === "read"
    readonly property bool keys: pane.engine?.capabilities.browse === "keys"
    readonly property bool dataAccess: !db.scopedGrants || (allowed ? access?.scope === "read" : reading)
    property bool reading: false
    readonly property var target: pane.targets.find(item => item.chatKey === recipient)
    readonly property var durations: [
        {
            id: "turn",
            label: labels.dbTurn
        },
        {
            id: "15m",
            label: labels.db15
        },
        {
            id: "session",
            label: labels.dbLifetime
        }
    ]
    property string recipient: ""
    property string duration: ""
    readonly property var choices: pane.targets.map(item => ({
        id: item.chatKey,
        label: (item.runId ? "●  " : "") + item.title
    }))

    /**
     * Предпочитаем уже выбранный разговор. Если таких разговоров несколько,
     * оставляем явный выбор вместо выдачи прав первому в списке.
     */
    function suggest() {
        reading = false
        const current = db.nav.desk.chatId
        recipient = pane.targets.some(t => t.chatKey === current) ? current
            : pane.targets.length === 1 ? pane.targets[0].chatKey : ""
        duration = target?.runId ? "turn" : "15m"
    }
    Component.onCompleted: suggest()
    Connections {
        target: view.pane
        function onTargetsChanged() {
            view.suggest()
        }
    }

    DbCard {
        db: view.db
        entry: view.session
        Layout.fillWidth: true
        onClicked: view.pane.navigateBack()
    }
    RowLayout {
        Glyph {
            name: "spark"
            ink: Skin.colors.accent
        }
        DbText {
            color: Skin.colors.ink
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.strong
            text: view.labels.dbAgent
        }
        DbBadge {
            label: view.allowed ? view.labels.dbOn : view.labels.dbOffShort
            tone: view.allowed ? Skin.colors.ok : Skin.colors.muted
        }
    }
    DbText {
        visible: view.allowed || !view.eligible
        text: !view.allowed ? view.labels.dbReadRequired
            : !view.access ? view.labels.dbProjectWide
            : view.access.title + "\n" + (view.access.duration === "15m"
                ? view.labels.dbUntil.replace("{time}", Format.time(view.access.expiresAt))
                : view.durations.find(t => t.id === view.access.duration)?.label || "")
        color: view.allowed ? Skin.colors.ok : Skin.colors.warn
    }
    ColumnLayout {
        visible: !view.allowed && view.eligible
        spacing: Skin.space.sm
        DbLabel {
            text: view.labels.dbChat
        }
        Choice {
            objectName: "db-recipient"
            Layout.fillWidth: true
            visible: !!view.choices.length
            label: view.labels.dbChat
            items: view.choices
            value: view.recipient
            onPicked: id => {
                view.reading = false
                view.recipient = id
                view.duration = view.target?.runId ? "turn" : "15m"
            }
        }
        DbText {
            visible: !view.choices.length
            text: view.db.busy ? view.labels.loading : view.labels.dbNoChat
        }
        DbText {
            visible: !!view.target
            text: (view.target?.title || "") + "  ·  " + view.recipient
            font.pixelSize: Skin.text.caption
        }
        DbLabel {
            visible: !!view.target
            text: view.labels.dbDuration
        }
        Choice {
            objectName: "db-duration"
            Layout.fillWidth: true
            visible: !!view.target
            label: view.labels.dbDuration
            value: view.duration
            items: view.durations.filter(d => d.id !== "turn" || !!view.target?.runId)
            onPicked: id => view.duration = id
        }
    }

    RowLayout {
        visible: view.db.scopedGrants && view.eligible && !view.allowed
        Layout.fillWidth: true
        DeskToggle {
            objectName: "db-permit-data"
            label: view.labels.dbAllowRead
            checked: view.reading
            enabled: !!view.target
            onClicked: view.reading = !checked
        }
        ColumnLayout {
            spacing: Skin.space.xs
            DbLabel {
                text: view.labels.dbAllowRead
            }
            DbText {
                font.pixelSize: Skin.text.caption
                text: view.labels.dbReadHint
            }
        }
    }
    Rectangle {
        Layout.fillWidth: true
        visible: !view.allowed || !!view.access
        implicitHeight: details.implicitHeight + Skin.space.lg * 2
        radius: Skin.radius.card
        color: Skin.colors.base
        border.color: Skin.colors.line
        ColumnLayout {
            id: details
            anchors.centerIn: parent
            width: parent.width - Skin.space.lg * 2
            spacing: Skin.space.row
            Repeater {
                model: [
                    [view.keys ? view.labels.dbKeyAccess : view.labels.dbSchema, view.labels.dbAsk],
                    [view.labels.dbReading, view.dataAccess ? view.labels.dbAsk : view.labels.dbNoData],
                    [view.labels.dbWriting, view.labels.dbDenied],
                    [view.labels.dbSshCommands, view.labels.dbSeparate]
                ]
                delegate: RowLayout {
                    required property var modelData
                    Layout.fillWidth: true
                    DbText {
                        text: parent.modelData[0]
                    }
                    Caption {
                        text: parent.modelData[1]
                        font.pixelSize: Skin.text.caption
                    }
                }
            }
        }
    }
    DbText {
        visible: !view.allowed || !!view.access
        text: view.keys ? view.labels.dbKeyGrantHint : view.labels.dbGrantHint
    }
    DeskButton {
        objectName: "db-grant"
        visible: !view.allowed && view.eligible
        Layout.fillWidth: true
        primary: true
        enabled: !!view.target && !!view.duration && !view.db.watchError && !view.db.changingAccess
        text: view.dataAccess ? view.labels.dbGrant
            : view.keys ? view.labels.dbAllowKeys : view.labels.dbGrantAction
        onClicked: view.db.send("grant", {
            id: view.session.id,
            generation: view.session.generation,
            chatKey: view.recipient,
            scope: !view.db.scopedGrants ? "" : view.reading ? "read" : "schema",
            runId: view.target.runId,
            duration: view.duration
        })
    }
    DeskButton {
        objectName: "db-revoke"
        Layout.fillWidth: true
        visible: view.allowed
        symbol: "lock"
        text: view.labels.dbRevokeFull
        ink: Skin.colors.warn
        onClicked: view.db.send("revoke", {id: view.session.id})
    }
    DeskButton {
        objectName: "db-example"
        Layout.fillWidth: true
        visible: view.db.demo && !!view.access && !view.db.waiting.length
        text: view.labels.dbExample
        onClicked: view.db.send("example", {id: view.session.id})
    }
}
