pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/state" as State
import "../../client/ui/modules/showcase" as Film

TestCase {
    id: test
    name: "Presentations"

    component Reader: QtObject {
        property var sent: []
        signal received(var page)

        function fetch(request) {
            sent = sent.concat([request])
        }

        function reset() {
            sent = []
        }
    }

    Reader { id: catalog }
    Reader { id: editor }
    Reader { id: monitor }
    Reader { id: voices }
    Reader { id: files }
    State.Operations { id: jobs }

    QtObject {
        id: navigation
        readonly property var labels: ({
            showcase: "Видео",
            loading: "Чтение",
            offline: "Нет связи",
            filmSaving: "Сохранение",
            filmStarting: "Запуск",
            filmSaved: "Сохранено",
            filmPreparing: "План",
            filmChecking: "Проверка",
            filmRecording: "Запись",
            filmDone: "Готово",
            filmCancelled: "Отменено",
            filmNoTarget: "Нет стенда",
            filmServerVoice: "Стандартный"
        })
        readonly property var tools: [{id: "showcase"}]
        property var plugins: [{id: "showcase", group: "tools", system: true}]
        property string section: "board"
        property QtObject desk: QtObject {
            property int port: 1
            property bool connected: true
            readonly property var readers: ({
                filmList: catalog,
                filmEdit: editor,
                filmVoices: voices,
                filmWatch: monitor,
                filmFile: files
            })
        }
        function choose(item) {
            section = item.id
        }
    }

    Film.FilmPrompt {
        id: prompt
        labels: ({
            filmNoPreference: "Любая",
            filmUsers: "Пользователи",
            filmTeam: "Команда",
            filmCustomer: "Заказчик",
            filmAudience: "Аудитория",
            filmDuration: "Длительность",
            filmSeconds: "{seconds} с",
            filmEnd: "Финал"
        })
    }

    Film.ShowcaseSession {
        id: studio
        nav: navigation
        registry: jobs
    }
    SignalSpy {
        id: forms
        target: studio
        signalName: "configure"
    }

    function project(revision) {
        return {
            id: "movie",
            revision,
            scenes: [{id: "scene1"}, {id: "scene2"}],
            target: {status: "ready", scope: {capabilities: ["record"]}},
            latestFinal: {current: true, video: {id: "final"}}
        }
    }

    function run(sequence, state = "running") {
        return {id: "run", projectId: "movie", sequence, stage: "record-if-needed", state}
    }

    // Между сценариями сбрасываем и очередь, и поздние запросы. Запуск
    // не должен зависеть от количества сработавших таймеров соседнего теста.
    function init() {
        studio.clear()
        for (const reader of [catalog, editor, monitor, voices, files]) {
            reader.reset()
        }
        forms.clear()
        navigation.desk.connected = true
        navigation.plugins = [{id: "showcase", group: "tools", system: true}]
        navigation.section = "board"
    }

    function cleanup() {
        studio.clear()
        verify(!jobs.busy)
    }

    // Элементы брифа сохраняются в одном открытом текстовом поле.
    // Разбор не дублирует пожелания и оставляет чужой язык без изменений.
    function test_prompt() {
        const goal = "Откройте настройки\nВыберите город"
        const note = prompt.compose("users", "30", goal, "До нажатия кнопки")
        compare(note, "Аудитория — Пользователи\nДлительность — 30 с\n"
            + goal + "\nФинал — До нажатия кнопки")
        const fields = prompt.parse(note)
        compare(fields.audience, "users")
        compare(fields.length, "30")
        compare(fields.goal, goal)
        compare(fields.stop, "До нажатия кнопки")
        compare(prompt.compose(fields.audience, fields.length, fields.goal, fields.stop), note)
        const foreign = "Audience — End users\nOpen settings"
        compare(prompt.parse(foreign).goal, foreign)
        compare(prompt.compose("", "", goal, ""), goal)
        compare(prompt.parse("").stop, "")
    }

    // Готовый проект с похожим названием не заменяет песочницу задачи.
    // При нескольких кандидатах форму заполняет только сам пользователь.
    function test_suggestion() {
        const target = kind => ({status: "ready", ref: {kind, id: "14"}})
        const sandbox = target("sandbox")
        compare(prompt.suggest([target("project"), sandbox], "14"), "sandbox:14")
        compare(prompt.suggest([sandbox], "15"), "")
        compare(prompt.suggest([sandbox, sandbox], "14"), "")
        compare(prompt.suggest([Object.assign({}, sandbox, {status: "blocked"})], "14"), "")
        compare(prompt.suggest([target("project")], "14"), "")
    }

    // Сервер мог создать карточку до отказа следующей операции.
    // Возвращаем человеку поля формы и адресуем повтор уже известному id.
    function test_partial() {
        const input = {title: "Ролик", note: "Показать выбор"}
        verify(studio.apply(input, null, true, false))
        compare(navigation.section, "showcase")
        compare(editor.sent.length, 1)
        compare(editor.sent[0].kind, "prepare")
        verify(jobs.busy)
        const accepted = project(3)
        accepted.scenes = []
        editor.received({error: "rejected", message: "Требуется стенд", project: accepted})
        compare(studio.problem, "Требуется стенд")
        verify(!studio.busy)
        verify(!studio.canBuild)
        studio.settings()
        compare(forms.count, 1)
        compare(forms.signalArguments[0][1].id, "movie")
        compare(forms.signalArguments[0][2], input)
        verify(studio.apply(input, studio.project, false, false))
        compare(editor.sent[1].id, "movie")
        compare(editor.sent[1].revision, 3)
        editor.received({project: project(4)})
        verify(!studio.failed)
        compare(editor.sent.length, 2)
    }

    // Конфликт не означает разрешения повторить PUT поверх свежего текста.
    // Повтор адресуется выбранной сцене только после решения пользователя.
    function test_sceneConflict() {
        studio.selectProject(project(4))
        studio.selected = "scene2"
        const edit = {id: "scene2", title: "Текст автора"}
        studio.saveScene(edit)
        editor.received({error: "conflict", message: "Конфликт", project: project(5)})
        compare(studio.failed.edit, edit)
        compare(studio.index, 1)
        studio.build()
        studio.library()
        compare(studio.project.revision, 5)
        compare(editor.sent.length, 1)
        studio.saveScene(edit)
        compare(editor.sent[1].revision, 5)
        editor.received({project: project(6)})
        compare(studio.failed, null)
        verify(studio.canBuild)
    }

    // Потеря сети после запуска и при чтении результата требует только GET.
    // Старое состояние и запоздавший каталог не откатывают текущий шаг.
    function test_watch() {
        studio.selectProject(project(1))
        studio.build()
        studio.build()
        compare(editor.sent.length, 1)
        editor.received({run: run(3)})
        verify(studio.previous)
        verify(studio.canCancel)
        studio.follow(run(2))
        compare(studio.run.sequence, 3)
        studio.cancel()
        compare(monitor.sent[0].kind, "cancel")
        verify(!studio.canCancel)
        monitor.received({error: "offline"})
        verify(studio.resume)
        verify(!studio.canBuild)
        verify(studio.previous)
        studio.reconnect()
        compare(monitor.sent[1].kind, "poll")
        compare(monitor.sent[1].runId, "run")
        monitor.received({run: run(4, "succeeded")})
        compare(editor.sent[1].kind, "open")
        editor.received({error: "offline"})
        verify(studio.resume)
        studio.reconnect()
        compare(editor.sent[2].kind, "open")
        editor.received({project: project(2)})
        compare(studio.notice, "Готово")
        verify(!studio.previous)
        catalog.received({overview: {buildRuns: [run(3)]}})
        verify(!jobs.busy)
        compare(studio.run.sequence, 4)
    }

    // Новое окно восстанавливает активный запуск из сводки. После смены
    // машины ответы от трёх прежних очередей не должны оживить редактор.
    function test_connection() {
        studio.refresh()
        catalog.received({overview: {buildRuns: [run(1)]}})
        studio.open("movie")
        editor.received({project: project(1)})
        verify(studio.watching)
        studio.refresh()
        studio.loadVoices()
        studio.cancel()
        studio.clear()
        catalog.received({overview: {projects: [project(1)]}})
        voices.received({voices: [{id: "piper:test"}]})
        monitor.received({run: run(2, "cancelled")})
        compare(studio.project, null)
        compare(studio.movies.length, 0)
        compare(studio.voices.length, 0)
        compare(editor.sent.length, 1)
        verify(!jobs.busy)
    }

    // Ролик нельзя собрать со старым выбором или за отключённым плагином.
    // Свежие клипы разрешают монтаж после отключения стенда.
    function test_guards() {
        navigation.plugins = [{id: "showcase", group: "tools", system: false}]
        studio.start()
        compare(forms.count, 0)
        navigation.plugins = [{id: "showcase", group: "tools", system: true}]
        const old = project(5)
        old.source = {taskId: "23", note: "Другое"}
        studio.selectProject(old)
        studio.build()
        compare(editor.sent.length, 0)
        studio.selectProject(Object.assign({}, old, {scriptSource: old.source, target: null}))
        verify(!studio.canBuild)
        studio.selectProject(Object.assign({}, studio.project, {recordingReady: true}))
        verify(studio.canBuild)
        navigation.desk.connected = false
        verify(!studio.canBuild)
    }
}
