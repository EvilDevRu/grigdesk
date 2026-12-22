pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

Column {
    id: fields

    required property var questions
    required property var labels
    property var answers: []
    spacing: Skin.space.md

    // Номер соответствует показанному вопросу даже при пропуске
    // предыдущего поля. Порядок задан снимком, с которым открыто окно.
    function combine(free) {
        const filled = []
        for (let i = 0; i < questions.length; i++) {
            const answer = answers[i]?.trim()
            if (answer) {
                filled.push((i + 1) + ". " + questions[i].summary + "\n   " + labels.pipeRewindAnswer
                    + ": " + answer)
            }
        }

        const tail = free.trim()
        if (!filled.length) {
            return tail
        }
        const block = labels.pipeRewindAnswers + "\n\n" + filled.join("\n\n")
        return tail ? block + "\n\n" + tail : block
    }

    onQuestionsChanged: answers = []

    Repeater {
        model: fields.questions
        Column {
            id: row
            required property int index
            required property var modelData
            width: fields.width
            spacing: Skin.space.sm

            RunText {
                id: question
                compact: true
                text: (row.index + 1) + ". " + row.modelData.summary
            }
            TextArea {
                objectName: "pipeline-answer-" + row.index
                width: parent.width
                Accessible.name: question.text
                placeholderText: fields.labels.pipeAnswerText
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.Wrap
                selectByMouse: true
                padding: Skin.space.md
                color: Skin.colors.ink
                placeholderTextColor: Skin.colors.muted
                selectionColor: Skin.colors.accent
                selectedTextColor: Skin.colors.accentInk
                background: FieldSurface {
                    focused: parent.activeFocus
                }
                onTextChanged: {
                    const values = fields.answers.slice()
                    values[row.index] = text
                    fields.answers = values
                }
            }
        }
    }
}
