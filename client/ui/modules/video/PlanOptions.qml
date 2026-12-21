pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: form
    required property var session
    readonly property var labels: session.labels
    readonly property bool ready: session.queue.ready
    readonly property bool busy: session.planning || session.queue.processing || session.target.writing
    spacing: Skin.space.xl

    Caption {
        Layout.fillWidth: true
        text: form.ready ? form.labels.videoReady : form.labels.videoAfter
        font.pixelSize: Skin.text.title
        font.weight: Skin.text.strong
    }
    RowLayout {
        Layout.fillWidth: true
        visible: !form.ready
        spacing: Skin.space.row
        Glyph {
            name: "spark"
            ink: Skin.colors.accent
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: form.labels.videoSuggest
            wrapMode: Text.Wrap
            color: Skin.colors.soft
            font.pixelSize: Skin.text.label
        }
        DeskToggle {
            objectName: "videoSuggest"
            label: form.labels.videoSuggest
            enabled: !!form.session.modelName && !form.busy
            checked: form.session.suggesting
            onClicked: form.session.suggesting = !form.session.suggesting
        }
    }
    Caption {
        Layout.fillWidth: true
        wrapMode: Text.Wrap
        text: form.session.settingsLoading ? form.labels.loading
            : form.session.settingsError ? form.session.message(form.session.settingsError)
            : form.session.modelName ? form.labels.videoExplain : form.labels.videoNoModel
        lineHeight: Skin.text.reading
        color: form.session.settingsError ? Skin.colors.warn : Skin.colors.muted
    }
    DeskButton {
        visible: !form.session.modelName && !form.session.settingsLoading
        symbol: "refresh"
        text: form.labels.retry
        enabled: !form.busy
        onClicked: form.session.settings()
    }
    Caption {
        visible: !!form.session.modelName && !form.session.demo
        Layout.fillWidth: true
        text: form.session.modelName
        color: Skin.colors.accent
    }
    ColumnLayout {
        Layout.fillWidth: true
        visible: form.session.suggesting || (form.ready && !!form.session.modelName)
        spacing: Skin.space.lg
        Caption {
            Layout.fillWidth: true
            text: form.labels.videoHint
            font.weight: Skin.text.strong
            color: Skin.colors.soft
        }
        MeetingText {
            id: hint
            objectName: "videoHint"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: Skin.sizes.videoHint
            text: form.session.hint
            placeholderText: form.labels.videoHintExample
            Accessible.name: form.labels.videoHint
            readOnly: form.busy
            onTextChanged: {
                if (activeFocus && text.length > 2000) {
                    remove(2000, length)
                }
                if (activeFocus) {
                    form.session.hint = text
                }
            }
        }
    }
    DeskButton {
        Layout.fillWidth: true
        visible: form.ready && !!form.session.modelName
        symbol: "spark"
        text: form.session.planning ? form.labels.videoPlanning
            : form.session.drafts.length ? form.labels.videoAgain : form.labels.videoSuggest
        enabled: !form.busy && !!form.session.clock.cues.length
        onClicked: {
            form.session.plan()
            form.session.go(1)
        }
    }
}
