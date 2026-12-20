import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: bar
    required property var session
    readonly property var support: session.support
    readonly property var labels: session.labels
    readonly property var issue: support.problems[support.position]
    visible: !!issue && support.details && !session.git.review
    color: Skin.colors.panel
    implicitHeight: Math.max(body.implicitHeight + Skin.space.md, Skin.sizes.editorBar)

    RowLayout {
        id: body
        width: bar.width - Skin.space.md * 2
        anchors.centerIn: parent
        spacing: Skin.space.sm
        Glyph {
            name: "info"
            ink: bar.issue?.severity === 1 ? Skin.colors.warn : Skin.colors.pending
        }
        Caption {
            Layout.fillWidth: true
            text: bar.issue ? bar.issue.line + ":" + bar.issue.column + "  " + bar.issue.message : ""
            maximumLineCount: 3
            wrapMode: Text.Wrap
        }
        Caption {
            visible: bar.width > Skin.limits.form
            text: (bar.support.position + 1) + " / " + bar.support.problems.length
            color: Skin.colors.muted
        }
        DeskButton {
            symbol: "up"
            flatStyle: true
            description: bar.labels.editorIssuePrevious
            onClicked: bar.support.select(bar.support.position - 1)
        }
        DeskButton {
            symbol: "down"
            flatStyle: true
            description: bar.labels.editorIssueNext
            onClicked: bar.support.select(bar.support.position + 1)
        }
        DeskButton {
            symbol: "close"
            flatStyle: true
            description: bar.labels.close
            onClicked: bar.support.details = false
        }
    }
}
