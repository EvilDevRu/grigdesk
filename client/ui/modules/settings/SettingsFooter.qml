import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: bar
    required property var pane
    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property var issue: session.blocked[0]
    readonly property bool accentIssue: issue?.key === "customAccent"
    readonly property bool small: width < Skin.limits.usageStack
    readonly property string feedback: {
        if (pane.busy && pane.message === labels.settingsBusy) {
            return pane.message
        }
        if (session.error) {
            return labels[session.error] || labels.invalid
        }
        if (issue?.conflict) {
            return labels.settingsConflict
        }
        if (issue) {
            return accentIssue ? labels.fixAccent : labels.prefInvalid + " · " + issue.title
        }
        return pane.message
    }
    readonly property string count: labels.prefChanges.replace("{count}", session.edits.length)
    spacing: 0

    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        visible: !!bar.feedback
        Layout.fillWidth: true
        Layout.leftMargin: bar.pane.inset
        Layout.rightMargin: bar.pane.inset
        Layout.topMargin: Skin.space.sm
        spacing: Skin.space.md
        Glyph {
            name: bar.session.error || bar.issue ? "alert" : "info"
            ink: message.color
        }
        Caption {
            id: message
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: bar.feedback
            color: bar.session.error || bar.issue ? Skin.colors.warn : Skin.colors.soft
            wrapMode: Text.Wrap
            maximumLineCount: bar.pane.shortForm ? 2 : 4
        }
        DeskButton {
            objectName: "fixAccent"
            visible: !!bar.issue || !!bar.session.error
            flatStyle: true
            symbol: "right"
            description: bar.labels.prefReview
            enabled: !bar.pane.busy
            onClicked: {
                const item = bar.issue
                if (item && !item.conflict) {
                    bar.pane.go(item.section, item.tab, item.key, item.entity)
                } else if (!bar.pane.reviewing) {
                    bar.pane.openReview()
                }
            }
        }
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: bar.small ? Skin.space.md : bar.pane.inset - Skin.space.sm
        Layout.rightMargin: bar.small ? Skin.space.md : bar.pane.inset
        Layout.preferredHeight: bar.pane.shortForm ? Skin.sizes.formRow : Skin.sizes.settingsFooter
        spacing: bar.small ? Skin.space.xs : Skin.space.lg
        enabled: !bar.pane.busy

        DeskButton {
            objectName: "reviewSettings"
            visible: bar.session.dirty || bar.pane.reviewing
            Layout.minimumWidth: Skin.sizes.button
            Layout.maximumWidth: bar.width * 0.41
            flatStyle: true
            ink: Skin.colors.accent
            symbol: bar.pane.reviewing ? "back" : "changes"
            description: bar.pane.reviewing ? bar.labels.prefReturn : bar.count
            text: {
                if (!bar.small) {
                    return description
                }
                return bar.pane.reviewing ? "" : String(bar.session.edits.length)
            }
            onClicked: bar.pane.openReview()
        }
        DeskButton {
            objectName: "resetSettings"
            visible: bar.pane.editing && !bar.pane.server && bar.pane.section !== "about"
                && (!bar.small || !bar.session.dirty)
            flatStyle: true
            description: bar.labels.prefSectionReset
            symbol: "refresh"
            text: bar.session.dirty || bar.small ? "" : bar.labels.prefReset
            onClicked: bar.pane.resetPage()
        }
        Item { Layout.fillWidth: true }
        DeskButton {
            objectName: "cancelSettings"
            visible: bar.session.dirty
            text: bar.labels.cancel
            flatStyle: true
            onClicked: bar.pane.close()
        }
        DeskButton {
            objectName: "applySettings"
            Layout.minimumWidth: bar.small ? implicitWidth : Skin.sizes.resourceButton
            text: bar.session.saving ? bar.labels.prefSaving : bar.pane.busy ? bar.labels.prefBusy
                : bar.session.dirty ? bar.labels.apply : bar.labels.prefDone
            primary: true
            labelWeight: Skin.text.strong
            enabled: bar.session.valid && !bar.session.verifying
            onClicked: bar.session.dirty ? bar.session.apply() : bar.pane.close()
        }
    }
}
