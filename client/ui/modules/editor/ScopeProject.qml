pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: button

    required property ScopeCatalog catalog

    readonly property var labels: catalog.session.labels
    readonly property var project: catalog.entry
    readonly property alias menu: popup

    signal picked(string id)
    signal dismissed()

    objectName: "editor-scope-project"
    implicitWidth: Skin.sizes.choiceWidth
    implicitHeight: Skin.sizes.field
    horizontalPadding: Skin.space.itemInset
    enabled: catalog.projects.length > 0
    Accessible.name: labels.project + " · " + title.text
    onClicked: popup.open()

    background: FieldSurface {
        highlighted: button.hovered
        focused: button.visualFocus || popup.visible
    }
    contentItem: RowLayout {
        spacing: Skin.space.md
        Avatar {
            size: Skin.sizes.avatarSmall
            project: button.project?.id || ""
            title: title.text
            icon: button.project?.icon || ""
        }
        Caption {
            id: title
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: button.project?.title || button.catalog.project || button.labels.project
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.medium
        }
        Glyph {
            name: "arrow"
            size: Skin.sizes.iconSmall
            rotation: popup.visible ? 180 : 0
        }
    }

    Popup {
        id: popup
        readonly property string query: search.text.trim().toLowerCase()
        readonly property var projects: button.catalog.projects.filter(p =>
            [p.title, p.id].join(" ").toLowerCase().includes(query))

        objectName: "editor-scope-projects"
        y: button.height + Skin.space.xs
        scale: Skin.zoom
        transformOrigin: Popup.TopLeft
        width: Math.max(button.width, Skin.sizes.projectMin)
        implicitHeight: contentItem.implicitHeight + 2 * padding
        margins: Skin.space.md
        padding: Skin.space.md
        modal: true
        dim: false
        focus: true
        background: PopupSurface {}

        /**
         * Enter при пустом результате оставляет поиск открытым. Повторный
         * выбор проекта закрывает меню и сохраняет фильтр рабочих копий.
         */
        function choose(project) {
            if (!project) {
                return
            }

            close()

            if (project.id !== button.catalog.project) {
                button.picked(project.id)
            }
        }

        onOpened: {
            search.clear()
            list.currentIndex = Math.max(0, projects.findIndex(p => p.id === button.catalog.project))
            list.positionViewAtIndex(list.currentIndex, ListView.Contain)

            if (!Skin.touch) {
                search.forceActiveFocus()
            }
        }
        onClosed: button.dismissed()

        contentItem: ColumnLayout {
            spacing: Skin.space.sm
            Search {
                id: search
                objectName: "editor-scope-project-query"
                Layout.fillWidth: true
                clearLabel: button.labels.clear
                fullHint: button.labels.projectSearch
                clearOnEscape: false
                onTextChanged: list.currentIndex = 0
                onAccepted: popup.choose(popup.projects[list.currentIndex])
                Keys.onDownPressed: list.incrementCurrentIndex()
                Keys.onUpPressed: list.decrementCurrentIndex()
            }
            ListView {
                id: list
                Layout.fillWidth: true
                Layout.fillHeight: true
                implicitHeight: Math.min(Math.max(1, count) * Skin.sizes.editorScopeRow,
                    Skin.sizes.choicePopupMaxHeight)
                clip: true
                model: popup.projects
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {}

                StateMessage {
                    anchors.fill: parent
                    visible: !list.count
                    labels: button.labels
                    filtered: true
                }
                delegate: AbstractButton {
                    id: row
                    required property var modelData
                    required property int index
                    objectName: "editor-scope-project-" + modelData.id
                    width: list.width
                    height: Skin.sizes.editorScopeRow
                    horizontalPadding: Skin.space.md
                    Accessible.name: name.text
                    onClicked: popup.choose(modelData)
                    background: ActionSurface {
                        control: row
                        selected: row.index === list.currentIndex
                    }
                    contentItem: RowLayout {
                        spacing: Skin.space.md
                        Avatar {
                            size: Skin.sizes.avatarSmall
                            project: row.modelData.id
                            title: name.text
                            icon: row.modelData.icon || ""
                        }
                        Caption {
                            id: name
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: row.modelData.title || row.modelData.id
                        }
                        Glyph {
                            visible: row.modelData.id === button.catalog.project
                            name: "check"
                            ink: Skin.colors.accent
                        }
                    }
                }
            }
        }
    }
}
