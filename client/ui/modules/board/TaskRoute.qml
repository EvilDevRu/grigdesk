pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Column {
    id: hint
    required property var pane
    required property var run
    readonly property var labels: pane.labels
    readonly property var session: pane.board.host.nav.desk.routes
    readonly property var reader: pane.feed.readers.routeOptions
    readonly property var entry: pane.detail
    // У сохранённой карточки при обрыве связи остаётся прежняя раскладка.
    // Доступность чтения и запуска проверяется независимо от неё.
    readonly property bool external: pane.driver.id !== "own" && !!pane.driver.source
    readonly property bool available: !!entry && external && !pane.readonlyMode && !pane.failure
    // Завершение задачи в трекере запрещает новый запуск, но у конвейера
    // ещё может быть открытая попытка с тем же адресом.
    readonly property bool trackable: external && !!session && /^[1-9][0-9]{0,18}$/.test(pane.task.id)
    readonly property bool possible: trackable && !pane.done
    readonly property bool supported: available && possible
    readonly property bool pending: possible && (!entry || waiting)
    readonly property var address: supported ? {
        id: entry.id,
        source: pane.driver.source,
        driver: pane.driver.id,
        generation: pane.driver.generation,
        title: entry.title,
        description: entry.description || "",
        groupId: entry.groupId || ""
    } : null
    readonly property bool listed: !!address && !!run
    readonly property string key: JSON.stringify([address, listed])
    readonly property string route: session?.suggestion(address, options) || ""
    readonly property bool started: listed || !!options?.onConveyor || !!options?.running
    readonly property bool canLaunch: supported && (started
        || !!options && (!options.error || options.error === "no_catalog"))
    readonly property var catalog: pane.board.host.nav.desk.catalog
    readonly property var project: options?.profile ? catalog?.project(options.profile) : null
    property string requested: ""
    property var options: null
    property bool mounted: false
    property bool waiting: false
    visible: (external && (!!entry || pane.loading)) || !!run
    spacing: Skin.space.sm

    /**
     * Список проектов чата шире списка профилей с опубликованными маршрутами.
     * Учитываем рабочие папки и пропускаем выбор при расхождении каталогов.
     */
    function discussionProject() {
        const projects = (catalog?.projects || []).filter(row => !row.archivedAt && row.repos?.length)
        const preferred = options?.profile
        if (preferred && options.chatDefault) {
            return projects.find(row => row.id === preferred)?.id || ""
        }
        if (projects.length === 1 && (!preferred || projects[0].id === preferred)) {
            return projects[0].id
        }
        return ""
    }

    /**
     * Окно передаёт адрес задачи и выбор проекта. Текст из трекера не становится
     * сообщением пользователя, первое сообщение человек отправляет сам.
     */
    function discuss() {
        const host = pane.board.host
        if (!available || !pane.writable || host.context.writing) {
            return
        }
        host.events.compose({
            project: discussionProject(),
            title: (pane.driver.name + " · " + pane.task.ref + " " + entry.title).slice(0, 200),
            boardTask: {
                source: pane.driver.source,
                id: entry.id,
                generation: pane.driver.generation
            }
        })
    }

    // Читаем только подтверждённую карточку. Если пользователь сменил
    // источник или перешёл на соседнюю задачу, отменяем прежнюю подсказку.
    function refresh() {
        reader.reset()
        options = null
        requested = key
        waiting = supported && !listed
        if (waiting) {
            reader.fetch({module: "routes", kind: "options", task: address})
        }
    }

    Component.onCompleted: {
        mounted = true
        refresh()
    }
    onKeyChanged: {
        if (mounted) {
            refresh()
        }
    }
    Connections {
        target: hint.reader
        function onReceived(reply) {
            hint.waiting = false
            if (hint.supported && !hint.listed && hint.requested === hint.key
                    && reply.options?.task === hint.entry.id
                    && reply.options.source === hint.address.source) {
                hint.options = reply.options
            }
        }
    }

    // Заранее отводим место под все строки этапа. Короткий ответ,
    // длинный этап и отказ чтения не меняют высоту обзора.
    FontMetrics {
        id: lines
        font: stage.font
    }
    RowLayout {
        width: hint.width
        height: Math.max(Skin.sizes.button, Math.ceil(lines.height) * stage.maximumLineCount)
        visible: !!hint.run || hint.trackable
        spacing: Skin.space.md
        TaskLine {
            Layout.fillWidth: false
            Layout.preferredWidth: Math.min(hint.width * 0.39, Skin.sizes.taskDue)
            symbol: "pipeline"
            label: hint.labels.pipeline
        }
        Caption {
            id: stage
            objectName: "board-field-pipeline"
            visible: !!hint.run
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: 0
            text: hint.run?.detail || ""
            color: hint.run?.ink || Skin.colors.soft
            wrapMode: Text.Wrap
            maximumLineCount: 3
        }
        Caption {
            objectName: "task-route-title"
            visible: !hint.run
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: 0
            text: hint.pane.done ? "—" : hint.pending ? hint.labels.loading
                : !hint.available ? hint.labels.boardLocked
                : hint.started ? hint.labels.routeOnPipeline
                : !hint.canLaunch ? hint.labels.routeUnavailable
                : !hint.route ? hint.labels.routeNoCatalog
                : [hint.project?.title || hint.options?.profile,
                    hint.options?.routeOptions?.[hint.route]?.title || hint.route].filter(Boolean).join(" · ")
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
            maximumLineCount: stage.maximumLineCount
            wrapMode: Text.Wrap
        }
    }
    // Учитываем реальный шрифт подписи, в том числе после смены начертания.
    // Все четыре варианта делят одну колонку до и после чтения условий.
    TextMetrics {
        id: pipelineSize
        font: launch.labelFont
        text: hint.labels.routeToPipeline
    }
    TextMetrics {
        id: catalogSize
        font: launch.labelFont
        text: hint.labels.routeToCatalog
    }
    TextMetrics {
        id: launchSize
        font: launch.labelFont
        text: hint.labels.boardLaunch
    }
    TextMetrics {
        id: retrySize
        font: launch.labelFont
        text: hint.labels.retry
    }
    TextMetrics {
        id: chatSize
        font: discussButton.labelFont
        text: hint.labels.boardDiscuss
    }
    GridLayout {
        id: buttons
        visible: hint.external
        width: hint.width
        columnSpacing: Skin.space.sm
        rowSpacing: Skin.space.sm
        // В узкой боковой панели подписи без значков ещё помещаются рядом.
        // Раскладку выбираем до отрисовки кнопок, по всем вариантам действия.
        readonly property int titleWidth: Math.ceil(Math.max(pipelineSize.advanceWidth,
            catalogSize.advanceWidth, launchSize.advanceWidth, retrySize.advanceWidth))
        readonly property int captions: titleWidth + Math.ceil(chatSize.advanceWidth) + columnSpacing
        readonly property int iconSpan: launch.iconSize + Skin.space.sm
        readonly property bool compact: hint.possible && columns === 2
            && width < captions + 4 * Skin.space.lg + 2 * iconSpan
        readonly property int inset: compact ? Skin.space.md : Skin.space.lg
        readonly property int buttonWidth: titleWidth + 2 * inset + (compact ? 0 : iconSpan)
        columns: captions + 4 * Skin.space.md <= width ? 2 : 1

        DeskButton {
            id: discussButton
            objectName: "board-discuss"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            readonly property bool available: hint.available && !hint.pane.board.host.context.writing
            enabled: available && hint.pane.writable
            refreshing: available && hint.pane.refreshing
            leftPadding: buttons.inset
            symbol: buttons.compact ? "" : "chat"
            text: hint.labels.boardDiscuss
            onClicked: hint.discuss()
        }
        DeskButton {
            objectName: "task-route-retry"
            visible: hint.possible && !hint.canLaunch
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: buttons.buttonWidth
            enabled: hint.supported && !hint.pending
            leftPadding: buttons.inset
            symbol: buttons.compact ? "" : enabled ? "refresh" : "pipeline"
            text: enabled ? hint.labels.retry : hint.labels.boardLaunch
            onClicked: hint.refresh()
        }
        DeskButton {
            id: launch
            objectName: "task-route-preview"
            visible: hint.canLaunch
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: buttons.buttonWidth
            enabled: hint.pane.writable && !hint.session?.running
            refreshing: hint.pane.refreshing && !hint.session?.running
            primary: true
            leftPadding: buttons.inset
            symbol: buttons.compact ? "" : hint.started || hint.route ? "pipeline" : "routes"
            text: hint.started ? hint.labels.routeToPipeline
                : hint.route ? hint.labels.boardLaunch : hint.labels.routeToCatalog
            onClicked: {
                if (hint.started) {
                    hint.session.pipeline({task: hint.address, profile: ""}, {})
                } else {
                    hint.session.preview(hint.address, hint.options)
                }
            }
        }
    }
}
