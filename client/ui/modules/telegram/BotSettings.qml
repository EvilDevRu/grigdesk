pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Flickable {
    id: view
    required property TelegramState controller
    readonly property var labels: controller.labels
    readonly property var bot: controller.bot
    readonly property var poll: controller.status?.poll
    readonly property var pult: controller.status?.pult
    readonly property bool ready: controller.writer.available && !controller.writing && !controller.loading
    readonly property bool stacked: width < Skin.limits.split
    readonly property int inset: stacked ? Skin.space.lg : Skin.space.section
    readonly property string serviceId: String(bot?.serviceChatId || "")
    readonly property var privateChats: controller.directory.chats
        .filter(chat => chat.type === "private" && chat.id > 0)
        .map(chat => ({id: String(chat.id), label: chat.title || String(chat.id)}))
    readonly property var services: serviceOptions()
    property string recipient: ""
    readonly property var selected: privateChats.find(chat => chat.id === recipient)

    contentWidth: width
    contentHeight: form.implicitHeight + 2 * form.y
    boundsBehavior: Flickable.StopAtBounds
    clip: true
    ScrollBar.vertical: ScrollBar {}
    onVisibleChanged: {
        if (!visible) {
            clear()
        }
    }

    function clear() {
        token.clear()
        code.clear()
        recipient = ""
    }

    // Служебный чат мог исчезнуть из архива. В этом случае даём
    // пользователю возможность увидеть прежний выбор и снять его.
    function serviceOptions() {
        const choices = [{id: "", label: labels.tgNotSet}].concat(privateChats)
        if (!choices.some(option => option.id === serviceId)) {
            choices.push({id: serviceId, label: bot?.serviceChatTitle || serviceId})
        }
        return choices
    }

    // До подтверждения сервер и подпись сохранённой лички остаются прежними.
    // Бот получает только числовой адрес из услышанных личных чатов.
    function service(id) {
        if (id === serviceId) {
            return
        }
        const title = services.find(item => item.id === id)?.label || ""
        const text = id ? labels.tgServiceConfirm.replace("{title}", title) : labels.tgServiceClear
        controller.confirm(labels.tgService, text, labels.confirm,
            () => controller.submit("service-chat", {chatId: Number(id)}))
    }

    // Подтверждение относится к конкретной версии приёма. Новая активация
    // извне делает его устаревшим, даже если бот не изменился.
    function participation() {
        const active = controller.active
        const version = controller.channel.activationVersion
        controller.confirm(labels.tgIntake, active ? labels.tgDeactivateHint : labels.tgActivateHint,
            active ? labels.tgDisable : labels.tgEnable,
            () => controller.submit(active ? "deactivate" : "activate", {activationVersion: version}))
    }

    Connections {
        target: view.controller
        function onResetSecrets() {
            view.clear()
        }
    }

    component Card: Rectangle {
        id: card
        default property alias fields: contents.data
        Layout.fillWidth: true
        color: Skin.colors.side
        border.color: Skin.colors.line
        border.width: Skin.sizes.border
        radius: Skin.radius.lg
        implicitHeight: contents.implicitHeight + view.inset * 2

        ColumnLayout {
            id: contents
            x: view.inset
            y: x
            width: parent.width - x * 2
            spacing: Skin.space.xl
        }
    }

    component Header: RowLayout {
        id: header
        required property string icon
        required property string title
        required property string stateText
        required property bool good
        Layout.fillWidth: true
        spacing: Skin.space.md
        Glyph {
            name: header.icon
            ink: Skin.colors.accent
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: header.title
            font.weight: Skin.text.strong
            font.pixelSize: view.stacked ? Skin.text.brand : Skin.text.panelTitle
        }
        Caption {
            Layout.maximumWidth: view.stacked ? Skin.sizes.taskStatus : Skin.sizes.taskColumn
            text: header.stateText
            color: header.good ? Skin.colors.ok : Skin.colors.muted
        }
    }

    component Hint: Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        color: Skin.colors.muted
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        lineHeight: Skin.text.reading
    }

    component Secret: Search {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        clearLabel: view.labels.clear
        searchIcon: false
        echoMode: TextInput.Password
        passwordMaskDelay: 0
        inputMethodHints: Qt.ImhHiddenText | Qt.ImhSensitiveData | Qt.ImhNoPredictiveText
    }

    ColumnLayout {
        id: form
        width: Math.min(Skin.sizes.telegramSettings, view.width - view.inset * 2)
        x: (view.width - width) / 2
        y: view.stacked ? Skin.space.lg : Skin.space.gutter
        spacing: Skin.space.xl
        Card {
            GridLayout {
                Layout.fillWidth: true
                columns: view.stacked ? 1 : 2
                columnSpacing: Skin.space.xl
                rowSpacing: Skin.space.md
                RowLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.lg
                    TelegramMark {
                        implicitWidth: Skin.sizes.switchWidth
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: Skin.space.tiny
                        Caption {
                            Layout.fillWidth: true
                            text: view.bot?.username ? "@" + view.bot.username : view.labels.tgConnect
                            font.pixelSize: Skin.text.panelTitle
                            font.weight: Skin.text.strong
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            Dot {
                                color: view.controller.connected ? Skin.colors.ok : Skin.colors.warn
                            }
                            Caption {
                                text: view.controller.connectionLabel
                                color: view.controller.connected ? Skin.colors.ok : Skin.colors.warn
                            }
                            Caption {
                                visible: !view.stacked && !!view.poll?.lastMessageAt
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: " · " + view.labels.tgLast + " · "
                                    + view.controller.date(view.poll?.lastMessageAt / 1000).toLowerCase()
                                    + " " + Format.time(view.poll?.lastMessageAt || 0)
                                color: Skin.colors.muted
                            }
                        }
                    }
                }
                DeskButton {
                    objectName: "tg-recheck"
                    visible: !!view.bot?.configured
                    enabled: view.ready
                    Layout.fillWidth: view.stacked
                    symbol: "refresh"
                    text: view.labels.tgCheck
                    onClicked: view.controller.submit("recheck")
                }
            }
            Hint {
                visible: !view.bot?.configured
                text: view.labels.tgTokenHint
            }
            GridLayout {
                Layout.fillWidth: true
                visible: !view.bot?.configured
                columns: view.stacked ? 1 : 2
                columnSpacing: Skin.space.lg
                rowSpacing: Skin.space.md
                Secret {
                    id: token
                    objectName: "tg-token"
                    placeholderText: view.labels.tgToken
                    enabled: view.ready
                }
                DeskButton {
                    objectName: "tg-connect"
                    text: view.labels.tgConnect
                    primary: true
                    enabled: token.enabled && !!token.text.trim()
                    Layout.fillWidth: view.stacked
                    onClicked: {
                        view.controller.submit("connect", {}, token.text)
                        token.clear()
                    }
                }
            }
            Separator {
                Layout.fillWidth: true
            }
            RowLayout {
                visible: !!view.bot?.configured && view.bot.canReadAllGroupMessages !== null
                Layout.fillWidth: true
                spacing: Skin.space.md
                Glyph {
                    name: "chat"
                }
                Caption {
                    text: view.labels.tgGroups
                }
                Hint {
                    text: view.bot?.canReadAllGroupMessages
                        ? view.labels.tgAllMessages : view.labels.tgPrivacy
                    horizontalAlignment: Text.AlignRight
                    color: view.bot?.canReadAllGroupMessages ? Skin.colors.ok : Skin.colors.pending
                }
            }
            RowLayout {
                visible: !!view.poll && !!view.bot?.configured
                Layout.fillWidth: true
                spacing: Skin.space.md
                Glyph {
                    name: "pulse"
                }
                Hint {
                    text: view.poll?.conflict ? view.labels.tgConflict
                        : view.poll?.lastError ? view.labels.tgPollError
                        : view.poll?.running ? view.labels.tgPolling : view.labels.tgPaused
                    color: view.poll?.conflict || view.poll?.lastError ? Skin.colors.warn : Skin.colors.soft
                }
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Glyph {
                    name: "inbox"
                }
                Hint {
                    text: view.controller.available ? view.labels.tgIntake : view.labels.tgInboxUnavailable
                    color: Skin.colors.soft
                }
                Caption {
                    visible: view.controller.available && !view.stacked
                    text: view.controller.active ? view.labels.tgOn : view.labels.tgOff
                    color: view.controller.active ? Skin.colors.ok : Skin.colors.muted
                }
                DeskToggle {
                    objectName: "tg-intake"
                    visible: view.controller.available
                    enabled: view.controller.writable && !view.controller.channel?.readOnly
                    label: view.labels.tgIntake
                    checked: view.controller.active
                    onClicked: view.participation()
                }
            }
        }

        Card {
            visible: !!view.bot?.botId
            Header {
                icon: "lock"
                title: view.labels.tgService
                good: !!view.serviceId
                stateText: good ? view.labels.tgConfigured : view.labels.tgNotSet
            }
            GridLayout {
                Layout.fillWidth: true
                columns: view.stacked ? 1 : 2
                columnSpacing: Skin.space.xl
                rowSpacing: Skin.space.md
                Hint {
                    text: view.labels.tgServiceHint
                }
                Choice {
                    objectName: "tg-service"
                    Layout.fillWidth: view.stacked
                    Layout.preferredWidth: Skin.sizes.taskColumn
                    label: view.labels.tgService
                    items: view.services
                    value: view.serviceId
                    enabled: view.controller.writable
                    onPicked: id => {
                        currentIndex = Qt.binding(() => model.findIndex(item => item.id === value))
                        view.service(id)
                    }
                }
            }
        }

        Card {
            visible: !!view.bot?.botId
            Header {
                icon: "settings"
                title: view.labels.tgPult
                good: !!view.pult?.confirmed
                stateText: view.pult?.pending ? view.labels.tgPending
                    : good ? view.labels.tgOn : view.labels.tgOff
            }
            Hint {
                text: view.labels.tgPultHint
            }
            Hint {
                visible: (!!view.pult?.confirmed || !!view.pult?.pending) && !!text
                text: [view.pult?.chatTitle, view.pult?.chatHint].filter(Boolean).join(" · ")
                color: view.pult?.pending ? Skin.colors.pending : Skin.colors.ok
            }
            Hint {
                visible: !view.privateChats.length && !view.pult?.confirmed
                text: view.labels.tgPrivateHint
            }
            GridLayout {
                visible: !!view.privateChats.length && !view.pult?.confirmed
                Layout.fillWidth: true
                columns: view.stacked ? 1 : 2
                rowSpacing: Skin.space.md
                columnSpacing: Skin.space.lg
                Choice {
                    objectName: "tg-recipient"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    enabled: view.controller.writable
                    label: view.labels.tgPult
                    items: [{id: "", label: view.labels.tgChooseChat}].concat(view.privateChats)
                    value: view.recipient
                    onPicked: id => view.recipient = id
                }
                DeskButton {
                    objectName: "tg-get-code"
                    text: view.labels.tgGetCode
                    symbol: "telegram"
                    primary: !view.pult?.pending
                    Layout.fillWidth: view.stacked
                    enabled: view.controller.writable && !!view.selected
                    onClicked: {
                        const id = Number(view.selected.id)
                        const hint = view.labels.tgSendCode.replace("{title}", view.selected.label)
                        view.controller.confirm(view.labels.tgPult, hint, view.labels.tgGetCode,
                            () => view.controller.submit("pult", {chatId: id}))
                    }
                }
            }
            GridLayout {
                visible: !!view.pult?.pending
                Layout.fillWidth: true
                columns: view.stacked ? 1 : 2
                rowSpacing: Skin.space.md
                columnSpacing: Skin.space.lg
                Secret {
                    id: code
                    objectName: "tg-code"
                    placeholderText: view.labels.tgCode
                    maximumLength: 6
                    enabled: view.controller.writable
                    inputMethodHints: Qt.ImhDigitsOnly | Qt.ImhSensitiveData | Qt.ImhHiddenText
                }
                DeskButton {
                    objectName: "tg-confirm-code"
                    text: view.labels.confirm
                    primary: true
                    Layout.fillWidth: view.stacked
                    enabled: code.enabled && /^[0-9]{6}$/.test(code.text)
                    onClicked: {
                        view.controller.submit("confirm", {}, code.text)
                        code.clear()
                    }
                }
            }
            Hint {
                visible: !view.pult?.confirmed
                text: view.labels.tgCodeHint
            }
            DeskButton {
                visible: !!view.pult?.confirmed || !!view.pult?.pending
                text: view.labels.tgDisable
                enabled: view.controller.writable
                onClicked: view.controller.confirm(view.labels.tgPult, view.labels.tgPultOff,
                    view.labels.tgDisable, () => view.controller.submit("disable"))
            }
        }
        DeskButton {
            objectName: "tg-disconnect"
            visible: !!view.bot?.configured
            Layout.alignment: Qt.AlignRight
            text: view.labels.tgDisconnect
            ink: Skin.colors.warn
            flatStyle: true
            enabled: view.ready
            onClicked: view.controller.confirm(view.labels.tgDisconnect, view.labels.tgDisconnectHint,
                view.labels.tgDisconnect, () => view.controller.submit("disconnect"))
        }
    }
}
