import QtQuick

QtObject {
    required property var labels

    function speed(id) {
        return ["standard", "fast", "ultrafast"].includes(id) ? labels[id] : id || labels.defaults
    }

    /**
     * Разные исполнители публикуют разные уровни. Незнакомое значение
     * остаётся доступным под собственным именем, без подмены соседним уровнем.
     */
    function effort(id) {
        const names = {
            low: labels.low,
            medium: labels.medium,
            high: labels.high,
            max: labels.replyMax,
            xhigh: labels.replyXhigh,
            minimal: labels.replyMinimal,
            off: labels.replyOff,
            none: labels.replyOff,
            persistent: labels.replyPersistent
        }
        return Object.prototype.hasOwnProperty.call(names, id) ? names[id] : id || labels.defaults
    }
}
