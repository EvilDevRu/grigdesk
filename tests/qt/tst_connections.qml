import QtQuick
import QtTest
import "../../client/ui/shell" as Shell
import "../../client/ui/state" as State

TestCase {
    id: test
    name: "Connections"

    property var machines
    property var pane: null
    property int activePort: 0
    property int restored: 0
    readonly property var computers: [
        {id: 1, address: "127.0.0.1:8140"},
        {id: -1, name: "Ноутбук", address: "192.0.2.1:8443"}
    ]

    QtObject {
        id: queue
        property var last: null
        property int generation: 0
        signal received(var page)
        function reset() {
            generation++
            last = null
        }
        function fetch(request) {
            generation++
            last = request
        }
        function previewPairing() {
            fetch({kind: "preview"})
        }
        function answer(id, page) {
            if (id === generation) {
                received(page)
            }
        }
    }

    Component {
        id: controller
        State.Computers {
            reader: queue
            onActivated: port => test.activePort = port
            onDisconnected: test.activePort = 0
            onRestored: test.restored++
        }
    }

    Component {
        id: problemPane
        Shell.StartupProblem {
            width: 460
            labels: ({
                cancel: "Отмена",
                thisComputer: "Этот компьютер",
                computerOffline: "Недоступен {name}",
                offline: "Нет связи",
                startTimeout: "Сервер не ответил за 30 секунд",
                launchError: "Ошибка запуска",
                connectionError: "Ошибка подключения",
                accessError: "Нет доступа",
                disconnectComputer: "Отключиться",
                removeComputer: "Удалить из списка",
                chooseComputer: "Выберите машину",
                otherComputer: "Другой компьютер",
                detailsToggle: "Подробнее",
                retry: "Повторить",
                invalid: "Некорректный ответ"
            })
        }
    }

    // Для каждого сценария создаём новый контроллер. Очередь ничего
    // не решает за него, только выдаёт явно указанный ответ.
    function init() {
        activePort = 0
        restored = 0
        machines = createTemporaryObject(controller, test)
        machines.start()
        compare(queue.last.kind, "discover")
    }

    // Уничтожаем панель до контроллера, пока её привязки ещё могут
    // прочитать состояние машины во время завершения теста.
    function cleanup() {
        if (pane) {
            pane.destroy()
            pane = null
            wait(0)
        }
    }

    // Предыдущая машина уже доступна, когда начинается проверка переключения.
    // Номер для запросов разделов появляется только после ответа на connect.
    function enter() {
        queue.received({target: 1, computers: computers})
        compare(queue.last.kind, "connect")
        compare(queue.last.target, 1)
        queue.received({target: 1, computers: computers, port: 8140})
        verify(machines.online)
        compare(activePort, 8140)
    }

    // После обнаружения клиенту нужна ровно одна команда запуска. Пока
    // сервер готовится, показывается заставка и допустимы только проверки.
    function test_warming() {
        queue.received({target: 1, computers: computers})
        queue.received({waiting: true})
        verify(machines.busy && machines.loading)
        machines.choose(1)
        machines.add()
        verify(!machines.pairing)
        tryCompare(machines, "task", "wait")
        compare(queue.last.kind, "wait")
        queue.received({target: 1, computers: computers, port: 8140})
        compare(activePort, 8140)
        verify(machines.online && !machines.loading)
    }

    // Вставка и отмена не выбирают компьютер. Только ответ на отдельное
    // подтверждение даёт номер новой машины для запросов рабочей области.
    function test_pairing() {
        queue.received({})
        verify(machines.pairing && !machines.loading)
        machines.confirm()
        compare(queue.last.kind, "discover")
        machines.paste()
        compare(queue.last.kind, "preview")
        queue.received({
            preview: "relay.example.org:443",
            computer: "Домашняя машина",
            direct: ["192.0.2.10:8145"],
            relay: "relay.example.org:443"
        })
        compare(machines.preview, "relay.example.org:443")
        compare(machines.pairingName, "Домашняя машина")
        compare(machines.directAddresses.length, 1)
        compare(machines.relayAddress, "relay.example.org:443")
        compare(activePort, 0)
        machines.cancel()
        compare(machines.preview, "")
        compare(machines.pairingName, "")
        compare(machines.directAddresses.length, 0)
        compare(machines.relayAddress, "")
        compare(queue.last.kind, "cancel")
        queue.received({})
        verify(machines.pairing && !machines.preview)
        machines.paste()
        queue.received({error: "pairExpired"})
        compare(machines.problem, "pairExpired")
        compare(machines.preview, "")
        machines.paste()
        queue.received({preview: "192.0.2.1:8443"})
        machines.confirm()
        compare(queue.last.kind, "pair")
        queue.received({target: -1, computers: computers, port: -1})
        compare(activePort, -1)
        verify(!machines.pairing && machines.online)
    }

    // Подпись местного компьютера остаётся понятной. Одноимённые серверы
    // можно различить и в меню, и на экране выбора после ошибки входа.
    function test_names() {
        enter()
        const labels = {thisComputer: "Этот компьютер"}
        compare(machines.title(1, labels), labels.thisComputer)
        compare(machines.title(-1, labels), "Ноутбук")
        machines.computers = computers.concat([{id: -2, name: "Ноутбук", address: "example.org:9000"}])
        compare(machines.title(-1, labels), computers[1].address)
        compare(machines.title(-2, labels), "example.org:9000")
        labels.computerOffline = "Недоступен {name}"
        machines.computers = [{id: -1, name: "Имя $& $'"}]
        compare(machines.explanation("offline", -1, labels), "Недоступен Имя $& $'")
    }

    // До ответа записи рабочее окно сохраняется. Ошибка не меняет связь,
    // а успешное отключение отменяет даже запоздавший ответ опроса.
    function test_disconnect() {
        enter()
        machines.disconnectComputer()
        compare(queue.last.kind, "disconnect")
        compare(queue.last.target, 1)
        compare(activePort, 8140)
        queue.received({error: "profilesUnavailable"})
        verify(machines.online)
        compare(machines.problem, "profilesUnavailable")

        machines.request("ping")

        const previous = queue.generation

        machines.disconnectComputer()
        queue.received({computers: computers})
        queue.answer(previous, {error: "offline"})
        compare(activePort, 0)
        compare(machines.port, 0)
        compare(machines.current, 0)
        compare(machines.target, 0)
        verify(machines.pairing && !machines.outage)
        machines.choose(-1)
        compare(queue.last.kind, "connect")
        compare(queue.last.target, -1)
    }

    // Удаление соседней машины сохраняет текущую. Удаление последней
    // очищает список, даже если в ответе нет поля computers.
    function test_removeComputer() {
        enter()
        machines.removeComputer(-1)
        compare(queue.last.kind, "remove")
        compare(queue.last.target, -1)
        queue.received({
            computers: [computers[0]],
            port: 8140,
            target: 1
        })
        compare(activePort, 8140)
        compare(machines.computers.length, 1)
        verify(machines.online)

        machines.removeComputer(1)
        queue.received({hiddenLocal: true})
        compare(activePort, 0)
        compare(machines.computers.length, 0)
        verify(machines.pairing && machines.hiddenLocal)
    }

    // Сохранённая удалённая машина важнее присутствующей локальной.
    // Отмена новой привязки оставляет прежнюю причину отказа.
    function test_unavailableRemote() {
        queue.received({target: -1, computers: computers})
        compare(queue.last.target, -1)
        queue.received({error: "revoked"})
        verify(!machines.online && !machines.pairing)
        machines.add()
        machines.cancel()
        compare(machines.problem, "revoked")

        machines.add()
        machines.paste()
        queue.received({preview: "192.0.2.1:8443"})
        machines.cancel()
        compare(queue.last.kind, "cancel")
        queue.received({})
        verify(!machines.loading && !machines.pairing)
        compare(machines.problem, "revoked")
        compare(activePort, 0)
        machines.choose(1)
        compare(queue.last.target, 1)
    }

    // Петля восстановления не блокирует действия. Ответ приходит через
    // маршрут очереди, который reset отзывает при входе на другую машину.
    function test_switchDuringRecover() {
        pane = problemPane.createObject(test, {machines: machines})
        queue.received({target: -1, computers: computers})
        queue.received({error: "offline"})
        tryCompare(machines, "task", "recover", 6500)
        const recover = queue.generation
        const alternative = findChild(pane, "alternative-1")
        const other = findChild(pane, "otherComputer")
        verify(alternative.enabled && other.enabled)

        alternative.clicked()
        compare(queue.last.kind, "connect")
        compare(queue.last.target, 1)
        compare(queue.generation, recover + 2)
        queue.answer(recover, {error: "revoked"})
        compare(machines.task, "connect")
        compare(machines.problem, "")
        compare(machines.outage, "offline")
        queue.answer(queue.generation, {target: 1, computers: computers, port: 8140})
        compare(activePort, 8140)
    }

    // Открытие формы ещё не отправляет запроса, но тоже отзывает
    // фоновую проверку. Её поздний ответ не заменит экран привязки.
    function test_addDuringRecover() {
        pane = problemPane.createObject(test, {machines: machines})
        queue.received({target: -1, computers: computers})
        queue.received({error: "offline"})
        machines.request("recover")
        const recover = queue.generation
        const other = findChild(pane, "otherComputer")
        other.clicked()
        verify(machines.pairing)
        compare(machines.task, "")
        compare(queue.last, null)
        queue.answer(recover, {error: "revoked"})
        compare(machines.problem, "")
        compare(machines.outage, "offline")
    }

    // Общий сетевой отказ фоновой проверки не скрывает срок ручного
    // запуска. Кнопка повтора по-прежнему посылает команду с запуском.
    function test_startTimeoutSurvivesRecover() {
        pane = problemPane.createObject(test, {machines: machines})
        queue.received({target: 1, computers: computers})
        queue.received({error: "startTimeout"})
        const caption = findChild(pane, "startupProblem")
        compare(caption.text, "Сервер не ответил за 30 секунд")
        machines.request("recover")
        queue.answer(queue.generation, {error: "offline"})
        compare(caption.text, "Сервер не ответил за 30 секунд")
        compare(machines.outage, "startTimeout")
        findChild(pane, "retryConnection").clicked()
        compare(queue.last.kind, "connect")
        compare(queue.last.target, 1)
    }

    // Неудачная попытка перехода не переводит работающую машину
    // в состояние потери связи и не заставляет разделы потерять данные.
    function test_failedSwitch() {
        enter()
        machines.choose(-1)
        queue.received({error: "offline"})
        compare(machines.current, 1)
        compare(machines.problem, "offline")
        verify(machines.online)
        compare(restored, 0)
        compare(activePort, 8140)
        machines.choose(-1)
        queue.received({target: -1, computers: computers, port: -1})
        compare(activePort, -1)
        compare(machines.problem, "")
    }

    // После неудачного ручного повтора остаёмся на том же компьютере.
    // Первый успешный опрос снимает обе ошибки, в том числе в открытом меню.
    function test_recoveredAfterManualRetry() {
        enter()
        machines.choose(1)
        queue.received({error: "offline"})
        compare(machines.problem, "offline")
        verify(!machines.online)
        machines.request("ping")
        queue.received({})
        verify(machines.online)
        compare(machines.problem, "")
        compare(restored, 1)
    }

    // При активной записи разрешена только проверка соединения на прежнем
    // адресе. Восстановление однократно уведомляет открытые разделы.
    function test_busy() {
        enter()
        queue.reset()
        machines.blocked = true
        machines.disconnectComputer()
        machines.removeComputer(1)
        machines.choose(-1)
        machines.add()
        compare(queue.last, null)
        verify(!machines.pairing)
        machines.choose(1)
        compare(queue.last.kind, "ping")
        queue.received({error: "offline"})
        verify(!machines.online)
        machines.choose(1)
        queue.received({})
        verify(machines.online)
        compare(restored, 1)
        machines.choose(1)
        queue.received({})
        compare(restored, 1)
    }

    // Активный микрофон запрещает даже ручной повтор для текущего
    // компьютера, чтобы смена состояния связи не сбросила запись.
    function test_recordingPreventsReconnect() {
        enter()
        queue.reset()
        machines.dictating = true
        machines.disconnectComputer()
        machines.removeComputer(1)
        machines.choose(1)
        machines.choose(-1)
        machines.add()
        verify(!machines.canChange && !machines.pairing)
        compare(queue.last, null)
    }
}
