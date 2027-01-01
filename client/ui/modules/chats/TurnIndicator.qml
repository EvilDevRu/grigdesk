pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../services"
import "../../theme"

/**
 * Под последней репликой видны текущее действие и таймер всего хода.
 * Хронология раскрывается тем же MessageProgress, что у итога.
 */
Column {
    id: indicator
    objectName: "turnIndicator"
    required property var desk
    required property Pages pages
    readonly property var labels: desk.labels
    readonly property var session: desk.session
    // Ход для показа выбирает ChatSession: свой опрос при наличии, иначе чужой запуск.
    readonly property var run: session.progress
    readonly property var turn: run?.turn || null
    readonly property double startedAt: turn?.startedAt || run?.startedAt || 0
    readonly property bool offline: !desk.connected
    readonly property string state: offline ? "offline" : run?.compact ? "compact"
        : run?.queued || run?.state === "queued" ? "queued" : "running"
    readonly property var current: state === "running" ? turn?.current || null : null
    readonly property string label: state === "offline" ? labels.chatTurnOffline
        : state === "compact" ? labels.chatTurnCompact
        : state === "queued" ? labels.chatTurnQueued
        : current ? pages.projection.action(current.name, current.detail, labels) : progressLabel()
    readonly property string path: current?.path || current?.detail || ""
    // Часы тикают только у видимой строки и останавливаются при потере связи:
    // таймер не должен считать выданную наугад работу.
    property double now: Date.now()
    property string frozen: ""
    property string built: ""
    readonly property string elapsed: offline ? frozen : ticking()
    readonly property string runId: run?.turn?.runId || run?.runId || ""
    readonly property string key: (runId || run?.turnId || "") + ":" + (turn?.steps ?? -1)
    // В поиске нужны исходные строки с их индексами. За пределами поиска
    // раскрытый ход показывает реплики на своих местах между вызовами.
    property bool searching: false
    readonly property string expandedRun: details.expanded && !searching ? turn?.runId || "" : ""
    readonly property var liveRows: pages.projection.liveRows
    // Счётчики хронологии нужны проверкам окна и описанию строки для доступности.
    readonly property int stepCount: live.progress.count
    readonly property int actionCount: live.actionCount
    topPadding: Skin.space.md

    signal interacted()
    signal reveal(Item target)

    /**
     * Сверка отправки ещё не означает приём. Готовность исполнителя относится
     * к конкретному ходу, а счётчик вывода может уточняться в обе стороны.
     */
    function progressLabel() {
        if (run?.pending) {
            return labels.chatTurnChecking
        }
        if (turn?.tokens > 0) {
            const count = Number(turn.tokens).toLocaleString(Qt.locale(desk.language), "f", 0)
            return labels.chatTurnOutput.replace("{count}", (turn.tokensIsEstimate ? "≈" : "") + count)
        }
        if (turn?.steps > 0) {
            return labels.chatWorking
        }
        const active = session.activeRun
        if (active?.ready && active.turnId === run?.turnId) {
            return labels.chatTurnReady
        }
        return labels.chatTurnAccepted
    }

    function ticking() {
        return startedAt ? Format.elapsed({running: true, started: startedAt / 1000}, now)
            .replace(/^00:/, "") : ""
    }

    /**
     * Уточнение приходит из истории независимо от счётчика шагов исполнителя.
     * Обновляем обе части через одну сводку, сохраняя раскрытые вызовы.
     */
    function rebuild() {
        const summary = pages.projection.live(steps, turn)
        live.actionCount = summary.actionCount
        live.failedAction = summary.failedAction
        live.dropped = summary.dropped
        built = key
    }

    onExpandedRunChanged: {
        live.pendingNote = ""
        pages.projection.expandLive(pages, expandedRun)
    }
    onLiveRowsChanged: rebuild()
    onKeyChanged: {
        if (key !== built) {
            rebuild()
        }
    }
    onOfflineChanged: {
        if (offline) {
            frozen = ticking()
        }
    }
    Component.onCompleted: rebuild()

    // Квитанция и запись в истории могут прийти в любом порядке.
    // К репликам с другого устройства и из предыдущего хода не переходим.
    Connections {
        target: indicator.session
        function onClarified(runId, messageId) {
            if (runId === indicator.expandedRun) {
                live.pendingNote = messageId
            }
        }
    }

    property Timer clock: Timer {
        interval: 1000
        repeat: true
        running: indicator.visible && !indicator.offline && !!indicator.startedAt
        onTriggered: indicator.now = Date.now()
    }

    // Суррогат строки ответа для MessageProgress: те же поля, что у модели истории.
    QtObject {
        id: live
        readonly property var desk: indicator.desk
        readonly property var pages: indicator.pages
        readonly property var prefs: desk.appearance
        readonly property int index: -1
        readonly property int stepHit: -1
        property string pendingNote: ""
        readonly property string runId: indicator.runId
        property ListModel progress: ListModel {
            id: steps
        }
        property int actionCount: 0
        property bool failedAction: false
        property int dropped: 0
        readonly property double startedAt: indicator.startedAt
        readonly property double sentAt: 0

        function interacted() {
            indicator.interacted()
        }

        function reveal(target) {
            pendingNote = ""
            details.prepareLayout()
            indicator.reveal(target)
        }
    }

    Component {
        id: watch
        DeskButton {
            objectName: "watchBrowser"
            visible: !!indicator.desk.browserSession.chatTab && !indicator.desk.browserSession.watching
            flatStyle: true
            symbol: "browser"
            text: indicator.labels.browserWatch
            font.pixelSize: Skin.text.caption
            implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatarSmall
            onClicked: indicator.desk.events.viewBrowser()
        }
    }

    MessageProgress {
        id: details
        width: parent.width
        live: true
        message: live
        current: indicator.label
        path: indicator.path
        clock: indicator.elapsed
        trailing: watch
    }
}
