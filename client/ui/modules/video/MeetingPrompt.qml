pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: sheet
    required property var session
    readonly property var labels: session.labels
    readonly property var destination: session.target
    property string purpose: ""
    property var records: []
    readonly property bool sending: purpose === "send" || purpose === "all"
    onClosed: records = []

    targetHeight: sending ? Math.min(Skin.sizes.meetingWidth, body.implicitHeight + padding * 2)
        : Math.max(Skin.sizes.taskColumn, body.implicitHeight + padding * 2)

    // Черновики фиксируем перед показом подтверждения. Проверяем каждую
    // строку, чтобы при общей постановке не потерять неготовую задачу.
    function ask(action) {
        if (destination.writing || visible) {
            return
        }
        purpose = action
        records = []
        if (sending) {
            const items = action === "all" ? session.remaining : [session.draft]
            const batch = items.map(item => destination.snapshot(item))
            if (!batch.length || batch.includes(null) || session.evidence.cutting) {
                return
            }
            records = batch
        }
        open()
    }

    // Квитанции и задачи с неясным результатом не редактируем. Меняем
    // только назначения, сохраняя собственный текст и вложения каждой строки.
    function applyAssignments() {
        const source = session.draft
        for (const item of session.remaining) {
            if (!item.locked && item !== source) {
                item.group = source.group
                item.creator = source.creator
                item.responsible = source.responsible
                item.priority = source.priority
            }
        }
    }

    // Снимок нужен только до подтверждения. Закрытие окна освобождает
    // ссылки на черновики также при отказе от действия через Escape.
    function accept() {
        const batch = records
        close()
        if (sending) {
            destination.submit(batch)
        } else if (purpose === "reset") {
            session.reset()
            session.enter()
        } else if (purpose === "remove") {
            session.remove()
        } else if (purpose === "assign") {
            applyAssignments()
        }
    }

    // В заголовке показываем число зафиксированных задач. Оно может
    // отличаться от общего количества черновиков после частичной отправки.
    function headline() {
        switch (purpose) {
        case "reset":
            return labels.videoDiscard
        case "remove":
            return labels.videoDelete
        case "assign":
            return labels.videoApplyAll
        default:
            return labels.videoSend + " (" + records.length + ")"
        }
    }

    // Предупреждение зависит от действия и состояния встречи. Для
    // демонстрации явно отмечаем, что изменения останутся внутри клиента.
    function message() {
        switch (purpose) {
        case "reset":
            return labels.videoDiscardInfo + (session.working ? " " + labels.videoStillRunning : "")
        case "remove":
            return session.draft?.title || labels.videoNewDraft
        case "assign":
            return labels.videoApplyInfo
        default:
            return session.demo ? labels.boardDemoHint : labels.boardWriteHint
        }
    }

    // Действие подписываем тем же глаголом, что вызвал подтверждение.
    // Для группы ещё раз указываем, сколько запросов уйдёт в трекер.
    function caption() {
        switch (purpose) {
        case "reset":
            return labels.videoNew
        case "remove":
            return labels.videoRemove
        case "assign":
            return labels.apply
        case "all":
            return labels.videoAll + " (" + records.length + ")"
        default:
            return labels.videoCreate
        }
    }

    // Карточка показывает точное назначение, а также выбранные имена
    // вложений в понятной человеку форме, без серверных путей.
    function summary(record) {
        const query = record.query
        const options = query.meeting
        const files = []
        if (options.frame) {
            files.push(labels.videoFrame + " " + session.clock.time(record.draft.frame.at))
        }
        if (options.clip) {
            const clip = record.draft.clip
            const range = session.clock.time(clip.from) + " – " + session.clock.time(clip.to)
            files.push(labels.videoClip + " " + range)
        }
        const priority = destination.labelFor(destination.priorities, String(options.priority))
        const project = destination.labelFor(destination.projects, query.group)
        const rows = [record.boardName + "  ·  " + project + "  ·  " + priority]
        if (destination.roles.includes("responsible")) {
            const to = destination.labelFor(destination.people, options.responsible)
            rows.push(labels.videoResponsible + " — " + to)
        }
        if (destination.roles.includes("creator")) {
            const by = destination.labelFor(destination.creators, options.creator)
            rows.push(labels.videoCreator + " — " + by)
        }
        rows.push(files.join("  ·  ") || labels.videoNoAttachments)
        return rows.join("\n")
    }

    ColumnLayout {
        id: body
        anchors.fill: parent
        spacing: Skin.space.xl

        Caption {
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: sheet.headline()
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.bold
        }
        Caption {
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: sheet.message()
            color: Skin.colors.soft
            lineHeight: Skin.text.reading
        }
        ListView {
            id: list
            visible: sheet.sending
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.preferredHeight: Math.min(Skin.sizes.taskDetail, contentHeight)
            clip: true
            model: sheet.records
            spacing: Skin.space.lg
            ScrollBar.vertical: ScrollBar {}
            delegate: ColumnLayout {
                id: entry
                required property var modelData
                width: list.width - Skin.space.md
                spacing: Skin.space.md
                Separator { Layout.fillWidth: true }
                Caption {
                    Layout.fillWidth: true
                    wrapMode: Text.Wrap
                    text: entry.modelData.query.title
                    font.weight: Skin.text.strong
                    font.pixelSize: Skin.text.label
                }
                Caption {
                    Layout.fillWidth: true
                    wrapMode: Text.Wrap
                    lineHeight: Skin.text.reading
                    text: sheet.summary(entry.modelData)
                    color: Skin.colors.soft
                }
            }
        }
        Item {
            Layout.fillHeight: true
            visible: !sheet.sending
        }
        RowLayout {
            Layout.fillWidth: true
            DeskButton {
                objectName: "videoCancel"
                flatStyle: true
                text: sheet.labels.cancel
                onClicked: sheet.close()
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "videoConfirm"
                primary: true
                text: sheet.caption()
                labelWeight: Skin.text.strong
                onClicked: sheet.accept()
            }
        }
    }
}
