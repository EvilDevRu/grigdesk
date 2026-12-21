pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"
import "../../services"

ColumnLayout {
    id: view
    required property TelegramState controller
    required property bool back
    required property bool showRule
    readonly property var labels: controller.labels
    readonly property var current: controller.current
    readonly property var item: controller.item
    readonly property var messages: item?.messages || []
    readonly property int index: controller.cards.findIndex(card => card.ref === item?.ref)
    readonly property int files: messages.reduce(
        (total, entry) => total + (entry.attachments?.length || 0), 0)
    readonly property bool pending: messages.some(entry => !entry.decision)
    readonly property bool compact: width < Skin.limits.conversation
    readonly property int inset: compact ? Skin.space.lg : Skin.space.section
    readonly property bool missing: !!current && !current.effective && !current.assigned
    readonly property string link: externalLink()
    readonly property var authors: Array.from(new Set(messages.map(row => row.author?.name)))
    spacing: 0

    // Ссылка источника формируется сервером. Для пустого чата разрешены
    // только публичное имя и адрес темы известной супергруппы.
    function externalLink() {
        const url = item?.source.url || ""
        if (/^https:\/\/t\.me\/(?:c\/[0-9]+|[a-zA-Z][a-zA-Z0-9_]{4,31})\/[0-9]+(?:\/[0-9]+)?$/.test(url)) {
            return url
        }
        const name = controller.directory.username(current?.chat.username)
        const id = String(current?.chat.id)
        const topic = current?.thread ? "/" + current.thread : ""
        if (/^[a-z][a-z0-9_]{4,31}$/.test(name)) {
            return "https://t.me/" + name + topic
        }
        if (topic && /^-100[0-9]+$/.test(id)) {
            return "https://t.me/c/" + id.slice(4) + topic
        }
        return ""
    }

    // У источника может не быть правила, разрешённого канала или сообщений.
    // Ошибка чтения важнее пустого состояния и подсказки по настройке.
    function emptyLabel() {
        if (controller.snapshot?.rulesError) {
            return labels.tgRulesFailed
        }
        if (!current) {
            return controller.bot?.botId ? labels.tgNoChats : labels.tgNoBot
        }
        if (missing) {
            return current.thread ? labels.tgEmptyTopic : labels.tgEmptyRule
        }
        if (!current.chat.id) {
            return labels.tgUnheard
        }
        if (!controller.available) {
            return labels.tgInboxUnavailable
        }
        return controller.active ? labels.tgNoMessages : labels.tgNoIntake
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.telegramHeader
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        spacing: view.compact ? Skin.space.sm : Skin.space.lg

        DeskButton {
            objectName: "tg-thread-back"
            visible: view.back
            symbol: "back"
            description: view.labels.tgBack
            flatStyle: true
            onClicked: view.controller.pane = "list"
        }
        ChatMark {
            visible: !view.compact && !!view.current
            entry: view.current
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.tiny
            Caption {
                objectName: "tg-thread-title"
                Layout.fillWidth: true
                text: view.current?.title || view.labels.tgChats
                font.pixelSize: view.compact ? Skin.text.compactTitle : Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            Caption {
                Layout.fillWidth: true
                text: view.current?.parentTitle || view.current?.type || ""
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
        }
        DeskButton {
            visible: !!view.link
            text: view.compact ? "" : view.labels.tgExternal
            description: view.labels.tgExternal
            enabled: view.controller.desk.localMode
            flatStyle: true
            symbol: "external"
            onClicked: view.controller.host.reader.openWebLink(view.link)
        }
        DeskButton {
            objectName: "tg-edit"
            visible: view.showRule && !!view.current
            text: view.width < Skin.limits.narrowBar ? "" : view.labels.tgRule
            description: view.labels.tgRule
            symbol: "branch"
            selected: true
            onClicked: view.controller.pane = "rule"
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        visible: view.controller.cards.length > 1 || !!view.controller.feed?.truncated
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Caption {
            Layout.fillWidth: true
            text: view.controller.feed?.truncated ? view.labels.tgPartial
                : view.labels.tgRequests.replace("{current}", String(view.index + 1))
                    .replace("{total}", String(view.controller.cards.length))
            color: Skin.colors.muted
        }
        DeskButton {
            symbol: "back"
            description: view.labels.tgPrevious
            enabled: view.index > 0
            flatStyle: true
            onClicked: view.controller.chosen = view.controller.cards[view.index - 1].ref
        }
        DeskButton {
            symbol: "right"
            description: view.labels.tgNext
            enabled: view.index + 1 < view.controller.cards.length
            flatStyle: true
            onClicked: view.controller.chosen = view.controller.cards[view.index + 1].ref
        }
    }
    ListView {
        id: list
        objectName: "tg-messages"
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        bottomMargin: view.inset
        model: view.messages
        spacing: Skin.space.xl
        onModelChanged: positionViewAtBeginning()
        ScrollBar.vertical: ScrollBar {}
        delegate: Column {
            id: row
            required property var modelData
            required property int index
            width: list.width
            leftPadding: view.inset
            rightPadding: view.inset
            spacing: Skin.space.xxl
            RowLayout {
                visible: !row.index || !Format.sameDate(row.modelData.occurredAt * 1000,
                    view.messages[row.index - 1]?.occurredAt * 1000)
                width: row.width - view.inset * 2
                height: date.implicitHeight + (row.index ? 0 : Skin.space.xxl)
                spacing: Skin.space.lg
                Separator {
                    Layout.fillWidth: true
                    Layout.topMargin: row.index ? 0 : Skin.space.xxl
                }
                Caption {
                    id: date
                    Layout.topMargin: row.index ? 0 : Skin.space.xxl
                    text: view.controller.date(row.modelData.occurredAt)
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
                Separator {
                    Layout.fillWidth: true
                    Layout.topMargin: row.index ? 0 : Skin.space.xxl
                }
            }
            IncomingMessage {
                width: row.width - view.inset * 2
                entry: row.modelData
                labels: view.labels
                authorIndex: Math.max(0, view.authors.indexOf(row.modelData.author?.name))
            }
        }
        ColumnLayout {
            visible: !list.count
            width: Math.min(list.width - Skin.space.gutter, Skin.sizes.taskDetail)
            anchors.centerIn: parent
            spacing: Skin.space.lg
            Glyph {
                visible: list.height >= Skin.sizes.taskEditor
                Layout.alignment: Qt.AlignHCenter
                name: view.missing ? "branch" : "inbox"
                size: Skin.sizes.avatar
                ink: view.missing ? Skin.colors.pending : Skin.colors.muted
            }
            StateMessage {
                Layout.fillWidth: true
                labels: view.labels
                failure: view.controller.sourceFailure
                busy: view.controller.reading
                emptyText: view.emptyLabel()
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
                color: failure ? Skin.colors.warn : Skin.colors.ink
            }
            Caption {
                Layout.fillWidth: true
                visible: view.missing && !view.controller.snapshot?.rulesError
                    && list.height >= Skin.sizes.taskCard
                text: view.controller.active ? view.labels.tgEmptyActive : view.labels.tgEmptyHint
                horizontalAlignment: Text.AlignHCenter
                color: Skin.colors.muted
                wrapMode: Text.Wrap
                lineHeight: Skin.text.reading
                elide: Text.ElideNone
            }
        }
    }
    Separator {
        Layout.fillWidth: true
        visible: !!view.item
    }
    GridLayout {
        visible: !!view.item
        columns: view.compact ? 1 : 2
        Layout.fillWidth: true
        Layout.minimumHeight: Skin.sizes.telegramHeader
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.topMargin: view.compact ? Skin.space.md : 0
        Layout.bottomMargin: view.compact ? Skin.space.md : 0
        columnSpacing: Skin.space.md
        rowSpacing: Skin.space.sm
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            readonly property string info: view.labels.tgMessageCount
                .replace("{count}", String(view.messages.length))
                + (view.files ? " · " + view.labels.tgFileCount.replace("{count}", String(view.files)) : "")

            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.sm
                Dot {
                    color: view.pending ? Skin.colors.pending : Skin.colors.ok
                }
                Caption {
                    text: view.pending ? view.labels.tgReview : view.labels.tgReviewed
                    color: view.pending ? Skin.colors.pending : Skin.colors.ok
                    font.weight: Skin.text.strong
                }
                Caption {
                    visible: view.compact
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: parent.parent.info
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
                Item {
                    visible: !view.compact
                    Layout.fillWidth: true
                }
            }
            Caption {
                visible: !view.compact
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: parent.info
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
            }
        }
        DeskButton {
            objectName: "tg-open-inbox"
            Layout.fillWidth: view.compact
            primary: true
            symbol: "inbox"
            text: view.labels.tgOpenInbox
            onClicked: view.controller.openInbox()
        }
    }
}
