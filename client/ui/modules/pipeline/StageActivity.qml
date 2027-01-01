pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

// Пока этап работает, журнал обновляется чаще карточки. Держим заголовок
// с кнопкой над сводкой, чтобы по ней можно было попасть даже в момент ответа.
Column {
    id: preview
    required property var panel
    readonly property var feed: panel.feed
    readonly property var labels: panel.labels
    readonly property int lines: 3
    readonly property var actions: (feed.journal?.live?.actions || []).slice(-lines)
    spacing: Skin.space.sm

    RowLayout {
        width: preview.width
        spacing: Skin.space.md
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: preview.labels.pipeCurrentAction
            font.weight: Skin.text.strong
            font.pixelSize: Skin.text.compactTitle
            wrapMode: Text.Wrap
        }
        DeskButton {
            objectName: "pipeline-show-journal"
            text: preview.labels.pipeJournal
            symbol: "history"
            onClicked: preview.feed.show("journal")
        }
    }

    // У каждого из трёх действий есть строка, свободные отдаём последнему.
    // Полный текст остаётся в журнале и в подсказке у сокращённой строки.
    Item {
        id: area
        readonly property int lineSize: Math.ceil(metrics.height * Skin.text.reading)
        readonly property int linesHeight: preview.lines * lineSize + (preview.lines - 1) * preview.spacing
        width: preview.width
        height: Math.max(problem.implicitHeight, linesHeight)
        FontMetrics {
            id: metrics
            font.family: Skin.text.family
            font.pixelSize: Skin.text.body
            font.weight: Skin.text.regular
        }
        ReadProblem {
            id: problem
            objectName: "pipeline-activity-problem"
            panel: preview.panel
            channel: preview.feed.activity
            onAgain: preview.feed.loadExtras()
        }
        Column {
            visible: !problem.visible
            width: parent.width
            spacing: preview.spacing
            Caption {
                visible: !preview.actions.length
                text: "—"
                color: Skin.colors.muted
            }
            Repeater {
                model: preview.actions.length
                RunText {
                    required property int index
                    readonly property var action: preview.actions[index]
                    objectName: "pipeline-activity-" + index
                    text: [action?.name || action?.type, action?.desc || action?.text]
                        .filter(Boolean).join(" · ")
                    maximumLineCount: index === preview.actions.length - 1 ? preview.lines - index : 1
                    lineHeightMode: Text.FixedHeight
                    lineHeight: area.lineSize
                    elide: Text.ElideRight
                    compact: true
                    HoverHandler { id: hover }
                    ToolTip.visible: truncated && hover.hovered
                    ToolTip.delay: Skin.motion.hint
                    ToolTip.text: Format.tooltip(text)
                }
            }
        }
    }
}
