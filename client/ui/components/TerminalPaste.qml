pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import "../theme"

Sheet {
    id: review
    required property var terminal
    required property var labels
    required property string destination
    required property string acceptName
    property string proposal: ""
    readonly property bool acceptable: review.terminal.canInsert(proposal)
    targetHeight: Skin.sizes.agentWidth
    onClosed: {
        proposal = ""
        review.terminal.forceActiveFocus()
    }
    contentItem: ColumnLayout {
        spacing: Skin.space.lg
        Caption {
            Layout.fillWidth: true
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
            text: review.labels.sshReview
        }
        Caption {
            Layout.fillWidth: true
            text: review.destination
            color: Skin.colors.accent
        }
        Flickable {
            id: preview
            Layout.fillWidth: true
            Layout.fillHeight: true
            contentHeight: payload.implicitHeight
            clip: true
            ScrollBar.vertical: ScrollBar {}
            Caption {
                id: payload
                width: preview.width
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                font.family: Skin.text.mono
                text: review.acceptable ? review.proposal : review.labels.sshSingleLine
            }
        }
        Caption {
            Layout.fillWidth: true
            text: review.labels.sshInsertHint
            wrapMode: Text.Wrap
            color: Skin.colors.muted
        }
        RowLayout {
            Layout.alignment: Qt.AlignRight
            DeskButton {
                text: review.labels.cancel
                onClicked: review.close()
            }
            DeskButton {
                objectName: review.acceptName
                text: review.labels.sshInsert
                primary: true
                enabled: review.terminal.phase === "online" && review.acceptable
                onClicked: {
                    if (review.terminal.insert(review.proposal)) {
                        review.close()
                    }
                }
            }
        }
    }
}
