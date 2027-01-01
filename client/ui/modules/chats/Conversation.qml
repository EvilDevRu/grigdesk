pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Item {
    id: conversation
    required property Pages pages
    required property var desk
    readonly property alias field: composer
    readonly property alias textMenu: textMenu
    readonly property alias requestPanel: requestPanel
    readonly property alias media: player
    readonly property alias imageViewer: viewer
    readonly property var labels: desk.labels
    readonly property var chat: desk.selected || ({})
    readonly property bool compact: desk.compact
    // В низком окне для текста команды не остаётся места между шапкой и полем ввода.
    // Сворачивание запроса возвращает поле с тем же черновиком.
    readonly property bool readingSsh: requestPanel.ssh && !requestPanel.folded
        && height < Skin.limits.minimumHeight
    readonly property bool readingEarlier: !thread.follow || !!search.text
    // Человек видит последнюю реплику: лента держится конца и поиск не открыт.
    readonly property bool atEnd: !viewer.visible && thread.atYEnd && !readingEarlier
    readonly property int gutter: width < Skin.limits.conversation ? Skin.space.lg : Skin.space.gutter
    readonly property int measure: Math.max(0, Math.min(width - gutter * 2, desk.appearance.measure || width))
    // Уже показаны строки: продолжение истории не меняет высоту области прокрутки.
    readonly property bool continuation: !!pages.count || !!pages.projection.liveRows
    // Расстояние от начала ленты, ближе которого движение вверх читает раннюю порцию.
    readonly property int olderThreshold: 240
    property bool searching: false
    property var hits: []
    property int current: -1
    // Намерение читать вверх появляется только от человека: колесо, перетаскивание
    // ленты или полосы. Программные координаты намерением не считаются. Гаснет
    // после отправленного запроса и при движении вниз: повторы не дублируют чтение.
    property bool reachingUp: false
    // Блокировка без продвижения. За ошибки и явный повтор отвечает Pages.failure.
    property bool blocked: false
    // Якорь видимой реплики на время применения порции истории.
    property var anchor: null
    // После снятия якоря человек явно прыгнул в другое место (к последним, по
    // поиску): отложенная коррекция не должна возвращать его к прежней реплике.
    property bool disturbed: false
    // Поколение сбрасывает отложенные вызовы при смене чата.
    property int generation: 0
    // Лента держалась конца до фоновой замены: после неё конец снова видим.
    property bool wasFollowing: false
    // Поколение истории меняется при очистке и смене поколения на сервере.
    readonly property var historyEpoch: pages.window?.historyEpoch
    property var lastRequest: null
    // Программная смена координаты не считается движением человека.
    property bool programmatic: false
    property real lastY: 0

    /**
     * Поиск ограничен сообщениями, которые уже загружены в текущем чате.
     * Переходы по совпадениям не вызывают дополнительных запросов.
     */
    function findMatches(keepCurrent = false, hit = null) {
        const previous = current
        const needle = search.text.trim().toLowerCase()
        hits = needle ? pages.matches(needle, labels) : []
        if (keepCurrent) {
            current = hit ? hits.findIndex(h => sameRow(h.index, hit.key) && h.stepKey === hit.stepKey)
                : Math.min(previous, hits.length - 1)
            return
        }
        current = -1
        if (hits.length) {
            moveHit(1)
        }
    }

    /**
     * Программная раскладка тоже меняет contentY. Отключаем распознавание
     * жестов до её начала и возвращаем прежний режим даже при вложенном вызове.
     */
    function positionThread(action) {
        const previous = programmatic
        programmatic = true
        try {
            action()
        } finally {
            lastY = thread.contentY
            programmatic = previous
        }
    }

    /**
     * Номер в подвале соответствует подсвеченной реплике.
     * Для длинного сообщения показывается его начало.
     */
    function moveHit(direction) {
        if (!hits.length) {
            return
        }
        thread.follow = false
        disturbed = true
        anchor = null
        thread.cancelFlick()
        if (current < 0) {
            // Первое нажатие выбирает край в сторону движения, а не перепрыгивает
            // через весь список: пассивно обновлённые совпадения ещё не выбраны.
            current = direction < 0 ? hits.length - 1 : 0
        } else {
            current = (current + direction + hits.length) % hits.length
        }
        positionThread(() => {
            thread.forceLayout()
            thread.positionViewAtIndex(hits[current].index, ListView.Beginning)
        })
    }

    function toggleSearch() {
        searching = !searching
        if (searching) {
            search.forceActiveFocus()
        } else {
            search.clear()
        }
    }

    /**
     * Явный переход к последним репликам возобновляет слежение и имеет приоритет
     * над ожидающим восстановлением якоря подгрузки.
     */
    function scrollToLast() {
        anchor = null
        disturbed = true
        // Инерция колеса или свайпа не должна увести ленту обратно от последней реплики.
        thread.cancelFlick()
        thread.follow = true
        positionThread(() => {
            thread.forceLayout()

            // Пока последняя реплика не создана, ListView знает только оценку её высоты.
            // Сначала показываем саму строку, затем учитываем и нижний колонтитул.
            const last = thread.count - 1

            if (last >= 0 && !thread.itemAtIndex(last)) {
                thread.positionViewAtIndex(last, ListView.End)
            }

            thread.positionViewAtEnd()
        })
    }

    /**
     * При первом чтении убираем строку загрузки до позиционирования ленты.
     * Переход в том же кадре исключает показ начала истории перед концом.
     */
    function revealLast() {
        if (thread.follow) {
            panel.ensurePolished()
            scrollToLast()
        }
    }

    /**
     * После подтверждения своей отправки возвращаемся к ходу, если уточнение
     * за экраном. У длинной реплики оставляем видимым начало текста.
     */
    function revealClarification(target) {
        const top = target.mapToItem(thread, 0, 0).y

        if (thread.moving || searching || (top >= 0 && top + target.height <= thread.height)) {
            return
        }

        scrollToLast()

        const offset = target.mapToItem(thread, 0, 0).y

        if (offset < 0) {
            thread.follow = false
            positionThread(() => {
                thread.contentY = threadWheel.boundedY(thread.contentY + offset - Skin.space.xxl)
            })
        }
    }

    /**
     * Фоновая замена при слежении за концом: смена высоты могла сбросить follow,
     * но движение человека после снятия якоря важнее возврата к концу.
     */
    function restoreLast() {
        if (!disturbed) {
            scrollToLast()
        }
    }

    // Одна раскладка меняет сразу несколько размеров. Qt.callLater объединяет
    // вызовы одной и той же функции и передаёт ей последнее поколение.
    function scheduleLast() {
        Qt.callLater(keepLast, generation)
    }

    /**
     * При изменении размеров удерживаем нижнюю границу только если она ушла из виду.
     * Смена чата, ручная прокрутка и поиск отменяют отложенную коррекцию.
     */
    function keepLast(token) {
        if (token === generation && thread.follow && !thread.moving
                && continuation && !thread.atYEnd && !search.text) {
            scrollToLast()
        }
    }

    /**
     * Устойчивый ключ реплики: абсолютная позиция исходного сообщения, запуск,
     * время и текст не зависят от индекса делегата, который сдвигается при вставке.
     */
    function rowKey(index) {
        const row = pages.get(index)
        return row ? {
            position: row.position,
            runId: row.runId,
            sentAt: row.sentAt,
            text: row.text
        } : null
    }

    function sameRow(index, key) {
        const row = index >= 0 && index < pages.count ? pages.get(index) : null
        return !!row && !!key && row.position === key.position && row.runId === key.runId
            && row.sentAt === key.sentAt && row.text === key.text
    }

    /**
     * Запоминаем первую видимую реплику непосредственно перед изменением модели:
     * ключ, смещение её текста относительно области прокрутки, поколение истории
     * и выбранное совпадение поиска. За время запроса человек мог уйти в сторону.
     */
    function captureAnchor(change) {
        anchor = null
        disturbed = false
        wasFollowing = thread.follow
        if (change === "reset" || !thread.count) {
            return
        }
        let index = -1
        for (let i = 0; i < pages.count; ++i) {
            const delegate = thread.itemAtIndex(i)
            if (delegate && delegate.mapToItem(thread, 0, 0).y + delegate.height > 0) {
                index = i
                break
            }
        }
        if (index < 0) {
            return
        }
        const cell = thread.itemAtIndex(index) as Cell
        const target = cell.readingAnchor
        const hit = hits[current]
        anchor = {
            change,
            index,
            total: pages.count,
            key: rowKey(index),
            stepCount: cell.progress?.count || 0,
            offset: target ? target.mapToItem(thread, 0, 0).y : 0,
            generation,
            epoch: pages.window?.historyEpoch,
            hit: hit ? {
                key: rowKey(hit.index),
                stepKey: hit.stepKey
            } : null
        }
    }

    /**
     * Отложенное действие принадлежит текущему поколению: после смены чата,
     * подключения или очистки истории устаревший вызов не трогает новую ленту.
     */
    function defer(action) {
        const token = generation
        Qt.callLater(() => {
            if (token === generation) {
                action()
            }
        })
    }

    /**
     * После раскладки находим ту же реплику по ключу и возвращаем её текст на место.
     * Вносится только остаточная разница: если ListView сам сохранил положение,
     * коррекция нулевая. Движение человека или переход к концу отменяют её.
     */
    function restoreAnchor() {
        const target = anchor
        anchor = null
        if (!target || target.generation !== generation || thread.follow || disturbed) {
            return
        }
        if (target.epoch !== pages.window?.historyEpoch) {
            return
        }
        positionThread(() => applyAnchor(target))
    }

    /**
     * При вставке сначала проверяем ожидаемый индекс. Если группы изменились,
     * находим реплику по ключу и компенсируем только остаток сдвига её текста.
     */
    function applyAnchor(target) {
        thread.forceLayout()
        const shift = pages.count - target.total
        let index = -1
        if (target.change === "prepend" && shift > 0 && sameRow(target.index + shift, target.key)) {
            index = target.index + shift
        } else {
            for (let i = 0; i < pages.count && index < 0; ++i) {
                if (sameRow(i, target.key)) {
                    index = i
                }
            }
        }
        if (index < 0) {
            return
        }
        if (!thread.itemAtIndex(index)) {
            thread.positionViewAtIndex(index, ListView.Beginning)
        }
        const item = (thread.itemAtIndex(index) as Cell)?.measuredAnchor(target.stepCount)
        if (item) {
            const residual = item.mapToItem(thread, 0, 0).y - target.offset
            if (Math.abs(residual) >= 0.5) {
                thread.contentY = threadWheel.boundedY(thread.contentY + residual)
            }
        }
    }

    function beginUpwardScroll() {
        reachingUp = true
        if (!thread.atYEnd) {
            thread.follow = false
        }
    }

    /**
     * Расстояние до начала считается от реального края прокрутки: originY и поле
     * над лентой учитываются, contentY не обязан начинаться с нуля. Явная попытка
     * на границе короткой ленты — колесо вверх, когда двигаться уже некуда.
     */
    function checkTop(explicit) {
        if (!reachingUp) {
            return
        }
        const distance = thread.contentY - thread.originY + thread.topMargin
        if (explicit ? !thread.atYBeginning : distance > olderThreshold) {
            return
        }
        loadOlder()
    }

    /**
     * Продолжение читается тем же транспортом, что и окно. Одновременно летит
     * одна порция: повторные события колеса с тем же курсором запроса не создают.
     * Фоновая сверка уступает намерению человека и повторяется после ответа.
     */
    function loadOlder() {
        if (!pages.cursor || pages.loading || pages.failure || blocked) {
            return
        }
        if (!conversation.visible || !desk.chatId || pages.query.chatId !== desk.chatId) {
            return
        }
        reachingUp = false
        lastRequest = {
            cursor: pages.cursor,
            offset: pages.firstOffset,
            count: pages.count
        }
        pages.fetch(true)
    }

    ChatTextMenu {
        id: textMenu
        desk: conversation.desk
        composer: composer
    }
    onVisibleChanged: {
        if (!visible) {
            textMenu.close()
        }
    }

    Shortcut {
        sequences: Commands.find
        enabled: conversation.visible && !viewer.visible && !!conversation.desk.chatId
            && !conversation.desk.dialogOpen
            && (!conversation.desk.inEditor || conversation.desk.activeFocus)
        onActivated: conversation.toggleSearch()
    }
    Connections {
        target: conversation.desk
        function onChatIdChanged() {
            viewer.close()
            search.clear()
            conversation.searching = false
            conversation.resetScroll()
        }
        function onPortChanged() {
            viewer.close()
            conversation.resetScroll()
        }
    }
    // Очистка модели и смена поколения отменяют якоря и отложенные переходы.
    onHistoryEpochChanged: if (thread) {
        conversation.resetScroll()
    }
    Connections {
        target: conversation.pages
        function onBeforeChange(change) {
            if (change === "reset") {
                // Пока индексы ещё действуют, ListView может освободить строки
                // прежней истории и отменить создание тех, что готовил для прокрутки.
                conversation.positionThread(() => {
                    thread.model = null
                })

                // Отключение модели завершает прокрутку прежней ленты.
                // Её movementEnded меняет follow, поэтому сброс выполняем после.
                conversation.resetScroll()
            }

            conversation.captureAnchor(change)
        }
        function onLoaded(continuation, rowsChanged) {
            if (!rowsChanged) {
                return
            }
            conversation.reachingUp = false
            const request = conversation.lastRequest
            const pages = conversation.pages

            // Подключаем готовую страницу до позиционирования. При подгрузке
            // и фоновой сверке сохраняем делегаты вместе с точкой чтения.
            if (!thread.model) {
                thread.model = pages
            }

            if (continuation && request && pages.cursor === request.cursor
                    && pages.firstOffset === request.offset && pages.count === request.count) {
                // Ни строк, ни курсора: повторял бы один и тот же запрос.
                conversation.blocked = true
            }
            const hit = conversation.anchor && conversation.anchor.hit
            if (search.text.trim()) {
                // Продолжение и сверка не переводят на другое совпадение: выбранный
                // шаг сохраняется по ключу реплики, индексы обновляются после вставки.
                conversation.findMatches(continuation || !!hit || conversation.pages.refreshing, hit)
            } else if (conversation.pages.refreshing) {
                if (conversation.wasFollowing) {
                    thread.follow = true
                    conversation.defer(() => conversation.restoreLast())
                } else {
                    conversation.scheduleLast()
                }
            } else if (!continuation) {
                conversation.revealLast()
            }
            conversation.defer(() => conversation.restoreAnchor())
        }
        function onFailureChanged() {
            if (conversation.pages.failure && conversation.continuation) {
                conversation.reachingUp = false
            }
        }
    }

    /**
     * Смена чата, подключения или поколения истории отменяет прежние переходы.
     * Повторное открытие того же чата тоже начинает показ с последней реплики.
     */
    function resetScroll() {
        textMenu.close()
        ++generation
        anchor = null
        lastRequest = null
        blocked = false
        reachingUp = false
        disturbed = false
        lastY = thread.contentY
        thread.stepTarget = null
        thread.follow = true
    }

/**
 * Делегат занимает всю ширину области прокрутки, поэтому колесо и свайп работают
 * и над полями. Сама реплика остаётся колонкой measure по центру, а readingAnchor
 * отдаёт стабильную точку чтения для восстановления положения после подгрузки.
 */
component Cell: Item {
        id: cell
        required property int index
        required property string runId
        required property string role
        required property string text
        required property var files
        required property var results
        required property var progress
        required property int actionCount
        required property bool failedAction
        required property int dropped
        required property bool opened
        required property bool interrupted
        required property bool stopped
        required property string changed
        required property string modelName
        required property string provider
        required property string actualModel
        required property double sentAt
        required property double startedAt
        readonly property Item readingAnchor: message.readingAnchor

        objectName: "cell-" + index
        width: thread.width
        height: message.height

        /**
         * Новые шаги над текстом могут попасть в раскладку только в следующем кадре.
         * До коррекции прокрутки измеряем заново лишь изменившуюся раскрытую группу.
         */
        function measuredAnchor(previousCount) {
            if (opened && previousCount !== progress?.count) {
                message.messageContent?.prepareLayout()
            }

            return readingAnchor
        }

        MessageRow {
            id: message
            anchors.horizontalCenter: parent.horizontalCenter
            width: conversation.measure
            desk: conversation.desk
            pages: conversation.pages
            index: cell.index
            runId: cell.runId
            role: cell.role
            text: cell.text
            files: cell.files
            results: cell.results
            progress: cell.progress
            actionCount: cell.actionCount
            failedAction: cell.failedAction
            dropped: cell.dropped
            opened: cell.opened
            interrupted: cell.interrupted
            stopped: cell.stopped
            changed: cell.changed
            modelName: cell.modelName
            provider: cell.provider
            actualModel: cell.actualModel
            sentAt: cell.sentAt
            startedAt: cell.startedAt
            hit: conversation.hits[conversation.current]?.index === cell.index
            stepHit: hit ? (conversation.hits[conversation.current]?.step ?? -1) : -1
            searchTerm: hit ? search.text.trim() : ""
            onReveal: target => {
                thread.stepTarget = target
                conversation.defer(() => thread.revealStep())
            }
            onInteracted: thread.follow = false
            onReply: source => composer.quote(source)
        }
}

    Column {
        visible: !conversation.desk.hasThread
        anchors.centerIn: parent
        spacing: Skin.space.xl
        GrigDeskMark {
            objectName: "emptyChatMark"
            anchors.horizontalCenter: parent.horizontalCenter
            width: 66
            height: width
        }
        Caption {
            anchors.horizontalCenter: parent.horizontalCenter
            text: conversation.labels.choose
            font.pixelSize: Skin.text.dialogTitle
            font.weight: Skin.text.strong
        }
        DeskButton {
            anchors.horizontalCenter: parent.horizontalCenter
            objectName: "emptyNewChat"
            text: conversation.desk.newChatLabel
            enabled: conversation.desk.canOpenChat
            symbol: conversation.desk.pendingChat ? "clock" : "plus"
            primary: true
            onClicked: conversation.desk.newChat()
        }
    }

    ChatImageViewer {
        id: viewer
        anchors.fill: parent
        labels: conversation.labels
    }

    ColumnLayout {
        id: panel
        anchors.fill: parent
        visible: conversation.desk.hasThread && !viewer.frame
        spacing: 0

        RowLayout {
            visible: conversation.desk.start.showing
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.headingRow
            Layout.leftMargin: Skin.space.compact
            Layout.rightMargin: Skin.space.section

            DeskButton {
                objectName: "backDraft"
                symbol: "back"
                flatStyle: true
                description: conversation.labels.back
                onClicked: conversation.desk.backToList()
            }
            Caption {
                Layout.fillWidth: true
                text: conversation.labels.newChat
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
            }
            Caption {
                Layout.maximumWidth: conversation.width * 0.45
                text: conversation.desk.projectTitle(conversation.desk.start.source?.project || "")
                color: Skin.colors.muted
                elide: Text.ElideMiddle
            }
        }
        ThreadHeader {
            visible: !conversation.desk.start.showing
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.headingRow
            Layout.leftMargin: conversation.compact ? Skin.space.compact : Skin.space.section
            Layout.rightMargin: conversation.compact ? Skin.space.compact : Skin.space.panel
            desk: conversation.desk
            chat: conversation.chat
            labels: conversation.labels
            pages: conversation.pages
            searching: conversation.searching
            onFind: conversation.toggleSearch()
        }
        Separator {
            Layout.fillWidth: true
        }
        RowLayout {
            visible: conversation.searching
            Layout.fillWidth: true
            Layout.margins: Skin.space.row
            spacing: Skin.space.xs
            Search {
                id: search
                objectName: "searchMessages"
                Layout.fillWidth: true
                clearLabel: conversation.labels.clear
                placeholderText: conversation.labels.find
                onTextChanged: conversation.findMatches()
                onAccepted: conversation.moveHit(1)
            }
            Caption {
                objectName: "searchCount"
                // Без выбора показываем только количество: «0 из 1» выдал бы
                // позицию, которой человек ещё не выбирал.
                visible: !!search.text.trim()
                text: conversation.current < 0 && conversation.hits.length
                    ? conversation.labels.chatFoundTotal.replace("{total}", conversation.hits.length)
                    : conversation.labels.found.replace("{current}", conversation.current + 1)
                        .replace("{total}", conversation.hits.length)
                color: Skin.colors.muted
            }
            Repeater {
                model: ["up", "down"]
                DeskButton {
                    required property int index
                    required property string modelData
                    objectName: index ? "searchNext" : "searchPrevious"
                    symbol: modelData
                    flatStyle: true
                    description: index ? conversation.labels.next : conversation.labels.previous
                    enabled: !!conversation.hits.length
                    onClicked: conversation.moveHit(index ? 1 : -1)
                }
            }
        }
        // Первое чтение и его отказ показываются над пустой лентой. Отказ
        // продолжения показывается компактно поверх строк и не меняет высоту области.
        RowLayout {
            visible: !conversation.continuation
                && (!!conversation.pages.failure || conversation.pages.loading)
            Layout.fillWidth: true
            Layout.margins: Skin.space.lg
            StateMessage {
                Layout.fillWidth: true
                horizontalAlignment: Text.AlignLeft
                labels: conversation.labels
                failure: conversation.pages.failure
                busy: !failure && conversation.pages.loading
                emptyText: ""
            }
            DeskButton {
                text: conversation.labels.retry
                visible: !!conversation.pages.failure
                onClicked: conversation.pages.retry()
            }
        }
        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            ListView {
                id: thread
                objectName: "thread"
                property bool follow: true
                // Делегат шага предоставляет и геометрию, и признак matched.
                // При обновлении ленты он может исчезнуть до отложенной прокрутки.
                property var stepTarget: null

                /**
                 * Позиции шагов уже известны до того, как ListView пересчитает
                 * высоту раскрытой реплики. Ожидаем её, сохраняя один переход.
                 */
                function revealStep() {
                    if (!stepTarget || !stepTarget.matched || !search.text) {
                        stepTarget = null
                        return
                    }
                    const top = stepTarget.mapToItem(contentItem, 0, 0).y
                    if (top + stepTarget.height > originY + contentHeight) {
                        return
                    }

                    conversation.positionThread(() => {
                        contentY = threadWheel.boundedY(top - Skin.space.xxl)
                    })
                    stepTarget = null
                }

                onWidthChanged: conversation.scheduleLast()
                onHeightChanged: conversation.scheduleLast()
                onOriginYChanged: conversation.scheduleLast()
                onContentHeightChanged: {
                    conversation.scheduleLast()

                    if (stepTarget) {
                        conversation.defer(() => thread.revealStep())
                    }
                }
                onMovementStarted: {
                    follow = false
                    conversation.reachingUp = true
                    conversation.disturbed = true
                }
                onMovementEnded: {
                    follow = atYEnd
                    conversation.reachingUp = false
                }
                // Движение вверх проверяет границу только при живом намерении;
                // клампинг к концу и программные координаты чтение не запускают.
                onContentYChanged: {
                    // Длинная реплика остаётся в ListView даже после прокрутки
                    // мимо записи. При развороте видео меняется размер окна,
                    // но после выхода кадр должен вернуться в исходную карточку.
                    if (player.inMessage && !player.expanded) {
                        const bar = player.inlineControl
                        const top = bar.mapToItem(thread, 0, 0).y
                        if (top + bar.height <= 0 || top >= height) {
                            player.inlineControl = null
                        }
                    }
                    if (conversation.programmatic) {
                        conversation.lastY = contentY
                        return
                    }
                    if (contentY < conversation.lastY) {
                        if (!atYEnd) {
                            follow = false
                        }
                        conversation.checkTop(false)
                    } else {
                        if (contentY > conversation.lastY) {
                            conversation.reachingUp = false
                        }
                        if (atYEnd) {
                            follow = true
                        }
                    }
                    conversation.lastY = contentY
                }
                anchors.fill: parent
                spacing: Skin.space.thread
                topMargin: Skin.space.xl + Skin.space.micro
                // Живая строка хода едет вместе с лентой сразу за последней репликой
                // и выровнена по тексту ответа, а не по краю окна.
                footer: Item {
                    width: thread.width
                    // Пустой элемент нулевой ширины Column пропускает даже при заданной высоте.
                    height: trailing.height + Skin.space.xl
                    Column {
                        id: trailing
                        anchors.horizontalCenter: parent.horizontalCenter
                        width: conversation.measure
                        // Текст ответа стоит на отступе аватара и внутренней рамке реплики.
                        TurnIndicator {
                            x: (trailing.width < Skin.limits.conversation ? 0 : Skin.sizes.avatar
                                + Skin.space.lg) + Skin.space.tiny
                            width: parent.width - x
                            visible: conversation.desk.session.working
                            desk: conversation.desk
                            pages: conversation.pages
                            searching: conversation.searching
                            onReveal: target => conversation.revealClarification(target)
                            // У нижней границы раскрывшиеся действия остаются над полем ввода.
                            onInteracted: thread.follow = thread.atYEnd
                        }
                    }
                }
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {
                    onPressedChanged: {
                        conversation.reachingUp = pressed
                        if (pressed) {
                            conversation.disturbed = true
                        }
                        thread.follow = !pressed && thread.atYEnd
                    }
                }
                // Запоминаем намерение до изменения координаты. На границе
                // попытка прокрутить вверх тоже запрашивает раннюю историю.
                ChatWheelHandler {
                    id: threadWheel
                    viewport: thread
                    onScrolling: delta => {
                        conversation.disturbed = true
                        if (delta > 0) {
                            conversation.beginUpwardScroll()
                        }
                    }
                    onUpward: manual => conversation.checkTop(!manual || thread.atYBeginning)
                }
                delegate: Cell {}
            }
            Column {
                id: welcome
                readonly property bool discussion: !!conversation.chat.boardTask
                visible: !thread.count && !conversation.pages.loading && !conversation.pages.failure
                    && !conversation.desk.session.working && !requestPanel.visible && height <= parent.height
                anchors.centerIn: parent
                width: Math.min(conversation.measure, Skin.sizes.replyWidth)
                spacing: Skin.space.md

                Caption {
                    objectName: "discussion-title"
                    visible: welcome.discussion
                    width: parent.width
                    horizontalAlignment: Text.AlignHCenter
                    text: conversation.chat.title || ""
                    font.pixelSize: Skin.text.panelTitle
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                    maximumLineCount: 3
                }
                StateMessage {
                    width: parent.width
                    labels: conversation.labels
                    objectName: "chatWelcome"
                    failure: conversation.desk.start.failure
                    emptyText: conversation.desk.start.showing ? conversation.labels.chatDraftReady
                        : !welcome.discussion ? conversation.labels.noMessages
                        : conversation.chat.workdir?.projectId ? conversation.labels.boardDiscussionHint
                        : conversation.labels.boardDiscussionProject
                }
                DeskButton {
                    objectName: "retryNewChat"
                    visible: conversation.desk.start.showing && !!conversation.desk.start.failure
                    anchors.horizontalCenter: parent.horizontalCenter
                    text: conversation.labels.retry
                    symbol: "refresh"
                    onClicked: conversation.desk.start.retry()
                }
            }
            // Компактный индикатор продолжения поверх ленты: не сдвигает строки,
            // не принимает ввод и исчезает при исчерпании истории.
            Rectangle {
                objectName: "olderBusy"
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.top: parent.top
                anchors.topMargin: Skin.space.xs
                visible: conversation.pages.loading && conversation.pages.extending
                    && conversation.continuation
                width: busy.implicitWidth + 2 * Skin.space.lg
                height: busy.implicitHeight + 2 * Skin.space.sm
                radius: height / 2
                color: Skin.colors.panel
                border.width: Skin.sizes.border
                border.color: Skin.colors.line
                Accessible.ignored: true
                Row {
                    id: busy
                    anchors.centerIn: parent
                    spacing: Skin.space.sm
                    Glyph {
                        objectName: "olderSpinner"
                        anchors.verticalCenter: parent.verticalCenter
                        name: "loader"
                        ink: Skin.colors.muted
                        size: Skin.sizes.iconSmall
                        RotationAnimator on rotation {
                            from: 0
                            to: 360
                            duration: [0, 700, 1000][Skin.motion.speed]
                            running: busy.visible && Skin.motion.speed > 0
                            loops: Animation.Infinite
                        }
                    }
                    Caption {
                        anchors.verticalCenter: parent.verticalCenter
                        text: conversation.labels.loading
                        color: Skin.colors.soft
                    }
                }
            }
            // Отказ продолжения сохраняет строки и положение: компактная строка
            // с повтором, автоматические повторы прекращаются до явного действия.
            Rectangle {
                objectName: "olderFailure"
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.top: parent.top
                anchors.topMargin: Skin.space.xs
                visible: !!conversation.pages.failure && conversation.continuation
                width: Math.min(parent.width - 2 * Skin.space.md, failure.implicitWidth + 2 * Skin.space.lg)
                height: failure.implicitHeight + 2 * Skin.space.sm
                radius: height / 2
                color: Skin.colors.panel
                border.width: Skin.sizes.border
                border.color: Qt.alpha(Skin.colors.warn, 0.32)
                RowLayout {
                    id: failure
                    anchors.centerIn: parent
                    spacing: Skin.space.sm
                    Glyph {
                        Layout.leftMargin: Skin.space.lg
                        name: "alert"
                        ink: Skin.colors.warn
                        size: Skin.sizes.iconSmall
                    }
                    Caption {
                        objectName: "olderFailureText"
                        Layout.maximumWidth: conversation.measure - 200
                        text: conversation.labels[conversation.pages.failure] || conversation.labels.invalid
                        color: Skin.colors.warn
                        maximumLineCount: 2
                        wrapMode: Text.Wrap
                    }
                    DeskButton {
                        objectName: "olderRetry"
                        Layout.rightMargin: Skin.space.sm
                        symbol: "refresh"
                        flatStyle: true
                        text: conversation.labels.retry
                        onClicked: {
                            conversation.blocked = false
                            conversation.reachingUp = false
                            conversation.pages.retry()
                        }
                    }
                }
            }
            DeskButton {
                objectName: "toLast"
                anchors.bottom: parent.bottom
                anchors.bottomMargin: Skin.space.row
                anchors.right: parent.right
                anchors.rightMargin: Math.max(Skin.space.lg + (thread.ScrollBar.vertical?.width || 0),
                    (conversation.width - conversation.measure) / 2)
                visible: thread.contentHeight + thread.originY
                    - thread.contentY - thread.height > 55
                symbol: "down"
                description: conversation.labels.latest
                onClicked: conversation.scrollToLast()
            }
        }
        ChatMedia {
            id: player
            Layout.fillWidth: true
            Layout.maximumWidth: conversation.measure
            Layout.alignment: Qt.AlignHCenter
            Layout.bottomMargin: Skin.space.sm
            maxVideoHeight: conversation.height * 0.34
            reader: conversation.desk.readers.chatMedia
            soundEnabled: !!conversation.desk.events?.soundEnabled
            onToStudio: (chat, file, title) => conversation.desk.events.audioToStudio(chat, file, title)
            port: conversation.visible && conversation.desk.connected ? conversation.desk.port : 0
            chatId: conversation.desk.chatId
            labels: conversation.labels
            multimedia: conversation.desk.multimedia
        }
        ImageGallery {
            id: draftGallery
            Layout.fillWidth: true
            Layout.maximumWidth: conversation.measure
            Layout.alignment: Qt.AlignHCenter
            Layout.bottomMargin: Skin.space.sm
            visible: composer.previewIndex >= 0 && composer.previewIndex < composer.draftImages.length
            images: composer.draftImages.map(path => ({source: path, name: composer.filename(path)}))
            labels: conversation.labels
            onClosed: composer.closePreview()
        }
        // Стрелки галереи меняют её индекс сами; открытие другого чипа
        // возвращает панель к выбранному вложению.
        Binding {
            target: draftGallery
            property: "index"
            value: composer.previewIndex
        }
        ChatRequestPanel {
            id: requestPanel

            // Длинная команда сначала оставляет место ленте. По кнопке можно
            // занять и его, сохранив под карточкой поле ввода обычной высоты.
            readonly property real standard: conversation.height * 0.53
            readonly property real preview: Math.min(standard, Skin.sizes.sshApproval)
            readonly property real inputSpace: composer.visible
                ? Math.min(composer.implicitHeight, composer.Layout.maximumHeight)
                    + composer.Layout.topMargin + composer.Layout.bottomMargin : 0
            readonly property real available: Math.max(0,
                conversation.height - Skin.sizes.heading - Skin.space.xs - inputSpace)

            objectName: "chatRequestPanel"
            Layout.fillWidth: true
            Layout.maximumWidth: conversation.measure
            Layout.alignment: Qt.AlignHCenter
            canEnlarge: !conversation.readingSsh
                && Math.min(implicitHeight, available) > preview + Skin.sizes.noticeLine
            Layout.maximumHeight: !ssh ? standard
                : conversation.readingSsh || (canEnlarge && enlarged) ? available : preview
            Layout.bottomMargin: Skin.space.xs
            requests: conversation.desk.requests
            imageViewer: viewer
            chatId: conversation.desk.chatId
            labels: conversation.labels
            conversationVisible: panel.visible && conversation.visible && conversation.desk.visible
        }
        Composer {
            id: composer
            Layout.fillWidth: true
            objectName: "composer"
            Layout.maximumWidth: conversation.measure
            Layout.alignment: Qt.AlignHCenter
            Layout.bottomMargin: conversation.width < Skin.limits.conversation
                ? Skin.space.row : Skin.space.section
            Layout.topMargin: Skin.space.xs
            Layout.maximumHeight: conversation.height * 0.45
            visible: !conversation.chat.archived && !conversation.readingSsh
            desk: conversation.desk
            labels: conversation.labels
        }
        DeskButton {
            objectName: "restore"
            Layout.alignment: Qt.AlignHCenter
            Layout.margins: Skin.space.xl
            visible: !!conversation.chat.archived
            text: conversation.labels.restore
            symbol: "archive"
            enabled: !conversation.desk.session.busy
            onClicked: conversation.desk.session.perform("archive", {value:false})
        }
    }
}
