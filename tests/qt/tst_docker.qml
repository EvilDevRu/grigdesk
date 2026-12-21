pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/docker" as Docker

TestCase {
    id: test
    name: "Docker"

    component Channel: QtObject {
        property var sent: []
        property int resets: 0

        signal received(var packet)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            resets++
        }
    }

    Channel {
        id: feed
    }
    Docker.DockerStats {
        id: stats
        reader: feed
        interval: 3
        watching: false
        ids: []
    }

    Channel {
        id: commands
    }
    State.Operations {
        id: jobs
    }
    Docker.DockerWriter {
        id: writer
        registry: jobs
        reader: commands
    }

    // Каждый тест начинает наблюдение с чистого журнала. Ошибки
    // привязок QML должны приводить к падению даже при верном результате.
    function init() {
        failOnWarning(/.*/)
        feed.sent = []
        commands.sent = []
        writer.result = null
        stats.ids = ["api", "db"]
        stats.watching = true
    }

    function cleanup() {
        stats.watching = false
    }

    function point(at, id, cpu) {
        const data = {}
        data[id] = {cpuPercent: cpu}
        feed.received({samples: [{
            at: at,
            items: data
        }]})
    }

    // Граница в один период включительна. Замер другого контейнера
    // не подходит, даже когда его время точно совпало с записью.
    function test_sample() {
        point(10000, "api", 0)
        point(13000, "db", 95)
        compare(stats.nearest("api", 13000).items.api.cpuPercent, 0)
        compare(stats.nearest("api", 13001), null)
        compare(stats.nearest("db", 0), null)
        compare(stats.nearest("missing", 13000), null)

        point(15500, "api", 42)
        compare(stats.nearest("api", 13000).items.api.cpuPercent, 42)
        point(135501, "api", 18)
        compare(stats.samples.length, 1)
        compare(stats.nearest("api", 15500), null)
        point(8000, "api", 19)
        compare(stats.samples.length, 1)
        compare(stats.latest.api.cpuPercent, 19)
    }

    // Быстрая прокрутка приводит к одной подписке. Скрытие панели
    // отзывает поток и не позволяет позднему ответу вернуть старый замер.
    function test_visibility() {
        stats.ids = ["api"]
        stats.ids = ["db"]
        tryCompare(feed, "sent", [{
            module: "docker",
            kind: "stats",
            ids: ["db"],
            interval: 3
        }])
        point(13000, "db", 95)
        compare(stats.samples.length, 1)
        feed.received({error: "offline"})
        compare(stats.failure, "offline")
        compare(stats.samples.length, 0)
        stats.subscribe()
        compare(stats.failure, "")
        compare(feed.sent.length, 2)

        const before = feed.resets
        stats.watching = false
        compare(feed.resets, before + 1)
        point(16000, "db", 100)
        compare(stats.samples.length, 0)
    }

    // До ответа запрещены повторная запись и переключение подключения.
    // Частичная неудача не должна запускать автоматический повтор очистки.
    function test_write() {
        const action = {
            kind: "prune",
            targets: ["images", "buildCache"]
        }
        writer.submit(action)
        verify(jobs.busy)
        writer.submit(action)
        compare(commands.sent.length, 1)
        verify(commands.sent[0].confirmed)
        compare(commands.sent[0].module, "docker")
        commands.received({report: {
            images: {removed: 2},
            buildCache: {error: "busy"}
        }})
        verify(!jobs.busy)
        verify(writer.partial)
        compare(writer.problem, "dockerPartial")
        commands.received({})
        compare(writer.result.report.images.removed, 2)
        compare(commands.sent.length, 1)
    }
}
