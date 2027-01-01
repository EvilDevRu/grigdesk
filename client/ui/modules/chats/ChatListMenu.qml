pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ActionMenu {
    id: menu
    objectName: "chatListMenu"
    required property ChatSelection selection
    required property bool archived
    readonly property var desk: selection.desk
    readonly property var labels: desk.labels

    property string cardId: ""
    property bool group: false
    property var rows: []

    readonly property var first: rows[0]
    readonly property bool multiple: rows.length > 1
    readonly property int pinned: rows.filter(row => row.pinned).length
    readonly property int unread: rows.filter(row => row.unread).length
    readonly property bool canWrite: desk.connected && !desk.session.busy
    readonly property int idleCount: rows.filter(row => !selection.working(row.id)).length
    readonly property string countLabel: labels.chatSelected.replace("{count}", rows.length)
    readonly property string detail: {
        if (!first) {
            return ""
        }
        if (!group) {
            const entry = first.modelName && desk.catalog.chatModel(first.provider, first.modelName)
            const model = Format.modelLabel(entry, first.modelName)
            return [desk.projectTitle(first.project), model].filter(Boolean).join(" · ")
        }
        if (!multiple) {
            return first.label
        }

        const projects = Array.from(new Set(rows.map(row => row.project)))
        const names = projects.slice(0, 3).map(id => desk.projectTitle(id))
        return names.join(" · ") + (projects.length > names.length ? " …" : "")
    }

    implicitWidth: Skin.sizes.contextMenuWidth + (multiple ? Skin.space.gutter : 0)

    /**
     * Меню живёт вне делегата. Клик по отмеченной строке обращается ко всей
     * группе, по соседней — только к ней, с возможностью добавить её к выбору.
     */
    function show(trigger, point = null, id = "", keyboard = false) {
        if (selection.busy) {
            return
        }

        cardId = id
        group = !id || selection.ids.has(id)
        rows = selection.snapshot(group ? selection.ids : new Set([id]))
        if (!rows.length) {
            return
        }

        openAt(trigger, point, keyboard)
    }

    /**
     * Подтверждение называет все чаты из снимка. Никакая перестановка или
     * догрузка строк между вопросом и ответом не расширяет набор удаления.
     */
    function execute(kind, value = false) {
        close()
        if (kind === "select") {
            selection.toggle(cardId)
        } else if (kind === "delete") {
            const targets = rows
            const selected = group
            const names = targets.map(row => "• " + row.label.replace(/\s+/g, " ")).join("\n")
            const title = multiple ? labels.chatDeleteMany.replace("{count}", rows.length)
                : labels.chatDeleteOne
            prompt.show(title, labels.chatDeleteHint + "\n\n" + names, labels.chatDelete,
                () => selection.apply(targets, "delete", false, selected))
        } else {
            selection.apply(rows, kind, value, group)
        }
    }

    readonly property ConfirmAction prompt: ConfirmAction {
        parent: menu.parent
        prefix: "chat-delete"
        labels: menu.labels
    }

    function dismiss() {
        close()
        prompt.close()
        rows = []
    }

    Connections {
        target: menu.selection.pages
        function onBeforeChange(change) {
            if (change === "reset") {
                menu.dismiss()
            }
        }
        // Закрываем меню и подтверждение, если карточка исчезла из выборки.
        // Снимок имён и адресатов уже не соответствует показанному списку.
        function onLoaded() {
            if (menu.visible || menu.prompt.visible) {
                const loaded = new Set(menu.selection.loadedIds())
                if (menu.rows.some(row => !loaded.has(row.id))) {
                    menu.dismiss()
                }
            }
        }
    }

    component Entry: ActionMenuItem {
        required property string command
        property bool value: false
        property int affected: menu.rows.length
        destructive: command === "delete"
        accentIcon: command === "select"
        shortcutText: accentIcon && !menu.group ? menu.labels.chatSelectShortcut : ""
        badge: affected > 0 && affected < menu.rows.length ? String(affected) : ""
        visible: affected > 0
        enabled: menu.canWrite
        onClicked: menu.execute(command, value)
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.margins: Skin.space.xs
        spacing: Skin.space.md
        Avatar {
            visible: !menu.group
            size: Skin.sizes.avatarSmall
            project: menu.first?.project || ""
            title: menu.desk.projectTitle(project)
            icon: menu.desk.catalog.project(project)?.icon || ""
        }
        Rectangle {
            visible: menu.group
            implicitWidth: Skin.sizes.avatarSmall
            implicitHeight: implicitWidth
            color: Skin.colors.active
            radius: Skin.radius.avatar(implicitWidth)
            Glyph {
                anchors.centerIn: parent
                name: "layers"
                size: Skin.sizes.iconButton
                ink: Skin.colors.accent
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: 0
            Caption {
                objectName: "chat-menu-title"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: menu.group ? menu.countLabel : menu.first?.label || ""
                wrapMode: Text.Wrap
                maximumLineCount: 2
                font.weight: Skin.text.strong
            }
            Caption {
                objectName: "chat-menu-detail"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                color: Skin.colors.muted
                font.pixelSize: Skin.text.meta
                text: menu.detail
            }
        }
    }
    ActionMenuSeparator {}
    Entry {
        objectName: "chat-menu-pin"
        affected: menu.rows.length - menu.pinned
        command: "pin"
        value: true
        symbol: "pin"
        text: menu.labels.pin
    }
    Entry {
        objectName: "chat-menu-unpin"
        affected: menu.pinned
        command: "pin"
        symbol: "unpin"
        text: menu.labels.unpin
    }
    Entry {
        objectName: "chat-menu-read"
        affected: menu.unread
        command: "unread"
        symbol: "mailOpen"
        text: menu.multiple ? menu.labels.chatMarkRead : menu.labels.markRead
    }
    Entry {
        objectName: "chat-menu-unread"
        affected: menu.rows.length - menu.unread
        command: "unread"
        value: true
        symbol: "unread"
        text: menu.multiple ? menu.labels.chatMarkUnread : menu.labels.markUnread
    }
    Entry {
        objectName: "chat-menu-select"
        visible: !!menu.cardId
        enabled: !menu.selection.busy
        command: "select"
        symbol: menu.group ? "deselectRow" : "selectRow"
        text: menu.group ? menu.labels.chatDeselect : menu.labels.chatSelect
    }
    Entry {
        objectName: "chat-menu-archive"
        affected: menu.idleCount
        visible: true
        command: "archive"
        value: !menu.archived
        enabled: menu.canWrite && affected > 0
        symbol: menu.archived ? "undo" : "archive"
        text: menu.archived ? menu.labels.restore : menu.labels.chatArchive
    }
    ActionMenuSeparator {}
    Entry {
        objectName: "chat-menu-delete"
        affected: menu.idleCount
        visible: true
        command: "delete"
        enabled: menu.canWrite && affected > 0
        symbol: "trash"
        text: menu.labels.chatDelete
    }
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.margins: Skin.space.compact
        visible: menu.idleCount < menu.rows.length
        wrapMode: Text.Wrap
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        text: menu.labels.chatListBusy
    }
}
