pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Column {
    id: row

    required property var modelData
    required property int index
    required property ModelPickerState picker

    readonly property var entry: modelData.entry
    readonly property string title: entry.name || entry.id
    readonly property string provider: entry.providerName || entry.provider
    readonly property bool current: picker.currentKey === modelData.key
    readonly property bool pinned: picker.favorites.includes(modelData.key)
    readonly property bool stacked: modelData.mixed && width < Skin.limits.modelDetails
    readonly property string description: title + " · " + provider
        + (entry.id !== title ? " · " + entry.id : "")

    signal picked()
    signal starred()
    signal move(int direction)

    function focusModel() {
        choose.forceActiveFocus(Qt.TabFocusReason)
    }

    Separator {
        visible: !!row.modelData.heading && row.index > 0
        x: Skin.space.row
        width: row.width - x * 2
    }
    Caption {
        visible: !!row.modelData.heading
        width: row.width
        height: Skin.sizes.group
        leftPadding: Skin.space.row
        text: row.modelData.heading
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        font.weight: Skin.text.strong
    }

    ActionSurface {
        width: row.width
        height: row.stacked ? Skin.sizes.modelDetailRow : Skin.sizes.modelRow
        control: choose
        selected: row.current
        AbstractButton {
            id: choose
            objectName: "pickModel-" + row.modelData.key
            height: parent.height
            width: parent.width - favorite.width
            horizontalPadding: Skin.space.row
            Accessible.name: row.description
            Accessible.selected: row.current
            ToolTip.visible: hovered && (name.truncated || source.truncated || row.entry.id !== row.title)
            ToolTip.text: Format.tooltip(row.description)
            ToolTip.delay: Skin.motion.hint
            onClicked: row.picked()
            Keys.onUpPressed: row.move(-1)
            Keys.onDownPressed: row.move(1)
            Keys.onReturnPressed: row.picked()
            Keys.onEnterPressed: row.picked()
            onActiveFocusChanged: {
                if (activeFocus) {
                    row.ListView.view.currentIndex = row.index
                }
            }

            contentItem: RowLayout {
                spacing: Skin.space.inlineGap
                ProviderIcon {
                    provider: row.entry.provider
                    providerColor: row.entry.providerColor || ""
                    size: Skin.sizes.icon
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.micro
                    RowLayout {
                        Layout.fillWidth: true
                        spacing: Skin.space.sm
                        Caption {
                            id: name
                            Layout.maximumWidth: Math.ceil(implicitWidth) + Skin.space.hairline
                            Layout.fillWidth: true
                            color: row.current ? Skin.colors.accent : Skin.colors.ink
                            font.weight: row.current ? Skin.text.strong : Skin.text.regular
                            font.pixelSize: Skin.text.label
                            text: row.title
                        }
                        Glyph {
                            visible: row.current
                            name: "check"
                            ink: Skin.colors.accent
                            size: Skin.sizes.iconSmall
                            strokeWidth: Skin.sizes.emphasis
                        }
                        Item {
                            Layout.fillWidth: true
                        }
                    }
                    Caption {
                        Layout.fillWidth: true
                        visible: row.stacked
                        font.pixelSize: Skin.text.caption
                        color: Skin.colors.muted
                        text: row.provider
                    }
                }
                Caption {
                    id: source
                    visible: row.modelData.mixed && !row.stacked
                    Layout.maximumWidth: choose.width * 0.3
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                    text: row.provider
                }
            }
        }

        AbstractButton {
            id: favorite
            objectName: "starModel-" + row.modelData.key
            width: Skin.sizes.modelRow
            height: parent.height
            anchors.right: parent.right
            Accessible.name: (row.pinned ? row.picker.labels.modelUnfavorite
                    : row.picker.labels.modelFavorite)
                + " · " + row.description
            ToolTip.visible: hovered
            ToolTip.text: Format.tooltip(Accessible.name)
            ToolTip.delay: Skin.motion.hint
            onClicked: row.starred()
            onActiveFocusChanged: {
                if (activeFocus) {
                    row.ListView.view.currentIndex = row.index
                }
            }
            background: ActionSurface {
                control: favorite
            }
            Glyph {
                anchors.centerIn: parent
                name: "star"
                size: Skin.sizes.iconButton
                filled: row.pinned
                ink: row.pinned || favorite.hovered ? Skin.colors.pending : Skin.colors.muted
            }
        }
    }
}
