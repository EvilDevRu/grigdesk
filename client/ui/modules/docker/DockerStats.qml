import QtQuick

QtObject {
    id: stats
    required property var reader
    required property int interval
    required property bool watching
    required property var ids

    property string failure: ""
    property var samples: []
    readonly property var latest: samples[samples.length - 1]?.items || ({})
    readonly property string watch: watching ? ids.join(",") : ""
    readonly property int windowMs: 120000
    readonly property int intervalMs: interval * 1000

    // Список наблюдения меняется при прокрутке. Серия событий приводит
    // к одному переподключению, закрытие страницы прекращает поток сразу.
    function subscribe() {
        reader.reset()
        failure = ""
        if (watch) {
            reader.fetch({
                module: "docker",
                kind: "stats",
                ids: ids,
                interval: interval
            })
        }
    }

    onWatchChanged: {
        if (watch) {
            debounce.restart()
        } else {
            debounce.stop()
            reader.reset()
            samples = []
            failure = ""
        }
    }
    onIntervalChanged: {
        if (watch) {
            debounce.restart()
        }
    }

    property Timer debounce: Timer {
        interval: 180
        onTriggered: stats.subscribe()
    }

    // Держим две минуты по времени источника. Пропущенный срез остаётся
    // пробелом, при перемотке часов отбрасываем старую шкалу целиком.
    function receive(packet) {
        if (packet.error || packet.end) {
            failure = packet.error || "dockerStream"
            samples = []
            return
        }
        const batch = packet.samples || []
        if (!batch.length) {
            return
        }
        const until = batch[batch.length - 1].at
        const prior = samples.filter(row => row.at < batch[0].at && until - row.at <= windowMs)
        samples = prior.concat(batch).slice(-121)
    }

    // Журнал и график разделяют часы демона. Для старого хвоста,
    // паузы и пропусков больше одного периода совпадения нет.
    function nearest(id, at) {
        if (!at) {
            return null
        }
        let best = null
        for (const sample of samples) {
            const delta = Math.abs(sample.at - at)
            if (sample.items[id] && delta <= intervalMs && (!best || delta < Math.abs(best.at - at))) {
                best = sample
            }
        }
        return best
    }

    property Connections listener: Connections {
        target: stats.reader
        function onReceived(packet) {
            if (stats.watch) {
                stats.receive(packet)
            }
        }
    }
}
