pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property bool compact: width < Skin.limits.conversation
    readonly property bool changed: !!pane.session.edit("device", "tint")
        || !!pane.session.edit("device", "customAccent")

    spacing: Skin.space.lg
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        Caption {
            objectName: "pref-theme"
            text: view.labels.theme
            font.pixelSize: Skin.text.brand
            font.weight: Skin.text.strong
        }
        Dot {
            visible: !!view.pane.session.edit("device", "theme")
        }
    }
    GridLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        uniformCellWidths: true
        columns: view.compact ? 2 : 4
        rowSpacing: Skin.space.md
        columnSpacing: view.compact ? Skin.space.md : Skin.space.panel
        Repeater {
            model: Skin.options.themes
            ThemeTile {
                required property int index
                required property string modelData
                Layout.fillWidth: true
                Layout.preferredWidth: 1
                Layout.minimumWidth: 0
                app: view.pane
                title: view.labels[modelData]
                number: index
                chosen: view.pane.draft.theme === index
            }
        }
    }
    GridLayout {
        Layout.fillWidth: true
        Layout.minimumHeight: Skin.sizes.formRow
        columns: view.compact ? 1 : 2
        columnSpacing: Skin.space.lg
        rowSpacing: Skin.space.xs
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Caption {
                font.pixelSize: Skin.text.label
                text: view.labels.prefColor
            }
            Dot { visible: view.changed }
            Item { Layout.fillWidth: true }
        }
        RowLayout {
            Layout.fillWidth: view.compact
            Layout.minimumWidth: 0
            spacing: Skin.space.lg
            AccentPicker {
                objectName: "pref-tint"
                Layout.fillWidth: view.compact
                Layout.minimumWidth: 0
                labels: view.labels
                draft: view.pane.draft
                onPick: index => view.pane.change("tint", index)
            }
            Search {
                objectName: "pref-customAccent"
                Layout.preferredWidth: Skin.sizes.usageReset + Skin.space.section
                Layout.minimumWidth: 0
                searchIcon: false
                Accessible.name: view.labels.customAccent
                placeholderText: String(Skin.colors.picked).toUpperCase()
                maximumLength: 7
                clearLabel: view.labels.clear
                invalid: !!view.pane.session.edit("device", "customAccent")?.invalid
                text: view.pane.draft.customAccent
                onTextEdited: view.pane.change("customAccent", text)
                onCleared: view.pane.change("customAccent", "")
                onActiveFocusChanged: {
                    if (activeFocus) {
                        view.pane.reveal(this)
                    }
                }
            }
        }
    }
    Caption {
        visible: !!view.pane.session.edit("device", "customAccent")?.invalid
        text: view.labels.accentError
        color: Skin.colors.warn
        wrapMode: Text.Wrap
        Layout.fillWidth: true
    }
    Separator {
        Layout.fillWidth: true
        color: Skin.colors.settingsDivider
    }
}
