pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: screen
    objectName: "telegram-page"
    required property var host
    required property var memory
    required property string page
    readonly property bool single: width < Skin.limits.split
    readonly property bool wide: width >= Skin.limits.telegramColumns
    readonly property var labels: host.nav.labels
    readonly property var dialog: confirm.visible ? confirm : add.visible ? add : null
    readonly property bool rules: wide || data.pane === "rule"
    readonly property bool showBot: data.botPage
    color: Skin.colors.base

    // На телефоне возвращаемся через обсуждение к списку. В широком
    // окне каталог, обсуждение и форма одновременно видны на одном уровне.
    function goBack() {
        if (!wide && data.pane === "rule" && !showBot) {
            data.pane = "thread"
            return true
        }
        if (single && data.pane === "thread" && !showBot) {
            data.pane = "list"
            return true
        }
        if (showBot && data.bot?.botId) {
            data.botPage = false
            return true
        }
        return false
    }

    TelegramState {
        id: data
        host: screen.host
        memory: screen.memory
        onConfirm: (title, hint, action, callback) => confirm.ask(title, hint, action, callback)
        onResetSecrets: {
            confirm.close()
            add.close()
        }
    }
    Confirmation {
        id: confirm
        labels: screen.labels
    }
    NewRule {
        id: add
        controller: data
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: screen.width < Skin.limits.form ? Skin.space.md : Skin.space.pageInset
            Layout.rightMargin: Skin.space.md
            Layout.preferredHeight: Skin.sizes.headingRow
            Layout.fillHeight: false
            spacing: Skin.space.md
            TelegramMark {
                visible: screen.width >= Skin.limits.form
                Layout.preferredWidth: Skin.sizes.iconTitle
                Layout.preferredHeight: Skin.sizes.iconTitle
            }
            PanelTitle {
                visible: !screen.single
                title: screen.labels.telegram
            }
            Separator {
                visible: !screen.single
                vertical: true
                Layout.leftMargin: Skin.space.md
            }
            DeskButton {
                objectName: "tg-chats"
                text: screen.labels.tgChats
                selected: !screen.showBot
                flatStyle: true
                tabStyle: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                onClicked: data.botPage = false
            }
            DeskButton {
                objectName: "tg-bot"
                text: screen.labels.tgBot
                selected: screen.showBot
                flatStyle: true
                tabStyle: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                onClicked: data.botPage = true
            }
            Item {
                Layout.fillWidth: true
            }
            Dot {
                visible: !!data.status && !screen.single
                color: data.connected ? Skin.colors.ok : Skin.colors.warn
            }
            Caption {
                visible: !!data.status && !screen.single
                Layout.maximumWidth: screen.width / 5
                Layout.minimumWidth: 0
                text: data.connected && data.bot.username ? "@" + data.bot.username : data.connectionLabel
                color: Skin.colors.soft
            }
            Separator {
                visible: screen.wide && !!data.status
                vertical: true
            }
            DeskButton {
                visible: screen.wide && !!data.status
                symbol: "inbox"
                text: data.intakeLabel
                ink: data.active ? Skin.colors.ok : Skin.colors.muted
                flatStyle: true
                onClicked: data.botPage = true
            }
            DeskButton {
                objectName: "tg-refresh"
                symbol: "refresh"
                description: screen.labels.reload
                enabled: !data.loading && !data.writing
                flatStyle: true
                onClicked: data.reload(true)
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        Notice {
            visible: !!data.message
            Layout.fillWidth: true
            Layout.margins: Skin.space.md
            message: screen.labels[data.message] || screen.labels.invalid
            tone: data.warning ? Skin.colors.warn : Skin.colors.ok
            closeLabel: screen.labels.close
            onDismiss: data.report("")
        }
        StateMessage {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.margins: Skin.space.xl
            visible: !data.status || !!data.failure
            labels: screen.labels
            failure: data.failure
            busy: data.loading
        }
        BotSettings {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: screen.showBot && !!data.status && !data.failure
            controller: data
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            visible: !screen.showBot && !!data.status && !data.failure
            spacing: 0
            ChatDirectory {
                id: directory
                visible: !screen.single || data.pane === "list" || !data.current
                Layout.fillWidth: screen.single
                Layout.preferredWidth: Skin.sizes.telegramDirectory
                Layout.fillHeight: true
                controller: data
                onAdd: add.start()
            }
            Separator {
                visible: !screen.single
                vertical: true
                Layout.fillHeight: true
            }
            Discussion {
                visible: (!screen.single || !directory.visible) && (screen.wide || !screen.rules)
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.fillHeight: true
                controller: data
                back: screen.single
                showRule: !screen.wide
            }
            Separator {
                visible: screen.wide && !!data.current
                vertical: true
                Layout.fillHeight: true
            }
            RuleEditor {
                visible: screen.rules && !!data.current
                Layout.preferredWidth: Skin.sizes.telegramRule
                Layout.fillWidth: !screen.wide
                Layout.fillHeight: true
                controller: data
                back: !screen.wide
            }
        }
    }
}
