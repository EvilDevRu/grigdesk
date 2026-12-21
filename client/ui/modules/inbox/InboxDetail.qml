pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

Sheet {
    id: popup
    required property var reader
    required property var writer
    required property var labels
    property var target: null
    property var card: null
    property var selection: []
    property string failure: ""
    property string receipt: ""
    property string notice: ""
    property bool loading: false
    property bool readOnly: true
    readonly property bool blocked: loading || readOnly || !writer.available || writer.running
        || failure === "inboxUncertain" || failure === "inboxChanged"
    signal confirm(string title, string hint, var callback)

    targetWidth: Skin.sizes.telegramBubble + Skin.sizes.taskStatus
    targetHeight: Skin.sizes.telegramBubble + Skin.sizes.taskStatus

    // У каждого открытия свой результат. Пояснение к вложениям и отметки
    // из предыдущего обращения переносить на соседнюю карточку нельзя.
    function show(item) {
        target = item
        failure = ""
        receipt = ""
        notice = ""
        note.clear()
        open()
        read()
    }

    // Пока проверяется свежая ревизия, прежнюю карточку не показываем.
    // Сброс очереди защищает от ответа после повторного открытия.
    function read() {
        loading = true
        readOnly = true
        card = null
        selection = []
        reader.reset()
        reader.fetch(Object.assign({
            module: "inbox",
            kind: "detail"
        }, target))
    }

    function toggle(id) {
        selection = selection.includes(id) ? selection.filter(ref => ref !== id) : selection.concat([id])
    }

    // Вопрос и запрос относятся к одному снимку. Для возврата к разбору
    // передаём конкретную версию решения и только выбранное сообщение.
    function ask(kind, entry = null) {
        const query = {
            module: "inbox",
            kind,
            revision: card.revision,
            ref: card.ref,
            messageRefs: entry ? [entry.messageRef] : selection.slice()
        }
        let title = labels.inboxDismiss
        let hint = labels.inboxDismissHint
        if (kind === "reset") {
            if (entry?.decision?.status !== "skipped") {
                return
            }
            title = labels.inboxReset
            hint = labels.inboxResetHint
            query.decisionId = entry.decision.decisionId
            query.decisionVersion = entry.decision.version
        } else if (kind === "task") {
            title = labels.inboxTask
            hint = labels.inboxTaskHint
            query.note = note.text.trim()
        }
        confirm(title, hint, () => {
            failure = ""
            receipt = ""
            notice = ""
            if (!writer.submit(query)) {
                failure = "offline"
            }
        })
    }

    // Номер принятой задачи остаётся виден при сбое уведомления.
    // Новую ревизию и состав оставшихся сообщений доверяем только серверу.
    function complete(result) {
        if (result.error) {
            failure = result.error
            return
        }
        receipt = result.taskId ? labels.inboxTaskDone.replace("{id}", result.taskId)
            : labels.inboxDecisionDone
        notice = result.notice || ""
        note.clear()
        read()
    }

    onClosed: {
        reader.reset()
        card = null
        selection = []
        note.clear()
    }
    Connections {
        target: popup.reader
        function onReceived(reply) {
            if (popup.visible && popup.loading) {
                popup.loading = false
                popup.failure = reply.error || ""
                popup.card = reply.item || null
                popup.readOnly = !!reply.readOnly
                popup.selection = (popup.card?.messages || [])
                    .filter(row => !row.decision).map(row => row.messageRef)
            }
        }
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.md
        RowLayout {
            Layout.fillWidth: true
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Caption {
                    Layout.fillWidth: true
                    font.pixelSize: Skin.text.panelTitle
                    font.weight: Skin.text.strong
                    text: popup.card?.title || popup.labels.inbox
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!popup.card
                    text: [popup.card?.channel.label, popup.card?.source.title, popup.card?.project]
                        .filter(Boolean).join(" · ")
                    color: Skin.colors.muted
                }
            }
            DeskButton {
                objectName: "inbox-close"
                symbol: "close"
                description: popup.labels.close
                flatStyle: true
                onClicked: popup.close()
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        Caption {
            objectName: "inbox-receipt"
            visible: !!popup.receipt
            Layout.fillWidth: true
            text: popup.receipt
            color: Skin.colors.ok
        }
        Caption {
            visible: !!popup.notice || !!popup.failure
            Layout.fillWidth: true
            text: popup.labels[popup.notice || popup.failure] || popup.labels.invalid
            color: Skin.colors.warn
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        ListView {
            id: list
            objectName: "inbox-messages"
            Layout.fillWidth: true
            Layout.fillHeight: true
            model: popup.card?.messages || []
            spacing: Skin.space.xl
            clip: true
            ScrollBar.vertical: ScrollBar {}
            StateMessage {
                visible: popup.loading
                anchors.centerIn: parent
                busy: true
                labels: popup.labels
            }
            delegate: ColumnLayout {
                id: row
                required property var modelData
                required property int index
                width: list.width - Skin.space.md
                spacing: Skin.space.xs
                IncomingMessage {
                    Layout.fillWidth: true
                    entry: row.modelData
                    labels: popup.labels
                    authorIndex: list.model.findIndex(
                        other => other.author.name === row.modelData.author.name)
                }
                RowLayout {
                    Layout.fillWidth: true
                    visible: !!row.modelData.decision?.taskUrl
                        || (!popup.readOnly && row.modelData.decision?.status !== "task")
                    DeskButton {
                        objectName: "inbox-check-" + row.index
                        visible: !row.modelData.decision
                        enabled: !popup.blocked
                        selected: popup.selection.includes(row.modelData.messageRef)
                        text: popup.labels.inboxSelect
                        symbol: selected ? "check" : "plus"
                        flatStyle: true
                        onClicked: popup.toggle(row.modelData.messageRef)
                    }
                    DeskButton {
                        visible: !!row.modelData.decision?.taskUrl
                        symbol: "external"
                        text: "#" + (row.modelData.decision?.taskId || "")
                        flatStyle: true
                        onClicked: popup.reader.openWebLink(row.modelData.decision.taskUrl)
                    }
                    DeskButton {
                        objectName: "inbox-reset-" + row.index
                        visible: !popup.readOnly && row.modelData.decision?.status === "skipped"
                        text: popup.labels.inboxReset
                        enabled: !popup.blocked
                        Layout.minimumWidth: 0
                        onClicked: popup.ask("reset", row.modelData)
                    }
                }
            }
        }
        Caption {
            visible: !!popup.card && popup.readOnly
            text: popup.labels.inboxReadonly
            color: Skin.colors.muted
        }
        Search {
            id: note
            Layout.fillWidth: true
            visible: !popup.readOnly && !!popup.selection.length
            enabled: !popup.blocked
            clearLabel: popup.labels.clear
            searchIcon: false
            maximumLength: 2000
            placeholderText: popup.labels.inboxNote
        }
        RowLayout {
            visible: !popup.readOnly && !!popup.card
            Layout.fillWidth: true
            DeskButton {
                objectName: "inbox-dismiss"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                enabled: !popup.blocked && !!popup.selection.length
                text: popup.labels.inboxDismiss
                onClicked: popup.ask("dismiss")
            }
            DeskButton {
                objectName: "inbox-task"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                primary: true
                enabled: !popup.blocked && !!popup.selection.length
                text: popup.writer.running ? popup.labels.inboxWorking : popup.labels.inboxTask
                onClicked: popup.ask("task")
            }
        }
    }
}
