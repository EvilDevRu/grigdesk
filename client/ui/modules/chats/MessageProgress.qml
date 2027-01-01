pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Column {
    id: activity
    required property var message
    // Во время хода вместо итоговой подписи показываем текущее действие
    // и таймер. Та же хронология раскрывается под строкой и после завершения.
    property bool live: false
    property string current: ""
    property string path: ""
    property string clock: ""
    property Component trailing: null
    readonly property var labels: message.desk.labels
    property bool suppressed: false
    // Раскрытие команд, диффов и картинок берётся из Pages: живая строка исчезает
    // при завершении хода, сохранённый ответ создаётся с тем же раскрытием.
    property var localDiffs: ({})
    readonly property var openDiffs: message.runId
        ? message.pages.diffRuns[message.runId] || ({}) : localDiffs
    readonly property bool expanded: live ? !!message.pages.openedRuns[message.runId]
        : message.opened || message.stepHit >= 0 && !suppressed
    readonly property int stepCount: message.progress?.count || 0
    readonly property bool hasHistory: !!stepCount || !!message.dropped
    readonly property int duration: message.startedAt && message.sentAt > message.startedAt
        ? Math.floor((message.sentAt - message.startedAt) / 1000) : 0
    readonly property string elapsed: Format.elapsed({
        running: false,
        elapsed: duration
    }).replace(/^00:/, "")
    readonly property string summary: [
        labels.chatProgress,
        message.actionCount ? actionLabel(message.actionCount) : "",
        live ? clock : duration ? elapsed : ""
    ].filter(Boolean).join("   ·   ")
    spacing: Skin.space.sm

    signal toggled(bool opened)
    signal resultRequested(string path)

    /**
     * Сначала учитываем новые строки внутри Loader. Одна лишь раскладка
     * внешней колонки оставила бы у раскрытых шагов прежнюю высоту.
     */
    function prepareLayout() {
        const column = details.item as Column

        column?.ensurePolished()
        activity.forceLayout()
    }

    /**
     * В русском счётчике важны и последние две цифры числа.
     * В английском единственное число применяется только к одному вызову.
     */
    function actionLabel(count) {
        const few = count % 10 >= 2 && count % 10 <= 4
        let label = count === 1 ? labels.chatActionOne : labels.chatActions
        if (message.desk.language === "ru" && (count % 100 < 11 || count % 100 > 14)) {
            label = count % 10 === 1 ? labels.chatActionOne : few ? labels.chatActionFew : label
        }
        return label.replace("{count}", count)
    }

    /**
     * Состояние строки действия различает выполнение, подтверждённый успех,
     * ошибку и неизвестный результат. Без подтверждения галочка не появляется.
     */
    function statusName(status) {
        if (status === "done") {
            return "check"
        }
        if (status === "failed") {
            return "alert"
        }
        if (status === "running") {
            return "loader"
        }
        return "minus"
    }

    function statusInk(status) {
        if (status === "done") {
            return Skin.colors.ok
        }
        if (status === "failed") {
            return Skin.colors.warn
        }
        if (status === "running") {
            return Skin.colors.accent
        }
        return Skin.colors.muted
    }

    function statusLabel(status) {
        if (status === "done") {
            return labels.chatToolDone
        }
        if (status === "failed") {
            return labels.chatToolFailed
        }
        if (status === "running") {
            return labels.chatToolRunning
        }
        return labels.chatToolUnknown
    }

    /**
     * Содержимое раскрывается только по нажатию на строку действия. Ключ вызова
     * сохраняет раскрытие при получении результата или позднего патча.
     */
    function toggleDiff(key) {
        if (!key) {
            return
        }

        const open = !openDiffs[key]

        activity.message.interacted()

        if (message.runId) {
            message.pages.rememberDiff(message.runId, key, open)
        } else {
            localDiffs = Object.assign({}, localDiffs, {[key]: open})
        }
    }

    Connections {
        target: activity.message
        function onRunIdChanged() {
            activity.localDiffs = ({})
        }

        function onStepHitChanged() {
            activity.suppressed = false
        }
    }

    /**
     * В живой строке раскрытие принадлежит запуску. При смене чата или старте
     * следующего хода его нельзя наследовать от прежнего содержимого подвала.
     */
    function flip(open) {
        activity.message.interacted()
        activity.suppressed = !open && activity.message.stepHit >= 0

        if (!activity.live) {
            activity.message.pages.setProperty(activity.message.index, "opened", open)
        }
        if (activity.message.pages?.rememberOpened) {
            activity.message.pages.rememberOpened(activity.message.runId || "", open)
        }
        activity.toggled(open)
    }

    DeskButton {
        id: toggle
        objectName: "progress-" + activity.message.index
        implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatarSmall
        implicitWidth: summaryRow.implicitWidth + leftPadding + rightPadding
        // У живой строки по краю текста ответа стоит сам значок.
        // Поле кнопки для наведения остаётся слева от него.
        x: activity.live ? -leftPadding : 0
        width: Math.min(implicitWidth, activity.width - x)
        leftPadding: Skin.space.xs
        verticalPadding: 0
        flatStyle: true
        hoverEnabled: activity.hasHistory
        description: activity.live ? activity.summary + (activity.path ? " · " + activity.path : "")
            : activity.summary
        Accessible.checkable: true
        Accessible.checked: activity.expanded
        onClicked: {
            if (activity.hasHistory) {
                activity.flip(!activity.expanded)
            }
        }
        contentItem: RowLayout {
            id: summaryRow
            spacing: Skin.space.md
            // Знак и подпись мерцают в одном ритме. Текст приглушаем слабее,
            // особенно на светлом фоне, чтобы действие оставалось читаемым.
            property real pulse: 0
            SequentialAnimation on pulse {
                running: activity.live && summaryRow.visible && activity.message.desk.connected
                    && Skin.motion.speed > 0
                loops: Animation.Infinite
                onStopped: summaryRow.pulse = 0
                NumberAnimation {
                    from: 0
                    to: 1
                    duration: Skin.motion.pulse
                    easing.type: Easing.InOutSine
                }
                NumberAnimation {
                    to: 0
                    duration: Skin.motion.pulse
                    easing.type: Easing.InOutSine
                }
            }
            Glyph {
                objectName: activity.live ? "turnBrain" : ""
                name: activity.live ? "brain" : "changes"
                ink: activity.live ? Skin.colors.accent : toggle.ink
                size: Skin.sizes.iconSmall
                opacity: 1 - 0.55 * summaryRow.pulse
                Accessible.ignored: true
            }
            Caption {
                objectName: activity.live ? "turnCurrent" : ""
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.body
                color: activity.live ? Skin.colors.soft : toggle.ink
                text: activity.live ? activity.current || activity.labels.chatWorking : activity.summary
                Accessible.name: activity.live ? text : ""
                ToolTip.visible: activity.live && liveToolHover.hovered && !!activity.path
                ToolTip.text: Format.tooltip(activity.path)
                ToolTip.delay: Skin.motion.hint
                opacity: 1 - (Skin.colors.light ? 0.15 : 0.28) * summaryRow.pulse
                HoverHandler {
                    id: liveToolHover
                }
            }
            Caption {
                objectName: "turnClock"
                visible: activity.live && !!activity.clock
                text: activity.clock
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
                Accessible.ignored: true
            }
            // Дополнительное действие строки (наблюдение за браузером) задаёт владелец.
            Loader {
                active: !!activity.trailing
                visible: active && item && item.visible
                sourceComponent: activity.trailing
            }
            Glyph {
                visible: activity.message.failedAction
                name: "alert"
                ink: Skin.colors.warn
                size: Skin.sizes.iconDetail
                Accessible.name: activity.labels.chatSomeFailed
            }
            Glyph {
                visible: activity.hasHistory
                name: activity.expanded ? "down" : "right"
                ink: toggle.ink
                size: Skin.sizes.iconDetail
            }
        }
    }

    Loader {
        id: details
        width: activity.width
        active: activity.expanded
        visible: active
        sourceComponent: Column {
            spacing: Skin.space.md
            Caption {
                visible: activity.message.dropped > 0
                width: parent.width
                text: activity.labels.chatDropped.replace("{count}", activity.message.dropped)
                font.pixelSize: Skin.text.caption
                color: Skin.colors.pending
                wrapMode: Text.Wrap
            }

            Repeater {
                model: activity.message.progress
                delegate: Item {
                    id: step
                    required property int index
                    required property string key
                    required property string title
                    required property string detail
                    required property string command
                    required property string status
                    required property double at
                    required property bool explanation
                    required property string commandPolicy
                    required property bool user
                    required property string messageId
                    required property var attachments
                    required property string changeKind
                    required property string changesJson
                    required property string filesJson
                    required property string imageSource
                    required property int added
                    required property int removed
                    required property bool truncated
                    required property int omittedChanges
                    required property bool hasChanges
                    required property bool hasFiles
                    readonly property color ink: commandPolicy || status === "failed" ? Skin.colors.warn
                        : status === "done" ? Skin.colors.ok
                        : status === "running" ? Skin.colors.accent : Skin.colors.muted
                    // При удалении Qt меняет индекс на −1. В живой строке это признак отсутствия поиска.
                    readonly property bool matched: index >= 0 && activity.message.stepHit === index
                    readonly property bool requested: matched || (activity.live && !!messageId
                        && activity.message.pendingNote === messageId)
                    readonly property string searchTerm: matched ? activity.message.searchTerm : ""
                    objectName: matched ? "matchedStep" : ""
                    width: parent.width
                    height: Math.max(Skin.sizes.avatarGroup, content.implicitHeight)

                    function reveal() {
                        if (requested && activity.expanded) {
                            activity.message.reveal(step)
                        }
                    }

                    onRequestedChanged: {
                        if (requested) {
                            Qt.callLater(reveal)
                        }
                    }
                    onYChanged: {
                        if (requested) {
                            Qt.callLater(reveal)
                        }
                    }
                    Rectangle {
                        visible: step.matched
                        anchors.fill: parent
                        color: Skin.colors.active
                        radius: Skin.radius.md
                    }
                    Rectangle {
                        visible: step.index + 1 < activity.stepCount
                        x: Skin.space.md
                        y: Skin.space.xl
                        width: Skin.sizes.border
                        height: step.height - Skin.space.micro
                        color: Skin.colors.line
                    }
                    Rectangle {
                        id: dot
                        x: Skin.space.tool
                        y: Skin.space.compact
                        width: Skin.space.compact
                        height: width
                        radius: width / 2
                        color: step.user ? Skin.colors.accent : step.ink
                    }
                    Loader {
                        id: content
                        x: Skin.space.section
                        width: Math.max(0, step.width - x)
                        sourceComponent: step.commandPolicy ? policy : step.explanation || step.user ? note : tool
                    }
                    Component {
                        id: policy
                        Caption {
                            objectName: "commandPolicy-" + activity.message.index + "-" + step.index
                            color: Skin.colors.warn
                            wrapMode: Text.Wrap
                            text: {
                                switch (step.commandPolicy) {
                                case "ssh": return activity.labels.chatPolicySsh
                                case "db": return activity.labels.chatPolicyDb
                                case "unparsed": return activity.labels.chatPolicyUnparsed
                                case "unrequested": return activity.labels.chatPolicyUnrequested
                                default: return ""
                                }
                            }
                        }
                    }
                    Component {
                        id: note
                        RowLayout {
                            spacing: Skin.space.xs
                            ColumnLayout {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                spacing: Skin.space.xs
                                Caption {
                                    visible: step.user
                                    text: activity.labels.chatClarification
                                        + (step.at && activity.message.prefs.time
                                            ? "   ·   " + Format.time(step.at) : "")
                                    color: Skin.colors.accent
                                    font.pixelSize: Skin.text.caption
                                    font.weight: Skin.text.strong
                                }
                                MessageBody {
                                    Layout.fillWidth: true
                                    Layout.minimumWidth: 0
                                    visible: !!step.title
                                    desk: activity.message.desk
                                    source: step.title
                                    searchTerm: step.searchTerm
                                    commandKey: activity.message.index + "-step-" + step.index
                                    rich: !step.user && activity.message.desk.appearance.markdown
                                    onInteracted: activity.message.interacted()
                                    onResultRequested: path => activity.resultRequested(path)
                                }
                                MessageFiles {
                                    Layout.fillWidth: true
                                    Layout.minimumWidth: 0
                                    visible: !!step.attachments?.count
                                    files: step.attachments
                                    desk: activity.message.desk
                                    searchTerm: step.searchTerm
                                }
                            }
                            MessageCopy {
                                visible: !!step.title
                                Layout.alignment: Qt.AlignTop
                                desk: activity.message.desk
                                source: step.title
                            }
                        }
                    }
                    Component {
                        id: tool
                        ColumnLayout {
                            id: entry
                            readonly property var info: activity.message.pages.projection.tool(
                                step.title, activity.labels)
                            readonly property string label: activity.message.pages.projection.action(
                                step.title, step.detail, activity.labels, step.changeKind)
                            // Показываем исходное имя, если запрос совпал только с ним.
                            readonly property string shown: step.searchTerm
                                && !label.toLowerCase().includes(step.searchTerm.toLowerCase())
                                ? label + " (" + step.title + ")" : label
                            readonly property bool hasImage: !!step.imageSource && step.status !== "failed"
                            readonly property bool expandable: !!step.command || step.hasChanges
                                || step.hasFiles || hasImage
                            readonly property bool diffOpen: !!activity.openDiffs[step.key]
                            spacing: Skin.space.xs
                            Item {
                                id: head
                                objectName: "actionStep-" + activity.message.index + "-" + step.index
                                property bool expandable: entry.expandable
                                property bool diffOpen: entry.diffOpen
                                property string stepKey: step.key
                                Layout.fillWidth: true
                                Layout.preferredHeight: actionRow.implicitHeight
                                width: parent.width
                                height: actionRow.implicitHeight
                                implicitHeight: actionRow.implicitHeight
                                RowLayout {
                                    id: actionRow
                                    readonly property real centerY: dot.y + dot.height / 2
                                    width: parent.width
                                    spacing: Skin.space.md
                                    // Значок и статус стоят напротив первой строки длинной команды.
                                    Glyph {
                                        objectName: "actionIcon-" + activity.message.index + "-" + step.index
                                        Layout.alignment: Qt.AlignTop
                                        Layout.topMargin: Math.round(actionRow.centerY - size / 2)
                                        name: step.imageSource ? "image" : entry.info.icon
                                        size: Skin.sizes.iconSmall
                                        ink: Skin.colors.muted
                                    }
                                    MessageText {
                                        Layout.fillWidth: true
                                        Layout.minimumWidth: 0
                                        desk: activity.message.desk
                                        searchTerm: step.searchTerm
                                        font.pixelSize: Skin.text.body
                                        text: entry.shown
                                        color: Skin.colors.soft
                                        selectByMouse: false
                                        activeFocusOnPress: false
                                        Accessible.description: step.title
                                        ToolTip.visible: toolHover.hovered && !!step.title
                                            && text !== step.title
                                        ToolTip.text: Format.tooltip(step.title)
                                        ToolTip.delay: Skin.motion.hint
                                        HoverHandler {
                                            id: toolHover
                                        }
                                    }
                                    Caption {
                                        Layout.alignment: Qt.AlignTop
                                        Layout.topMargin: Skin.space.micro
                                        visible: step.hasChanges
                                        text: "+" + step.added
                                        color: Skin.colors.ok
                                        font.pixelSize: Skin.text.caption
                                        font.family: Skin.text.mono
                                    }
                                    Caption {
                                        Layout.alignment: Qt.AlignTop
                                        Layout.topMargin: Skin.space.micro
                                        visible: step.hasChanges
                                        text: "−" + step.removed
                                        color: Skin.colors.warn
                                        font.pixelSize: Skin.text.caption
                                        font.family: Skin.text.mono
                                    }
                                    Caption {
                                        Layout.alignment: Qt.AlignTop
                                        Layout.topMargin: Skin.space.micro
                                        visible: !!step.at && activity.message.prefs.time
                                        text: Format.time(step.at)
                                        color: Skin.colors.muted
                                        font.pixelSize: Skin.text.caption
                                    }
                                    Glyph {
                                        Layout.alignment: Qt.AlignTop
                                        Layout.topMargin: Math.round(actionRow.centerY - size / 2)
                                        objectName: "actionStatus-" + activity.message.index
                                            + "-" + step.index
                                        name: activity.statusName(step.status)
                                        ink: step.ink
                                        size: Skin.sizes.iconSmall
                                        Accessible.name: activity.statusLabel(step.status)
                                    }
                                    Glyph {
                                        Layout.alignment: Qt.AlignTop
                                        Layout.topMargin: Math.round(actionRow.centerY - size / 2)
                                        visible: entry.expandable
                                        name: entry.diffOpen ? "down" : "right"
                                        ink: Skin.colors.muted
                                        size: Skin.sizes.iconDetail
                                    }
                                }
                                MouseArea {
                                    objectName: "actionClick-" + activity.message.index + "-" + step.index
                                    anchors.fill: parent
                                    enabled: entry.expandable
                                    acceptedButtons: Qt.LeftButton
                                    cursorShape: enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
                                    onClicked: activity.toggleDiff(step.key)
                                }
                            }
                            Loader {
                                Layout.fillWidth: true
                                active: entry.diffOpen && !!step.command
                                visible: active
                                sourceComponent: Rectangle {
                                    color: Skin.colors.rail
                                    radius: Skin.radius.card
                                    implicitHeight: commandRow.implicitHeight + 2 * Skin.space.sm
                                    RowLayout {
                                        id: commandRow
                                        anchors.fill: parent
                                        anchors.margins: Skin.space.sm
                                        spacing: Skin.space.sm
                                        MessageText {
                                            objectName: "actionCommand-" + activity.message.index
                                                + "-" + step.index
                                            Layout.fillWidth: true
                                            Layout.minimumWidth: 0
                                            desk: activity.message.desk
                                            font.family: Skin.text.mono
                                            font.pixelSize: Skin.text.body
                                            blockLabel: activity.labels.requestCopyCommand
                                            text: step.command
                                        }
                                        MessageCopy {
                                            objectName: "copyCommand-" + activity.message.index
                                                + "-" + step.index
                                            Layout.alignment: Qt.AlignTop
                                            desk: activity.message.desk
                                            source: step.command
                                        }
                                    }
                                }
                            }
                            Loader {
                                Layout.fillWidth: true
                                active: entry.diffOpen && entry.hasImage
                                visible: active
                                sourceComponent: Item {
                                    id: slot
                                    readonly property string path: step.imageSource
                                    readonly property var images: activity.message.desk.stepImages
                                    property MessageImage picture: null
                                    implicitHeight: picture?.parent === slot ? picture.implicitHeight : 0

                                    Component.onCompleted: {
                                        picture = images.attach(slot, activity.message.runId, step.key,
                                            activity.live)
                                    }
                                    onPathChanged: {
                                        if (picture?.parent === slot) {
                                            picture.part = {path}
                                        }
                                    }
                                    Component.onDestruction: images?.release(slot)
                                }
                            }
                            Loader {
                                objectName: "actionDiff-" + activity.message.index + "-" + step.index
                                Layout.fillWidth: true
                                active: entry.diffOpen && step.hasChanges
                                visible: active
                                sourceComponent: Column {
                                    id: diffList
                                    width: parent ? parent.width : 0
                                    readonly property var changes: JSON.parse(step.changesJson || "[]")
                                    spacing: Skin.space.md
                                    Repeater {
                                        model: diffList.changes
                                        delegate: ActionDiff {
                                            required property var modelData
                                            objectName: "actionDiffView-" + activity.message.index
                                                + "-" + step.index + "-" + index
                                            width: diffList.width
                                            change: modelData
                                            labels: activity.labels
                                        }
                                    }
                                    Caption {
                                        visible: step.omittedChanges > 0
                                        width: parent.width
                                        text: activity.labels.chatDiffOmitted
                                            .replace("{count}", step.omittedChanges)
                                        color: Skin.colors.pending
                                        font.pixelSize: Skin.text.caption
                                        wrapMode: Text.Wrap
                                    }
                                }
                            }
                            Loader {
                                objectName: "actionFiles-" + activity.message.index + "-" + step.index
                                Layout.fillWidth: true
                                active: entry.diffOpen && !step.hasChanges && step.hasFiles && !entry.hasImage
                                visible: active
                                sourceComponent: Column {
                                    id: fileList
                                    width: parent ? parent.width : 0
                                    readonly property var files: JSON.parse(step.filesJson || "[]")
                                    spacing: Skin.space.xs
                                    Repeater {
                                        model: fileList.files
                                        delegate: RowLayout {
                                            id: fileRow
                                            required property string modelData
                                            width: fileList.width
                                            spacing: Skin.space.sm
                                            Glyph {
                                                name: "file"
                                                ink: Skin.colors.muted
                                                size: Skin.sizes.iconSmall
                                            }
                                            Caption {
                                                Layout.fillWidth: true
                                                Layout.minimumWidth: 0
                                                text: fileRow.modelData
                                                color: Skin.colors.soft
                                                wrapMode: Text.Wrap
                                                elide: Text.ElideNone
                                            }
                                        }
                                    }
                                    Caption {
                                        width: parent.width
                                        text: activity.labels.chatDiffUnavailable
                                        color: Skin.colors.muted
                                        font.pixelSize: Skin.text.caption
                                        wrapMode: Text.Wrap
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}
