import QtQuick

QtObject {
    id: forecast

    required property bool active
    required property var reader
    required property var feed
    property var report: null
    property var pending: null
    property bool loading: false
    property bool syncFailed: false

    onActiveChanged: {
        if (active) {
            sync()
        } else {
            reader?.reset()
            report = null
            pending = null
            loading = false
            syncFailed = false
        }
    }

    /**
     * Проверяем размещение при подключении и изменении каталога.
     * Запоздалый ответ от прежнего размещения отзывается через PageReader.
     */
    function sync() {
        if (!reader) {
            return
        }
        if (loading) {
            reader.reset()
        }
        loading = true
        syncFailed = false
        pending = null
        reader.fetch({module: "resetForecast", kind: "list"})
    }

    /**
     * После разрыва поздний ответ уже не подтверждает свежесть снимка.
     * Следующий сигнал сначала должен подтвердить размещение через каталог.
     */
    function failSync() {
        if (loading) {
            loading = false
            reader.reset()
        }
        pending = null
        syncFailed = true
        if (report) {
            report = Object.assign({}, report, {stale: true, grantStale: true})
        }
    }

    property Connections notices: Connections {
        target: forecast.active ? forecast.feed : null

        function onResetNotice(notice) {
            if (notice.error || notice.end) {
                forecast.failSync()
                return
            }
            if (notice.sync || notice.resetSync) {
                forecast.sync()
                return
            }
            if (forecast.syncFailed) {
                forecast.sync()
            }
            // До ответа каталога сохраняем только последнее событие. Скрытое
            // размещение не может появиться снова из-за фоновой выдачи.
            if (forecast.loading) {
                forecast.pending = notice.resetReport
            } else if (forecast.report) {
                forecast.report = notice.resetReport
            }
        }
    }

    property Connections result: Connections {
        target: forecast.active ? forecast.reader : null

        function onReceived(page) {
            if (!forecast.loading) {
                return
            }
            forecast.loading = false
            if (page.error) {
                forecast.failSync()
                return
            }
            forecast.report = page.rows ? forecast.pending ?? page.rows : null
            forecast.pending = null
        }
    }
}
