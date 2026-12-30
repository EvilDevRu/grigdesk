pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: foot
    required property var pane
    readonly property var db: pane.db
    readonly property var session: db.session
    readonly property var access: session?.chatAccess
    readonly property var labels: pane.labels
    readonly property bool allowed: !!session?.agentAllowed
    readonly property bool eligible: !!session?.readOnlyActive && session.role === "read"
    readonly property bool supported: db.scopedGrants && (!allowed || !!access?.scope)
    readonly property bool ready: !db.busy && !db.changingAccess
    readonly property bool keys: pane.engine?.capabilities.browse === "keys"
    readonly property bool wide: width >= Skin.limits.dbSplit
    readonly property bool shortPanel: pane.height < Skin.limits.shortSheet
    readonly property string deadline: !access ? "" : access.duration === "15m"
        ? labels.dbUntil.replace("{time}", Format.time(access.expiresAt))
        : access.duration === "turn" ? labels.dbThisTurn : labels.dbUntilClose
    readonly property string status: db.changingAccess ? labels.dbScopePending
        : db.watchError ? labels.dbScopeUnknown
        : !eligible ? labels.dbScopeBlocked : !allowed ? labels.dbOffShort
        : access?.scope === "read" ? labels.dbSchemaAndData : keys ? labels.dbKeyAccess : labels.dbSchemaOnly
    spacing: Skin.space.xs

    /**
     * Между нажатием и отпусканием сервер мог отозвать доступ в другом окне.
     * Права меняются только у исходного поколения той же сессии.
     */
    function toggle(shown, data) {
        if (!ready || !shown || session?.id !== shown.id || session.generation !== shown.generation) {
            return
        }
        if (!data) {
            if (allowed) {
                db.send("revoke", {id: shown.id})
            } else if (eligible && !db.watchError) {
                pane.grant()
            }
        } else if (supported && access && (access.scope === "read" || !db.watchError)) {
            db.send("scope", {
                id: shown.id,
                generation: shown.generation,
                chatKey: access.chatKey,
                scope: access.scope === "read" ? "schema" : "read"
            })
        }
    }

    Separator {
        Layout.fillWidth: true
    }

    component Permission: RowLayout {
        id: option
        required property bool dataAccess
        readonly property string hint: dataAccess ? foot.labels.dbReadHint
            : foot.keys ? foot.labels.dbKeyGrantHint : foot.labels.dbGrantHint

        Layout.fillWidth: true
        Layout.preferredWidth: 1
        Layout.minimumWidth: 0
        spacing: Skin.space.xs
        ToolTip.visible: hover.hovered
        ToolTip.text: Format.tooltip(hint)
        ToolTip.delay: Skin.motion.hint

        HoverHandler {
            id: hover
        }
        DeskToggle {
            id: control
            property var pressedSession: null
            objectName: option.dataAccess ? "db-read-access" : "db-agent-access"
            compact: true
            label: option.dataAccess ? foot.labels.dbAllowRead : foot.labels.dbAccess
            checked: option.dataAccess ? foot.access?.scope === "read" : foot.allowed
            enabled: foot.ready && foot.eligible && (!option.dataAccess || foot.allowed)
                && (checked || !foot.db.watchError)
            Accessible.description: option.hint
            Accessible.checkable: true
            onPressed: pressedSession = foot.session
            onCanceled: pressedSession = null
            onClicked: {
                foot.toggle(pressedSession, option.dataAccess)
                pressedSession = null
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.micro
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: control.label
                font.pixelSize: foot.wide ? Skin.text.body : Skin.text.caption
                fontSizeMode: Text.HorizontalFit
                minimumPixelSize: Skin.text.meta
                font.weight: Skin.text.strong
                color: control.enabled ? Skin.colors.ink : Skin.colors.muted
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !foot.shortPanel
                font.pixelSize: Skin.text.caption
                color: foot.db.watchError ? Skin.colors.warn
                    : control.checked ? Skin.colors.ok : Skin.colors.muted
                text: !option.dataAccess ? foot.status
                    : control.checked ? foot.labels.dbApproval : foot.labels.dbNoData
            }
        }
    }

    GridLayout {
        Layout.fillWidth: true
        columns: foot.wide ? 2 : 1
        columnSpacing: Skin.space.lg
        rowSpacing: Skin.space.micro
        RowLayout {
            visible: foot.supported
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: foot.wide ? Skin.sizes.dbDirectory * 1.5 : 1
            spacing: Skin.space.sm
            Permission {
                dataAccess: false
            }
            Permission {
                dataAccess: true
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            DeskButton {
                objectName: "db-access"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                symbol: "shield"
                text: foot.access ? foot.labels.dbScopeUntil.replace("{time}", foot.deadline)
                    .replace("{chat}", foot.access.title)
                    : foot.allowed ? foot.labels.dbProjectWide : foot.labels.dbClosed
                description: foot.labels.dbAccess + " · " + text
                enabled: foot.ready
                ink: foot.allowed ? Skin.colors.ok : Skin.colors.muted
                font.pixelSize: Skin.text.caption
                flatStyle: true
                alignLeft: true
                onClicked: foot.pane.grant()
            }
            DeskButton {
                objectName: "db-access-action"
                text: foot.allowed ? foot.labels.dbRevoke : foot.labels.dbSetup
                font.pixelSize: Skin.text.caption
                enabled: foot.ready
                ink: foot.allowed ? Skin.colors.warn : Skin.colors.accent
                flatStyle: foot.allowed
                selected: !foot.allowed
                onClicked: {
                    if (foot.allowed) {
                        foot.db.send("revoke", {id: foot.db.selected})
                    } else {
                        foot.pane.grant()
                    }
                }
            }
        }
    }
}
