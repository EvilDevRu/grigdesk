pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: decision
    required property ChatRequests requests
    required property var labels
    required property var entry
    property string prefix: ""
    // В тосте и списке команда может обрезаться. Для SSH решение доступно
    // только рядом с полным текстом и адресом подключения.
    property bool fullDetails: false
    readonly property bool permission: entry.kind === "permission" || (entry.kind === "ssh" && fullDetails)
    readonly property var commands: entry.actions || []

    visible: permission || entry.kind === "confirmation"
    enabled: decision.requests.canAnswer
    spacing: Skin.space.sm

    DeskButton {
        objectName: decision.prefix + "deny-" + decision.entry.pid
        visible: decision.permission
            || decision.commands.includes("decline") || decision.commands.includes("cancel")
        text: decision.labels.requestDeny
        ink: Skin.colors.warn
        onClicked: decision.requests.decide(decision.entry, false)
    }
    DeskButton {
        objectName: decision.prefix + "allow-" + decision.entry.pid
        visible: decision.permission || decision.commands.includes("accept")
        text: decision.labels.requestAllow
        primary: true
        onClicked: decision.requests.decide(decision.entry, true)
    }
}
