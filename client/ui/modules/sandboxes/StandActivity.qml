import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: box
    required property var pane
    required property var row
    readonly property var labels: pane.labels
    readonly property var job: row.job
    readonly property bool failed: job?.state === "failed"
    readonly property bool review: row.state?.gate === "gate_accept"
    readonly property bool waiting: row.status === "waiting"
    readonly property bool compact: width < Skin.limits.sandboxDetails
    readonly property color tone: row.running ? Skin.colors.accent
        : failed || ["stalled", "silent"].includes(row.status) ? Skin.colors.warn
        : waiting ? Skin.colors.pending : Skin.colors.soft
    readonly property string title: row.running ? pane.view.step(job)
        : failed ? pane.view.operation(job) + " · " + labels.sandboxFailed
        : review ? labels.sandboxReviewTitle
        : labels.pipeline + " · " + pane.view.pipelineText(row)
    readonly property string hint: row.running || failed ? job.message || (failed ? job.label : "")
        : review ? labels.sandboxReviewHint : row.state?.detail || row.state?.gate || ""

    visible: row.running || failed || row.pipeline
    implicitHeight: content.implicitHeight + 2 * Skin.space.panel
    color: Qt.alpha(tone, Skin.colors.light ? 0.1 : 0.08)
    radius: Skin.radius.card

    GridLayout {
        id: content
        anchors.fill: parent
        anchors.margins: Skin.space.panel
        columns: box.compact ? 1 : 2
        columnSpacing: Skin.space.lg
        rowSpacing: Skin.space.md
        RowLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.lg
            Glyph {
                ink: box.tone
                name: box.row.running ? "underway" : box.failed ? "info"
                    : box.waiting ? "review" : "pipeline"
                size: Skin.sizes.iconAction
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.xs
                Caption {
                    objectName: "sandbox-activity-title"
                    Layout.fillWidth: true
                    text: box.title
                    font.pixelSize: Skin.text.label
                    font.weight: Skin.text.strong
                    color: box.tone
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!box.hint
                    text: box.hint
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.soft
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                ProgressTrack {
                    objectName: "sandbox-progress"
                    Layout.topMargin: Skin.space.xs
                    Layout.fillWidth: true
                    visible: box.row.running && !!box.job.total
                    value: visible ? box.job.index / box.job.total : 0
                }
            }
        }
        RowLayout {
            Layout.alignment: Qt.AlignRight
            visible: box.row.pipeline && !box.row.ambiguous
            spacing: Skin.space.sm
            DeskButton {
                objectName: "sandbox-pipeline"
                text: box.labels.sandboxOpenPipeline
                symbol: "pipeline"
                onClicked: box.pane.desk.routes.navigate("pipeline", {
                    id: box.row.task,
                    fromStand: true,
                    profile: box.row.state?.profile || box.row.profile,
                    attempt: box.row.state?.attempt || ""
                })
            }
            DeskButton {
                objectName: "sandbox-task"
                visible: box.pane.desk.localMode
                description: box.labels.sandboxOpenTask
                symbol: "detach"
                flatStyle: true
                onClicked: box.pane.openLink("http://127.0.0.1:" + box.pane.desk.port
                    + "/#/sandboxes?openTask=" + box.row.task)
            }
        }
    }
}
