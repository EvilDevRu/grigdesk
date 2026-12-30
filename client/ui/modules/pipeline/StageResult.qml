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
    readonly property var diff: feed.diff
    readonly property var files: diff?.files || []
    readonly property bool multipleRepos: files.some(item => item.repo !== files[0].repo)
    readonly property var checks: card?.nodes.filter(n => n.kind === "code" && n.id !== "sandbox"
        || n.id === "review" || n.id === "audit") || []
    readonly property var passed: checks.filter(item => item.status === "done")
    readonly property var documents: card?.nodes.filter(n => n.document && n.document !== feed.docName
        && !["pending", "idle", "skip"].includes(n.status) && n.kind !== "human") || []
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
        columnSpacing: Skin.space.section
        rowSpacing: Skin.space.xxl
        Column {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.alignment: Qt.AlignTop
            Layout.preferredWidth: page.width * 0.57
            spacing: Skin.space.lg

            RunText {
                heading: true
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
                objectName: "pipeline-report"
                visible: page.hasDoc && !!source
                panel: page.panel
                source: page.feed.doc?.text || ""
            }
            RunText {
                visible: page.hasDoc && !!page.feed.doc && !page.feed.doc.text
                text: page.labels.pipeNoDocument
                color: Skin.colors.muted
            }
            RunText {
                visible: !page.stall && !page.node?.comment && !page.hasDoc
                    && !page.verdict && !page.card?.live
                text: page.labels.pipeEmptyResult
                color: Skin.colors.muted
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
                        font.pixelSize: Skin.text.label
                        font.weight: Skin.text.strong
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: page.diff ? page.files.length : ""
                        color: Skin.colors.muted
                    }
                    Caption {
                        visible: !!page.files.length
                        text: "+" + (page.diff?.add || 0)
                        color: Skin.colors.ok
                    }
                    Caption {
                        visible: !!page.files.length
                        text: "−" + (page.diff?.del || 0)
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
            Column {
                visible: page.feed.following && !!page.card?.live
                width: parent.width
                spacing: Skin.space.sm
                RunText {
                    text: page.labels.pipeCurrentAction
                    heading: true
                }
                ReadProblem {
                    panel: page.panel
                    channel: page.feed.activity
                    onAgain: page.feed.loadExtras()
                }
                Repeater {
                    model: (page.feed.journal?.live?.actions || []).slice(-3)
                    RunText {
                        required property var modelData
                        text: [modelData.name, modelData.desc || modelData.text].filter(Boolean).join(" · ")
                        maximumLineCount: 3
                        elide: Text.ElideRight
                        compact: true
                    }
                }
                DeskButton {
                    objectName: "pipeline-show-journal"
                    text: page.labels.pipeJournal
                    symbol: "history"
                    onClicked: page.feed.show("journal")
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
            Layout.fillWidth: true
            Layout.preferredWidth: page.split ? page.width * 0.38 : page.width
            Layout.alignment: Qt.AlignTop
            spacing: Skin.space.lg
            Column {
                width: parent.width
                visible: page.details
                spacing: Skin.space.md
                RunText {
                    text: page.labels.pipeRunDetails
                    heading: true
                }
                RunFact {
                    label: page.node?.label || ""
                    value: page.fmt.statuses[page.node?.status] || page.node?.status || ""
                    tone: page.fmt.stepTone(page.node?.status)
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
                        color: Skin.colors.muted
                    }
                    DeskButton {
                        objectName: "pipeline-open-runner"
                        Layout.maximumWidth: parent.width * 0.62
                        text: page.fmt.executor(page.node)
                        description: page.labels.pipeRunnerTab
                        symbol: page.feed.editor.closed ? "history" : "settings"
                        ink: Skin.colors.accent
                        flatStyle: true
                        onClicked: page.feed.show("runners")
                    }
                }
                RunFact {
                    label: page.labels.pipeDuration
                    value: page.fmt.duration(page.node?.dur)
                }
                RunFact {
                    label: page.labels.pipeStartedAt
                    value: page.node?.at || ""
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
            Column {
                width: parent.width
                visible: !!page.checks.length
                spacing: Skin.space.sm
                RowLayout {
                    width: parent.width
                    Caption {
                        Layout.fillWidth: true
                        text: page.labels.pipeChecks
                        font.pixelSize: Skin.text.compactTitle
                        font.weight: Skin.text.strong
                    }
                    Caption {
                        text: page.labels.found.replace("{current}", page.passed.length)
                            .replace("{total}", page.checks.length)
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
                            symbol: status === "done" ? "finished"
                                : page.fmt.failed(status) ? "alert" : "clock"
                            iconSize: Skin.sizes.iconDetail
                            onClicked: page.feed.choose(modelData.id)
                            Caption {
                                id: value
                                anchors.right: parent.right
                                anchors.verticalCenter: parent.verticalCenter
                                font.pixelSize: Skin.text.caption
                                color: page.fmt.stepTone(parent.status)
                                text: page.fmt.duration(parent.modelData.dur)
                                    || page.fmt.statuses[parent.status] || parent.status
                            }
                            Separator {
                                anchors.bottom: parent.bottom
                                width: parent.width
                            }
                        }
                    }
                }
            }
            Column {
                width: parent.width
                visible: !!page.documents.length
                spacing: Skin.space.xs
                RunText {
                    text: page.labels.pipeMaterials
                    compact: true
                    heading: true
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
                        text: page.fmt.documents[modelData.document]
                        onClicked: page.feed.choose(modelData.id)
                    }
                }
            }
            Column {
                width: parent.width
                visible: !!page.history.length
                spacing: Skin.space.xs
                RunText {
                    text: page.labels.pipeHistory
                    heading: true
                    compact: true
                }
                Repeater {
                    model: page.history
                    DeskButton {
                        required property var modelData
                        width: parent.width
                        text: modelData.identity.node + " · " + modelData.identity.stop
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
