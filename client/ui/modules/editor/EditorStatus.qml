import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: status
    required property var session
    readonly property var labels: session.labels
    readonly property var current: session.files.current
    readonly property var support: session.support
    readonly property bool wide: width > Skin.limits.split
    readonly property bool showing: current !== null && !session.git.review
    color: Skin.colors.rail
    implicitHeight: Skin.sizes.fileRow

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: Skin.space.md
        anchors.rightMargin: Skin.space.lg
        spacing: Skin.space.lg
        DeskButton {
            objectName: "editor-statusGit"
            Layout.maximumWidth: status.width / 3
            Layout.preferredHeight: status.height
            flatStyle: true
            visible: status.session.ready
            symbol: "branch"
            iconSize: Skin.sizes.iconDetail
            text: status.session.git.branch + status.session.git.tracking
            description: status.labels.editorGit
            font.pixelSize: Skin.text.caption
            onClicked: status.session.surface.showPanel("git")
        }
        DeskButton {
            objectName: "editor-lsp"
            Layout.preferredHeight: status.height
            Layout.maximumWidth: status.width / 5
            visible: status.support.offered && status.width > Skin.limits.editorTabs
            flatStyle: true
            symbol: "inspect"
            iconSize: Skin.sizes.iconDetail
            selected: !!status.support.service.name
            text: status.support.service.name ? status.support.service.name
                + (status.support.service.ready ? "" : "…") : "LSP"
            font.pixelSize: Skin.text.caption
            description: status.labels.editorLsp + "  ·  " + status.support.title
            onClicked: status.support.toggle()
        }
        DeskButton {
            objectName: "editor-problems"
            Layout.preferredHeight: status.height
            visible: status.support.problems.length > 0
            text: String(status.support.problems.length)
            symbol: "info"
            flatStyle: true
            ink: Skin.colors.pending
            description: status.labels.editorIssuesShow
            onClicked: status.support.select(status.support.position)
        }
        Caption {
            Layout.fillWidth: true
            visible: status.wide
            text: status.session.writing ? status.labels[status.session.operation] || ""
                : status.session.opening.busy ? status.labels.loading
                : !status.session.desk.localMode ? status.labels.editorOffline
                : status.current?.dirty ? status.labels.editorUnsaved : ""
            color: status.current?.dirty ? Skin.colors.pending : Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Item { Layout.fillWidth: !status.wide }
        DeskButton {
            objectName: "editor-location"
            Layout.preferredHeight: status.height
            visible: status.showing
            flatStyle: true
            font.pixelSize: Skin.text.caption
            text: status.labels.editorLocation.replace("{line}", status.current?.line || 1)
                .replace("{column}", status.current?.column || 1)
            description: status.labels.editorGo
            onClicked: status.current.finder.show("line")
        }
        Caption {
            visible: status.showing && status.wide
            text: status.current?.indent === "\t" ? status.labels.editorTabs
                : status.labels.editorSpaces.replace("{count}", status.current?.indent.length || 4)
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Caption {
            visible: status.showing && status.width > Skin.limits.editorTabs
            text: "UTF-8" + (status.current?.bom ? " BOM" : "") + "    "
                + (status.current?.newline === "\r\n" ? "CRLF" : "LF")
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Caption {
            visible: status.showing
            Layout.maximumWidth: status.width / 4
            text: status.current?.tools.language || ""
            color: Skin.colors.accent
            font.weight: Skin.text.strong
            font.pixelSize: Skin.text.caption
        }
    }
}
