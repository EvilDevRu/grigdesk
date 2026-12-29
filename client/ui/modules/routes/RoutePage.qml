pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: root
    objectName: "routesPage"
    required property var host
    required property string page
    required property var memory
    readonly property var labels: host.nav.labels
    readonly property var session: host.nav.desk.routes
    readonly property alias feed: dataFeed
    readonly property alias view: projection
    readonly property bool unavailable: !feed.book && !!feed.error
    readonly property bool split: width >= Skin.limits.pipelineSplit && !feed.task && !unavailable
    readonly property bool detail: unavailable || split || expanded || !!feed.task || !!screen
    readonly property bool back: !!screen || !!feed.task || !!feed.origin || feed.editing
        || (!split && expanded)
    readonly property string current: screen === "editor" && !feed.error ? "editor"
        : !feed.book || !!feed.error
        ? "empty" : screen || (view.row || feed.editing ? "route" : "empty")
    property bool expanded: !!memory.expanded
    property string screen: ""
    property bool creating: false
    property var launched: null
    property string success: ""
    readonly property string inputKey: JSON.stringify([feed.profile, feed.draft, creating ? "" : view.route])
    color: Skin.colors.base

    RouteModel {
        id: projection
        book: dataFeed.book
        environment: dataFeed.environment
        labels: root.labels
        lines: !!root.memory.lines
        returns: !!root.memory.returns
    }
    RouteFeed {
        id: dataFeed
        host: root.host
        memory: root.memory
        session: root.session
        view: projection
        onShow: value => root.screen = value
        onClarified: {
            if (root.screen !== "editor") {
                root.success = root.labels.routeNoDraft
                hide.restart()
            }
        }
        onPublished: {
            root.success = root.labels.routeSaved
            hide.restart()
        }
        onLaunched: (query, reply) => {
            if (reply.result === "launched" && !reply.warnings?.length) {
                root.session.pipeline(query, reply)
            } else {
                root.launched = {query, reply}
                root.screen = "result"
            }
        }
        onLoaded: {
            if (editing) {
                root.expanded = true
                root.screen = ""
            }
        }
    }

    // Кнопка назад сначала закрывает форму, затем возвращает
    // к опубликованным маршрутам или строго к исходной задаче доски.
    function goBack() {
        if (screen === "result") {
            session.pipeline(launched.query, launched.reply)
        } else if (screen === "editor" && feed.origin && !feed.draft && view.row) {
            feed.resumeTask()
        } else if (screen === "setup" && feed.direct) {
            session.leaveTask(feed.task)
        } else if (screen) {
            screen = ""
        } else if (feed.task) {
            session.leaveTask(feed.task)
        } else if (feed.draft) {
            feed.changeDraft("")
        } else if (feed.origin) {
            if (view.row) {
                feed.resumeTask()
            } else {
                session.leaveTask(feed.origin)
            }
        } else if (expanded && !split) {
            expanded = false
        } else {
            return false
        }
        return true
    }

    function choose(id) {
        feed.open(id)
        expanded = true
    }

    function project(id) {
        expanded = !!feed.task
        if (feed.origin) {
            feed.resumeTask(id, "")
        } else {
            feed.select(id, "", screen === "setup" && feed.direct)
        }
    }

    // Просмотр не создаёт чат. Обращаемся к агенту только когда
    // человек открыл редактор, сохраняя текст отдельно для каждого маршрута.
    function edit(isNew, text = "") {
        if (feed.busy || session.agent.running || !feed.book) {
            return
        }
        if (feed.task) {
            feed.enterCatalog()
        }
        creating = isNew
        if (text) {
            session.inputs.set(inputKey, text)
        }
        if (!feed.demo) {
            session.agent.open(feed.profile)
        }
        screen = "editor"
    }

    Component.onCompleted: feed.begin()
    Connections {
        target: root.host
        function onLeaving() {
            root.memory.expanded = root.expanded && !root.feed.task
            root.feed.close()
        }
    }
    Connections {
        target: root.host.events

        function onConnectionChanged() {
            if (root.feed.active) {
                root.expanded = false
                root.launched = null
                root.success = ""
                root.feed.resetConnection()
            }
        }
    }
    Timer {
        id: hide
        interval: 4500
        onTriggered: root.success = ""
    }
    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        RouteHeader {
            Layout.fillWidth: true
            panel: root
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            spacing: 0
            RouteShelf {
                Layout.fillHeight: true
                Layout.preferredWidth: root.split ? Skin.sizes.routesShelf : root.width
                visible: !root.detail || root.split
                panel: root
            }
            Separator {
                Layout.fillHeight: true
                visible: root.split
                vertical: true
            }
            ColumnLayout {
                visible: root.detail
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                Layout.minimumHeight: 0
                spacing: 0
                Notice {
                    Layout.fillWidth: true
                    Layout.margins: Skin.space.md
                    visible: !!message
                    message: root.feed.notice
                        || (root.feed.stale ? root.labels.routeRefreshHint : root.success)
                    tone: root.feed.notice || root.feed.stale ? Skin.colors.warn : Skin.colors.ok
                    closeLabel: root.labels.close
                    onDismiss: {
                        root.feed.notice = ""
                        root.success = ""
                        if (root.feed.stale) {
                            root.screen = ""
                            root.feed.reload()
                        }
                    }
                }
                Loader {
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    Layout.minimumHeight: 0
                    active: root.detail
                    sourceComponent: root.current === "route" ? route
                        : root.current === "editor" ? editor
                        : root.current === "setup" ? setup
                        : root.current === "review" ? review
                        : root.current === "info" || root.current === "stage" ? info : empty
                }
            }
        }
    }
    Component {
        id: route
        RouteDetail { panel: root }
    }
    Component {
        id: editor
        RouteEditor { panel: root }
    }
    Component {
        id: setup
        LaunchForm { panel: root }
    }
    Component {
        id: review
        DraftReview { panel: root }
    }
    Component {
        id: info
        RouteInfo { panel: root }
    }
    Component {
        id: empty
        RouteEmpty { panel: root }
    }
}
