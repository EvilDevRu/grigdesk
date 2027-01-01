pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../shell"
import "../../theme"

AbstractButton {
    id: row

    required property var agents
    required property var card
    required property bool divided

    readonly property var labels: agents.labels
    readonly property var installer: agents.installer
    readonly property bool selected: agents.agent?.id === card.id
    readonly property bool compact: width < Skin.limits.agentStack
    readonly property bool narrow: width < Skin.limits.form
    readonly property bool full: width >= Skin.limits.split
    readonly property bool update: installer.canUpdate(card)
    // У работающей внешней копии ручной переход без новой версии
    // остаётся на вкладке установки.
    readonly property bool connectService: !!card.connection && !card.available
    readonly property bool install: connectService || (!card.installed && !!card.installation?.canInstall)
    readonly property bool actionable: update || install
    readonly property string name: card.name || card.id
    readonly property string status: agents.status(card)
    readonly property string detail: card.probeFailed ? status
        : [status, card.authLabel].filter(Boolean).join("  ·  ")
    readonly property int models: agents.modelsFor(card).length
    readonly property string version: card.version || "—"
    readonly property string latest: card.latest && (card.updateAvailable || !card.version) ? card.latest : ""

    objectName: "settingsAgent-" + card.id
    Layout.fillWidth: true
    Layout.minimumWidth: 0
    padding: full ? Skin.space.lg : Skin.space.md
    verticalPadding: Skin.space.settingsInset
    implicitHeight: Math.max(Skin.sizes.settingsLine, contentItem.implicitHeight + 2 * verticalPadding)
    Accessible.name: name + " · " + detail
    Accessible.checked: selected
    ToolTip.visible: hovered && (title.truncated || subtitle.truncated || subtitle.text !== detail)
    ToolTip.delay: Skin.motion.hint
    ToolTip.text: Format.tooltip(Accessible.name)
    onClicked: agents.choose(card.id)
    onVisualFocusChanged: {
        if (visualFocus) {
            agents.pane.reveal(row)
        }
    }

    function show(tab) {
        agents.pane.go("agents", tab, "", card.id)
    }

    background: ActionSurface {
        control: row
        selected: row.selected
        radius: Skin.radius.md
        Separator {
            visible: row.divided && !row.selected
            color: Skin.colors.settingsDivider
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.margins: row.padding
        }
        Rectangle {
            visible: row.selected
            width: Skin.sizes.mark
            anchors.left: parent.left
            anchors.top: parent.top
            anchors.bottom: parent.bottom
            anchors.topMargin: Skin.space.md
            anchors.bottomMargin: Skin.space.md
            color: Skin.colors.accent
            radius: Skin.radius.xs
        }
    }

    component ShortcutButton: DeskButton {
        flatStyle: true
        onVisualFocusChanged: {
            if (visualFocus) {
                row.agents.pane.reveal(row)
            }
        }
    }

    // На телефоне основное действие остаётся рядом с названием.
    // Остальные кнопки занимают второй ряд с независимой шириной версии.
    contentItem: GridLayout {
        columns: row.compact ? 4 : 6
        columnSpacing: row.full ? Skin.space.lg : Skin.space.xs
        rowSpacing: Skin.space.sm

        RowLayout {
            objectName: "settingsAgentName-" + row.card.id
            Layout.row: 0
            Layout.column: 0
            Layout.columnSpan: row.compact && !row.actionable ? 4 : 1
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: row.narrow ? Skin.space.md : Skin.space.lg

            ProviderIcon {
                provider: row.card.id
                providerColor: row.card.color
                size: row.narrow ? Skin.sizes.avatarSmall : Skin.sizes.avatarRow
                ProviderUpdateDot {
                    visible: !!row.card.updateAvailable
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.tiny
                Caption {
                    id: title
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: row.name
                    font.pixelSize: Skin.text.brand
                    font.weight: Skin.text.strong
                }
                RowLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.sm
                    Dot {
                        color: row.card.available ? Skin.colors.ok
                            : row.card.probeFailed ? Skin.colors.warn
                            : row.card.installed ? Skin.colors.pending : Skin.colors.muted
                    }
                    TextMetrics {
                        id: detailSize
                        text: row.detail
                        font: subtitle.font
                    }
                    Caption {
                        id: subtitle
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: !row.card.installed || detailSize.advanceWidth > width ? row.status : row.detail
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                        fontSizeMode: Text.HorizontalFit
                        minimumPixelSize: Skin.text.meta
                    }
                }
            }
        }
        ShortcutButton {
            objectName: "settingsAgentVersion-" + row.card.id
            Layout.row: row.compact ? 1 : 0
            Layout.column: row.compact ? 0 : 1
            Layout.fillWidth: row.compact
            Layout.minimumWidth: 0
            Layout.preferredWidth: Skin.sizes.agentVersion
            alignLeft: true
            leftPadding: row.compact ? 0 : Skin.space.xs
            rightPadding: Skin.space.xs
            text: !row.latest ? row.version : row.card.version ? row.version + " → " + row.latest
                : row.labels.prefAgentLatest.replace("{version}", () => row.latest)
            ink: hovered ? Skin.colors.accent : row.card.updateAvailable
                ? Skin.colors.pending : Skin.colors.soft
            description: [row.labels.prefInstall, row.name, row.version, row.card.latest]
                .filter(Boolean).join(" · ")
            onClicked: row.show(4)
        }
        ShortcutButton {
            objectName: "settingsAgentModels-" + row.card.id
            Layout.row: row.compact ? 1 : 0
            Layout.column: row.compact ? 1 : 2
            Layout.preferredWidth: row.full ? Skin.sizes.agentModels : Skin.sizes.shortRow
            leftPadding: row.full ? Skin.space.compact : Skin.space.xs
            symbol: "layers"
            text: row.full ? row.labels.prefModels + "  " + row.models : String(row.models)
            description: row.name + " · " + row.labels.prefModels + " · " + row.models
            onClicked: row.show(2)
        }
        Item {
            visible: !row.compact || row.actionable
            Layout.row: 0
            Layout.column: row.compact ? 1 : 3
            Layout.columnSpan: row.compact ? 3 : 1
            Layout.preferredWidth: row.compact ? quick.implicitWidth : Skin.sizes.agentAction
            implicitHeight: row.actionable ? quick.implicitHeight : 0
            Layout.alignment: Qt.AlignRight
            ShortcutButton {
                id: quick
                objectName: "settingsAgentAction-" + row.card.id
                anchors.right: parent.right
                visible: row.actionable
                enabled: !row.agents.pane.busy
                    && (row.connectService || !row.installer.busy && row.installer.available)
                symbol: "download"
                flatStyle: false
                primary: row.update
                text: row.update ? row.labels.prefAgentUpdate : row.labels.prefAgentInstall
                description: text + " · " + row.name
                onClicked: {
                    row.agents.choose(row.card.id)
                    if (row.connectService) {
                        row.agents.openConnection(row.card)
                    } else {
                        row.installer.begin(row.card, row.update ? "update" : "install")
                    }
                }
            }
        }
        ShortcutButton {
            objectName: "settingsAgentAccess-" + row.card.id
            Layout.row: row.compact ? 1 : 0
            Layout.column: row.compact ? 2 : 4
            Layout.preferredWidth: row.full ? Skin.sizes.agentAccess : Skin.sizes.button
            enabled: !!row.card.accessProfiles?.supported || !!row.card.quotaLogin
                || !!row.card.connection && !!row.card.available
            Accessible.ignored: !enabled
            opacity: enabled ? 1 : 0
            text: row.full ? row.labels.prefAccess : ""
            symbol: "key"
            description: (row.card.connection ? row.labels.prefAccess : row.labels.prefProfileManage)
                + " · " + row.name
            onClicked: {
                if (row.card.connection) {
                    row.agents.openConnection(row.card)
                } else {
                    row.show(1)
                }
            }
        }
        ShortcutButton {
            readonly property bool options: !!row.card.settings?.length
            objectName: "settingsAgentOptions-" + row.card.id
            Layout.row: row.compact ? 1 : 0
            Layout.column: row.compact ? 3 : 5
            enabled: options || !!row.card.mcp
            Accessible.ignored: !enabled
            opacity: enabled ? 1 : 0
            symbol: options ? "settings" : "integrate"
            description: (options ? row.labels.prefOptions : "MCP") + " · " + row.name
            onClicked: row.show(options ? 5 : 6)
        }
    }
}
