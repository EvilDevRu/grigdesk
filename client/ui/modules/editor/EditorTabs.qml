pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../theme"
import "../../components"
import "../../services"

Rectangle {
    id: bar
    required property var session
    readonly property var files: session.files
    readonly property var labels: session.labels
    color: Skin.colors.side
    implicitHeight: Skin.sizes.editorBar

    RowLayout {
        anchors.fill: parent
        spacing: 0
        ListView {
            id: tabs
            objectName: "editor-tabs"
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            orientation: ListView.Horizontal
            model: bar.files.tabs
            currentIndex: model.indexOf(bar.files.current)
            highlightMoveDuration: 0
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.horizontal: ScrollBar {}
            delegate: ItemDelegate {
                id: tab
                required property var modelData
                readonly property bool selected: bar.files.current === modelData && !bar.session.git.review
                objectName: "editor-tab-" + modelData.path
                height: ListView.view.height
                width: Math.min(contentItem.implicitWidth + Skin.space.xl, Skin.sizes.choicePopupMaxHeight)
                padding: Skin.space.md
                Accessible.name: modelData.path
                ToolTip.visible: hovered
                ToolTip.text: Format.tooltip(modelData.path)
                ToolTip.delay: Skin.motion.hint
                onClicked: bar.files.activate(modelData)
                TapHandler {
                    acceptedButtons: Qt.MiddleButton
                    onTapped: bar.files.close(tab.modelData)
                }
                background: ActionSurface {
                    control: tab
                    radius: 0
                    idle: tab.selected ? Skin.colors.base : "transparent"
                    Rectangle {
                        visible: tab.selected
                        width: parent.width
                        height: Skin.sizes.emphasis
                        color: Skin.colors.accent
                    }
                    Separator {
                        anchors.right: parent.right
                        vertical: true
                        height: parent.height
                    }
                }
                contentItem: RowLayout {
                    spacing: Skin.space.sm
                    FileBadge { path: tab.modelData.path }
                    Caption {
                        Layout.fillWidth: true
                        color: tab.selected ? Skin.colors.ink : Skin.colors.soft
                        font.weight: tab.selected ? Skin.text.strong : Skin.text.regular
                        text: tab.modelData.path.split("/").pop()
                    }
                    DeskButton {
                        objectName: "editor-close-" + tab.modelData.path
                        symbol: tab.modelData.dirty && !hovered ? "" : "close"
                        description: bar.labels.close
                        flatStyle: true
                        implicitHeight: Skin.space.section
                        iconSize: Skin.sizes.iconDetail
                        onClicked: bar.files.close(tab.modelData)
                        Rectangle {
                            anchors.centerIn: parent
                            visible: tab.modelData.dirty && !parent.hovered
                            width: Skin.sizes.dot
                            height: width
                            radius: width / 2
                            color: Skin.colors.accent
                        }
                    }
                }
            }
        }
        DeskButton {
            objectName: "editor-split"
            visible: bar.width >= Skin.limits.editorSplit
            symbol: "split"
            flatStyle: true
            selected: !!bar.files.second
            description: bar.labels.editorSplit + "  " + Commands.splitEditor
            onClicked: bar.files.splitView()
        }
        DeskButton {
            objectName: "editor-quick"
            symbol: "search"
            flatStyle: true
            description: bar.labels.editorQuick + "  " + Commands.quickFile
            onClicked: bar.session.surface.openPicker()
        }
    }
}
