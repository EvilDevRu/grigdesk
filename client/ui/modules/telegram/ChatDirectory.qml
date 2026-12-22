pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: view
    required property TelegramState controller
    readonly property var labels: controller.labels
    readonly property var directory: controller.directory
    readonly property bool shortView: height < Skin.limits.shortList
    property bool filter: !!directory.project
    signal add()
    color: Skin.colors.side

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            id: searchLine
            Layout.fillWidth: true
            Layout.margins: Skin.space.pageInset
            Layout.topMargin: Skin.space.headerGap
            Layout.bottomMargin: Skin.space.md
            spacing: Skin.space.md

            Search {
                id: search
                objectName: "tg-search"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                placeholderText: view.labels.tgSearch
                clearLabel: view.labels.clear
                text: view.directory.search
                onTextEdited: view.directory.search = text
                onCleared: view.directory.search = ""
                onTextChanged: {
                    if (!text) {
                        view.directory.search = ""
                    }
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.pageInset - Skin.space.compact
            Layout.rightMargin: Skin.space.pageInset
            spacing: Skin.space.xs
            DeskButton {
                objectName: "tg-all"
                implicitHeight: Skin.sizes.listTabs
                text: view.labels.tgAll + "   " + view.directory.targets.length
                selected: !view.directory.uncovered
                flatStyle: true
                tabStyle: true
                onClicked: view.directory.uncovered = false
            }
            DeskButton {
                objectName: "tg-uncovered"
                implicitHeight: Skin.sizes.listTabs
                text: view.labels.tgNoRule + "   " + view.directory.missing
                selected: view.directory.uncovered
                flatStyle: true
                tabStyle: true
                Layout.minimumWidth: 0
                onClicked: {
                    view.directory.project = ""
                    view.directory.uncovered = true
                }
            }
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                symbol: "filter"
                selected: view.filter
                flatStyle: true
                description: view.labels.tgFilter
                onClicked: {
                    view.filter = !view.filter
                    if (!view.filter) {
                        view.directory.project = ""
                    }
                }
            }
        }
        Choice {
            Layout.fillWidth: true
            Layout.margins: Skin.space.pageInset
            Layout.topMargin: Skin.space.xs
            Layout.bottomMargin: Skin.space.sm
            visible: view.filter
            label: view.labels.tgFilter
            items: [{id: "", label: view.labels.tgProjects}].concat(
                (view.controller.policy?.projects || []).map(id => ({
                    id, label: view.controller.projectTitle(id)
                })))
            value: view.directory.project
            onPicked: id => {
                view.directory.project = id
                view.directory.uncovered = false
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        Caption {
            Layout.fillWidth: true
            Layout.margins: Skin.space.lg
            visible: !!view.controller.snapshot?.chatsError || !!view.controller.snapshot?.rulesError
            text: view.controller.snapshot?.chatsError ? view.labels.tgChatsFailed : view.labels.tgRulesFailed
            color: Skin.colors.warn
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        ListView {
            id: list
            objectName: "tg-directory"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.margins: Skin.space.md
            Layout.topMargin: view.shortView ? 0 : Skin.space.md
            Layout.bottomMargin: view.shortView ? 0 : Skin.space.md
            clip: true
            model: view.directory.rows
            ScrollBar.vertical: ScrollBar {}

            StateMessage {
                visible: !list.count
                anchors.centerIn: parent
                width: parent.width - Skin.space.section
                labels: view.labels
                busy: view.controller.loading
                filtered: !!search.text || view.directory.uncovered || !!view.directory.project
                emptyText: view.controller.bot?.botId ? view.labels.tgNoChats : view.labels.tgNoBot
            }
            delegate: AbstractButton {
                id: row
                required property var modelData
                required property int index
                readonly property var entry: modelData
                readonly property bool topic: !!entry.thread
                readonly property bool heading: !!entry.heading
                readonly property bool active: view.controller.selected === entry.key
                readonly property bool expanded: !!entry.forum && view.directory.isOpen(entry)
                readonly property string subtitle: {
                    if (heading || topic) {
                        return ""
                    }
                    if (entry.forum) {
                        const id = String(entry.chat.id)
                        if (view.controller.topicsFailed[id]) {
                            return view.labels.tgLoadTopics
                        }
                        return view.labels.tgForum + " · " + view.labels.tgTopicCount
                            .replace("{count}", String(entry.children.length))
                    }
                    return entry.rule ? view.controller.projectTitle(entry.rule.project) : entry.type
                }
                width: list.width
                height: topic ? Skin.sizes.navigation : heading ? Skin.sizes.group : Skin.sizes.row
                objectName: "tg-row-" + (entry.key || "heading")
                enabled: !heading
                Accessible.name: entry.title + " " + subtitle
                onClicked: {
                    if (entry.forum && !expanded) {
                        view.controller.toggle(entry)
                    }
                    view.controller.select(entry)
                }
                background: ActionSurface {
                    control: row
                    selected: row.active
                    radius: Skin.radius.card
                    Rectangle {
                        visible: row.active
                        anchors.left: parent.left
                        y: Skin.space.compact
                        width: Skin.sizes.mark
                        height: parent.height - 2 * y
                        radius: Skin.radius.mark
                        color: Skin.colors.accent
                    }
                    Separator {
                        visible: row.topic
                        vertical: true
                        x: Skin.space.row + Skin.sizes.avatar / 2
                        height: row.nextTopic ? parent.height : parent.height / 2
                    }
                    Separator {
                        visible: row.topic
                        x: Skin.space.row + Skin.sizes.avatar / 2
                        anchors.verticalCenter: parent.verticalCenter
                    }
                }
                readonly property bool nextTopic: !!view.directory.rows[index + 1]?.thread
                contentItem: Item {
                    Separator {
                        visible: row.heading
                        width: parent.width - Skin.space.xxl
                        x: Skin.space.row
                    }
                    RowLayout {
                        anchors.fill: parent
                        anchors.leftMargin: row.topic ? Skin.sizes.avatar + Skin.space.sheet : Skin.space.row
                        anchors.rightMargin: Skin.space.md
                        spacing: row.topic ? Skin.space.sm : Skin.space.lg
                        ChatMark {
                            visible: !row.heading && !row.topic
                            entry: row.entry
                        }
                        Glyph {
                            visible: row.topic
                            name: "topic"
                            ink: row.active ? Skin.colors.accent : Skin.colors.muted
                            size: Skin.sizes.iconSmall
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            spacing: Skin.space.tiny
                            Caption {
                                Layout.fillWidth: true
                                text: row.heading ? row.entry.title.toUpperCase() : row.entry.title
                                color: row.active ? Skin.colors.accent
                                    : row.heading ? Skin.colors.muted : Skin.colors.ink
                                font.pixelSize: row.heading ? Skin.text.meta : Skin.text.label
                                font.weight: row.topic && !row.active ? Skin.text.regular : Skin.text.strong
                            }
                            Caption {
                                Layout.fillWidth: true
                                visible: !!row.subtitle
                                text: row.subtitle
                                color: Skin.colors.muted
                                font.pixelSize: Skin.text.caption
                            }
                        }
                        Caption {
                            visible: !row.entry.forum && !row.heading
                            text: view.controller.date(row.entry.lastAt, true)
                            font.pixelSize: Skin.text.caption
                            color: row.active ? Skin.colors.accent : Skin.colors.muted
                        }
                        DeskButton {
                            visible: !!row.entry.forum
                            objectName: "tg-toggle-" + (row.entry.key || "")
                            flatStyle: true
                            description: view.labels.tgTopics
                            symbol: row.expanded ? "arrow" : "right"
                            iconSize: Skin.sizes.iconDetail
                            onClicked: view.controller.toggle(row.entry)
                        }
                    }
                }
            }
        }
        Separator {
            visible: !view.shortView
            Layout.fillWidth: true
        }
        RowLayout {
            id: footer
            visible: !view.shortView
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.pageInset
            Layout.rightMargin: Skin.space.pageInset
            Layout.preferredHeight: Skin.sizes.telegramHeader

            // В низком окне кнопка переезжает в строку поиска. Иначе
            // между фильтрами и подвалом бывает не видно ни одного чата.
            DeskButton {
                objectName: "tg-add"
                parent: view.shortView ? searchLine : footer
                Layout.fillWidth: !view.shortView
                selected: true
                symbol: "plus"
                text: view.shortView ? "" : view.labels.tgAdd
                description: view.labels.tgAdd
                enabled: view.controller.editable || !view.controller.desk.localMode
                onClicked: view.add()
            }
        }
    }
}
