import QtQuick
import "../../services"

RunnerLabels {
    required property bool localMode

    /**
     * В строке черновика текст имеет приоритет. Если его нет, называем
     * вид вложений, не выводя имена и временные пути вставленных картинок.
     */
    function draftPreview(text, files) {
        if (text) {
            return labels.draft + " · " + text
        }
        if (!files.length) {
            return labels.draft
        }
        if (files.every(Format.isChatImage)) {
            return files.length === 1 ? labels.draftImage : labels.draftImages
        }
        return files.length === 1 ? labels.draftFile : labels.draftFiles
    }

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
}
