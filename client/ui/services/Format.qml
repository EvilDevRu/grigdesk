pragma Singleton
import QtQuick

QtObject {
    function isChatImage(path) {
        return /\.(png|jpe?g|gif|webp)$/i.test(path)
    }

    /**
     * В адресах встречаются скобки в именах страниц и квадратные скобки
     * в адресах IPv6. Закрывающую скобку самой разметки оставляем снаружи.
     */
    function webPattern() {
        return /https?:\/\/(?:[^\s<>()"`\[\]«»“”]|\([^\s<>()]*\)|\[[^\s<>\[\]]*\])+/gi
    }

    /**
     * Только внутренние ссылки Qt содержат закодированный путь файла.
     * Для адресов сайтов сохраняем исходное экранирование и параметры.
     */
    function chatFilePath(link) {
        const match = /^grigdesk-(?:result|media:(?:play|save)):(.+)$/.exec(link)
        if (!match) {
            return ""
        }

        try {
            return decodeURIComponent(match[1])
        } catch (error) {
            return ""
        }
    }

    /**
     * В простом тексте, например в вопросе, нет якорей Markdown. Берём
     * только адрес под указателем, пропуская пунктуацию в конце фразы.
     */
    function webLinkAt(text, position) {
        const pattern = webPattern()
        let match
        while ((match = pattern.exec(text)) !== null && match.index <= position) {
            const address = match[0].replace(/[.,;:!?…]+$/, "")
            if (position < match.index + address.length) {
                return address
            }
        }

        return ""
    }

    /**
     * Список фрагментов и действие под сообщением узнают одинаковые блоки.
     * Разбор только выделяет текст, не исполняя команды и не открывая ссылки.
     */
    function excerpts(page, text) {
        const pattern = page === "browser" ? webPattern()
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

    /**
     * Составной ключ Harness хранит источник и модель. Для подписи без каталога
     * берём только имя модели, ключ для запуска и поиска оставляем целым.
     */
    function modelLabel(entry, id) {
        const name = entry?.name || id || ""
        if (!name.startsWith("[")) {
            return name
        }

        try {
            const pair = JSON.parse(name)
            if (Array.isArray(pair) && pair.length === 2
                    && pair.every(value => typeof value === "string" && value.trim())) {
                return pair[1].trim()
            }
        } catch (error) {
            // Обычное название модели тоже может начинаться со скобки.
        }
        return name
    }

    function time(stamp) {
        return Qt.formatDateTime(new Date(stamp), "hh:mm")
    }

    // У короткой записи показываем только минуты и секунды.
    // Для длинных встреч и аудиокниг часы не сбрасываются на границе суток.
    function mediaTime(seconds) {
        const value = Math.max(0, Math.floor(seconds || 0))
        const h = Math.floor(value / 3600)
        const m = Math.floor(value / 60) % 60
        return (h ? h + ":" : "") + String(m).padStart(2, "0") + ":" + String(value % 60).padStart(2, "0")
    }

    // Сравниваем короткие дубли до десятых секунды. Для студии и вложенной
    // записи сцены используем одинаковое округление и разделитель языка окна.
    function audioTime(seconds, language) {
        const ticks = Math.round(Math.max(0, seconds) * 10)
        return mediaTime(ticks / 10) + Qt.locale(language).decimalPoint + ticks % 10
    }

    // У обращения и переписки один формат ссылки. Кнопка с названием
    // канала открывает только известный адрес сообщения или задачи GitHub.
    function incomingLink(item) {
        const url = item?.source?.url || ""
        if (item?.channel?.id === "telegram") {
            return /^https:\/\/t\.me\/(?:c\/\d+|[a-zA-Z][a-zA-Z0-9_]{4,31})\/\d+(?:\/\d+)?$/.test(url)
                ? url : ""
        }
        if (item?.channel?.id === "github") {
            return /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/issues\/\d+$/.test(url) ? url : ""
        }
        return ""
    }

    /**
     * В русском языке для 11–14 предметов форма отличается от 1–4.
     * В английском единственное число применяется только к одному предмету.
     */
    function plural(language, count, one, few, many) {
        const last = count % 10
        const teen = count % 100 >= 11 && count % 100 <= 14
        const form = language === "ru" ? (teen || last === 0 || last > 4 ? many : last === 1 ? one : few)
            : (count === 1 ? one : many)
        return form.replace("{count}", count)
    }

    // Если один из замеров недоступен, показываем прочерк. Выбор разряда
    // двоичный, подписи и десятичный разделитель берём из языка клиента.
    function binarySize(value, units, language) {
        if (!Number.isFinite(value) || value < 0) {
            return "—"
        }
        let i = 0
        while (value >= 1024 && i < units.length - 1) {
            i++
            value /= 1024
        }
        const text = value.toFixed(i > 0 && value < 100 ? 1 : 0).replace(/\.0+$/, "")
        return (language === "ru" ? text.replace(".", ",") : text) + " " + units[i]
    }

    function percent(value) {
        return Number.isFinite(value) ? Math.round(value) + "%" : "—"
    }

    // Часы с начала сессии могут выходить за сутки. Накопленное время
    // используется только при отсутствии отметки старта или на паузе.
    function elapsed(item, now) {
        const value = item.running !== false && item.started ? Math.max(0, now / 1000 - item.started)
            : item.elapsed
        return duration(value)
    }

    // Длительность и обратный отсчёт сохраняют полные часы после первых суток.
    // Одинаковая длина частей удерживает цифры на месте при смене секунды.
    function duration(value) {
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
