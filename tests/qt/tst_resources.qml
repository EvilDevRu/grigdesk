pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "Resources"

    QtObject {
        id: channel

        property int count: 0
        property int resets: 0
        property var last: null
        signal received(var page)

        function fetch(request) {
            last = request
            count++
        }

        function reset() {
            resets++
        }
    }

    State.ResourceMonitor {
        id: readings
        reader: channel
        port: 0
        watching: false
    }

    function init() {
        failOnWarning(/.*/)
        readings.watching = false
        readings.port = 8100
        readings.restart(true)
        channel.count = 0
        channel.resets = 0
        readings.watching = true
        compare(channel.last, {module: "resources", kind: "poll"})
        compare(channel.count, 1)
    }

    function cleanup() {
        readings.watching = false
    }

    function point(at, cpu, ram) {
        readings.receive({rows: {cpu: cpu, ramPercent: ram}}, at)
    }

    /**
     * Сначала высокий только CPU, затем только ОЗУ. Проверяем границу
     * включения цвета и отсутствие предупреждения у пропущенного замера.
     */
    function test_pressure() {
        point(10000, 99, 60)
        point(12000, 100, 90)
        verify(!readings.cpuHigh)
        point(14000, 90, 92)
        verify(readings.cpuHigh)
        verify(!readings.ramHigh)
        point(16000, 89, 92)
        verify(!readings.cpuHigh)
        verify(readings.ramHigh)
        point(18000, 23, undefined)
        verify(!readings.ramHigh)
    }

    /**
     * После отказа доступен последний успешный снимок, в том числе нули.
     * Следующий успех начинает новую серию и не подтверждает старую тревогу.
     */
    function test_history() {
        for (let i = 0; i <= 40; ++i) {
            point(i * 2000, 0, 100)
        }
        compare(readings.history.length, 31)
        compare(readings.history[0].at, 20000)
        verify(readings.ramHigh)

        readings.receive({error: "offline"}, 82000)
        verify(readings.stale)
        verify(!readings.ramHigh)
        compare(readings.lastTime, 80000)
        compare(readings.sample.cpu, 0)

        point(84000, 0, 100)
        compare(readings.history.length, 1)
        verify(!readings.stale)
        verify(!readings.ramHigh)
        point(100000, 30, 70)
        compare(readings.history.length, 1)
        point(95000, 26, 64)
        compare(readings.history.length, 1)
    }

    /**
     * При сворачивании ожидающий запрос отзывается, а запоздалый
     * ответ не принимается. Смена порта убирает старые показания сразу.
     */
    function test_lifecycle() {
        readings.watching = false
        compare(channel.resets, 1)
        channel.received({rows: {cpu: 78}})
        compare(readings.sample, null)

        readings.watching = true
        compare(channel.count, 2)
        channel.received({rows: {cpu: 27}})
        compare(readings.sample.cpu, 27)
        verify(readings.source.delay.running)

        readings.port = 8101
        compare(readings.history.length, 0)
        compare(readings.sample, null)
        compare(channel.count, 3)
        readings.port = 0
        compare(channel.resets, 2)
        channel.received({rows: {
            cpu: 24,
            ramPercent: 61,
            demoHistory: [[38, 59], [27, 60]]
        }})
        compare(readings.sample.cpu, 24)
        verify(!readings.source.delay.running)
        compare(readings.history.length, 3)
        compare(readings.history[0].at, readings.lastTime - 4000)
        compare(readings.history[1].ram, 60)

        readings.port = 8102
        channel.received({rows: {cpu: 12}})
        compare(readings.history.length, 1)
        verify(readings.source.delay.running)
    }
}
