pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "DeviceInvitation"

    readonly property var phone: ({
        info: {
            attemptId: "first",
            text: "phone",
            image: "matrix",
            expiresInMs: 600000
        }
    })

    QtObject {
        id: queue

        property var sent: []
        property string copied: ""
        property double now: 0

        signal received(var reply)

        function monotonicMs() {
            return now
        }

        function copy(text) {
            copied = text
        }

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            sent = []
        }
    }

    State.DeviceInvitation {
        id: flow
        port: -3
        reader: queue
    }

    // Каждый случай начинает работу на удалённом сервере без открытого кода.
    // Монотонные часы двигаются независимо от интервала опроса.
    function init() {
        flow.clear()
        flow.port = -3
        queue.copied = ""
        queue.now = 0
    }

    // Переключение после запроса и после выпуска одинаково отзывает очередь.
    // Потеря связи не даёт начать новую выдачу до повторного входа.
    function test_switch() {
        compare(queue.sent.length, 0)
        flow.start("phone")
        flow.start("phone")
        compare(queue.sent.length, 1)
        flow.port = -4
        compare(queue.sent.length, 0)
        queue.received(phone)
        verify(!flow.code.available)
        verify(!flow.active)

        flow.start("phone")
        queue.received(phone)
        flow.start("phone")
        verify(flow.code.available)
        flow.monitor.send("poll")
        verify(flow.monitor.waiting)
        flow.port = 0
        verify(!flow.active)
        verify(!flow.monitor.waiting)
        compare(flow.monitor.request, null)
        compare(flow.code.value, null)
        queue.received({info: {status: "connected"}})
        verify(!flow.connected)
        flow.start("phone")
        compare(queue.sent.length, 0)
    }

    // Просим у сервера только недостающий выбор. При двух уточнениях
    // решение по сети должно сохраниться до последней отправки.
    function test_choices() {
        flow.start("phone")
        compare(queue.sent[0].resource, "phonePairing")
        compare(queue.sent[0].kind, "action")
        compare(queue.sent[0].input, {})
        queue.received({
            info: {select: "network"},
            items: [{id: "wifi"}]
        })
        compare(flow.choice, "network")
        flow.issuePhone("wifi")
        compare(queue.sent[1].input, {network: "wifi"})
        queue.received({
            info: {select: "relay"},
            items: [{id: "second"}]
        })
        flow.issuePhone("second")
        compare(queue.sent[2].input, {
            network: "wifi",
            relay: "second"
        })
        queue.received(phone)
        compare(flow.code.remaining, "10:00")
        compare(queue.copied, "")
        flow.code.copy()
        compare(queue.copied, "phone")
        flow.clear()
        verify(!flow.code.copied)
        compare(flow.monitor.request, null)
        compare(flow.choice, "")
        compare(flow.selection, {})
    }

    // Мастер запрашивает QR для конкретного VPS. Даже при истечении
    // кода не переключаемся незаметно на другой канал или прямой вход.
    function test_selected_relay() {
        flow.start("phone", "selected")
        compare(queue.sent[0].input, {relay: "selected"})
        queue.received(phone)
        compare(flow.error, "inviteUnavailable")
        verify(!flow.code.available)
        flow.start("phone", flow.preferredRelay)
        compare(queue.sent[0].input, {relay: "selected"})
        queue.received({info: Object.assign({}, phone.info, {includedRelayId: "selected"})})
        verify(flow.code.available)
        verify(flow.viaRelay)
        flow.clear()
        compare(flow.preferredRelay, "")
        verify(!flow.viaRelay)
    }

    // Ответ на проверку содержит только статус своей попытки. Временная
    // ошибка не подменяет подтверждение и не приводит к новому POST.
    function test_progress() {
        flow.start("phone")
        queue.received(phone)
        flow.monitor.send("poll")
        compare(queue.sent[1].id, "first")
        compare(queue.sent[1].kind, "poll")
        queue.received({error: "offline"})
        verify(flow.progressError)
        verify(flow.code.available)
        flow.monitor.send("poll")
        queue.received({info: {status: "pending"}})
        verify(!flow.progressError)
        verify(!flow.connected)
        flow.monitor.send("poll")
        queue.received({info: {status: "connected"}})
        verify(flow.connected)
        compare(flow.code.value, null)
        verify(!flow.monitor.delay.running)
        compare(queue.sent.length, 4)
    }

    // Нельзя скопировать устаревшую строку даже до следующего тика таймера.
    // Истечение по ответу сервера тоже требует отдельного нажатия «Новый QR-код».
    function test_expiration() {
        flow.start("phone")
        queue.received(phone)
        queue.now = 599999
        verify(flow.code.valid())
        compare(flow.code.remaining, "0:01")
        queue.now++
        flow.code.copy()
        compare(queue.copied, "")
        compare(flow.error, "inviteExpired")
        verify(!flow.monitor.delay.running)
        compare(queue.sent.length, 1)
        flow.start("phone")
        queue.received(phone)
        flow.monitor.send("poll")
        queue.received({info: {status: "expired"}})
        compare(flow.error, "inviteExpired")
        verify(!flow.code.available)
        compare(queue.sent.length, 2)
    }

    // Обрыв записи и отзыв доступа нельзя обходить автоматическими повторами.
    // После отказа доступа срок кода уже не даёт права его копировать.
    function test_errors() {
        flow.start("phone")
        queue.received({
            error: "offline",
            unknown: true
        })
        compare(flow.error, "inviteUnknown")
        compare(queue.sent.length, 1)
        verify(!flow.monitor.delay.running)
        flow.start("phone")
        queue.received(phone)
        flow.monitor.send("poll")
        queue.received({error: "revoked"})
        compare(flow.error, "revoked")
        verify(!flow.code.available)
        verify(!flow.monitor.delay.running)
    }

    // Открытие формы компьютера только читает вход. У прямой строки нет
    // номера попытки, поэтому даже после выдачи таймер проверки не нужен.
    function test_computer() {
        flow.start("computer")
        compare(queue.sent[0].kind, "read")
        compare(queue.sent[0].resource, "devices")
        queue.received({info: {listener: {state: "disabled"}}})
        compare(flow.error, "inviteDirectOff")
        flow.issueComputer({name: "test"})
        compare(queue.sent.length, 1)
        flow.start("computer")
        queue.received({info: {listener: {state: "online"}}})
        const form = {
            name: "test",
            address: "192.0.2.1:8145"
        }

        flow.issueComputer(form)
        compare(queue.sent[1].input, form)
        compare(queue.sent[1].action, "pair")
        queue.received({
            info: {
                text: "direct",
                expiresInMs: 5000
            }
        })
        flow.code.copy()
        compare(queue.copied, "direct")
        compare(flow.monitor.request, null)
        verify(!flow.connected)
        queue.now = 5000
        tryCompare(flow, "error", "pairExpired")
        verify(!flow.code.available)
    }
}
