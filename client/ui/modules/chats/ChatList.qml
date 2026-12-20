pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: sidebar
    required property var desk
    required property Pages pages
    readonly property var labels: desk.labels
    property bool archived: false
    property string filter: ""
    property string project: ""
    property bool filtersOpen: false
    color: Skin.side

    /**
     * Поиск и фильтры выполняются сервером для всей выборки. При новом запросе
     * сразу сбрасываем старый курсор, не меняя открытый разговор на компьютере.
     */
    function reload() {
        delay.stop()
        pages.reset({
            kind: "list",
            archived: archived,
            filter: filter,
            project: project,
            search: search.text
        })
    }

    /**
     * Новый чат должен быть видимым даже после поиска в архиве.
     * Отложенное чтение поля поиска заменяется одним актуальным запросом.
     */
    function clearScope(projectId) {
        archived = false
        filter = ""
        project = projectId || ""
        filtersOpen = false
        search.clear()
        reload()
    }

    function scope(archive) {
        archived = archive
        desk.backToList()
        reload()
    }

    function group(row) {
        return row?.pinned ? "pinned" : desk.day(row?.updated || 0)
    }

    Component.onCompleted: reload()
    Timer {
        id: delay
        interval: 260
        onTriggered: sidebar.reload()
    }

    RowLayout {
        anchors.fill: parent
        spacing: 0

        Rectangle {
            visible: sidebar.desk.rail
            color: Skin.rail
            Layout.fillHeight: true
            implicitWidth: sidebar.desk.railWidth
            ColumnLayout {
                anchors.fill: parent
                anchors.margins: 8
                spacing: 10
                DeskButton {
                    symbol: "allProjects"
                    description: sidebar.labels.allProjects
                    selected: !sidebar.project
                    flatStyle: true
                    implicitHeight: 34
                    Layout.fillWidth: true
                    onClicked: {
                        sidebar.project = ""
                        sidebar.reload()
                    }
                }
                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: 1
                    color: Skin.line
                }
                ListView {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    spacing: 8
                    clip: true
                    model: sidebar.desk.catalog.projects
                    delegate: AbstractButton {
                        id: projectBtn
                        required property var modelData
                        width: 34
                        height: Skin.touch ? 43 : 34
                        Accessible.name: modelData.title
                        ToolTip.text: modelData.title.replace(/&/g, "&amp;").replace(/</g, "&lt;")
                        ToolTip.visible: hovered
                        onClicked: {
                            sidebar.project = sidebar.project === modelData.id ? "" : modelData.id
                            sidebar.reload()
                        }
                        Avatar {
                            anchors.centerIn: parent
                            size: projectBtn.hovered ? 32 : 30
                            selected: sidebar.project === projectBtn.modelData.id
                            title: projectBtn.modelData.title
                            project: projectBtn.modelData.id
                        }
                    }
                }
            }
        }

        ColumnLayout {
            Layout.fillHeight: true
            Layout.fillWidth: true
            Layout.leftMargin: 15
            Layout.rightMargin: 15
            Layout.bottomMargin: 6
            spacing: 6
            RowLayout {
                Layout.fillWidth: true
                Layout.leftMargin: 3
                Layout.preferredHeight: Skin.heading - 6
                spacing: 6
                Caption {
                    text: sidebar.project ? sidebar.desk.projectTitle(sidebar.project) : sidebar.labels.chats
                    Layout.fillWidth: true
                    font.pixelSize: 20
                    font.weight: Font.DemiBold
                }
                DeskButton {
                    objectName: "refreshList"
                    description: sidebar.labels.reload
                    symbol: "refresh"
                    flatStyle: true
                    enabled: !sidebar.pages.loading && !delay.running
                    onClicked: {
                        sidebar.reload()
                        sidebar.desk.events.refreshNavigation()
                    }
                }
                DeskButton {
                    objectName: "newChat"
                    description: sidebar.labels.newChat
                    symbol: "plus"
                    primary: true
                    enabled: !sidebar.desk.session.busy
                    onClicked: sidebar.desk.options("new")
                }
            }
            Search {
                id: search
                objectName: "searchChats"
                Layout.fillWidth: true
                placeholderText: sidebar.labels.search
                clearLabel: sidebar.labels.clear
                onTextChanged: {
                    sidebar.pages.reset({})
                    delay.restart()
                }
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: 4
                Repeater {
                    model: ["active", "archive"]
                    DeskButton {
                        required property string modelData
                        objectName: modelData
                        readonly property bool archive: modelData === "archive"
                        readonly property int n: (archive ? sidebar.pages.summary.archived
                            : sidebar.pages.summary.active) || 0
                        text: sidebar.labels[modelData] + (n ? "  " + n : "")
                        selected: sidebar.archived === archive
                        flatStyle: true
                        tabStyle: true
                        font.pixelSize: 13
                        Layout.maximumWidth: (sidebar.width - sidebar.desk.railWidth - 80) * 0.53
                        implicitHeight: Skin.field + 3
                        onClicked: sidebar.scope(archive)
                    }
                }
                Item { Layout.fillWidth: true }
                DeskButton {
                    objectName: "filter"
                    flatStyle: true
                    symbol: "filter"
                    description: sidebar.labels.filter
                    selected: sidebar.filtersOpen || !!sidebar.filter || !!sidebar.project
                    onClicked: sidebar.filtersOpen = !sidebar.filtersOpen
                }
            }
            ColumnLayout {
                visible: sidebar.filtersOpen
                Layout.fillWidth: true
                Choice {
                    Layout.fillWidth: true
                    label: sidebar.labels.project
                    items: [{id:"", label:sidebar.labels.allProjects}].concat(
                        sidebar.desk.catalog.projects.map(p => ({id:p.id, label:p.title})))
                    value: sidebar.project
                    onPicked: id => {
                        sidebar.project = id
                        sidebar.reload()
                    }
                }
                Choice {
                    Layout.fillWidth: true
                    label: sidebar.labels.filter
                    items: ["", "unread", "working", "waiting"].map(k => ({
                        id:k,
                        label:sidebar.labels[k || "all"]
                    }))
                    value: sidebar.filter
                    onPicked: id => {
                        sidebar.filter = id
                        sidebar.reload()
                    }
                }
            }
            Rectangle {
                Layout.fillWidth: true
                implicitHeight: 1
                Layout.topMargin: -6
                color: Skin.line
            }
            ListView {
                id: list
                objectName: "list"
                Layout.fillWidth: true
                Layout.fillHeight: true
                model: sidebar.pages
                spacing: 2
                Layout.leftMargin: -6
                Layout.rightMargin: -6
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {}
                delegate: Column {
                    id: card
                    required property int index
                    required property string title
                    required property string project
                    required property string modelName
                    required property string preview
                    required property bool pinned
                    required property bool unread
                    required property bool hasDraft
                    required property double updated
                    readonly property string key: sidebar.pages.get(index)?.id || ""
                    readonly property var draft: sidebar.desk.drafts.get(key)
                    readonly property bool writing: !!draft.text || !!draft.files.length
                    readonly property bool chosen: key === sidebar.desk.chatId

                    readonly property var prefs: sidebar.desk.appearance
                    readonly property string groupName: sidebar.group(card)
                    readonly property bool first: index === 0
                        || groupName !== sidebar.group(sidebar.pages.get(index - 1))
                    width: list.width - 2
                    Caption {
                        objectName: "group-" + card.index
                        visible: card.first
                        text: sidebar.labels[card.groupName].toUpperCase()
                        leftPadding: 11
                        font.pixelSize: 10
                        font.letterSpacing: 0.75
                        font.weight: Font.Bold
                        height: 35 + Skin.step * 4
                        color: Skin.muted
                    }
                    AbstractButton {
                        id: button
                        objectName: "card-" + card.index
                        width: parent.width
                        height: card.prefs.preview ? Skin.row : 46 + Skin.step * 4
                        Accessible.name: card.title || sidebar.labels.unnamed
                        ToolTip.text: card.modelName.replace(/&/g, "&amp;").replace(/</g, "&lt;")
                        ToolTip.visible: hovered && !!card.modelName && !card.prefs.modelsInList
                        ToolTip.delay: 650
                        onClicked: sidebar.desk.openChat(sidebar.pages.get(card.index))
                        background: Rectangle {
                            radius: 10
                            color: card.chosen ? Skin.active : button.hovered ? Skin.hover : "transparent"
                            border.color: button.visualFocus ? Skin.accent : "transparent"
                            Rectangle {
                                visible: card.chosen
                                anchors.verticalCenter: parent.verticalCenter
                                width: 3
                                height: parent.height / 2
                                color: Skin.accent
                                radius: 2
                            }
                        }
                        contentItem: RowLayout {
                            spacing: 10
                            Column {
                                Layout.leftMargin: 11
                                Layout.alignment: card.prefs.preview ? Qt.AlignTop : Qt.AlignVCenter
                                Layout.topMargin: card.prefs.preview ? (button.height - 40) / 2 : 0
                                spacing: 6
                                Avatar {
                                    project: card.project
                                    title: sidebar.desk.projectTitle(card.project)
                                    size: 25
                                }
                                Rectangle {
                                    visible: card.unread
                                    anchors.horizontalCenter: parent.horizontalCenter
                                    width: 7
                                    height: 7
                                    radius: 4
                                    color: Skin.accent
                                }
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                Layout.rightMargin: 11
                                spacing: 4
                                RowLayout {
                                    spacing: 6
                                    Caption {
                                        Layout.fillWidth: true
                                        text: card.title || sidebar.labels.unnamed
                                        font.weight: Font.DemiBold
                                    }
                                    Caption {
                                        visible: !!card.updated
                                        text: Qt.formatDateTime(new Date(card.updated),
                                            sidebar.desk.day(card.updated) === "earlier" ? "dd.MM" : "hh:mm")
                                        font.pixelSize: 11
                                        color: card.chosen ? Skin.accent : Skin.muted
                                    }
                                }
                                RowLayout {
                                    visible: card.prefs.preview
                                    Layout.fillWidth: true
                                    spacing: 6
                                    Caption {
                                        Layout.fillWidth: true
                                        font.pixelSize: 12
                                        color: card.writing || card.hasDraft ? Skin.accent : Skin.muted
                                        text: (card.writing || card.hasDraft
                                            ? sidebar.labels.draft + " · " : "")
                                            + (card.writing ? card.draft.text : card.preview)
                                                .replace(/[*#`\n]+/g, " ")
                                    }
                                    Caption {
                                        visible: !!card.modelName && card.prefs.modelsInList
                                        Layout.maximumWidth: 82
                                        color: Skin.ok
                                        font.pixelSize: 11
                                        text: card.modelName
                                    }
                                }
                            }
                        }
                    }
                }

                footer: ColumnLayout {
                    width: list.width
                    spacing: 10
                    Caption {
                        Layout.fillWidth: true
                        Layout.topMargin: 8
                        visible: !!text
                        color: sidebar.pages.failure ? Skin.warn : Skin.muted
                        horizontalAlignment: Text.AlignHCenter
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                        text: sidebar.pages.failure ? sidebar.labels[sidebar.pages.failure]
                            : sidebar.pages.loading || delay.running ? sidebar.labels.loading
                            : sidebar.pages.count ? ""
                            : search.text ? sidebar.labels.noMatch : sidebar.labels.noChats
                    }
                    DeskButton {
                        Layout.alignment: Qt.AlignHCenter
                        objectName: "more"
                        visible: !!sidebar.pages.cursor || !!sidebar.pages.failure
                        enabled: !sidebar.pages.loading
                        text: sidebar.pages.failure ? sidebar.labels.retry : sidebar.labels.more
                        onClicked: {
                            if (sidebar.pages.failure === "expired") {
                                sidebar.reload()
                            } else {
                                sidebar.pages.fetch(!!sidebar.pages.cursor)
                            }
                        }
                    }
                }
            }
        }
    }
}
