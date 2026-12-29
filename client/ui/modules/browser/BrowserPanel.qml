pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: pane
    objectName: "browserPanel"
    required property var host
    required property string page
    required property var memory
    readonly property var nav: host.nav
    readonly property var labels: nav.labels
    readonly property BrowserSession session: nav.desk.browserSession
    readonly property bool reloadable: nav.desk.localMode
    readonly property bool busy: session.busy
    readonly property var links: host.context.excerpts("browser")
    readonly property var selected: nav.desk.selected
    readonly property bool canPrepare: !!selected && !selected.archived && nav.desk.ready
    property bool preparing: false
    property string chosenLink: ""
    readonly property string link: links.some(row => row.title === chosenLink)
        ? chosenLink : links[0]?.title || ""

    color: nav.cover ? Skin.colors.base : Skin.colors.side

    function reloadPage() {
        session.clearFailure()
        session.refresh()
    }

    /**
     * Подпись показывает назначение и источник страницы. Сервер не раскрывает
     * полные адреса с параметрами, системные ключи или данные профиля браузера.
     */
    function title(tab) {
        const owner = tab.kind === "task" ? "#" + tab.key : tab.key === session.chatId
            ? labels.browserThisChat : labels.browserChat + " " + tab.key
        return owner + " · " + tab.origin
    }

    function prepare() {
        if (canPrepare && session.send("prepare", {url: address.text.trim()})) {
            preparing = false
            address.clear()
        }
    }

    onSelectedChanged: {
        preparing = false
        chosenLink = ""
        address.clear()
    }

    Connections {
        target: pane.session
        function onListedChanged() {
            pane.preparing = false
        }
    }

    PanelHeader {
        id: header
        host: pane.host
        reloadable: pane.reloadable
        busy: pane.busy
        onReloadPage: pane.reloadPage()
    }
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Skin.space.pageInset
        anchors.topMargin: header.height + Skin.space.headerGap
        anchors.bottomMargin: Skin.space.sm
        spacing: Skin.space.md

        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            contentWidth: width
            contentHeight: body.height
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: body
                width: scroll.width
                height: Math.max(implicitHeight, scroll.height)
                spacing: Skin.space.md
                StateMessage {
                    visible: !!pane.session.failure || (pane.reloadable && !pane.session.listed)
                    Layout.fillWidth: true
                    labels: pane.labels
                    failure: pane.session.failure
                    busy: !failure
                }
                Caption {
                    visible: !pane.reloadable
                    Layout.fillWidth: true
                    text: pane.labels.browserDemo
                    color: Skin.colors.muted
                    wrapMode: Text.Wrap
                }
                Caption {
                    visible: pane.session.listed && !pane.session.tab && !pane.preparing
                    Layout.fillWidth: true
                    text: pane.session.selectionLost ? pane.labels.browserChoose : pane.labels.browserEmpty
                    color: Skin.colors.muted
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    visible: pane.session.listed && (pane.canPrepare || tabs.items.length > 0)
                    Layout.fillWidth: true
                    Choice {
                        id: tabs
                        objectName: "browserTabs"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        visible: items.length > 0
                        enabled: !pane.session.writing
                        label: pane.labels.browserTabs
                        items: pane.session.tabs.map(tab => ({id: tab.tabId, label: pane.title(tab)}))
                        value: pane.session.selected
                        onPicked: id => pane.session.choose(id)
                    }
                    DeskButton {
                        objectName: "browserPrepare"
                        visible: pane.canPrepare
                        enabled: !pane.session.writing
                        symbol: pane.preparing ? "minus" : "plus"
                        selected: pane.preparing
                        primary: !pane.preparing && tabs.items.length === 0
                        description: pane.preparing ? pane.labels.cancel : pane.labels.browserPrepare
                        text: tabs.items.length ? "" : description
                        onClicked: {
                            address.text = pane.link
                            pane.preparing = !pane.preparing
                        }
                    }
                }
                Caption {
                    visible: pane.preparing
                    Layout.fillWidth: true
                    text: pane.labels.browserPrepare + " · " + (pane.selected?.title || pane.labels.unnamed)
                    wrapMode: Text.Wrap
                    maximumLineCount: 3
                }
                RowLayout {
                    visible: pane.preparing
                    Layout.fillWidth: true
                    Search {
                        id: address
                        objectName: "browserAddress"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        searchIcon: false
                        maximumLength: 8192
                        placeholderText: "https://"
                        clearLabel: pane.labels.clear
                        onAccepted: pane.prepare()
                    }
                    DeskButton {
                        objectName: "browserOpen"
                        symbol: "check"
                        primary: true
                        description: pane.labels.browserPrepare
                        enabled: !pane.busy && !!address.text.trim()
                        onClicked: pane.prepare()
                    }
                }
                Caption {
                    objectName: "browserOrigin"
                    visible: !!pane.session.tab?.paused && !!tabs.contentItem?.truncated
                    Layout.fillWidth: true
                    text: pane.session.tab ? pane.title(pane.session.tab) : ""
                    color: Skin.colors.soft
                    wrapMode: Text.WrapAnywhere
                    elide: Text.ElideNone
                }
                BrowserFrame {
                    visible: !!pane.session.tab
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    session: pane.session
                    labels: pane.labels
                }
                Item {
                    Layout.fillHeight: true
                    Layout.preferredHeight: 0
                }
                Separator {
                    visible: !!pane.link
                    Layout.fillWidth: true
                }
                Caption {
                    visible: !!pane.link
                    Layout.fillWidth: true
                    text: pane.labels.linksHint
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    visible: !!pane.link
                    Layout.fillWidth: true
                    spacing: Skin.space.tiny
                    Choice {
                        objectName: "browserLinks"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        label: pane.labels.linksHint
                        items: pane.links.map(row => ({id: row.title, label: row.title}))
                        value: pane.link
                        onPicked: id => pane.chosenLink = id
                    }
                    DeskButton {
                        flatStyle: true
                        symbol: "copy"
                        description: pane.labels.copy
                        onClicked: pane.host.reader.copy(pane.link)
                    }
                    DeskButton {
                        visible: pane.reloadable
                        flatStyle: true
                        symbol: "detach"
                        description: pane.labels.browserExternal
                        onClicked: {
                            if (!pane.host.reader.openWebLink(pane.link)) {
                                pane.host.events.problem("invalid", false)
                            }
                        }
                    }
                }
            }
        }
    }
}
