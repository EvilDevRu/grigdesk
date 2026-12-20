pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "state" as State
import "components"
import "theme"
import "shell"
import "modules/settings"
import "modules/chats"

ApplicationWindow {
    id: app
    required property var catalogs
    required property string initialLanguage
    required property bool forceLanguage
    required property int port
    required property bool canSwitch
    required property var microphone
    required property var readers
    required property var sections

    readonly property bool localMode: port !== 0
    readonly property alias profile: userProfile
    readonly property alias catalog: directory
    readonly property alias prefs: userProfile.prefs
    readonly property alias widths: userProfile.widths
    readonly property alias selected: chatArea.selected
    readonly property alias ready: chatArea.ready
    readonly property alias chatId: chatArea.chatId
    readonly property bool switchingBlocked: jobs.busy

    readonly property string language: prefs.language
    readonly property var labels: catalogs[language]
    readonly property bool dialogOpen: preferences.visible || chatArea.editorDialog.visible
        || sectionMenu.visible
    readonly property var appearance: preferences.visible ? preferences.draft : prefs
    readonly property real zoom: Math.min(appearance.scale / 100, Math.max(1, contentItem.width / 320))
    readonly property bool windowBarVisible: mainChrome.integrated || !navigator.phone
        || ((!chatId || swiped) && navigator.inChat)
    readonly property int logicalWidth: Math.floor(contentItem.width / zoom)
    readonly property bool showRails: !navigator.phone && !focusMode
    readonly property bool showDock: !!navigator.tool && !navigator.detached && !focusMode
    readonly property int innerWidth: logicalWidth - (showRails ? leftRail.implicitWidth * 2 : 0)
    readonly property int dockWidth: Math.min(Math.max(280, innerWidth - 540),
        Math.max(280, widths["tool:" + navigator.tool] || 304))
    readonly property int workspaceWidth: innerWidth - (showDock && !navigator.cover ? dockWidth + 1 : 0)
    readonly property bool compact: workspaceWidth < 740
    readonly property bool rail: workspaceWidth > (showDock ? 1080 : 900)
        && appearance.rail && !collapsed && !focusMode
    readonly property int railWidth: rail ? 50 : 0
    readonly property int listWidth: Math.min(workspaceWidth - railWidth - 404,
        Math.max(268, widths.list || (showDock ? 290 : 320)))
    readonly property bool canFocus: !!chatId && navigator.inChat && !navigator.phone && !swiped
    property bool focusMode: false
    property bool swiped: false
    readonly property bool inWorkspace: !!navigator.tool || navigator.section !== "chats"
    property bool collapsed: false
    property string failure: ""

    width: 1360
    height: 860
    minimumWidth: 320
    minimumHeight: 340
    title: "GrigDesk Qt"
    color: Skin.base
    font.pixelSize: 13
    font.family: Skin.touch ? "Roboto" : "Noto Sans"
    visible: Skin.touch

    Profile {
        id: userProfile
    }
    State.Catalog {
        id: directory
        reader: app.readers.registry
    }
    State.WorkspaceContext {
        id: contextInfo
        catalog: directory
        project: chatArea.selected?.workdir?.projectId || ""
        repo: chatArea.selected?.workdir?.repoKey || ""
        writing: chatArea.writing
        excerpts: page => chatArea.excerpts(page)
    }
    State.Operations {
        id: jobs
    }
    State.AppEvents {
        id: bus
        onProblem: (reason, saved) => {
            const message = reason ? app.labels[reason] || app.labels.invalid : ""
            app.failure = (saved ? app.labels.saved + " " : "") + message
        }
        onSettings: section => app.settings(section)
        onRefreshNavigation: navigator.refresh(false)
        onProjectChats: {
            navigator.home()
            app.collapsed = false
            app.swiped = false
        }
        onCompose: {
            if (navigator.detached) {
                app.requestActivate()
            }
        }
    }

    Binding {
        target: Skin
        property: "theme"
        value: app.appearance.theme
    }
    Binding {
        target: Skin
        property: "tint"
        value: app.appearance.tint
    }
    Binding {
        target: Skin
        property: "density"
        value: app.appearance.density
    }
    Binding {
        target: Skin
        property: "zoom"
        value: app.zoom
    }
    function settings(section) {
        preferences.show(section || 'appearance')
    }

    function backToList() {
        swiped = false
        chatArea.backToList()
    }

    /**
     * Смена сервера отзывает все результаты предыдущего порта. Даже при совпадении
     * идентификаторов пользователь не увидит чужой черновик или прошлые модели.
     */
    function connectTo(number) {
        if (!canSwitch || number === port || switchingBlocked) {
            return
        }
        swiped = false
        failure = ""
        for (const reader of Object.values(readers)) {
            reader.usePort(number)
        }
        port = number
        navigator.refresh(true)
        bus.connectionChanged()
        directory.refresh(true)
    }

    // На компьютере сначала применяем сохранённое оформление. Тогда первое
    // появление окна не сопровождается сменой рамки и потерей фокуса.
    Component.onCompleted: {
        userProfile.restore(initialLanguage, forceLanguage)
        visible = true
        navigator.refresh(true)
        directory.refresh()
    }

    /**
     * Назад закрывает сначала передний слой. Выбранный чат и его лента
     * сохраняются при переходах в разделы или раскрытии инструмента.
     */
    function goBack() {
        if (focusMode) {
            focusMode = false
        } else if (navigator.tool) {
            navigator.closeTool()
        } else if (navigator.section !== "chats") {
            navigator.section = "chats"
        } else {
            backToList()
        }
    }

    onCompactChanged: {
        if (!compact) {
            swiped = false
        }
    }
    onCanFocusChanged: {
        if (!canFocus) {
            focusMode = false
        }
    }
    readonly property bool canGoBack: focusMode || inWorkspace || (compact && !!selected && !swiped)
    onClosing: function(event) {
        if (Qt.platform.os === "android" && (canGoBack || dialogOpen)) {
            event.accepted = false
            if (dialogOpen) {
                const front = [preferences, chatArea.editorDialog, sectionMenu].find(p => p.visible)
                front.close()
            } else {
                goBack()
            }
        }
    }
    Shortcut {
        sequences: ["Alt+Left", "Back"]
        enabled: app.canGoBack && !app.dialogOpen
        onActivated: app.goBack()
    }
    Shortcut {
        sequence: "Esc"
        enabled: (app.focusMode || app.inWorkspace) && !app.dialogOpen && !errorBar.visible
        onActivated: app.goBack()
    }
    Shortcut {
        sequence: "Ctrl+Shift+F"
        enabled: app.canFocus && !app.dialogOpen
        onActivated: app.focusMode = !app.focusMode
    }
    Instantiator {
        model: navigator.allRight
        delegate: Shortcut {
            required property var modelData
            sequence: modelData.shortcut
            enabled: !!modelData.shortcut && !app.dialogOpen
            onActivated: navigator.choose(modelData)
        }
    }
    Shortcut {
        sequence: "Ctrl+,"
        enabled: !app.dialogOpen
        onActivated: app.settings()
    }
    Shortcut {
        sequence: "Ctrl+N"
        enabled: !app.dialogOpen && !chatArea.writing
        onActivated: bus.compose(null)
    }
    Navigation {
        id: navigator
        desk: app
        unread: chatArea.unread
        sections: app.sections
    }

    SectionMenu {
        id: sectionMenu
        nav: navigator
        railWidth: leftRail.implicitWidth
    }

    Connections {
        target: navigator
        function onPhoneChanged() {
            if (sectionMenu.visible) {
                sectionMenu.close()
            }
        }
    }

    WindowChrome {
        id: mainChrome
        frame: app
        labels: app.labels
        systemFrame: app.appearance.systemFrame
        barHeight: mainBar.height
    }

    ColumnLayout {
        width: app.logicalWidth
        height: parent.height / app.zoom
        scale: app.zoom
        transformOrigin: Item.TopLeft
        spacing: 0

        WindowBar {
            id: mainBar
            objectName: "mainBar"
            frameInset: mainChrome.inset
            Layout.fillWidth: true
            visible: app.windowBarVisible
            nav: navigator
            events: bus
            unreadOnly: chatArea.unreadOnly
            operations: jobs
            unread: chatArea.unread
        }
        Rectangle {
            visible: app.windowBarVisible
            Layout.fillWidth: true
            implicitHeight: 1
            color: Skin.line
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 0

            SideRail {
                id: leftRail
                objectName: "leftRail"
                visible: app.showRails
                Layout.fillHeight: true
                rightSide: false
                label: app.labels.sections
                entries: navigator.left
                selected: sectionMenu.visible || navigator.current?.group === "tools"
                    ? "tools" : navigator.section
                onPick: function(entry, trigger) {
                    if (entry.id === "tools") {
                        sectionMenu.show("tools", trigger)
                    } else {
                        navigator.choose(entry)
                    }
                }
            }
            SectionHost {
                objectName: "sectionPanel"
                visible: navigator.section !== "chats" && !navigator.cover
                Layout.fillWidth: true
                Layout.fillHeight: true
                nav: navigator
                events: bus
                context: contextInfo
                dock: false
            }
            ChatPage {
                id: chatArea
                visible: navigator.inChat
                Layout.fillWidth: true
                Layout.fillHeight: true
                readers: app.readers
                port: app.port
                catalog: directory
                events: bus
                operations: jobs
                microphone: app.microphone
                profile: userProfile
                appearance: app.appearance
                labels: app.labels
                foreground: app.active && visible
                dialogOpen: app.dialogOpen
                focusMode: app.focusMode
                collapsed: app.collapsed
                swiped: app.swiped
                workspaceWidth: app.workspaceWidth
                listWidth: app.listWidth
                rail: app.rail
                railWidth: app.railWidth
                onShowThread: {
                    app.swiped = false
                    navigator.section = "chats"
                    if (navigator.cover) {
                        navigator.closeTool()
                    }
                }
            }
            Divider {
                objectName: "dockDivider"
                readonly property string key: "tool:" + navigator.tool
                visible: app.showDock && !navigator.cover
                Layout.fillHeight: true
                label: app.labels.dockResize
                rightSide: true
                startWidth: app.dockWidth
                onResizeTo: value => userProfile.resizePane(key,
                    Math.min(app.innerWidth - 540, Math.max(280, value)), false)
                onFinished: userProfile.resizePane(key, app.dockWidth, true)
                onRestore: userProfile.resizePane(key, 0, true)
            }
            Item {
                id: dockSlot
                visible: app.showDock
                Layout.preferredWidth: app.dockWidth
                Layout.fillWidth: navigator.cover
                Layout.fillHeight: true
            }
            SideRail {
                objectName: "rightRail"
                visible: app.showRails
                Layout.fillHeight: true
                rightSide: true
                entries: navigator.right
                selected: navigator.tool
                label: app.labels.dock
                onPick: entry => navigator.choose(entry)
            }
        }
        PhoneNavigation {
            objectName: "phoneNavigation"
            visible: navigator.phone && !InputMethod.visible
            Layout.fillWidth: true
            nav: navigator
            menu: sectionMenu
        }
    }

    Window {
        id: separate
        objectName: "toolWindow"
        title: (navigator.activeTool?.title || "") + " · GrigDesk"
        visible: navigator.detached && app.visible && !app.focusMode
        width: 420
        height: 660
        minimumWidth: 320
        minimumHeight: 320
        color: Skin.side
        // Панель возвращается в рабочую область до закрытия отдельного окна.
        // Отказ в закрытии скрытого окна помешал бы Qt завершить всё приложение.
        onClosing: navigator.detached = false
        WindowChrome {
            id: toolChrome
            frame: separate
            labels: app.labels
            systemFrame: app.appearance.systemFrame
            barHeight: Skin.heading
            closeLabel: app.labels.attachDock
        }
        Item {
            id: outside
            scale: app.zoom
            transformOrigin: Item.TopLeft
            width: parent.width / scale
            height: parent.height / scale
        }
    }
    SectionHost {
        objectName: "toolPanel"
        frameInset: navigator.detached ? toolChrome.inset : 0
        parent: navigator.detached ? outside : dockSlot
        anchors.fill: parent
        nav: navigator
        events: bus
        context: contextInfo
        dock: true
    }

    DragHandler {
        target: null
        enabled: navigator.phone && navigator.inChat && !!app.chatId && !app.dialogOpen
            && !InputMethod.visible
        acceptedDevices: PointerDevice.TouchScreen | PointerDevice.TouchPad
        xAxis.enabled: true
        yAxis.enabled: false
        dragThreshold: 24
        onActiveChanged: {
            if (active || !enabled) {
                return
            }
            const dx = centroid.scenePosition.x - centroid.scenePressPosition.x
            const dy = centroid.scenePosition.y - centroid.scenePressPosition.y
            const limit = Math.max(64, app.width * 0.19)
            if (Math.abs(dy) < Math.abs(dx) * 0.55
                    && centroid.scenePressPosition.y < app.height - 185 * app.zoom) {
                if (dx > limit) {
                    app.swiped = true
                } else if (dx < -limit) {
                    app.swiped = false
                }
            }
        }
    }

    Preferences {
        id: preferences
        nav: navigator
        desk: app
    }
    Popup {
        id: errorBar
        parent: Overlay.overlay
        visible: !!app.failure
        width: Math.min(parent.width - 24, 560)
        x: (parent.width - width) / 2
        y: 58
        z: 50
        onClosed: app.failure = ""
        background: Rectangle {
            color: Skin.panel
            border.color: Skin.warn
            radius: 11
        }
        contentItem: RowLayout {
            Caption {
                Layout.fillWidth: true
                text: app.failure
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            DeskButton {
                description: app.labels.close
                symbol: "close"
                onClicked: app.failure = ""
            }
        }
    }
}
