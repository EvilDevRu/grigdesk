pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: status
    required property ShowcaseSession studio
    readonly property var labels: studio.labels
    readonly property string problem: studio.problem || (!studio.project ? studio.listFailure : "")
    readonly property string message: studio.busy ? studio.progress : problem || studio.notice
    readonly property bool recover: !!studio.failed || studio.resume
    signal correct()

    objectName: "film-status"
    visible: !!message
    Layout.fillWidth: true
    Layout.minimumWidth: 0
    spacing: Skin.space.sm

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        BusyIndicator {
            visible: status.studio.busy
            running: visible
            Layout.preferredWidth: Skin.sizes.iconTitle
            Layout.preferredHeight: Skin.sizes.iconTitle
        }
        Glyph {
            visible: !status.studio.busy
            name: status.problem ? "alert" : "finished"
            ink: status.problem ? Skin.colors.warn : Skin.colors.ok
        }
        Caption {
            objectName: "film-progress"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: status.message
            color: status.studio.busy ? Skin.colors.soft
                : status.problem ? Skin.colors.warn : Skin.colors.ok
            wrapMode: Text.Wrap
            maximumLineCount: 4
        }
        DeskButton {
            objectName: "film-cancel"
            visible: status.studio.watching
            enabled: status.studio.canCancel
            text: status.width < Skin.limits.form ? "" : status.labels.stop
            description: status.labels.stop
            symbol: "stop"
            onClicked: status.studio.cancel()
        }
        DeskButton {
            objectName: "film-dismiss"
            visible: !status.studio.busy && !status.recover && !status.studio.listFailure
            flatStyle: true
            symbol: "close"
            description: status.labels.close
            onClicked: status.studio.dismiss()
        }
    }

    ProgressTrack {
        visible: status.studio.watching
        Layout.fillWidth: true
        value: (status.studio.step + 1) / status.studio.stages.length
    }

    RowLayout {
        visible: !status.studio.busy && status.recover
        Layout.fillWidth: true
        spacing: Skin.space.sm
        DeskButton {
            objectName: "film-retry"
            Layout.minimumWidth: 0
            text: status.studio.resume ? status.labels.filmResume : status.labels.filmCorrect
            symbol: status.studio.resume ? "refresh" : "edit"
            enabled: status.studio.available
            onClicked: {
                if (status.studio.resume) {
                    status.studio.reconnect()
                } else {
                    status.correct()
                }
            }
        }
        DeskButton {
            objectName: "film-discard"
            Layout.minimumWidth: 0
            flatStyle: true
            visible: !!status.studio.failed
            text: status.labels.filmDiscard
            onClicked: status.studio.dismiss()
        }
    }
}
