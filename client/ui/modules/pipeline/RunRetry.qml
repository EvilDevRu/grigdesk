pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

// На воротах подвал занят ручной приёмкой. Показываем повтор возле
// документа, а в диалоге сбоя основная кнопка уже есть внизу.
Column {
    id: notice
    required property var pane
    readonly property bool gate: pane.feed.gate
    width: parent.width
    spacing: Skin.space.md
    visible: pane.reviewDelayed && (gate || pane.rebind)

    RunText {
        compact: true
        text: notice.pane.fmt.retryNotice(notice.pane.retry)
    }
    Flow {
        width: parent.width
        visible: notice.pane.retryAuto
        spacing: Skin.space.sm

        DeskButton {
            objectName: "pipeline-action-rebind"
            visible: notice.pane.rebind
            enabled: notice.pane.retryAuto
            text: notice.pane.labels.pipeRebind
            flatStyle: true
            ink: Skin.colors.accent
            onClicked: notice.pane.panel.ask("rebind")
        }
        DeskButton {
            objectName: "pipeline-gate-retry"
            visible: notice.gate
            enabled: notice.pane.retryAuto
            text: notice.pane.labels.pipeAutoRetryNow
            flatStyle: true
            ink: Skin.colors.accent
            onClicked: notice.pane.panel.ask("retryAuto")
        }
    }
}
