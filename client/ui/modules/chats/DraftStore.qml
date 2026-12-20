import QtQuick

QtObject {
    id: store
    required property int port
    property var entries: ({})
    property var lastQuote: null

    /**
     * Порт входит в ключ даже в автономном примере. При совпадении имён чатов
     * на разных серверах ни текст, ни список файлов не пересекаются.
     */
    function key(id) {
        return port + "_" + id
    }

    function get(id) {
        return entries[key(id)] || {text: "", files: []}
    }

    /**
     * Меняем объект целиком для подписчиков в списке и редакторе.
     * Пустые черновики удаляем, пути к файлам остаются только в памяти.
     */
    function put(id, text, files) {
        if (!id) {
            return
        }
        const next = Object.assign({}, entries)
        if (lastQuote?.key === key(id) && text !== lastQuote.result) {
            lastQuote = null
        }
        if (text || files.length) {
            next[key(id)] = {text: text, files: Array.from(files)}
        } else {
            delete next[key(id)]
        }
        entries = next
    }

    /**
     * Каждый файл попадает в черновик один раз. При превышении лимита
     * сохраняем исходный список без частичного добавления.
     */
    function attach(id, selected) {
        const draft = get(id)
        const files = Array.from(draft.files)
        for (const url of selected) {
            const path = url.toString()
            if (!files.includes(path)) {
                files.push(path)
            }
        }
        if (files.length > 8) {
            return false
        }
        put(id, draft.text, files)
        return true
    }

    function detach(id, index) {
        const draft = get(id)
        put(id, draft.text, draft.files.filter((_, i) => i !== index))
    }

    /**
     * Распознанный текст дополняет последнюю редакцию исходного черновика.
     * Выбор другой беседы во время распознавания не меняет адресата.
     */
    function append(id, text) {
        const original = get(id)
        const prefix = original.text && !original.text.endsWith(" ") ? " " : ""
        put(id, original.text + prefix + text, original.files)
    }

    /**
     * У каждой строки вывода свой знак цитаты. Существующий текст и файлы
     * сохраняются, а отправку по-прежнему запускает только редактор чата.
     */
    function quote(id, text) {
        if (!id || !text.trim()) {
            return
        }
        const draft = get(id)
        const lines = text.replace(/\r\n?/g, "\n").split("\n").map(line => "> " + line)
        const result = draft.text + (draft.text ? "\n\n" : "") + lines.join("\n") + "\n"
        put(id, result, draft.files)
        lastQuote = {key: key(id), before: draft.text, result: result}
    }

    function canUndoQuote(id) {
        return lastQuote?.key === key(id) && get(id).text === lastQuote.result
    }

    function undoQuote(id) {
        if (canUndoQuote(id)) {
            put(id, lastQuote.before, get(id).files)
        }
    }

    /**
     * Заголовок с путём и блок кода начинают новый абзац. Вложения
     * и набранная вручную часть исходного черновика остаются на месте.
     */
    function appendBlock(id, text) {
        const draft = get(id)
        const separator = draft.text && !draft.text.endsWith("\n\n") ? "\n\n" : ""
        put(id, draft.text + separator + text, draft.files)
    }

    /**
     * Квитанция относится к тому составу сообщения, который ушёл на сервер.
     * Текст или вложения, изменённые после отправки, сохраняются.
     */
    function acknowledge(job) {
        const draft = get(job.chatId)
        const sent = job.files || []
        if (draft.text === job.text && draft.files.length === sent.length
                && draft.files.every((path, i) => path === sent[i])) {
            put(job.chatId, "", [])
        }
    }
}
