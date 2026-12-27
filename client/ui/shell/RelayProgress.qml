import QtQuick
import QtQuick.Layouts
import "../components"
import "../theme"

ColumnLayout {
    id: status
    required property var labels
    required property var job
    required property string language
    property bool connecting: false
    readonly property var locale: Qt.locale(language)
    readonly property var transfer: job?.progress
    readonly property bool measured: !!transfer?.total
    readonly property real fraction: measured ? transfer.bytes / transfer.total : 0
    readonly property string title: {
        if (connecting) {
            return labels.relayProbe
        }
        switch (transfer?.stage) {
        case "download":
            return labels.relayDownload
        case "unpack":
            return labels.relayUnpack
        case "upload":
            return labels.relayUpload
        case "activate":
            return labels.relayActivate
        default:
            return job?.state === "preflight" ? labels.relayPreflight
                : job?.state === "installing" ? labels.relayInstalling : labels.relayVerifying
        }
    }

    spacing: Skin.space.md

    // Процент относится к одной передаче с известным размером. Запуск
    // systemd и проверка канала не имеют заранее известной длительности.
    Caption {
        objectName: "relayProgress"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: status.title
        font.weight: Skin.text.strong
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }
    ProgressTrack {
        objectName: "relayProgressBar"
        Layout.fillWidth: true
        value: status.fraction
        indeterminate: !status.measured
        description: status.title
    }
    RowLayout {
        visible: status.measured
        Layout.fillWidth: true
        spacing: Skin.space.sm
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: status.measured ? status.labels.relayTransfer
                .replace("{sent}", (status.transfer.bytes / 1e6).toLocaleString(status.locale, "f", 1))
                .replace("{total}", (status.transfer.total / 1e6).toLocaleString(status.locale, "f", 1)) : ""
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Caption {
            objectName: "relayProgressPercent"
            text: Math.floor(status.fraction * 100) + "%"
            color: Skin.colors.accent
            font.weight: Skin.text.strong
        }
    }
}
