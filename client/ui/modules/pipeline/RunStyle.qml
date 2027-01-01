import QtQuick
import "../../components/route"
import "../../services"

RouteStyle {
    id: style

    property var catalog: null
    readonly property RunnerLabels words: RunnerLabels { labels: style.labels }
    property double now: Date.now()
    readonly property var documents: ({
        plan: labels.pipePlan,
        recon: labels.pipeRecon,
        report: labels.pipeReport,
        review: labels.pipeReview,
        audit: labels.pipeAudit,
        ship: labels.pipeShip,
        diag: labels.pipeDiagnosis
    })
    readonly property var tabs: ({
        result: labels.pipeResult,
        changes: labels.pipeChanges,
        journal: labels.pipeJournal,
        arbiter: labels.pipeArbiter,
        runners: labels.pipeRunners
    })

    // У начавшегося этапа показываем модель и скорость одной попытки.
    // Сохранённый выбор для следующего запуска не меняет подпись текущего.
    function stageModel(node) {
        const id = runner(node)
        if (node.kind !== "agent" || !id) {
            return null
        }

        const run = node.runner
        const planned = node.status === "pending" && !run.actual && !run.model
        const policy = planned ? run.models?.[id] : null
        const model = run.model || policy?.label || policy?.exact
        const family = policy?.family && policy.family !== "default" ? policy.family : ""
        const version = family && policy.version !== "latest" ? policy.version : ""
        const fallback = planned ? [family, version].filter(Boolean).join(" ") || labels.defaults
            : labels.pipeNoInfo
        const speed = planned ? policy?.speed : run.speed
        // В демокаталоге идентификатор исполнителя совпадает с его подписью.
        const entry = model && (catalog?.chatModel(id, model) || catalog?.chatModel(provider(id), model))

        return {
            planned,
            name: entry?.name || model || fallback,
            boost: speed === "fast" || speed === "ultrafast" ? words.speed(speed) : ""
        }
    }

    // У демо номер хранится десятичным суффиксом. У серверной
    // попытки оставляем последние знаки идентификатора без округления.
    function attempt(value) {
        if (!value) {
            return ""
        }
        const id = /^a_0{26}[0-9]{6}$/.test(value) ? Number(value.slice(-6)) : value.slice(-6)
        return labels.pipeAttempt.replace("{id}", id)
    }

    // Как и у серверного прогресса, в счёт идут только этапы маршрута.
    // Для цикла важнее номер прохода, чем позиция повторяющегося узла.
    function position(card) {
        if (!card || card.current === "sandbox") {
            return ""
        }

        const progress = card.progress

        if (progress?.round && progress.maxRounds) {
            return labels.pipeCycle.replace("{current}", progress.round)
                .replace("{total}", progress.maxRounds)
        }

        const stages = card.nodes.filter(node => node.id !== "sandbox")
        const index = stages.findIndex(node => node.id === card.current)

        return index < 0 ? "" : labels.pipeStagePosition.replace("{current}", index + 1)
            .replace("{total}", stages.length)
    }

    // Короткое время отражает фактическую измеренную длительность.
    // Отсутствие телеметрии не заменяем нулём или временем ожидания.
    function duration(seconds) {
        if (seconds == null || !Number.isFinite(seconds) || seconds < 0) {
            return ""
        }
        if (seconds >= 86400) {
            return labels.pipeDays.replace("{n}", Math.floor(seconds / 86400))
        }
        if (seconds >= 3600) {
            return labels.pipeHours.replace("{h}", Math.floor(seconds / 3600))
                .replace("{m}", Math.floor(seconds % 3600 / 60))
        }
        return seconds >= 60 ? labels.pipeMinutes.replace("{n}", Math.floor(seconds / 60))
            : labels.pipeSeconds.replace("{n}", Math.floor(seconds))
    }

    // Время ожидания решения не входит в работу этапов. Пока идёт
    // запуск, сервер передаёт его начало отдельно от завершённых запусков.
    function work(timing) {
        if (!timing || !Number.isFinite(timing.workSec) || timing.workSec < 0) {
            return ""
        }

        const live = timing.runningSinceMs > 0 ? Math.max(0, (now - timing.runningSinceMs) / 1000) : 0
        return (timing.approximate ? "≈ " : "") + duration(Math.floor(timing.workSec + live))
    }

    // Служебный ключ уже представлен названием узла над причиной.
    // Остальную часть серверного текста сохраняем, включая неизвестные форматы.
    function stopTitle(stall) {
        const title = stall?.title || ""
        if (!stall?.stage || !title.startsWith(stall.stage)) {
            return title
        }

        const rest = title.slice(stall.stage.length)
        const match = rest.match(/^\s*[:—]\s*([\s\S]+)$/)
        return match ? match[1][0].toLocaleUpperCase() + match[1].slice(1) : title
    }

    function normalize(text) {
        return (text || "").trim().replace(/\r?\n(?:\r?\n)+/g, "\n")
    }

    // К первому сообщению узла сервер может приписать пояснение об источнике
    // вердикта. В таком случае раскрываем его вместе с самим текстом ошибки.
    function reviewText(stall, doc, hint) {
        const messages = doc?.messages || []
        const first = messages[0]
        const source = first?.author === "node" ? normalize(first.text) : ""
        const details = [stall?.detail, stall?.comment, doc?.result?.technicalDetails]
        const summary = normalize(hint)
        const items = new Map()
        for (const text of details) {
            const key = normalize(text)
            if (key && key !== summary && !items.has(key)) {
                items.set(key, text)
            }
        }

        const repeated = [...items.keys()].find(key => source === key || source.startsWith(key + "\n"))
        if (repeated) {
            items.set(repeated, first.text)
        }
        const evidence = [...new Set(items.values())]
        return {
            evidence: evidence.join("\n\n"),
            count: evidence.length,
            messages: repeated || source && source === summary ? messages.slice(1) : messages
        }
    }

    function eventTime(value) {
        const stamp = Date.parse(value || "")

        return value?.includes("T") && Number.isFinite(stamp)
            ? Qt.formatDateTime(new Date(stamp), "dd.MM.yyyy hh:mm:ss") : ""
    }

    // Время результата приходит из события в UTC. Для старого журнала
    // не выдаём время последней строки за момент отказа.
    function stopTime(stall, shortForm = false) {
        const time = eventTime(stall?.since)

        if (!stall?.outcome || !time) {
            return ""
        }

        return shortForm ? time : labels.pipeStopMoment.replace("{time}", time)
    }

    // Срок авторазбора обещает повтор только пока его действительно ждут:
    // после ручной остановки, в истории и на доступе только для чтения
    // показываем одно время остановки — те же условия, что у reviewDelayed.
    function stopNotice(stall, showRetry = true) {
        return [stopTime(stall), retryNotice(showRetry ? stall?.arbiterRetry : null)]
            .filter(Boolean).join("\n")
    }

    // В карточке и внизу диалога показываем один срок по местным часам.
    // После истечения паузы уведомление скрывается и без нового события.
    function retryNotice(retry) {
        if (!(retry?.until > now)) {
            return ""
        }

        const reasons = {
            runtime: labels.pipeAutoRetryRuntime,
            model: labels.pipeAutoRetryModel,
            workspace: labels.pipeAutoRetryWorkspace,
            busy: labels.pipeAutoRetryBusy,
            provider: labels.pipeAutoRetryProvider
        }
        const time = Qt.formatDateTime(new Date(retry.until), "dd.MM.yyyy hh:mm:ss")
        return labels.pipeAutoRetry.replace("{time}", time)
            .replace("{reason}", reasons[retry.reason] || labels.pipeAutoRetryFailed)
    }

    function since(row) {
        const stamp = Date.parse(row.since.replace(" ", "T"))
        const value = Number.isFinite(stamp) ? stamp : row.updated
        return value ? duration(Math.max(0, (now - value) / 1000)) : ""
    }

    property Timer clock: Timer {
        interval: 15000
        repeat: true
        running: true
        onTriggered: style.now = Date.now()
    }
}
