pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/projects" as Projects
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "Projects"

    component Reader: QtObject {
        property var sent: null
        signal received(var page)

        function fetch(request) {
            sent = request
        }

        function reset() {
            sent = null
        }
    }

    QtObject {
        id: readers
        property Reader projectsList: Reader {}
        property Reader projectDetail: Reader {}
        property Reader projectStatus: Reader {}
        property Reader projectCheck: Reader {}
        property Reader projectLinks: Reader {}
        property Reader projectConfig: Reader {}
        property Reader projectWrite: Reader {}
    }

    QtObject {
        id: desk
        property var readers: test.channels
        property State.Operations operations: State.Operations {}
        property bool localMode: false
        property var selected: null
        property var labels: ({
            projectSaving: "save",
            editorUnsaved: "unsaved",
            projectDiscardHint: "discard",
            editorDiscard: "delete"
        })
        property var pending: null
        property string failure: ""

        function show(title, text, action, next) {
            pending = next
        }

        function problem(message, retry) {
            failure = message
        }
    }

    readonly property var channels: readers

    Component {
        id: owner
        Projects.ProjectSession {
            desk: test.host
            nav: test.host
            prompt: test.host
            events: test.host
            split: true
        }
    }

    readonly property var host: desk

    // Один путь закреплён в профиле. У второй копии собственный ключ,
    // независимый от имени проекта и от выбранного порядка сортировки.
    function entry(id) {
        const first = {
            key: "core",
            dir: "/" + id + "/core",
            exists: true
        }
        const second = {
            key: "web",
            dir: "/" + id + "/web",
            exists: true
        }

        return {
            id,
            title: id,
            description: "",
            tags: ["qt"],
            icon: "old",
            repos: [first, second],
            defaultRepoKey: second.key,
            profile: {
                present: true,
                repos: [first]
            },
            revision: 0
        }
    }

    // Строки профиля не изменяются даже программным вызовом. При переименовании
    // основной копии метка переносится и отмена возвращает исходную форму.
    function test_form() {
        const snapshot = entry("atlas")
        const form = createTemporaryObject(owner, test).form

        form.load(snapshot)
        verify(!form.dirty)
        compare(form.suggestedKey("/site/web/"), "web-2")
        compare(form.suggestedKey("/site/web/", 1), "web")
        form.remove(0)
        form.put(0, "other", "/other")
        compare(form.repos[0].key, "core")
        verify(!form.dirty)

        form.put(1, "api", "/site/api")
        compare(form.primary, "api")
        compare(snapshot.repos[1].key, "web")
        verify(form.dirty)
        verify(!("icon" in form.payload()))
        form.icon = ""
        compare(form.payload().icon, null)
        form.remove(1)
        compare(form.error, "projectPickPrimary")
        form.choose("core")
        compare(form.error, "")

        form.load(snapshot)
        verify(!form.dirty)
        form.load(null, true)
        form.title = "123 Ёж и подъезд"
        compare(form.project, "project-123-yozh-i-podezd")
        form.newTags = "a, b,  c"
        compare(form.payload().tags, ["a", "b", "c"])
        form.newTags = "t".repeat(33)
        compare(form.error, "projectTagsHint")
    }

    // Подтверждение относится к смене карточки. Оно не требуется при переходе
    // на соседнюю вкладку и не оставляет активных чтений от прошлого проекта.
    function test_switch() {
        const session = createTemporaryObject(owner, test)

        session.enter()
        readers.projectsList.received({data: [entry("atlas"), entry("north")]})
        compare(readers.projectDetail.sent.project, "atlas")
        readers.projectDetail.received({data: entry("atlas")})
        compare(readers.projectStatus.sent.project, "atlas")

        session.form.title = "Draft"
        session.showTab(2)
        compare(readers.projectLinks.sent.project, "atlas")
        session.pick("north")
        verify(!!desk.pending)
        compare(session.form.title, "Draft")
        compare(session.selected, "atlas")
        const accept = desk.pending

        desk.pending = null
        accept()
        verify(!session.dirty)
        compare(readers.projectLinks.sent, null)
        compare(readers.projectStatus.sent, null)
        compare(readers.projectDetail.sent.project, "north")
        readers.projectLinks.received({data: {archivable: true}})
        compare(session.dependencies, null)
        readers.projectDetail.received({data: entry("north")})
        compare(session.form.title, "north")
        session.leave()
    }

    // Закрытие страницы не теряет ответ на запись и не инициирует повтор.
    // После ошибки исходная ревизия и введённое название остаются в окне.
    function test_writeOnLeave() {
        const session = createTemporaryObject(owner, test)

        session.enter()
        readers.projectsList.received({data: [entry("atlas")]})
        readers.projectDetail.received({data: entry("atlas")})
        session.form.title = "Draft"
        session.save()
        verify(desk.operations.busy)
        verify(!session.allowClose())
        session.leave()
        compare(readers.projectWrite.sent.revision, 0)
        compare(readers.projectWrite.sent.passport.title, "Draft")
        readers.projectWrite.received({error: "projectUnconfirmed"})
        compare(desk.failure, "projectUnconfirmed")
        verify(!desk.operations.busy)

        readers.projectWrite.sent = null
        session.enter()
        verify(session.dirty)
        compare(session.form.title, "Draft")
        compare(session.item.revision, 0)
        compare(readers.projectWrite.sent, null)
        session.leave()
    }
}
