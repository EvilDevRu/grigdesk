pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

RowLayout {
    id: bar
    required property var db
    readonly property var tabs: db.tabs
    readonly property var labels: db.labels
    readonly property bool sql: db.engine(db.session?.engine)?.capabilities.browse === "tables"
    property int closing: -1

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    spacing: Skin.space.xs
    enabled: !tabs.locked

    // Закрытие вручную изменённого текста требует подтверждения. Предпросмотр
    // из дерева всегда можно получить заново, его закрываем сразу.
    function requestClose(index) {
        const tab = tabs.items[index]
        const data = index === tabs.current ? tabs.snapshot() : tab.page
        if (data.statement && data.statement !== data.preview) {
            closing = index
        } else {
            tabs.close(index)
        }
    }

    Flickable {
        id: list
        objectName: "db-tabs"
        visible: bar.closing < 0
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.preferredHeight: Skin.sizes.button
        clip: true
        contentWidth: Math.max(width, contents.implicitWidth)
        contentHeight: height
        boundsBehavior: Flickable.StopAtBounds
        flickableDirection: Flickable.HorizontalFlick
        readonly property int current: bar.tabs.current
        onCurrentChanged: Qt.callLater(ensureCurrent)
        onContentWidthChanged: Qt.callLater(ensureCurrent)
        onWidthChanged: Qt.callLater(ensureCurrent)
        onVisibleChanged: Qt.callLater(ensureCurrent)
        ScrollBar.horizontal: ScrollBar {
            policy: list.contentWidth > list.width ? ScrollBar.AsNeeded : ScrollBar.AlwaysOff
        }

        // Для маленькой полосы достаточно синхронного Repeater. Делегат
        // незавершённой вкладки не останется при открытии экрана решения.
        function ensureCurrent() {
            const item = buttons.itemAt(current)
            if (item) {
                contentX = Math.min(item.x, Math.max(contentX, item.x + item.width - width))
            }
        }

        Row {
            id: contents
            spacing: Skin.space.tiny
            Repeater {
                id: buttons
                model: bar.tabs.items
                delegate: Rectangle {
                    id: tab
                    required property int index
                    required property var modelData
                    readonly property bool active: index === bar.tabs.current
                    height: Skin.sizes.button
                    width: Math.min(list.width, Skin.sizes.dbTab, caption.implicitWidth + closeButton.width)
                    color: active ? Skin.colors.panel : "transparent"
                    radius: Skin.radius.sm
                    DeskButton {
                        id: caption
                        objectName: "db-tab-" + tab.index
                        width: Math.max(0, tab.width - closeButton.width)
                        text: tab.modelData.title
                        flatStyle: true
                        tabStyle: true
                        symbol: tab.modelData.table ? "tableGrid" : "code"
                        selected: tab.active
                        description: text + (tab.active ? " · " + bar.labels.dbResult : "")
                        onClicked: bar.tabs.select(tab.index)
                    }
                    DeskButton {
                        id: closeButton
                        objectName: "db-close-tab-" + tab.index
                        anchors.right: parent.right
                        flatStyle: true
                        symbol: "close"
                        iconSize: Skin.sizes.iconSmall
                        description: bar.labels.dbCloseTab + " · " + tab.modelData.title
                        onClicked: bar.requestClose(tab.index)
                    }
                }
            }
        }
    }
    DeskButton {
        objectName: "db-new-sql"
        visible: bar.closing < 0
        symbol: "plus"
        text: bar.width >= Skin.limits.dbToolbar && bar.sql ? bar.labels.dbSql : ""
        description: bar.sql ? bar.labels.dbNewSql : bar.labels.dbNewCommand
        ink: Skin.colors.accent
        onClicked: bar.tabs.openSql()
    }
    Caption {
        visible: bar.closing >= 0
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        color: Skin.colors.pending
        text: bar.labels.dbTabChanged + "  " + (bar.tabs.items[bar.closing]?.title || "")
        wrapMode: Text.Wrap
    }
    DeskButton {
        visible: bar.closing >= 0
        text: bar.labels.cancel
        onClicked: bar.closing = -1
    }
    DeskButton {
        objectName: "db-discard-tab"
        visible: bar.closing >= 0
        symbol: "close"
        ink: Skin.colors.warn
        description: bar.labels.dbCloseTab
        onClicked: {
            bar.tabs.close(bar.closing)
            bar.closing = -1
        }
    }
}
