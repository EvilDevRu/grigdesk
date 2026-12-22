import QtQuick

QtObject {
    required property var labels
    required property bool localMode

    /**
     * Используем только явные ключи подписей от исполнителя. Строки label и hint
     * остаются обычным текстом, даже когда совпадают с ключами интерфейса.
     */
    function descriptor(key) {
        if (!key || !/^core\.[a-zA-Z]+Mode[A-Z][a-zA-Z]*$/.test(key)) {
            return ""
        }
        return labels[key.slice(5)] || ""
    }

    function mode(item) {
        if (!localMode && ["read", "auto"].includes(item.id)) {
            return labels[item.id]
        }
        return descriptor(item.labelKey) || item.label || item.id
    }

    function hint(item) {
        if (!localMode && ["read", "auto"].includes(item.id)) {
            return item.id === "read" ? labels.modelReadHint : labels.modelAutoHint
        }
        return descriptor(item.hintKey) || item.hint || ""
    }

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
