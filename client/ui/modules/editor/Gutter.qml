pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../services"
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
    readonly property var rows: refresh(tools.revision, rowHeight, viewport.contentY,
        viewport.height, input.contentHeight)
    implicitWidth: (pane.compact ? Skin.sizes.shortRow : Skin.sizes.editorGutter)
        + Math.max(0, digits - 3) * Skin.space.md + names
    clip: true

    /**
     * Начало видимой области вычисляется по раскладке самого TextEdit.
     * Небольшой запас строк перекрывает частично видимые края при прокрутке.
     */
    function refresh(revision, lineHeight, top, height, size) {
        if (!pane.loaded || !visible) {
            return []
        }
        const offset = Math.max(0, input.positionAt(input.leftPadding, top))
        return tools.visibleRows(offset, Math.ceil(height / lineHeight) + 3)
    }

    Repeater {
        model: strip.rows
        Item {
            id: row
            required property var modelData
            readonly property int number: modelData.line
            readonly property var author: strip.pane.annotations[number - 1]
            readonly property string mark: strip.pane.marks[number] || ""
            readonly property var support: strip.pane.session.support
            readonly property int issue: strip.pane.active
                ? support.problems.findIndex(problem => problem.line === number) : -1
            width: parent.width
            y: strip.input.positionToRectangle(modelData.pos).y - strip.viewport.contentY
            height: strip.rowHeight

            DeskButton {
                visible: row.issue >= 0
                x: strip.names
                width: Skin.sizes.iconSmall
                height: row.height
                symbol: "info"
                flatStyle: true
                ink: row.support.problems[row.issue]?.severity === 1 ? Skin.colors.warn : Skin.colors.pending
                description: row.support.problems[row.issue]?.message || ""
                iconSize: Skin.sizes.iconDetail
                onClicked: row.support.select(row.issue)
            }

            DeskButton {
                objectName: "editor-author-" + strip.pane.path + "-" + row.number
                width: strip.names
                height: parent.height
                visible: width > 0 && !!row.author
                text: row.author?.author || row.author?.hash?.slice(0, 8) || "—"
                description: [row.author?.hash, row.author?.subject].filter(Boolean).join("  ")
                flatStyle: true
                alignLeft: true
                font.pixelSize: Skin.text.meta
                onClicked: strip.pane.session.git.showCommit(row.author)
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
                visible: row.modelData.foldable
                anchors.right: parent.right
                width: Skin.sizes.icon
                height: parent.height
                symbol: row.modelData.folded ? "right" : "arrow"
                iconSize: Skin.sizes.iconArrow
                description: strip.pane.labels.editorFold
                flatStyle: true
                onClicked: {
                    strip.pane.input.cursorPosition = row.modelData.pos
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
