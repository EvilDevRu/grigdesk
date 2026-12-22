import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/chats" as Chats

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
        function fetch(continuation) {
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
    }

    Chats.ChatSession {
        id: session
        history: transcript
        writer: writerStub
        monitor: monitorStub
        drafts: draftStore
        catalog: directory
        canSend: true
        compactWindow: 1000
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

    /**
     * Каждый сценарий начинает с отдельной пустой сессии.
     * Очереди отвечают только по команде теста, без таймеров сети и записи звука.
     */
    function init() {
        failOnWarning(/.*/)
        draftStore.port = 8140
        draftStore.entries = {}
        draftStore.lastQuote = null
        session.open({id: "a"}, false)
        writerStub.last = null
        monitorStub.last = null
        transcript.requested = ""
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
     * Проверяем также отказ до записи и отказ запуска после записи.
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
        session.perform("send", draftStore.get("b"))
        writerStub.received({error: "rejected", state: "saved"})
        compare(draftStore.get("b").text, "")
        compare(transcript.requested, "b")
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
     * Модель с таким же именем у другого исполнителя не наследует выбранные права.
     * Папка и параметры модели изменяются раздельными командами.
     */
    function test_form() {
        directory.models = [
            {provider: "A", id: "one", modes: [{id:"read"}]},
            {provider: "B", id: "one", modes: [{id:"auto"}]}
        ]
        session.selected = {
            id: "a",
            modelRef: {provider: "A", model: "one"},
            mode: "read",
            workdir: {kind: "project", projectId: "p", repoKey: "repo", worktreePath: "tree"}
        }
        form.prepare("options", null, "", "")
        verify(form.valid)
        compare(form.options().workdir, undefined)
        form.choose("B/one")
        verify(!form.valid)
        form.mode = "auto"
        compare(form.options().modelRef.provider, "B")
        form.prepare("workspace", null, "", "")
        compare(form.options().modelRef, undefined)
        compare(form.options().workdir.worktreePath, "tree")
        form.chooseProject("other")
        compare(form.options().workdir.repoKey, "")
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
