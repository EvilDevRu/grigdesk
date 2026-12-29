pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

ColumnLayout {
    id: pane
    objectName: "relayPane"

    required property RelaySetup flow
    required property var labels
    required property string language
    required property string machine

    readonly property var job: flow.job
    readonly property string phase: flow.phase
    readonly property bool reviewing: phase === "awaiting_confirmation"
    readonly property bool checkingKey: phase === "awaiting_host_key"
    readonly property bool portBusy: job?.error?.code === "relay_port_busy"
    readonly property bool network: phase === "waiting_vpn" || phase === "awaiting_dns"
    readonly property bool checkingLink: phase === "ready" && flow.busy
    readonly property bool retryRead: !!flow.error && !["relayBadAddress", "relayBadCredentials",
        "relayKeyFile", "relayBadName"].includes(flow.error)

    spacing: Skin.space.md

    // Объясняем только известные коды. Произвольный вывод SSH
    // не становится текстом ошибки или ключом переводимого сообщения.
    function reason(code, fallback = labels.relayFailure) {
        const messages = {
            waiting_vpn: labels.relayRestoreVpn,
            vpn_route_command: labels.relayRouteCommand,
            vpn_route_timeout: labels.relayRouteTimeout,
            vpn_route_format: labels.relayRouteFormat,
            vpn_route_device: labels.relayRouteDevice,
            vpn_iface_mismatch: labels.relayRouteMismatch,
            vpn_not_tun: labels.relayRouteNotTun,
            vpn_iface_read: labels.relayRouteRead,
            vpn_iface_down: labels.relayRouteDown,
            relay_port_busy: labels.relayPortHint,
            ssh_auth_failed: labels.relayAuthFailed,
            ssh_probe_failed: labels.relayProbeFailed,
            ssh_timeout: labels.relayTimeout,
            unsupported_platform: labels.relayPlatform,
            preflight_failed: labels.relayPreflightFailed,
            relay_artifact_incompatible: labels.relayIncompatible,
            relay_artifact_missing: labels.relayIncompatible,
            relay_local_invalid: labels.relayLocalInvalid,
            relay_artifact_unavailable: labels.relayReleaseUnavailable,
            relay_resume_required: labels.relayRecoveryHint,
            relay_release_floor: labels.relayReleaseFloor,
            route_conflict: labels.relayRouteConflict,
            installation_failed: labels.relayInstallFailed,
            credentials_required: labels.relayReviewExpired
        }
        return Object.prototype.hasOwnProperty.call(messages, code) ? messages[code] : fallback
    }

    // При изменении ключа замена требует отдельного осознанного действия.
    // Подтверждение привязано к одному снимку задания и одной машине.
    function confirmKey() {
        if (!flow.replacing) {
            flow.trust()
            return
        }
        const challenge = job.hostKey.challengeId
        const revision = job.revision
        confirm.ask(labels.relayReplaceTitle, labels.relayReplaceConfirm, labels.relayReplace, () => {
            if (pane.visible && job?.hostKey?.challengeId === challenge && job.revision === revision) {
                flow.trust()
            }
        })
    }

    // Адрес SSH и порт для устройств могут различаться. Показываем оба,
    // чтобы можно было отличить попытки с разными параметрами.
    function confirmRemoval(item) {
        const ssh = item.ssh.user + "@" + item.ssh.host + ":" + item.ssh.port
        const endpoint = item["public"].host + ":" + item["public"].port
        const hint = labels.relayRemoveHint.replace("{ssh}", ssh).replace("{endpoint}", endpoint)
        confirm.ask(labels.relayRemoveTitle, hint, labels.relayRemove, () => {
            if (pane.visible) {
                flow.removeAttempt(item)
            }
        })
    }

    component Note: Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        elide: Text.ElideNone
        wrapMode: Text.Wrap
        color: Skin.colors.soft
    }
    component Action: DeskButton {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        enabled: !pane.flow.busy
    }

    RowLayout {
        Layout.alignment: Qt.AlignHCenter
        Layout.bottomMargin: Skin.space.sm
        spacing: Skin.space.md
        Glyph {
            name: "rack"
            ink: Skin.colors.ok
        }
        Caption {
            objectName: "relayServer"
            Layout.minimumWidth: 0
            Layout.maximumWidth: Math.max(0, pane.width - Skin.sizes.button)
            text: pane.machine
            color: Skin.colors.ok
            font.weight: Skin.text.strong
            wrapMode: Text.Wrap
        }
    }

    RelayList {
        Layout.fillWidth: true
        visible: pane.phase === "list" && !pane.flow.busy && !pane.flow.error
        flow: pane.flow
        labels: pane.labels
        onRemoveRequested: item => pane.confirmRemoval(item)
    }
    StateMessage {
        visible: pane.phase === "list" && pane.flow.busy
        Layout.fillWidth: true
        busy: true
        labels: pane.labels
    }
    ColumnLayout {
        Layout.fillWidth: true
        visible: pane.phase === "disconnect"
        spacing: Skin.space.md
        Note {
            text: pane.flow.target ? pane.flow.target.host + ":" + pane.flow.target.port : ""
            font.weight: Skin.text.strong
            color: Skin.colors.ink
        }
        Note {
            text: pane.labels.relayDisconnectHint
        }
        Action {
            objectName: "relayConfirmDisconnect"
            primary: true
            visible: !pane.flow.error
            text: pane.labels.relayDisconnect
            onClicked: pane.flow.disconnectRelay()
        }
        Action {
            objectName: "relayKeep"
            text: pane.labels.cancel
            onClicked: pane.flow.refresh()
        }
    }

    Note {
        objectName: "relayDestination"
        visible: !!pane.job
        color: Skin.colors.ink
        font.weight: Skin.text.strong
        text: pane.job ? pane.job.ssh.user + "@" + pane.job.ssh.host + ":" + pane.job.ssh.port : ""
    }
    Note {
        visible: !!pane.job && !pane.checkingKey
        text: pane.job ? pane.labels.relayPublic + " · " + pane.job["public"].host + ":"
            + pane.job["public"].port : ""
        font.pixelSize: Skin.text.caption
    }
    Note {
        objectName: "relayHeading"
        visible: !!text
        font.weight: Skin.text.strong
        color: pane.flow.finished || pane.flow.replacing && pane.checkingKey ? Skin.colors.warn
            : pane.reviewing ? Skin.colors.ok : Skin.colors.ink
        text: {
            if (pane.portBusy) {
                return pane.labels.relayPortBusy.replace("{port}", pane.job["public"].port)
            }
            const headings = {
                awaiting_host_key: pane.flow.replacing ? pane.labels.relayReplaceTitle
                    : pane.labels.relayTrustTitle,
                awaiting_confirmation: pane.labels.relayReview,
                awaiting_dns: pane.labels.relayWaitingDns,
                waiting_vpn: pane.job?.error?.code === "waiting_vpn"
                    ? pane.labels.relayWaitingVpn : pane.labels.relayRouteUnverified,
                failed: pane.labels.relayFailed,
                interrupted: pane.labels.relayInterrupted,
                recovery_required: pane.labels.relayRecovery
            }
            return headings[pane.phase] || ""
        }
    }

    Note {
        objectName: "relayFingerprint"
        Accessible.name: pane.labels.relayFingerprint + " " + text
        visible: pane.checkingKey || pane.phase === "awaiting_credentials"
        text: pane.job?.hostKey?.fingerprint || ""
        wrapMode: Text.WrapAnywhere
        font.pixelSize: Skin.text.caption
    }
    Note {
        visible: pane.checkingKey
        text: pane.flow.replacing ? pane.labels.relayReplaceHint : pane.labels.relayTrustHint
    }
    Action {
        objectName: "relayTrust"
        visible: pane.checkingKey && !pane.retryRead
        primary: true
        text: pane.flow.replacing ? pane.labels.relayReplace : pane.labels.relayTrust
        onClicked: pane.confirmKey()
    }
    Confirmation {
        id: confirm
        labels: pane.labels
    }
    onVisibleChanged: {
        if (!visible && confirm.opened) {
            confirm.close()
        }
    }
    Note {
        visible: pane.reviewing
        text: pane.labels.relayArtifact + " " + (pane.job?.preview?.artifact.version || "")
    }
    Note {
        visible: pane.reviewing
        text: pane.labels.relayChanges
    }
    Action {
        objectName: "relayInstall"
        visible: pane.reviewing && !pane.retryRead
        text: pane.labels.relayStart
        primary: true
        onClicked: pane.flow.send("start", {digest: pane.job.preview.digest})
    }
    RelayProgress {
        Layout.fillWidth: true
        visible: (pane.flow.connecting || pane.flow.waiting || pane.checkingLink) && !pane.flow.error
        connecting: pane.flow.connecting
        labels: pane.labels
        language: pane.language
        job: pane.job
    }
    Note {
        objectName: "relayNetworkHint"
        visible: (pane.flow.waiting || pane.network) && !pane.flow.error
        text: pane.phase === "awaiting_dns" ? pane.labels.relayDnsHint
            : pane.phase === "waiting_vpn" ? pane.reason(pane.job?.error?.code, pane.labels.relayVpnHint)
            : pane.labels.relayWaitHint
    }
    Action {
        objectName: "relayCheck"
        visible: pane.network && !pane.retryRead
        primary: true
        text: pane.labels.relayCheck
        onClicked: pane.flow.send("check")
    }
    Note {
        objectName: "relayFailureReason"
        visible: pane.flow.finished || pane.phase === "awaiting_credentials" && !!pane.job?.error
        text: pane.reason(pane.job?.error?.code)
    }
    Action {
        objectName: "relayRetry"
        visible: pane.flow.finished && !pane.portBusy && !pane.retryRead
        primary: true
        text: pane.labels.relayResume
        onClicked: pane.flow.send("retry")
    }
    Action {
        objectName: "relayEdit"
        visible: pane.phase === "failed" && !pane.job?.relayId && !pane.retryRead
        primary: pane.portBusy
        text: pane.portBusy ? pane.labels.relayAnotherPort : pane.labels.relayEdit
        onClicked: pane.flow.edit(pane.job)
    }

    Note {
        objectName: "relayProblem"
        visible: !!pane.flow.error
        color: Skin.colors.warn
        text: pane.labels[pane.flow.error] || pane.labels.invalid
    }
    RelayForm {
        Layout.fillWidth: true
        visible: ["setup", "awaiting_credentials"].includes(pane.phase) && !pane.retryRead
            && !pane.flow.connecting
        flow: pane.flow
        labels: pane.labels
    }
    Action {
        objectName: "relayReload"
        visible: pane.retryRead
        text: pane.labels.relayRefresh
        symbol: "refresh"
        onClicked: {
            if (pane.flow.error === "relayKeyExpired") {
                pane.flow.send("probe")
            } else if (pane.job && !["relayChanged", "relayNoServer"].includes(pane.flow.error)) {
                pane.flow.send("get")
            } else {
                pane.flow.open()
            }
        }
    }
    Action {
        objectName: "relayProbe"
        visible: pane.phase === "draft" && !pane.flow.busy && !pane.retryRead
        primary: true
        text: pane.labels.relayAccess
        onClicked: pane.flow.send("probe")
    }
    Action {
        objectName: "relayRemoveAttempt"
        visible: pane.flow.finished && pane.flow.removable(pane.job) && !pane.retryRead
        text: pane.labels.relayRemove
        symbol: "trash"
        flatStyle: true
        onClicked: pane.confirmRemoval(pane.job)
    }
    Action {
        objectName: "relayCancel"
        visible: pane.flow.cancellable && !pane.retryRead && !pane.flow.connecting
        text: pane.labels.relayCancel
        flatStyle: true
        onClicked: pane.flow.send("cancel")
    }
}
