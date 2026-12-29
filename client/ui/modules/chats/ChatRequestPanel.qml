pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

// Карточка над полем сообщения показывает один запрос текущего разговора.
// Очередь, версия решения и черновик анкеты общие с колокольчиком.
Rectangle {
    id: panel

    required property ChatRequests requests
    required property string chatId
    required property var labels
    required property bool conversationVisible
    readonly property var entries: chatId ? requests.queue.items.filter(row => row.chatKey === chatId) : []
    readonly property int index: entries.findIndex(row => row.key === current?.key)
    readonly property bool multiple: entries.length > 1
    readonly property bool question: current?.kind === "question"
    readonly property bool ssh: current?.kind === "ssh"
    readonly property bool shortPosition: ssh && multiple && width < Skin.limits.form
    readonly property int bottomInset: ssh && width < Skin.limits.form ? Skin.space.xs : Skin.space.lg
    readonly property color tone: question ? Skin.colors.accent : Skin.colors.pending
    readonly property bool presenting: visible && conversationVisible
    property ChatImageViewer imageViewer
    property var current: null
    property bool folded: false
    property bool canEnlarge: false
    property bool enlarged: false

    visible: !!current
    implicitHeight: header.implicitHeight + 2 * Skin.space.xs
        + (folded ? 0 : body.implicitHeight + bottomInset)
    color: Skin.colors.panel
    radius: Skin.radius.notice
    border.color: Qt.alpha(tone, 0.45)

    /**
     * Переход из оповещений открывает именно выбранный запрос. Сверка
     * соседних карточек не пересоздаёт поля и не сбрасывает фокус.
     */
    function show(key) {
        const next = entries.find(row => row.key === key) || entries[0] || null

        if (next?.key !== current?.key) {
            current = next
        }

        folded = false
    }

    /**
     * Открытая переписка уже показывает запросы этого чата. Убираем их
     * всплывающие копии, сохраняя оповещения остальных разговоров.
     */
    function dismissToasts() {
        if (presenting && chatId) {
            for (const row of requests.queue.toasts) {
                if (row.chatKey === chatId) {
                    requests.queue.dismiss(row.key)
                }
            }
        }
    }

    onEntriesChanged: {
        if (!entries.some(row => row.key === current?.key)) {
            show("")
        }
    }
    onCurrentChanged: enlarged = false
    onPresentingChanged: dismissToasts()
    onChatIdChanged: dismissToasts()
    Connections {
        target: panel.requests.queue
        function onArrived() {
            panel.dismissToasts()
        }
    }

    RowLayout {
        id: header
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Skin.space.xs
        spacing: Skin.space.xs

        DeskButton {
            readonly property string title: panel.current
                ? panel.requests.subject(panel.current, panel.labels) : ""

            Layout.fillWidth: true
            Layout.minimumWidth: 0
            flatStyle: true
            alignLeft: true
            symbol: panel.shortPosition ? "" : panel.question ? "chat" : "shield"
            font.pixelSize: panel.ssh && panel.width >= Skin.limits.narrowBar
                ? Skin.text.label : Skin.text.body
            ink: panel.tone
            labelWeight: Skin.text.strong
            text: {
                if (panel.ssh && panel.multiple && panel.width < Skin.limits.conversation) {
                    return panel.labels.ssh
                }
                if (panel.ssh && enlarge.visible && panel.width < Skin.limits.narrowBar) {
                    return panel.labels.requestSshShort
                }

                return panel.multiple && panel.width < Skin.limits.form && panel.current?.source
                    ? panel.current.source : title
            }
            description: title
            onClicked: panel.folded = !panel.folded
        }
        DeskButton {
            objectName: "previousRequest"
            visible: panel.multiple
            flatStyle: true
            symbol: "left"
            description: panel.labels.previous
            enabled: panel.index > 0
            onClicked: panel.show(panel.entries[panel.index - 1].key)
        }
        Caption {
            objectName: "requestPosition"
            visible: panel.multiple
            readonly property string position: panel.labels.requestPosition
                .replace("{current}", panel.index + 1).replace("{total}", panel.entries.length)
            text: panel.shortPosition ? (panel.index + 1) + " / " + panel.entries.length : position
            Accessible.name: position
            font.pixelSize: Skin.text.caption
            color: Skin.colors.soft
        }
        DeskButton {
            objectName: "nextRequest"
            visible: panel.multiple
            flatStyle: true
            symbol: "right"
            description: panel.labels.next
            enabled: panel.index < panel.entries.length - 1
            onClicked: panel.show(panel.entries[panel.index + 1].key)
        }
        DeskButton {
            id: enlarge
            objectName: "enlargeRequest"
            visible: panel.ssh && panel.canEnlarge && !panel.folded
            flatStyle: true
            symbol: panel.enlarged ? "restore" : "expand"
            description: panel.enlarged ? panel.labels.requestRestore : panel.labels.requestEnlarge
            onClicked: panel.enlarged = !panel.enlarged
        }
        DeskButton {
            objectName: "foldRequest"
            flatStyle: true
            symbol: panel.folded ? "up" : "down"
            description: panel.folded ? panel.labels.requestExpand : panel.labels.requestCollapse
            onClicked: panel.folded = !panel.folded
        }
    }

    ColumnLayout {
        id: body
        visible: !panel.folded
        anchors.top: header.bottom
        anchors.topMargin: Skin.space.xs
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        anchors.bottomMargin: panel.folded ? 0 : panel.bottomInset

        ChatRequestView {
            requests: panel.requests
            entry: panel.current
            imageViewer: panel.imageViewer
            labels: panel.labels
            prefix: "inline-"
        }
    }
}
