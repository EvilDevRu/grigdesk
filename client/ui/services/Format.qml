pragma Singleton
import QtQuick

QtObject {
    function tooltip(value: string): string {
        return value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    }

    function time(stamp) {
        return Qt.formatDateTime(new Date(stamp), "hh:mm")
    }

    function date(stamp, compact = false) {
        return Qt.formatDate(new Date(stamp), compact ? "dd.MM" : "dd.MM.yyyy")
    }

    function sameDate(first, second) {
        return new Date(first).toDateString() === new Date(second).toDateString()
    }

    /**
     * Группируем по местному календарю. В день перехода на летнее время
     * предыдущая полночь может отстоять от сегодняшней не на 24 часа.
     */
    function day(stamp, today) {
        if (sameDate(stamp, today)) {
            return "today"
        }
        const previous = new Date(today)
        previous.setDate(previous.getDate() - 1)
        return sameDate(stamp, previous) ? "yesterday" : "earlier"
    }
}
