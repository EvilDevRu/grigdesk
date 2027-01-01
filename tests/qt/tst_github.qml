pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/github"
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "GitHub"

    readonly property var labels: new Proxy({}, {get: (obj, key) => String(key)})

    component Reader: QtObject {
        property var sent: []
        property int resets: 0

        signal received(var reply)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            resets++
        }
    }

    Component {
        id: fixture

        QtObject {
            id: app
            signal leaving()

            property bool localMode: true
            property bool online: true
            property bool settingsOpen: false
            property bool inboxEnabled: true
            property var dialog: null
            property var target: null
            readonly property var events: ({
                openInbox: target => app.target = target
            })
            readonly property var nav: ({
                labels: test.labels,
                desk: app,
                plugins: inboxEnabled ? [{id: "inbox"}] : []
            })
            readonly property var catalog: ({
                projects: [{id: "shop"}, {id: "docs"}, {id: "archive", archivedAt: 1}]
            })

            property Reader reader: Reader {}
            property Reader list: Reader {}
            property Reader watch: Reader {}
            property Reader writes: Reader {}
            readonly property var readers: ({
                inboxDetail: list,
                inboxWatch: watch
            })
            property State.Operations jobs: State.Operations {}
            property State.ChannelWriter channelWriter: State.ChannelWriter {
                registry: app.jobs
                reader: app.writes
                available: app.online
            }
            property GitHubState model: GitHubState {
                host: app
                onConfirm: (title, hint, action, callback) => app.dialog = callback
                onDismiss: app.dialog = null
            }
        }
    }

    Component {
        id: header

        Window {
            id: window

            readonly property var app: fixture.createObject(window)
            width: 296
            height: 600
            visible: true

            GitHubOverview {
                stateModel: window.app.model
                width: window.width
            }
        }
    }

    // Запрос статуса должен начинаться при входе на страницу.
    // Данные очереди приходят позже, отдельным ответом.
    function start(options = {}) {
        failOnWarning(/.*/)
        const app = createTemporaryObject(fixture, test, options)

        verify(app)
        compare(app.reader.sent.length, 1)
        compare(app.reader.sent[0].module, "github")
        return app
    }

    // Версия правила и репозиторий меняются независимо от участия в очереди.
    // Повторная загрузка той же версии должна сохранять черновик.
    function page(intake = "active", id = "12") {
        return {
            status: {
                repositoryId: id,
                connection: "connected",
                fullName: "shop/web"
            },
            channel: {
                connection: "connected",
                activationVersion: 1,
                participation: intake
            },
            project: "shop",
            taskKind: "bug",
            fingerprint: "saved"
        }
    }

    function issue(number, remaining = 1) {
        return {
            ref: "issue" + number,
            channel: "github",
            lastAt: number,
            remaining
        }
    }

    // У длинного имени статус переносится целиком на следующую строку.
    // При недоступном проекте нельзя показывать зелёную отметку доставки.
    function test_longRepository() {
        failOnWarning(/.*/)
        const view = createTemporaryObject(header, test)
        const data = page()

        data.status.fullName = "shop/" + "a".repeat(98)
        data.project = "archive"
        view.app.reader.received(data)
        tryVerify(() => view.visible)
        const repo = findChild(view, "github-repository")
        const status = findChild(view, "github-status")
        const gear = findChild(view, "github-settings")
        const title = findChild(view, "github-headline")

        tryVerify(() => repo.lineCount > 1)
        verify(!repo.truncated)
        tryVerify(() => !status.truncated)
        verify(gear.mapToItem(view.contentItem, gear.width, 0).x <= view.width)
        verify(status.mapToItem(repo, 0, 0).y >= repo.height)
        verify(title.mapToItem(gear, 0, 0).y >= gear.height)
        compare(title.text, "githubNeedsRule")
        verify(!findChild(view, "github-flow").receiving)
    }

    // Ограничение касается только видимых строк. Счётчик включает
    // все требующие разбора Issues, включая вышедшие за нижнюю границу.
    function test_recentAndTarget() {
        const app = start()
        const other = Object.assign(issue(99), {channel: "telegram"})

        app.reader.received(page())
        compare(app.list.sent.length, 1)
        compare(app.list.sent[0].module, "inbox")
        compare(app.list.sent[0].kind, "list")
        compare(app.list.sent[0].preview, false)
        app.list.received({
            rows: [issue(1), other, issue(3), issue(6, 0), issue(4), issue(5), issue(2), issue(7)]
        })
        compare(app.model.recent.map(row => row.lastAt).join(), "7,6,5,4,3")
        compare(app.model.reviewCount, 6)
        verify(!app.model.partial)
        app.model.openInbox(app.model.recent[1].ref)
        compare(app.target.channel, "github")
        compare(app.target.ref, "issue6")
        app.model.openInbox()
        compare(app.target.ref, "")
        compare(app.writes.sent.length, 0)
    }

    // При неполной выдаче оставляем известные строки. Ошибка чтения списка
    // не должна блокировать правило или управление приёмом.
    function test_incompleteList() {
        const app = start()

        app.reader.received(page("deactivated"))
        app.list.received({rows: [issue(1)], truncated: true})
        verify(app.model.partial)
        compare(app.model.recent.length, 1)

        app.reader.received(page("deactivated"))
        app.list.received({rows: [], partial: true})
        verify(app.model.partial)
        compare(app.model.recent.length, 0)

        app.reader.received(page("deactivated"))
        app.list.received({error: "offline"})
        compare(app.model.listFailure, "offline")
        compare(app.model.reviewCount, 0)
        verify(app.model.editable)
        verify(app.model.canSwitch)

        app.reader.received(page())
        app.list.received({rows: []})
        verify(!app.model.partial)
        compare(app.model.listFailure, "")
        verify(!app.model.listing)
    }

    // До активации и при отключённых «Входящих» не читаем общую очередь.
    // Отключение во время запроса исключает возвращение прежних строк.
    function test_queueAvailability() {
        const app = start()

        app.reader.received(page("never_activated"))
        compare(app.list.sent.length, 0)
        verify(app.model.canSwitch)

        app.inboxEnabled = false
        app.reader.received(page())
        compare(app.list.sent.length, 0)
        verify(!app.model.canSwitch)
        verify(app.model.editable)

        app.inboxEnabled = true
        app.reader.received(page())
        app.list.received({rows: [issue(1)]})
        compare(app.model.recent.length, 1)
        app.reader.received(page())
        app.inboxEnabled = false
        app.list.received({rows: [issue(2)]})
        verify(!app.model.listing)
        compare(app.model.recent.length, 0)
    }

    // События о новых Issues не меняют недописанное правило.
    // При смене репозитория убираем и черновик, и прежние обращения.
    function test_refreshAndLeave() {
        const app = start()

        app.reader.received(page())
        app.list.received({rows: [issue(1)]})
        app.model.taskKind = "wish"
        verify(app.model.canSave)
        verify(!app.model.canSwitch)
        app.watch.received({changed: true})
        tryVerify(() => app.reader.sent.length === 2)
        app.reader.received(page())
        compare(app.model.taskKind, "wish")
        compare(app.model.recent.length, 1)
        app.reader.received(page("active", "13"))
        compare(app.model.taskKind, "bug")
        compare(app.model.message, "githubChanged")
        compare(app.model.recent.length, 0)

        const resets = app.list.resets
        app.leaving()
        verify(app.list.resets > resets)
        app.list.received({rows: [issue(2)]})
        compare(app.model.recent.length, 0)
        compare(app.writes.sent.length, 0)
    }

    // Сохраняем версию отрисованной формы. Конфликт возвращает новое правило
    // в редактор и оставляет сообщение о необходимости проверить выбор.
    function test_ruleWriteConflict() {
        const app = start()

        app.reader.received(page())
        app.model.taskKind = "wish"
        app.model.save()
        compare(app.writes.sent[0].expectedPolicyFingerprint, "saved")
        compare(app.writes.sent[0].project, "shop")
        compare(app.writes.sent[0].taskKind, "wish")

        app.writes.received({error: "githubChanged"})
        app.reader.received(Object.assign(page(), {project: "docs", fingerprint: "newer"}))
        compare(app.model.message, "githubChanged")
        compare(app.model.project, "docs")
        compare(app.model.taskKind, "bug")
        compare(app.writes.sent.length, 1)
    }

    // Подтверждённое сервером правило остаётся в форме при ошибке чтения.
    // После ошибки недоступны запись и управление приёмом до новой сверки.
    function test_ruleSavedBeforeReloadFailure() {
        const app = start()

        app.reader.received(page())
        app.model.project = "docs"
        app.model.taskKind = "wish"
        app.model.save()
        verify(!!app.dialog)
        app.dialog()
        compare(app.writes.sent.length, 1)

        app.writes.received({})
        compare(app.reader.sent.length, 2)
        compare(app.model.snapshot.project, "docs")
        compare(app.model.snapshot.taskKind, "wish")
        app.reader.received({error: "offline"})

        compare(app.model.failure, "offline")
        compare(app.model.project, "docs")
        compare(app.model.taskKind, "wish")
        compare(app.model.message, "")
        verify(!app.model.dirty)
        verify(!app.model.editable)
        verify(!app.model.canSwitch)
    }

    // В момент разрыва нельзя считать снимок достоверным. После возврата
    // связи сначала проверяем подключение и только затем запрашиваем строки.
    function test_connectionLoss() {
        const app = start()

        app.reader.received(page())
        app.list.received({rows: [issue(1)]})
        app.model.switchIntake()
        verify(!!app.dialog)
        app.online = false
        compare(app.dialog, null)
        compare(app.model.recent.length, 0)
        compare(app.model.failure, "offline")
        verify(!app.model.canSwitch)
        app.online = true
        compare(app.reader.sent.length, 2)
        compare(app.list.sent.length, 1)
        app.reader.received(page())
        compare(app.list.sent.length, 2)
        compare(app.writes.sent.length, 0)
    }

    // Отсутствие проекта или ошибка правила запрещают первое включение.
    // Оператор всё равно может остановить ранее активированный приём.
    function test_ruleRequired() {
        const app = start()
        const invalid = page("never_activated")

        invalid.project = "archive"
        app.reader.received(invalid)
        verify(!app.model.ruleReady)
        verify(!app.model.canSwitch)
        app.model.switchIntake()
        compare(app.dialog, null)
        app.model.project = "docs"
        verify(app.model.canSave)
        verify(!app.model.canSwitch)

        app.reader.received(Object.assign(page(), {rulesError: "invalid", fingerprint: "", project: ""}))
        verify(!app.model.editable)
        verify(!app.model.ruleReady)
        verify(app.model.canSwitch)
        app.model.switchIntake()
        verify(!!app.dialog)
        app.dialog()
        compare(app.writes.sent[0].kind, "deactivate")
        compare(app.writes.sent[0].activationVersion, 1)
    }
}
