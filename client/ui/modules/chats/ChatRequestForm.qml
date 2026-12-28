pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: form

    required property var request
    required property var labels
    required property ChatRequests requests
    property string prefix: ""
    required property ChatImageViewer imageViewer

    // Уведомление может открыться поверх другого чата. Источник картинки
    // определяет сама анкета, независимо от выбранной строки в списке.
    readonly property var imageDesk: ({
        chatId: request.chatKey || "",
        labels: form.labels,
        readers: {history: requests.reader},
        imageViewer: form.imageViewer
    })

    readonly property bool structured: !!request.structured
    readonly property var questions: request.questions || []
    readonly property var actions: request.actions || []
    readonly property var draft: requests.drafts.get(request.key) || []
    readonly property var answers: draft.map(field => field?.answer)
    readonly property bool ready: questions.length > 0 && questions.every((question, index) =>
        answers[index] !== null && (answers[index] !== undefined || (structured && !question.required)))

    signal submit(var reply)
    signal reveal(Item control)

    component Option: ChatRequestOption {
        onActiveFocusChanged: {
            if (activeFocus) {
                form.reveal(this)
            }
        }
    }

    spacing: Skin.space.lg

    // У обычной анкеты ответ один на каждую строку. У типизированной
    // незаполненные необязательные поля остаются за пределами запроса.
    function send() {
        if (!ready) {
            return
        }

        const filled = answers.filter(item => item !== undefined)
        submit(structured ? {action: "accept", answers: filled} : {answers: filled})
    }

    Repeater {
        model: form.questions
        delegate: ColumnLayout {
            id: field
            required property int index
            required property var modelData

            readonly property var pictures: modelData.pictures || []
            readonly property string title: pictures.length ? modelData.caption || ""
                : modelData.question || modelData.header || modelData.key || ""
            readonly property string type: modelData.inputType || ""
            readonly property bool many: type === "multi-choice" || !!modelData.multiSelect
            readonly property bool numeric: type === "integer" || type === "number"
            readonly property bool writable: form.structured
                ? numeric || type === "text" || type === "choice-or-text"
                : !!form.request.acceptsText && modelData.allowFreeText !== false
            readonly property var options: type === "boolean"
                ? [{value: true, label: form.labels.requestYes}, {value: false, label: form.labels.requestNo}]
                : modelData.options || []
            readonly property var saved: form.draft[index]
            readonly property var picked: saved?.picked || []
            readonly property string savedText: saved?.text || ""
            readonly property bool custom: writable && (!options.length || !!saved?.custom)

            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs

            /**
             * Выбор и свой текст взаимоисключающие. Для обычного вопроса в ответе
             * нужны подписи, для структурированного — исходные значения вариантов.
             */
            function choose(value) {
                const next = picked.includes(value) ? picked.filter(entry => entry !== value)
                    : many ? picked.concat([value]) : [value]

                update(next, false, savedText)
            }

            /**
             * Пустое поле отличается от нуля и отрицательного ответа. Проверку
             * диапазонов и формата выполняет сервер по исходной схеме вопроса.
             */
            function answer(selection, text) {
                if (!text && !selection.length) {
                    return undefined
                }
                if (!form.structured) {
                    return {
                        header: modelData.header || "",
                        question: modelData.question || "",
                        selected: selection,
                        text
                    }
                }

                const value = numeric ? Number(text) : many ? selection : selection[0] ?? text

                if (numeric && (!Number.isFinite(value)
                        || (type === "integer" && !Number.isInteger(value)))) {
                    return null
                }
                return {
                    key: modelData.key,
                    value
                }
            }

            /**
             * Сохраняем свой текст при возврате к готовому варианту. В запрос
             * попадает только активный ответ, включая случай пустого поля.
             */
            function update(selection, customMode, text) {
                form.requests.edit(form.request, index, {
                    picked: selection,
                    custom: customMode,
                    text,
                    answer: answer(selection, customMode ? text.trim() : "")
                })
            }

            Separator {
                visible: field.index > 0
                Layout.fillWidth: true
                Layout.bottomMargin: Skin.space.md
            }
            RowLayout {
                Layout.fillWidth: true
                Layout.bottomMargin: Skin.space.xs
                spacing: Skin.space.md

                Rectangle {
                    visible: form.questions.length > 1
                    Layout.alignment: Qt.AlignTop
                    implicitWidth: Math.max(implicitHeight, number.implicitWidth + Skin.space.md)
                    implicitHeight: Skin.sizes.noticeLine
                    radius: height / 2
                    color: Skin.colors.active

                    Caption {
                        id: number
                        objectName: form.prefix + "requestNumber-" + field.index
                        anchors.centerIn: parent
                        text: String(field.index + 1)
                        font.pixelSize: Skin.text.caption
                        font.weight: Skin.text.strong
                        color: Skin.colors.accent
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    objectName: form.prefix + "requestTitle-" + field.index
                    text: field.title + (form.structured && field.modelData.required ? " *" : "")
                }
            }
            Caption {
                visible: !!text
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                color: Skin.colors.soft
                text: field.modelData.hint || ""
            }
            Repeater {
                model: field.pictures
                delegate: MessageImage {
                    required property var modelData

                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    desk: form.imageDesk
                    part: modelData
                }
            }
            Repeater {
                model: field.options
                delegate: Option {
                    required property int index
                    required property var modelData
                    readonly property var value: form.structured
                        ? modelData.value ?? modelData.label : modelData.label

                    objectName: form.prefix + "requestOption-" + field.index + "-" + index
                    multiple: field.many
                    selected: field.picked.includes(value)
                    text: modelData.label
                    explanation: modelData.description || ""
                    onClicked: field.choose(value)
                }
            }
            Option {
                objectName: form.prefix + "requestOther-" + field.index
                visible: field.writable && field.options.length > 0
                selected: field.custom
                text: form.labels.requestOther
                onClicked: {
                    field.update([], true, field.savedText)
                    own.focusEditor()
                }
            }
            MultilineInput {
                id: own

                readonly property int limit: field.numeric ? Skin.sizes.field + Skin.space.sm
                    : Skin.sizes.field * 2 + Skin.space.lg

                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredHeight: Math.max(Skin.sizes.field, Math.min(implicitContentHeight, limit))
                visible: field.custom
                fieldName: form.prefix + "requestText-" + field.index
                label: form.labels.requestAnswer
                text: field.savedText
                onActiveFocusChanged: {
                    if (activeFocus) {
                        form.reveal(own)
                    }
                }
                onTextChanged: {
                    if (field.custom && text !== field.savedText) {
                        field.update([], true, text)
                    }
                }
            }
        }
    }
}
