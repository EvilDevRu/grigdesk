pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../theme"

Rectangle {
    id: strip
    objectName: "taskTimers"
    required property var timers
    required property var labels
    required property real room

    readonly property var task: timers.task
    readonly property bool paused: !!timers.paused
    readonly property bool partial: timers.incomplete
    readonly property int count: timers.rows.length
    readonly property bool present: !!task || partial || count > 0
    readonly property string reference: task ? task.key || "#" + task.id : ""
    readonly property string hint: task ? [task.name, reference, task.title].join(" · ")
        : partial ? labels.boardCheckTimers + " · " + labels.boardTimerPartial
        : quantity(count) + " · " + labels.boardAllSources
    readonly property string progress: paused ? labels.boardStarting : labels.boardPausing
    readonly property color ink: partial ? Skin.colors.pending : paused ? Skin.colors.soft : Skin.colors.ok
    readonly property bool highlighted: !!timers.board?.view.timersOnly && !task
    property double now: Date.now()

    // У правого края всегда оставляем квадратную кнопку действия. Размеры
    // текста берём до обрезки, чтобы смена раскладки не влияла на их расчёт.
    readonly property int actionWidth: Skin.sizes.button + Skin.sizes.border
    readonly property bool controls: !!task && room >= actionWidth + Skin.sizes.button
    readonly property int iconSpan: Skin.sizes.iconSmall + Skin.space.sm
    readonly property int edges: 2 * Skin.space.md
    readonly property int timeWidth: Math.ceil(duration.implicitWidth) + edges + actionWidth
    readonly property int taskWidth: iconSpan
        + Math.min(Skin.sizes.timerReference, Math.ceil(key.implicitWidth))
        + (paused ? edges + actionWidth : Skin.space.sm + timeWidth)
    readonly property int countWidth: iconSpan + Math.ceil(counter.implicitWidth)
    readonly property int badgeWidth: Math.max(countWidth, iconSpan + Math.ceil(reserve.advanceWidth))
    readonly property bool full: controls && room >= taskWidth
    readonly property bool timeOnly: controls && !paused && !full && room >= timeWidth
    readonly property bool showCount: present && !task && room >= countWidth + 2 * Skin.space.xs

    visible: width > 0
    width: !present || room < Skin.sizes.button ? 0
        : showCount ? Math.max(Skin.sizes.button, Math.min(room, badgeWidth + edges))
        : full ? taskWidth : timeOnly ? timeWidth
        : controls ? actionWidth + Skin.sizes.button : Skin.sizes.button
    implicitHeight: Skin.sizes.button
    radius: Skin.radius.button
    color: highlighted ? Qt.alpha(ink, 0.13) : Skin.colors.panel
    border.color: highlighted ? Qt.alpha(ink, 0.48) : Skin.colors.line

    // В подсказке и доступном имени читается полная фраза. Учитываем
    // окончания после 11–14 и составных чисел вроде 21.
    function quantity(n) {
        const last = n % 10
        const teens = n % 100 >= 11 && n % 100 <= 14
        const pattern = teens || last === 0 || last > 4 ? labels.boardTimersMany
            : last === 1 ? labels.boardTimersOne : labels.boardTimersFew
        return pattern.replace("{count}", n)
    }

    // У нескольких таймеров резервируем место до трёх разрядов. В тесном
    // окне показываем число, пока хватает места на само значение.
    TextMetrics {
        id: reserve
        font: counter.font
        text: "888"
    }
    Timer {
        interval: 1000
        repeat: true
        triggeredOnStart: true
        running: strip.visible && strip.timers.active && !strip.timers.board?.visible
            && !!strip.task && !strip.paused
        onTriggered: strip.now = Date.now()
    }

    RowLayout {
        anchors.fill: parent
        spacing: 0

        DeskButton {
            objectName: "timer-open"
            Layout.fillWidth: true
            Layout.minimumWidth: Skin.sizes.button
            flatStyle: true
            leftPadding: strip.showCount ? Math.min(Skin.space.md, (strip.width - strip.countWidth) / 2)
                : Skin.space.md
            rightPadding: leftPadding
            implicitWidth: Math.max(implicitHeight, contentItem.implicitWidth + leftPadding + rightPadding)
            description: strip.timers.pending ? strip.progress + " · " + strip.hint : strip.hint
            onClicked: strip.timers.openRequested(strip.task)

            contentItem: RowLayout {
                spacing: Skin.space.sm
                Glyph {
                    visible: !strip.timeOnly
                    name: strip.partial ? "info" : strip.paused ? "pause" : "clock"
                    size: Skin.sizes.iconSmall
                    ink: strip.ink
                }
                Caption {
                    id: key
                    visible: strip.full
                    Layout.minimumWidth: 0
                    Layout.fillWidth: true
                    font.pixelSize: Skin.text.caption
                    text: strip.reference
                    horizontalAlignment: Text.AlignHCenter
                }
                TimerValue {
                    id: duration
                    objectName: "timer-elapsed"
                    visible: !strip.paused && (strip.full || strip.timeOnly)
                    task: strip.task
                    now: strip.timers.board?.visible ? strip.timers.board.now : strip.now
                }
                Caption {
                    id: counter
                    objectName: "timer-count"
                    visible: strip.showCount
                    Layout.fillWidth: true
                    horizontalAlignment: Text.AlignHCenter
                    font.features: ({ "tnum": 1 })
                    text: strip.partial ? strip.labels.boardCheckTimers : String(strip.count)
                    color: strip.ink
                }
            }
        }
        Separator {
            visible: action.visible
            vertical: true
        }
        DeskButton {
            id: action
            objectName: "timer-toggle"
            visible: strip.controls
            enabled: strip.timers.writable
            refreshing: strip.timers.refreshing
            flatStyle: true
            ink: strip.paused ? Skin.colors.ok : Skin.colors.pending
            symbol: strip.timers.pending ? "more" : strip.paused ? "play" : "pause"
            description: (strip.timers.pending ? strip.progress
                : strip.paused ? strip.labels.boardResume : strip.labels.boardPause)
                + " · " + strip.hint
            onClicked: strip.timers.toggle()
        }
    }
}
