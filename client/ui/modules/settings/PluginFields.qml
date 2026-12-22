pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: editor

    required property var pane
    required property var card
    property bool details: false
    property bool updateAvailable: false
    signal update()
    readonly property var labels: pane.labels
    readonly property var book: pane.book
    readonly property var rows: card ? (card.settings || []).map(field =>
        placed(book.dynamic(card, field, "plugins"))) : []
    readonly property var groups: book.pluginGroups(card, rows)

    function placed(field) {
        return Object.assign({}, field, {section: pane.section, tab: pane.tab})
    }

    spacing: 0

    SettingRow {
        visible: !!editor.card
        pane: editor.pane
        heading: true
        field: editor.placed(editor.book.pluginToggle(editor.card || {id: "", name: ""}))
    }
    SettingsHint {
        visible: !!editor.card?.incompatible || !!editor.card?.needsRestart
        Layout.topMargin: Skin.space.lg
        text: editor.card?.incompatible ? editor.labels.prefIncompatible : editor.labels.prefPluginRestart
        ink: Skin.colors.pending
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.md
        visible: editor.pane.section === "plugins"
        spacing: Skin.space.md
        Repeater {
            model: [editor.labels.settings, editor.labels.prefPluginDetails]
            DeskButton {
                required property int index
                required property string modelData
                objectName: "pluginPage-" + index
                Layout.fillWidth: true
                Layout.preferredWidth: 1
                flatStyle: true
                selected: editor.details === (index === 1)
                text: modelData
                onClicked: editor.details = !!index
            }
        }
    }
    ColumnLayout {
        visible: editor.details
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.topMargin: Skin.space.lg
        SettingsDetail {
            title: editor.labels.prefIdentifier
            value: editor.card?.id || ""
        }
        SettingsDetail {
            title: editor.labels.version
            value: editor.card?.version || "—"
        }
        SettingsDetail {
            title: editor.labels.prefSystemPlugin
            value: editor.card?.system ? editor.labels.prefEnabled : editor.labels.prefDisabled
        }
        SettingsDetail {
            visible: !!value
            title: editor.labels.prefGitSource
            value: editor.card?.install?.source.url || ""
        }
        SettingsHint {
            visible: !!editor.card?.install?.localChanges
            text: editor.labels.prefLocalChanges
            ink: Skin.colors.warn
        }
        DeskButton {
            objectName: "packageUpdate"
            visible: !!editor.card?.install?.source.url
            primary: !!editor.card?.install?.updateAvailable
            text: editor.labels.prefGitVersionChoice
            enabled: editor.updateAvailable && !editor.card?.install?.localChanges
            onClicked: editor.update()
        }
    }
    ColumnLayout {
        visible: !editor.details
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: 0
        Repeater {
            model: editor.groups
            ColumnLayout {
                id: fieldGroup
                required property var modelData
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: 0
                Caption {
                    visible: !!text
                    Layout.fillWidth: true
                    Layout.topMargin: Skin.space.xxl
                    Layout.bottomMargin: Skin.space.xs
                    color: Skin.colors.accent
                    font.pixelSize: Skin.text.meta
                    font.weight: Skin.text.strong
                    font.letterSpacing: Skin.text.tracking
                    text: (fieldGroup.modelData.title || "").toUpperCase()
                    wrapMode: Text.Wrap
                }
                Repeater {
                    model: fieldGroup.modelData.rows
                    SettingRow {
                        required property int index
                        required property var modelData
                        pane: editor.pane
                        field: modelData
                        divider: index + 1 < fieldGroup.modelData.rows.length
                        inputWidth: fieldGroup.modelData.compact && number
                            ? Skin.sizes.narrowField : Skin.sizes.settingsChoice
                    }
                }
            }
        }
        SettingsHint {
            visible: !editor.rows.length && editor.pane.section === "plugins"
            Layout.topMargin: Skin.space.lg
            text: editor.labels.prefPluginNoFields
            subtle: true
        }
        SettingsHint {
            visible: editor.pane.section === "plugins"
            Layout.topMargin: Skin.space.lg
            text: editor.labels.prefBothDevices
            symbol: "rack"
        }
    }
}
