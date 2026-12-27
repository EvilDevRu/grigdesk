pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/ssh" as Remote
import "../../client/ui/components" as Controls

TestCase {
    name: "SshSessions"
    readonly property var first: ({id: "first"})
    readonly property var second: ({id: "second"})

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

    function init() {
        failOnWarning(/.*/)
        ssh.reset()
        directory.received({directory: {connections: [first, second], sessions: []}})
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
