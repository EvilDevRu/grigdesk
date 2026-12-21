pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: popup
    required property TelegramState controller
    readonly property var labels: controller.labels
    readonly property var directory: controller.directory
    readonly property var group: directory.groups.find(item => item.key === selected)
    property bool byName: false
    property string selected: ""
    property string topic: ""
    readonly property string username: directory.username(name.text.trim())
    readonly property var chat: byName ? {username: username} : group?.chat
    readonly property double thread: Number(byName ? number.text : topic) || 0
    readonly property bool valid: byName ? /^[a-z][a-z0-9_]{4,31}$/.test(username)
        && (!number.text || (/^[1-9][0-9]*$/.test(number.text) && Number.isSafeInteger(Number(number.text))))
        : !!group
    targetHeight: Skin.sizes.taskDetail

    // Выбираем первое обсуждение без правила. Переключение способа ввода
    // не меняет каталог, пока человек не подтвердит выбранный адрес.
    function start() {
        const first = directory.targets.find(row => !row.effective) || controller.current
        selected = first ? directory.key(first.chat, 0) : ""
        topic = first?.thread ? String(first.thread) : ""
        if (group?.forum && !directory.isOpen(group)) {
            controller.toggle(group)
        }
        byName = !directory.groups.length
        number.clear()
        name.clear()
        open()
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.xl
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: popup.labels.tgNewRule
                font.pixelSize: Skin.text.pageTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                symbol: "close"
                description: popup.labels.close
                flatStyle: true
                onClicked: popup.close()
            }
        }
        Flickable {
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            contentHeight: form.implicitHeight
            ColumnLayout {
                id: form
                width: parent.width
                spacing: Skin.space.md
                RowLayout {
                    Layout.fillWidth: true
                    DeskButton {
                        Layout.fillWidth: true
                        text: popup.labels.tgById
                        selected: !popup.byName
                        onClicked: popup.byName = false
                    }
                    DeskButton {
                        objectName: "tg-by-name"
                        Layout.fillWidth: true
                        text: popup.labels.tgName
                        selected: popup.byName
                        onClicked: popup.byName = true
                    }
                }
                Caption {
                    text: popup.byName ? popup.labels.tgUsername : popup.labels.tgChat
                }
                Choice {
                    Layout.fillWidth: true
                    visible: !popup.byName
                    label: popup.labels.tgChat
                    items: popup.directory.groups.map(group => ({id: group.key, label: group.title}))
                    value: popup.selected
                    onPicked: id => {
                        popup.selected = id
                        popup.topic = ""
                        if (popup.group?.forum && !popup.directory.isOpen(popup.group)) {
                            popup.controller.toggle(popup.group)
                        }
                    }
                }
                Search {
                    id: name
                    objectName: "tg-new-name"
                    Layout.fillWidth: true
                    visible: popup.byName
                    placeholderText: "@username"
                    searchIcon: false
                    maximumLength: 33
                    clearLabel: popup.labels.clear
                }
                Caption {
                    text: popup.byName ? popup.labels.tgTopicId : popup.labels.tgTopic
                }
                Choice {
                    Layout.fillWidth: true
                    visible: !popup.byName
                    label: popup.labels.tgTopic
                    items: [{id: "", label: popup.labels.tgWholeChat}].concat(
                        (popup.group?.children || []).map(row => ({
                            id: String(row.thread),
                            label: row.title
                        })))
                    value: popup.topic
                    onPicked: id => popup.topic = id
                }
                Search {
                    id: number
                    objectName: "tg-new-thread"
                    Layout.fillWidth: true
                    visible: popup.byName
                    placeholderText: popup.labels.tgWholeChat
                    searchIcon: false
                    inputMethodHints: Qt.ImhDigitsOnly
                    clearLabel: popup.labels.clear
                    maximumLength: 16
                }
            }
        }
        DeskButton {
            objectName: "tg-new-go"
            enabled: popup.valid
            text: popup.labels.tgContinue
            primary: true
            Layout.fillWidth: true
            onClicked: {
                const chat = popup.chat
                const topic = popup.thread
                popup.close()
                popup.controller.manualRule(chat, topic)
            }
        }
    }
}
