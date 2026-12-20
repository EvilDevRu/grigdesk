pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

ColumnLayout {
    id: pane
    required property Computers machines
    required property var labels
    readonly property int target: machines.target
    readonly property string address: machines.computer(target)?.address || ""
    readonly property bool access: ["access", "revoked", "unpaired", "identityMismatch", "identityMissing",
        "incompatible", "profilesUnavailable", "keyringUnavailable"].includes(machines.problem)
    property bool details: false
    spacing: Skin.space.lg
    onVisibleChanged: details = false

    Glyph {
        name: "alert"
        size: Skin.sizes.machineIcon
        ink: Skin.colors.pending
    }
    Caption {
        Layout.fillWidth: true
        text: pane.access ? pane.labels.accessError
            : pane.target === 1 ? pane.labels.launchError : pane.labels.connectionError
        font.pixelSize: Skin.text.pageTitle
        font.weight: Skin.text.bold
        wrapMode: Text.Wrap
    }
    Caption {
        objectName: "startupProblem"
        Layout.fillWidth: true
        text: pane.machines.explanation(pane.machines.problem, pane.target, pane.labels)
        color: Skin.colors.soft
        font.pixelSize: Skin.text.label
        wrapMode: Text.Wrap
        lineHeight: Skin.text.reading
    }
    Flow {
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.md
        spacing: Skin.space.md
        enabled: !pane.machines.busy

        DeskButton {
            objectName: "retryConnection"
            visible: pane.machines.problem !== "revoked"
            primary: true
            font.pixelSize: Skin.text.label
            labelWeight: Skin.text.strong
            symbol: "refresh"
            text: pane.labels.retry
            height: Skin.sizes.menuItem
            onClicked: pane.target ? pane.machines.choose(pane.target) : pane.machines.start()
        }
        Repeater {
            model: pane.machines.computers.filter(row => row.id !== pane.target)
            DeskButton {
                required property var modelData
                objectName: "alternative-" + modelData.id
                symbol: "server"
                text: pane.machines.title(modelData.id, pane.labels)
                height: Skin.sizes.menuItem
                width: Math.min(implicitWidth, parent.width)
                onClicked: pane.machines.choose(modelData.id)
            }
        }
        DeskButton {
            objectName: "otherComputer"
            visible: !!pane.target
            primary: pane.machines.problem === "revoked"
            flatStyle: !primary && pane.machines.computers.length > 1
            text: pane.labels.otherComputer
            height: Skin.sizes.menuItem
            onClicked: pane.machines.add()
        }
    }
    DeskButton {
        objectName: "showStartupDetails"
        visible: !!pane.address
        flatStyle: true
        dropdown: true
        text: pane.labels.detailsToggle
        onClicked: pane.details = !pane.details
    }
    Caption {
        Layout.fillWidth: true
        visible: pane.details
        text: pane.address
        color: Skin.colors.muted
        wrapMode: Text.WrapAnywhere
    }
}
