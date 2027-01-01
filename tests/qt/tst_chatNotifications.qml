pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats
import "../../client/ui/theme"

Item {
    id: screen

    width: 900
    height: 600

    QtObject {
        id: channel
        signal received(var page)
        property var rows: []
        property var sent: []
        property string copied: ""

        function copy(text) {
            copied = text
        }

        function reset() {
            sent = []
        }

        function fetch(query) {
            if (query.kind === "waiting") {
                received({rows})
            } else {
                sent = sent.concat([query])
            }
        }
    }

    Chats.ChatRequests {
        id: requests
        reader: channel
        markdown: QtObject {
            function highlightCode(document, language, light) {
                return language
            }
        }
        port: 9000
        active: true
    }

    Chats.ChatNotifications {
        id: alerts
        anchors.fill: parent
        requests: requests
        barHeight: 41
        showToasts: !panel.visible
        onOpenChat: (row, key) => {
            inlinePanel.chatId = row.id
            inlinePanel.show(key)
        }
        labels: new Proxy({
            requestPosition: "Запрос {current} из {total}",
            requestProgress: "Заполнено {current} из {total}",
            requestOther: "Свой вариант",
            requestSshCommand: "Выполнить SSH-команду?",
            requestAllow: "Разрешить",
            requestAllowOnce: "Разрешить один раз",
            requestDeny: "Запретить",
            requestCopyCommand: "Скопировать команду",
            requestReviewCommand: "Проверить команду",
            send: "Отправить",
            cancel: "Отмена"
        }, {get: (values, key) => values[key] || String(key)})
        catalog: QtObject {
            function chatLabel(chat, fallback) {
                return chat.title || fallback
            }
        }
    }

    Item {
        id: conversationSection
        anchors.fill: parent

        Chats.ChatRequestPanel {
            id: inlinePanel
            width: screen.width - 32
            height: Math.min(implicitHeight, screen.height * 0.53)
            requests: requests
            chatId: ""
            labels: alerts.labels
            conversationVisible: conversationSection.visible
        }
    }

    TestCase {
        name: "ChatNotifications"
        when: windowShown

        /**
         * Возвращаем исходный размер и пустую очередь, чтобы прошлый запрос
         * или положение панели не меняли следующую проверку.
         */
        function init() {
            failOnWarning(/.*/)
            inlinePanel.chatId = ""
            conversationSection.visible = true
            screen.width = 900
            screen.height = 600
            channel.rows = []
            channel.copied = ""
            requests.restart()
        }

        function cleanup() {
            alerts.panel.close()
            tryCompare(alerts.panel, "visible", false)
            Skin.touch = Qt.platform.os === "android"
        }

        function publish(data) {
            channel.rows = [Object.assign({
                pid: "a",
                version: "1",
                chatKey: "chat",
                chatTitle: "Пример",
                details: ""
            }, data)]
            requests.refresh()
            wait(20)
        }

        function control(name) {
            const item = findChild(alerts.panel.contentItem, name)
            verify(item && item.visible, name)
            return item
        }

        function inChat(name) {
            const item = findChild(inlinePanel, name)
            verify(item && item.visible, name)
            return item
        }

        /**
         * Выбранный чат сохраняет запрос над полем ввода, даже если его раздел скрыт.
         * Тост исчезает, когда пользователь возвращается к видимой переписке.
         */
        function test_hiddenConversationKeepsToast() {
            inlinePanel.chatId = "chat"
            conversationSection.visible = false
            publish({kind: "permission", details: "pwd"})

            compare(inlinePanel.current.chatKey, "chat")
            compare(requests.queue.toasts.length, 1)

            conversationSection.visible = true
            tryCompare(inlinePanel, "visible", true)
            compare(requests.queue.toasts.length, 0)
        }

        /**
         * Переход на запрос из списка чатов работает и после скрытия тоста.
         * Ответ принадлежит его версии, а события соседнего чата не сбивают ввод.
         */
        function test_answerInConversation() {
            publish({
                kind: "question",
                structured: true,
                actions: ["accept", "cancel"],
                questions: [{key: "q", question: "Задача", inputType: "text", required: true}]
            })
            requests.queue.dismissAll()
            inlinePanel.chatId = "other"
            verify(!inlinePanel.visible)
            inlinePanel.chatId = "chat"
            tryVerify(() => inlinePanel.visible)
            verify(!inChat("inline-requestSubmit").enabled)
            const field = inChat("inline-requestText-0")
            field.text = "Ответ"
            channel.rows = channel.rows.concat([{
                pid: "b", version: "2", kind: "permission", chatKey: "other", details: "pwd"
            }])
            requests.refresh()
            compare(inChat("inline-requestText-0"), field)
            compare(field.text, "Ответ")
            compare(requests.queue.toasts.length, 1)
            mouseClick(inChat("foldRequest"))
            verify(!field.visible)
            compare(channel.sent.length, 0)
            inlinePanel.chatId = "other"
            compare(inChat("inline-requestBody").text, "pwd")
            verify(!findChild(inlinePanel, "inline-requestSubmit"))
            inlinePanel.chatId = "chat"
            waitForRendering(inlinePanel)
            compare(inChat("inline-requestText-0").text, "Ответ")
            mouseClick(inChat("inline-requestSubmit"))
            compare(channel.sent.length, 1)
            compare(channel.sent[0].requestId, "a")
            compare(channel.sent[0].reply, {
                action: "accept", expectedVersion: "1", answers: [{key: "q", value: "Ответ"}]
            })
            verify(!inChat("inline-requestSubmit").enabled)
            channel.rows = channel.rows.slice(1)
            channel.received({})
            verify(!inlinePanel.visible)
            compare(requests.queue.items.length, 1)
        }

        /**
         * Разные версии одного запроса не делят текст и разрешения. Когда решение
         * пришло с другого устройства, на экране остаётся только актуальная форма.
         */
        function test_requestNavigation() {
            inlinePanel.chatId = "chat"
            publish({kind: "question", acceptsText: true, questions: [{question: "Текст"}]})
            compare(requests.queue.toasts.length, 0)
            inChat("inline-requestText-0").text = "Старый ответ"
            channel.rows = channel.rows.concat([{
                pid: "b", version: "2", kind: "permission", chatKey: "chat", details: "pwd"
            }])
            requests.refresh()
            waitForRendering(inlinePanel)
            compare(inChat("requestPosition").text, "Запрос 1 из 2")
            mouseClick(inChat("nextRequest"))
            compare(inChat("requestPosition").text, "Запрос 2 из 2")
            compare(inChat("inline-requestBody").text, "pwd")
            mouseClick(inChat("previousRequest"))
            compare(inChat("inline-requestText-0").text, "Старый ответ")
            channel.rows[0].version = "3"
            requests.refresh()
            compare(inChat("inline-requestText-0").text, "")
            verify(!inChat("inline-requestSubmit").enabled)
            channel.rows = channel.rows.slice(1)
            requests.refresh()
            waitForRendering(inlinePanel)
            compare(channel.sent.length, 0)
            mouseClick(inChat("inline-allow-b"))
            compare(channel.sent.length, 1)
            compare(channel.sent[0].requestId, "b")
            compare(channel.sent[0].reply, {allow: true, expectedVersion: "2"})
        }

        /**
         * Из подробностей открываем второй запрос, хотя первый ещё не решён.
         * Одновременно открытые формы видят и выбор, и ввод с клавиатуры.
         */
        function test_jumpWithDraft() {
            publish({kind: "permission", details: "pwd"})
            channel.rows = channel.rows.concat([{
                pid: "b", version: "2", kind: "question", chatKey: "chat", acceptsText: true,
                questions: [{question: "Сборка", options: [{label: "Выпуск"}]}]
            }])
            requests.refresh()
            alerts.show(requests.queue.items[1])
            tryCompare(alerts.panel, "visible", true)
            waitForRendering(alerts.panel.contentItem)
            verify(!findChild(alerts.panel.contentItem, "requestText-0").visible)
            mouseClick(control("requestOther-0"))
            const text = control("requestText-0")
            tryCompare(text, "activeFocus", true)
            keyClick(Qt.Key_A)
            keyClick(Qt.Key_B)
            compare(text.text, "ab")
            mouseClick(control("requestChat"))
            tryCompare(alerts.panel, "visible", false)
            compare(inlinePanel.index, 1)
            compare(channel.sent.length, 0)
            compare(inChat("inline-requestText-0").text, "ab")
            alerts.show(requests.queue.items[1])
            waitForRendering(alerts.panel.contentItem)
            compare(control("requestText-0").text, "ab")
            mouseClick(control("requestOption-0-0"))
            verify(!findChild(inlinePanel, "inline-requestText-0").visible)
            verify(inChat("inline-requestOption-0-0").selected)
            mouseClick(control("requestOther-0"))
            compare(inChat("inline-requestText-0").text, "ab")
            mouseClick(control("requestOption-0-0"))
            alerts.panel.close()
            tryCompare(alerts.panel, "visible", false)
            mouseClick(inChat("inline-requestSubmit"))
            compare(channel.sent.length, 1)
            compare(channel.sent[0].requestId, "b")
            compare(channel.sent[0].reply.answers[0].selected, ["Выпуск"])
            compare(channel.sent[0].reply.answers[0].text, "")
            channel.rows = channel.rows.slice(0, 1)
            channel.received({})
            compare(requests.drafts.size, 0)
            compare(inChat("inline-requestBody").text, "pwd")
        }

        /**
         * Короткая карточка SSH ведёт к проверке адреса и команды. В чате
         * доступно то же решение, повторное нажатие не создаёт второй запрос.
         */
        function test_sshApproval() {
            const tab = "dev / web · 2"
            const destination = "root@localhost:22"
            const details = "pwd && echo '<b>test</b>'"

            publish({
                kind: "ssh",
                tool: "SSH",
                version: "a",
                tab,
                destination,
                details
            })

            const toast = findChild(alerts, "toast-a")

            verify(!findChild(toast, "toast-allow-a").visible)
            compare(toast.message, [destination, tab, details].join("\n"))
            mouseClick(findChild(toast, "toast-inspect-a"))
            tryCompare(alerts.panel, "visible", true)
            waitForRendering(alerts.panel.contentItem)
            compare(control("requestDestination").text, destination)
            compare(control("requestTab").text, tab)
            compare(control("requestBody").text, details)
            verify(control("detail-deny-a").enabled)
            verify(control("detail-allow-a").enabled)

            mouseClick(control("requestChat"))
            tryCompare(alerts.panel, "visible", false)
            waitForRendering(inlinePanel)
            compare(channel.sent.length, 0)
            compare(inChat("inline-requestDestination").text, destination)
            compare(inChat("inline-requestTab").text, tab)
            compare(inChat("inline-requestBody").textFormat, Text.PlainText)
            compare(inChat("inline-requestBody").text, details)
            mouseClick(inChat("inline-allow-a"))
            verify(!inChat("inline-deny-a").enabled)
            compare(channel.sent.length, 1)
            compare(channel.sent[0].requestId, "a")
            compare(channel.sent[0].reply, {
                origin: "ssh",
                allow: true,
                expectedVersion: "a"
            })
            channel.rows = []
            channel.received({})
            tryCompare(inlinePanel, "visible", false)
        }

        /**
         * В маленьком окне кнопки не должны уехать вместе с концом документа.
         * Даже при выделенном фрагменте действие копирует всю исходную команду.
         */
        function test_longSshApproval() {
            screen.width = 320
            screen.height = 340
            Skin.touch = true
            const details = "node <<'NODE'\n" + "  console.log('<test>')\n".repeat(40) + "NODE\n"
            const entry = {
                kind: "ssh",
                tool: "SSH",
                tab: "atlas / web · 2",
                version: "a",
                destination: "deploy@staging.example.org:22",
                details
            }

            publish(entry)
            const inspect = findChild(alerts, "toast-inspect-a")
            compare(inspect.text, alerts.labels.requestReviewCommand)
            mouseClick(inspect)
            tryCompare(alerts.panel, "visible", true)
            waitForRendering(alerts.panel.contentItem)
            const popup = control("requestDetailsScroll")
            const approve = control("detail-allow-a")
            const buttonY = approve.mapToItem(null, 0, 0).y

            verify(popup.contentHeight > popup.height)
            verify(popup.mapToItem(null, 0, popup.height).y <= buttonY)
            verify(buttonY + approve.height <= screen.height)
            popup.contentY = popup.contentHeight - popup.height
            compare(approve.mapToItem(null, 0, 0).y, buttonY)
            mouseClick(control("requestCopy"))
            compare(channel.copied, details)
            mouseClick(control("requestChat"))
            tryCompare(alerts.panel, "visible", false)
            waitForRendering(inlinePanel)

            const scroll = inChat("requestScroll")
            const code = inChat("inline-requestBody")
            const address = inChat("inline-requestDestination")
            const deny = inChat("inline-deny-a")
            const top = address.mapToItem(inlinePanel, 0, 0).y
            const bottom = deny.mapToItem(inlinePanel, 0, 0).y

            compare(scroll.contentY, 0)
            verify(code.readOnly && code.selectByMouse)
            verify(scroll.height >= code.cursorRectangle.height)
            verify(address.mapToItem(scroll, 0, address.height).y <= 0)
            verify(scroll.mapToItem(inlinePanel, 0, scroll.height).y <= bottom)
            verify(bottom + deny.height <= inlinePanel.height)
            const firstLine = code.cursorRectangle.height / 2
            mouseDrag(code, 1, firstLine, code.positionToRectangle(4).x, 0, Qt.LeftButton)
            compare(code.selectedText, "node")
            code.forceActiveFocus()
            keyClick(Qt.Key_PageDown)
            verify(scroll.contentY > 0)
            keyClick(Qt.Key_End)
            compare(scroll.contentY, scroll.contentHeight - scroll.height)
            compare(address.mapToItem(inlinePanel, 0, 0).y, top)
            compare(deny.mapToItem(inlinePanel, 0, 0).y, bottom)
            compare(code.selectedText, "node")
            channel.copied = ""
            mouseClick(inChat("inline-requestCopy"))
            compare(channel.copied, details)
            compare(channel.sent.length, 0)

            // Сверка той же версии оставляет позицию, новая команда начинается с первой строки.
            requests.refresh()
            compare(inChat("requestScroll"), scroll)
            verify(scroll.contentY > 0)
            publish(Object.assign({}, entry, {pid: "b", version: "b", details: "pwd"}))
            compare(inChat("requestScroll").contentY, 0)
            compare(inChat("inline-requestBody").text, "pwd")
            mouseClick(inChat("inline-deny-b"))
            compare(channel.sent.length, 1)
            compare(channel.sent[0].reply, {origin: "ssh", allow: false, expectedVersion: "b"})
        }

        /**
         * Номера относятся к исходным строкам, даже если первая перенеслась несколько раз.
         * Длинный адрес прокручивается отдельно и не отнимает место у кнопок.
         */
        function test_sshCommandLines() {
            inlinePanel.chatId = "chat"
            const first = "echo " + "file-name".repeat(7)
            const details = first + "\r\n" + "  echo '<test>'\r\n".repeat(350) + "pwd"

            publish({
                kind: "ssh",
                tool: "SSH",
                version: "a",
                tab: "atlas / web · 2",
                destination: "deploy@staging.example.org:22",
                details
            })
            const code = inChat("inline-requestBody")
            const start = first.length + 1
            compare(inChat("inline-commandLine-2").y, code.positionToRectangle(start).y)

            screen.width = 320
            waitForRendering(inlinePanel)
            const second = inChat("inline-commandLine-2")
            verify(second.y > 2 * code.cursorRectangle.height)
            compare(second.y, code.positionToRectangle(start).y)
            code.forceActiveFocus()
            keyClick(Qt.Key_End)
            const last = inChat("inline-commandLine-352")
            compare(last.y, code.positionToRectangle(code.length - 3).y)
            mouseClick(inChat("inline-requestCopy"))
            compare(channel.copied, details)

            screen.height = 340
            Skin.touch = true
            publish({
                kind: "ssh",
                tool: "SSH",
                pid: "b",
                version: "b",
                tab: "atlas / " + "Длинное имя вкладки ".repeat(4),
                destination: "preview@primary.staging.application.example.org:2222",
                details
            })
            const connection = inChat("inline-requestConnection")
            const allow = inChat("inline-allow-b")
            const scroll = inChat("requestScroll")

            verify(connection.height > 0 && connection.contentHeight > connection.height)
            connection.contentY = connection.contentHeight - connection.height
            verify(inChat("inline-requestTab").mapToItem(scroll, 0, 0).y < 0)
            verify(scroll.height >= inChat("inline-requestBody").cursorRectangle.height)
            verify(allow.mapToItem(inlinePanel, 0, allow.height).y <= inlinePanel.height)
            compare(channel.sent.length, 0)
        }

        /**
         * Даже в самом узком окне кнопки входят в границы тоста.
         * Раскрытие многострочной команды показывает её целиком без решения.
         */
        function test_longAction() {
            screen.width = 320
            screen.height = 340
            tryCompare(screen.Window.window, "width", 320)
            const details = "<b>command</b>\n" + "echo long\n".repeat(90)
            publish({kind: "permission", details})
            const toast = findChild(alerts, "toast-a")
            const inspect = findChild(toast, "toast-inspect-a")
            const deny = findChild(toast, "toast-deny-a")
            const allow = findChild(toast, "toast-allow-a")

            verify(toast.visible && toast.height < screen.height - alerts.topInset)
            verify(inspect.mapToItem(toast, inspect.width, 0).x <= deny.mapToItem(toast, 0, 0).x)
            verify(allow.mapToItem(toast, allow.width, 0).x <= toast.width)
            mouseClick(inspect)
            tryCompare(alerts.panel, "visible", true)
            const body = control("requestBody")
            compare(body.textFormat, Text.PlainText)
            compare(body.text, details)
            verify(body.height > alerts.panel.height)
            verify(alerts.panel.height + alerts.panel.y <= screen.height)
            mouseClick(control("requestChat"))
            tryCompare(alerts.panel, "visible", false)
            waitForRendering(inlinePanel)
            const scroll = inChat("requestScroll")
            compare(inChat("inline-requestBody").text, details)
            verify(scroll.contentHeight > scroll.height)
            scroll.contentY = scroll.contentHeight - scroll.height
            const denyHere = inChat("inline-deny-a")
            verify(denyHere.mapToItem(scroll, 0, denyHere.height).y <= scroll.height)
            compare(channel.sent.length, 0)
        }

        /**
         * Анкета остаётся привязана к показанной версии при повторном
         * чтении. Собственный текст замещает выбранный вариант.
         */
        function test_formKeepsText() {
            publish({
                kind: "question",
                structured: true,
                actions: ["accept", "cancel"],
                questions: [
                    {
                        key: "q",
                        question: "Сборка",
                        required: true,
                        inputType: "choice-or-text",
                        options: [{label: "Пример", value: "test"}]
                    },
                    {
                        key: "b",
                        question: "Запуск",
                        required: true,
                        inputType: "boolean"
                    }
                ]
            })
            mouseClick(findChild(alerts, "toast-inspect-a"))
            tryCompare(alerts.panel, "visible", true)
            waitForRendering(alerts.panel.contentItem)
            compare(control("requestProgress").text, "Заполнено 0 из 2")
            compare(control("requestOption-0-0").Accessible.role, Accessible.RadioButton)
            mouseClick(control("requestOption-0-0"))
            compare(control("requestProgress").text, "Заполнено 1 из 2")
            verify(!control("requestSubmit").enabled)
            mouseClick(control("requestOther-0"))
            verify(!control("requestOption-0-0").selected)
            compare(control("requestProgress").text, "Заполнено 0 из 2")
            control("requestText-0").text = "  выпуск  "
            requests.refresh()
            waitForRendering(alerts.panel.contentItem)
            compare(control("requestText-0").text.trim(), "выпуск")
            mouseClick(control("requestOption-1-1"))
            compare(control("requestProgress").text, "Заполнено 2 из 2")
            verify(control("requestSubmit").enabled)
            mouseClick(control("requestSubmit"))
            compare(channel.sent.length, 1)
            compare(channel.sent[0].reply.answers, [{key: "q", value: "выпуск"}, {key: "b", value: false}])
        }

        /**
         * Один ответ с двумя отметками считается одним заполненным вопросом.
         * На узком экране анкета прокручивается между заголовком и кнопками.
         */
        function test_longForm() {
            screen.width = 320
            screen.height = 508
            inlinePanel.chatId = "chat"
            publish({
                kind: "question",
                structured: true,
                actions: ["accept", "cancel"],
                questions: [
                    {
                        key: "platform",
                        question: "Система",
                        inputType: "choice-or-text",
                        options: [{label: "Linux"}, {label: "Windows"}],
                        required: true
                    },
                    {
                        key: "steps",
                        question: "Проверки",
                        inputType: "multi-choice",
                        options: [{label: "Установка"}, {label: "Запуск"}],
                        required: true
                    },
                    {
                        key: "copies",
                        question: "Количество копий",
                        inputType: "integer",
                        required: false
                    }
                ]
            })
            compare(inChat("inline-requestNumber-2").text, "3")
            const scroll = inChat("requestScroll")
            const submit = inChat("inline-requestSubmit")
            const progress = inChat("inline-requestProgress")
            const buttonY = submit.mapToItem(inlinePanel, 0, 0).y

            verify(scroll.contentHeight > scroll.height)
            verify(scroll.mapToItem(inlinePanel, 0, scroll.height).y <= buttonY)
            verify(buttonY + submit.height <= inlinePanel.height)
            verify(submit.mapToItem(inlinePanel, submit.width, 0).x <= inlinePanel.width)
            mouseClick(inChat("inline-requestOther-0"))
            const editor = inChat("inline-requestText-0")

            tryCompare(editor, "activeFocus", true)
            tryVerify(() => scroll.contentY > 0)
            tryVerify(() => editor.mapToItem(scroll, 0, editor.height).y <= scroll.height + 1)
            keyClick(Qt.Key_X)
            compare(progress.text, "Заполнено 1 из 3")
            scroll.contentY = scroll.contentHeight - scroll.height
            waitForRendering(inlinePanel)
            mouseClick(inChat("inline-requestOption-1-0"))
            mouseClick(inChat("inline-requestOption-1-1"))
            compare(progress.text, "Заполнено 2 из 3")
            verify(submit.enabled)
            inChat("inline-requestText-2").text = "1.5"
            verify(!submit.enabled)
            compare(progress.text, "Заполнено 2 из 3")
            inChat("inline-requestText-2").text = "0"
            compare(progress.text, "Заполнено 3 из 3")
            compare(submit.mapToItem(inlinePanel, 0, 0).y, buttonY)
            mouseClick(submit)
            compare(channel.sent.length, 1)
            compare(channel.sent[0].reply.answers, [
                {
                    key: "platform",
                    value: "x"
                },
                {
                    key: "steps",
                    value: ["Установка", "Запуск"]
                },
                {
                    key: "copies",
                    value: 0
                }
            ])
        }

        /**
         * В подробностях из колокольчика длинная анкета тоже ограничена окном.
         * Отмена остаётся видимой при прокрутке и не отправляет черновик.
         */
        function test_popupFooter() {
            screen.width = 320
            screen.height = 340
            publish({
                kind: "question",
                structured: true,
                actions: ["accept", "decline"],
                questions: [{
                    key: "title",
                    question: "Название",
                    inputType: "text",
                    required: true
                }, {
                    key: "note",
                    question: "Примечание",
                    hint: "Описание поля\n".repeat(12),
                    inputType: "text"
                }]
            })
            alerts.show(requests.queue.items[0])
            tryCompare(alerts.panel, "visible", true)
            waitForRendering(alerts.panel.contentItem)
            const scroll = control("requestDetailsScroll")
            const cancel = control("requestCancel")
            const top = cancel.mapToItem(null, 0, 0).y

            verify(scroll.contentHeight > scroll.height)
            verify(scroll.mapToItem(null, 0, scroll.height).y <= top)
            verify(top + cancel.height <= screen.height)
            control("requestText-0").text = "Черновик"
            scroll.contentY = scroll.contentHeight - scroll.height
            waitForRendering(alerts.panel.contentItem)
            compare(cancel.mapToItem(null, 0, 0).y, top)
            mouseClick(cancel)
            compare(channel.sent.length, 1)
            compare(channel.sent[0].reply, {
                action: "decline",
                expectedVersion: "1"
            })
        }

        /**
         * После сужения окна пояснение должно помещаться в границах кнопки.
         * Нажатие на последнюю строку выбирает только значение этого пункта.
         */
        function test_optionDescription() {
            const note = "Запустить все тесты и проверить установку приложения на чистой системе."

            inlinePanel.chatId = "chat"
            publish({
                kind: "question",
                structured: true,
                actions: ["accept"],
                questions: [{
                    key: "check",
                    question: "Как проверить сборку?",
                    inputType: "choice-or-text",
                    required: true,
                    options: [{
                        label: "Полная проверка",
                        description: note,
                        value: "all"
                    }]
                }]
            })
            const option = inChat("inline-requestOption-0-0")
            const other = inChat("inline-requestOther-0")
            const wide = option.height

            screen.width = 320
            tryCompare(screen.Window.window, "width", 320)
            waitForRendering(inlinePanel, 150)
            verify(option.height > wide)
            verify(option.contentItem.height >= option.contentItem.implicitHeight)
            compare(option.Accessible.name, "Полная проверка")
            compare(option.Accessible.description, note)
            verify(option.y + option.height <= other.y)
            mouseClick(option, option.width / 2, option.height - 12)
            verify(option.selected && !other.selected)
            mouseClick(inChat("inline-requestSubmit"))
            compare(channel.sent.length, 1)
            compare(channel.sent[0].reply.answers, [{
                key: "check",
                value: "all"
            }])
        }

        /**
         * Для обычной анкеты без текстового канала доступны только варианты.
         * Множественный выбор отправляет подписи и сохраняет порядок вопросов.
         */
        function test_legacy() {
            publish({
                kind: "question",
                questions: [{
                    question: "Среды",
                    multiSelect: true,
                    options: [{
                        label: "Linux",
                        description: "Версия для компьютера"
                    }, {
                        label: "Android"
                    }]
                }]
            })
            alerts.show(requests.queue.items[0])
            tryCompare(alerts.panel, "visible", true)
            waitForRendering(alerts.panel.contentItem)
            verify(!findChild(alerts.panel.contentItem, "requestText-0").visible)
            verify(!findChild(alerts.panel.contentItem, "requestOther-0").visible)
            compare(control("requestOption-0-0").Accessible.role, Accessible.CheckBox)
            mouseClick(control("requestOption-0-0"))
            mouseClick(control("requestOption-0-1"))
            verify(control("requestOption-0-0").selected && control("requestOption-0-1").selected)
            mouseClick(control("requestSubmit"))
            compare(channel.sent.length, 1)
            compare(channel.sent[0].reply.answers[0].selected, ["Linux", "Android"])
            compare(channel.sent[0].reply.action, undefined)
        }
    }
}
