pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: directory
    required property var page
    readonly property bool single: !page.split
    readonly property int inset: Skin.space.pageInset
    readonly property var session: page.session
    readonly property var labels: page.labels
    readonly property int active: session.projects.filter(p => !p.archivedAt).length
    readonly property var matches: {
        const rows = session.scoped
        const query = field.text.toLowerCase().trim()
        const entries = rows.filter(p => [p.title, p.id, ...p.tags,
            ...p.repos.map(r => [r.dir, r.key].join(" "))]
            .join(" ").toLowerCase().includes(query))
        return session.byName ? entries.sort((a, b) => a.title.localeCompare(b.title)) : entries
    }

    color: single ? Skin.colors.base : Skin.colors.side
    clip: true

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: directory.inset
            Layout.rightMargin: directory.inset
            Layout.preferredHeight: Skin.sizes.headingRow
            spacing: Skin.space.md
            PanelTitle {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                title: directory.labels.projects
                symbol: "folder"
                compact: directory.page.width < Skin.limits.phone
            }
            DeskButton {
                objectName: "project-reload"
                symbol: "refresh"
                description: directory.labels.reload
                enabled: !directory.session.directory.busy && !directory.session.writing
                flatStyle: true
                onClicked: directory.session.guard(() => directory.session.load())
            }
            DeskButton {
                objectName: "project-new"
                text: directory.width < Skin.sizes.projectDirectory ? "" : directory.labels.projectShortNew
                description: directory.labels.projectNew
                enabled: !directory.session.directory.busy && !directory.session.writing
                onClicked: directory.session.create()
                symbol: "plus"
                ink: Skin.colors.accent
                flatStyle: true
                selected: true
            }
        }
        Separator {
            Layout.fillWidth: true
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.headerGap
            Layout.leftMargin: directory.inset
            Layout.rightMargin: Skin.space.lg
            spacing: Skin.space.xs
            Search {
                id: field
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                objectName: "project-search"
                fullHint: directory.single
                    ? directory.labels.projectFind : directory.labels.projectSearch
                shortHint: directory.labels.projectSearch
                text: directory.session.search
                onTextChanged: directory.session.search = text
                clearLabel: directory.labels.clear
            }
            DeskButton {
                flatStyle: true
                symbol: "sort"
                selected: directory.session.byName
                description: directory.labels.boardTitleSort
                onClicked: directory.session.byName = !directory.session.byName
            }
        }

        RowLayout {
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.md
            Layout.leftMargin: directory.inset - Skin.space.md
            Layout.rightMargin: directory.inset
            spacing: Skin.space.xs
            ListTab {
                objectName: "project-active"
                compact: true
                title: directory.labels.active
                number: directory.active
                chosen: !directory.session.archive
                onClicked: directory.session.setScope(false)
            }
            ListTab {
                objectName: "project-archive"
                compact: true
                title: directory.labels.archive
                number: directory.session.projects.length - directory.active
                chosen: directory.session.archive
                onClicked: directory.session.setScope(true)
            }
            Item {
                Layout.fillWidth: true
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        Notice {
            visible: !!directory.session.listFailure && projects.count > 0
            Layout.fillWidth: true
            Layout.margins: Skin.space.md
            message: directory.labels[directory.session.listFailure] || directory.labels.invalid
            closeLabel: directory.labels.close
            onDismiss: directory.session.listFailure = ""
        }
        ListView {
            id: projects
            objectName: "section-list"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.topMargin: Skin.space.md
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.md
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            model: directory.matches
            currentIndex: directory.matches.findIndex(p => p.id === directory.session.selected)
            highlightMoveDuration: 0
            spacing: Skin.space.xs
            ScrollBar.vertical: ScrollBar {}
            StateMessage {
                visible: !projects.count
                width: parent.width - directory.inset * 2
                anchors.centerIn: parent
                labels: directory.labels
                emptyText: labels.projectEmpty
                filtered: !!field.text
                busy: directory.session.directory.busy
                failure: directory.session.listFailure
            }
            delegate: AbstractButton {
                id: button
                required property var modelData
                required property int index
                readonly property bool selected: !directory.single && !directory.session.form.creating
                    && directory.session.selected === modelData.id
                readonly property var active: directory.page.desk.catalog.project(modelData.id)
                readonly property int count: modelData.repos.length
                objectName: "section-row-" + index
                enabled: !directory.session.writing && !directory.session.directory.busy
                Accessible.name: modelData.title
                Accessible.checked: selected
                width: projects.width
                height: directory.single ? Skin.sizes.taskRow : Skin.sizes.row
                horizontalPadding: Skin.space.lg
                verticalPadding: 0
                onClicked: directory.session.pick(modelData.id)
                background: ActionSurface {
                    control: button
                    selected: button.selected
                    radius: Skin.radius.card
                    Rectangle {
                        visible: button.selected
                        width: Skin.sizes.mark
                        height: Skin.sizes.avatar
                        anchors.verticalCenter: parent.verticalCenter
                        color: Skin.colors.accent
                        radius: Skin.radius.mark
                    }
                }
                contentItem: RowLayout {
                    spacing: Skin.space.lg
                    Avatar {
                        objectName: "section-rowAvatar-" + button.index
                        project: button.modelData.id
                        title: button.modelData.title
                        icon: button.modelData.icon || button.active?.icon || ""
                        size: directory.single ? Skin.sizes.panelGroup : Skin.sizes.avatar
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: Skin.space.tiny
                        Caption {
                            Layout.fillWidth: true
                            text: button.modelData.title
                            font.pixelSize: directory.single ? Skin.text.brand : Skin.text.label
                            font.weight: Skin.text.strong
                            color: button.selected ? Skin.colors.accent : Skin.colors.ink
                        }
                        Caption {
                            Layout.fillWidth: true
                            text: button.modelData.id + "  ·  "
                                + directory.page.amount("projectCount", button.count)
                            font.pixelSize: Skin.text.caption
                            color: Skin.colors.muted
                        }
                    }
                    DeskButton {
                        symbol: directory.session.archive ? "right" : "chat"
                        objectName: "project-chats-" + button.index
                        description: directory.session.archive
                            ? directory.labels.projectOpen : directory.labels.projectChats
                        flatStyle: true
                        ink: button.selected ? Skin.colors.accent : Skin.colors.muted
                        onClicked: directory.session.archive ? directory.session.pick(button.modelData.id)
                            : directory.page.host.events.projectChats(button.modelData.id)
                    }
                }
            }
        }
    }
}
