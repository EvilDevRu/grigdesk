pragma ComponentBehavior: Bound
import QtQuick

QtObject {
    id: monitor

    required property var reader
    required property int port
    required property bool watching

    readonly property int minute: 60000
    readonly property int cadence: 2000
    readonly property bool stale: !!failure || !watching || paused
    readonly property bool cpuHigh: sustained("cpu")
    readonly property bool ramHigh: sustained("ram")
    readonly property double lastTime: history.length ? history[history.length - 1].at : 0

    property bool mounted: false
    property bool paused: false
    property string failure: ""
    property var sample: null
    property var history: []

    /**
     * Три последовательных замера отделяют устойчивую нагрузку от короткого пика.
     * У процессора и памяти независимые пороги, недоступное значение прерывает серию.
     */
    function sustained(field) {
        return !stale && history.length >= 3 && history.slice(-3).every(point => point[field] >= 90)
    }

    /**
     * Окно истории отсчитываем по времени получения. После потери связи,
     * паузы или перевода часов не соединяем линией замеры по разные стороны разрыва.
     */
    function receive(page, now) {
        if (page.error) {
            failure = page.error
            return
        }

        const gap = stale || now < lastTime || now - lastTime > cadence * 2
        sample = page.rows
        let recent = gap ? [] : history.filter(point => now - point.at <= minute)
        if (!port && sample.demoHistory) {
            recent = sample.demoHistory.map((pair, index) => ({
                at: now - (sample.demoHistory.length - index) * cadence,
                cpu: pair[0],
                ram: pair[1]
            }))
        }

        history = recent.concat([{
            at: now,
            cpu: sample.cpu,
            ram: sample.ramPercent
        }])
        failure = ""
        paused = false
    }

    /**
     * PageReader отзывает ожидающий ответ при снятии запроса. При смене
     * подключения сбрасываем и видимый снимок, даже когда окно свёрнуто.
     */
    function restart(changed) {
        if (!mounted) {
            return
        }

        source.request = null
        if (changed) {
            sample = null
            history = []
            failure = ""
        }
        paused = !watching || !!sample

        if (watching) {
            source.request = { module: "resources" }
            source.send("poll")
        }
    }

    property OperationMonitor source: OperationMonitor {
        reader: monitor.reader
        interval: monitor.cadence
        request: null
        onReceived: page => {
            monitor.receive(page, Date.now())
            if (!monitor.port) {
                request = null
            }
        }
    }

    onPortChanged: restart(true)
    onWatchingChanged: restart(false)
    Component.onCompleted: {
        mounted = true
        restart(true)
    }
}
