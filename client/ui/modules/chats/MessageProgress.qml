pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Column {
    id: activity
    required property var message
    readonly property var labels: message.desk.labels
    property bool suppressed: false
    property var openSeries: []
    readonly property bool expanded: message.opened || message.stepHit >= 0 && !suppressed
    readonly property int duration: message.startedAt && message.sentAt > message.startedAt
        ? Math.floor((message.sentAt - message.startedAt) / 1000) : 0
    readonly property string elapsed: Format.elapsed({
        running: false,
        elapsed: duration
    }).replace(/^00:/, "")
    readonly property string summary: [
        labels.chatProgress,
        message.actionCount ? actionLabel(message.actionCount) : "",
        duration ? elapsed : ""
    ].filter(Boolean).join("   ·   ")
    spacing: Skin.space.sm

    /**
     * В русском счётчике важны и последние две цифры числа.
     * В английском единственное число применяется только к одному вызову.
     */
    function actionLabel(count) {
        const few = count % 10 >= 2 && count % 10 <= 4
        let label = count === 1 ? labels.chatActionOne : labels.chatActions
        if (message.desk.language === "ru" && (count % 100 < 11 || count % 100 > 14)) {
            label = count % 10 === 1 ? labels.chatActionOne : few ? labels.chatActionFew : label
        }
        return label.replace("{count}", count)
    }

    Connections {
        target: activity.message
        function onStepHitChanged() {
            activity.suppressed = false
        }
    }

    DeskButton {
        id: toggle
        objectName: "progress-" + activity.message.index
        implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatarSmall
        implicitWidth: summaryRow.implicitWidth + Skin.space.md
        width: Math.min(implicitWidth, activity.width)
        flatStyle: true
        description: activity.summary
        Accessible.checkable: true
        Accessible.checked: activity.expanded
        onClicked: {
            activity.message.interacted()
            const open = !activity.expanded
            activity.suppressed = !open && activity.message.stepHit >= 0
            activity.message.pages.setProperty(activity.message.index, "opened", open)
        }
        contentItem: RowLayout {
            id: summaryRow
            spacing: Skin.space.md
            Glyph {
                name: "changes"
                ink: toggle.ink
                size: Skin.sizes.iconSmall
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.body
                color: toggle.hovered ? Skin.colors.ink : Skin.colors.soft
                text: activity.summary
            }
            Glyph {
                visible: activity.message.failedAction
                name: "alert"
                ink: Skin.colors.warn
                size: Skin.sizes.iconDetail
                Accessible.name: activity.labels.chatSomeFailed
            }
            Glyph {
                name: activity.expanded ? "down" : "right"
                ink: toggle.ink
                size: Skin.sizes.iconDetail
            }
        }
    }

    Loader {
        width: activity.width
        active: activity.expanded
        visible: active
        sourceComponent: Column {
            spacing: Skin.space.md
            Caption {
                visible: activity.message.dropped > 0
                width: parent.width
                text: activity.labels.chatDropped.replace("{count}", activity.message.dropped)
                font.pixelSize: Skin.text.caption
                color: Skin.colors.pending
                wrapMode: Text.Wrap
            }

            Repeater {
                model: activity.message.progress
                delegate: Item {
                    id: step
                    required property int index
                    required property string title
                    required property string status
                    required property double at
                    required property bool explanation
                    required property int seriesStart
                    required property int seriesSize
                    readonly property bool seriesHit: activity.message.stepHit >= seriesStart
                        && activity.message.stepHit < seriesStart + seriesSize
                    readonly property bool unfolded: seriesHit || activity.openSeries.includes(seriesStart)
                    readonly property int nextStep: index + (unfolded ? 1 : seriesSize)
                    readonly property color ink: status === "failed" ? Skin.colors.warn
                        : status === "done" ? Skin.colors.ok : Skin.colors.muted

                    readonly property bool matched: activity.message.stepHit === index
                    objectName: matched ? "matchedStep" : ""
                    visible: index === seriesStart || unfolded
                    width: parent.width
                    height: Math.max(Skin.sizes.avatarGroup, content.implicitHeight)

                    function reveal() {
                        if (matched && activity.expanded) {
                            activity.message.reveal(step)
                        }
                    }

                    onMatchedChanged: {
                        if (matched) {
                            Qt.callLater(reveal)
                        }
                    }
                    onYChanged: {
                        if (matched) {
                            Qt.callLater(reveal)
                        }
                    }
                    Rectangle {
                        visible: step.matched
                        anchors.fill: parent
                        color: Skin.colors.active
                        radius: Skin.radius.md
                    }
                    Rectangle {
                        visible: step.nextStep < activity.message.progress.count
                        x: Skin.space.md
                        y: Skin.space.xl
                        width: Skin.sizes.border
                        height: step.height - Skin.space.micro
                        color: Skin.colors.line
                    }
                    Rectangle {
                        x: Skin.space.tool
                        y: Skin.space.compact
                        width: Skin.space.compact
                        height: width
                        radius: width / 2
                        color: step.ink
                    }
                    Loader {
                        id: content
                        active: step.index === step.seriesStart || step.unfolded
                        x: Skin.space.section
                        width: Math.max(0, step.width - x)
                        sourceComponent: step.explanation ? note : tool
                    }
                    Component {
                        id: note
                        RowLayout {
                            spacing: Skin.space.xs
                            MessageBody {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                desk: activity.message.desk
                                source: step.title
                                commandKey: activity.message.index + "-step-" + step.index
                                rich: desk.appearance.markdown
                                onInteracted: activity.message.interacted()
                            }
                            MessageCopy {
                                Layout.alignment: Qt.AlignTop
                                desk: activity.message.desk
                                source: step.title
                            }
                        }
                    }
                    Component {
                        id: tool
                        RowLayout {
                            id: entry
                            readonly property var detail: activity.message.pages.projection.tool(
                                step.title, activity.labels)
                            spacing: Skin.space.md
                            Glyph {
                                name: entry.detail.icon
                                size: Skin.sizes.iconSmall
                                ink: Skin.colors.muted
                            }
                            Caption {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: entry.detail.label
                                color: Skin.colors.soft
                                wrapMode: Text.Wrap
                                elide: Text.ElideNone
                                Accessible.description: step.title
                                ToolTip.visible: toolHover.hovered && !!step.title && text !== step.title
                                ToolTip.text: Format.tooltip(step.title)
                                ToolTip.delay: Skin.motion.hint
                                HoverHandler {
                                    id: toolHover
                                }
                            }
                            DeskButton {
                                objectName: "toolSeries-" + step.index
                                visible: step.seriesSize > 1 && step.index === step.seriesStart
                                    && !step.seriesHit
                                implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatarSmall
                                flatStyle: true
                                text: "×" + step.seriesSize
                                symbol: step.unfolded ? "down" : "right"
                                iconSize: Skin.sizes.iconDetail
                                Accessible.checkable: true
                                Accessible.checked: step.unfolded
                                description: (step.unfolded ? activity.labels.chatSeriesLess
                                    : activity.labels.chatSeriesMore).replace("{count}", step.seriesSize)
                                onClicked: {
                                    activity.message.interacted()
                                    const open = activity.openSeries
                                    activity.openSeries = step.unfolded
                                        ? open.filter(index => index !== step.seriesStart)
                                        : open.concat(step.seriesStart)
                                }
                            }
                            Caption {
                                visible: !!step.at && activity.message.prefs.time
                                text: Format.time(step.at)
                                color: Skin.colors.muted
                                font.pixelSize: Skin.text.caption
                            }
                            Glyph {
                                visible: !!step.status
                                name: step.status === "done" ? "check" : "alert"
                                ink: step.ink
                                size: Skin.sizes.iconSmall
                                Accessible.name: step.status === "done" ? activity.labels.chatToolDone
                                    : activity.labels.chatToolFailed
                            }
                        }
                    }
                }
            }
        }
    }
}
