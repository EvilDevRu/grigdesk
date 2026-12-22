pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/inbox"
import "../../client/ui/modules/telegram"
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "Telegram"
    readonly property double forum: -1001951034501
    readonly property var labels: new Proxy({}, {get: (dictionary, key) => String(key)})

    component Reader: QtObject {
        property var sent: []
        property int resets: 0
        property int logins: 0
        signal received(var page)
        function fetch(request) {
            sent = sent.concat([request])
        }
        function reset() {
            resets++
        }
        function login(request, secret) {
            logins++
            fetch(request)
            return true
        }
    }

    // У каждого сценария изолированные очереди. Ответ можно подать после
    // ухода со страницы и проверить, что форма новой сессии его не увидит.
    Component {
        id: fixture
        QtObject {
            id: app
            property bool localMode: true
            property var labels: test.labels
            property var memory: ({})
            property State.Operations jobs: State.Operations {}
            property Reader calls: Reader {}
            property Reader section: Reader {}
            property Reader topics: Reader {}
            property Reader source: Reader {}
            property Reader tracker: Reader {}
            property Reader watch: Reader {}
            property Reader detail: Reader {}
            property State.ChannelWriter channelWriter: State.ChannelWriter {
                available: app.localMode
                registry: app.jobs
                reader: app.calls
            }
            property var readers: ({
                inboxDetail: detail,
                telegramSource: source,
                telegramTopics: topics,
                telegramTracker: tracker,
                inboxWatch: watch
            })
            property QtObject host: QtObject {
                signal leaving()
                property string page: "inbox"
                property bool dock: false
                property int frameInset: 0
                property var entry: null
                property var dialog: null
                property var nav: ({
                    desk: app,
                    labels: app.labels,
                    loading: false,
                    plugins: [{id: "inbox"}]
                })
                property var reader: app.section
            }
            property TelegramState state: TelegramState {
                host: app.host
                memory: app.memory
            }
        }
    }

    Component {
        id: inboxFixture
        Window {
            id: window
            readonly property var app: fixture.createObject(window)
            property alias screen: inbox
            width: 800
            height: 700
            visible: true

            InboxPage {
                id: inbox
                anchors.fill: parent
                page: "inbox"
                host: window.app.host
                memory: ({})
            }
        }
    }

    function model(owner = 55) {
        return {
            status: {
                bot: {botId: owner, configured: true},
                connection: "connected"
            },
            channel: {participation: "active", activationVersion: 0},
            policy: {
                projects: ["shop", "docs"],
                policyFingerprint: "v1",
                rules: [
                    {
                        project: "shop",
                        username: "helpdesk",
                        kind: "bug",
                        b24: {priority: 0},
                        agentSearch: true
                    },
                    {
                        project: "docs",
                        chatId: forum,
                        threadId: 77,
                        kind: "wish",
                        b24: {priority: 2},
                        notifyTaskCreated: true
                    }
                ]
            },
            chats: [
                {
                    id: forum,
                    username: "HelpDesk",
                    title: "Техническая поддержка",
                    isForum: true
                },
                {id: 42, title: "Частная переписка", type: "private"}
            ]
        }
    }

    function start() {
        const app = createTemporaryObject(fixture, test)
        app.section.received(model())
        app.topics.received({
            topics: [{id: 77, title: "Библиотека"}, {id: 78, title: "Доставка"}]
        })
        return app
    }

    // Ссылка по имени применима к чату целиком. Она не позволяет редактировать
    // родительское правило в строке дочерней темы или наследовать его opt-in.
    function test_inheritance() {
        const app = start()
        const state = app.state
        const menu = state.directory
        const topic = menu.addresses.find(row => row.thread === 78)

        compare(state.current.title, "Библиотека")
        compare(state.draft.value.priority, "2")
        compare(state.draft.value.kind, "wish")
        compare(menu.missing, 1)
        compare(topic.rule, null)
        compare(topic.effective.project, "shop")

        state.select(topic)
        compare(state.draft.value.project, "")
        compare(app.source.sent[app.source.sent.length - 1].threadId, 78)
        state.draft.set("project", "docs")
        verify(state.draft.valid && state.draft.dirty)
        state.changeRule("save")

        const query = app.calls.sent[0]
        compare(query.index, -1)
        compare(query.rule.chatId, forum)
        compare(query.rule.threadId, 78)
        compare(query.rule.agentSearch, undefined)
        compare(query.rule.notifyTaskCreated, false)
        compare(query.fingerprint, "v1")
    }

    // Поиск показывает цепочку родителей и соответствующую тему, затем
    // возвращает ручное сворачивание. Фильтр проекта не захватывает соседей.
    function test_filters() {
        const app = start()
        const menu = app.state.directory
        menu.expanded = {}
        menu.search = "дОсТаВкА"
        compare(menu.rows.length, 2)
        compare(menu.rows[0].chat.id, forum)
        compare(menu.rows[1].thread, 78)
        menu.search = ""
        verify(!menu.isOpen(menu.groups[0]))
        menu.project = "docs"
        compare(menu.rows.length, 2)
        compare(menu.rows[1].thread, 77)
        menu.project = ""
        menu.uncovered = true
        compare(menu.rows.length, 1)
        compare(menu.rows[0].chat.id, 42)
    }

    // Ручное имя уже известной группы ведёт к существующей строке.
    // При создании нового правила по имени сохраняется введённая сторона адреса.
    function test_name() {
        const app = start()
        const state = app.state
        state.manualRule({username: "helpdesk"}, 77)
        compare(state.current.index, 1)
        state.manualRule({username: "helpdesk"}, 81)
        compare(state.current.chat.id, forum)
        compare(state.current.thread, 81)
        state.draft.set("project", "docs")
        state.changeRule("save")

        const query = app.calls.sent[0]
        compare(query.rule.chatId, null)
        compare(query.rule.username, "helpdesk")
        compare(query.rule.threadId, 81)
    }

    // Событие во время правки не заменяет форму. Отказ по версии запрещает
    // повторную запись, пока человек не перечитает авторитетные данные.
    function test_conflict() {
        const app = start()
        const state = app.state
        state.draft.set("kind", "bug")
        app.watch.received({changed: true})
        verify(state.refreshDue)
        state.changeRule("save")
        verify(app.jobs.busy)
        app.calls.received({error: "tgChanged"})
        verify(!app.jobs.busy)
        verify(state.conflict)
        verify(!state.editable)
        compare(state.draft.value.kind, "bug")
        compare(app.section.sent.length, 1)
        compare(app.calls.sent.length, 1)
        state.changeRule("save")
        compare(app.calls.sent.length, 1)
    }

    // Потеря связи блокирует запись, сохраняя поля. После восстановления
    // повторное чтение может обнаружить конфликт и не должно снять его само.
    function test_outage() {
        const app = start()
        const state = app.state
        state.draft.set("kind", "bug")
        app.channelWriter.available = false
        state.changeRule("save")
        state.submit("confirm", {}, "012345")
        compare(app.calls.sent.length, 0)
        verify(!state.writable)
        verify(!app.channelWriter.submit({module: "inbox"}))
        app.channelWriter.available = true
        verify(state.loading)
        compare(app.watch.sent.length, 2)

        const changed = model()
        changed.policy.policyFingerprint = "v2"
        app.section.received(changed)
        verify(state.conflict)
        app.section.received(changed)
        verify(state.conflict)
        verify(!state.editable)
        compare(state.draft.value.kind, "bug")
    }

    // Сброс ридера входа проходит без received. Запись должна завершиться,
    // а после подключения Telegram перечитает данные без повторной отправки.
    function test_secretOutage() {
        const app = start()
        const writer = app.channelWriter
        const state = app.state
        const results = []

        writer.finished.connect((query, result) => {
            results.push({
                query,
                result
            })
        })

        state.submit("confirm", {}, "012345")
        compare(app.calls.logins, 1)
        verify(writer.running)
        verify(app.jobs.busy)
        app.localMode = false

        compare(writer.running, false)
        compare(writer.pending, null)
        compare(writer.storage, null)
        verify(!app.jobs.busy)
        compare(app.calls.resets, 1)
        compare(results.length, 1)
        compare(results[0].query.kind, "confirm")
        compare(results[0].result.error, "expired")
        compare(state.message, "expired")
        verify(!state.writable)

        const reads = app.section.sent.length

        app.localMode = true
        compare(app.section.sent.length, reads + 1)
        app.section.received(model())
        verify(state.writable)
        compare(app.calls.sent.length, 1)
    }

    // Потеря связи после ухода с экрана снимает запись с очереди,
    // сохраняя неподтверждённый черновик правила в памяти страницы.
    function test_saveOutageAfterLeaving() {
        const app = start()
        const writer = app.channelWriter

        app.state.draft.set("kind", "bug")
        app.state.changeRule("save")
        app.host.leaving()
        compare(writer.storage, app.memory)
        verify(!!app.memory.draft)

        app.localMode = false
        compare(writer.storage, null)
        verify(!writer.running)
        compare(app.memory.draft.value.kind, "bug")
        compare(app.calls.sent.length, 1)
    }

    // Открытая карточка показывает неопределённый результат создания задачи.
    // Восстановление связи само по себе не разрешает повтор из этой карточки.
    function test_inboxTaskOutage() {
        const window = createTemporaryObject(inboxFixture, test)
        verify(window)

        const app = window.app
        const writer = app.channelWriter
        const screen = window.screen
        const details = screen.model
        app.state.leave()
        details.open({ref: "card"})
        const page = {
            judging: "card",
            rows: [{
                ref: "card",
                title: "Тема",
                remaining: 1,
                total: 1,
                channel: "telegram",
                label: "Telegram",
                project: "shop",
                files: false,
                lastAt: 1
            }],
            item: {
                ref: "card",
                revision: "v1",
                channel: {
                    id: "telegram",
                    label: "Telegram"
                },
                source: {title: "Тема"},
                messages: [{
                    messageRef: "a",
                    text: "Запрос",
                    occurredAt: 1
                }]
            }
        }
        app.section.received(page)
        verify(!details.blocked)
        verify(!screen.dialog)
        verify(findChild(screen, "inbox-analyzing").visible)

        verify(writer.submit({
            module: "inbox",
            kind: "task",
            ref: "card"
        }))
        app.localMode = false
        compare(details.failure, "inboxUncertain")
        verify(!findChild(screen, "inbox-analyzing").visible)
        const warning = findChild(screen, "inbox-warning")
        verify(warning.visible)
        compare(warning.text, "inboxUncertain")

        app.localMode = true
        app.section.received(page)
        verify(details.blocked)
        verify(!findChild(screen, "inbox-task").enabled)
        verify(!writer.running)
        compare(app.calls.sent.length, 1)
    }

    // У другого бота может совпадать идентификатор группы и версия правил.
    // Ни введённые поля, ни старые темы, ни фильтры переносить нельзя.
    function test_switchAccount() {
        const app = start()
        const state = app.state
        state.directory.search = "Доставка"
        state.draft.set("kind", "bug")
        app.source.received({feed: {items: [{ref: "old", messages: []}]}})
        let resets = 0
        state.resetSecrets.connect(() => resets++)

        app.section.received(model(56))
        compare(resets, 1)
        compare(state.directory.search, "")
        compare(state.memory.botId, 56)
        compare(state.draft.value.kind, "wish")
        verify(!state.draft.dirty)
        compare(state.topics[String(forum)], undefined)
        compare(state.feed, null)
        compare(app.source.sent[app.source.sent.length - 1].botId, 56)
    }

    // При вводе публичного имени старый чат может ещё не быть в архиве.
    // Перечитывание очереди не должно внезапно выбрать другое правило.
    function test_refreshManual() {
        const app = start()
        const state = app.state
        state.manualRule({username: "support"}, 0)
        state.reload()
        state.changeRule("remove")
        compare(app.calls.sent.length, 0)

        app.section.received(model())
        compare(state.current.title, "@support")
        compare(state.current.index, -1)
        compare(state.pane, "rule")
        verify(!state.reading)
        state.draft.set("project", "docs")
        state.draft.set("automatic", true)
        state.draft.daily = "101"
        state.changeRule("save")
        compare(app.calls.sent.length, 0)
    }

    // Правка уведомлений не округляет серверную вероятность, даже если
    // форма показывает процент с меньшим числом знаков после запятой.
    function test_confidencePrecision() {
        const app = start()
        const original = 0.72345678901234
        const snapshot = model()
        snapshot.policy.rules[1].autoTask = {
            enabled: true,
            minConfidence: original,
            maxPerDay: 4
        }
        app.section.received(snapshot)
        app.state.draft.set("notify", false)
        app.state.changeRule("save")
        compare(app.calls.sent[0].rule.autoTask.minConfidence, original)
    }

    // Проверяем числа на границах, в том числе запятую русской клавиатуры.
    // Переключатель не теряет сохранённый лимит и нулевой приоритет.
    function test_limits() {
        const app = start()
        const state = app.state
        state.select(state.directory.groups[0])
        const draft = state.draft
        compare(draft.value.priority, "0")
        draft.set("automatic", true)
        draft.confidence = "75,5"
        draft.daily = "0"
        verify(draft.valid)
        compare(draft.serialize().autoTask.minConfidence, 0.755)
        compare(draft.serialize().autoTask.maxPerDay, 0)
        draft.daily = "101"
        verify(!draft.valid)
        draft.daily = "100"
        draft.confidence = "100.1"
        verify(!draft.valid)
        draft.confidence = ""
        verify(!draft.valid)
        draft.set("automatic", false)
        verify(draft.valid)
        compare(draft.serialize().autoTask.maxPerDay, 10)
    }

    // Уход во время сохранения не прерывает запрос. После подтверждения
    // форма не должна восстановить уже принятый черновик как новый.
    function test_leave() {
        const app = start()
        app.state.draft.set("kind", "bug")
        app.state.changeRule("save")
        app.host.leaving()
        verify(app.jobs.busy)
        verify(!!app.memory.draft)
        compare(app.topics.resets, 2)
        app.calls.received({})
        verify(!app.jobs.busy)
        compare(app.memory.draft, null)
        compare(app.section.sent.length, 1)
    }

    // Проверочный код передаётся только отдельным аргументом. Ожидающий
    // запрос и память страницы содержат только идентификаторы операции.
    function test_secret() {
        const app = start()
        app.state.submit("confirm", {}, "012345")
        compare(app.calls.logins, 1)
        verify(!JSON.stringify(app.channelWriter.pending).includes("012345"))
        app.host.leaving()
        verify(!JSON.stringify(app.memory).includes("012345"))
        app.calls.received({})
    }
}
