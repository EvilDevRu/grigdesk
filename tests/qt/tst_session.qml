import QtQuick
import QtTest
import QtCore
import "../../client/ui/state" as State
import "../../client/ui/components" as Components
import "../../client/ui/modules/chats" as Chats
import "../../client/ui/services" as Services

TestCase {
    id: test
    name: "ChatState"

    component Reader: QtObject {
        property var last: null
        signal received(var page)
        signal invalidated()
        function reset() {
            last = null
        }
        function fetch(request) {
            last = request
        }
    }

    Reader { id: writerStub }
    QtObject {
        id: readers
        property Component factory: Component { Reader {} }
        function independent(owner) {
            return factory.createObject(owner)
        }
    }
    Reader { id: registry }
    Reader { id: recognition }
    Reader { id: listReader }

    Component {
        id: newChat
        Chats.ChatStart {
            list: chats
            listVerified: true
            history: Chats.Pages { reader: Reader {} }
            onCreated: (row, foreground) => {
                if (foreground) {
                    desk.session.selected = row
                }
            }
        }
    }

    Chats.Pages {
        id: chats
        reader: listReader
    }

    QtObject {
        id: transcript
        property bool loading: false
        property string failure: ""
        property string requested: ""
        signal loaded(bool continuation)
        function reset(query) {
            requested = query.chatId || ""
        }
        function refresh() {
            requested = session.chatId
        }
    }

    QtObject {
        id: microphoneStub
        property var pending: []
        signal captured(string pcm, bool cancelled, bool more)
        function start() {
        }
        function stop(cancelled) {
            if (cancelled) {
                discardParts()
            }
            captured("pcm", cancelled, pending.length > 0)
        }
        function nextPart() {
            const part = pending.shift()
            captured(part, false, pending.length > 0)
        }
        function discardParts() {
            pending = []
        }
    }

    Chats.DraftStore {
        id: draftStore
        port: 8140
    }

    State.Catalog {
        id: directory
        reader: registry
        workspaceReader: Reader {}
    }

    Chats.ChatSession {
        id: session
        history: transcript
        writer: writerStub
        monitor: readers
        receiptReader: readers
        inTurnReady: true
        live: null
        drafts: draftStore
        catalog: directory
        canSend: true
        compactWindow: 1000
    }

    SignalSpy {
        id: problems
        target: session
        signalName: "failed"
    }

    Chats.Dictation {
        id: voice
        drafts: draftStore
        microphone: microphoneStub
        reader: recognition
        active: true
        localMode: true
        chatId: session.chatId
    }

    SignalSpy {
        id: speechFailures
        target: voice
        signalName: "failed"
    }

    Chats.ChatForm {
        id: form
        catalog: directory
        chat: session.selected || ({})
    }

    Chats.WorkspaceModel {
        id: workspace
    }

    Components.ModelPickerState {
        id: picker
        catalog: directory
        labels: ({
            modelFavorites: "Избранное",
            modelRecent: "Недавние",
            modelResults: "Найдено"
        })
        currentKey: "A/one"
        favorites: []
        recent: []
    }

    Services.Profile {
        id: profile
        storage.location: "file://" + StandardPaths.writableLocation(StandardPaths.AppConfigLocation)
            + "/model-history-test.ini"
    }

    Chats.ModelHistory {
        id: library
        port: 8140
        profile: profile
        storage.location: profile.storage.location
    }

    /**
     * Каждый сценарий начинает с отдельной пустой сессии.
     * Очереди отвечают только по команде теста, без таймеров сети и записи звука.
     */
    function init() {
        failOnWarning(/.*/)
        draftStore.port = 8140
        draftStore.entries = {}
        draftStore.lastQuote = null
        session.live = null
        session.inTurnReady = true
        session.connected = true
        session.open({id: "a"}, false)
        problems.clear()
        writerStub.last = null
        transcript.requested = ""
        directory.models = []
        directory.error = ""
        directory.fetching = false
        directory.tasks = []
        directory.showAllModels = false
        library.port = 8140
        library.storage.index = ""
        picker.favorites = []
        picker.recent = []
        picker.untrustedOnly = false
        picker.reset()
    }

    /**
     * Карточка и начальная шапка используют один номер до загрузки каталога.
     * Ручная подпись сильнее обновления задачи и пустой заглушки.
     */
    function test_chatLabel() {
        const row = chats.card({id: "a", taskId: 1234, title: ""})
        session.open(row, false)
        compare(directory.chatLabel(row, "New chat"), "#1234")
        directory.tasks = [{id: "1234", title: "Импорт данных"}]
        compare(directory.chatLabel(session.selected, "New chat"), "#1234 Импорт данных")
        directory.tasks = [{id: 1234, title: "Экспорт данных"}]
        compare(directory.chatLabel(row, "New chat"), "#1234 Экспорт данных")
        row.title = "Моя тема"
        compare(directory.chatLabel(row, "New chat"), "Моя тема")
        compare(directory.chatLabel({}, "New chat"), "New chat")
    }

    /**
     * Сохраняются пары, а не позиции каталога. У второго подключения своя история.
     * При повреждении локальной записи остальные настройки остаются доступными.
     */
    function test_library() {
        library.toggle("A/one")
        library.remember("A/one")
        library.remember("B/one")
        library.remember("A/one")
        compare(library.recent, ["A/one", "B/one"])
        compare(library.favorites, ["A/one"])
        library.port = -2
        compare(library.recent.length, 0)
        compare(library.favorites.length, 0)
        library.toggle("B/one")
        library.port = 8140
        compare(library.favorites, ["A/one"])
        library.toggle("A/one")
        compare(library.favorites.length, 0)
        library.storage.index = "{"
        compare(library.recent.length, 0)
    }

    /**
     * Свежее чтение имеет приоритет над ответом на более раннюю запись.
     * Отключение между двумя нажатиями также останавливает отложенную команду.
     */
    function test_staleTuning() {
        directory.models = [{provider: "A", id: "one", efforts: ["high"]}]
        session.selected = {
            id: "a",
            revision: 1,
            modelRef: {provider: "A", model: "one"},
            mode: "read",
            effort: "",
            speed: ""
        }
        session.tune("high", "")
        session.tune("", "")
        session.selected = Object.assign({}, session.selected, {revision: 3})
        writerStub.received({chat: Object.assign({id: "a", revision: 2}, writerStub.last.options)})
        compare(session.selected.revision, 3)
        compare(session.response.effort, "")
        compare(writerStub.last.revision, 1)
        verify(!session.busy)

        session.tune("high", "")
        session.tune("", "")
        session.connected = false
        writerStub.received({chat: Object.assign({id: "a", revision: 4}, writerStub.last.options)})
        session.connected = true
        compare(session.selected.revision, 4)
        compare(session.response.effort, "high")
        compare(writerStub.last.revision, 3)
        verify(!session.busy)
        verify(!session.queuedTuning)
    }

    /**
     * Провайдеры с одинаковой моделью попадают в разные группы избранного.
     * Поиск видит псевдонимы за пределами выбранной группы и не меняет фильтр.
     */
    function test_picker() {
        directory.models = [
            {provider: "A", id: "one", name: "One", untrustedText: true},
            {provider: "B", providerName: "Beta", id: "one", name: "One", aliases: ["model-1.0"]},
            {provider: "B", id: "two", untrustedText: true},
            {provider: "C", id: "hidden", extra: true}
        ]
        picker.reset()
        compare(picker.active, "all")
        compare(picker.providers.length, 2)
        compare(picker.providers[1].entries.length, 2)
        picker.group = "provider:A"
        compare(picker.rows.length, 1)
        picker.query = "Beta model10"
        compare(picker.active, "all")
        compare(picker.rows[0].key, "B/one")
        picker.query = "one"
        compare(picker.rows.length, 2)
        picker.query = "hidden"
        compare(picker.rows.length, 0)
        picker.query = ""
        compare(picker.active, "provider:A")

        picker.favorites = ["B/one", "C/hidden"]
        picker.recent = ["B/one", "A/one", "B/two"]
        picker.reset()
        compare(picker.active, "quick")
        compare(picker.rows.map(row => row.key), ["B/one", "A/one", "B/two"])
        compare(picker.rows[1].heading, "Недавние")
        picker.untrustedOnly = true
        compare(picker.rows.map(row => row.key), ["A/one", "B/two"])
        compare(picker.providers[1].entries.length, 1)
        picker.query = "model10"
        compare(picker.rows.length, 0)
        picker.untrustedOnly = false
        picker.query = ""
        directory.models = directory.models.slice(1, 3).reverse()
        verify(!picker.multiple)
        compare(picker.rows.map(row => row.key), ["B/one", "B/two"])
    }

    /**
     * Два быстрых нажатия образуют последовательность записей без потери первого поля.
     * Ответ первой записи не сбрасывает второе поле и не перезагружает ленту.
     */
    function test_tune() {
        directory.models = [{provider: "A", id: "one", efforts: ["high"], chatSpeedModes: ["fast"]}]
        session.selected = {
            id: "a",
            revision: 5,
            modelRef: {provider: "A", model: "one"},
            mode: "read",
            effort: "",
            speed: ""
        }
        session.tune("high", "")
        session.tune("high", "fast")
        verify(session.tuning)
        verify(session.canPost && session.canEditOptions)
        verify(!session.editable && !session.writable)
        compare(writerStub.last.kind, "options")
        compare(writerStub.last.options.speed, "")
        compare(session.response.speed, "fast")
        const head = Object.assign({id: "a", revision: 6}, writerStub.last.options)
        writerStub.received({chat: head})
        compare(writerStub.last.revision, 6)
        compare(writerStub.last.options.effort, "high")
        compare(writerStub.last.options.mode, "read")
        compare(writerStub.last.options.speed, "fast")
        verify(session.busy)
        writerStub.received({chat: Object.assign({id: "a", revision: 7}, writerStub.last.options)})
        compare(session.selected.speed, "fast")
        compare(transcript.requested, "")
        verify(!session.busy)

        session.tune("", "")
        session.tune("high", "")
        session.open({id: "b"}, false)
        writerStub.received({chat: Object.assign({id: "a", revision: 8}, writerStub.last.options)})
        compare(writerStub.last.chatId, "a")
        compare(writerStub.last.revision, 8)
        writerStub.received({error: "expired"})
        compare(session.chatId, "b")
        compare(transcript.requested, "b")
        verify(!session.busy)
        verify(!session.queuedTuning)
    }

    /**
     * Удерживаем запись скорости. Следующее действие должно использовать
     * последнюю подтверждённую ревизию, а не ревизию при нажатии.
     */
    function startTuning() {
        directory.models = [{provider: "A", id: "one", efforts: ["high"], chatSpeedModes: ["fast"]}]
        session.selected = {
            id: "a",
            revision: 5,
            modelRef: {provider: "A", model: "one"},
            mode: "read",
            effort: "",
            speed: ""
        }
        draftStore.put("a", "текст", ["file:///picture.jpg"])
        session.tune("", "fast")
        verify(session.canPost && session.canEditOptions)
    }

    /**
     * Два изменения ответа и повторный Enter дают одну отправку после обеих
     * квитанций. Вложение остаётся в черновике до подтверждения сообщения.
     */
    function test_sendAfterTuning() {
        startTuning()
        session.tune("high", "fast")
        session.perform("send", draftStore.get("a"))
        verify(session.waitingToSend && !session.canPost && !session.canEditOptions)
        session.perform("send", {text: "повтор", files: []})
        session.tune("", "")
        compare(writerStub.last.kind, "options")
        writerStub.received({chat: Object.assign({id: "a", revision: 6}, writerStub.last.options)})
        compare(writerStub.last.kind, "options")
        compare(writerStub.last.options.effort, "high")
        verify(session.waitingToSend)
        writerStub.received({chat: Object.assign({id: "a", revision: 7}, writerStub.last.options)})
        compare(writerStub.last.kind, "send")
        compare(writerStub.last.revision, 7)
        compare(writerStub.last.text, "текст")
        compare(writerStub.last.files, ["file:///picture.jpg"])
        verify(session.posting && !session.waitingToSend)
        compare(draftStore.get("a").text, "текст")
        writerStub.received({})
        compare(draftStore.get("a").text, "")
        verify(!session.busy)
    }

    function test_cancelAfterTuning_data() {
        return ["error", "conflict", "chat", "offline", "text", "files", "otherTurn"].map(tag => ({tag}))
    }

    /**
     * Смена чата, разрыв связи, новая редакция и посторонний ход не должны
     * запускать старый текст. Не превращаем сообщение в уточнение чужому ходу.
     */
    function test_cancelAfterTuning(data) {
        startTuning()
        session.perform("send", draftStore.get("a"))
        const head = Object.assign({id: "a", revision: 6}, writerStub.last.options)
        if (data.tag === "chat") {
            session.open({id: "b"}, false)
            session.open({id: "a"}, false)
        } else if (data.tag === "offline") {
            session.connected = false
            session.connected = true
        } else if (data.tag === "text") {
            draftStore.append("a", "новый")
        } else if (data.tag === "files") {
            draftStore.detach("a", 0)
        } else if (data.tag === "conflict") {
            session.selected = Object.assign({}, head, {revision: 7})
        } else if (data.tag === "otherTurn") {
            session.live = {chatId: "a", busy: true, ready: true, runId: "other"}
        }
        writerStub.received(data.tag === "error" ? {error: "noModel"} : {chat: head})
        compare(writerStub.last.kind, "options")
        verify(!session.waitingToSend && !session.busy)
        compare(draftStore.get("a").text, data.tag === "text" ? "текст новый" : "текст")
        compare(draftStore.get("a").files.length, data.tag === "files" ? 0 : 1)
    }

    /**
     * Подтверждение сброса относится к исходному исполнителю. Не разрешаем
     * другой записи вклиниться между настройкой и сменой модели.
     */
    function test_modelAfterTuning() {
        startTuning()
        const source = session.selected.modelRef
        const target = {provider: "B", model: "two"}
        const options = {modelRef: target, mode: "read", speed: "standard", effort: ""}
        session.perform("options", {options, resetFrom: source})
        verify(!session.canEditOptions && !session.canPost)
        compare(writerStub.last.options.modelRef, source)
        writerStub.received({chat: Object.assign({id: "a", revision: 6}, writerStub.last.options)})
        compare(writerStub.last.kind, "options")
        compare(writerStub.last.revision, 6)
        compare(writerStub.last.resetFrom, source)
        compare(writerStub.last.options.modelRef, target)
        writerStub.received({chat: Object.assign({id: "a", revision: 7}, options)})
        verify(session.editable)
        compare(session.selected.modelRef, target)
        compare(draftStore.get("a").text, "текст")
    }

    /**
     * Каталог имеет приоритет над сохранённым ключом. Без него краткая подпись
     * берётся только из пары непустых строк, обычные имена остаются как есть.
     */
    function test_modelLabel() {
        const key = '["official","flash"]'
        compare(Services.Format.modelLabel({name: "Flash 4.1"}, key), "Flash 4.1")
        compare(Services.Format.modelLabel({name: key}, key), "flash")
        compare(Services.Format.modelLabel(null, key), "flash")
        compare(Services.Format.modelLabel(null, '["a"," b "]'), "b")
        compare(Services.Format.modelLabel(null, "old"), "old")
        compare(Services.Format.modelLabel(null, ""), "")
        for (const raw of ["[test]", "[]", '["a",3]', '["","b"]', '["a","b","c"]']) {
            compare(Services.Format.modelLabel(null, raw), raw)
        }
    }

    /**
     * Список может прийти до каталога. Явная пара имеет приоритет, а модель
     * без исполнителя пригодна для выбора значка только при одном совпадении.
     */
    function test_listProviders() {
        const head = {
            id: "a",
            title: "Тема",
            model: "one",
            previewSource: "",
            updatedAt: 1,
            pinned: false,
            unread: true,
            hasDraft: false
        }
        const ref = {
            provider: "B",
            model: "two"
        }

        chats.reset({kind: "list"})
        listReader.received({
            rows: [head, Object.assign({}, head, {id: "b", modelRef: ref})],
            cursor: ""
        })
        compare(chats.get(0).provider, "")
        compare(chats.get(0).modelName, "one")
        compare(chats.get(1).provider, "B")
        compare(chats.get(1).modelName, "two")

        directory.models = [{provider: "A", id: "one"}]
        session.open(head, false)
        compare(session.displayModel.provider, "A")
        verify(!session.modelInfo)
        compare(directory.chatModel("", "one").provider, "A")
        verify(!directory.chatModel("B", "one"))
        directory.models = directory.models.concat([{provider: "B", id: "one"}])
        verify(!session.displayModel)
        verify(!directory.chatModel("", "one"))
        compare(directory.chatModel("B", "one").provider, "B")
        directory.models = []
    }

    /**
     * Одинаковые идентификаторы разговоров встречаются на разных серверах.
     * Проверяем независимость файлов, снятие вложения и отказ при переполнении.
     */
    function test_drafts() {
        draftStore.put("a", "текст", [])
        verify(draftStore.attach("a", ["one", "one", "two"]))
        verify(!draftStore.attach("a", ["3", "4", "5", "6", "7", "8", "9"]))
        compare(draftStore.get("a").files, ["one", "two"])
        draftStore.port = 0
        compare(draftStore.get("a").text, "")
        draftStore.put("a", "демо", [])
        draftStore.port = 8140
        draftStore.detach("a", 0)
        compare(draftStore.get("a").files, ["two"])
        compare(draftStore.get("a").text, "текст")
    }

    /**
     * Вывод терминала добавляем в правильное окно редактирования.
     * Отмена затрагивает только прежнюю версию текста в той же беседе.
     */
    function test_terminalQuote() {
        draftStore.put("a", "текст", ["file"])
        draftStore.quote("a", "один\r\nдва")
        compare(draftStore.get("a").text, "текст\n\n> один\n> два\n")
        compare(draftStore.get("a").files, ["file"])
        verify(!draftStore.canUndoQuote("b"))
        draftStore.port = 0
        verify(!draftStore.canUndoQuote("a"))
        draftStore.port = 8140
        draftStore.attach("a", ["new"])
        draftStore.undoQuote("a")
        compare(draftStore.get("a").text, "текст")
        compare(draftStore.get("a").files, ["file", "new"])
        draftStore.quote("a", "строка")
        draftStore.append("a", "добавление")
        verify(!draftStore.canUndoQuote("a"))
        draftStore.undoQuote("a")
        verify(draftStore.get("a").text.endsWith("добавление"))
        compare(writerStub.last, null)
    }

    /**
     * Пока запрос в пути, пользователь может дописать другой черновик.
     * Только подтверждение сервера удаляет отправленный вариант черновика.
     */
    function test_receipt() {
        draftStore.put("a", "первое", ["один"])
        session.perform("send", draftStore.get("a"))
        session.perform("rename", {title: "другое"})
        compare(writerStub.last.kind, "send")
        draftStore.put("a", "первое", ["два"])
        session.open({id:"b"}, false)
        draftStore.put("b", "второе", [])
        writerStub.received({})
        compare(session.chatId, "b")
        compare(draftStore.get("a").files, ["два"])
        compare(draftStore.get("b").text, "второе")
        session.perform("send", draftStore.get("b"))
        writerStub.received({error: "expired"})
        compare(draftStore.get("b").text, "второе")
        compare(problems.signalArguments[0][0], "chatSendChanged")
        compare(transcript.requested, "b")
        session.perform("send", draftStore.get("b"))
        writerStub.received({error: "incompatible"})
        compare(draftStore.get("b").text, "второе")
        session.perform("send", draftStore.get("b"))
        writerStub.received({turnId: "turn", state: "checking"})
        compare(draftStore.get("b").text, "второе")
        session.follow("poll")
        session.turn.reader.received({error: "unknownTurn"})
        compare(draftStore.get("b").text, "второе")
        session.perform("send", draftStore.get("b"))
        writerStub.received({turnId: "next", state: "checking"})
        session.follow("poll")
        session.turn.reader.received({state: "queued"})
        compare(draftStore.get("b").text, "")
        session.follow("poll")
        session.turn.reader.received({state: "done"})
        compare(transcript.requested, "b")
    }

    /**
     * Разговор запущен с другого устройства. Даже если своё сообщение принято,
     * не очищаем новую редакцию черновика и не присваиваем себе чужой запуск.
     */
    function test_liveClarification() {
        directory.models = [{provider: "A", id: "one", inTurnText: true, inTurnImages: true}]
        session.selected = {id: "a", revision: 3, modelRef: {provider: "A", model: "one"}}
        session.live = {chatId: "a", busy: true, ready: true, runId: "current-run", turnId: "host"}
        verify(session.working && !session.running && !session.canStop)
        verify(!session.editable && session.canPost)
        verify(session.canClarify([]))
        verify(session.canClarify(["file:///photo.PNG"]))
        verify(!session.canClarify(["file:///photo.png", "file:///memo.txt"]))
        draftStore.put("a", "уточнение", [])
        session.perform("send", draftStore.get("a"))
        compare(writerStub.last.kind, "clarify")
        compare(writerStub.last.runId, "current-run")
        writerStub.received({state: "accepted", messageId: "note"})
        verify(session.checkingNote && !session.canPost)
        compare(draftStore.get("a").text, "уточнение")
        draftStore.put("a", "новый текст", [])
        const receiptStub = session.clarification.reader
        session.clarification.check.send("receipt")
        compare(receiptStub.last.runId, "current-run")
        compare(receiptStub.last.messageId, "note")
        verify(!receiptStub.last.text && !receiptStub.last.files)
        receiptStub.received({state: "forwarded", messageId: "another"})
        verify(session.checkingNote)
        session.clarification.check.send("receipt")
        receiptStub.received({state: "consumed", messageId: "note"})
        compare(draftStore.get("a").text, "новый текст")
        verify(!session.busy && !session.turn)
        session.perform("send", draftStore.get("a"))
        writerStub.received({state: "forwarded", messageId: "another"})
        compare(draftStore.get("a").text, "")
    }

    /**
     * Разрыв не преобразует уточнение в повторный POST. При отказе
     * и неопределённом исходе текст остаётся в исходном разговоре.
     */
    function test_noteInterrupted() {
        directory.models = [{provider: "A", id: "one", inTurnText: true}]
        session.selected = {id: "a", revision: 4, modelRef: {provider: "A", model: "one"}}
        session.live = {chatId: "a", busy: true, ready: true, runId: "current-run"}
        verify(!session.canClarify(["file:///photo.png"]))
        draftStore.put("a", "важно", [])
        session.perform("send", draftStore.get("a"))
        writerStub.received({error: "chatNoteClosed"})
        compare(draftStore.get("a").text, "важно")
        compare(problems.signalArguments[0][0], "chatNoteClosed")
        session.perform("send", draftStore.get("a"))
        writerStub.received({state: "checking", messageId: "unclear"})
        const note = session.clarification
        const receiptStub = note.reader
        session.connected = false
        note.check.send("receipt")
        compare(receiptStub.last, null)
        session.open({id: "b"}, false)
        session.connected = true
        verify(session.canPost)
        writerStub.reset()
        for (let i = 0; i < 4; ++i) {
            note.check.send("receipt")
            compare(receiptStub.last.chatId, "a")
            receiptStub.received({state: "checking", messageId: "unclear"})
        }
        compare(writerStub.last, null)
        verify(!session.turn && !session.busy)
        compare(problems.signalArguments[1][0], "chatNoteUncertain")
        compare(draftStore.get("a").text, "важно")
        compare(draftStore.get("b").text, "")
    }

    /**
     * Пока сервер проверяет доставку уточнения, доступна отправка во второй чат.
     * Потеря связи отменяет оба чтения, после подключения квитанции остаются раздельными.
     */
    function test_parallelNotes() {
        directory.models = [{
            provider: "A",
            id: "one",
            inTurnText: true
        }]
        const checks = []
        for (const id of ["a", "b"]) {
            session.selected = {
                id: id,
                modelRef: {provider: "A", model: "one"}
            }
            session.live = {
                chatId: id,
                busy: true,
                ready: true,
                runId: "run-" + id
            }
            verify(session.canPost)
            draftStore.put(id, "уточнение " + id, [])
            session.perform("send", draftStore.get(id))
            compare(writerStub.last.runId, "run-" + id)
            writerStub.received({state: "checking", messageId: "note-" + id})
            checks.push(session.clarification.check)
            session.clarification.check.send("receipt")
            verify(!session.canPost)
        }

        session.connected = false
        verify(checks.every(check => !check.reader.last))
        session.connected = true
        for (const check of checks) {
            check.send("receipt")
        }
        checks[0].reader.received({state: "consumed", messageId: "note-a"})
        compare(draftStore.get("a").text, "")
        compare(draftStore.get("b").text, "уточнение b")
        verify(!session.canPost)
        checks[1].reader.received({state: "forwarded", messageId: "note-b"})
        verify(session.canPost)
        compare(session.notes.length, 0)
    }

    /**
     * Уточнение из окна автора не подменяет идентификатор основного хода.
     * Если исполнитель отказался от уточнения, можно исправить черновик.
     */
    function test_clarifyOwnTurn() {
        directory.models = [{
            provider: "A",
            id: "one",
            inTurnText: true
        }]
        session.selected = {
            id: "a",
            revision: 1,
            modelRef: {provider: "A", model: "one"}
        }
        session.perform("send", {text: "первое", files: []})
        writerStub.received({turnId: "our", state: "running"})
        session.live = {
            chatId: "a",
            busy: true,
            ready: true,
            runId: "running",
            turnId: "our"
        }
        verify(session.canStop && session.canPost)
        draftStore.put("a", "уточнение", [])
        session.perform("send", draftStore.get("a"))
        compare(writerStub.last.kind, "clarify")
        writerStub.received({messageId: "our-note", state: "failed"})
        compare(problems.signalArguments[0][0], "chatNoteFailed")
        compare(draftStore.get("a").text, "уточнение")
        compare(session.turn.turnId, "our")
        session.follow("poll")
        session.turn.reader.received({state: "done"})
        verify(!session.turn)
    }

    /**
     * Без канала уточнений возникает самостоятельный ход в очереди.
     * Остановить его можно лишь после запуска и при пустой очереди.
     */
    function test_queuedTurn() {
        const other = {chatId: "a", busy: true, ready: false, turnId: "other"}
        session.live = other
        verify(session.canPost && !session.canClarify([]))
        draftStore.put("a", "следующий", [])
        session.perform("send", draftStore.get("a"))
        compare(writerStub.last.kind, "send")
        writerStub.received({state: "queued", turnId: "our"})
        compare(draftStore.get("a").text, "")
        verify(session.running && !session.canStop)
        session.live = null
        verify(!session.canStop)
        session.live = Object.assign({}, other, {turnId: "our", queued: true})
        verify(!session.canStop)
        session.live = Object.assign({}, other, {turnId: "our"})
        verify(session.canStop)
        session.follow("poll")
        session.turn.reader.received({state: "done"})
        verify(!session.canStop)
        session.live = Object.assign({}, other, {compact: true})
        verify(!session.canPost)
    }

    /**
     * При потере подтверждения отслеживается тот же ход.
     * После перехода в другой разговор его историю не затрагиваем.
     */
    function test_monitor() {
        session.perform("send", {text: "запрос", files: []})
        writerStub.received({turnId: "turn", state: "checking"})
        verify(session.running)
        verify(!session.editable)
        const first = session.turn.reader
        session.follow("poll")
        compare(first.last.turnId, "turn")
        session.open({id: "b"}, false)
        verify(session.canPost && !session.working)
        transcript.requested = ""
        first.received({state: "done"})
        verify(session.canPost)
        compare(transcript.requested, "")
    }

    /**
     * Оба запроса уже в пути, когда пользователь возвращается к первому чату.
     * Ответы в обратном порядке меняют только свой прогресс и свой черновик.
     */
    function test_parallelChats() {
        session.selected = {
            id: "a",
            modelRef: {provider: "A", model: "one"}
        }
        draftStore.put("a", "первое", [])
        session.perform("send", draftStore.get("a"))
        writerStub.received({turnId: "first", state: "checking"})
        const first = session.turn.reader
        session.follow("poll")
        verify(!session.canPost)
        session.open({id: "b"}, false)
        verify(session.canPost && !session.working && !session.canStop)
        draftStore.put("b", "второе", [])
        session.perform("send", draftStore.get("b"))
        compare(writerStub.last.chatId, "b")
        compare(writerStub.last.kind, "send")
        writerStub.received({turnId: "second", state: "running"})
        const second = session.turn.reader
        verify(first !== second)
        compare(draftStore.get("b").text, "")
        compare(draftStore.get("a").text, "первое")
        compare(session.runningChats, ["b", "a"])
        session.follow("poll")
        compare(second.last.turnId, "second")
        session.open({id: "a"}, false)
        second.received({state: "running", turn: {steps: 1, actions: [{title: "шаг Б"}], rows: []}})
        compare(session.progress.turnId, "first")
        verify(!session.progress.turn)
        verify(!session.canPost)
        first.received({state: "running", turn: {steps: 1, actions: [{title: "шаг А"}], rows: []}})
        compare(session.progress.turn.steps, 1)
        compare(session.progress.provider, "A")
        compare(draftStore.get("a").text, "")
        session.live = {chatId: "a", turnId: "first", busy: true}
        verify(session.canStop)
        session.follow("stop")
        compare(first.last.kind, "stop")
        compare(first.last.chatId, "a")
        compare(first.last.turnId, "first")
        session.open({id: "b"}, false)
        first.received({state: "done"})
        compare(session.runningChats, ["b"])
        compare(session.progress.turn.actions[0].title, "шаг Б")
        session.live = {chatId: "b", turnId: "second", busy: true}
        verify(session.canStop)
        session.follow("poll")
        second.received({state: "done"})
        compare(session.runningChats.length, 0)
    }

    /**
     * Индикатор показывает запуск сервера, когда известен его turnId, иначе
     * свой ход. Снимок шагов и время старта переживают смену чата; чужой запуск
     * не получает права остановки, а сообщение в очереди не выдаётся за работу.
     */
    function test_turnProgress() {
        session.selected = {id: "a", revision: 1, modelRef: {provider: "A", model: "one"}}
        session.perform("send", {text: "первое", files: []})
        writerStub.received({turnId: "ours", state: "queued"})
        const before = Date.now()
        const watcher = session.progress
        compare(watcher, session.turn)
        verify(watcher.startedAt > 0 && watcher.startedAt <= before)
        verify(!watcher.turn && watcher.queued !== true)
        compare(watcher.state, "queued")

        const snapshot = {
            steps: 3,
            startedAt: before - 4000,
            current: {name: "Read", detail: "Conversation.qml", path: "/repo/Conversation.qml"},
            rows: [],
            actions: [{title: "Read", status: "", at: before}]
        }
        session.follow("poll")
        watcher.reader.received({state: "running", turn: snapshot})
        compare(session.progress.state, "running")
        compare(session.progress.turn.steps, 3)
        compare(session.progress.turn.current.name, "Read")
        verify(session.tracked("ours") && !session.tracked("other"))

        session.live = {chatId: "a", turnId: "other", runId: "foreign", busy: true, ready: true,
            compact: true, turn: {steps: 9, startedAt: 1, actions: [], rows: []}}
        compare(session.progress.runId, "foreign")
        compare(session.progress.turn.steps, 9)
        verify(session.progress.compact && !session.canStop)
        verify(!session.tracked("other"))

        session.live = {chatId: "a", turnId: "ours", runId: "own", busy: true, ready: true}
        compare(session.progress, watcher)
        compare(session.progress.turn.steps, 3)
        verify(session.canStop)

        session.live = {chatId: "a", busy: true, queued: true}
        verify(session.progress.queued && !session.canStop)
        session.live = null
        compare(session.progress, watcher)
        verify(session.working)

        session.open({id: "b"}, false)
        verify(!session.progress && !session.working)
        session.open({id: "a"}, false)
        compare(session.progress, watcher)
        compare(session.progress.turn.startedAt, before - 4000)
        session.follow("poll")
        watcher.reader.received({state: "done"})
        verify(!session.working && !session.progress)
    }

    /**
     * Живой опрос обновляет действие по одному id и сохраняет дифф: статус
     * переходит из выполнения в подтверждённый успех без новой строки.
     */
    function test_turnSnapshotDiff() {
        session.selected = {id: "a", revision: 1, modelRef: {provider: "A", model: "one"}}
        session.perform("send", {text: "правка", files: []})
        writerStub.received({turnId: "ours", state: "running"})
        session.follow("poll")
        const watcher = session.turn
        const running = {
            title: "Edit", key: "e1", detail: "A.qml", status: "running", at: 10,
            changeKind: "update", added: 0, removed: 1,
            changes: [{path: "/repo/A.qml", kind: "update", added: 0, removed: 1,
                rows: [{kind: "del", text: "old"}]}]
        }
        watcher.reader.received({state: "running", turn: {
            steps: 2,
            startedAt: 100,
            rows: [],
            actions: [running, {title: "Read", key: "r1", detail: "B.qml", status: "done", at: 11}]
        }})
        compare(session.progress.turn.actions.length, 2)
        compare(session.progress.turn.actions[0].status, "running")
        compare(session.progress.turn.actions[0].changes[0].rows.length, 1)
        session.follow("poll")
        watcher.reader.received({state: "running", turn: {
            steps: 3,
            startedAt: 100,
            rows: [],
            actions: [Object.assign({}, running, {
                status: "done", added: 1,
                changes: [{path: "/repo/A.qml", kind: "update", added: 1, removed: 1,
                    rows: [{kind: "del", text: "old"}, {kind: "add", text: "new"}]}]
            }), {title: "Read", key: "r1", detail: "B.qml", status: "done", at: 11}]
        }})
        compare(session.progress.turn.actions.length, 2)
        compare(session.progress.turn.actions[0].status, "done")
        compare(session.progress.turn.actions[0].changes[0].rows.length, 2)
        compare(session.progress.turn.actions[1].detail, "B.qml")
        compare(session.turn, watcher)
        session.follow("poll")
        watcher.reader.received({state: "done"})
        verify(!session.turn && !session.working)
    }

    /**
     * Смена чата отменяет запись. Уже запрошенное распознавание приходит
     * позднее и дополняет текст только в исходном разговоре.
     */
    /**
     * При уходе из раздела не отправляем запись на сервер. После возвращения
     * голосовой ввод должен начать отдельный сеанс для выбранного чата.
     */
    function test_dictationInactive() {
        voice.toggle()
        verify(voice.recording)
        voice.active = false
        verify(!voice.busy)
        voice.toggle()
        verify(!voice.busy)
        voice.active = true
        voice.toggle()
        verify(voice.recording)
        voice.cancel()
        verify(!voice.busy)
    }

    function test_dictation() {
        voice.toggle()
        session.open({id: "b"}, false)
        verify(!voice.busy)
        voice.toggle()
        voice.toggle()
        verify(voice.transcribing)
        session.open({id: "a"}, false)
        draftStore.put("b", "начало", ["file"])
        recognition.received({details: "конец"})
        compare(draftStore.get("b").text, "начало конец")
        compare(draftStore.get("b").files, ["file"])
        compare(draftStore.get("a").text, "")
        verify(!voice.busy)
    }

    /**
     * Длинная запись не меняет черновик до последней части. Тишина в середине
     * не прерывает обработку, а смена чата не перенаправляет текст.
     */
    function test_dictationParts() {
        speechFailures.clear()
        microphoneStub.pending = ["pause", "last"]
        voice.toggle()
        voice.toggle()
        compare(recognition.last.pcm, "pcm")
        recognition.received({details: "Первая фраза."})
        compare(recognition.last.pcm, "pause")
        compare(draftStore.get("a").text, "")
        recognition.received({})
        compare(recognition.last.pcm, "last")
        verify(voice.transcribing)
        session.open({id: "b"}, false)
        draftStore.put("a", "Текст", ["file"])
        recognition.received({details: "Вторая фраза."})
        compare(draftStore.get("a").text, "Текст Первая фраза. Вторая фраза.")
        compare(draftStore.get("a").files, ["file"])
        compare(draftStore.get("b").text, "")
        compare(speechFailures.count, 0)
        verify(!voice.busy)
    }

    /**
     * При обрыве не теряем готовый текст, а остаток звука больше не запрашиваем.
     * Полностью пустая диктовка по-прежнему сообщает о неудаче.
     */
    function test_dictationPartError() {
        speechFailures.clear()
        microphoneStub.pending = ["second", "third"]
        voice.toggle()
        voice.toggle()
        recognition.received({details: "Готово"})
        recognition.received({error: "speechUnavailable"})
        compare(microphoneStub.pending.length, 0)
        compare(draftStore.get("a").text, "Готово")
        compare(speechFailures.count, 1)
        verify(!voice.busy)
        voice.toggle()
        voice.toggle()
        recognition.received({})
        compare(draftStore.get("a").text, "Готово")
        compare(speechFailures.count, 2)
        verify(!voice.busy)
    }

    /**
     * При смене подключения очередь отзывается до переключения черновиков.
     * Готовая часть остаётся у прежней машины, запоздалый ответ уже не нужен.
     */
    function test_dictationInvalidated() {
        speechFailures.clear()
        microphoneStub.pending = ["second", "third"]
        voice.toggle()
        voice.toggle()
        recognition.received({details: "Начало"})
        recognition.invalidated()
        compare(microphoneStub.pending.length, 0)
        compare(draftStore.get("a").text, "Начало")
        verify(!voice.busy)
        draftStore.port = 8141
        recognition.received({details: "Конец"})
        compare(draftStore.get("a").text, "")
        compare(speechFailures.count, 1)
    }

    /**
     * Существующий чат переносит поддерживаемые параметры при смене модели.
     * Новый чат получает исходные значения, а выбор папки остаётся отдельной операцией.
     */
    function test_form() {
        directory.models = [
            {
                provider: "A",
                id: "one",
                modes: [{id: "read"}, {id: "full", requiresExplicitSelection: true}],
                efforts: ["high"],
                chatSpeedModes: ["standard", "fast"]
            },
            {
                provider: "A",
                id: "two",
                modes: [{id: "auto"}],
                efforts: ["high", "max"],
                chatSpeedModes: ["standard", "fast"]
            },
            {
                provider: "A",
                id: "standard",
                efforts: ["high"],
                chatSpeedModes: ["standard"]
            },
            {
                provider: "A",
                id: "max",
                efforts: ["max"],
                chatSpeedModes: ["standard", "fast"]
            },
            {
                provider: "B",
                id: "one",
                modes: [{id: "auto"}],
                efforts: ["high"],
                chatSpeedModes: ["standard", "fast"]
            }
        ]
        session.selected = {
            id: "a",
            modelRef: {provider: "A", model: "one"},
            mode: "read",
            effort: "high",
            speed: "fast",
            workdir: {kind: "project", projectId: "p", repoKey: "repo", worktreePath: "tree"}
        }
        form.prepare("options", null, "")
        verify(form.valid)
        compare(form.options().workdir, undefined)
        compare(form.selectableModes.map(m => m.id), ["read"])
        form.mode = "full"
        verify(!form.valid)

        form.choose("A/two")
        compare(form.effort, "high")
        compare(form.speed, "fast")
        form.choose("A/standard")
        compare(form.effort, "high")
        compare(form.speed, "standard")

        form.prepare("options", null, "")
        form.choose("A/max")
        compare(form.effort, "")
        compare(form.speed, "fast")

        form.prepare("options", null, "")
        form.choose("B/one")
        verify(!form.valid)
        form.mode = "auto"
        compare(form.options().modelRef.provider, "B")
        compare(form.options().effort, "high")
        compare(form.options().speed, "standard")

        form.prepare("new", null, "A/two", {
            preferredMode: "auto",
            preferredEffort: "high",
            preferredSpeed: "fast"
        })
        form.choose("A/one")
        compare(form.effort, "")
        compare(form.speed, "standard")
        compare(form.mode, "read")
        form.choose("A/two")
        compare(form.effort, "")
        compare(form.speed, "standard")
        compare(form.mode, "auto")

        form.prepare("workspace", null, "")
        compare(form.options().modelRef, undefined)
        compare(form.options().workdir.worktreePath, "tree")
        form.chooseTree("/work/feature")
        compare(form.options().workdir.worktreePath, "/work/feature")
        compare(session.selected.workdir.worktreePath, "tree")
        form.chooseTree("")
        compare(form.options().workdir.worktreePath, undefined)
        compare(form.options().workdir.repoKey, "repo")
        form.chooseProject("other")
        compare(form.options().workdir.repoKey, "")
    }

    /**
     * Полное назначение различает вид пути, явный и автоматический основной
     * репозиторий, копии и одинаковые ветки разных репозиториев.
     */
    function test_workspaceDestination() {
        directory.projects = [{
            id: "p",
            title: "Проект",
            defaultRepoKey: "cockpit",
            repos: [{key: "cockpit"}, {key: "api"}]
        }]
        const auto = {kind: "project", projectId: "p", repoKey: null}
        const explicit = {kind: "project", projectId: "p", repoKey: "cockpit"}
        verify(!workspace.same(auto, explicit))
        verify(workspace.same(auto, {kind: "project", projectId: "p"}))
        verify(!workspace.same({kind: "path", path: "/tmp/x"},
            {kind: "grigdesk"}))
        verify(!workspace.same(
            {kind: "project", projectId: "p", repoKey: "api", worktreePath: "/work/fix"},
            {kind: "project", projectId: "p", repoKey: "cockpit", worktreePath: "/work/fix"}))
        compare(workspace.key(explicit), "project:p|cockpit|")
        compare(workspace.key({kind: "path", path: "/a"}), "path:/a")
        compare(workspace.key({kind: "grigdesk"}), "grigdesk")

        verify(workspace.defaultRepoCurrent(auto, "p", "cockpit"))
        verify(workspace.defaultRepoCurrent(explicit, "p", "cockpit"))
        verify(!workspace.defaultRepoCurrent({kind: "project", projectId: "p", repoKey: "api"},
            "p", "cockpit"))
        verify(workspace.repoCurrent({kind: "project", projectId: "p", repoKey: "api"},
            "p", "api", "cockpit"))
        verify(workspace.treeCurrent(
            {kind: "project", projectId: "p", repoKey: "api", worktreePath: "/work/fix"},
            "p", "api", "/work/fix"))
        verify(!workspace.treeCurrent(
            {kind: "project", projectId: "p", repoKey: "cockpit", worktreePath: "/work/fix"},
            "p", "api", "/work/fix"))

        const savedPath = workspace.copy({kind: "path", path: "/srv/custom"})
        compare(savedPath, {kind: "path", path: "/srv/custom"})
        const savedTree = workspace.copy({kind: "project", projectId: "p", repoKey: "api",
            worktreePath: "/work/api"})
        compare(savedTree.repoKey, "api")
        compare(savedTree.worktreePath, "/work/api")
        const binding = workspace.options("1234567890123456789", savedPath)
        compare(String(binding.taskId), "1234567890123456789")
        compare(binding.workdir, savedPath)
        const unlinking = workspace.options(null, savedTree)
        compare(unlinking.taskId, null)
        compare(unlinking.workdir.repoKey, "api")
        compare(unlinking.workdir.worktreePath, "/work/api")

        compare(workspace.folderLabel(auto, directory, "dev", ({noProject: "Без проекта"})),
            "cockpit · dev")
        compare(workspace.folderLabel({kind: "project", projectId: "p", repoKey: "api",
            worktreePath: "/work/fix"}, directory, "", ({noProject: "Без проекта"})),
            "api · fix")
        compare(workspace.destinationLabel({kind: "grigdesk"}, directory,
            ({noProject: "Без проекта", workspaceHomeFolder: "Домашняя папка"})),
            "Без проекта · Домашняя папка")
    }

    /**
     * Поиск задач принимает номер с решёткой и без неё, не превращая
     * девятнадцать цифр в число. Профиль не подменяет проект и не фильтрует задачу.
     */
    function test_workspaceSearch() {
        const task = {id: "1234567890123456789", title: "Длинная задача", profile: "atlas"}
        verify(workspace.matchTask(task, "1234567890123456789"))
        verify(workspace.matchTask(task, "#1234567890123456789"))
        verify(workspace.matchTask(task, "длинная"))
        verify(workspace.matchTask(task, "atlas"))
        verify(!workspace.matchTask(task, "другой"))
        compare(workspace.taskLabel(task), "#1234567890123456789  Длинная задача")
        verify(workspace.matchProject({id: "atlas", title: "Атлас"}, "атлас"))
        verify(workspace.matchProject({id: "atlas", title: "Атлас"}, "atl"))
        verify(workspace.matchTree({repoKey: "api", branch: "fix", name: "api-fix",
            path: "/work/api-fix"}, "api-fix"))
        verify(!workspace.matchTree({repoKey: "api", branch: "fix", name: "api-fix",
            path: "/work/api-fix"}, "mobile"))
    }

    /**
     * Сохранённый произвольный путь не отождествляется с «Без проекта»,
     * а явная привязка основного репозитория не переписывается пустой.
     */
    function test_workspaceFormBinding() {
        directory.projects = [{
            id: "p",
            defaultRepoKey: "cockpit",
            repos: [{key: "cockpit"}, {key: "api"}]
        }]
        session.selected = {
            id: "a",
            modelRef: {provider: "A", model: "one"},
            workdir: {kind: "path", path: "/srv/custom"}
        }
        form.prepare("workspace", null, "")
        compare(form.options().workdir.kind, "grigdesk")
        compare(form.options().workdir.path, undefined)

        session.selected = {
            id: "a",
            modelRef: {provider: "A", model: "one"},
            workdir: {kind: "project", projectId: "p", repoKey: "cockpit"}
        }
        form.prepare("workspace", null, "")
        compare(form.options().workdir.repoKey, "cockpit")
        session.selected = {
            id: "a",
            modelRef: {provider: "A", model: "one"},
            workdir: {kind: "project", projectId: "p"}
        }
        form.prepare("workspace", null, "")
        compare(form.options().workdir.repoKey, undefined)
        compare(form.effectiveRepo, "cockpit")
    }

    /**
     * Новый ворктри сохраняет явный ключ даже при выборе основной регистрации проекта.
     * Путь и текст файла не переносятся при смене рабочей области черновика.
     */
    function test_worktreeDraft() {
        directory.projects = [{
            id: "p",
            defaultRepoKey: "client",
            repos: [{key: "api"}, {key: "client"}]
        }]
        form.prepare("new", {project: "p", draft: "src/selection.ts"}, "")
        compare(form.effectiveRepo, "client")
        form.chooseTree("/work/client-fix")
        compare(form.repo, "client")
        compare(form.editorText, "")
        compare(form.worktree, "/work/client-fix")
        form.task = "17"
        form.chooseTree("/work/another")
        compare(form.worktree, "/work/client-fix")
        form.chooseProject("other")
        compare(form.worktree, "")
        compare(form.repo, "")
    }

    // Состояния загрузки и ошибки важнее подсказки для пустой установки.
    // Модели могут скрыться из-за ограничений конкретного поля уже после чтения каталога.
    function test_missingModelReason() {
        compare(directory.modelProblem, "noChatModels")
        directory.refreshModels()
        compare(directory.modelProblem, "loading")
        registry.received({error: "offline"})
        compare(directory.modelProblem, "offline")
        registry.received({rows: {models: []}})
        compare(directory.modelProblem, "noChatModels")

        picker.untrustedOnly = true
        registry.received({rows: {models: [{provider: "A", id: "local"}]}})
        compare(picker.models.length, 0)
        compare(directory.modelProblem, "noModel")
    }

    // Старую модель можно использовать в уже открытом чате. Новая беседа
    // должна учитывать видимость и не унаследовать чужие параметры.
    function test_modelVisibility() {
        directory.showAllModels = false
        directory.models = [
            {provider: "A", id: "old", extra: true},
            {provider: "B", id: "new", efforts: ["high"]}
        ]
        compare(directory.choices.length, 1)
        compare(directory.chatModel("A", "old").id, "old")
        form.prepare("new", null, "A/old", {preferredEffort: "high"})
        compare(form.modelKey, "B/new")
        compare(form.effort, "")
        directory.showAllModels = true
        form.prepare("new", null, "A/old")
        compare(form.modelKey, "A/old")
        directory.showAllModels = false
    }

    // Задерживаем ответ на создание, пока человек выбирает вторую модель.
    // Квитанции создания и записи параметров тест выдаёт по отдельности.
    function draftWithChoice() {
        directory.models = [
            {provider: "A", id: "one", modes: [{id: "read"}]},
            {provider: "B", id: "one", modes: [{id: "read"}, {id: "default"}], efforts: ["high"]}
        ]
        const draft = createTemporaryObject(newChat, test, {desk: {
            connected: true,
            localMode: true,
            prefs: {},
            catalog: directory,
            drafts: draftStore,
            session: session,
            readers: {writer: readers, registry: readers}
        }})
        draft.begin({}, "A/one")
        verify(draft.canEdit && draft.creating)
        compare(draft.lookup.last, null)
        draftStore.put(draft.localId, "Вопрос для B", [])
        draft.change({modelRef: {provider: "B", model: "one"}})
        draft.submit()
        return draft
    }

    // При открытом черновике первая история разрешает запись новой пары.
    // Ответ на эту запись остаётся в руках сценария.
    function changingDraft() {
        const draft = draftWithChoice()
        const first = draft.writer.last.options
        compare(first.modelRef.provider, "A")
        draft.writer.received({chat: Object.assign({id: "created", revision: 1}, first)})
        tryCompare(draft, "applying", true)
        compare(writerStub.last.options.modelRef.provider, "B")
        verify(writerStub.last.draftOptions)
        return draft
    }

    function test_returnToCreatedChat_data() {
        return [
            {tag: "сохранились модель и права"},
            {tag: "другая ревизия", revision: 2},
            {tag: "другие исходные права", originalMode: "default"},
            {tag: "в истории уже есть сообщения", end: 1},
            {tag: "модель исчезла", removed: true},
            {tag: "сменилось подключение", disconnected: true}
        ]
    }

    /**
     * Переход снимает send ещё до ответа на создание. Сверка выбранного
     * чата оставляет чужие настройки и сохраняет локальный черновик.
     */
    function test_returnToCreatedChat(data) {
        const draft = draftWithChoice()
        const files = ["file:///draft-fixture.txt"]
        const notices = []

        draft.problem.connect(reason => notices.push(reason))
        draftStore.put(draft.localId, "Вопрос для B", files)
        draft.change({mode: "default", effort: "high"})
        draft.submit()
        verify(!!draft.queued)
        const initial = draft.writer.last.options
        const created = Object.assign({id: "created", revision: 1}, initial)

        draft.leave()
        session.open({id: "another"}, false)
        draft.writer.received({chat: created})
        compare(session.chatId, "another")
        verify(!draft.queued && !draft.composing)
        compare(writerStub.last, null)

        if (data.removed) {
            directory.models = directory.models.filter(model => model.provider !== "B")
        }
        if (data.disconnected) {
            draft.reset()
        }

        session.open(created, false)
        draft.history.reset({kind: "history", chatId: created.id})
        draft.resume(created.id)
        compare(writerStub.last, null)
        const head = Object.assign({}, created, {
            revision: data.revision || created.revision,
            mode: data.originalMode || created.mode
        })
        session.selected = head
        draft.history.reader.received({
            chat: head,
            rows: [],
            window: {offset: 0, end: data.end || 0}
        })

        if (data.revision || data.originalMode || data.end || data.removed || data.disconnected) {
            tryVerify(() => !draft.composing && notices.length === 1)
            compare(notices[0], "chatDraftOptionsUnsaved")
            compare(writerStub.last, null)
        } else {
            tryVerify(() => writerStub.last?.kind === "options")
            compare(writerStub.last.chatId, "created")
            compare(writerStub.last.revision, 1)
            compare(writerStub.last.options.modelRef.provider, "B")
            compare(writerStub.last.options.mode, "default")
            compare(writerStub.last.options.effort, "high")
            writerStub.received({chat: Object.assign({id: "created", revision: 2}, writerStub.last.options)})
            tryCompare(draft, "composing", false)
            compare(writerStub.last.kind, "options")
            compare(notices.length, 0)
        }

        verify(!draft.queued)
        compare(draftStore.get("created").text, "Вопрос для B")
        compare(draftStore.get("created").files, files)
    }

    // При отказе сохранить параметры второго исполнителя текст остаётся в поле.
    // Обновление истории не должно отправить его первому исполнителю.
    function test_draftOptionsRejected() {
        const draft = changingDraft()
        writerStub.received({error: "noModel"})
        compare(problems.count, 1)
        verify(!draft.queued && !draft.composing && !session.busy)
        compare(session.selected.modelRef.provider, "A")
        compare(draftStore.get("created").text, "Вопрос для B")
        compare(writerStub.last.kind, "options")
    }

    // Следующее нажатие во время записи меняет параметры ответа.
    // Последняя квитанция разрешает ровно одну заново подтверждённую отправку.
    function test_draftOptionsLatest() {
        const draft = changingDraft()
        draft.change({effort: "high"})
        verify(!draft.queued)
        draft.submit()
        writerStub.received({chat: Object.assign({id: "created", revision: 2}, writerStub.last.options)})
        tryVerify(() => writerStub.last.revision === 2)
        compare(writerStub.last.kind, "options")
        compare(writerStub.last.options.effort, "high")
        writerStub.received({chat: Object.assign({id: "created", revision: 3}, writerStub.last.options)})
        tryVerify(() => writerStub.last.kind === "send")
        compare(writerStub.last.revision, 3)
        compare(writerStub.last.text, "Вопрос для B")
        compare(session.selected.modelRef.provider, "B")
        verify(!draft.queued && !draft.composing)
        writerStub.received({error: "offline"})
    }

    // Возвращение исполнителя после замены профиля не подтверждает прежнее
    // намерение отправить сообщение. Изменения соседа его не снимают.
    function test_draftAccessChanged() {
        const draft = changingDraft()
        directory.providersInvalidated("", "A")
        verify(!!draft.queued)
        directory.providersInvalidated("B", "")
        verify(!draft.queued)
        writerStub.received({chat: Object.assign({id: "created", revision: 2}, writerStub.last.options)})
        tryCompare(draft, "composing", false)
        compare(writerStub.last.kind, "options")
        compare(draftStore.get("created").text, "Вопрос для B")
    }

    // Модель и поддерживаемые параметры заполняются при создании беседы.
    // Режим, требующий решения пользователя, никогда не выбирается сам.
    function test_newChatDefaults() {
        directory.models = [{
            provider: "A",
            id: "one",
            modes: [{id: "read"}, {id: "full", requiresExplicitSelection: true}],
            chatSpeedModes: ["standard", "fast"],
            efforts: ["high"]
        }]
        const prefs = {preferredMode: "read", preferredSpeed: "fast", preferredEffort: "high"}

        form.prepare("new", null, "A/one", prefs)
        verify(form.valid)
        compare(form.options().mode, "read")
        compare(form.options().speed, "fast")
        compare(form.options().effort, "high")
        form.prepare("new", null, "A/one", {
            preferredMode: "full", preferredSpeed: "unknown", preferredEffort: "unknown"
        })
        verify(form.valid)
        compare(form.mode, "read")
        compare(form.speed, "standard")
        compare(form.effort, "")
    }

    /**
     * При пустых настройках прав загруженная модель с обязательным режимом
     * должна остаться выбранной, даже если первой идёт модель без режимов.
     */
    function test_newChatRequiredMode() {
        const explicit = {id: "full", requiresExplicitSelection: true}

        directory.models = [
            {provider: "A", id: "plain"},
            {
                provider: "B",
                id: "recent",
                modes: [explicit, {id: "auto"}, {id: "dontAsk"}]
            },
            {
                provider: "C",
                id: "safe",
                modes: [{id: "auto"}, {id: "read-only"}]
            }
        ]

        form.prepare("new", null, "B/recent")
        verify(form.valid)
        compare(form.modelKey, "B/recent")
        compare(form.options().mode, "auto")

        form.prepare("new", null, "C/safe", {preferredMode: "obsolete"})
        verify(form.valid)
        compare(form.options().mode, "read-only")
        form.prepare("new", null, "C/safe", {preferredMode: "auto"})
        compare(form.options().mode, "auto")

        directory.models = [{
            provider: "D",
            id: "locked",
            modes: [explicit]
        }]
        form.prepare("new", null, "D/locked", {preferredMode: "full"})
        verify(!form.valid)
        compare(form.mode, "")
    }
}
