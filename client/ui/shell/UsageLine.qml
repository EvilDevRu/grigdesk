import QtQuick
import "../components"
import "../theme"

Item {
    id: line

    required property var panel
    required property var entry
    required property bool stale

    readonly property var labels: panel.labels
    readonly property var locale: Qt.locale(panel.desk.language)
    readonly property bool money: typeof entry.amount === "number"
    readonly property bool known: typeof entry.remaining === "number"
    readonly property real remaining: known ? entry.remaining : 0
    readonly property int start: panel.barStart - panel.first
    readonly property int end: panel.numberEnd - panel.first
    readonly property color tone: stale ? Skin.colors.muted : !known ? Skin.colors.soft
        : !remaining ? Skin.colors.warn : remaining <= 10 ? Skin.colors.pending : Skin.colors.ok

    height: Math.max(Skin.sizes.usageLine, period.implicitHeight + Skin.space.xs)

    /**
     * Календарное окно не переводим в условное количество минут.
     * У нестандартных лимитов оставляем подпись, полученную от исполнителя.
     */
    function periodText() {
        if (money) {
            return labels.usageBalance
        }

        const name = {
            fiveHours: labels.usageFiveHours,
            week: labels.usageWeek,
            month: labels.usageMonth,
            monthlyMcp: labels.usageMonthlyMcp
        }[entry.period]
        if (!name) {
            return entry.label || labels.usageLimit
        }

        return entry.label ? name + " · " + entry.label : name
    }

    /**
     * Дробный остаток не округляем до нуля. Для баланса показываем валюту
     * самого счёта, независимо от системной валюты устройства.
     */
    function amountText() {
        if (money) {
            const currency = entry.currency === "USD" ? "$" : entry.currency
            return entry.amount.toLocaleString(locale, "f", 2) + " " + currency
        }
        if (!known) {
            return "—"
        }

        const digits = Number.isInteger(remaining) ? 0 : 2
        return remaining.toLocaleString(locale, "f", digits) + " %"
    }

    /**
     * Прошедший сброс ничего не говорит о новом остатке. До следующего
     * замера не продлеваем срок и не рисуем новое окно в сто процентов.
     */
    function countdown() {
        if (stale || !entry.resetsAt) {
            return "—"
        }

        const minutes = Math.ceil((entry.resetsAt - panel.feed.now) / 60000)
        const hours = Math.floor(minutes / 60)
        if (hours >= 24) {
            return labels.usageDays.replace("{days}", Math.floor(hours / 24)).replace("{hours}", hours % 24)
        }
        if (hours > 0) {
            return labels.usageHours.replace("{hours}", hours).replace("{minutes}", minutes % 60)
        }

        return labels.usageMinutes.replace("{minutes}", Math.max(1, minutes))
    }

    Caption {
        id: period
        width: line.start - Skin.space.sm
        anchors.verticalCenter: parent.verticalCenter
        text: line.periodText()
        color: line.stale ? Skin.colors.muted : Skin.colors.soft
        font.pixelSize: Skin.text.caption
        wrapMode: Text.Wrap
        maximumLineCount: 3
    }

    ProgressTrack {
        x: line.start
        anchors.verticalCenter: parent.verticalCenter
        visible: line.known
        width: Math.max(0, line.end - x - Math.max(Skin.sizes.button, amount.implicitWidth) - Skin.space.lg)
        value: line.remaining / 100
        opacity: line.stale ? 0.6 : 1
        color: Qt.tint(Skin.colors.line, Qt.alpha(Skin.colors.muted, 0.12))
        fill: line.tone
    }

    Caption {
        id: amount
        x: line.start
        width: line.end - x
        height: parent.height
        horizontalAlignment: Text.AlignRight
        text: line.amountText()
        font.weight: Skin.text.strong
        color: line.stale ? Skin.colors.muted : line.money && line.entry.amount <= 0 ? Skin.colors.warn
            : line.known && line.remaining <= 10 ? line.tone : Skin.colors.ink
    }

    Caption {
        x: line.panel.resetStart - line.panel.first
        width: line.width - x
        height: parent.height
        text: line.countdown()
        horizontalAlignment: Text.AlignRight
        color: line.stale || line.money ? Skin.colors.muted : Skin.colors.soft
        font.pixelSize: line.panel.tiny ? Skin.text.meta : Skin.text.caption
    }
}
