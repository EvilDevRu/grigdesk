pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: alerts

    required property ChatRequests requests
    required property var labels
    required property var catalog
    required property bool showToasts
    required property real barHeight
    readonly property alias panel: popup
    readonly property var queue: requests.queue
    readonly property int edge: Skin.space.md
    readonly property real topInset: barHeight + edge
    readonly property int capacity: Math.max(1, Math.min(3, Math.floor((height - topInset - edge)
        / (Skin.sizes.button * 2 + Skin.sizes.noticeLine * 3 + Skin.space.lg * 4))))
    property var selected: null

    signal openChat(var row, string requestKey)

    function chat(item) {
        return {
            id: item.chatKey,
            title: item.chatTitle,
            taskId: item.taskId
        }
    }

    function title(item) {
        return catalog.chatLabel(chat(item), labels.unnamed)
    }

    /**
     * Открытие списка убирает всплывающие копии, но сохраняет запросы.
     * Переход к конкретной анкете не зависит от выделения в списке чатов.
     */
    function show(item) {
        selected = item || null

        if (selected) {
            queue.dismiss(selected.key)
        } else {
            queue.dismissAll()
        }

        if (!popup.visible) {
            popup.open()
            requests.refresh()
        }

        scroll.contentItem.contentY = 0
    }

    Connections {
        target: alerts.queue

        function onItemsChanged() {
            if (alerts.selected && !alerts.queue.items.some(row => row.key === alerts.selected.key)) {
                alerts.show()
            }
        }

        function onArrived() {
            if (popup.visible && !alerts.selected) {
                alerts.queue.dismissAll()
            }
        }
    }

    component RequestCard: NotificationCard {
        id: card

        required property var modelData
        readonly property bool question: modelData.kind === "question"
        readonly property bool ssh: modelData.kind === "ssh"
        readonly property string prefix: toast ? "toast-" : "notice-"
        objectName: prefix + modelData.pid
        title: alerts.title(modelData)
        subtitle: alerts.requests.subject(modelData, alerts.labels)
        message: ssh ? [modelData.destination, modelData.tab, modelData.details].join("\n")
            : [modelData.details || modelData.questions?.[0]?.question,
               modelData.directory, modelData.reason].filter(Boolean).join("\n")
        symbol: question ? "chat" : "shield"
        tone: question ? Skin.colors.accent : Skin.colors.pending
        busy: alerts.requests.sending === modelData.key
        closeLabel: alerts.labels.close
        onDismiss: alerts.queue.dismiss(modelData.key)
        onInspect: alerts.show(modelData)

        actions: [
            DeskButton {
                objectName: card.prefix + "inspect-" + card.modelData.pid
                flatStyle: true
                description: card.ssh ? alerts.labels.requestReviewCommand
                    : card.question ? alerts.labels.requestReply : alerts.labels.requestDetails
                text: !card.ssh && !card.question && card.width < Skin.limits.narrowBar ? "" : description
                ink: Skin.colors.accent
                symbol: card.ssh ? "terminal" : card.question ? "reply" : "info"
                Layout.minimumWidth: Skin.sizes.button
                Layout.maximumWidth: implicitWidth
                Layout.fillWidth: true
                onClicked: card.inspect()
            },
            Item {
                Layout.fillWidth: true
            },
            ChatRequestButtons {
                requests: alerts.requests
                labels: alerts.labels
                entry: card.modelData
                prefix: card.prefix
            }
        ]
    }

    Column {
        visible: alerts.showToasts
        anchors.top: parent.top
        anchors.right: parent.right
        anchors.topMargin: alerts.topInset
        anchors.rightMargin: alerts.edge
        width: Math.min(Skin.sizes.toastWidth, alerts.width - 2 * alerts.edge)
        spacing: Skin.space.md

        Repeater {
            model: alerts.queue.toasts.slice(0, alerts.capacity)
            delegate: RequestCard {
                width: parent.width
                toast: true
            }
        }
    }

    Popup {
        id: popup

        parent: Overlay.overlay
        modal: true
        focus: true
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        padding: Skin.space.lg
        scale: alerts.scale
        transformOrigin: Popup.TopLeft
        width: Math.min(Skin.sizes.notificationWidth, alerts.width - alerts.edge * 2)
        height: Math.min(alerts.height - alerts.topInset - alerts.edge,
            viewer.frame ? alerts.height : layout.implicitHeight + 2 * padding)
        x: (alerts.width - width - alerts.edge) * scale
        y: alerts.topInset * scale
        background: PopupSurface {}
        Overlay.modal: Rectangle {
            color: Skin.colors.menuShade
        }
        onOpened: closeButton.forceActiveFocus()
        onClosed: alerts.selected = null

        contentItem: ColumnLayout {
            id: layout
            objectName: "notificationsPanel"
            Keys.onEscapePressed: event => {
                event.accepted = !!viewer.frame
                if (viewer.frame) {
                    viewer.close()
                }
            }
            spacing: Skin.space.md
            RowLayout {
                spacing: Skin.space.xs
                DeskButton {
                    visible: !!alerts.selected
                    flatStyle: true
                    symbol: "back"
                    description: alerts.labels.panelBack
                    onClicked: alerts.show()
                }
                PanelTitle {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    compact: true
                    title: alerts.selected ? alerts.title(alerts.selected) : alerts.labels.notificationsTitle
                }
                DeskButton {
                    objectName: "requestChat"
                    visible: !!alerts.selected?.chatKey
                    symbol: "chat"
                    description: alerts.labels.requestOpenChat
                    flatStyle: true
                    onClicked: {
                        const row = alerts.chat(alerts.selected)
                        const key = alerts.selected.key

                        popup.close()
                        alerts.openChat(row, key)
                    }
                }
                DeskButton {
                    visible: !alerts.selected
                    enabled: !alerts.requests.loading && !alerts.requests.sending && alerts.requests.online
                    symbol: "refresh"
                    description: alerts.labels.reload
                    flatStyle: true
                    onClicked: alerts.requests.refresh()
                }
                DeskButton {
                    id: closeButton
                    objectName: "notificationsClose"
                    flatStyle: true
                    symbol: "close"
                    description: alerts.labels.close
                    onClicked: popup.close()
                }
            }

            StateMessage {
                objectName: "notificationsStatus"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.minimumHeight: Skin.sizes.row
                labels: alerts.labels
                visible: !alerts.queue.items.length || !!failure
                busy: alerts.requests.loading && !alerts.queue.items.length
                failure: alerts.requests.failure || (alerts.requests.active ? "" : "offline")
                emptyText: labels.requestsEmpty
            }
            ScrollView {
                id: scroll
                visible: !alerts.selected && alerts.queue.items.length > 0
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.preferredHeight: contents.implicitHeight
                Layout.minimumHeight: 0
                clip: true
                contentWidth: availableWidth
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff

                ColumnLayout {
                    id: contents
                    width: scroll.availableWidth
                    spacing: Skin.space.md

                    Repeater {
                        model: popup.visible && !alerts.selected ? alerts.queue.items : []
                        delegate: RequestCard {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            toast: false
                        }
                    }
                }
            }
            ChatRequestView {
                requests: alerts.requests
                labels: alerts.labels
                entry: alerts.selected
                imageViewer: viewer
            }
            ChatImageViewer {
                id: viewer
                Layout.fillWidth: true
                Layout.fillHeight: true
                labels: alerts.labels
            }
        }
    }
}
