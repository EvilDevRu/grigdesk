pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: sidebar
    required property var desk
    required property Pages pages
    required property bool waitingForSync
    readonly property var labels: desk.labels
    readonly property ChatSelection selection: desk.selection
    readonly property alias menu: actions
    readonly property bool selecting: selection.count > 0 || !!selection.batch?.group
    readonly property bool loading: !pages.failure && (waitingForSync || delay.running || pages.loading)
    property bool archived: false
    property string filter: ""
    property string project: ""
    property bool filtersOpen: false
    color: Skin.colors.side

    ChatListMenu {
        id: actions
        selection: sidebar.selection
        archived: sidebar.archived
    }

    onVisibleChanged: {
        if (!visible) {
            actions.dismiss()
            selection.clear()
        }
    }

    /**
     * Поиск и фильтры выполняются сервером для всей выборки. При новом запросе
     * сразу сбрасываем старый курсор, не меняя открытый разговор на компьютере.
     */
    function reload() {
        delay.stop()

        if (waitingForSync) {
            pages.reset({})

            return
        }

        pages.reset({
            kind: "list",
            archived: archived,
            filter: filter,
            project: project,
            search: search.text
        })
    }

    /**
     * В общий список вставляем подтверждённую карточку сразу. При смене
     * выборки нужен новый курсор, как и при обычном сбросе фильтров.
     */
    function afterCreation(head) {
        if (archived || filter || project || search.text || waitingForSync || pages.query.kind !== "list") {
            clearScope()

            return
        }

        filtersOpen = false
        actions.dismiss()
        selection.clear()
        pages.addCreated(head, desk.requests.waitingIds)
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

    component SelectionMark: Rectangle {
        anchors.verticalCenter: parent.verticalCenter
        width: Skin.sizes.mark
        height: parent.height / 2
        color: Skin.colors.accent
        radius: Skin.radius.mark
    }

    Component.onCompleted: reload()

    onWaitingForSyncChanged: {
        if (!waitingForSync) {
            reload()
        }
    }

    Timer {
        id: delay
        interval: Skin.motion.search
        onTriggered: sidebar.reload()
    }

    RowLayout {
        anchors.fill: parent
        spacing: 0

        Rectangle {
            visible: sidebar.desk.rail
            enabled: !sidebar.selection.busy
            color: Skin.colors.rail
            Layout.fillHeight: true
            implicitWidth: sidebar.desk.railWidth
            ColumnLayout {
                anchors.fill: parent
                spacing: 0
                Item {
                    Layout.fillWidth: true
                    implicitHeight: Skin.sizes.headingRow
                    DeskButton {
                        objectName: "allProjects"
                        anchors.centerIn: parent
                        symbol: "allProjects"
                        description: sidebar.labels.allProjects
                        selected: !sidebar.project
                        flatStyle: true
                        onClicked: {
                            sidebar.project = ""
                            sidebar.reload()
                        }
                    }
                }
                Separator {
                    objectName: "projectRailLine"
                    Layout.fillWidth: true
                }
                ListView {
                    id: projects
                    readonly property int rowHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatar
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.topMargin: Skin.space.md + (Skin.sizes.listTabs - rowHeight) / 2
                    Layout.bottomMargin: Skin.space.md
                    spacing: Skin.space.md
                    clip: true
                    model: sidebar.desk.catalog.projects
                    delegate: AbstractButton {
                        id: projectBtn
                        required property var modelData
                        width: projects.width
                        height: projects.rowHeight
                        Accessible.name: modelData.title
                        Accessible.checked: projectAvatar.selected
                        ToolTip.text: Format.tooltip(modelData.title)
                        ToolTip.visible: hovered
                        ToolTip.delay: Skin.motion.hint
                        onClicked: {
                            sidebar.project = sidebar.project === modelData.id ? "" : modelData.id
                            sidebar.reload()
                        }
                        SelectionMark {
                            visible: projectAvatar.selected
                        }
                        Avatar {
                            id: projectAvatar
                            readonly property bool selected: sidebar.project === project
                            objectName: "railAvatar-" + project
                            anchors.centerIn: parent
                            size: projectBtn.hovered ? Skin.sizes.avatar - 2 : Skin.sizes.avatar - 4
                            title: projectBtn.modelData.title
                            project: projectBtn.modelData.id
                            icon: projectBtn.modelData.icon || ""
                        }
                    }
                }
            }
        }

        ColumnLayout {
            Layout.fillHeight: true
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.pageInset
            Layout.rightMargin: Skin.space.pageInset
            Layout.bottomMargin: Skin.space.sm
            spacing: 0
            RowLayout {
                Layout.fillWidth: true
                Layout.preferredHeight: Skin.sizes.headingRow
                spacing: Skin.space.md
                // Поиск занимает место заголовка: название раздела освобождает
                // строку, а выбранный проект виден отдельной строкой ниже.
                Search {
                    id: search
                    enabled: !sidebar.selection.busy
                    objectName: "searchChats"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    fullHint: sidebar.labels.search
                    shortHint: sidebar.labels.chatSearchShort
                    clearLabel: sidebar.labels.clear
                    busy: sidebar.loading && !sidebar.pages.count && !!text.trim()
                    Accessible.description: busy ? sidebar.labels.chatSearching : ""
                    onTextChanged: {
                        sidebar.pages.reset({})
                        delay.restart()
                    }
                }
                DeskButton {
                    objectName: "newChat"
                    description: sidebar.desk.pendingChat ? sidebar.labels.prefAgentLoading : sidebar.labels.newChat
                    symbol: sidebar.desk.pendingChat ? "clock" : "plus"
                    primary: true
                    enabled: sidebar.desk.connected && !sidebar.desk.session.busy && !sidebar.desk.pendingChat
                    onClicked: sidebar.desk.newChat()
                }
            }
            Separator {
                objectName: "chatSearchLine"
                Layout.fillWidth: true
                Layout.leftMargin: -Skin.space.pageInset
                Layout.rightMargin: -Skin.space.pageInset
            }
            PanelTitle {
                objectName: "chatProjectTitle"
                visible: !!sidebar.project
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.topMargin: Skin.space.headerGap
                title: sidebar.project ? sidebar.desk.projectTitle(sidebar.project) : ""
                symbol: "folder"
                compact: sidebar.desk.workspaceWidth < Skin.limits.phone
            }
            RowLayout {
                visible: !sidebar.selecting
                enabled: !sidebar.selection.busy
                Layout.fillWidth: true
                Layout.topMargin: Skin.space.md
                Layout.leftMargin: -Skin.space.compact
                spacing: Skin.space.xs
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
                        font.pixelSize: Skin.text.body
                        Layout.maximumWidth: (sidebar.width - sidebar.desk.railWidth - 80) * 0.53
                        implicitHeight: Skin.sizes.listTabs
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
            RowLayout {
                visible: sidebar.selecting
                Layout.fillWidth: true
                Layout.topMargin: Skin.space.md
                Layout.preferredHeight: Skin.sizes.listTabs
                spacing: Skin.space.xs
                DeskButton {
                    objectName: "chat-selection-cancel"
                    visible: !sidebar.selection.busy
                    flatStyle: true
                    symbol: "close"
                    description: sidebar.labels.chatClearSelection
                    onClicked: sidebar.selection.clear()
                }
                Caption {
                    objectName: "chat-selection-count"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: Skin.colors.accent
                    font.weight: Skin.text.strong
                    text: sidebar.selection.busy
                        ? sidebar.labels.chatProcessing.replace("{done}", sidebar.selection.position)
                            .replace("{total}", sidebar.selection.total)
                        : sidebar.labels.chatSelected.replace("{count}", sidebar.selection.count)
                }
                DeskButton {
                    objectName: "chat-selection-stop"
                    visible: sidebar.selection.position + 1 < sidebar.selection.total
                    enabled: !sidebar.selection.stopping
                    symbol: "stop"
                    flatStyle: true
                    description: sidebar.labels.chatStopBatch
                    onClicked: sidebar.selection.stopping = true
                }
                DeskButton {
                    objectName: "chat-selection-all"
                    visible: !sidebar.selection.busy
                    flatStyle: true
                    symbol: "resetDone"
                    selected: sidebar.selection.count === sidebar.pages.count
                    description: sidebar.labels.chatSelectLoaded
                    enabled: !selected
                    onClicked: sidebar.selection.selectLoaded()
                }
                DeskButton {
                    objectName: "chat-selection-actions"
                    visible: !sidebar.selection.busy
                    text: sidebar.labels.actions
                    dropdown: true
                    dropdownOpen: actions.visible && actions.group
                    onClicked: actions.show(this)
                }
            }
            ColumnLayout {
                visible: sidebar.filtersOpen
                enabled: !sidebar.selection.busy
                Layout.fillWidth: true
                Layout.topMargin: Skin.space.sm
                Layout.bottomMargin: Skin.space.sm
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
                    objectName: "chatStatusFilter"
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
            Separator {
                Layout.fillWidth: true
                Layout.leftMargin: -Skin.space.pageInset
                Layout.rightMargin: -Skin.space.pageInset
            }
            ListView {
                id: list
                objectName: "list"
                Layout.fillWidth: true
                Layout.fillHeight: true
                model: sidebar.pages
                // После move сосед сверху может смениться при прежнем индексе карточки.
                // ListView обновляет previousSection и для таких строк.
                section.property: "groupName"
                spacing: Skin.space.micro
                Layout.topMargin: Skin.space.sm
                Layout.leftMargin: -Skin.space.md
                Layout.rightMargin: -Skin.space.md
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {}
                delegate: Column {
                    id: card
                    required property int index
                    required property string title
                    required property string taskId
                    readonly property string label: sidebar.desk.catalog.chatLabel(card, sidebar.labels.newChat)
                    required property string project
                    required property string provider
                    required property string modelName
                    required property string preview
                    required property bool interrupted
                    required property bool pinned
                    required property bool unread
                    required property double updated
                    required property string groupName

                    readonly property string key: sidebar.pages.get(index)?.id || ""
                    readonly property var draft: sidebar.desk.drafts.get(key)
                    readonly property bool writing: !!draft.text || !!draft.files.length
                    readonly property bool chosen: key === sidebar.desk.chatId
                    readonly property bool marked: sidebar.selection.ids.has(key)
                    readonly property string projectName: project ? sidebar.desk.projectTitle(project) : ""
                    readonly property var modelInfo: sidebar.desk.catalog.chatModel(provider, modelName)
                    readonly property string previewSource: writing ? draft.text : preview
                    readonly property string snippet: prefs.preview
                        ? sidebar.desk.markdown.preview(previewSource) : ""
                    readonly property string detail: writing
                        ? sidebar.desk.words.draftPreview(snippet, draft.files) : snippet
                    readonly property string agentId: provider || modelInfo?.provider || ""
                    readonly property string agentName: modelInfo?.providerName || agentId
                    readonly property string modelLabel: Format.modelLabel(modelInfo, modelName)
                    readonly property string hint: [projectName, agentName, modelLabel]
                        .filter(Boolean).join(" · ")
                    readonly property bool running: sidebar.desk.runningIds?.has(key) ?? false
                    // Бейдж исполнителя сливается со строкой: берём её цвет вместе с фоном панели.
                    readonly property color rowTone: Qt.tint(Skin.colors.side, surface.color)

                    readonly property var prefs: sidebar.desk.appearance
                    width: list.width - 2
                    Caption {
                        objectName: "group-" + card.index
                        visible: card.ListView.section !== card.ListView.previousSection
                        text: sidebar.labels[card.groupName].toUpperCase()
                        leftPadding: Skin.space.md
                        font.pixelSize: Skin.text.overline
                        font.letterSpacing: Skin.text.tracking
                        font.weight: Skin.text.bold
                        height: Skin.sizes.group
                        color: Skin.colors.muted
                    }
                    AbstractButton {
                        id: button
                        property int modifiers: Qt.NoModifier
                        objectName: "card-" + card.index
                        width: parent.width
                        height: card.prefs.preview ? Skin.sizes.row : Skin.sizes.shortRow
                        Accessible.name: card.label
                        Accessible.checkable: sidebar.selecting
                        Accessible.checked: card.marked
                        Accessible.description: [card.unread ? sidebar.labels.unread : "", card.hint]
                            .filter(Boolean).join(" · ")
                        ToolTip.text: Format.tooltip(card.hint)
                        ToolTip.visible: hovered && !!card.hint && !actions.visible
                        ToolTip.delay: Skin.motion.details
                        onClicked: {
                            if (sidebar.selecting || (modifiers & (Qt.ControlModifier | Qt.ShiftModifier))) {
                                sidebar.selection.toggle(card.key, !!(modifiers & Qt.ShiftModifier))
                            } else {
                                sidebar.desk.openChat(sidebar.pages.get(card.index))
                            }
                            modifiers = Qt.NoModifier
                        }
                        onPressAndHold: actions.show(button, Qt.point(pressX, pressY), card.key)
                        Keys.onPressed: event => {
                            if (Commands.contextMenu(event)) {
                                event.accepted = true
                                actions.show(button, Qt.point(width / 2, height / 2), card.key, true)
                            }
                        }
                        TapHandler {
                            acceptedButtons: Qt.RightButton
                            onTapped: point => actions.show(button, point.position, card.key)
                        }
                        // Сохраняем модификаторы, а сам жест оставляем кнопке
                        // и ListView, чтобы не мешать прокрутке и долгому нажатию.
                        MouseArea {
                            anchors.fill: parent
                            onPressed: mouse => {
                                button.modifiers = mouse.modifiers
                                mouse.accepted = false
                            }
                        }
                        background: ActionSurface {
                            id: surface
                            control: button
                            selected: sidebar.selecting ? card.marked : card.chosen
                            highlighted: button.hovered || button.down
                                || (actions.visible && actions.cardId === card.key)
                            radius: Skin.radius.card
                            SelectionMark {
                                visible: card.chosen
                            }
                        }
                        contentItem: RowLayout {
                            spacing: Skin.space.row
                            Glyph {
                                objectName: "chat-check-" + card.index
                                visible: sidebar.selecting
                                Layout.leftMargin: Skin.space.md
                                name: card.marked ? "resetDone" : "planned"
                                ink: card.marked ? Skin.colors.accent : Skin.colors.muted
                            }
                            ChatTile {
                                id: agent
                                objectName: "chatTile-" + card.index
                                Layout.leftMargin: sidebar.selecting ? 0 : Skin.space.md
                                Layout.alignment: Qt.AlignVCenter
                                index: card.index
                                project: card.project
                                title: card.projectName
                                icon: sidebar.desk.catalog.project(card.project)?.icon || ""
                                provider: card.agentId
                                providerColor: card.modelInfo?.providerColor || ""
                                running: card.running
                                waiting: sidebar.desk.requests.waitingIds.has(card.key)
                                backdrop: card.rowTone
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                Layout.rightMargin: Skin.space.itemInset
                                spacing: Skin.space.micro
                                RowLayout {
                                    Layout.fillWidth: true
                                    spacing: Skin.space.sm
                                    SearchCaption {
                                        objectName: "chatTitle-" + card.index
                                        Layout.fillWidth: true
                                        formatter: sidebar.desk.markdown
                                        query: search.text.trim()
                                        source: card.label
                                        font.weight: card.unread ? Skin.text.bold : Skin.text.medium
                                    }
                                    Glyph {
                                        visible: card.interrupted && !card.running && !card.prefs.preview
                                        name: "pause"
                                        ink: Skin.colors.pending
                                        size: Skin.sizes.iconSmall
                                        Accessible.name: sidebar.labels.chatInterrupted
                                    }
                                    Rectangle {
                                        objectName: "chatStamp-" + card.index
                                        visible: !!card.updated
                                        implicitWidth: stamp.implicitWidth + Skin.space.sm * 2
                                        implicitHeight: stamp.implicitHeight + Skin.space.xs
                                        radius: Skin.radius.card
                                        color: card.unread ? Skin.colors.accent : "transparent"
                                        Caption {
                                            id: stamp
                                            anchors.centerIn: parent
                                            text: sidebar.desk.day(card.updated) === "earlier"
                                                ? Format.date(card.updated, true) : Format.time(card.updated)
                                            font.pixelSize: Skin.text.meta
                                            font.weight: card.unread ? Skin.text.bold : Skin.text.regular
                                            color: card.unread ? Skin.colors.accentInk
                                                : card.chosen ? Skin.colors.accent : Skin.colors.muted
                                        }
                                    }
                                }
                                RowLayout {
                                    visible: card.prefs.preview
                                    Layout.fillWidth: true
                                    spacing: Skin.space.xs
                                    Glyph {
                                        visible: card.interrupted && !card.running
                                        name: "pause"
                                        ink: Skin.colors.pending
                                        size: Skin.sizes.iconSmall
                                    }
                                    Caption {
                                        objectName: "interrupted-" + card.index
                                        visible: card.interrupted && !card.running
                                        color: Skin.colors.pending
                                        font.pixelSize: Skin.text.caption
                                        text: sidebar.labels.chatInterrupted
                                    }
                                    SearchCaption {
                                        objectName: "chatPreview-" + card.index
                                        Layout.fillWidth: true
                                        font.pixelSize: Skin.text.caption
                                        color: card.writing
                                            ? Skin.colors.accent
                                            : card.unread ? Skin.colors.soft : Skin.colors.muted
                                        formatter: sidebar.desk.markdown
                                        query: search.text.trim()
                                        source: card.interrupted && !card.running && !card.writing
                                            ? "" : card.detail
                                    }
                                    Caption {
                                        objectName: "chatModel-" + card.index
                                        visible: !!card.modelLabel && card.prefs.modelsInList
                                        Layout.maximumWidth: Math.min(82, button.availableWidth * 0.27)
                                        color: agent.ink
                                        font.pixelSize: Skin.text.meta
                                        elide: Text.ElideMiddle
                                        text: card.modelLabel
                                    }
                                }
                            }
                        }
                    }
                }

                footer: ColumnLayout {
                    width: list.width
                    spacing: Skin.space.row
                    StateMessage {
                        objectName: "chatListState"
                        Layout.fillWidth: true
                        Layout.topMargin: Skin.space.md
                        visible: !!text
                        labels: sidebar.labels
                        failure: sidebar.pages.failure
                        busy: sidebar.loading
                        busyText: search.busy ? sidebar.labels.chatSearching : sidebar.labels.loading
                        font.weight: search.busy ? Skin.text.strong : Skin.text.regular
                        filtered: !sidebar.pages.count && !!search.text.trim()
                        emptyText: sidebar.pages.count ? "" : sidebar.labels.noChats
                    }
                    DeskButton {
                        Layout.alignment: Qt.AlignHCenter
                        objectName: "more"
                        visible: !!sidebar.pages.cursor || !!sidebar.pages.failure
                        enabled: !sidebar.pages.loading && !sidebar.selection.busy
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
