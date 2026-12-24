pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Item {
    id: conversation
    required property Pages pages
    required property var desk
    readonly property alias field: composer
    readonly property alias media: player
    readonly property var labels: desk.labels
    readonly property var chat: desk.selected || ({})
    readonly property bool compact: desk.compact
    readonly property bool readingEarlier: !thread.follow || !!search.text
    readonly property int gutter: width < Skin.limits.conversation ? Skin.space.lg : Skin.space.gutter
    readonly property int measure: Math.max(0, Math.min(width - gutter * 2, desk.appearance.measure || width))
    property bool searching: false
    property var hits: []
    property int current: -1

    /**
     * Поиск ограничен сообщениями, которые уже загружены в текущем чате.
     * Переходы по совпадениям не вызывают дополнительных запросов.
     */
    function findMatches(keepCurrent = false) {
        const previous = current
        const needle = search.text.trim().toLowerCase()
        hits = needle ? pages.matches(needle, labels) : []
        if (keepCurrent) {
            current = Math.min(previous, hits.length - 1)
            return
        }
        current = -1
        if (hits.length) {
            moveHit(1)
        }
    }

    /**
     * Номер в подвале соответствует подсвеченной реплике.
     * Для длинного сообщения показывается его начало.
     */
    function moveHit(direction) {
        if (!hits.length) {
            return
        }
        thread.follow = false
        current = (current + direction + hits.length) % hits.length
        thread.positionViewAtIndex(hits[current].index, ListView.Beginning)
    }

    function toggleSearch() {
        searching = !searching
        if (searching) {
            search.forceActiveFocus()
        } else {
            search.clear()
        }
    }

    function scrollToLast() {
        thread.follow = true
        thread.forceLayout()
        thread.positionViewAtEnd()
    }

    /**
     * Сохраняем нижнюю границу при изменении ширины и появлении клавиатуры.
     * Ручная прокрутка к началу и поиск имеют приоритет до возврата в конец.
     */
    function keepLast() {
        if (thread.follow && !thread.moving && thread.count && !pages.loading && !search.text) {
            scrollToLast()
        }
    }

    Shortcut {
        sequences: Commands.find
        enabled: conversation.visible && !!conversation.desk.chatId && !conversation.desk.dialogOpen
            && (!conversation.desk.inEditor || conversation.desk.activeFocus)
        onActivated: conversation.toggleSearch()
    }
    Connections {
        target: conversation.desk
        function onChatIdChanged() {
            search.clear()
            conversation.searching = false
            thread.follow = true
        }
    }
    Connections {
        target: conversation.pages
        function onLoaded(continuation) {
            if (search.text.trim()) {
                conversation.findMatches(conversation.pages.refreshing)
            } else if (conversation.pages.refreshing) {
                Qt.callLater(conversation.keepLast)
            } else if (!continuation) {
                Qt.callLater(conversation.scrollToLast)
            }
        }
    }

    Column {
        visible: !conversation.desk.chatId
        anchors.centerIn: parent
        spacing: Skin.space.xl
        GrigDeskMark {
            anchors.horizontalCenter: parent.horizontalCenter
            width: 66
            height: width
        }
        Caption {
            anchors.horizontalCenter: parent.horizontalCenter
            text: conversation.labels.choose
            font.pixelSize: Skin.text.dialogTitle
            font.weight: Skin.text.strong
        }
        DeskButton {
            anchors.horizontalCenter: parent.horizontalCenter
            text: conversation.labels.newChat
            symbol: "plus"
            primary: true
            onClicked: conversation.desk.options("new")
        }
    }

    ColumnLayout {
        anchors.fill: parent
        visible: !!conversation.desk.chatId
        spacing: 0

        ThreadHeader {
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.headingRow
            Layout.leftMargin: conversation.compact ? Skin.space.compact : Skin.space.section
            Layout.rightMargin: conversation.compact ? Skin.space.compact : Skin.space.panel
            desk: conversation.desk
            chat: conversation.chat
            labels: conversation.labels
            pages: conversation.pages
            searching: conversation.searching
            onFind: conversation.toggleSearch()
        }
        Separator {
            Layout.fillWidth: true
        }
        RowLayout {
            visible: conversation.searching
            Layout.fillWidth: true
            Layout.margins: Skin.space.row
            spacing: Skin.space.xs
            Search {
                id: search
                objectName: "searchMessages"
                Layout.fillWidth: true
                clearLabel: conversation.labels.clear
                placeholderText: conversation.labels.find
                onTextChanged: conversation.findMatches()
                onAccepted: conversation.moveHit(1)
            }
            Caption {
                visible: !!search.text
                text: conversation.labels.found.replace("{current}", conversation.current + 1)
                    .replace("{total}", conversation.hits.length)
                color: Skin.colors.muted
            }
            Repeater {
                model: ["up", "down"]
                DeskButton {
                    required property int index
                    required property string modelData
                    symbol: modelData
                    flatStyle: true
                    description: index ? conversation.labels.next : conversation.labels.previous
                    enabled: !!conversation.hits.length
                    onClicked: conversation.moveHit(index ? 1 : -1)
                }
            }
        }
        RowLayout {
            visible: !!conversation.pages.failure || conversation.pages.loading
            Layout.fillWidth: true
            Layout.margins: Skin.space.lg
            StateMessage {
                Layout.fillWidth: true
                horizontalAlignment: Text.AlignLeft
                labels: conversation.labels
                failure: conversation.pages.failure
                busy: !failure && conversation.pages.loading
                emptyText: ""
            }
            DeskButton {
                text: conversation.labels.retry
                visible: !!conversation.pages.failure
                onClicked: conversation.pages.fetch(conversation.pages.failure !== "expired"
                    && conversation.pages.extending)
            }
        }
        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            ListView {
                id: thread
                objectName: "thread"
                property bool follow: true
                // Делегат шага предоставляет и геометрию, и признак matched.
                // При обновлении ленты он может исчезнуть до отложенной прокрутки.
                property var stepTarget: null

                /**
                 * Позиции шагов уже известны до того, как ListView пересчитает
                 * высоту раскрытой реплики. Ожидаем её, сохраняя один переход.
                 */
                function revealStep() {
                    if (!stepTarget || !stepTarget.matched || !search.text) {
                        stepTarget = null
                        return
                    }
                    const top = stepTarget.mapToItem(contentItem, 0, 0).y
                    if (top + stepTarget.height > originY + contentHeight) {
                        return
                    }

                    const end = originY + contentHeight - height
                    contentY = Math.max(originY - topMargin, Math.min(end, top - Skin.space.xxl))
                    stepTarget = null
                }

                onWidthChanged: Qt.callLater(conversation.keepLast)
                onHeightChanged: Qt.callLater(conversation.keepLast)
                onContentHeightChanged: {
                    Qt.callLater(conversation.keepLast)
                    if (stepTarget) {
                        Qt.callLater(revealStep)
                    }
                }
                onMovementStarted: follow = false
                onMovementEnded: follow = atYEnd
                anchors.fill: parent
                anchors.leftMargin: (conversation.width - conversation.measure) / 2
                anchors.rightMargin: anchors.leftMargin
                spacing: Skin.space.thread
                topMargin: Skin.space.xl + Skin.space.micro
                footer: Item { height: 18 }
                model: conversation.pages
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {
                    onPressedChanged: thread.follow = !pressed && thread.atYEnd
                }
                header: Item {
                    width: thread.width
                    height: conversation.pages.cursor ? 50 : 0
                    DeskButton {
                        objectName: "older"
                        anchors.horizontalCenter: parent.horizontalCenter
                        text: conversation.labels.older
                        visible: !!conversation.pages.cursor
                        enabled: !conversation.pages.loading
                        onClicked: {
                            thread.follow = false
                            conversation.pages.fetch(true)
                        }
                    }
                }
                delegate: MessageRow {
                    width: thread.width
                    desk: conversation.desk
                    pages: conversation.pages
                    hit: conversation.hits[conversation.current]?.index === index
                    stepHit: hit ? conversation.hits[conversation.current].step : -1
                    onReveal: target => {
                        thread.stepTarget = target
                        Qt.callLater(thread.revealStep)
                    }
                    onInteracted: thread.follow = false
                    onReply: source => composer.quote(source)
                }
            }
            StateMessage {
                visible: !thread.count && !conversation.pages.loading && !conversation.pages.failure
                anchors.centerIn: parent
                labels: conversation.labels
                emptyText: conversation.labels.noMessages
            }
            DeskButton {
                anchors.bottom: parent.bottom
                anchors.bottomMargin: Skin.space.row
                anchors.right: parent.right
                anchors.rightMargin: Math.max(Skin.space.lg, (conversation.width - conversation.measure) / 2)
                visible: thread.contentHeight + thread.originY
                    - thread.contentY - thread.height > 55
                symbol: "down"
                description: conversation.labels.latest
                onClicked: conversation.scrollToLast()
            }
        }
        RowLayout {
            visible: conversation.desk.session.running && (!!conversation.desk.session.activity
                || !!conversation.desk.browserSession.chatTab)
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.xxl
            Layout.rightMargin: Skin.space.xxl
            Layout.bottomMargin: Skin.space.sm
            ProviderIcon {
                provider: conversation.desk.session.runningProvider
                size: Skin.sizes.avatarGroup
            }
            Caption {
                Layout.fillWidth: true
                color: Skin.colors.soft
                text: conversation.desk.session.activity || conversation.labels.browser
                maximumLineCount: 2
                wrapMode: Text.Wrap
            }
            DeskButton {
                objectName: "watchBrowser"
                visible: !!conversation.desk.browserSession.chatTab
                    && !conversation.desk.browserSession.watching
                symbol: "browser"
                text: conversation.labels.browserWatch
                onClicked: conversation.desk.events.viewBrowser()
            }
        }
        ChatMedia {
            id: player
            Layout.fillWidth: true
            Layout.maximumWidth: conversation.measure
            Layout.alignment: Qt.AlignHCenter
            Layout.bottomMargin: Skin.space.sm
            maxVideoHeight: conversation.height * 0.34
            reader: conversation.desk.readers.chatMedia
            port: conversation.visible && conversation.desk.connected ? conversation.desk.port : 0
            chatId: conversation.desk.chatId
            labels: conversation.labels
            multimedia: conversation.desk.multimedia
        }
        Composer {
            id: composer
            Layout.fillWidth: true
            objectName: "composer"
            Layout.maximumWidth: conversation.measure
            Layout.alignment: Qt.AlignHCenter
            Layout.bottomMargin: conversation.width < Skin.limits.conversation
                ? Skin.space.row : Skin.space.section
            Layout.topMargin: Skin.space.xs
            Layout.maximumHeight: conversation.height * 0.45
            visible: !conversation.chat.archived
            desk: conversation.desk
            labels: conversation.labels
        }
        DeskButton {
            objectName: "restore"
            Layout.alignment: Qt.AlignHCenter
            Layout.margins: Skin.space.xl
            visible: !!conversation.chat.archived
            text: conversation.labels.restore
            symbol: "archive"
            enabled: !conversation.desk.session.busy
            onClicked: conversation.desk.session.perform("archive", {value:false})
        }
    }
}
