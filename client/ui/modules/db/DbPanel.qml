pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: dbPanel
    required property var host
    required property var memory
    required property string page
    readonly property var db: host.nav.desk.database
    readonly property var labels: db.labels
    readonly property var projects: host.context.catalog.projects
    readonly property var active: db.session
    readonly property var engine: active ? db.engine(active.engine) : null
    readonly property bool inSession: ["work", "grant", "review", "disconnect"].includes(screen)
    readonly property var titles: ({
        list: labels.db,
        connect: labels.dbConnectTitle,
        edit: profile.id ? labels.dbEdit : labels.dbNew,
        ssh: labels.dbSshTitle,
        stopSSH: labels.dbStopSsh,
        drivers: labels.dbDrivers,
        grant: labels.dbAccess,
        review: !db.request ? labels.dbDecision : db.request.phase === "execute"
            ? labels.dbReviewRun : labels.dbReviewShare,
        remove: labels.dbDelete,
        disconnect: labels.dbDisconnect,
        work: db.mode === "schema" ? labels.dbSchema : labels.db
    })
    property string screen: "list"
    property var detail: null
    property string pendingReview: ""
    property string previous: ""
    property var profile: ({})
    property var tunnels: []
    property var connections: []
    property var targets: []
    property string tunnel: ""
    property string opening: ""
    property string saving: ""
    property bool entered: false
    property string search: memory.search || ""
    property var collapsed: memory.collapsed || []
    property string filter: ""
    property var pins: memory.pins || ({})

    objectName: "databasePanel"
    color: host.dock && !host.nav.cover ? Skin.colors.side : Skin.colors.base

    onScreenChanged: {
        if (screen !== "review") {
            detail = null
            db.requestId = ""
        }
    }

    function scrollToTop() {
        area.contentY = 0
    }

    function go(next) {
        db.error = ""
        db.message = ""
        screen = next
    }

    /**
     * Кнопка в шапке и системный возврат проходят по одному маршруту.
     * Пароли хранятся только в видимом редакторе и теряются при его выгрузке.
     */
    function navigateBack() {
        if (screen === "list") {
            return (body.item as DbCatalog)?.back() === true
        }
        if (db.busy) {
            return true
        }
        if (typeof body.item?.back === "function" && body.item.back()) {
            return true
        }
        if (screen === "grant" || screen === "disconnect" || screen === "review") {
            db.requestId = ""
            go(active ? "work" : "list")
        } else if (screen === "remove") {
            go("edit")
        } else if (screen === "drivers") {
            go(previous || "list")
        } else if (screen === "ssh" || screen === "stopSSH") {
            go("connect")
        } else {
            go("list")
        }
        return true
    }

    // Восстановление панели не отправляет SQL повторно. Для нового соединения
    // схема загружается только после появления ID в серверном снимке.
    function selectSession(id) {
        if (db.queryId && db.owner !== id) {
            db.error = "dbWaitQuery"
            return
        }
        const same = db.selected === id
        if (!same) {
            db.clearRows()
            db.selected = id
        }
        db.lost = false
        go("work")
        if (!same || (db.mode === "schema" && !db.objects.length && !db.result)) {
            showSchema()
        }
    }

    // Возврат из таблицы использует полученный список и сохраняет фильтр.
    // При входе читаем схему заново, если движок её поддерживает.
    function showSchema(reload = true) {
        if (!active || db.busy || db.queryId) {
            return
        }
        db.error = ""
        db.message = ""
        db.tabs.select(-1)
        db.mode = "schema"
        db.cancelled = false
        db.table = ""
        db.result = null
        if (!reload && db.objects.length) {
            return
        }
        db.objects = []
        filter = ""
        db.loadSchema()
    }

    /**
     * Черновик содержит только описание подключения. Секреты и выбор живого
     * туннеля не записываются ни в память панели, ни в сохранённый профиль.
     */
    function edit(entry) {
        const first = db.engines.find(item => !item.restart)
        profile = entry ? Object.assign({}, entry) : {
            id: "",
            label: "",
            projectId: host.context.project || projects[0]?.id || "",
            engine: first?.id || "",
            role: "read",
            via: "direct",
            host: "",
            port: first?.capabilities.defaultPort || "",
            user: "",
            database: "",
            prod: false
        }
        go("edit")
    }

    // Новый вход не наследует выбранный туннель. Для SSH получаем заново
    // действующие сессии и сохранённые подключения нужного проекта.
    function connectProfile(entry) {
        profile = entry
        tunnels = []
        connections = []
        tunnel = ""
        go("connect")
        if (entry.via === "ssh") {
            db.send("ssh")
        }
    }

    // Состояние установки живёт на сервере и при новом открытии может
    // содержать незаконченный просмотр. Повторно готовить пакет не нужно.
    function drivers() {
        previous = screen
        go("drivers")
        if (!db.installing && !db.demo) {
            db.send("currentJob")
        }
    }

    // При каждом новом допуске загружаем свежие чаты и их активные ходы.
    // Для уже разрешённой сессии доступен только просмотр и отзыв.
    function grant() {
        targets = []
        go("grant")
        if (active && !active.agentAllowed && active.readOnlyActive && active.role === "read") {
            db.send("targets", {id: active.id})
        }
    }

    /**
     * Решение всегда относится к конкретному pid. Новый вопрос не заменяет
     * карточку под курсором, даже если получатель и запрос остались прежними.
     */
    function review(item) {
        if (!item || (screen === "review" && db.request)) {
            return
        }
        if (db.busy) {
            pendingReview = item.pid
            return
        }
        db.requestId = item.pid
        db.send("inspect", {
            id: item.pid,
            sessionId: item.sessionId,
            chatKey: item.chatKey,
            phase: item.phase
        })
    }

    // Клик по индикатору в закрытой панели может совпасть с загрузкой
    // каталога. Ждём свободной очереди, сохраняя именно выбранный вопрос.
    function openPending() {
        if (entered && pendingReview && !db.busy) {
            const item = db.waiting.find(row => row.pid === pendingReview)
            pendingReview = ""
            review(item)
        }
    }

    // Явное обновление меняет только открытый экран. Запуск SQL, выдача
    // прав и решение по запросу никогда не повторяются по кнопке обновления.
    function refresh() {
        db.refresh()
        if (screen === "grant") {
            grant()
        } else if (screen === "work") {
            db.loadSchema()
        } else if (screen === "connect") {
            connectProfile(profile)
        } else if (screen === "list") {
            db.send("list")
        } else if (screen === "drivers") {
            db.send("currentJob")
        }
    }

    /**
     * Обновляем страницу по квитанции записи. Редактор после сохранения
     * переходит ко входу только с новым снимком выбранного профиля.
     */
    function receipt(kind, data) {
        if (kind === "save") {
            saving = data.id
            db.send("list")
        } else if (kind === "list" && saving) {
            const saved = db.profiles.find(row => row.id === saving)
            saving = ""
            if (saved) {
                connectProfile(saved)
            }
        } else if (kind === "open") {
            // Параллельное чтение сессий могло опередить квитанцию входа.
            if (db.sessions.some(row => row.id === data.id)) {
                selectSession(data.id)
            } else {
                opening = data.id
            }
        } else if (kind === "remove") {
            go("list")
            db.send("list")
        } else if (kind === "close") {
            db.selected = ""
            db.clearRows()
            go("list")
        } else if (kind === "ssh") {
            tunnels = (data.tunnels || []).filter(t => t.projectId === profile.projectId)
            connections = (data.connections || []).filter(t => t.projectId === profile.projectId)
            if (!tunnels.some(t => t.id === tunnel)) {
                tunnel = tunnels.length === 1 ? tunnels[0].id : ""
            }
        } else if (kind === "openSSH" || kind === "closeSSH") {
            tunnel = data.id || ""
            go("connect")
            db.send("ssh")
        } else if (kind === "targets") {
            targets = data.targets || []
        } else if (kind === "inspect") {
            if (db.request && db.request.pid === data.detail?.pid) {
                detail = data.detail
                go("review")
            } else {
                db.error = "dbExpired"
            }
        } else if (["grant", "scope", "revoke", "answer"].includes(kind)) {
            db.requestId = ""
            go(active ? "work" : "list")
        }
    }

    Component.onCompleted: {
        entered = true
        db.refresh()
        if (!db.busy) {
            db.send("list")
        }
        if (db.queryId || (memory.session && active && active.id === memory.session)) {
            screen = "work"
        }
    }

    Connections {
        target: dbPanel.host
        // Память оболочки не сохраняет строки предпросмотра, выбранные
        // столбцы и пароли даже при повторном входе в ту же сессию.
        function onLeaving() {
            dbPanel.entered = false
            dbPanel.detail = null
            dbPanel.db.requestId = ""
            dbPanel.memory.search = dbPanel.search
            dbPanel.memory.collapsed = dbPanel.collapsed
            dbPanel.memory.pins = dbPanel.pins
            dbPanel.memory.session = dbPanel.inSession ? dbPanel.db.selected : ""
        }
    }
    Connections {
        target: dbPanel.db
        enabled: dbPanel.entered
        function onCompleted(kind, result) {
            dbPanel.receipt(kind, result)
        }
        function onRequestIdChanged() {
            dbPanel.detail = null
        }
        function onBusyChanged() {
            if (!dbPanel.db.busy && dbPanel.pendingReview) {
                Qt.callLater(dbPanel.openPending)
            }
        }
        function onSessionsChanged() {
            if (dbPanel.opening && dbPanel.db.sessions.some(row => row.id === dbPanel.opening)) {
                const id = dbPanel.opening
                dbPanel.opening = ""
                dbPanel.selectSession(id)
            }
        }
        // При потере авторизации сбрасываем и временные данные формы.
        // Потеря одной БД не закрывает редактор другой сессии.
        function onDisconnected() {
            if (!dbPanel.db.loaded) {
                dbPanel.opening = ""
                dbPanel.saving = ""
                dbPanel.targets = []
                dbPanel.tunnels = []
                dbPanel.connections = []
            }
            if (!dbPanel.db.loaded || dbPanel.inSession) {
                dbPanel.go("list")
                if (!dbPanel.db.loaded) {
                    dbPanel.profile = {}
                }
            }
        }
        // Индикатор окна ведёт прежде всего к ожидающему решения вопросу.
        // В остальное время открываем выполняемую работу.
        function onReveal() {
            if (dbPanel.db.waiting.length) {
                dbPanel.review(dbPanel.db.waiting[0])
            } else if (dbPanel.db.installing) {
                dbPanel.go("drivers")
            } else if (dbPanel.active) {
                dbPanel.go("work")
            }
        }
    }

    PanelHeader {
        id: header
        host: dbPanel.host
        title: dbPanel.titles[dbPanel.screen] || dbPanel.labels.db
        hasBack: dbPanel.screen !== "list"
        reloadable: ["list", "connect", "grant"].includes(dbPanel.screen)
            || (dbPanel.screen === "work" && (body.item as DbWorkspace)?.canReload === true)
        busy: dbPanel.db.busy || !!dbPanel.db.queryId
        onBack: dbPanel.navigateBack()
        onReloadPage: dbPanel.refresh()
    }
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Skin.space.pageInset
        anchors.topMargin: header.height + Skin.space.headerGap
        anchors.bottomMargin: Skin.space.sm
        spacing: Skin.space.row

        Notice {
            objectName: "db-notice"
            Layout.fillWidth: true
            visible: !!message
            message: dbPanel.db.message || dbPanel.labels[dbPanel.db.error || dbPanel.db.watchError]
                || dbPanel.labels[dbPanel.db.editNotice] || (dbPanel.db.lost ? dbPanel.labels.dbLost : "")
            closeLabel: dbPanel.labels.close
            onDismiss: {
                dbPanel.db.error = ""
                dbPanel.db.message = ""
                dbPanel.db.watchError = ""
                dbPanel.db.editNotice = ""
                dbPanel.db.lost = false
            }
        }
        DeskButton {
            objectName: "db-pending"
            Layout.fillWidth: true
            visible: dbPanel.db.waiting.length > 0 && (dbPanel.screen !== "review" || !dbPanel.db.request)
            symbol: "shield"
            selected: true
            enabled: !dbPanel.db.busy
            text: dbPanel.labels.dbDecision + " (" + dbPanel.db.waiting.length + ")"
            onClicked: dbPanel.review(dbPanel.db.waiting[0])
        }
        Flickable {
            id: area
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
            Layout.maximumWidth: ["list", "work", "review"].includes(dbPanel.screen) ? Infinity : 620
            Layout.alignment: Qt.AlignHCenter
            clip: true
            contentWidth: width
            contentHeight: Math.max(height, body.item?.panelMinHeight || 0)
            boundsBehavior: Flickable.StopAtBounds
            flickableDirection: Flickable.VerticalFlick
            interactive: contentHeight > height
            ScrollBar.vertical: ScrollBar {
                policy: area.interactive ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
            }
            Loader {
                id: body
                enabled: !dbPanel.db.busy
                width: area.width - (area.interactive ? Skin.space.lg : 0)
                height: area.contentHeight
                onLoaded: area.contentY = 0
                sourceComponent: {
                    switch (dbPanel.screen) {
                    case "list": return catalog
                    case "edit":
                    case "connect": return form
                    case "drivers": return driversPage
                    case "ssh": return ssh
                    case "grant": return access
                    case "review": return decision
                    case "work": return workspace
                    default: return confirmation
                    }
                }
            }
        }
        DbFooter {
            pane: dbPanel
            Layout.fillWidth: true
            visible: dbPanel.screen === "work" && !!dbPanel.active
        }
    }
    Component {
        id: catalog
        DbCatalog { pane: dbPanel }
    }
    Component {
        id: form
        DbConnect { pane: dbPanel }
    }
    Component {
        id: ssh
        DbSsh { pane: dbPanel }
    }
    Component {
        id: driversPage
        DbDrivers { pane: dbPanel }
    }
    Component {
        id: workspace
        DbWorkspace { pane: dbPanel }
    }
    Component {
        id: access
        DbAccess { pane: dbPanel }
    }
    Component {
        id: decision
        DbReview { pane: dbPanel }
    }
    Component {
        id: confirmation
        DbConfirm { pane: dbPanel }
    }
}
