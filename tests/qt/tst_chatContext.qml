pragma ComponentBehavior: Bound

import QtQuick
import QtTest
import "../../client/ui/modules/chats"
import "../../client/ui/state"
import "../../client/ui/theme"

Item {
    id: screen
    width: 720
    height: 520
    readonly property alias contextDialog: dialog
    readonly property alias session: chat
    readonly property bool localMode: true
    readonly property string language: "ru"
    readonly property var labels: ({
        context: "Контекст",
        contextDetails: "Подробности",
        compact: "Сжать контекст",
        compactQuestion: "Сжать контекст?",
        compactHint: "Сжатие запустит агента",
        forget: "Сбросить память",
        forgetQuestion: "Сбросить память?",
        forgetHint: "Начнётся новая сессия",
        tokens: "Токенов в контексте",
        threshold: "Рабочий порог",
        window: "Окно модели",
        input: "Всего на входе",
        output: "Всего на выходе",
        model: "Модель",
        noUsage: "Нет данных",
        chatTurnCompact: "Сжимает контекст",
        close: "Закрыть",
        cancel: "Отмена"
    })

    QtObject {
        id: stub
        property var last: null
        property bool loading: false
        property string failure: ""
        signal loaded(bool continuation)
        signal received(var page)

        function fetch(request) {
            last = request
        }

        function refresh() {
        }
    }

    ChatSession {
        id: chat
        history: stub
        writer: stub
        monitor: stub
        receiptReader: stub
        inTurnReady: true
        live: null
        drafts: DraftStore { port: 0 }
        catalog: Catalog {
            reader: stub
            workspaceReader: stub
        }
        canSend: true
        compactWindow: 0
    }

    ContextDialog {
        id: dialog
        desk: screen
    }
    ContextButton {
        id: button
        desk: screen
        brief: false
    }

    TestCase {
        name: "ChatContext"
        when: windowShown

        function init() {
            failOnWarning(/.*/)
            chat.selected = {
                id: "a",
                model: "Model",
                hasSession: true,
                contextWindow: 1000,
                contextTokens: 800
            }
            stub.last = null
        }

        /**
         * События сервера и ответ на запрос в тестах приходят независимо.
         * Между сценариями убираем оба источника занятости и открытые окна.
         */
        function cleanup() {
            dialog.close()
            dialog.prompt.close()
            chat.live = null
            chat.action = null
            Skin.appearance = Skin.options.defaults
        }

        /**
         * Первый клик не отправляет запрос. Окно исчезает до ответа сервера,
         * а занятое на сто процентов кольцо вращается до окончания запроса.
         */
        function test_compact() {
            const ring = findChild(button, "contextRing")

            compare(chat.contextPercent, "100%")
            verify(dialog.canChange)
            mouseClick(button)
            tryCompare(dialog.prompt, "visible", true)
            verify(!dialog.visible && !stub.last)
            mouseClick(findChild(dialog.prompt.contentItem, "context-confirm"))
            verify(!dialog.prompt.visible && !dialog.visible)
            compare(stub.last.kind, "compact")
            verify(chat.compacting)
            tryVerify(() => ring.rotation > 0)
            mouseClick(button, 8, 8, Qt.RightButton)
            verify(!dialog.visible)
            chat.selected = {id: "b"}
            verify(!chat.compacting)
            tryCompare(ring, "rotation", 0)
            chat.selected = {id: "a"}
            verify(chat.compacting)
            chat.complete({error: "rejected"})
            verify(!chat.compacting)
        }

        /**
         * После подтверждения сервер может ещё показывать активное сжатие.
         * Без анимации оставляем цвет работы до снятия серверного признака.
         */
        function test_serverCompletion() {
            const ring = findChild(button, "contextRing")

            Skin.appearance = Object.assign({}, Skin.options.defaults, {motion: 0})
            mouseClick(button, 8, 8, Qt.RightButton)
            mouseClick(findChild(dialog.contentItem, "contextCompact"))
            mouseClick(findChild(dialog.prompt.contentItem, "context-confirm"))
            compare(stub.last.kind, "compact")
            chat.live = {
                chatId: "a",
                busy: true,
                compact: true
            }
            chat.complete({state: "done"})
            verify(chat.compacting)
            compare(ring.rotation, 0)
            compare(ring.tone, Skin.colors.accent)
            chat.live = null
            verify(!chat.compacting)
            compare(ring.tone, Skin.colors.warn)
        }

        /**
         * Начавшийся ход отбирает возможность менять память. Даже после
         * его завершения отправить прежнее подтверждение уже нельзя.
         */
        function test_interruptedPrompt() {
            mouseClick(button)
            verify(dialog.prompt.visible)
            chat.live = {
                chatId: "a",
                busy: true,
                compact: false
            }
            verify(!dialog.prompt.visible && !chat.compacting)
            chat.live = null
            verify(!stub.last && !dialog.prompt.visible)
        }

        /**
         * Подробности и отмена сброса оставляют сессию без изменений.
         * Сжатие в другом окне закрывает панель и блокирует повторную команду.
         */
        function test_details() {
            mouseClick(button, 8, 8, Qt.RightButton)
            tryCompare(dialog, "visible", true)
            verify(!dialog.prompt.visible)
            mouseClick(findChild(dialog.contentItem, "contextForget"))
            tryCompare(dialog.prompt, "visible", true)
            compare(dialog.prompt.action, screen.labels.forget)
            mouseClick(findChild(dialog.prompt.contentItem, "context-cancel"))
            verify(!stub.last)
            mousePress(button)
            tryCompare(dialog, "visible", true)
            mouseRelease(button)
            verify(!dialog.prompt.visible)
            chat.live = {
                chatId: "a",
                busy: true,
                compact: true
            }
            verify(!dialog.visible && chat.compacting)
            mouseClick(button)
            verify(!dialog.prompt.visible && !stub.last)
            chat.live = null
            verify(!chat.compacting)
        }
    }
}
