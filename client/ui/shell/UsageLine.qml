import QtQuick
import "../components"
import "../services"
import "../theme"

Item {
    id: line

    required property var panel
    required property var entry
    required property bool stale

    readonly property var labels: panel.labels
    readonly property var locale: Qt.locale(panel.desk.language)
    readonly property bool money: typeof entry.amount === "number"
    readonly property bool balance: money || !!entry.credits
    readonly property bool known: typeof entry.remaining === "number"
    readonly property int start: panel.barStart - panel.first
    readonly property int end: panel.barEnd - panel.first

    /**
     * Сервер присылает остаток в процентах, полоса же показывает израсходованную
     * долю: (100 − remaining) / 100. Неизвестный остаток не превращается в сто
     * процентов расхода — у такой строки полосы нет, только прочерк.
     */
    readonly property real used: known ? 100 - entry.remaining : 0

    /**
     * Цвет полосы критичнее с ростом израсходованной доли. Пороги прежние:
     * оранжевый при остатке до 10 %, красный при нулевом остатке.
     */
    readonly property color tone: stale ? Skin.colors.muted : !known ? Skin.colors.soft
        : used >= 100 ? Skin.colors.warn : used >= 90 ? Skin.colors.pending : Skin.colors.ok

    // При крупном масштабе в узком окне оставляем числу всю ширину ячейки.
    readonly property bool stacked: known && percent.x - start < Skin.space.section

    height: Math.max(Skin.sizes.usageLine, period.implicitHeight + Skin.space.xs,
        balance ? amount.implicitHeight + Skin.space.xs : 0,
        stacked ? percent.implicitHeight + bar.height + Skin.space.md : 0)

    /**
     * Календарное окно не переводим в условное количество минут.
     * У нестандартных лимитов оставляем подпись, полученную от исполнителя.
     */
    function periodText() {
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
     * Для баланса показываем валюту самого счёта, независимо от системной
     * валюты устройства. Дробную сумму не округляем до целых.
     */
    function amountText() {
        const currency = entry.currency === "USD" ? "$" : entry.currency
        return entry.amount.toLocaleString(locale, "f", 2) + " " + currency
    }

    /**
     * Остаток приходит с точностью до сотых. Убираем погрешность вычитания,
     * сохраняя различие между почти полным и полным расходом.
     */
    function percentText() {
        const hundredths = Math.round(used * 100)

        if (hundredths % 100 === 0) {
            return Format.percent(used)
        }

        const digits = hundredths % 10 === 0 ? 1 : 2

        return (hundredths / 100).toLocaleString(locale, "f", digits) + "%"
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
        objectName: line.balance ? "usageBalance" : "usagePeriodLabel"
        width: line.start - Skin.space.sm
        anchors.verticalCenter: parent.verticalCenter
        text: line.balance ? line.labels.usageBalance : line.periodText()
        color: line.stale ? Skin.colors.muted : Skin.colors.soft
        font.pixelSize: Skin.text.caption
        wrapMode: Text.Wrap
        maximumLineCount: 3
    }

    Caption {
        id: amount
        objectName: "usageBalanceAmount"
        visible: line.balance
        x: line.start
        width: line.width - x
        anchors.verticalCenter: parent.verticalCenter
        text: line.money ? line.amountText() : line.entry.credits || ""
        wrapMode: Text.Wrap
        font.weight: Skin.text.strong
        color: line.stale ? Skin.colors.muted
            : line.entry.depleted || line.entry.amount <= 0 ? Skin.colors.warn : Skin.colors.ink
    }

    // Одинаковый запас под число сохраняет длину полос при смене замеров.
    TextMetrics {
        id: percentSize
        font: percent.font
        text: (88.88).toLocaleString(line.locale, "f", 2) + "%"
    }

    Caption {
        id: percent
        objectName: "usagePercent"
        visible: line.known
        width: Math.ceil(percentSize.advanceWidth)
        x: Math.max(line.start, line.end - width)
        anchors.verticalCenter: parent.verticalCenter
        anchors.verticalCenterOffset: line.stacked ? -(bar.height + Skin.space.micro) / 2 : 0
        horizontalAlignment: Text.AlignRight
        text: line.known ? line.percentText() : ""
        font.pixelSize: Skin.text.caption
        font.weight: Skin.text.strong
        font.features: ({ "tnum": 1 })
        color: line.stale || line.used >= 90 ? line.tone : Skin.colors.ink
    }

    ProgressTrack {
        id: bar
        objectName: "usageBar"

        x: line.start
        anchors.verticalCenter: parent.verticalCenter
        anchors.verticalCenterOffset: line.stacked ? (percent.implicitHeight + Skin.space.micro) / 2 : 0
        visible: line.known
        width: line.stacked ? percent.x + percent.width - x : Math.max(0, percent.x - x - Skin.space.md)
        Accessible.name: percent.text
        value: line.used / 100
        opacity: line.stale ? 0.6 : 1
        color: Qt.tint(Skin.colors.line, Qt.alpha(Skin.colors.muted, 0.12))
        fill: line.tone
    }

    Caption {
        objectName: "usageUnknown"
        visible: !line.known && !line.balance
        x: line.start
        anchors.verticalCenter: parent.verticalCenter
        text: "—"
        color: line.stale ? Skin.colors.muted : Skin.colors.soft
        font.pixelSize: Skin.text.caption
    }

    Caption {
        objectName: "usageCountdown"
        x: Math.max(line.panel.resetStart - line.panel.first,
            line.stacked ? percent.x + percent.width + Skin.space.sm : 0)
        width: line.width - x
        height: parent.height
        visible: !line.balance
        text: line.countdown()
        horizontalAlignment: Text.AlignRight
        color: line.stale ? Skin.colors.muted : Skin.colors.soft
        font.pixelSize: line.panel.tiny ? Skin.text.meta : Skin.text.caption
    }
}
