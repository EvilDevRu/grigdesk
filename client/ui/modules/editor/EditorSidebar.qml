pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: sidebar
    required property var session
    readonly property alias search: search
    readonly property alias tree: tree
    readonly property alias actions: shelf.actions
    readonly property alias gitPanel: gitPanel
    property alias filtering: shelf.filtering
    readonly property string panel: session.surface.panel
    color: Skin.colors.side
    clip: true

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        WorktreeShelf {
            id: shelf
            // На коротком экране Git и поиск получают высоту для своей формы.
            // Переключение копий остаётся под рукой на вкладке файлов.
            visible: sidebar.panel === "files" || sidebar.height >= Skin.limits.editorTabs
            session: sidebar.session
            availableHeight: sidebar.height
            Layout.fillWidth: true
            Layout.minimumWidth: 0
        }
        Separator {
            visible: shelf.visible
            Layout.fillWidth: true
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.xs
            Layout.rightMargin: Skin.space.xs
            Layout.preferredHeight: Skin.sizes.editorBar
            Layout.maximumHeight: Skin.sizes.editorBar
            spacing: 0
            Repeater {
                model: [
                    ["files", "editorFiles", "folder", Commands.treePanel],
                    ["search", "editorSearch", "search", Commands.projectSearch],
                    ["git", "editorGit", "branch", Commands.gitPanel]
                ]
                DeskButton {
                    required property var modelData
                    objectName: "editor-panel-" + modelData[0]
                    readonly property int count: modelData[0] === "git" ? sidebar.session.git.count : 0
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.minimumWidth: 0
                    text: sidebar.session.labels[modelData[1]] + (count ? "  " + count : "")
                    description: sidebar.session.labels[modelData[1]] + "  " + modelData[3]
                    symbol: modelData[2]
                    font.pixelSize: Skin.text.caption
                    iconSize: Skin.sizes.iconDetail
                    flatStyle: true
                    hoverColor: "transparent"
                    tabStyle: true
                    selected: sidebar.panel === modelData[0]
                    onClicked: {
                        if (modelData[0] === "search") {
                            sidebar.session.surface.search(search.term)
                        } else {
                            sidebar.session.surface.showPanel(modelData[0])
                        }
                    }
                }
            }
        }
        Separator { Layout.fillWidth: true }
        FileTree {
            id: tree
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: sidebar.panel === "files"
            session: sidebar.session
        }
        ProjectSearch {
            id: search
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: sidebar.panel === "search"
            session: sidebar.session
        }
        GitPanel {
            id: gitPanel
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: sidebar.panel === "git"
            session: sidebar.session
        }
    }
}
