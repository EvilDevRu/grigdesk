pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

// Считаем заполненные вопросы, включая необязательные. Для отправки
// достаточно ответить на обязательные и исправить неверные значения.
ColumnLayout {
    id: bar

    required property ChatRequestForm form

    readonly property int total: form.questions.length
    readonly property int filled: form.answers.filter(answer => !!answer).length

    enabled: form.enabled
    spacing: Skin.space.md

    Rectangle {
        Layout.fillWidth: true
        implicitHeight: bar.total > 1 ? Skin.space.micro : Skin.sizes.border
        color: Skin.colors.line
        Rectangle {
            visible: bar.total > 1
            width: parent.width * bar.filled / Math.max(1, bar.total)
            height: parent.height
            color: Skin.colors.accent
        }
    }
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm

        Caption {
            objectName: bar.form.prefix + "requestProgress"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: bar.total > 1 ? bar.form.labels.requestProgress
                .replace("{current}", bar.filled).replace("{total}", bar.total) : ""
            font.pixelSize: Skin.text.caption
            color: bar.filled === bar.total ? Skin.colors.accent : Skin.colors.soft
            wrapMode: Text.WordWrap
            elide: Text.ElideNone
        }
        DeskButton {
            objectName: bar.form.prefix + "requestCancel"
            flatStyle: true
            visible: bar.form.structured && (bar.form.actions.includes("cancel")
                || bar.form.actions.includes("decline"))
            text: bar.form.labels.cancel
            onClicked: bar.form.submit({action: bar.form.actions.includes("cancel") ? "cancel" : "decline"})
        }
        DeskButton {
            objectName: bar.form.prefix + "requestSubmit"
            leftPadding: Skin.space.md
            primary: true
            text: bar.form.labels.send
            enabled: bar.form.ready && (!bar.form.structured || bar.form.actions.includes("accept"))
            onClicked: bar.form.send()
        }
    }
}
