pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/shell" as Shell
import "../../client/ui/state" as State
import "../../client/ui/theme"

Item {
    id: screen
    width: 1100
    height: 1100

    QtObject {
        id: queue
        property string task: ""
        property int target: 0
        signal received(var page)

        function fetch(request) {
            task = request.kind
            target = request.target
        }

        function scanPairing(prompt) {
            task = "scan"
        }

        function previewPairing() {
            task = "paste"
        }

        function reset() {
            task = ""
        }
    }

    Component {
        id: factory
        Shell.MobileStartup {
            language: "ru"
            width: 390
            height: 812
            machines: State.Computers {
                reader: queue
            }
            wordmark: Skin.colors.light
                ? Qt.resolvedUrl("../../docs/images/brand/grigdesk-wordmark-graphite.svg")
                : Qt.resolvedUrl("../../docs/images/brand/grigdesk-wordmark-light.svg")
            labels: ({
                serverCheck: "Проверка…",
                connectingNow: "Подключаемся…",
                connectingTo: "Подключение к {name}…",
                openWorkspace: "Открываем…",
                mobilePairTitle: "Подключите компьютер",
                mobilePairHint: "Выберите «Телефон» в меню машины.",
                pairScan: "Сканировать QR-код",
                pairScanPrompt: "Наведите камеру",
                pairPaste: "Вставить строку привязки",
                tryDemo: "Попробовать без подключения",
                privacyPolicy: "Конфиденциальность",
                pairVerify: "Проверьте адрес сервера",
                pairVerifyHint: "Подключайтесь, только если узнаёте адрес.",
                pairAnother: "Вставить другую строку",
                pairCameraDenied: "Разрешите доступ к камере.",
                relayDirect: "Напрямую · {address}",
                relayVia: "Через VPS · {address}",
                connectNow: "Подключиться",
                cancel: "Отмена",
                connectionError: "Нет связи",
                mobileOffline: "Нет связи с {name}",
                mobileOfflineHint: "Проверьте сеть.",
                accessError: "Нет доступа",
                revoked: "Доступ отозван",
                disconnectComputer: "Отключиться",
                removeComputer: "Удалить из списка",
                removeComputerTitle: "Удалить {name}?",
                removeRemoteHint: "Потребуется новый код.",
                connectAnother: "Добавить машину",
                chooseComputer: "Выберите машину",
                otherComputer: "Другой компьютер",
                retry: "Повторить",
                detailsToggle: "Подробности",
                invalid: "Ошибка"
            })
        }
    }

    TestCase {
        id: test
        name: "MobileStartup"
        when: windowShown

        property var page
        readonly property var computer: ({
            id: -1,
            name: "Orion",
            address: "192.0.2.24:8443"
        })

        function item(name) {
            return findChild(page, name)
        }

        // У каждого сценария своя форма и контроллер. До первой команды
        // тестовая очередь не сообщает о наличии сохранённых машин.
        function init() {
            failOnWarning(/.*/)
            page = createTemporaryObject(factory, screen)
            page.machines.start()
            compare(queue.task, "discover")
        }

        function cleanup() {
            Skin.appearance = Skin.options.defaults
        }

        // Первый кадр не содержит настольного фона. Ответ с пустым списком
        // сразу открывает привязку, не дожидаясь таймера индикатора.
        function test_fastStart() {
            verify(!item("splash") && !item("windowControls"))
            verify(!item("startupWaves") && !item("startupStatus").visible)

            const mark = item("startupMark")

            compare(mark.y + mark.height / 2, page.height / 2)

            queue.received({computers: []})
            verify(item("scanPairing").visible && !item("cancelPairing").visible)
            tryVerify(() => !item("mobileSplash"))
            compare(queue.task, "discover")
        }

        // Вход без машины не создаёт запрос привязки. Во время чтения QR
        // и до решения по адресу кнопка не позволяет потерять приглашение.
        function test_demoIsExplicit() {
            queue.received({computers: []})
            let entered = false
            page.demoRequested.connect(() => {
                entered = true
            })
            const demo = item("tryDemo")
            verify(demo.visible && demo.enabled)
            compare(item("privacyPolicy").address, "https://grigdesk.com/ru/privacy/")
            page.language = "en"
            compare(item("privacyPolicy").address, "https://grigdesk.com/privacy/")
            demo.clicked()
            verify(entered)
            compare(queue.task, "discover")
            item("scanPairing").clicked()
            verify(!demo.enabled)
            queue.received({preview: "server.example:443"})
            verify(!demo.visible)
        }

        // Даже после отзыва доступа сохранённую машину можно оставить
        // без автоподключения, а затем убрать из списка без входа.
        function test_disconnectUnavailable() {
            queue.received({
                target: -1,
                computers: [computer]
            })
            queue.received({error: "revoked"})
            item("stopRecovery").clicked()
            compare(queue.task, "disconnect")
            queue.received({computers: [computer]})
            compare(item("savedComputer--1").text, "Orion")
            item("forgetSaved--1").clicked()
            compare(page.machines.removing, -1)
            compare(queue.task, "disconnect")
            item("removeComputer-confirm").clicked()
            compare(queue.task, "remove")
            queue.received({})
            verify(item("scanPairing").visible)
            verify(!item("savedComputer--1"))
        }

        // Имя происходит из результата обнаружения. На повороте размеры
        // меняются, но индикатор не прячется и запрос не начинается заново.
        function test_slowStart() {
            queue.received({
                target: -1,
                computers: [computer]
            })
            compare(queue.task, "connect")

            const splash = item("mobileSplash")
            const status = item("startupStatus")

            compare(status.text, "Подключение к Orion…")
            tryCompare(status, "visible", true)
            tryCompare(splash, "progress", 1)
            verify(item("startupWaves").animated)
            verify(item("startupMark").y + item("startupMark").height < item("wordmark").y)
            tryCompare(item("wordmark"), "status", Image.Ready)

            page.width = 1024
            page.height = 640
            compare(item("mobileSplash"), splash)
            verify(status.visible && splash.landscape)
            verify(status.mapToItem(page, 0, status.height).y <= page.height)
            queue.received({
                target: -1,
                port: -1
            })
            compare(page.machines.current, -1)
            compare(status.text, "Открываем…")
        }

        // Пользовательский цвет проходит общую поправку контраста. Отключение
        // движения не лишает пользователя статуса или информации о соединении.
        function test_themeAndMotion() {
            Skin.appearance = Object.assign({}, Skin.options.defaults, {
                theme: 3,
                motion: 0,
                customAccent: "#001636"
            })
            tryCompare(item("startupStatus"), "visible", true)

            const waves = item("startupWaves")
            const spinner = item("startupSpinner")

            verify(!waves.animated)
            compare(item("startupMark").ink, Skin.colors.accent)
            compare(waves.accent, Skin.colors.accent)
            compare(spinner.ink, Skin.colors.accent)
            verify(waves.accent !== Skin.colors.picked)
            compare(spinner.rotation, 0)

            Skin.appearance = Object.assign({}, Skin.options.defaults, {customAccent: "#999999"})
            compare(page.color, Skin.colors.base)
            compare(waves.accent, Skin.colors.accent)

            Skin.appearance = Object.assign({}, Skin.options.defaults, {
                theme: 1,
                tint: 2
            })
            tryCompare(item("wordmark"), "status", Image.Ready)
            compare(item("startupMark").ink, Skin.colors.accent)
            compare(waves.accent, Skin.colors.accent)
            compare(spinner.ink, Skin.colors.accent)
            queue.received({computers: []})
            compare(item("scanPairing").background.color, Skin.colors.accent)
        }

        // Поворот после сканирования сохраняет все маршруты и единственный
        // экземпляр формы. До отдельного нажатия подключение не отправляется.
        function test_rotateAndConfirm() {
            queue.received({computers: []})

            const body = item("startupBody")
            const form = item("startupForm")
            const scan = item("scanPairing")
            const paste = item("pastePairing")

            tryVerify(() => scan.width > 0 && paste.y >= scan.y + scan.height)
            compare(scan.width, form.width)
            verify(!body.split && !item("pairDevices").tablet)
            scan.clicked()
            compare(queue.task, "scan")
            verify(!paste.enabled)
            queue.received({
                preview: computer.address,
                computer: computer.name,
                direct: [computer.address],
                relay: "relay.example.org"
            })

            page.width = 1024
            page.height = 640
            tryVerify(() => body.split && form.x >= page.width / 2)
            verify(item("pairDevices").tablet)
            compare(item("pairAddress").text, "Orion")
            verify(item("pairDirect").text.includes(computer.address))
            verify(item("pairRelay").text.includes("relay.example.org"))
            page.width = 768
            page.height = 1024
            tryVerify(() => !body.split && form.y > page.height / 3)
            compare(item("startupForm"), form)
            compare(queue.task, "scan")
            item("confirmPairing").clicked()
            compare(queue.task, "pair")
        }

        // После отказа камеры доступна вставка. В низком окне все адреса
        // и отмена должны быть достижимы даже при переполнении страницы.
        function test_shortScreen() {
            page.width = 320
            page.height = 300
            queue.received({computers: []})
            item("scanPairing").clicked()
            queue.received({error: "pairCameraDenied"})
            verify(item("pairProblem").visible)
            tryVerify(() => !item("pairDevices"))
            item("pastePairing").clicked()
            compare(queue.task, "paste")
            queue.received({
                preview: computer.address,
                direct: [computer.address, "host.example.org:8443", "[2001:db8:0:1:2:3:4:5]:8443"]
            })

            const body = item("startupBody")
            const cancel = item("cancelPairing")

            tryVerify(() => body.contentHeight > body.height)
            body.contentY = body.contentHeight - body.height
            tryVerify(() => cancel.mapToItem(body, 0, cancel.height).y <= body.height)
            cancel.clicked()
            compare(queue.task, "cancel")
            queue.received({})
            verify(item("scanPairing").visible)
            verify(!page.machines.preview)
        }

        // На ошибке доступны сведения и повтор. После отзыва предлагается
        // привязка другой машины без автоматического повтора старого входа.
        function test_failureActions() {
            queue.received({
                target: -1,
                computers: [computer]
            })
            queue.received({error: "offline"})

            const retry = item("retryConnection")
            const details = item("showStartupDetails")

            verify(retry.visible && details.visible)
            details.clicked()
            verify(details.dropdownOpen)
            retry.clicked()
            compare(queue.task, "connect")
            compare(queue.target, -1)
            queue.received({error: "revoked"})
            verify(!item("retryConnection").visible)
            item("otherComputer").clicked()
            verify(item("scanPairing").visible)
            item("cancelPairing").clicked()
            compare(item("startupProblem").text, "Доступ отозван")
        }

        // Переход на уже сохранённую машину с экрана ошибки не запрашивает
        // привязку. Следующий статус относится к выбранному компьютеру.
        function test_switchComputer() {
            const other = {
                id: -2,
                name: "Vega",
                address: "192.0.2.25:8443"
            }

            queue.received({
                target: -1,
                computers: [computer, other]
            })
            queue.received({error: "offline"})

            const alternative = item("alternative--2")

            verify(alternative.visible)
            tryCompare(alternative, "width", item("startupForm").width)
            alternative.clicked()
            compare(queue.task, "connect")
            compare(queue.target, -2)
            compare(item("startupStatus").text, "Подключение к Vega…")
        }
    }
}
