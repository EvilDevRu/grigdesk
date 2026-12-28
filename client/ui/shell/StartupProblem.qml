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
    property bool mobile: false
    property real buttonGap: Skin.space.md
    readonly property int target: machines.target
    readonly property string address: machines.computer(target)?.address || ""
    readonly property string offlineName: mobile && target < 0 && machines.problem === "offline"
        ? machines.computer(target)?.name || "" : ""
    readonly property bool access: ["access", "revoked", "unpaired", "identityMismatch", "identityMissing",
        "incompatible", "profilesUnavailable", "keyringUnavailable"].includes(machines.problem)
    property bool details: false
    spacing: Skin.space.lg
    onVisibleChanged: details = false

    Glyph {
        visible: !pane.mobile
        name: "alert"
        size: Skin.sizes.machineIcon
        ink: Skin.colors.pending
    }
    Caption {
        Layout.fillWidth: true
        text: pane.offlineName ? pane.labels.mobileOffline.replace("{name}", () => pane.offlineName)
            : pane.access ? pane.labels.accessError
            : pane.target === 1 ? pane.labels.launchError : pane.labels.connectionError
        font.pixelSize: pane.mobile ? Skin.text.startupTitle(pane.width) : Skin.text.pageTitle
        font.weight: Skin.text.bold
        horizontalAlignment: pane.mobile ? Text.AlignHCenter : Text.AlignLeft
        elide: Text.ElideNone
        wrapMode: Text.Wrap
    }
    Caption {
        objectName: "startupProblem"
        Layout.fillWidth: true
        text: pane.offlineName ? pane.labels.mobileOfflineHint
            : pane.machines.explanation(pane.machines.problem, pane.target, pane.labels)
        color: Skin.colors.soft
        font.pixelSize: pane.mobile ? Skin.text.brand : Skin.text.label
        horizontalAlignment: pane.mobile ? Text.AlignHCenter : Text.AlignLeft
        elide: Text.ElideNone
        wrapMode: Text.Wrap
        lineHeight: Skin.text.reading
    }
    Flow {
        Layout.fillWidth: true
        Layout.topMargin: pane.buttonGap
        spacing: pane.mobile ? Skin.space.lg : Skin.space.md
        enabled: !pane.machines.busy

        StartupButton {
            mobile: pane.mobile
            objectName: "retryConnection"
            visible: pane.machines.problem !== "revoked"
            primary: true
            symbol: "refresh"
            text: pane.labels.retry
            onClicked: pane.target ? pane.machines.choose(pane.target) : pane.machines.start()
        }
        Repeater {
            model: pane.machines.computers.filter(row => row.id !== pane.target)
            StartupButton {
                required property var modelData

                mobile: pane.mobile
                labelWeight: pane.mobile ? Skin.text.strong : Skin.text.regular
                objectName: "alternative-" + modelData.id
                symbol: "server"
                text: pane.machines.title(modelData.id, pane.labels)
                onClicked: pane.machines.choose(modelData.id)
            }
        }
        StartupButton {
            mobile: pane.mobile
            labelWeight: pane.mobile ? Skin.text.strong : Skin.text.regular
            objectName: "otherComputer"
            visible: !!pane.target
            primary: pane.machines.problem === "revoked"
            flatStyle: !pane.mobile && !primary && pane.machines.computers.length > 1
            symbol: pane.mobile ? "server" : ""
            text: pane.labels.otherComputer
            onClicked: pane.machines.add()
        }
    }
    RemoveComputer {
        id: removal
        machines: pane.machines
        labels: pane.labels
    }
    GridLayout {
        Layout.fillWidth: true
        columns: pane.mobile ? 1 : 2
        visible: !!pane.machines.computer(pane.target)
        enabled: pane.machines.canChange
        columnSpacing: Skin.space.md
        rowSpacing: Skin.space.xs

        DeskButton {
            objectName: "stopRecovery"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredHeight: pane.mobile ? Skin.sizes.menuItem : implicitHeight
            flatStyle: true
            symbol: "disconnect"
            text: pane.labels.disconnectComputer
            onClicked: pane.machines.disconnectComputer()
        }
        DeskButton {
            objectName: "removeUnavailable"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredHeight: pane.mobile ? Skin.sizes.menuItem : implicitHeight
            flatStyle: true
            symbol: "trash"
            text: pane.labels.removeComputer
            onClicked: removal.ask(pane.target)
        }
    }
    DeskButton {
        objectName: "showStartupDetails"
        Layout.alignment: pane.mobile ? Qt.AlignHCenter : Qt.AlignLeft
        Layout.preferredHeight: pane.mobile ? Skin.sizes.menuItem : implicitHeight
        visible: !!pane.address
        flatStyle: true
        dropdown: true
        dropdownOpen: pane.details
        text: pane.labels.detailsToggle
        onClicked: pane.details = !pane.details
    }
    Caption {
        Layout.fillWidth: true
        visible: pane.details
        text: pane.address
        color: Skin.colors.muted
        horizontalAlignment: pane.mobile ? Text.AlignHCenter : Text.AlignLeft
        elide: Text.ElideNone
        wrapMode: Text.WrapAnywhere
    }
}
