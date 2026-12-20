pragma Singleton
import QtQuick

QtObject {
    /**
     * Список фрагментов и действие под сообщением узнают одинаковые блоки.
     * Разбор только выделяет текст, не исполняя команды и не открывая ссылки.
     */
    function excerpts(page, text) {
        const pattern = page === "browser" ? /https?:\/\/[^\s<>()"`\]]+/gi
            : /^```(?:bash|sh|shell|zsh|powershell|console|cmd)\s*\r?\n([\s\S]*?)^```/gim
        const values = []
        let match
        while ((match = pattern.exec(text)) !== null) {
            const value = (match[1] ?? match[0]).trim()
            if (value) {
                values.push(value)
            }
        }
        return values
    }

    function tooltip(value: string): string {
        return value.replace(/&/g, "&amp;").replace(/</g, "&lt;")
    }

    function time(stamp) {
        return Qt.formatDateTime(new Date(stamp), "hh:mm")
    }

    function percent(value) {
        return Number.isFinite(value) ? Math.round(value) + "%" : "—"
    }

    // Часы с начала сессии могут выходить за сутки. Накопленное время
    // используется только при отсутствии отметки старта или на паузе.
    function elapsed(item, now) {
        const value = item.running !== false && item.started ? Math.max(0, now / 1000 - item.started)
            : item.elapsed
        const part = n => String(Math.floor(n)).padStart(2, "0")
        return part(value / 3600) + ":" + part((value / 60) % 60) + ":" + part(value % 60)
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
