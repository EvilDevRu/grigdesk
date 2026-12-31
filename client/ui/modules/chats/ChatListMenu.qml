pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Popup {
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

    parent: Overlay.overlay
    transformOrigin: Popup.TopLeft
    scale: Skin.zoom
    implicitWidth: Skin.sizes.chatListMenu + (multiple ? Skin.space.gutter : 0)
    width: Math.min(implicitWidth, parent.width / scale - 2 * margins)
    height: Math.min(items.implicitHeight + 2 * padding, parent.height / scale - 2 * margins)
    margins: Skin.space.md
    padding: Skin.space.xs
    modal: true
    focus: true
    Overlay.modal: Rectangle {
        color: Qt.alpha(Skin.colors.menuShade, 0.16)
    }
    background: Item {
        // Мягкая тень без шейдера нужна и при программной отрисовке Qt.
        Repeater {
            id: shadow
            model: Skin.space.lg
            delegate: Rectangle {
                required property int index
                readonly property real spread: index + 1
                readonly property real falloff: 1 - index / shadow.model
                x: -spread
                y: -Math.floor(spread / 2)
                width: parent.width + 2 * spread
                height: parent.height + 2 * spread
                radius: face.radius + spread
                color: Qt.alpha(Skin.colors.modalShade, falloff * (Skin.colors.light ? 0.026 : 0.068))
            }
        }
        PopupSurface {
            id: face
            anchors.fill: parent
            color: Skin.colors.light ? Skin.colors.base : Skin.colors.panel
            border.color: Qt.tint(color, Qt.alpha(Skin.colors.muted, 0.22))
            radius: Skin.radius.menu
        }
    }

    /**
     * Меню живёт вне делегата. Клик по отмеченной строке обращается ко всей
     * группе, по соседней — только к ней, с возможностью добавить её к выбору.
     */
    function show(trigger, point = null, id = "") {
        if (selection.busy) {
            return
        }

        cardId = id
        group = !id || selection.ids.has(id)
        rows = selection.snapshot(group ? selection.ids : new Set([id]))
        if (!rows.length) {
            return
        }

        // У кнопки «Действия» выравниваем правый край после уточнения ширины по выбору.
        const anchor = point ?? Qt.point(trigger.width - width, trigger.height)
        const pos = trigger.mapToItem(parent, anchor.x, anchor.y)
        x = Math.max(margins, Math.min(pos.x, parent.width - width * scale - margins))
        y = Math.max(margins, Math.min(pos.y, parent.height - height * scale - margins))
        scroll.contentY = 0
        open()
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

    component Entry: DeskButton {
        id: entry
        required property string command
        property bool value: false
        property int affected: menu.rows.length
        readonly property bool destructive: command === "delete"
        readonly property bool showShortcut: command === "select" && !menu.group && !Skin.touch
        readonly property bool partial: affected > 0 && affected < menu.rows.length

        Layout.fillWidth: true
        Layout.minimumWidth: 0
        implicitHeight: Math.max(Skin.sizes.chatListMenuRow, contentItem.implicitHeight + 2 * Skin.space.tiny)
        leftPadding: Skin.space.md
        rightPadding: leftPadding
        topPadding: 0
        bottomPadding: 0
        visible: affected > 0
        enabled: menu.canWrite
        hoverEnabled: !Skin.touch
        highlighted: hovered || down || visualFocus
        ink: destructive ? Skin.colors.warn : highlighted ? Skin.colors.accent : Skin.colors.ink
        Accessible.description: hint.visible ? hintText.text : ""
        onClicked: menu.execute(command, value)

        background: ActionSurface {
            control: entry
            highlighted: entry.highlighted
            hoverColor: entry.destructive ? Qt.alpha(Skin.colors.warn, 0.12) : Skin.colors.active
        }
        contentItem: RowLayout {
            id: line
            spacing: Skin.space.md
            Glyph {
                id: icon
                name: entry.symbol
                size: Skin.sizes.iconButton
                ink: entry.destructive || entry.highlighted ? entry.ink
                    : entry.command === "select" ? Skin.colors.accent : Skin.colors.soft
            }
            Caption {
                id: title
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: entry.text
                color: entry.ink
                wrapMode: Text.Wrap
            }
            Rectangle {
                id: hint
                visible: entry.partial || (entry.showShortcut && entry.availableWidth >=
                    title.implicitWidth + icon.size + 2 * line.spacing + implicitWidth)
                implicitWidth: Math.max(implicitHeight, hintText.implicitWidth + 2 * Skin.space.sm)
                implicitHeight: hintText.implicitHeight + Skin.space.xs
                radius: entry.partial ? implicitHeight / 2 : Skin.radius.badge
                color: entry.partial ? Skin.colors.active : Qt.alpha(Skin.colors.muted, 0.08)
                border.width: entry.partial ? 0 : Skin.sizes.border
                border.color: Qt.alpha(Skin.colors.muted, 0.2)
                Caption {
                    id: hintText
                    objectName: entry.objectName + "-hint"
                    anchors.centerIn: parent
                    color: entry.partial ? Skin.colors.accent : Skin.colors.muted
                    font.pixelSize: Skin.text.meta
                    font.weight: entry.partial ? Skin.text.strong : Skin.text.medium
                    text: entry.partial ? String(entry.affected) : menu.labels.chatSelectShortcut
                }
            }
        }
    }

    component Divider: Separator {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.md
        Layout.topMargin: Skin.space.tiny
        Layout.bottomMargin: Skin.space.tiny
    }

    contentItem: Flickable {
        id: scroll
        contentWidth: width
        contentHeight: items.implicitHeight
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        ScrollBar.vertical: ScrollBar {}
        ColumnLayout {
            id: items
            width: parent.width
            spacing: 0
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
            Divider {}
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
            Divider {}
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
    }
}
