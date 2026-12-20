pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: conversation
    required property Pages pages
    required property var desk
    readonly property var labels: desk.labels
    readonly property var chat: desk.selected || ({})
    readonly property bool compact: desk.compact
    readonly property int gutter: width < 525 ? 12 : 32
    readonly property int measure: Math.max(0, Math.min(width - gutter * 2, desk.appearance.measure || width))
    property bool searching: false
    property var hits: []
    property int current: -1

    /**
     * Поиск ограничен сообщениями, которые уже загружены в текущем чате.
     * Переходы по совпадениям не вызывают дополнительных запросов.
     */
    function findMatches() {
        const needle = search.text.trim().toLowerCase()
        const found = []
        if (needle) {
            for (let i = 0; i < pages.count; ++i) {
                if (pages.get(i).text.toLowerCase().includes(needle)) {
                    found.push(i)
                }
            }
        }
        hits = found
        current = -1
        if (found.length) {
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
        thread.positionViewAtIndex(hits[current], ListView.Beginning)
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
        sequences: [StandardKey.Find]
        enabled: conversation.visible && !!conversation.desk.chatId && !conversation.desk.dialogOpen
        onActivated: conversation.toggleSearch()
    }
    Connections {
        target: conversation.desk
        function onChatIdChanged() {
            search.clear()
            conversation.searching = false
        }
    }
    Connections {
        target: conversation.pages
        function onLoaded(continuation) {
            if (search.text.trim()) {
                conversation.findMatches()
            } else if (!continuation) {
                Qt.callLater(conversation.scrollToLast)
            }
        }
    }

    Column {
        visible: !conversation.desk.chatId
        anchors.centerIn: parent
        spacing: 16
        Image {
            anchors.horizontalCenter: parent.horizontalCenter
            source: "qrc:/icon.png"
            sourceSize: Qt.size(66, 66)
        }
        Caption {
            anchors.horizontalCenter: parent.horizontalCenter
            text: conversation.labels.choose
            font.pixelSize: 21
            font.weight: Font.DemiBold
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
            Layout.preferredHeight: Skin.heading - 1
            Layout.leftMargin: conversation.compact ? 7 : 24
            Layout.rightMargin: conversation.compact ? 7 : 14
            desk: conversation.desk
            chat: conversation.chat
            labels: conversation.labels
            pages: conversation.pages
            searching: conversation.searching
            onFind: conversation.toggleSearch()
        }
        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 1
            color: Skin.line
        }
        RowLayout {
            visible: conversation.searching
            Layout.fillWidth: true
            Layout.margins: 10
            spacing: 4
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
                color: Skin.muted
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
            Layout.margins: 12
            Caption {
                Layout.fillWidth: true
                color: conversation.pages.failure ? Skin.warn : Skin.muted
                text: conversation.labels[conversation.pages.failure || "loading"]
                wrapMode: Text.Wrap
                elide: Text.ElideNone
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
                onWidthChanged: Qt.callLater(conversation.keepLast)
                onHeightChanged: Qt.callLater(conversation.keepLast)
                onContentHeightChanged: Qt.callLater(conversation.keepLast)
                onMovementStarted: follow = false
                onMovementEnded: follow = atYEnd
                anchors.fill: parent
                anchors.leftMargin: (conversation.width - conversation.measure) / 2
                anchors.rightMargin: anchors.leftMargin
                spacing: 24 + Skin.step * 6
                topMargin: 18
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
                    hit: conversation.hits[conversation.current] === index
                }
            }
            Caption {
                visible: !thread.count && !conversation.pages.loading && !conversation.pages.failure
                anchors.centerIn: parent
                text: conversation.labels.noMessages
                color: Skin.muted
            }
            DeskButton {
                anchors.bottom: parent.bottom
                anchors.bottomMargin: 10
                anchors.right: parent.right
                anchors.rightMargin: Math.max(12, (conversation.width - conversation.measure) / 2)
                visible: thread.contentHeight + thread.originY
                    - thread.contentY - thread.height > 55
                symbol: "down"
                description: conversation.labels.latest
                onClicked: conversation.scrollToLast()
            }
        }
        RowLayout {
            visible: conversation.desk.session.running && !!conversation.desk.session.activity
            Layout.fillWidth: true
            Layout.leftMargin: 20
            Layout.rightMargin: 20
            Layout.bottomMargin: 6
            Glyph {
                name: "spark"
                ink: Skin.ok
            }
            Caption {
                Layout.fillWidth: true
                color: Skin.soft
                text: conversation.desk.session.activity
                maximumLineCount: 2
                wrapMode: Text.Wrap
            }
        }
        Composer {
            Layout.fillWidth: true
            objectName: "composer"
            Layout.maximumWidth: conversation.measure
            Layout.alignment: Qt.AlignHCenter
            Layout.bottomMargin: conversation.width < 525 ? 10 : 24
            Layout.topMargin: 4
            Layout.maximumHeight: conversation.height * 0.45
            visible: !conversation.chat.archived
            desk: conversation.desk
            labels: conversation.labels
        }
        DeskButton {
            objectName: "restore"
            Layout.alignment: Qt.AlignHCenter
            Layout.margins: 16
            visible: !!conversation.chat.archived
            text: conversation.labels.restore
            symbol: "archive"
            enabled: !conversation.desk.session.busy
            onClicked: conversation.desk.session.perform("archive", {value:false})
        }
    }
}
