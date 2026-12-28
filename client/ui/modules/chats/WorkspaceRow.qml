pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Item {
    id: row

    required property var picker
    required property int index
    required property string rowKey
    required property string rowType
    required property string rowId
    required property string rowTitle
    required property string rowSubtitle
    required property string rowPath
    required property string rowRepoKey
    required property string rowBadge
    required property string rowProfile
    required property string rowPinLabel
    required property string rowDescription
    required property bool rowCurrent
    required property bool rowEnabled
    required property bool rowArrow
    required property bool rowPin
    required property bool rowPinned
    required property bool rowMissing

    readonly property bool tree: rowType === "tree" || rowType === "missingTree"
    readonly property bool project: rowType === "project" || rowType === "noProject"
    readonly property bool proposed: picker.pending?.key === rowKey
    readonly property bool writing: picker.writing && picker.attempt?.rowKey === rowKey
    readonly property bool navigated: ListView.view.activeFocus && ListView.isCurrentItem
    readonly property bool markFirst: rowCurrent && !project
    readonly property bool stackBadge: !!rowBadge && title.implicitWidth + badge.implicitWidth
        + Skin.sizes.iconSmall + Skin.space.md * 2 > main.availableWidth
    readonly property string detail: stackBadge ? rowBadge : tree ? "" : rowSubtitle
    readonly property string secondary: tree && picker.multipleRepos && !picker.treeOwner
        ? rowRepoKey : rowProfile
    readonly property string symbol: tree ? "branch" : rowType === "repo" ? "repository"
        : rowType === "currentPath" ? "folder" : rowType === "unlink" ? "close" : "task"

    signal chosen()

    objectName: picker.objectNameFor(rowType, rowId, rowRepoKey, rowPath)
    Accessible.role: Accessible.ListItem
    Accessible.name: rowDescription || rowTitle
    Accessible.checked: rowCurrent
    Accessible.selected: proposed

    Caption {
        visible: row.rowType === "empty"
        anchors.fill: parent
        horizontalAlignment: Text.AlignHCenter
        text: row.rowTitle
        color: Skin.colors.muted
    }

    ActionSurface {
        anchors.fill: parent
        visible: main.visible
        control: main
        selected: row.proposed || (row.rowCurrent && !row.picker.pending)
        focused: row.navigated
    }

    AbstractButton {
        id: main
        visible: row.rowType !== "empty"
        anchors.fill: parent
        anchors.rightMargin: action.visible ? action.width : 0
        horizontalPadding: Skin.space.md
        enabled: row.rowEnabled && row.picker.interactive
        opacity: row.rowEnabled ? 1 : Skin.sizes.disabled
        hoverEnabled: true
        focusPolicy: Qt.NoFocus
        activeFocusOnTab: false
        Accessible.name: row.Accessible.name
        Accessible.checked: row.rowCurrent
        Accessible.selected: row.proposed
        ToolTip.visible: hovered && (row.tree || title.truncated || detail.truncated || secondary.truncated)
        ToolTip.text: Format.tooltip(Accessible.name)
        ToolTip.delay: Skin.motion.hint
        onPressedChanged: row.picker.held = pressed
        onClicked: row.chosen()

        contentItem: RowLayout {
            spacing: Skin.space.md

            Avatar {
                visible: row.project
                project: row.rowType === "project" ? row.rowId : ""
                title: row.rowTitle
                icon: row.project ? row.picker.catalog.project(row.rowId)?.icon || "" : ""
                size: Skin.sizes.avatarSmall
            }
            Glyph {
                visible: !row.project
                name: row.markFirst ? "check" : row.symbol
                ink: row.rowMissing ? Skin.colors.warn
                    : row.rowCurrent ? Skin.colors.accent : Skin.colors.muted
                size: Skin.sizes.iconSmall
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: 0

                Caption {
                    id: title
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: row.rowTitle
                    color: row.rowMissing ? Skin.colors.warn
                        : row.rowCurrent ? Skin.colors.accent : Skin.colors.ink
                    font.pixelSize: Skin.text.label
                    font.weight: row.rowCurrent ? Skin.text.strong : Skin.text.regular
                    elide: row.tree || row.rowType === "repo" || row.rowType === "currentPath"
                        ? Text.ElideMiddle : Text.ElideRight
                }
                Caption {
                    id: detail
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    visible: !!row.detail
                    text: row.detail
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                    elide: Text.ElideMiddle
                }
            }
            Caption {
                id: secondary
                Layout.minimumWidth: 0
                Layout.maximumWidth: main.availableWidth * 0.32
                visible: !!row.secondary
                text: row.secondary
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
                elide: Text.ElideMiddle
            }
            Badge {
                id: badge
                visible: !!row.rowBadge && !row.stackBadge
                labelText: row.rowBadge
                tone: Skin.colors.muted
                subtle: true
            }
            Glyph {
                id: status
                visible: (row.rowCurrent && row.project) || row.writing
                name: row.writing ? "loader" : "check"
                ink: row.rowMissing ? Skin.colors.warn : Skin.colors.accent
                size: Skin.sizes.iconSmall
                RotationAnimation on rotation {
                    running: row.writing && Skin.motion.spin > 0
                    loops: Animation.Infinite
                    from: 0
                    to: 360
                    duration: Skin.motion.spin
                    onStopped: status.rotation = 0
                }
            }
        }
    }

    DeskButton {
        id: action
        objectName: (row.rowArrow ? "workspace-project-folder-" : "workspace-repo-pin-") + row.rowId
        visible: row.rowArrow || row.rowPin
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        symbol: row.rowArrow ? "right" : row.rowPinned ? "refresh" : "pin"
        description: row.rowArrow ? row.picker.labels.workspaceChooseFolderIn : row.rowPinLabel
        flatStyle: true
        enabled: row.picker.interactive
        onPressedChanged: row.picker.held = pressed
        onClicked: {
            if (row.rowArrow) {
                row.picker.openProjectFolder(row.rowId)
            } else {
                row.picker.activatePin(row)
            }
        }
    }
}
