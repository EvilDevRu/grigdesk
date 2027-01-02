import QtQuick
import "../../services"

QtObject {
    id: job

    required property var pane
    readonly property var labels: pane.labels
    readonly property var reader: pane.desk.readers.storageAction
    readonly property bool overview: pane.visible && pane.editing && pane.section === "storage" && !pane.tab
    readonly property bool sending: request === "inventory" || request === "preview" || request === "cleanup"
    readonly property bool running: !!step && !plan
    readonly property bool active: !!step || !!request
    readonly property var options: [
        {id: "temporary", label: labels.prefStorageTemp, hint: labels.prefStorageTempHint},
        {id: "cache", label: labels.prefStorageCache, hint: labels.prefStorageCacheHint},
        {id: "interrupted", label: labels.prefStorageInterruptedRuns, hint: labels.prefStorageLoss},
        {
            id: "completed",
            label: labels.prefStorageCompleted,
            hint: labels.prefStorageCompletedHint
        }
    ]
    readonly property var selection: options.find(item => item.id === category)
    readonly property bool wholeRun: category === "completed" || category === "interrupted"
    readonly property bool validDays: /^(0|[1-9][0-9]{0,3})$/.test(days)
        && Number(days) <= 3650 && (days !== "0" || category !== "completed")
    readonly property string age: days !== "0" ? labels.prefStorageOlder.replace("{days}", days)
        : category === "interrupted" ? labels.prefStorageHour : labels.prefStorageAnyAge
    readonly property string estimate: plan ? labels.prefStorageEstimate.replace("{count}", plan.count)
        .replace("{files}", plan.files).replace("{size}", size(plan.bytes)) : ""

    property string project: ""
    property string category: "temporary"
    property string days: "14"
    property string request: ""
    property string step: ""
    property string operation: ""
    property var progress: null
    property var plan: null
    property string notice: ""
    property string warning: ""
    property string error: ""

    onCategoryChanged: clearReport()
    onDaysChanged: clearReport()

    // Освобождаем только собственный просмотр. Принятая уборка и замер
    // не зависят от того, какую вкладку открыл пользователь во время работы.
    onOverviewChanged: {
        if (!overview && step === "preview" && operation) {
            discard()
        }
    }

    function size(value) {
        const units = [labels.dockerBytes, labels.prefKiB, labels.prefMiB, labels.prefGiB, labels.prefTiB]
        return Format.binarySize(value, units, pane.desk.language)
    }

    function refresh() {
        pane.session.load("storage", "", true)
        pane.session.load("storageSummary", "", true)
    }

    function clearReport() {
        notice = ""
        warning = ""
        error = ""
    }

    // Запросы передаются ядру окна. Отдельный канал не занимает общую
    // очередь сохранения формы на время длительного обхода каталогов.
    function send(action, input = {}) {
        request = action
        reader.fetch({
            module: "settings",
            kind: "action",
            resource: "storage",
            id: operation,
            target: category,
            step,
            action,
            input: step === "preview" || step === "cleanup" ? Object.assign({days}, input) : input
        })
    }

    // Состояние предыдущего просмотра сбрасываем до отправки команды.
    // Демо и окно при записи черновика не могут запустить уборку.
    function start(kind) {
        if (!overview || active || pane.busy || !pane.desk.port) {
            return
        }
        if (kind === "preview" && !validDays) {
            return
        }
        clearReport()
        step = kind
        send(kind)
    }

    // Диалог описывает ровно одну категорию и один расчёт. Смена машины,
    // выход из раздела или сброс просмотра отменяют право подтвердить выбор.
    function confirm() {
        if (!plan || !overview || pane.busy) {
            return
        }

        const chosen = plan
        const title = labels.prefStorageConfirm.replace("{category}", selection.label)
        const detail = age + "\n" + estimate + "\n\n" + selection.hint
            + "\n" + labels.prefStorageIrreversible
        pane.actions.ask(title, detail, labels.prefStorageClean, () => {
            if (overview && chosen === plan && !request) {
                step = "cleanup"
                plan = null
                progress = null
                send("cleanup", {
                    ids: chosen.ids,
                    confirmation: chosen.confirmation,
                    acceptLoss: "yes"
                })
            }
        })
    }

    // Отклонённый или пустой снимок освобождаем сразу. Старая операция
    // не должна останавливать автоочистку до истечения срока снимка.
    function discard() {
        timer.stop()
        reader.reset()
        request = ""
        if (step === "preview" && operation) {
            send("release")
        }
        step = ""
        operation = ""
        progress = null
        plan = null
    }

    // Завершение окна ничего не пишет в настройки. После следующего
    // подключения все показания и выбор категории берутся заново.
    function clear() {
        if (active && request !== "release") {
            discard()
        }
        category = "temporary"
        days = "14"
        project = ""
        clearReport()
    }

    // Опрос останавливается на первом конечном ответе. Ошибка подтверждения
    // требует нового расчёта, повтор POST при потере ответа исключён.
    function receive(reply) {
        const action = request
        request = ""
        if (!action || action === "release") {
            return
        }
        if (reply.error) {
            const uncertain = step === "cleanup" && (reply.unknown || action === "poll")
            if (uncertain) {
                error = labels.prefStorageUnknown
            } else if (reply.error === "prefStorageBusy") {
                notice = labels.prefStorageBusy
            } else {
                error = labels[reply.error] || labels.invalid
            }
            if (action === "cleanup" && !reply.unknown) {
                step = "preview"
            }
            discard()
            refresh()
            return
        }
        if (action !== "poll") {
            operation = reply.operation
            if (!overview && step === "preview") {
                discard()
            } else {
                timer.restart()
            }
            return
        }

        progress = reply.info
        if (progress.status === "working") {
            timer.restart()
            return
        }
        if (progress.status === "error" || progress.status === "interrupted") {
            error = labels.prefStorageFailed
        } else if (step === "preview" && reply.values) {
            plan = reply.values
            return
        } else if (step === "preview") {
            if (progress.errors) {
                warning = labels.prefStorageEmptyPartial.replace("{errors}", progress.errors)
            } else {
                notice = labels.prefStorageEmpty
            }
        } else if (step === "cleanup") {
            notice = labels.prefStorageFreed.replace("{size}", size(progress.bytes))
        }

        discard()
        refresh()
    }

    property Timer timer: Timer {
        interval: 800
        onTriggered: job.send("poll")
    }

    property Connections listener: Connections {
        target: job.reader || null
        function onReceived(page) {
            job.receive(page)
        }
    }
}
