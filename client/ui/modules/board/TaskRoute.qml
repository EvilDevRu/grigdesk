pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: hint
    required property var pane
    readonly property var labels: pane.labels
    readonly property var session: pane.board.host.nav.desk.routes
    readonly property var reader: pane.feed.readers.routeOptions
    readonly property var entry: pane.detail
    readonly property bool available: !!entry && !pane.readonlyMode && !pane.failure
        && pane.driver.id !== "own" && !!pane.driver.source
    readonly property bool supported: available && !!session && !pane.done
        && /^[1-9][0-9]{0,18}$/.test(entry.id)
    readonly property var address: supported ? {
        id: entry.id,
        source: pane.driver.source,
        driver: pane.driver.id,
        generation: pane.driver.generation,
        title: entry.title,
        description: entry.description || "",
        groupId: entry.groupId || ""
    } : null
    readonly property bool listed: !!address && !!pane.board.view.runFor(pane.task)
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
    visible: available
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
        if (supported && !listed) {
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
            if (hint.supported && !hint.listed && hint.requested === hint.key
                    && reply.options?.task === hint.entry.id
                    && reply.options.source === hint.address.source) {
                hint.options = reply.options
            }
        }
    }

    GridLayout {
        Layout.fillWidth: true
        columnSpacing: Skin.space.sm
        rowSpacing: Skin.space.sm
        columns: !launch.visible || discussButton.implicitWidth + launch.implicitWidth + columnSpacing <= width
            ? 2 : 1

        DeskButton {
            id: discussButton
            objectName: "board-discuss"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            enabled: hint.pane.writable && !hint.pane.board.host.context.writing
            symbol: "chat"
            text: hint.labels.boardDiscuss
            onClicked: hint.discuss()
        }
        DeskButton {
            id: launch
            objectName: "task-route-preview"
            visible: hint.canLaunch
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            enabled: hint.pane.writable && !hint.session?.running
            primary: true
            symbol: hint.started || hint.route ? "pipeline" : "routes"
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
    Caption {
        objectName: "task-route-title"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: hint.canLaunch && !hint.started
        text: !hint.route ? hint.labels.routeNoCatalog
            : [hint.project?.title || hint.options?.profile,
                hint.options?.routeOptions?.[hint.route]?.title || hint.route].filter(Boolean).join(" · ")
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        maximumLineCount: 2
        wrapMode: Text.Wrap
    }
}
