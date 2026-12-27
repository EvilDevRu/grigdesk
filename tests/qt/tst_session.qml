import QtQuick
import QtTest
import QtCore
import "../../client/ui/state" as State
import "../../client/ui/modules/chats" as Chats
import "../../client/ui/services" as Services

TestCase {
    id: test
    name: "ChatState"

    component Reader: QtObject {
        property var last: null
        signal received(var page)
        function reset() {
            last = null
        }
        function fetch(request) {
            last = request
        }
    }

    Reader { id: writerStub }
    Reader { id: monitorStub }
    Reader { id: receiptStub }
    Reader { id: registry }
    Reader { id: recognition }
    Reader { id: listReader }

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
        signal captured(string pcm, bool cancelled)
        function start() {
        }
        function stop(cancelled) {
            captured("pcm", cancelled)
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
        monitor: monitorStub
        receiptReader: receiptStub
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

    Chats.ChatForm {
        id: form
        catalog: directory
        localMode: true
        chat: session.selected || ({})
    }

    Chats.ModelPickerState {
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
        monitorStub.last = null
        receiptStub.last = null
        transcript.requested = ""
        directory.models = []
        directory.showAllModels = false
        form.localMode = true
        library.port = 8140
        library.storage.index = ""
        picker.favorites = []
        picker.recent = []
        picker.reset()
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
            {provider: "A", id: "one", name: "One"},
            {provider: "B", providerName: "Beta", id: "one", name: "One", aliases: ["model-1.0"]},
            {provider: "B", id: "two"},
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
        verify(!session.canPost)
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
        monitorStub.received({error: "unknownTurn"})
        compare(draftStore.get("b").text, "второе")
        session.perform("send", draftStore.get("b"))
        writerStub.received({turnId: "next", state: "checking"})
        session.follow("poll")
        monitorStub.received({state: "queued"})
        compare(draftStore.get("b").text, "")
        session.follow("poll")
        monitorStub.received({state: "done"})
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
        session.connected = false
        session.clarification.check.send("receipt")
        compare(receiptStub.last, null)
        session.open({id: "b"}, false)
        session.connected = true
        writerStub.reset()
        for (let i = 0; i < 4; ++i) {
            session.clarification.check.send("receipt")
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
        monitorStub.received({state: "done"})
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
        monitorStub.received({state: "done"})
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
        session.follow("stop")
        compare(monitorStub.last.turnId, "turn")
        session.open({id:"b"}, false)
        verify(!session.canPost)
        transcript.requested = ""
        monitorStub.received({state: "done"})
        verify(session.canPost)
        compare(transcript.requested, "")
    }

    /**
     * Смена чата отменяет запись. Уже запрошенное распознавание приходит
     * позднее и дополняет текст только в исходном разговоре.
     */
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
        form.prepare("options", null, "", "")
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

        form.prepare("options", null, "", "")
        form.choose("A/max")
        compare(form.effort, "")
        compare(form.speed, "fast")

        form.prepare("options", null, "", "")
        form.choose("B/one")
        verify(!form.valid)
        form.mode = "auto"
        compare(form.options().modelRef.provider, "B")
        compare(form.options().effort, "high")
        compare(form.options().speed, "standard")

        form.localMode = false
        form.prepare("new", null, "", "A/two", {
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
        compare(form.mode, "")

        form.prepare("workspace", null, "", "")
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
     * Новый ворктри сохраняет явный ключ даже при выборе основной регистрации проекта.
     * Путь и текст файла не переносятся при смене рабочей области черновика.
     */
    function test_worktreeDraft() {
        directory.projects = [{
            id: "p",
            defaultRepoKey: "client",
            repos: [{key: "api"}, {key: "client"}]
        }]
        form.prepare("new", {project: "p", draft: "src/selection.ts"}, "", "")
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
        form.prepare("new", null, "", "A/old", {preferredEffort: "high"})
        compare(form.modelKey, "B/new")
        compare(form.effort, "")
        directory.showAllModels = true
        form.prepare("new", null, "", "A/old")
        compare(form.modelKey, "A/old")
        directory.showAllModels = false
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
        form.prepare("new", null, "", "A/one", prefs)
        verify(form.valid)
        compare(form.options().mode, "read")
        compare(form.options().speed, "fast")
        compare(form.options().effort, "high")
        form.prepare("new", null, "", "A/one", {
            preferredMode: "full", preferredSpeed: "unknown", preferredEffort: "unknown"
        })
        verify(!form.valid)
        compare(form.mode, "")
        compare(form.speed, "standard")
        compare(form.effort, "")
    }
}
