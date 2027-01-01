pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: screen

    required property var host
    required property var memory
    required property string page
    readonly property var labels: host.nav.labels
    readonly property var dialog: confirm.visible ? confirm : null
    readonly property bool compact: width < Skin.limits.panel
    readonly property int inset: compact ? Skin.space.lg : Skin.space.gutter
    readonly property bool stacked: content.width < Skin.limits.split
    readonly property bool recentFirst: stacked && controller.receiving

    objectName: "github-page"
    color: Skin.colors.base

    GitHubState {
        id: controller
        host: screen.host
        onConfirm: (title, hint, action, callback) => confirm.ask(title, hint, action, callback)
        onDismiss: confirm.close()
    }
    Confirmation {
        id: confirm
        labels: screen.labels
    }

    PanelHeader {
        id: header
        host: screen.host
        busy: controller.busy
        onReloadPage: {
            controller.message = ""
            controller.desk.catalog.refreshWorkspace()
            controller.reload()
        }
    }

    StateMessage {
        visible: !scroll.visible
        anchors.fill: scroll
        anchors.margins: Skin.space.xl
        labels: screen.labels
        failure: controller.failure
        busy: controller.loading
    }

    Flickable {
        id: scroll
        objectName: "github-scroll"
        visible: !!controller.snapshot && !controller.failure
        anchors.top: header.bottom
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.bottom: parent.bottom
        boundsBehavior: Flickable.StopAtBounds
        contentWidth: width
        contentHeight: content.implicitHeight + 2 * content.y
        clip: true
        ScrollBar.vertical: ScrollBar {}

        ColumnLayout {
            id: content
            x: Math.round((scroll.width - width) / 2)
            y: screen.inset
            width: Math.max(0, Math.min(Skin.sizes.githubContent, scroll.width - 2 * screen.inset))
            spacing: screen.compact ? Skin.space.xl : Skin.space.section

            Notice {
                visible: !!controller.message
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                message: screen.labels[controller.message] || screen.labels.invalid
                closeLabel: screen.labels.close
                onDismiss: controller.message = ""
            }

            GitHubOverview {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                stateModel: controller
            }

            GitHubSetup {
                visible: !controller.connected
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                labels: screen.labels
                stacked: screen.stacked
            }

            GridLayout {
                visible: controller.connected
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                columns: screen.stacked ? 1 : 2
                columnSpacing: Skin.space.gutter
                rowSpacing: Skin.space.section

                GitHubRecent {
                    Layout.row: screen.stacked && !screen.recentFirst ? 1 : 0
                    Layout.column: 0
                    Layout.alignment: Qt.AlignTop
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    stateModel: controller
                }

                GitHubRule {
                    Layout.row: screen.recentFirst ? 1 : 0
                    Layout.column: screen.stacked ? 0 : 1
                    Layout.alignment: Qt.AlignTop
                    Layout.fillWidth: screen.stacked
                    Layout.preferredWidth: Skin.sizes.githubRule
                    Layout.minimumWidth: 0
                    stateModel: controller
                }
            }
        }
    }
}
