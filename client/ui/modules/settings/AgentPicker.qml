pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../shell"
import "../../theme"

Flow {
    id: picker

    required property var agents

    objectName: "settingsAgentPicker"
    spacing: Skin.space.sm

    Repeater {
        model: picker.agents.cards
        DeskButton {
            id: button

            required property var modelData
            readonly property string title: modelData.name || modelData.id
            readonly property var labels: picker.agents.labels

            objectName: "settingsAgent-" + modelData.id
            width: Math.min(picker.width, contentItem.implicitWidth + leftPadding + rightPadding)
            leftPadding: Skin.space.row
            rightPadding: leftPadding
            implicitHeight: Skin.sizes.button + Skin.space.sm
            selected: picker.agents.agent?.id === modelData.id
            description: title + " · " + picker.agents.status(modelData)
                + (modelData.updateAvailable ? "\n" + labels.prefNewVersion : "")
            Accessible.checked: selected
            onClicked: picker.agents.choose(modelData.id)
            onVisualFocusChanged: {
                if (visualFocus) {
                    picker.agents.pane.reveal(button)
                }
            }

            contentItem: RowLayout {
                spacing: Skin.space.md
                ProviderIcon {
                    provider: button.modelData.id
                    providerColor: button.modelData.color
                    size: Skin.sizes.iconTitle
                    ProviderUpdateDot {
                        visible: !!button.modelData.updateAvailable
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: button.title
                    font.weight: Skin.text.medium
                    color: button.selected ? Skin.colors.accent : Skin.colors.ink
                }
            }
        }
    }
}
