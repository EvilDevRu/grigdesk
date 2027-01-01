pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

// Журнал обновляется чаще карточки. Блок сохраняет место для трёх действий,
// чтобы читатель не терял позицию в отчёте при каждом новом сообщении.
Column {
    id: preview
    required property var panel
    readonly property var feed: panel.feed
    readonly property var labels: panel.labels
    readonly property int lines: 3
    readonly property bool compact: width < Skin.limits.form
    readonly property int inset: compact ? Skin.space.lg : Skin.space.xl
    readonly property int textSize: compact ? Skin.text.label : Skin.text.brand
    readonly property var actions: (feed.journal?.live?.actions || []).slice(-lines)
    spacing: Skin.space.md
    bottomPadding: Skin.space.sm

    RowLayout {
        width: preview.width
        spacing: Skin.space.md
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: preview.labels.pipeCurrentAction
            font.weight: Skin.text.strong
            font.pixelSize: preview.compact ? Skin.text.title : Skin.text.pageTitle
            wrapMode: Text.Wrap
        }
        DeskButton {
            objectName: "pipeline-show-journal"
            text: preview.labels.pipeJournal
            symbol: "history"
            flatStyle: true
            ink: Skin.colors.accent
            font.pixelSize: Skin.text.label
            onClicked: preview.feed.show("journal")
        }
    }

    Rectangle {
        id: area
        readonly property int lineSize: Math.ceil(metrics.height * Skin.text.reading)
        readonly property int linesHeight: preview.lines * lineSize + (preview.lines - 1) * actions.spacing
        width: preview.width
        height: 2 * preview.inset + Math.max(problem.implicitHeight, linesHeight)
        color: Qt.tint(Skin.colors.base, Qt.alpha(preview.panel.style.live, 0.06))
        radius: Skin.radius.card
        border.width: Skin.sizes.border
        border.color: Qt.tint(Skin.colors.line, Qt.alpha(preview.panel.style.live, 0.14))

        FontMetrics {
            id: metrics
            font.family: Skin.text.family
            font.pixelSize: preview.textSize
            font.weight: Skin.text.medium
        }
        ReadProblem {
            id: problem
            objectName: "pipeline-activity-problem"
            anchors.centerIn: parent
            width: parent.width - 2 * preview.inset
            panel: preview.panel
            channel: preview.feed.activity
            onAgain: preview.feed.loadExtras()
        }
        Column {
            id: actions
            visible: !problem.visible
            anchors.centerIn: parent
            width: parent.width - 2 * preview.inset
            spacing: preview.compact ? Skin.space.sm : Skin.space.md
            Caption {
                visible: !preview.actions.length
                width: parent.width
                text: preview.labels.pipeNoEvents
                color: Skin.colors.muted
            }
            Repeater {
                model: preview.actions.length
                Item {
                    id: entry
                    required property int index
                    readonly property var action: preview.actions[index]
                    readonly property bool latest: index === preview.actions.length - 1
                    readonly property color tone: latest ? preview.panel.style.live : Skin.colors.muted
                    readonly property int marker: Skin.sizes.dot + Skin.space.md
                    width: actions.width
                    height: summary.height

                    Rectangle {
                        visible: !entry.latest
                        x: Math.floor(entry.marker / 2)
                        y: area.lineSize / 2
                        height: entry.height + actions.spacing
                        width: Skin.sizes.border
                        color: Qt.alpha(Skin.colors.muted, 0.36)
                    }
                    Rectangle {
                        x: (entry.marker - width) / 2
                        y: (area.lineSize - height) / 2
                        width: entry.latest ? entry.marker : Skin.sizes.dot
                        height: width
                        radius: width / 2
                        color: Qt.alpha(entry.tone, entry.latest ? 0.22 : 0.74)

                        Rectangle {
                            visible: entry.latest
                            anchors.centerIn: parent
                            width: Skin.sizes.dot
                            height: width
                            radius: width / 2
                            color: entry.tone
                        }
                    }
                    Caption {
                        id: time
                        visible: !preview.compact && !!text
                        x: entry.marker + Skin.space.md
                        height: area.lineSize
                        color: entry.tone
                        text: (entry.action?.ts || "").match(/\d\d:\d\d:\d\d/)?.[0] || ""
                    }
                    RunText {
                        id: summary
                        objectName: "pipeline-activity-" + entry.index
                        x: time.x + (time.visible ? Skin.sizes.timerReference : 0)
                        width: Math.max(0, entry.width - x)
                        text: [entry.action?.name || entry.action?.type,
                            entry.action?.desc || entry.action?.text].filter(Boolean).join(" · ")
                        maximumLineCount: entry.latest ? preview.lines - entry.index : 1
                        lineHeightMode: Text.FixedHeight
                        lineHeight: area.lineSize
                        font.pixelSize: preview.textSize
                        font.weight: entry.latest ? Skin.text.medium : Skin.text.regular
                        color: entry.latest ? Skin.colors.ink : Skin.colors.soft
                        elide: Text.ElideRight
                        HoverHandler { id: hover }
                        ToolTip.visible: truncated && hover.hovered
                        ToolTip.delay: Skin.motion.hint
                        ToolTip.text: Format.tooltip(text)
                    }
                }
            }
        }
    }
}
