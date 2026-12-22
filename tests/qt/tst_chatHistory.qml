import QtQuick
import QtTest
import "../../client/ui/modules/chats" as Chats

TestCase {
    id: test
    name: "ChatHistory"

    QtObject {
        id: source
        signal received(var page)
        function reset() {}
        function fetch(request) {}
    }
    Chats.Pages {
        id: pages
        reader: source
    }

    /**
     * Строка имеет тот же публичный набор полей, что и окно истории Go.
     * Каждая проверка создаёт отдельные вложенные массивы действий и файлов.
     */
    function row(role, text, run = "", block = "") {
        return {
            role,
            text,
            runId: run,
            blockId: block,
            intermediate: !!block,
            provider: "",
            modelName: "",
            actualModel: "",
            actions: [],
            changed: "",
            files: [],
            sentAt: 0,
            startedAt: 0,
            stopped: false
        }
    }

    function page(rows, cursor = "") {
        source.received({
            rows,
            cursor
        })
    }

    function init() {
        pages.reset({kind: "history"})
    }

    /**
     * Последнее окно началось с итога. При догрузке возвращаем пояснение между
     * двумя вызовами и сохраняем как открытое состояние, так и имя вложения.
     */
    function test_continuation() {
        const answer = row("assistant", "готово", "A")
        answer.actions = [
            {
                title: "первое",
                status: "done",
                at: 1
            },
            {
                anchor: "p",
                at: 2
            },
            {
                title: "второе",
                status: "failed",
                at: 3
            }
        ]
        page([answer], "older")
        compare(pages.get(0).progress.count, 2)
        pages.setProperty(0, "opened", true)
        const user = row("user", "вопрос")
        user.files = ["сумма, за год.csv", "отчёт.md"]
        pages.fetch(true)
        page([user, row("assistant", "пояснение", "A", "p")])

        compare(pages.count, 2)
        compare(pages.get(0).files.count, 2)
        compare(pages.get(0).files.get(0).fileName, "сумма, за год.csv")
        const answerRow = pages.get(1)
        verify(answerRow.opened)
        verify(answerRow.failedAction)
        compare(answerRow.actionCount, 2)
        compare(answerRow.progress.count, 3)
        compare(answerRow.progress.get(1).title, "пояснение")
        compare(answerRow.progress.get(1).at, 2)
        compare(answerRow.progress.get(2).status, "failed")
        compare(pages.matches("год.csv")[0].index, 0)
        compare(pages.matches("пояснение")[0].step, 1)
        compare(pages.matches("второе")[0].step, 2)
        compare(pages.matches("готово")[0].step, -1)
    }

    /**
     * Поиск учитывает и подпись, и исходное имя, независимо от локали.
     * Текст пояснения и одноимённый вызов стороннего сервера не переименовываем.
     */
    function test_toolLabels() {
        const answer = row("assistant", "готово", "A")
        const known = "mcp__grigdesk-work__grigdesk_help"
        const other = "mcp__other__grigdesk_help"
        const labels = {chatHelp: "Справка GrigDesk"}
        answer.actions = [
            {
                title: known,
                status: "done",
                at: 1
            },
            {
                title: other,
                status: "",
                at: 2
            }
        ]
        page([row("assistant", "grigdesk_help", "A", "1"), answer])
        compare(pages.matches("справка", labels).length, 1)
        compare(pages.matches("справка", labels)[0].step, 1)
        compare(pages.matches("grigdesk_help", labels).length, 3)
        compare(pages.projection.tool(other, labels).label, other)
        compare(pages.projection.tool(known, {chatHelp: "Help"}).label, "Help")
    }

    /**
     * Серия заканчивается на ошибке или неподтверждённом вызове того же инструмента.
     * Счётчик и поиск по-прежнему учитывают исходное число действий.
     */
    function test_series() {
        const answer = row("assistant", "готово", "A")
        answer.actions = ["done", "done", "failed", "done", "", "done"].map((status, index) => ({
            title: "Read",
            at: index + 10,
            status
        }))
        page([answer])
        const result = pages.get(0)
        verify(result.failedAction)
        compare(result.actionCount, 6)
        compare(pages.matches("read").length, 6)
        compare(result.progress.get(0).seriesSize, 2)
        compare(result.progress.get(1).seriesStart, 0)
        compare(result.progress.get(1).at, 11)
        for (let i = 2; i < 6; ++i) {
            compare(result.progress.get(i).seriesSize, 1)
            compare(result.progress.get(i).seriesStart, i)
        }
    }

    /**
     * Ответ не забирает пояснения из другого запуска и не перескакивает
     * через уточнение человека или ошибку. Неизвестные строки остаются видимыми.
     */
    function test_boundaries() {
        const list = [
            row("assistant", "проверка", "A", "1"),
            row("user", "уточнение", "A"),
            row("assistant", "ответ", "A"),
            row("assistant", "сбой", "B", "2"),
            row("error", "ошибка", "B"),
            row("assistant", "другой ход", "C", "3"),
            row("assistant", "ответ", "D"),
            row("assistant", "старый", "", "4"),
            row("assistant", "итог"),
            row("assistant", "пишет", "E", "5")
        ]
        page(list)
        compare(pages.count, list.length)
        for (let i = 0; i < list.length; ++i) {
            compare(pages.get(i).text, list[i].text)
        }
    }

    /**
     * При нескольких продолжениях в одной группе накапливаются все пояснения.
     * Новый снимок не должен унаследовать границу предыдущего разговора.
     */
    function test_severalPages() {
        const answerRow = row("assistant", "итог", "A")
        answerRow.actions = [{dropped: 5}]
        page([row("assistant", "второе", "A", "2"), answerRow], "older")
        pages.fetch(true)
        page([row("assistant", "первое", "A", "1")], "more")
        compare(pages.count, 1)
        compare(pages.get(0).dropped, 5)
        compare(pages.get(0).progress.count, 2)
        compare(pages.get(0).progress.get(0).title, "первое")

        pages.reset({kind: "history"})
        page([row("assistant", "заново", "A", "3")])
        compare(pages.count, 1)
        compare(pages.get(0).text, "заново")
    }
}
