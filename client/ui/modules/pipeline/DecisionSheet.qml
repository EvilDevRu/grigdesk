pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: prompt
    objectName: "pipeline-decision"

    required property var panel
    readonly property var labels: panel.labels
    readonly property var feed: panel.feed
    readonly property var doc: feed.discussion
    property var subject: null
    property var request: null
    property var proposal: null
    property var question: null
    property var option: null
    property var targets: []
    property string target: ""

    readonly property string kind: request?.kind || ""
    readonly property var closure: subject?.closure
    readonly property bool closing: kind === "close" || kind === "down"
    readonly property bool inputNeeded: ["answer", "discuss", "custom"].includes(kind) && !option
    readonly property bool rewindAgent: kind === "goto" && subject?.agent
    readonly property bool editing: inputNeeded || kind === "reject" || rewindAgent
    readonly property var questions: (rewindAgent || kind === "answer") ? subject?.questions || [] : []
    readonly property string note: answers.combine(input.text)
    readonly property int limit: kind === "discuss" ? 16000 : 20000
    readonly property var destination: targets.find(item => item.node === target)
    readonly property string reset: (destination?.resetLabels || destination?.resetNodes || []).join(", ")
    readonly property bool safe: current()
    readonly property bool valid: safe && (!inputNeeded || !!note) && note.length <= limit
        && (kind !== "custom" || !!destination)
    readonly property var verbs: ({
        approve: labels.pipeApprove,
        reject: labels.pipeReject,
        resume: subject?.held ? labels.pipeStart : labels.pipeResume,
        stop: labels.stop,
        stopArbiter: labels.pipeStopArbiter,
        close: labels.pipeClose,
        down: labels.pipeDown,
        answer: labels.pipeAnswer,
        goto: labels.pipeJump,
        start: request?.conversation ? labels.pipeRepeatAnalysis : labels.pipeAnalyze,
        retryAuto: labels.pipeAutoRetryNow,
        rebind: labels.pipeRebind,
        custom: labels.pipeApplyShort,
        discuss: labels.send,
        apply: labels.pipeApply,
        diagnose: labels.pipeDiagnose,
        retry: labels.pipeRepeat
    })
    readonly property var hints: ({
        approve: labels.pipeApproveHint,
        reject: labels.pipeRejectHint,
        stop: closure ? labels.pipeStopFirstHint.replace("{action}", verbs[closure.kind])
            : labels.pipeStopHint,
        stopArbiter: labels.pipeStopArbiterHint,
        close: closure?.shared ? labels.pipeSharedHint : labels.pipeCloseHint,
        down: labels.pipeDownHint,
        resume: subject?.held ? labels.pipeStartHint : labels.pipeResumeHint,
        answer: labels.pipeAnswerHint,
        goto: rewindAgent ? labels.pipeJumpHint : labels.pipeRewindCode,
        start: request?.conversation ? labels.pipeRepeatAnalysisHint : labels.pipeAnalyzeHint,
        retryAuto: subject?.gate ? labels.pipeGateRetryHint : labels.pipeAutoRetryNowHint,
        rebind: subject?.gate ? labels.pipeGateRebindHint : labels.pipeRebindHint,
        discuss: labels.pipeDiscussHint,
        diagnose: labels.pipeDiagnoseHint,
        retry: labels.pipeRepeatHint
    })

    targetWidth: Skin.sizes.pipelinePrompt
    targetHeight: Math.min(Skin.sizes.pipelineMap, form.implicitHeight + padding * 2 + Skin.space.lg)

    // Снимок для подтверждения не связан с изменяемыми полями страницы.
    // Обновление результата может только снять допуск, но не подменить команду.
    function show(action, fields) {
        const run = panel.feed
        const msg = run.address(action)
        const owner = run.owner
        const stage = fields.closure || action === "stop" ? run.current : run.node
        const view = panel.detail
        const choices = view.targets

        subject = {
            title: owner.title,
            project: panel.view.projectName(owner.profile),
            closure: fields.closure || null,
            site: run.card.stand || "",
            held: run.card.held,
            gate: run.gate,
            stage: stage.label,
            node: stage.id,
            agent: stage.kind === "agent",
            questions: (stage.verdict?.findings || []).filter(item =>
                item.severity === "blocking" && item.summary)
        }
        question = fields.question || null
        option = fields.option || null
        proposal = ["apply", "diagnose"].includes(action) ? view.proposal : null
        targets = action === "custom"
            ? choices.filter(item => item.acceptsInstruction && item.executorKind === "agent") : choices
        target = fields.target?.node || view.destination?.node || ""
        if (action === "custom" && !targets.some(item => item.node === target)) {
            target = targets[0]?.node || ""
        }
        if (action === "approve" || action === "reject") {
            msg.key = stage.key
            msg.document = stage.document
            msg.basis = run.doc?.basis || ""
        } else if (action === "close" || action === "down") {
            msg.closure = fields.closure
        } else if (action === "goto") {
            msg.key = stage.key
            msg.target = stage.id
        } else if (action === "stopArbiter") {
            msg.conversation = doc.id
            msg.operationId = doc.readingId
        } else if (action === "retryAuto" || action === "rebind") {
            msg.retryUntil = view.retry.until
        } else if (["discuss", "diagnose", "apply", "custom", "retry"].includes(action)
                || action === "start" && view.retryRead) {
            msg.conversation = doc.id
            msg.decision = doc.decisionRevision
            msg.proposal = proposal?.id || ""
            msg.question = question?.id || ""
            msg.option = option?.id || ""
        }
        request = msg
        input.clear()
        scroll.contentY = 0
        open()
        if (editing && !questions.length) {
            input.forceActiveFocus()
        }
    }

    // Введённый текст привязан к показанному заходу. Для арбитра
    // дополнительно сверяем диалог и номер решения после фонового чтения.
    function current() {
        if (!request || !panel.matched || !feed.owner || request.task !== feed.owner.id
                || request.attempt !== feed.owner.attempt || request.profile !== feed.owner.profile
                || request.revision !== feed.revision) {
            return false
        }
        if (closure) {
            return subject.node === feed.current?.id && subject.site === (feed.card?.stand || "")
                && closure.kind === feed.closure?.kind && closure.port === feed.closure.port
                && closure.shared === feed.closure.shared
                && (closing ? feed.canClose && kind === closure.kind : kind === "stop" && feed.canStopFirst)
        }
        if (kind === "stop") {
            return feed.canStop && subject.node === feed.current.id
        }
        if (kind === "stopArbiter") {
            return feed.canStopArbiter && subject.node === feed.node?.id
                && request.conversation === doc.id && request.operationId === doc.readingId
        }
        if (!feed.writable || subject?.node !== feed.node?.id) {
            return false
        }
        if (request.conversation) {
            return currentDiscussion()
        }
        if (kind === "approve" || kind === "reject") {
            return feed.gate && feed.following && !feed.document.error && request.key === feed.node.key
                && request.document === feed.docName
                && (!request.document || !!request.basis && request.basis === feed.doc?.basis)
        }
        if (kind === "start") {
            return feed.arbiter && !feed.history && !feed.conversation.error
                && doc?.state === "idle" && !doc.id
        }
        if (kind === "retryAuto" || kind === "rebind") {
            return subject.gate === feed.gate && panel.detail?.retryAuto
                && request.retryUntil === panel.detail.retry.until
                && (kind !== "rebind" || panel.detail.rebind)
        }
        if (kind === "goto") {
            return panel.detail?.canJump && request.key === feed.node.key
                && subject.agent === (feed.node.kind === "agent")
        }
        return kind === feed.card.command && feed.following && subject.held === feed.card.held
    }

    // Измениться могут и предложение, и список сбрасываемых шагов.
    // Окно остаётся открытым, но требует перечитать новое решение.
    function currentDiscussion() {
        const view = panel.detail
        if (!view?.discuss || request.conversation !== doc?.id || request.decision !== doc.decisionRevision) {
            return false
        }
        if (proposal && JSON.stringify(view.proposal) !== JSON.stringify(proposal)) {
            return false
        }
        if (kind === "start") {
            return view.retryRead
        }
        if (kind === "diagnose" || kind === "discuss") {
            return true
        }
        const now = view.targets.find(item => item.node === target)
        return view.apply && !!destination && JSON.stringify(destination) === JSON.stringify(now)
    }

    // При повторе команды окно не обещает переход на другой этап.
    // У собственных указаний получатель выбирается непосредственно в форме.
    function title() {
        if (closure) {
            return kind === "stop" ? labels.pipeStopFirst
                : kind === "down" ? labels.pipeDownQuestion : labels.pipeCloseQuestion
        }
        if (kind === "approve") {
            return subject?.node === "gate_plan" ? labels.pipeApprovePlan
                : subject.node === "gate_cause" ? labels.pipeApproveCause : labels.pipeGate
        }
        if (kind === "resume") {
            return subject.held ? labels.pipeStartQuestion : labels.pipeResumeQuestion
        }
        if (kind === "custom") {
            return labels.pipeCustom
        }
        if (kind === "apply" && proposal?.action?.kind === "retry_command") {
            return labels.pipeRepeat
        }
        if (kind === "apply" && destination) {
            return labels.pipeApplyQuestion.replace("{stage}", destination.label)
        }
        if (kind === "stopArbiter") {
            return labels.pipeStopArbiterQuestion
        }
        return kind === "stop" ? labels.pipeStop : kind === "discuss" ? labels.pipeDiscuss
            : kind === "reject" ? labels.pipeRevise : verbs[kind] || ""
    }

    // В тело отправляем только поля выбранной формы. Закрытие окна
    // не меняет запрос, уже принадлежащий записи в главном окне.
    function submit() {
        if (!valid) {
            return
        }
        const msg = Object.assign({}, request)
        if (editing) {
            msg.text = note
        }
        if (kind === "custom" || kind === "retry") {
            msg.target = target
        }
        if (panel.writer.submit(msg)) {
            close()
        }
    }

    onClosed: {
        request = null
        subject = null
        proposal = null
        question = null
        option = null
        targets = []
        input.clear()
    }

    contentItem: ColumnLayout {
        id: form
        spacing: Skin.space.lg
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.lg
            Glyph {
                visible: !!prompt.closure
                name: prompt.kind === "down" ? "trash" : prompt.closing ? "archive" : "stop"
                ink: prompt.closing ? Skin.colors.warn : Skin.colors.pending
                size: Skin.sizes.iconTitle
            }
            Caption {
                objectName: "pipeline-decision-title"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: prompt.title()
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                maximumLineCount: 2
            }
        }
        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.preferredHeight: info.implicitHeight
            contentHeight: info.implicitHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            Column {
                id: info
                width: scroll.width
                spacing: Skin.space.lg
                RunText {
                    objectName: "pipeline-decision-subject"
                    text: ["#" + (prompt.request?.task || ""),
                        prompt.closure ? prompt.subject.project : prompt.subject?.stage,
                        prompt.panel.style.attempt(prompt.request?.attempt)].filter(Boolean).join(" · ")
                    color: Skin.colors.accent
                    compact: true
                }
                RunText {
                    text: prompt.subject?.title || ""
                    font.weight: Skin.text.strong
                }
                RunText {
                    visible: !!prompt.closure
                    compact: true
                    color: Skin.colors.muted
                    text: [prompt.subject?.stage, prompt.subject?.site || (prompt.closure?.port
                        ? prompt.labels.pipeStandPort.replace("{port}", prompt.closure.port) : "")]
                        .filter(Boolean).join(" · ")
                }
                RunText {
                    objectName: "pipeline-decision-hint"
                    visible: !!text
                    text: prompt.hints[prompt.kind] || ""
                }
                RunText {
                    visible: prompt.closing
                    compact: true
                    color: prompt.kind === "down" ? Skin.colors.warn : Skin.colors.soft
                    text: prompt.kind === "down" ? prompt.labels.pipeDownWarning
                        : prompt.labels.pipeArchiveHint
                }
                RunText {
                    visible: !!text
                    text: prompt.question?.text || prompt.proposal?.explanation || ""
                }
                RunText {
                    visible: !!text
                    text: prompt.proposal?.action?.instruction || prompt.proposal?.diagnosticInstruction
                        || prompt.option?.label || ""
                    font.weight: Skin.text.medium
                }
                RewindAnswers {
                    id: answers
                    width: parent.width
                    visible: prompt.questions.length > 0
                    questions: prompt.questions
                    labels: prompt.labels
                }
                Choice {
                    objectName: "pipeline-target"
                    width: parent.width
                    visible: prompt.kind === "custom"
                    label: prompt.labels.pipeDestination
                    items: prompt.targets.map(item => ({
                        id: item.node,
                        label: item.label
                    }))
                    value: prompt.target
                    onPicked: id => prompt.target = id
                }
                RunFact {
                    visible: ["apply", "retry", "custom"].includes(prompt.kind) && !!value
                    label: prompt.labels.pipeRecalculate
                    value: prompt.reset
                    multiline: true
                }
                RunText {
                    visible: !prompt.feed.desk.localMode
                    compact: true
                    color: Skin.colors.muted
                    text: prompt.labels.boardDemoHint
                }
            }
        }
        ScrollView {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: Skin.sizes.field
            Layout.preferredHeight: Skin.sizes.composer
            visible: prompt.editing
            clip: true
            TextArea {
                id: input
                objectName: "pipeline-input"
                placeholderText: prompt.questions.length ? prompt.labels.pipeRewindMore
                    : prompt.rewindAgent ? prompt.labels.pipeRewindAgent
                    : !prompt.inputNeeded ? prompt.labels.pipeOptional
                    : prompt.kind === "custom" ? prompt.labels.pipeInstruction
                    : prompt.kind === "discuss" && !prompt.question ? prompt.labels.pipeDiscussText
                    : prompt.labels.pipeAnswerText
                Accessible.name: placeholderText
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                selectByMouse: true
                color: Skin.colors.ink
                padding: Skin.space.md
                placeholderTextColor: Skin.colors.muted
                selectionColor: Skin.colors.accent
                selectedTextColor: Skin.colors.accentInk
                background: FieldSurface {
                    focused: input.activeFocus
                    invalid: prompt.note.length > prompt.limit
                }
            }
        }
        Caption {
            visible: !!text
            Layout.fillWidth: true
            color: Skin.colors.warn
            wrapMode: Text.Wrap
            text: !prompt.safe ? prompt.labels.pipeExpired
                : prompt.note.length > prompt.limit ? prompt.labels.pipeLong : ""
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.lg
            DeskButton {
                objectName: "pipeline-cancel"
                text: prompt.labels.cancel
                onClicked: prompt.close()
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "pipeline-confirm"
                Layout.minimumWidth: 0
                Layout.maximumWidth: prompt.availableWidth * 0.63
                primary: !!prompt.kind && !prompt.closing
                primaryColor: prompt.kind === "stop" ? Skin.colors.warn : Skin.colors.accent
                ink: prompt.closing ? Skin.colors.warn : Skin.colors.accentInk
                hoverColor: prompt.closing ? Qt.alpha(Skin.colors.warn, 0.12) : Skin.colors.hover
                labelWeight: prompt.closing ? Skin.text.strong : Skin.text.regular
                text: prompt.verbs[prompt.kind] || ""
                enabled: prompt.valid
                onClicked: prompt.submit()
            }
        }
    }
}
