pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "RelaySetup"

    property int secretRequests: 0
    property string invitation: ""

    QtObject {
        id: queue

        property var sent: []
        signal received(var page)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            sent = []
        }
    }

    State.RelaySetup {
        id: flow
        port: -3
        reader: queue
        onSubmitSecret: test.secretRequests++
        onInviteRequested: relayId => test.invitation = relayId
    }

    // Вся последовательность принадлежит одной машине и одному заданию.
    // Подменяем отдельные поля для проверки позднего или чужого ответа.
    function snapshot(revision, state, fields = {}) {
        return Object.assign({
            id: "first",
            expectedServerFp: "home",
            ssh: {host: "vps.test", port: 22, user: "root"},
            "public": {host: "vps.test", port: 443},
            revision,
            state
        }, fields)
    }

    function init() {
        flow.clear()
        flow.port = -3
        secretRequests = 0
        invitation = ""
    }

    // Открытие и повторный клик не размножают задания и никогда
    // не выдают телефонный код за спиной пользователя.
    function begin() {
        flow.open()
        compare(queue.sent[0].kind, "list")
        queue.received({serverFp: "home"})
        compare(flow.phase, "setup")
        flow.send("create")
        flow.send("create")
        compare(queue.sent.length, 2)
        compare(queue.sent[1].serverFp, "home")
        queue.received({job: snapshot(1, "draft")})
        compare(flow.pending, "probe")
        verify(flow.connecting)
        compare(queue.sent[2].revision, 1)
    }

    function test_portChanged() {
        begin()
        flow.port = 0
        queue.received({job: snapshot(2, "awaiting_credentials", {
            hostKey: {decision: "accepted", fingerprint: "key"}
        })})
        compare(flow.active, false)
        compare(flow.job, null)
        compare(flow.serverFp, "")
        compare(secretRequests, 0)
        compare(queue.sent.length, 0)
    }

    // Возобновление операции чтением не равносильно явному вводу.
    // Проверяем также ответ с устаревшей ревизией и сменой назначения.
    function test_stale_data() {
        for (const fields of [
            {id: "other"},
            {expectedServerFp: "other"},
            {ssh: {host: "second.test", port: 22, user: "root"}},
            {"public": {host: "vps.test", port: 8443}},
            {revision: 0}
        ]) {
            begin()
            queue.received({job: snapshot(2, "awaiting_credentials", Object.assign({
                hostKey: {decision: "accepted", fingerprint: "key"}
            }, fields))})
            compare(flow.error, "relayChanged")
            compare(secretRequests, 0)
        }
    }

    // Результат host-key должен относиться к тому же отпечатку.
    // Сменившийся ключ блокирует ввод реквизитов даже при успешном HTTP.
    function test_different_key() {
        begin()
        queue.received({job: snapshot(2, "awaiting_host_key", {
            hostKey: {decision: "trust_required", fingerprint: "key", challengeId: "one"}
        })})
        flow.trust()
        compare(queue.sent[3].challengeId, "one")
        compare(queue.sent[3].decision, "trust")
        queue.received({job: snapshot(3, "awaiting_credentials", {
            hostKey: {fingerprint: "other"}
        })})
        compare(flow.error, "relayChanged")
        compare(flow.phase, "awaiting_host_key")
        compare(secretRequests, 0)
    }

    // Старая успешная установка и доступный посторонний канал не дают
    // права на выдачу кода. Выбор сохраняется при повторной проверке.
    function test_exact_link() {
        const ready = snapshot(7, "ready", {relayId: "first"})
        flow.open()
        queue.received({serverFp: "home", jobs: [snapshot(6, "verifying")]})
        flow.resume(flow.jobs[0])
        queue.received({job: ready})
        compare(flow.pending, "status")
        const link = {id: "second", host: "vps.test", port: 443, available: true}
        queue.received({serverFp: "home", relays: [link]})
        compare(flow.error, "relayNotOnline")
        compare(invitation, "")
        flow.send("get")
        queue.received({job: ready})
        queue.received({serverFp: "home", relays: [link, Object.assign({}, link, {id: "first"})]})
        compare(invitation, "first")
    }

    // Устаревший диалог не должен отменять другую попытку на том же адресе.
    // Ответ с новой стадией вместо отмены требует явного обновления списка.
    function test_removeAttempt() {
        const failed = snapshot(2, "failed", {mode: "setup", error: {code: "ssh_probe_failed"}})
        flow.open()
        queue.received({serverFp: "home", jobs: [failed]})
        verify(flow.removable(failed))
        for (const state of ["installing", "preflight", "verifying", "ready", "recovery_required"]) {
            verify(!flow.removable(snapshot(3, state, {mode: "setup"})))
        }
        verify(!flow.removable(snapshot(3, "failed", {mode: "setup", relayId: "reserved"})))
        verify(!flow.removable(snapshot(3, "failed", {mode: "restore"})))
        flow.removeAttempt(Object.assign({}, failed, {revision: 1}))
        compare(queue.sent.length, 1)
        flow.removeAttempt(Object.assign({}, failed))
        flow.removeAttempt(failed)
        compare(queue.sent.length, 2)
        compare(queue.sent[1].kind, "cancel")
        compare(queue.sent[1].revision, 2)
        compare(queue.sent[1].id, failed.id)
        queue.received({job: snapshot(3, "installing")})
        compare(flow.error, "relayChanged")
        compare(queue.sent.length, 2)
    }

    function test_disconnect() {
        const link = {id: "relay", host: "vps.test", port: 443, fp: "pin"}
        flow.refresh()
        compare(queue.sent[0].kind, "status")
        queue.received({serverFp: "home", relays: [link]})
        flow.askDisconnect(link)
        compare(queue.sent.length, 0)
        flow.disconnectRelay()
        flow.disconnectRelay()
        compare(queue.sent.length, 1)
        compare(queue.sent[0].relayId, "relay")
        compare(queue.sent[0].relayFp, "pin")
        queue.received({error: "settingsUnknown"})
        flow.disconnectRelay()
        compare(flow.disconnected, false)
        compare(queue.sent.length, 1)
    }
}
