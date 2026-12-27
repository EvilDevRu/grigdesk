pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

/**
 * Дифф одного файла внутри раскрытого действия. На широком экране строки
 * раскладываются в две колонки «Было» и «Стало», на узком — последовательно.
 * Заголовки patch и границы hunks уже исключены Go-разбором.
 */
Column {
    id: view
    required property var change
    required property var labels
    readonly property bool wide: width >= Skin.limits.conversation
    readonly property var rows: listOf(change?.rows)
    readonly property bool marker: rows.some(row => row.kind === "truncated")
    readonly property var layout: wide ? split(rows) : single(rows)
    readonly property string path: change?.path || ""
    readonly property string kind: change?.kind || "update"
    spacing: Skin.space.xs

    /**
     * QVariantList из JSON-моста приходит объектом без Array.isArray.
     * Преобразуем последовательность в обычный массив строк патча.
     */
    function listOf(value) {
        if (!value) {
            return []
        }
        if (Array.isArray(value)) {
            return value
        }
        if (typeof value.count === "number" && typeof value.get === "function") {
            const items = []
            for (let i = 0; i < value.count; ++i) {
                items.push(value.get(i))
            }
            return items
        }
        try {
            return Array.from(value)
        } catch (error) {
            return []
        }
    }

    /**
     * Собирает пары удалённых и добавленных строк для двух колонок.
     * Контекст остаётся общим, разрыв между hunks получает отдельную строку.
     */
    function split(rows) {
        const result = []
        let index = 0
        while (index < rows.length) {
            const row = rows[index]
            if (row.kind === "ctx" || row.kind === "gap" || row.kind === "truncated") {
                result.push({kind: row.kind, text: row.text || "", left: row, right: row})
                index++
                continue
            }
            if (row.kind === "del" || row.kind === "add") {
                const dels = []
                const adds = []
                while (index < rows.length && rows[index].kind === "del") {
                    dels.push(rows[index++])
                }
                while (index < rows.length && rows[index].kind === "add") {
                    adds.push(rows[index++])
                }
                for (let step = 0; step < Math.max(dels.length, adds.length); ++step) {
                    result.push({
                        kind: "change",
                        text: "",
                        left: dels[step] || null,
                        right: adds[step] || null
                    })
                }
                continue
            }
            result.push({kind: row.kind, text: row.text || "", left: row, right: row})
            index++
        }
        return result
    }

    function single(rows) {
        return rows.map(row => ({kind: row.kind, text: row.text || ""}))
    }

    function kindLabel() {
        if (kind === "add") {
            return labels.chatCreateFile
        }
        if (kind === "delete") {
            return labels.chatDeleteFile
        }
        return labels.chatEditFile
    }

    function sign(value) {
        if (!value) {
            return " "
        }
        if (value.kind === "del") {
            return "−"
        }
        if (value.kind === "add") {
            return "+"
        }
        return " "
    }

    function cellColor(value) {
        if (!value) {
            return "transparent"
        }
        if (value.kind === "del") {
            return Qt.alpha(Skin.colors.warn, 0.11)
        }
        if (value.kind === "add") {
            return Qt.alpha(Skin.colors.ok, 0.11)
        }
        return Skin.colors.side
    }

    RowLayout {
        width: parent.width
        spacing: Skin.space.sm
        Glyph {
            name: "file"
            ink: Skin.colors.muted
            size: Skin.sizes.iconSmall
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: view.path || view.kindLabel()
            color: Skin.colors.soft
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        Caption {
            text: "+" + (view.change?.added || 0)
            color: Skin.colors.ok
            font.pixelSize: Skin.text.caption
            font.family: Skin.text.mono
        }
        Caption {
            text: "−" + (view.change?.removed || 0)
            color: Skin.colors.warn
            font.pixelSize: Skin.text.caption
            font.family: Skin.text.mono
        }
    }

    Rectangle {
        width: parent.width
        visible: !!view.change?.truncated && !view.marker
        implicitHeight: truncatedText.implicitHeight + 2 * Skin.space.xs
        color: Qt.alpha(Skin.colors.pending, 0.08)
        radius: Skin.radius.xs
        Caption {
            id: truncatedText
            anchors.fill: parent
            anchors.margins: Skin.space.xs
            text: view.labels.chatDiffTruncated
            color: Skin.colors.pending
            font.pixelSize: Skin.text.caption
            wrapMode: Text.Wrap
        }
    }

    Rectangle {
        width: parent.width
        implicitHeight: content.implicitHeight
        color: Skin.colors.base
        border.color: Skin.colors.line
        radius: Skin.radius.md
        clip: true

        Column {
            id: content
            width: parent.width
            spacing: 0

            Row {
                width: parent.width
                visible: view.wide
                height: Skin.sizes.fileRow
                Caption {
                    width: parent.width / 2
                    height: parent.height
                    leftPadding: Skin.space.sm
                    text: view.labels.chatDiffBefore
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Caption {
                    width: parent.width / 2
                    height: parent.height
                    leftPadding: Skin.space.sm
                    text: view.labels.chatDiffAfter
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
            Separator {
                width: parent.width
                visible: view.wide
            }

            Repeater {
                model: view.layout
                delegate: Item {
                    id: row
                    required property var modelData
                    readonly property bool special: modelData.kind === "gap"
                        || modelData.kind === "truncated"

                    width: content.width
                    height: special
                        ? specialText.implicitHeight + 2 * Skin.space.xs
                        : view.wide
                            ? Math.max(leftText.implicitHeight, rightText.implicitHeight)
                                + 2 * Skin.space.xs
                            : narrowText.implicitHeight + 2 * Skin.space.xs

                    Caption {
                        id: specialText
                        visible: row.special
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        leftPadding: Skin.space.sm
                        rightPadding: Skin.space.sm
                        text: row.modelData.kind === "truncated"
                            ? view.labels.chatDiffTruncated : "…"
                        color: row.modelData.kind === "truncated"
                            ? Skin.colors.pending : Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                        wrapMode: Text.Wrap
                    }
                    Rectangle {
                        id: leftCell
                        visible: view.wide && !row.special
                        width: row.width / 2
                        height: row.height
                        color: view.cellColor(row.modelData.left)
                        Caption {
                            id: leftSign
                            x: Skin.space.xs
                            width: Skin.space.lg
                            height: parent.height
                            text: view.sign(row.modelData.left)
                            color: row.modelData.left?.kind === "del"
                                ? Skin.colors.warn : Skin.colors.muted
                            font.family: Skin.text.mono
                            font.pixelSize: Skin.text.caption
                        }
                        Caption {
                            id: leftText
                            anchors.left: leftSign.right
                            anchors.right: parent.right
                            anchors.rightMargin: Skin.space.xs
                            y: Skin.space.xs
                            text: row.modelData.left?.text || ""
                            elide: Text.ElideNone
                            color: row.modelData.left?.kind === "del"
                                ? Skin.colors.ink : Skin.colors.soft
                            font.family: Skin.text.mono
                            font.pixelSize: Skin.text.caption
                            wrapMode: Text.WrapAnywhere
                        }
                    }
                    Rectangle {
                        id: rightCell
                        visible: view.wide && !row.special
                        x: row.width / 2
                        width: row.width / 2
                        height: row.height
                        color: view.cellColor(row.modelData.right)
                        Caption {
                            id: rightSign
                            x: Skin.space.xs
                            width: Skin.space.lg
                            height: parent.height
                            text: view.sign(row.modelData.right)
                            color: row.modelData.right?.kind === "add"
                                ? Skin.colors.ok : Skin.colors.muted
                            font.family: Skin.text.mono
                            font.pixelSize: Skin.text.caption
                        }
                        Caption {
                            id: rightText
                            anchors.left: rightSign.right
                            anchors.right: parent.right
                            anchors.rightMargin: Skin.space.xs
                            y: Skin.space.xs
                            text: row.modelData.right?.text || ""
                            elide: Text.ElideNone
                            color: row.modelData.right?.kind === "add"
                                ? Skin.colors.ink : Skin.colors.soft
                            font.family: Skin.text.mono
                            font.pixelSize: Skin.text.caption
                            wrapMode: Text.WrapAnywhere
                        }
                    }
                    Rectangle {
                        id: narrowCell
                        visible: !view.wide && !row.special
                        width: row.width
                        height: row.height
                        color: row.modelData.kind === "del"
                            ? Qt.alpha(Skin.colors.warn, 0.11)
                            : row.modelData.kind === "add"
                                ? Qt.alpha(Skin.colors.ok, 0.11) : Skin.colors.side
                        Caption {
                            id: narrowSign
                            x: Skin.space.xs
                            width: Skin.space.lg
                            height: parent.height
                            text: row.modelData.kind === "del" ? "−"
                                : row.modelData.kind === "add" ? "+" : " "
                            color: row.modelData.kind === "del"
                                ? Skin.colors.warn : row.modelData.kind === "add"
                                    ? Skin.colors.ok : Skin.colors.muted
                            font.family: Skin.text.mono
                            font.pixelSize: Skin.text.caption
                        }
                        Caption {
                            id: narrowText
                            anchors.left: narrowSign.right
                            anchors.right: parent.right
                            anchors.rightMargin: Skin.space.xs
                            y: Skin.space.xs
                            text: row.modelData.text
                            elide: Text.ElideNone
                            color: row.modelData.kind === "ctx"
                                ? Skin.colors.soft : Skin.colors.ink
                            font.family: Skin.text.mono
                            font.pixelSize: Skin.text.caption
                            wrapMode: Text.WrapAnywhere
                        }
                    }
                }
            }
        }
    }
}
