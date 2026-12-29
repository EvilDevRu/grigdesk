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
    property bool compact: false
    readonly property bool ssh: entry.kind === "ssh" && fullDetails
    readonly property bool permission: entry.kind === "permission" || ssh
    readonly property var commands: entry.actions || []

    visible: permission || entry.kind === "confirmation"
    enabled: decision.requests.canAnswer
    spacing: Skin.space.sm

    DeskButton {
        objectName: decision.prefix + "deny-" + decision.entry.pid
        visible: decision.permission
            || decision.commands.includes("decline") || decision.commands.includes("cancel")
        symbol: decision.ssh && !decision.compact ? "close" : ""
        text: decision.labels.requestDeny
        ink: Skin.colors.warn
        onClicked: decision.requests.decide(decision.entry, false)
    }
    DeskButton {
        objectName: decision.prefix + "allow-" + decision.entry.pid
        visible: decision.permission || decision.commands.includes("accept")
        symbol: decision.ssh && !decision.compact ? "check" : ""
        text: decision.ssh && !decision.compact ? decision.labels.requestAllowOnce
            : decision.labels.requestAllow
        description: decision.ssh ? decision.labels.requestAllowOnce : text
        primary: true
        onClicked: decision.requests.decide(decision.entry, true)
    }
}
