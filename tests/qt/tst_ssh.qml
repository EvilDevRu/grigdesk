pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/ssh" as Remote
import "../../client/ui/components" as Controls

TestCase {
    id: test

    name: "SshSessions"
    width: 720
    height: 720
    visible: true
    when: windowShown

    readonly property var first: ({id: "first"})
    readonly property var second: ({id: "second"})
    readonly property var runtime: ssh
    readonly property var strings: new Proxy({}, {
        get: (values, key) => String(key)
    })

    component Channel: QtObject {
        property var pending: null
        property int resets: 0

        signal received(var page)

        function reset() {
            resets++
            pending = null
        }

        function fetch(request) {
            pending = request
        }
    }

    Channel { id: directory }
    Channel { id: actions }
    State.Operations { id: jobs }
    Remote.SshState {
        id: ssh
        readers: ({sshList: directory, sshAction: actions})
        operations: jobs
        available: true
        localMode: true
        visible: false
        chatId: ""
        chatTitle: ""
        canQuote: false
        undoable: false
    }
    Controls.SessionPicker {
        id: picker
        runtime: ssh
        onPicked: session => ssh.show(session)
    }

    Component {
        id: accessBar

        Remote.SshAccess {
            width: 240
            height: implicitHeight
            labels: test.strings
            ssh: test.runtime
            offline: false
        }
    }

    Component {
        id: catalog

        Remote.SshDirectory {
            id: view

            property var stored: ({})

            width: test.width
            height: test.height

            pane: QtObject {
                readonly property var ssh: test.runtime
                readonly property var memory: view.stored
                readonly property var catalog: ({project: id => ({title: id})})
                readonly property var labels: test.strings
                readonly property QtObject host: QtObject {
                    readonly property var context: ({project: "atlas"})
                    signal leaving()
                }

                function project(id) {
                    return id
                }

                function address(item) {
                    return item.user + "@" + item.host
                }

                function title(session) {
                    return session.projectId + " / " + session.label
                }
            }
        }
    }

    function init() {
        failOnWarning(/.*/)
        ssh.reset()
        directory.received({directory: {connections: [first, second], sessions: []}})
    }

    /**
     * Пустые строки не должны сдвигать номера остальных команд.
     * Смена адресата и вставка из буфера сбрасывают выбор из чата.
     */
    function test_commandLines() {
        ssh.sessions = [first, second]
        ssh.stage("pwd\r\n  \r\n  hostname", "chat")
        ssh.show(first)
        compare(ssh.commandLines.length, 2)
        compare(ssh.commandLines[0].text, "pwd")
        compare(ssh.commandLines[1].label, "3 ·   hostname")
        compare(ssh.commandLines[1].text, "  hostname")

        ssh.show(second)
        compare(ssh.commandLines.length, 0)
        compare(ssh.proposal, "")

        ssh.stage("pwd\nhostname", "chat")
        ssh.stage("pwd\nhostname")
        compare(ssh.commandLines.length, 0)
        compare(ssh.proposal, "pwd\nhostname")
    }

    /**
     * Два входа в одно подключение различаются только идентификатором сессии.
     * Тумблер должен отслеживать состояние того входа, который открыт сейчас.
     */
    function openAccess(allowed) {
        ssh.sessions = [first, second].map(item => ({
            id: item.id,
            connectionId: "api",
            generation: 1,
            agentAllowed: allowed,
            agentAutoApprove: false
        }))
        ssh.show(ssh.sessions[0])

        const view = createTemporaryObject(accessBar, test)

        verify(waitForPolish(view.Window.window))

        return view
    }

    /**
     * Пока сервер не ответил, тумблер сохраняет прежнее положение. Поздний
     * ответ обновляет строку исходной сессии, не переключая активный терминал.
     */
    function test_agentAccess() {
        const view = openAccess(false)
        const toggle = findChild(view, "ssh-agent-access")
        const automatic = findChild(view, "ssh-auto-approve")
        const granted = Object.assign({}, ssh.live, {generation: 2, agentAllowed: true})

        verify(!toggle.checked && toggle.enabled)
        verify(automatic.visible && !automatic.checked && !automatic.enabled)
        mouseClick(toggle)
        compare(actions.pending.kind, "grant")
        compare(actions.pending.id, first.id)
        verify(!toggle.checked && !toggle.enabled)
        ssh.show(ssh.sessions[1])
        actions.received({session: granted})
        compare(ssh.selected.id, second.id)
        verify(!toggle.checked && ssh.sessions[0].agentAllowed)
        compare(directory.pending.kind, "list")

        ssh.show(ssh.sessions[0])
        verify(toggle.checked)
        verify(automatic.enabled && !automatic.checked)
        toggle.forceActiveFocus()
        keyClick(Qt.Key_Space)
        compare(actions.pending.kind, "revoke")
        compare(actions.pending.id, first.id)
        verify(toggle.checked && !toggle.enabled)
        actions.received({error: "offline"})
        verify(toggle.checked && toggle.enabled)
        compare(ssh.accessError, "offline")
        verify(ssh.loading)

        mouseClick(toggle)
        compare(ssh.accessError, "")
        actions.received({session: Object.assign({}, granted, {generation: 3, agentAllowed: false})})
        verify(!toggle.checked && !ssh.selected.agentAllowed)
    }

    /**
     * Второй переключатель меняет режим на сервере. До подтверждения не сдвигаем
     * ни один из двух тумблеров, а при смене сессии обновляем только исходную.
     */
    function test_approvalMode() {
        const view = openAccess(true)
        const toggle = findChild(view, "ssh-agent-access")
        const automatic = findChild(view, "ssh-auto-approve")
        const changed = Object.assign({}, ssh.live, {generation: 2, agentAutoApprove: true})

        mouseClick(automatic)
        compare(actions.pending.kind, "approval")
        compare(actions.pending.id, first.id)
        compare(actions.pending.generation, 1)
        compare(actions.pending.autoApprove, true)
        verify(!automatic.checked && !automatic.enabled && !toggle.enabled)
        ssh.show(ssh.sessions[1])
        actions.received({session: changed})
        verify(!automatic.checked && automatic.enabled)
        compare(ssh.selected.id, second.id)
        ssh.show(ssh.sessions[0])
        verify(automatic.checked && toggle.checked)

        view.offline = true
        verify(automatic.enabled)
        automatic.forceActiveFocus()
        keyClick(Qt.Key_Space)
        compare(actions.pending.autoApprove, false)
        compare(actions.pending.generation, 2)
        actions.received({session: Object.assign({}, changed, {generation: 3, agentAutoApprove: false})})
        verify(!automatic.checked && !automatic.enabled && toggle.checked)
        view.offline = false
        verify(automatic.enabled)
    }

    /**
     * Сессия или поколение могут поменяться во время нажатия. При неполном
     * ответе запрещаем повтор до сверки списка, старому серверу режим не посылаем.
     */
    function test_approvalRecovery() {
        const view = openAccess(true)
        const automatic = findChild(view, "ssh-auto-approve")
        const original = ssh.live
        const changed = Object.assign({}, original, {generation: 2, agentAutoApprove: true})

        mousePress(automatic)
        ssh.show(ssh.sessions[1])
        mouseRelease(automatic)
        compare(actions.pending, null)
        ssh.show(original)
        mousePress(automatic)
        directory.received({directory: {connections: [], sessions: [changed]}})
        mouseRelease(automatic)
        compare(actions.pending, null)
        verify(automatic.checked)

        mouseClick(automatic)
        actions.received({session: original})
        verify(automatic.checked && ssh.loading)
        compare(ssh.accessError, "invalid")
        directory.received({directory: {connections: [], sessions: [original]}})
        mouseClick(automatic)
        actions.received({error: "expired"})
        verify(!automatic.checked && !automatic.enabled)
        compare(ssh.accessError, "expired")

        const legacy = {id: first.id, generation: 3, agentAllowed: true}

        directory.received({directory: {connections: [], sessions: [legacy]}})
        verify(!automatic.visible)
        verify(findChild(view, "ssh-agent-access").enabled)
    }

    /**
     * Если доступ отозван в другом окне между нажатием и отпусканием,
     * устаревший клик не должен снова открыть сессию для агентов.
     */
    function test_agentAccessChangesDuringPress() {
        const view = openAccess(true)
        const toggle = findChild(view, "ssh-agent-access")
        const updated = Object.assign({}, ssh.live, {generation: 2, agentAllowed: false})

        mousePress(toggle)
        directory.received({directory: {connections: [], sessions: [updated]}})
        mouseRelease(toggle)
        compare(actions.pending, null)
        verify(!toggle.checked)

        directory.received({error: "offline"})
        verify(!toggle.enabled)
        directory.received({directory: {connections: [], sessions: []}})
        verify(!toggle.visible)
        compare(findChild(view, "ssh-status").text, "sshEnded")
    }

    /**
     * При непроверенном ответе выдачу доступа блокируем до чтения списка.
     * Отзыв остаётся доступен, даже если канал терминала потерял связь.
     */
    function test_agentAccessRecovery() {
        const view = openAccess(false)
        const toggle = findChild(view, "ssh-agent-access")
        const granted = Object.assign({}, ssh.live, {generation: 2, agentAllowed: true})
        const other = Object.assign({}, granted, {id: second.id})

        mouseClick(toggle)
        actions.received({session: other})
        compare(ssh.accessError, "invalid")
        verify(!toggle.checked && !toggle.enabled)
        verify(ssh.loading)

        view.offline = true
        directory.received({directory: {connections: [], sessions: [granted]}})
        verify(toggle.checked && toggle.enabled)
        mouseClick(toggle)
        compare(actions.pending.kind, "revoke")
        actions.received({session: Object.assign({}, granted, {generation: 3, agentAllowed: false})})
        verify(!toggle.checked && !toggle.enabled)
        view.offline = false
        verify(toggle.enabled)
    }

    /**
     * У двух серверов совпадает имя, но различаются роль и адрес. Первый
     * связан с открытой сессией, а третий проверяет обрезку длинных полей.
     */
    function openCatalog() {
        const api = {
            id: "api",
            label: "production",
            projectId: "atlas",
            role: "backend",
            user: "deploy",
            host: "api.example.org",
            port: 22
        }
        const db = Object.assign({}, api, {
            id: "db",
            role: "db",
            host: "db.example.org"
        })
        const other = Object.assign({}, api, {
            id: "edge",
            projectId: "north",
            label: "gateway-with-a-very-long-name",
            role: "long-role-for-a-narrow-panel",
            host: "gateway.north.example.org"
        })
        const live = Object.assign({}, api, {
            id: "open",
            connectionId: api.id,
            agentAllowed: true,
            openedAt: "2026-01-01T00:00:00Z"
        })

        ssh.profiles = [other, api, db]
        ssh.sessions = [live]

        const view = createTemporaryObject(catalog, test)

        tryVerify(() => !!findChild(view, "ssh-profile-edge"))
        verify(waitForPolish(view.Window.window))

        return view
    }

    /**
     * Поиск временно раскрывает совпадения и пересчитывает число серверов.
     * Свёрнутая группа не оставляет пустого места между проектами.
     */
    function test_projectGroups() {
        const view = openCatalog()
        const search = findChild(view, "dock-search")
        const group = findChild(view, "ssh-group-atlas")
        const next = findChild(view, "ssh-group-north")
        const api = findChild(view, "ssh-profile-api")
        const db = findChild(view, "ssh-profile-db")
        const before = next.mapToItem(view, 0, 0).y
        const folded = before - api.height - db.height

        compare(group.count, 2)
        verify(group.current)
        verify(group.mapToItem(view, 0, 0).y < before)
        mouseClick(group)
        tryVerify(() => next.mapToItem(view, 0, 0).y === folded)
        verify(!api.visible && !db.visible)
        verify(!findChild(view, "ssh-session-open"))
        compare(findChild(view, "ssh-sessions-tab").number, 1)

        search.text = "DB"
        tryCompare(findChild(view, "dock-list"), "count", 1)
        tryVerify(() => findChild(view, "ssh-profile-db")?.visible)
        compare(findChild(view, "ssh-group-atlas").count, 1)
        verify(!findChild(view, "ssh-group-atlas").enabled)
        search.forceActiveFocus()
        keyClick(Qt.Key_Escape)
        compare(search.text, "")
        tryVerify(() => findChild(view, "ssh-group-atlas")?.collapsed)
        findChild(view, "ssh-group-atlas").forceActiveFocus()
        keyClick(Qt.Key_Space)
        tryVerify(() => findChild(view, "ssh-profile-db")?.visible)
        tryVerify(() => findChild(view, "ssh-group-north")?.mapToItem(view, 0, 0).y === before)
    }

    /**
     * Обе вкладки считают совпадения общего поиска. При смене вкладки
     * фильтр и свёрнутые проекты сохраняются независимо от открытых сессий.
     */
    function test_directoryTabs() {
        const view = openCatalog()
        const servers = findChild(view, "ssh-servers-tab")
        const sessions = findChild(view, "ssh-sessions-tab")
        const search = findChild(view, "dock-search")
        const list = findChild(view, "dock-list")

        verify(servers.chosen && !sessions.chosen)
        compare(servers.number, 3)
        compare(sessions.number, 1)
        compare(list.count, 3)
        mouseClick(findChild(view, "ssh-group-atlas"))
        mouseClick(sessions)
        tryVerify(() => findChild(view, "ssh-session-open")?.visible)
        verify(!servers.chosen && sessions.chosen)
        verify(!findChild(view, "ssh-group-atlas"))
        verify(!findChild(view, "ssh-sessions"))
        compare(list.count, 1)

        search.text = "DB"
        tryCompare(list, "count", 0)
        compare(sessions.number, 0)
        compare(servers.number, 1)
        compare(findChild(view, "ssh-empty").text, "noMatch")
        sessions.forceActiveFocus()
        keyClick(Qt.Key_Left)
        verify(servers.activeFocus)
        keyClick(Qt.Key_Space)
        tryVerify(() => findChild(view, "ssh-profile-db")?.visible)
        compare(search.text, "DB")
        search.clear()
        tryVerify(() => findChild(view, "ssh-group-atlas")?.collapsed)

        mouseClick(sessions)
        ssh.sessions = []
        tryCompare(list, "count", 0)
        compare(sessions.number, 0)
        compare(findChild(view, "ssh-empty").text, "sshNoSessions")
        verify(sessions.chosen)
    }

    /**
     * После ухода с панели вкладка, фильтр и свёрнутые проекты сохраняются.
     * Запрос выбора из чата при повторном открытии имеет приоритет над фильтром.
     */
    function test_reopenDirectory() {
        const view = openCatalog()

        mouseClick(findChild(view, "ssh-group-atlas"))
        mouseClick(findChild(view, "ssh-sessions-tab"))
        findChild(view, "dock-search").text = "db"
        view.pane.host.leaving()
        view.visible = false

        const restored = createTemporaryObject(catalog, test, {stored: view.stored})

        verify(restored.sessionsTab)
        compare(restored.filter, "db")
        compare(restored.collapsed, ["atlas"])
        restored.switchTab(false)
        restored.pane.host.leaving()
        restored.visible = false

        ssh.stage("pwd", "chat")
        const paste = createTemporaryObject(catalog, test, {stored: view.stored})

        tryVerify(() => findChild(paste, "ssh-session-open")?.visible)
        compare(paste.filter, "")
        verify(!ssh.recipient)
    }

    /**
     * У свёрнутого проекта нет видимых строк. Даже после пересоздания
     * группы и смены ширины счётчик остаётся над соседними ролями.
     */
    function test_collapsedColumn() {
        const view = openCatalog()

        mouseClick(findChild(view, "ssh-group-atlas"))
        mouseClick(findChild(view, "ssh-sessions-tab"))
        mouseClick(findChild(view, "ssh-servers-tab"))
        tryVerify(() => findChild(view, "ssh-group-atlas")?.collapsed)

        const count = findChild(findChild(view, "ssh-group-atlas"), "connection-count")
        const role = findChild(findChild(view, "ssh-profile-edge"), "ssh-row-role")

        for (const width of [720, 499, 280]) {
            view.width = width
            verify(waitForPolish(view.Window.window))
            compare(count.mapToItem(view, 0, 0).x, role.mapToItem(view, 0, 0).x)
        }
    }

    /**
     * Пока сессий нет, для вставки из чата нужен список серверов. Когда
     * сессии появятся, показываем все варианты, не выбирая цель за человека.
     */
    function test_sessionForPaste() {
        const view = openCatalog()
        const search = findChild(view, "dock-search")
        const open = ssh.sessions

        search.text = "db"
        ssh.sessions = []
        view.switchTab(true)
        ssh.stage("pwd", "chat")
        verify(!view.sessionsTab)
        compare(search.text, "")
        ssh.sessions = open
        tryVerify(() => findChild(view, "ssh-session-open")?.visible)
        compare(search.text, "")
        verify(!ssh.selected && !ssh.recipient)

        mouseClick(findChild(view, "ssh-session-open"))
        compare(ssh.recipient, "open")
        compare(ssh.proposal, "pwd")
    }

    /**
     * В широкой панели каталог остаётся рядом с терминалом. Если получатель
     * уже выбран, вставка не должна менять вкладку и сбрасывать поиск.
     */
    function test_pasteIntoSelectedSession() {
        const view = openCatalog()

        ssh.show(ssh.sessions[0])
        findChild(view, "dock-search").text = "db"
        ssh.stage("pwd", "chat")

        compare(ssh.recipient, "open")
        verify(!view.sessionsTab)
        compare(view.filter, "db")
    }

    /**
     * Переход на две строки не должен сдвинуть кнопку нового входа
     * под адрес или вывести длинную роль за правый край.
     */
    function test_directoryColumns() {
        const view = openCatalog()
        const api = findChild(view, "ssh-profile-api")
        const edge = findChild(view, "ssh-profile-edge")
        const label = findChild(api, "ssh-row-name")
        const address = findChild(api, "ssh-row-address")
        const role = findChild(edge, "ssh-row-role")
        const name = findChild(edge, "ssh-row-name")
        const add = findChild(api, "ssh-new-session-api")

        verify(api.inlineAddress)
        compare(findChild(api, "ssh-row-role").mapToItem(view, 0, 0).x, role.mapToItem(view, 0, 0).x)
        compare(findChild(edge, "ssh-row-address").mapToItem(view, 0, 0).x, address.mapToItem(view, 0, 0).x)

        view.width = 280
        tryVerify(() => address.mapToItem(api, 0, 0).y >= label.mapToItem(api, 0, label.height).y)
        compare(findChild(api, "ssh-row-role").mapToItem(view, 0, 0).x, role.mapToItem(view, 0, 0).x)
        verify(address.mapToItem(api, address.width, 0).x <= add.mapToItem(api, 0, 0).x)
        verify(name.truncated && role.truncated)
        verify(name.mapToItem(edge, name.width, 0).x < role.mapToItem(edge, 0, 0).x)
        verify(role.mapToItem(edge, role.width, 0).x < edge.width)
    }

    /**
     * Названия, роли, адреса и индикаторы занимают одинаковые колонки
     * на обеих вкладках при разной длине подписей и разном доступе агента.
     */
    function test_sessionColumns() {
        const view = openCatalog()
        const sessions = findChild(view, "ssh-sessions-tab")
        const servers = findChild(view, "ssh-servers-tab")
        const extra = Object.assign({}, ssh.sessions[0], {
            id: "another",
            label: "gateway-with-a-very-long-name",
            role: "qa",
            agentAllowed: false
        })

        ssh.sessions = ssh.sessions.concat(extra)
        for (const width of [720, 499, 316, 280]) {
            view.width = width
            verify(waitForPolish(view.Window.window))
            const api = findChild(view, "ssh-profile-api")
            const roleX = findChild(api, "ssh-row-role").mapToItem(view, 0, 0).x
            const group = findChild(view, "ssh-group-atlas")
            const count = findChild(group, "connection-count")
            const add = findChild(api, "ssh-new-session-api")
            const addX = add.mapToItem(view, add.width / 2, 0).x
            const refresh = findChild(view, "dock-refresh")

            compare(count.mapToItem(view, 0, 0).x, roleX)
            if (api.stacked) {
                const role = findChild(api, "ssh-row-role")

                fuzzyCompare(role.mapToItem(api, 0, role.height / 2).y, api.height / 2, 1)
            }

            mouseClick(sessions)
            tryVerify(() => findChild(view, "ssh-session-another")?.visible)
            verify(waitForPolish(view.Window.window))
            const open = findChild(view, "ssh-session-open")
            const other = findChild(view, "ssh-session-another")
            const shield = findChild(open, "ssh-row-shield")
            const time = findChild(open, "ssh-row-time")

            verify(shield.visible && !findChild(other, "ssh-row-shield").visible)
            compare(findChild(open, "ssh-row-role").mapToItem(view, 0, 0).x, roleX)
            compare(findChild(other, "ssh-row-role").mapToItem(view, 0, 0).x, roleX)
            compare(findChild(open, "ssh-row-address").mapToItem(view, 0, 0).x,
                findChild(other, "ssh-row-address").mapToItem(view, 0, 0).x)
            compare(shield.mapToItem(view, shield.width / 2, 0).x,
                refresh.mapToItem(view, refresh.width / 2, 0).x)
            fuzzyCompare(time.mapToItem(view, time.width / 2, 0).x, addX, 1)

            mouseClick(servers)
            tryVerify(() => findChild(view, "ssh-profile-api")?.visible)
        }
    }

    /**
     * Повторное нажатие своей вкладки сохраняет форму. Переход на другую
     * закрывает её и не принимает запоздалый результат проверки ключа.
     */
    function test_switchTabDuringProbe() {
        const view = openCatalog()

        mouseClick(findChild(view, "ssh-profile-db"))
        mouseClick(findChild(view, "ssh-servers-tab"))
        verify(ssh.probing)
        mouseClick(findChild(view, "ssh-sessions-tab"))
        compare(ssh.target, null)
        compare(actions.pending, null)
        actions.received({check: {status: "trusted"}})
        compare(ssh.check, null)
        tryVerify(() => findChild(view, "ssh-session-open")?.visible)
    }

    /**
     * Соседний проект можно скрыть без потери формы. Сворачивание
     * своего проекта снимает проверку ключа и не принимает поздний ответ.
     */
    function test_collapseDuringProbe() {
        const view = openCatalog()

        mouseClick(findChild(view, "ssh-profile-db"))
        tryVerify(() => ssh.probing)
        verify(waitForPolish(view.Window.window))
        mouseClick(findChild(view, "ssh-group-north"))
        verify(findChild(view, "ssh-group-north").collapsed)
        compare(ssh.target.id, "db")
        verify(ssh.probing)

        mouseClick(findChild(view, "ssh-group-atlas"))
        compare(ssh.target, null)
        compare(actions.pending, null)
        actions.received({check: {status: "trusted"}})
        compare(ssh.check, null)
    }

    /**
     * Во время записи решения о доверии группу нельзя закрыть. После
     * ответа форма входа остаётся на месте и её снова можно свернуть.
     */
    function test_groupWhileWriting() {
        const view = openCatalog()
        const group = findChild(view, "ssh-group-atlas")

        mouseClick(findChild(view, "ssh-profile-db"))
        actions.received({check: {status: "unknown"}})
        verify(waitForPolish(view.Window.window))
        mouseClick(findChild(view, "ssh-trust"))
        compare(actions.pending.kind, "trust")
        verify(!group.enabled)
        verify(!findChild(view, "ssh-sessions-tab").enabled)

        actions.received({check: {status: "trusted"}})
        verify(group.enabled && !group.collapsed)
        verify(findChild(view, "ssh-sessions-tab").enabled)
        verify(findChild(view, "ssh-password").visible)
    }

    /**
     * Медленный ответ не должен мешать выбору другого адреса. Проверяем
     * отмену в очереди до отправки следующей проверки и при возврате в терминал.
     */
    function test_switchDuringProbe() {
        const resets = actions.resets

        ssh.probe(first)
        verify(ssh.probing)
        ssh.probe(second)
        compare(actions.resets, resets + 1)
        compare(actions.pending.profile.id, second.id)
        compare(ssh.target.id, second.id)
        verify(!ssh.check)
        actions.received({check: {status: "trusted"}})
        verify(!jobs.busy)
        compare(ssh.check.status, "trusted")

        ssh.probe(first)
        ssh.show({id: "live"})
        compare(actions.pending, null)
        compare(ssh.target, null)
        compare(ssh.check, null)
        verify(!jobs.busy)
    }

    /**
     * Отмена проверки ключа не даёт прервать решение о доверии.
     * Ответ уже закрытой формы не открывает её повторно.
     */
    function test_keepWrite() {
        ssh.probe(first)
        actions.received({check: {status: "unknown"}})
        verify(ssh.perform("trust", {profile: first, check: ssh.check}))

        const resets = actions.resets

        ssh.probe(second)
        compare(actions.pending.kind, "trust")
        compare(ssh.target.id, first.id)
        ssh.cancelLogin()
        compare(actions.resets, resets)
        verify(jobs.busy)
        actions.received({check: {status: "trusted"}})
        verify(!jobs.busy)
        verify(!ssh.target && !ssh.check)
    }

    /**
     * При одинаковом названии сервера сверяем параметры входа.
     * Изменение профиля не должно отправлять пользователя в старую оболочку.
     */
    function test_profileTarget() {
        const profile = {
            id: first.id,
            label: "API",
            projectId: "example",
            host: "api.example.org",
            port: 22,
            role: "prod",
            user: "reader"
        }
        const session = Object.assign({}, profile, {
            id: "live",
            connectionId: profile.id
        })

        ssh.sessions = [session]
        compare(picker.forProfile(profile).length, 1)

        for (const key of ["id", "projectId", "host", "port", "role", "user", "label"]) {
            const changed = Object.assign({}, profile)

            changed[key] = "other"
            compare(picker.forProfile(changed).length, 0, key)
        }
    }

    /**
     * Исчезновение сессии из списка выбора не означает согласия
     * на переход в соседнюю. Пустой список возвращает общий каталог.
     */
    function test_choicesExpire() {
        const one = {id: "live-1", connectionId: first.id}
        const two = {id: "live-2", connectionId: first.id}

        ssh.sessions = [one, two]
        picker.choose(first)
        compare(picker.choices.length, 2)
        ssh.sessions = [two]
        compare(picker.choices.length, 1)
        verify(!ssh.selected)
        ssh.sessions = []
        verify(!picker.profile)
        verify(!ssh.selected)
    }
}
