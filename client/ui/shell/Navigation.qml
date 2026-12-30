import QtQuick
import "../services"
import "../theme"

QtObject {
    id: nav
    required property var desk
    required property int unread
    required property var sections
    readonly property var labels: desk.labels
    readonly property var core: sections.filter(item => !item.plugin)
    readonly property var icons: ({
        chats: "chat",
        editor: "code",
        projects: "folder",
        "security-audit": "shield",
        "performance-audit": "gauge",
        "s2-emulator": "inspect",
        studio3d: "cube"
    })
    property string section: "chats"
    property string restore: ""
    property string tool: ""
    property bool expanded: false
    property bool detached: false
    property bool loading: false
    property string error: ""
    property var plugins: []
    readonly property var tools: group("tools")
    readonly property var allRight: group("dock").concat(core.filter(item => item.dock)
        .map(item => entry({id: item.id, system: true, group: "dock"})))
    readonly property var allLeft: core.filter(item => !item.dock)
        .map(item => entry({
            id: item.id,
            system: true,
            group: ["pipeline", "routes"].includes(item.id) ? "flow" : "main"
        }))
        .concat(group("rail"), tools.length ? [entry({id:"tools", system:true, group:"grid"})] : [])
    readonly property var left: arrange("left", desk.appearance, false)
    readonly property var right: arrange("right", desk.appearance, false)
    readonly property var current: allLeft.concat(tools).find(item => item.id === section)
    readonly property var activeTool: allRight.find(item => item.id === tool)
    readonly property bool phone: desk.logicalWidth < Skin.limits.phone
    property bool terminalFits: false
    readonly property bool bottomTool: tool === "terminal"
    readonly property bool canSplit: bottomTool
        ? !phone && terminalFits
        : desk.logicalWidth >= Skin.limits.dock
    readonly property bool cover: !!tool && !detached && !desk.focusMode
        && (!canSplit || expanded)
    readonly property bool inChat: section === "chats" && !cover

    /**
     * Предпочтения содержат только идентификаторы. Подписи и доступность
     * всегда приходят из актуального каталога, закреплённая кнопка остаётся внизу.
     */
    function arrange(side, settings, includeHidden) {
        const entries = side === "left" ? allLeft : allRight
        const order = settings[side + "Order"]
        const hidden = settings[side + "Hidden"]
        const rank = item => order.includes(item.id) ? order.indexOf(item.id)
            : order.length + entries.indexOf(item)
        return entries.filter(item => includeHidden || item.id === "chats" || !hidden.includes(item.id))
            .sort((a, b) => Number(a.pinned) - Number(b.pinned) || rank(a) - rank(b))
    }

    /**
     * Все способы выбора используют один каталог. Серверные подписи остаются
     * обычным текстом, а значки выбираются только из локального набора.
     */
    function entry(card) {
        const id = card.id
        const local = (card.system || !desk.localMode) && typeof labels[id] === "string"
        const icon = core.some(item => item.id === id) || Commands.tools.includes(id)
            || ["inbox", "tools", "video", "telegram", "github", "showcase"].includes(id)
        return {
            id: id,
            group: card.group,
            pinned: card.group === "dock" && id === "terminal",
            title: (local && labels[id]) || card.label || id,
            symbol: typeof icons[id] === "string" ? icons[id] : (icon ? id : "spark"),
            shortcut: Commands.tool(id),
            about: card.about || "",
            version: card.version || ""
        }
    }

    // Счётчик читают сами кнопки. При открытии и выгрузке раздела он
    // может измениться, не пересоздавая список меню и текущую страницу.
    function count(id) {
        return id === "chats" ? unread : id === "ssh" ? desk.ssh?.sessions.length || 0
            : id === "pipeline" ? desk.taskRuns?.counts?.running || 0 : 0
    }

    function group(name) {
        return plugins.filter(item => item.group === name).map(item => entry(item))
    }

    /**
     * При смене машины сразу убираем прошлые карточки. Терминал доступен даже
     * во время получения реестра, его положение уточняется после сортировки.
     */
    function refresh(reset) {
        if (reset) {
            home()
            plugins = [{id:"terminal", group:"dock", system:true}]
        }
        loading = true
        desk.readers.navigation.fetch({module: "navigation", kind: "list"})
    }

    property Connections listener: Connections {
        target: nav.desk.readers.navigation
        function onReceived(page) {
            nav.loading = false
            nav.error = page.error || ""
            if (!nav.error) {
                nav.plugins = Array.from(page.rows)
                // Только начальное чтение меню может вернуть раздел прошлого
                // запуска. Уже выбранный человеком раздел всегда имеет приоритет.
                if (nav.restore && nav.section === "chats"
                        && nav.left.concat(nav.tools).some(item => item.id === nav.restore)) {
                    nav.section = nav.restore
                }
                nav.restore = ""
                if (!nav.activeTool) {
                    nav.closeTool()
                }
                if (!nav.current) {
                    nav.section = "chats"
                }
            }
        }
    }

    function closeTool() {
        detached = false
        expanded = false
        tool = ""
    }

    function home() {
        closeTool()
        section = "chats"
    }

    /**
     * Повторный выбор закрывает панель инструмента. На маленьком экране переход
     * в основной раздел освобождает всю ширину, а на большом сохраняет соседний инструмент.
     */
    function choose(item) {
        desk.focusMode = false
        if (item.group === "dock") {
            if (tool === item.id) {
                closeTool()
            } else {
                if (bottomTool || item.id === "terminal") {
                    expanded = false
                }
                tool = item.id
            }
        } else {
            if (cover) {
                closeTool()
            }
            section = item.id
        }
        InputMethod.hide()
    }
}
