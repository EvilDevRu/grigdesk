pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

ColumnLayout {
    id: pane

    required property DeviceInvitation flow
    required property var labels
    required property string machine
    required property string address
    required property bool remote
    required property bool relayOnly
    required property bool relayAvailable
    required property real availableWidth
    required property real heightLimit

    readonly property var code: flow.code
    readonly property bool formVisible: !!flow.listener && !code.available
    readonly property bool expired: flow.error === "inviteExpired"
    readonly property bool noRoute: flow.error === "inviteUnavailable" || flow.error === "inviteDirectOff"
    readonly property bool summary: flow.connected || (!!flow.error && !formVisible)
    readonly property string problem: labels[flow.error] || labels.invalid
    readonly property string title: flow.connected ? (flow.viaRelay ? labels.relayConnected
        : labels.inviteConnected)
        : noRoute && relayAvailable ? labels.relayTitle
        : expired ? labels.inviteExpiredTitle : noRoute ? labels.inviteNoRoute : labels.inviteFailure

    signal done()
    signal devicesRequested()
    signal relayRequested()

    spacing: Skin.space.lg

    RowLayout {
        Layout.alignment: Qt.AlignHCenter
        Layout.topMargin: Skin.space.xs
        Layout.bottomMargin: Skin.space.xs
        spacing: Skin.space.md

        Glyph {
            name: pane.remote ? "rack" : "server"
            ink: Skin.colors.ok
            size: Skin.sizes.iconButton
        }
        Caption {
            objectName: "inviteServer"
            Layout.minimumWidth: 0
            Layout.maximumWidth: Math.max(0, pane.availableWidth - Skin.sizes.button)
            text: pane.machine + (pane.remote && pane.flow.phone && pane.address !== pane.machine
                ? "  ·  " + pane.address : "")
            font.weight: Skin.text.strong
            color: Skin.colors.ok
            elide: Text.ElideNone
            wrapMode: Text.Wrap
        }
    }

    StateMessage {
        objectName: "inviteLoading"
        Layout.fillWidth: true
        visible: pane.flow.busy && !pane.formVisible
        labels: pane.labels
        busy: true
    }

    ColumnLayout {
        Layout.fillWidth: true
        visible: !!pane.flow.choice
        spacing: Skin.space.md

        Caption {
            Layout.fillWidth: true
            color: Skin.colors.soft
            wrapMode: Text.Wrap
            text: pane.flow.choice === "network" ? pane.labels.inviteChooseNetwork
                : pane.labels.inviteChooseRelay
        }
        Repeater {
            model: pane.flow.options
            DeskButton {
                required property var modelData
                required property int index

                objectName: "inviteChoice-" + index
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredHeight: Skin.sizes.menuItem
                symbol: pane.flow.choice === "network" ? "network" : "rack"
                text: modelData.label
                alignLeft: true
                enabled: !pane.flow.busy
                onClicked: pane.flow.issuePhone(modelData.id)
            }
        }
    }

    ComputerInviteForm {
        id: form
        Layout.fillWidth: true
        visible: pane.formVisible
        enabled: !pane.flow.busy
        prefix: "menu"
        labels: pane.labels
        issued: pane.code.available

        Connections {
            target: pane.flow
            function onListenerChanged() {
                // Адрес VPS годится только для протокола ретранслятора.
                // Для прямой строки подставляем адрес самой машины.
                const direct = pane.flow.listener && pane.remote && !pane.relayOnly
                form.start(pane.flow.listener, direct ? pane.address : "")
                if (pane.flow.listener) {
                    form.focusName()
                }
            }
        }
    }

    Caption {
        Layout.fillWidth: true
        visible: pane.formVisible
        text: pane.labels.inviteComputerHint
        color: Skin.colors.soft
        wrapMode: Text.Wrap
    }
    Caption {
        Layout.fillWidth: true
        visible: pane.formVisible
        text: pane.labels.prefDeviceAccess
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        wrapMode: Text.Wrap
    }

    Caption {
        objectName: "inviteRelay"
        Layout.fillWidth: true
        visible: !!pane.code.value?.includedRelayId
        text: pane.labels.relayVerified
        color: Skin.colors.ok
        horizontalAlignment: Text.AlignHCenter
        wrapMode: Text.Wrap
    }

    // У исходного PNG один пиксель на модуль. На экране оставляем целое
    // число физических пикселей на модуль, иначе сканер теряет границы.
    Image {
        readonly property real density: Skin.zoom * Screen.devicePixelRatio
        readonly property real limit: Math.min(pane.availableWidth, pane.heightLimit)
        readonly property int cells: Math.max(1, sourceSize.width)
        readonly property int step: Math.floor(limit * density / cells)
        readonly property real side: step > 0 ? cells * step / density : limit

        objectName: "inviteQr"
        Layout.alignment: Qt.AlignHCenter
        Layout.preferredWidth: side
        Layout.preferredHeight: side
        visible: !!source.toString()
        source: pane.code.value?.image || ""
        smooth: false
        cache: false
        Accessible.name: pane.labels.inviteQr
    }

    RowLayout {
        Layout.alignment: Qt.AlignHCenter
        visible: pane.code.available
        spacing: Skin.space.sm
        Glyph {
            name: "clock"
            size: Skin.sizes.iconSmall
            ink: Skin.colors.muted
        }
        Caption {
            objectName: "inviteRemaining"
            text: pane.labels.prefPairExpires.replace("{time}", pane.code.remaining)
            color: Skin.colors.soft
            font.features: ({ "tnum": 1 })
        }
    }
    Caption {
        Layout.fillWidth: true
        visible: pane.code.available
        text: pane.code.value?.includedRelayId ? pane.labels.relayScan
            : pane.flow.phone ? pane.labels.inviteScan : pane.labels.prefPairSecret
        horizontalAlignment: Text.AlignHCenter
        wrapMode: Text.Wrap
        color: Skin.colors.soft
        lineHeight: Skin.text.reading
    }
    DeskButton {
        objectName: "inviteCopy"
        Layout.alignment: Qt.AlignHCenter
        Layout.maximumWidth: pane.availableWidth
        visible: pane.code.available
        symbol: pane.code.copied ? "check" : "copy"
        text: pane.code.copied ? pane.labels.copied : pane.labels.inviteCopy
        ink: pane.code.copied ? Skin.colors.ok : Skin.colors.accent
        onClicked: pane.code.copy()
    }
    Separator {
        Layout.fillWidth: true
        visible: pane.flow.phone && pane.code.available
    }
    RowLayout {
        Layout.alignment: Qt.AlignHCenter
        visible: pane.flow.phone && pane.code.available
        spacing: Skin.space.md
        Dot {
            color: Skin.colors.pending
        }
        Caption {
            objectName: "inviteWaiting"
            Layout.maximumWidth: Math.max(0, pane.availableWidth - Skin.space.section)
            text: pane.flow.progressError ? pane.labels.inviteNoStatus
                : pane.flow.viaRelay ? pane.labels.relayWaiting : pane.labels.inviteWaiting
            color: Skin.colors.soft
            font.pixelSize: Skin.text.caption
            wrapMode: Text.Wrap
        }
    }

    Glyph {
        visible: pane.summary
        Layout.alignment: Qt.AlignHCenter
        Layout.topMargin: Skin.space.lg
        name: pane.flow.connected ? "finished" : pane.expired ? "clock" : pane.noRoute ? "network" : "alert"
        size: Skin.sizes.button
        ink: pane.flow.connected ? Skin.colors.ok : Skin.colors.warn
    }
    Caption {
        objectName: "inviteResult"
        Layout.fillWidth: true
        visible: pane.summary
        text: pane.title
        font.pixelSize: Skin.text.title
        font.weight: Skin.text.strong
        horizontalAlignment: Text.AlignHCenter
        wrapMode: Text.Wrap
    }
    Caption {
        objectName: "inviteMessage"
        Layout.fillWidth: true
        visible: pane.summary || !!pane.flow.error
        text: pane.flow.connected ? pane.labels.inviteConfirmed : pane.problem
        color: pane.summary ? Skin.colors.soft : Skin.colors.warn
        horizontalAlignment: pane.summary ? Text.AlignHCenter : Text.AlignLeft
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }
    DeskButton {
        objectName: "inviteCreate"
        Layout.fillWidth: true
        visible: pane.formVisible
        enabled: form.ready && !pane.flow.busy
        primary: true
        symbol: "key"
        text: pane.flow.busy ? pane.labels.prefBusy : pane.labels.prefPairRequest
        onClicked: pane.flow.issueComputer(form.input)
    }
    DeskButton {
        objectName: "inviteRelaySetup"
        Layout.fillWidth: true
        visible: pane.noRoute
        primary: true
        symbol: "browser"
        text: pane.relayAvailable ? pane.labels.relayUse : pane.labels.relayTitle
        onClicked: pane.relayRequested()
    }
    DeskButton {
        objectName: "inviteRetry"
        Layout.fillWidth: true
        visible: !!pane.flow.error && !pane.formVisible
        primary: !pane.noRoute
        symbol: "refresh"
        text: pane.expired ? pane.labels.inviteRenew : pane.labels.retry
        onClicked: pane.flow.start(pane.flow.mode, pane.flow.preferredRelay)
    }
    DeskButton {
        objectName: "inviteDone"
        Layout.fillWidth: true
        visible: pane.flow.connected
        primary: true
        text: pane.labels.prefDone
        onClicked: pane.done()
    }
    DeskButton {
        objectName: "inviteDevices"
        Layout.alignment: Qt.AlignHCenter
        visible: pane.flow.connected || (!pane.flow.phone && pane.code.available)
        flatStyle: true
        text: pane.labels.prefDevices
        ink: Skin.colors.accent
        symbol: "external"
        onClicked: pane.devicesRequested()
    }
}
