pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

Item {
    id: strip
    required property var pane
    required property var viewport
    readonly property var input: pane.input
    readonly property var tools: pane.tools
    readonly property int digits: String(tools.lineCount).length
    readonly property real rowHeight: Math.max(Skin.text.body, input.cursorRectangle.height)
    readonly property int names: pane.annotations.length && widthRoom ? Skin.sizes.narrowField : 0
    readonly property bool widthRoom: pane.width > Skin.limits.form

    readonly property int capacity: pane.loaded && visible
        ? Math.min(tools.lineCount, Math.ceil(viewport.height / rowHeight) + 3) : 0
    readonly property int offset: positionAtTop(tools.revision, input.width, input.contentHeight, rowHeight)
    readonly property var rows: refresh(tools.revision, input.width, input.contentHeight, rowHeight)

    implicitWidth: (pane.compact ? Skin.sizes.shortRow : Skin.sizes.editorGutter)
        + Math.max(0, digits - 3) * Skin.space.md + names
    clip: true

    /**
     * Пока верх окна внутри одной строки, меняется только сдвиг поля номеров.
     * После правки или переноса строк заново спрашиваем позицию у TextEdit.
     */
    function positionAtTop(revision, textWidth, textHeight, lineHeight) {
        return capacity ? Math.max(0, input.positionAt(input.leftPadding, viewport.contentY)) : 0
    }

    /**
     * Даже при прежней первой позиции раскладка может изменить координаты
     * остальных строк, а сворачивание блока меняет их номера.
     */
    function refresh(revision, textWidth, textHeight, lineHeight) {
        return capacity ? tools.visibleRows(offset, capacity) : []
    }

    // У конца файла скрываем лишние строки. Размер модели не зависит от прокрутки,
    // поэтому Repeater сохраняет кнопки и подписи при смене видимого диапазона.
    Repeater {
        model: strip.capacity
        Item {
            id: row
            required property int index

            readonly property var entry: strip.rows[index]
            readonly property int number: entry?.line || 0
            readonly property real documentY: entry ? strip.input.positionToRectangle(entry.pos).y : 0
            readonly property var author: strip.pane.annotations[number - 1]
            readonly property string mark: strip.pane.marks[number] || ""
            readonly property var support: strip.pane.session.support
            readonly property int issue: strip.pane.active
                ? support.problems.findIndex(problem => problem.line === number) : -1

            visible: !!entry
            width: parent.width
            y: documentY - strip.viewport.contentY
            height: strip.rowHeight

            // Обычно ни диагностика, ни авторство не показаны. Создаём кнопки
            // только при наличии данных, сохраняя сами строки при прокрутке.
            Loader {
                active: row.issue >= 0
                x: strip.names
                width: Skin.sizes.iconSmall
                height: row.height
                sourceComponent: DeskButton {
                    symbol: "info"
                    flatStyle: true
                    ink: row.support.problems[row.issue]?.severity === 1
                        ? Skin.colors.warn : Skin.colors.pending
                    description: row.support.problems[row.issue]?.message || ""
                    iconSize: Skin.sizes.iconDetail
                    onClicked: row.support.select(row.issue)
                }
            }

            Loader {
                active: width > 0 && !!row.author
                width: strip.names
                height: row.height
                sourceComponent: DeskButton {
                    objectName: "editor-author-" + strip.pane.path + "-" + row.number
                    text: row.author?.author || row.author?.hash?.slice(0, 8) || "—"
                    description: [row.author?.hash, row.author?.subject].filter(Boolean).join("  ")
                    flatStyle: true
                    alignLeft: true
                    font.pixelSize: Skin.text.meta
                    onClicked: strip.pane.session.git.showCommit(row.author)
                }
            }
            Caption {
                anchors.right: fold.left
                anchors.rightMargin: Skin.space.xs
                height: parent.height
                visible: strip.pane.style.editorNumbers !== false
                text: row.number
                font.family: strip.input.font.family
                font.pixelSize: Skin.text.caption
                color: strip.pane.line === row.number ? Skin.colors.accent : Skin.colors.muted
            }
            DeskButton {
                id: fold
                objectName: "editor-fold-" + strip.pane.path + "-" + row.number
                visible: !!row.entry?.foldable
                anchors.right: parent.right
                width: Skin.sizes.icon
                height: parent.height
                symbol: row.entry?.folded ? "right" : "arrow"
                iconSize: Skin.sizes.iconArrow
                description: strip.pane.labels.editorFold
                flatStyle: true
                onClicked: {
                    strip.pane.input.cursorPosition = row.entry.pos
                    strip.tools.fold(row.number)
                }
            }
            Rectangle {
                visible: !!row.mark && !strip.pane.dirty
                width: Skin.sizes.mark
                height: parent.height
                anchors.right: parent.right
                color: row.mark === "+" ? Skin.colors.ok : row.mark === "-" ? Skin.colors.warn
                    : Skin.colors.accents[1]
                TapHandler {
                    onTapped: strip.pane.session.git.reviewPath(strip.pane.path, row.number)
                }
            }
        }
    }
}
