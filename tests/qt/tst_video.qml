pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/modules/video" as Video
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "VideoSession"

    component Reader: QtObject {
        property var last: null
        property int count: 0

        signal received(var page)

        function fetch(request) {
            last = request
            count++
        }

        function reset() {
            last = null
            count = 0
        }
    }

    QtObject {
        id: readers
        readonly property Reader videoFiles: Reader {}
        readonly property Reader videoSettings: Reader {}
        readonly property Reader videoJob: Reader {}
        readonly property Reader videoPlan: Reader {}
        readonly property Reader videoTarget: Reader {}
        readonly property Reader videoWrite: Reader {}
        readonly property Reader videoFrame: Reader {}
        readonly property Reader videoClip: Reader {}
    }

    State.Operations { id: jobs }
    Video.VideoSession {
        id: session
        registry: jobs
        available: true
        readers: test.channels
        nav: ({
            desk: {
                port: 1,
                multimedia: false,
                language: "ru"
            },
            labels: {
                video: "Видео",
                videoMeeting: "Встреча",
                videoAt: "На записи"
            }
        })
    }

    readonly property var channels: readers
    readonly property var queue: session.queue
    readonly property var target: session.target

    // Новый сценарий начинается без черновиков предыдущего сервера.
    // Две части поступают в обратном порядке, время изменения различается.
    function init() {
        session.available = true
        session.reset()
        session.enter()
        readers.videoSettings.received({model: "test/small"})
        queue.inspect(["file:///two.mp4", "file:///one.mp4"])
        readers.videoFiles.received({rows: [
            {
                url: "file:///two.mp4",
                name: "two.mp4",
                modified: 6,
                bytes: 42
            },
            {
                url: "file:///one.mp4",
                name: "one.mp4",
                modified: 4,
                bytes: 36
            }
        ]})
        compare(queue.parts.length, 2)
        compare(queue.parts[0].name, "one.mp4")
    }

    // Конец первой реплики значительно раньше конца файла. Входящая
    // фраза второй части обязана оказаться на тринадцатой секунде.
    function assemble() {
        queue.start()
        verify(jobs.busy)
        compare(readers.videoJob.last.url, "file:///one.mp4")
        readers.videoJob.received({jobId: "one"})
        compare(readers.videoJob.last.kind, "status")
        readers.videoJob.received({
            status: "done",
            duration: 12,
            segments: [{
                start: 0,
                end: 4,
                text: "Обсудить"
            }]
        })
        compare(readers.videoJob.last.url, "file:///two.mp4")
        readers.videoJob.received({jobId: "two"})
        readers.videoJob.received({
            status: "done",
            duration: 8,
            segments: [{
                start: 1,
                end: 2,
                text: "Цена поездки"
            }]
        })
        verify(queue.ready)
        compare(session.step, 1)
        compare(session.clock.length, 20)
        compare(session.clock.cues[1].start, 13)
    }

    // Загружаем справочники только при открытии третьего шага. Информация
    // об источнике поступает от выбранного подключения, а не от модели.
    function chooseTracker() {
        compare(readers.videoTarget.last.kind, "catalog")
        readers.videoTarget.received({
            rows: [{
                id: "alpha",
                name: "Первая",
                generation: 1
            },
            {
                id: "beta",
                name: "Вторая",
                generation: 5
            }],
            default: "beta"
        })
        compare(readers.videoTarget.last.kind, "createOptions")
        compare(readers.videoTarget.last.generation, 5)
        readers.videoTarget.received({
            source: "beta@scope",
            capabilities: {
                create: true,
                attachments: true,
                users: true,
                projects: true
            },
            users: [{
                id: "3",
                name: "Вы"
            }],
            groups: [{
                id: "8",
                name: "Сайт"
            }]
        })
        verify(target.ready)
    }

    // Расшифровка без модели остаётся самостоятельным результатом.
    // Фильтр не меняет связь ручной задачи с исходным индексом.
    function test_manualFromFilteredTranscript() {
        session.suggesting = false
        assemble()
        verify(!jobs.busy)
        compare(readers.videoPlan.count, 0)
        session.clock.filter = "ценА"
        compare(session.clock.results.length, 1)
        compare(session.clock.visibleText, "Цена поездки")
        compare(session.clock.fullText, "Обсудить Цена поездки")
        session.add(session.clock.results[0])
        compare(session.draft.at, 13)
        compare(session.draft.title, "Цена поездки")
        compare(session.linked(session.clock.cues[1]), 0)
        session.review(13)
        compare(session.clock.filter, "")
        compare(session.clock.index, 1)
        compare(session.clock.time(3661.9), "1:01:01")
    }

    // Отказ модели не уничтожает ручную правку. Повтор разбора получает
    // номера заданий в том же порядке и не дублирует прежнее предложение.
    function test_retryPlan() {
        session.hint = "Согласованные правки"
        assemble()
        verify(jobs.busy)
        compare(readers.videoPlan.last.jobIds, ["one", "two"])
        compare(readers.videoPlan.last.hint, session.hint)
        session.add(session.clock.cues[0])
        session.draft.title = "Вручную"
        readers.videoPlan.received({error: "videoBadPlan"})
        compare(session.planError, "videoBadPlan")
        verify(!jobs.busy)
        const suggestion = {
            title: "Задача",
            description: "Действие",
            confidence: 0.9,
            reason: "Согласовано",
            at: 13,
            frame: null,
            segments: [2]
        }
        session.plan()
        readers.videoPlan.received({
            truncated: true,
            tasks: [suggestion]
        })
        compare(session.drafts.length, 2)
        compare(session.draft.title, "Вручную")
        verify(session.truncated)
        session.plan()
        readers.videoPlan.received({error: "videoBadPlan"})
        compare(session.truncated, false)
        compare(session.planError, "videoBadPlan")
        session.plan()
        readers.videoPlan.received({tasks: [suggestion]})
        compare(session.drafts.length, 2)
    }

    // Повторный выбор сохраняет запрос в работе и уже полученный кадр.
    // После ошибки тот же черновик можно выбрать, чтобы загрузить кадр заново.
    function test_frameReuse() {
        session.suggesting = false
        assemble()
        session.add(session.clock.cues[1])
        const draft = session.draft
        draft.frame = {name: "still"}
        const evidence = session.evidence

        evidence.show(draft)
        readers.videoFrame.received({error: "offline"})
        compare(evidence.error, "offline")
        evidence.show(draft)
        verify(evidence.loading)
        compare(evidence.error, "")
        const request = readers.videoFrame.last
        evidence.show(draft)
        verify(readers.videoFrame.last === request)

        const image = "data:image/png;base64,c3RpbGw="
        readers.videoFrame.received({image: image})
        evidence.show(draft)
        compare(readers.videoFrame.count, 1)
        compare(evidence.image, image)
    }

    // Обрыв связи во время опроса сохраняет задание. Повтор после
    // подтверждённого отказа распознавателя отправляет только текущий файл.
    function test_retryPart() {
        queue.start()
        readers.videoJob.received({jobId: "one"})
        readers.videoJob.received({
            status: "running",
            progress: {
                done: 12,
                total: 40
            }
        })
        compare(queue.fraction, 0.3)
        for (let i = 0; i < 5; ++i) {
            readers.videoJob.received({error: "offline"})
        }
        verify(!queue.processing)
        queue.start()
        compare(readers.videoJob.last.jobId, "one")
        readers.videoJob.received({
            status: "done",
            duration: 12,
            segments: []
        })
        readers.videoJob.received({jobId: "two"})
        readers.videoJob.received({
            error: "videoRecognitionFailed",
            status: "failed"
        })
        verify(!jobs.busy)
        queue.start()
        compare(readers.videoJob.last.kind, "upload")
        compare(readers.videoJob.last.url, "file:///two.mp4")
    }

    // Постановка идёт последовательно по замороженным данным. При потере
    // ответа о второй задаче обе строки исключаются из повторной отправки.
    function test_batchConfirmation() {
        session.suggesting = false
        assemble()
        session.add(session.clock.cues[0])
        chooseTracker()
        const first = session.draft
        first.group = "8"
        first.creator = "3"
        session.add(session.clock.cues[1])
        const second = session.draft
        const batch = session.drafts.map(item => target.snapshot(item))
        compare(readers.videoWrite.count, 0)
        second.title = "Поздняя правка"
        target.submit(batch)
        target.submit(batch)
        compare(readers.videoWrite.count, 1)
        compare(readers.videoWrite.last.meeting.creator, "3")
        readers.videoWrite.received({
            changed: true,
            id: "19"
        })
        verify(jobs.busy)
        compare(readers.videoWrite.count, 2)
        compare(readers.videoWrite.last.title, "Цена поездки")
        readers.videoWrite.received({error: "boardUnconfirmed"})
        verify(!jobs.busy)
        compare(first.created, "19")
        verify(second.locked)
        compare(target.snapshot(first), null)
        compare(target.snapshot(second), null)
        target.submit(batch)
        compare(readers.videoWrite.count, 2)
    }

    // Вложения включаются по отдельности. Ошибка расширения оставляет
    // исходный клип, новый источник получает только поля своих возможностей.
    function test_evidenceAndSource() {
        session.suggesting = false
        assemble()
        session.add(session.clock.cues[1])
        chooseTracker()
        const draft = session.draft
        draft.group = "8"
        draft.responsible = "3"
        draft.frame = {
            name: "still",
            at: 13
        }
        session.evidence.cut(draft, 15)
        compare(readers.videoClip.last.at, 13)
        readers.videoClip.received({
            clip: {
                name: "movie",
                from: 12,
                to: 20
            }
        })
        compare(target.snapshot(draft).query.meeting.clip, "movie")
        session.evidence.cut(draft, 30)
        readers.videoClip.received({error: "offline"})
        compare(draft.clip.name, "movie")
        draft.includeFrame = false
        compare(target.snapshot(draft).query.meeting.frame, "")
        const previous = target.snapshot(draft)
        target.select("alpha")
        readers.videoTarget.received({
            source: "alpha@scope",
            capabilities: {
                create: true
            }
        })
        compare(draft.group, "")
        compare(draft.responsible, "")
        compare(target.snapshot(draft).query.meeting.clip, "")
        target.submit([previous])
        compare(readers.videoWrite.count, 0)
    }

    // Автоматическая сортировка учитывает дополнение уже набранной
    // очереди. Ручная перестановка важнее времени изменения файлов.
    function test_addAndReorder() {
        queue.inspect(["file:///zero.mp4"])
        readers.videoFiles.received({rows: [
            {
                url: "file:///zero.mp4",
                name: "zero.mp4",
                modified: 1,
                bytes: 42
            }
        ]})
        compare(queue.parts[0].name, "zero.mp4")
        queue.change(0, -1)
        compare(queue.parts[0].name, "zero.mp4")
        queue.change(1, -1)
        compare(queue.parts[0].name, "one.mp4")
        queue.inspect(["file:///older.mp4"])
        readers.videoFiles.received({rows: [
            {
                url: "file:///older.mp4",
                name: "older.mp4",
                modified: 0,
                bytes: 41
            }
        ]})
        compare(queue.parts[0].name, "one.mp4")
        compare(queue.parts[3].name, "older.mp4")
        queue.start()
        queue.change(1, 0)
        compare(queue.parts.length, 4)
    }

    // Истёкшее поколение уже сняло source. Даже при повторном выборе
    // того же драйвера назначения из старого подключения нужно сбросить.
    function test_reconnectSameDriver() {
        session.suggesting = false
        assemble()
        session.add(session.clock.cues[1])
        chooseTracker()
        const item = session.draft
        item.group = "9"
        compare(target.snapshot(item), null)
        item.group = "8"
        item.responsible = "3"
        item.creator = "3"
        const batch = [target.snapshot(item)]
        target.submit(batch)
        readers.videoWrite.received({error: "expired"})
        verify(!target.ready)
        target.load()
        compare(item.group, "")
        compare(item.creator, "")
        compare(item.responsible, "")
        readers.videoTarget.received({
            rows: [{
                id: "beta",
                name: "Вторая",
                generation: 6
            }]
        })
        readers.videoTarget.received({
            source: "beta@new",
            capabilities: {
                create: true
            }
        })
        verify(target.ready)
        target.submit(batch)
        compare(readers.videoWrite.count, 1)
        compare(target.snapshot(item).query.group, "")
    }

    // При неопределённом результате сохраняем указание на прежний трекер
    // и блокировку. После ручной проверки старые назначения не вернутся.
    function test_unknownReceiptAndNewTracker() {
        session.suggesting = false
        assemble()
        session.add(session.clock.cues[1])
        chooseTracker()
        const item = session.draft
        item.responsible = "3"
        target.submit([target.snapshot(item)])
        readers.videoWrite.received({error: "boardUnconfirmed"})
        target.select("alpha")
        readers.videoTarget.received({
            source: "alpha@scope",
            capabilities: {
                create: true
            }
        })
        compare(item.createdOn, "Вторая")
        verify(item.locked)
        compare(item.responsible, "")
        compare(target.snapshot(item), null)
        item.error = ""
        compare(target.snapshot(item).query.meeting.responsible, "")
    }

    // У поставщика со строковыми учётками доступен выбор исполнителя.
    // Постановщик с таким ключом не должен появиться в подтверждении.
    function test_stringAssignee() {
        session.suggesting = false
        assemble()
        session.add(session.clock.cues[1])
        chooseTracker()
        target.select("alpha")
        readers.videoTarget.received({
            source: "alpha@scope",
            capabilities: {
                create: true,
                users: true
            },
            users: [{
                id: "team:ab-1234",
                name: "Анна"
            }]
        })
        compare(target.roles, ["responsible"])
        session.draft.responsible = "team:ab-1234"
        compare(target.snapshot(session.draft).query.meeting.responsible, "team:ab-1234")
        session.draft.creator = "team:ab-1234"
        compare(target.snapshot(session.draft), null)
    }

    // Удаление плагина или смена сервера освобождают активное состояние
    // вместе с очередями. Черновики не переносятся между машинами.
    function test_reset() {
        assemble()
        session.add(session.clock.cues[1])
        verify(jobs.busy)
        session.available = false
        verify(!jobs.busy)
        compare(session.drafts.length, 0)
        compare(queue.parts.length, 0)
        compare(session.clock.cues.length, 0)
        compare(readers.videoPlan.last, null)
        compare(session.step, 0)
    }
}
