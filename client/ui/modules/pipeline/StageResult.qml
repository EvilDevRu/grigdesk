pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RunScroll {
    id: page
    objectName: "pipeline-result"
    readonly property var node: feed.node
    readonly property var card: feed.card
    readonly property var verdict: node?.verdict
    readonly property var stall: feed.following ? card?.stall : null
    readonly property string hint: stall ? pane.reviewStatus || stall.hint || "" : ""
    readonly property bool reasonsListed: !!stall?.comment && stall.outcome === "failed"
        && (verdict?.findings || []).filter(row => row.severity === "blocking")
            .map(row => row.summary).join("\n") === stall.comment
    readonly property bool acceptance: node?.id === "gate_accept"
    readonly property bool split: width >= Skin.limits.pipelineResult
    readonly property bool wide: width >= Skin.limits.pipelineHeader
    readonly property var diff: feed.diff
    readonly property var files: diff?.files || []
    readonly property bool multipleRepos: files.some(item => item.repo !== files[0].repo)
    readonly property var checks: card?.nodes.filter(n => n.kind === "code" && n.id !== "sandbox"
        || n.id === "review" || n.id === "audit") || []
    readonly property var passed: checks.filter(item => item.status === "done")
    readonly property var documents: card?.nodes.filter(n => n.document && n.document !== feed.docName
        && !["pending", "idle", "skip", "skipped"].includes(n.status) && n.kind !== "human") || []
    readonly property bool hasDoc: !!feed.docName
    readonly property bool details: !acceptance && !feed.gate || !feed.following
    readonly property var history: card?.history || []
    readonly property var records: card?.records || []
    // Срок авторазбора на этой вкладке показываем при тех же условиях,
    // что и кнопку повтора на вкладке арбитра: ручная остановка, история
    // и доступ только для чтения исключают автоматический повтор.
    readonly property bool retryVisible: !pane.row?.manual && !feed.history && feed.writable

    GridLayout {
        width: parent.width
        columns: page.split ? 3 : 1
        columnSpacing: page.wide ? Skin.space.gutter : Skin.space.section
        rowSpacing: Skin.space.xxl
        Column {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.alignment: Qt.AlignTop
            Layout.preferredWidth: 0
            spacing: Skin.space.lg

            StageActivity {
                visible: page.feed.following && !!page.card?.live
                width: parent.width
                panel: page.panel
            }
            RunText {
                visible: !!text && (!!page.stall || !report.visible || !report.titled)
                heading: true
                font.pixelSize: page.split ? Skin.text.pageTitle : Skin.text.panelTitle
                color: page.stall ? Skin.colors.warn : Skin.colors.ink
                text: page.stall?.title || (page.acceptance ? page.labels.pipeSummary
                    : page.fmt.documents[page.feed.docName] || page.node?.label || "")
            }
            RunText {
                objectName: "pipeline-stop-notice"
                visible: !!text
                compact: true
                text: page.fmt.stopNotice(page.stall, page.retryVisible)
            }
            RunRetry {
                pane: page.pane
            }
            RunText {
                objectName: "pipeline-publication-pending"
                visible: !!page.card?.publicationPending && page.feed.gate && page.feed.following
                color: Skin.colors.accent
                text: page.labels.pipePublicationPending
            }
            RunText {
                visible: !!text
                text: page.reasonsListed ? page.hint
                    : page.stall?.comment || page.hint || page.node?.comment || ""
            }
            RunText {
                visible: !!text && text !== page.stall?.comment
                text: page.stall?.detail || ""
                font.family: Skin.text.mono
                compact: true
            }
            ReadProblem {
                panel: page.panel
                channel: page.feed.document
                onAgain: page.feed.loadExtras(true)
            }
            RunDocument {
                id: report
                objectName: "pipeline-report"
                visible: page.hasDoc && !!source
                panel: page.panel
                source: page.feed.document.display?.text || ""
            }
            RunText {
                visible: page.hasDoc && !!page.feed.document.display && !page.feed.document.display.text
                text: page.labels.pipeNoDocument
                color: Skin.colors.muted
            }
            RunText {
                objectName: "pipeline-stage-outcome"
                readonly property string status: page.node?.status || ""
                readonly property string outcome: page.fmt.statuses[status] || ""
                visible: !page.stall && !page.node?.comment && !page.hasDoc
                    && !page.verdict && !(page.card?.live && page.feed.following)
                text: outcome ? [outcome, page.fmt.duration(page.node?.dur)].filter(Boolean).join(" · ")
                    : page.labels.pipeEmptyResult
                color: page.fmt.stepTone(status)
            }
            Column {
                width: parent.width
                visible: !!page.verdict?.findings?.length
                spacing: Skin.space.md
                RunText {
                    heading: true
                    text: page.labels.pipeFindings
                }
                Repeater {
                    model: page.verdict?.findings || []
                    Column {
                        required property var modelData
                        width: parent.width
                        spacing: Skin.space.xs
                        RunText {
                            compact: true
                            readonly property bool blocking: parent.modelData.severity === "blocking"
                            text: [blocking ? page.labels.pipeBlocking : page.labels.pipeDeferred,
                                parent.modelData.anchor].filter(Boolean).join(" · ")
                            color: blocking ? Skin.colors.warn : Skin.colors.pending
                        }
                        RunText {
                            text: parent.modelData.summary
                        }
                    }
                }
                RunText {
                    visible: !!page.verdict?.omitted
                    text: page.labels.pipeMoreFindings.replace("{n}", page.verdict?.omitted || 0)
                }
            }
            Column {
                visible: !!page.verdict?.reviewed?.length
                width: parent.width
                spacing: Skin.space.sm
                RunText {
                    text: page.labels.pipeReviewed
                    heading: true
                    compact: true
                }
                RunText {
                    compact: true
                    font.family: Skin.text.mono
                    text: (page.verdict?.reviewed || []).join("\n")
                }
            }
            Column {
                width: parent.width
                visible: page.acceptance && page.split
                spacing: Skin.space.sm
                RowLayout {
                    width: parent.width
                    height: Skin.sizes.button
                    spacing: Skin.space.md
                    Caption {
                        text: page.labels.editorFiles
                        font.pixelSize: Skin.text.title
                        font.weight: Skin.text.strong
                    }
                    Badge {
                        visible: !!page.diff
                        labelText: String(page.files.length)
                        tone: Skin.colors.soft
                    }
                    Item { Layout.fillWidth: true }
                    Caption {
                        visible: !!page.files.length
                        text: "+" + (page.diff?.add || 0)
                        font.pixelSize: Skin.text.label
                        color: Skin.colors.ok
                    }
                    Caption {
                        visible: !!page.files.length
                        text: "−" + (page.diff?.del || 0)
                        font.pixelSize: Skin.text.label
                        color: Skin.colors.warn
                    }
                }
                ReadProblem {
                    panel: page.panel
                    channel: page.feed.changes
                    onAgain: page.feed.loadExtras(true)
                }
                RunText {
                    visible: !!page.diff?.failed?.length
                    color: Skin.colors.warn
                    text: page.labels.pipeMissingRepo.replace("{repo}", page.diff?.failed?.join(", ") || "")
                }
                RunText {
                    visible: !!page.diff && !page.files.length && !page.diff.failed?.length
                    text: page.labels.pipeNoChanges
                    color: Skin.colors.muted
                }
                Column {
                    width: parent.width
                    Repeater {
                        model: page.files.slice(0, 6)
                        FileDelta {
                            required property var modelData
                            required property int index
                            objectName: "pipeline-preview-" + index
                            width: parent.width
                            entry: modelData
                            showRepo: page.multipleRepos
                            onClicked: page.pane.file(entry)
                        }
                    }
                }
                DeskButton {
                    visible: page.files.length > 6
                    text: page.labels.more
                    onClicked: page.feed.show("changes")
                }
            }
            Repeater {
                model: page.records
                Column {
                    required property var modelData
                    width: parent.width
                    spacing: Skin.space.sm
                    RunText {
                        heading: true
                        text: page.labels.pipeArbiter + " · " + parent.modelData.node
                    }
                    RunText {
                        readonly property var item: parent.modelData.card
                        text: [item.what, item.why, item.proof, item.risk].filter(Boolean).join("\n")
                        compact: true
                    }
                }
            }
        }
        Separator {
            vertical: page.split
            Layout.fillHeight: page.split
            Layout.fillWidth: !page.split
        }
        Column {
            Layout.minimumWidth: 0
            Layout.fillWidth: !page.split
            Layout.preferredWidth: page.split
                ? Math.min(Skin.sizes.pipelineQueue, Math.max(Skin.sizes.pipelineFacts, page.width * 0.23))
                : page.width
            Layout.alignment: Qt.AlignTop
            spacing: Skin.space.xxl
            Column {
                width: parent.width
                visible: page.details
                spacing: Skin.space.row
                RunText {
                    text: page.labels.pipeRunDetails
                    heading: true
                    font.pixelSize: Skin.text.title
                }
                RunFact {
                    label: page.node?.label || ""
                    value: page.fmt.statuses[page.node?.status] || page.node?.status || ""
                    tone: page.fmt.stepTone(page.node?.status)
                    multiline: true
                }
                RunFact {
                    visible: page.node?.kind !== "agent"
                    label: page.labels.usageProvider
                    value: page.fmt.executor(page.node)
                }
                RowLayout {
                    visible: page.node?.kind === "agent"
                    width: parent.width
                    spacing: Skin.space.md
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: page.labels.usageProvider
                        font.pixelSize: Skin.text.label
                        color: Skin.colors.muted
                    }
                    DeskButton {
                        objectName: "pipeline-open-runner"
                        readonly property var model: page.node && page.fmt.stageModel(page.node)
                        Layout.maximumWidth: parent.width * 0.62
                        text: model && model.name !== page.labels.pipeNoInfo
                            ? model.name : page.fmt.executor(page.node)
                        font.pixelSize: Skin.text.label
                        rightPadding: 0
                        description: [page.labels.pipeRunnerTab, page.fmt.executor(page.node), text]
                            .filter(Boolean).join(" · ")
                        symbol: page.feed.editor.closed ? "history" : "settings"
                        ink: Skin.colors.accent
                        flatStyle: true
                        onClicked: page.feed.show("runners")
                    }
                }
                RunFact {
                    label: page.labels.pipeDuration
                    value: page.feed.following && page.pane.elapsed || page.fmt.duration(page.node?.dur)
                }
                RunFact {
                    label: page.labels.pipeStartedAt
                    value: page.fmt.eventTime(page.node?.at) || page.node?.at || ""
                    multiline: true
                }
                RunFact {
                    label: page.labels.pipeTokens
                    value: String(page.node?.tokens ?? "")
                }
                RunFact {
                    label: page.labels.pipeDenied
                    value: String(page.node?.denials ?? "")
                }
            }
            Separator {
                width: parent.width
                visible: page.details && !!page.checks.length
            }
            Column {
                width: parent.width
                visible: !!page.checks.length
                spacing: Skin.space.md
                RowLayout {
                    width: parent.width
                    Caption {
                        Layout.fillWidth: true
                        text: page.labels.pipeChecks
                        font.pixelSize: Skin.text.title
                        font.weight: Skin.text.strong
                    }
                    Caption {
                        text: page.labels.found.replace("{current}", page.passed.length)
                            .replace("{total}", page.checks.length)
                        font.pixelSize: Skin.text.label
                        color: page.passed.length === page.checks.length ? Skin.colors.ok : Skin.colors.muted
                        font.weight: Skin.text.strong
                    }
                }
                Column {
                    width: parent.width
                    Repeater {
                        model: page.checks
                        DeskButton {
                            required property var modelData
                            readonly property string status: modelData.status
                            objectName: "pipeline-check-" + modelData.id
                            width: parent.width
                            height: Skin.sizes.taskFooter
                            text: modelData.label
                            description: modelData.label + " · " + (page.fmt.statuses[status] || status)
                            alignLeft: true
                            flatStyle: true
                            leftPadding: 0
                            rightPadding: value.implicitWidth + Skin.space.md
                            ink: Skin.colors.soft
                            symbolInk: page.fmt.stepTone(status)
                            font.pixelSize: Skin.text.label
                            symbol: status === "done" ? "finished" : status === "paused" ? "pause"
                                : page.fmt.failed(status) ? "alert" : "clock"
                            iconSize: Skin.sizes.iconDetail
                            onClicked: page.feed.choose(modelData.id)
                            Caption {
                                id: value
                                objectName: "pipeline-check-duration-" + parent.modelData.id
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                font.pixelSize: Skin.text.body
                                color: Skin.colors.muted
                                text: page.fmt.duration(parent.modelData.dur)
                                    || page.fmt.statuses[parent.status] || parent.status
                            }
                        }
                    }
                }
            }
            Separator {
                width: parent.width
                visible: !!page.documents.length && (page.details || !!page.checks.length)
            }
            Column {
                width: parent.width
                visible: !!page.documents.length
                spacing: Skin.space.sm
                RunText {
                    text: page.labels.pipeMaterials
                    heading: true
                    font.pixelSize: Skin.text.title
                }
                Repeater {
                    model: page.documents
                    DeskButton {
                        required property var modelData
                        objectName: "pipeline-material-" + modelData.id
                        width: parent.width
                        flatStyle: true
                        alignLeft: true
                        symbol: "file"
                        leftPadding: 0
                        rightPadding: Skin.space.section
                        ink: Skin.colors.soft
                        font.pixelSize: Skin.text.label
                        text: modelData.label || page.fmt.documents[modelData.document]
                        description: [text, page.fmt.documents[modelData.document]]
                            .filter(Boolean).join(" · ")
                        onClicked: page.feed.choose(modelData.id)
                        Glyph {
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.right: parent.right
                            name: "right"
                            ink: Skin.colors.muted
                            size: Skin.sizes.iconDetail
                        }
                    }
                }
            }
            Separator {
                width: parent.width
                visible: !!page.history.length
                    && (page.details || !!page.checks.length || !!page.documents.length)
            }
            Column {
                width: parent.width
                visible: !!page.history.length
                spacing: Skin.space.xs
                RunText {
                    text: page.labels.pipeHistory
                    heading: true
                    font.pixelSize: Skin.text.title
                }
                Repeater {
                    model: page.history
                    DeskButton {
                        required property var modelData
                        width: parent.width
                        readonly property string node: modelData.identity.node
                        text: (page.card.nodes.find(item => item.id === node)?.label || node)
                            + " · " + modelData.identity.stop
                        font.pixelSize: Skin.text.label
                        leftPadding: 0
                        ink: Skin.colors.soft
                        symbol: "scales"
                        flatStyle: true
                        alignLeft: true
                        onClicked: page.feed.openHistory(modelData.conversationId)
                    }
                }
            }
        }
    }
}
