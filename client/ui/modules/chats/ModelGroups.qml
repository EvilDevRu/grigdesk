pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ListView {
    id: nav

    required property ModelPickerState picker
    required property bool compact
    readonly property var labels: picker.labels

    signal chosen(string key)

    clip: true
    orientation: compact ? ListView.Horizontal : ListView.Vertical
    boundsBehavior: Flickable.StopAtBounds
    spacing: Skin.space.micro
    model: [
        {key: "quick", label: labels.modelQuick, symbol: "bolt"},
        {key: "all", label: labels.modelAll, symbol: "grid", entries: picker.models}
    ].concat(picker.providers)
    ScrollBar.vertical: ScrollBar {
        policy: nav.compact ? ScrollBar.AlwaysOff : ScrollBar.AsNeeded
    }
    ScrollBar.horizontal: ScrollBar {
        policy: nav.compact ? ScrollBar.AsNeeded : ScrollBar.AlwaysOff
    }
    delegate: Item {
        id: row
        required property int index
        required property var modelData
        readonly property bool active: nav.picker.active === modelData.key
        readonly property bool divider: index === 2 && !nav.compact

        width: nav.compact ? Skin.sizes.menuItem : nav.width
        height: nav.compact ? nav.height
            : Math.max(Skin.sizes.button, Skin.sizes.panelGroup) + (divider ? Skin.space.xxl : 0)

        Separator {
            visible: row.divider
            anchors.horizontalCenter: parent.horizontalCenter
            width: parent.width - Skin.space.lg * 2
            y: Skin.space.row
        }
        AbstractButton {
            id: group
            objectName: "modelGroup-" + row.modelData.key
            width: parent.width
            height: parent.height - (row.divider ? Skin.space.xxl : 0)
            anchors.bottom: parent.bottom
            horizontalPadding: nav.compact ? 0 : Skin.space.lg
            Accessible.name: row.modelData.label
            Accessible.selected: row.active
            ToolTip.visible: hovered && (nav.compact || title.truncated)
            ToolTip.text: Format.tooltip(row.modelData.label)
            ToolTip.delay: Skin.motion.hint
            onActiveFocusChanged: {
                if (activeFocus) {
                    nav.positionViewAtIndex(row.index, ListView.Contain)
                }
            }
            onClicked: nav.chosen(row.modelData.key)

            background: ActionSurface {
                control: group
                selected: row.active
            }
            contentItem: RowLayout {
                spacing: Skin.space.inlineGap
                Glyph {
                    visible: !!row.modelData.symbol
                    name: row.modelData.symbol || ""
                    ink: row.active ? Skin.colors.accent : Skin.colors.soft
                    Layout.alignment: Qt.AlignCenter
                }
                ProviderIcon {
                    visible: !row.modelData.symbol
                    provider: row.modelData.id || ""
                    providerColor: row.modelData.color || ""
                    size: Skin.sizes.icon
                    Layout.alignment: Qt.AlignCenter
                }
                Caption {
                    id: title
                    visible: !nav.compact
                    Layout.fillWidth: true
                    text: row.modelData.label
                    color: row.active ? Skin.colors.accent : Skin.colors.ink
                    font.weight: row.active ? Skin.text.strong : Skin.text.regular
                }
                Caption {
                    visible: !nav.compact && !!row.modelData.entries
                    text: String(row.modelData.entries?.length || 0)
                    color: row.active ? Skin.colors.accent : Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
        }
    }
}
