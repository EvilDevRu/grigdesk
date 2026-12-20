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
    property string confirming: ""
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
        function onTargetChanged() {
            pane.confirming = ""
            pane.preparing = false
        }
    }

    ColumnLayout {
        anchors.centerIn: parent
        width: Math.min(1400, parent.width - 24)
        height: parent.height - 12
        spacing: Skin.space.md
        PanelHeader {
            host: pane.host
            inset: (pane.width - parent.width) / 2
            reloadable: pane.reloadable
            busy: pane.busy
            onReloadPage: pane.reloadPage()
        }
        Separator {
            Layout.fillWidth: true
        }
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
                    visible: !!pane.session.failure || (pane.reloadable && !pane.session.target)
                    Layout.fillWidth: true
                    labels: pane.labels
                    failure: pane.session.failure
                    busy: !failure
                }
                RowLayout {
                    visible: pane.reloadable && !!pane.session.target
                    Layout.fillWidth: true
                    Glyph {
                        name: "server"
                        ink: pane.session.server ? Skin.colors.ok : Skin.colors.muted
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: pane.session.server ? pane.labels.browserEnabled
                            : pane.session.target === "grigdesk"
                                ? pane.labels.browserDesktop : pane.labels.browserOff
                        font.weight: Skin.text.strong
                        wrapMode: Text.Wrap
                    }
                    DeskButton {
                        objectName: "browserEnable"
                        enabled: !pane.busy
                        text: pane.confirming ? pane.labels.cancel
                            : pane.session.server ? pane.labels.browserDisable : pane.labels.browserEnable
                        onClicked: pane.confirming = pane.confirming ? "" : pane.session.target
                    }
                }
                Caption {
                    visible: !!pane.confirming || !pane.reloadable
                        || (!!pane.session.target && !pane.session.server)
                    Layout.fillWidth: true
                    text: !pane.reloadable ? pane.labels.browserDemo
                        : pane.session.server ? pane.labels.browserDisableHint
                        : pane.labels.browserEnableHint
                    color: pane.confirming ? Skin.colors.pending : Skin.colors.muted
                    wrapMode: Text.Wrap
                }
                DeskButton {
                    objectName: "browserConfirm"
                    visible: !!pane.confirming
                    enabled: !pane.busy && pane.confirming === pane.session.target
                    primary: true
                    text: pane.session.server ? pane.labels.browserStopAll : pane.labels.browserStart
                    onClicked: {
                        pane.confirming = ""
                        pane.session.send("mode")
                    }
                }
                RowLayout {
                    visible: pane.session.server && !pane.confirming
                    Layout.fillWidth: true
                    Choice {
                        id: tabs
                        objectName: "browserTabs"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        enabled: !pane.session.writing && items.length > 0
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
                        description: pane.labels.browserPrepare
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
                    visible: pane.session.server && !pane.session.tab && !pane.preparing && !pane.confirming
                    Layout.fillWidth: true
                    text: pane.session.selectionLost ? pane.labels.browserChoose : pane.labels.browserEmpty
                    color: Skin.colors.muted
                    wrapMode: Text.Wrap
                }
                Caption {
                    objectName: "browserOrigin"
                    visible: !!pane.session.tab?.paused && !pane.confirming && !!tabs.contentItem?.truncated
                    Layout.fillWidth: true
                    text: pane.session.tab ? pane.title(pane.session.tab) : ""
                    color: Skin.colors.soft
                    wrapMode: Text.WrapAnywhere
                    elide: Text.ElideNone
                }
                BrowserFrame {
                    visible: !pane.confirming && !!pane.session.tab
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
