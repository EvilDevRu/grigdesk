import QtQuick
import QtCore

QtObject {
    id: store
    required property int port
    property string remoteKey: ""
    property Settings storage: null
    property var removeStoredText: null
    readonly property string scope: port > 0 ? "local_" + port : port < 0 ? remoteKey : ""

    property var entries: ({})
    property var lastQuote: null
    readonly property var pending: new Map()
    readonly property var pasted: new Map()
    readonly property Timer save: Timer {
        interval: 400
        onTriggered: store.flush()
    }

    /**
     * Удалённая машина может получить другой номер при следующем запуске.
     * Без постоянного ключа, в том числе в демо, работаем только в памяти.
     */
    function key(id) {
        return (scope || port) + "_" + id
    }

    /**
     * Список и поле ввода читают один черновик. До первой правки берём
     * из профиля только текст этого чата, без путей и временных вложений.
     */
    function get(id) {
        const name = key(id)
        if (entries[name]) {
            return entries[name]
        }

        const text = id && scope && storage ? storage.value(name, "") : ""
        return {
            text: typeof text === "string" ? text : "",
            files: []
        }
    }

    /**
     * Ключ запоминаем при вводе, поэтому смена подключения до срабатывания
     * таймера не переносит текст. Записываем только изменённые разговоры.
     */
    function flush() {
        if (!storage || !pending.size) {
            return
        }

        save.stop()
        for (const [name, text] of pending) {
            if (!text && removeStoredText) {
                removeStoredText(name)
            } else {
                storage.setValue(name, text)
            }
        }
        storage.sync()
        pending.clear()
    }

    Component.onDestruction: flush()

    /**
     * Меняем объект целиком для подписчиков в списке и редакторе.
     * Пустые черновики удаляем, пути к файлам остаются только в памяти.
     */
    function put(id, text, files) {
        if (!id) {
            return
        }
        const name = key(id)
        const previous = get(id)
        if (scope && storage && previous.text !== text) {
            pending.set(name, text)
            if (!text) {
                flush()
            } else if (!save.running) {
                save.start()
            }
        }

        const next = Object.assign({}, entries)
        if (lastQuote?.key === name && text !== lastQuote.result) {
            lastQuote = null
        }
        // Если удалить запись не удалось, пустое значение в окне перекрывает
        // старый текст на диске. Иначе get() тут же вернул бы его в редактор.
        if (text || files.length || (scope && storage && storage.value(name, ""))) {
            next[name] = {
                text: text,
                files: Array.from(files)
            }
        } else {
            delete next[name]
        }
        entries = next

        for (const path of previous.files) {
            const reader = pasted.get(path)
            if (reader && !files.includes(path)
                    && !Object.values(next).some(draft => draft.files.includes(path))) {
                reader.releasePastedImage(path)
                pasted.delete(path)
            }
        }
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

    function attachPasted(id, file, reader) {
        if (!attach(id, [file])) {
            return false
        }

        pasted.set(file.toString(), reader)
        return true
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
     * И ожидание настройки, и квитанция относятся к конкретному сообщению.
     * Проверяем все вложения в исходном порядке, даже если текст совпадает.
     */
    function matches(job) {
        const draft = get(job.chatId)
        const sent = job.files || []
        return draft.text === job.text && draft.files.length === sent.length
            && draft.files.every((path, i) => path === sent[i])
    }

    function acknowledge(job) {
        if (!job.resume && matches(job)) {
            put(job.chatId, "", [])
        }
    }
}
