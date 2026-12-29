pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: state
    required property var panel
    readonly property var feed: panel.feed
    readonly property var labels: panel.labels
    readonly property bool busy: feed.busy || (!feed.profile && feed.catalog.workspaceFetching)
    readonly property bool result: !!panel.launched && panel.screen === "result"
    readonly property bool existing: !!feed.options?.onConveyor || !!feed.options?.running
    readonly property bool retry: !!feed.error || !!feed.catalog.workspaceError

    ColumnLayout {
        anchors.centerIn: parent
        width: Math.min(parent.width, Skin.sizes.settingsHint) - Skin.space.section
        spacing: Skin.space.xl
        Glyph {
            Layout.alignment: Qt.AlignHCenter
            visible: state.height > Skin.sizes.startupHint
            name: state.busy ? "loader" : state.result ? "check" : "routes"
            size: Skin.sizes.iconTitle
            ink: Skin.colors.accent
        }
        StateMessage {
            objectName: state.visible ? "route-empty-message" : ""
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            labels: state.labels
            busy: state.busy
            emptyText: state.result ? state.resultMessage()
                : state.feed.error || state.labels[state.feed.catalog.workspaceError]
                    || (!state.feed.profile ? state.labels.routeProjectMissing : state.labels.routeNoCatalog)
        }
        DeskButton {
            objectName: state.visible ? "route-empty-action" : ""
            Layout.alignment: Qt.AlignHCenter
            visible: !state.busy && (state.retry || state.result || !!state.feed.book)
            symbol: state.result || state.existing ? "pipeline" : state.retry ? "refresh" : "plus"
            text: state.result || state.existing ? state.labels.routeToPipeline
                : state.retry ? state.labels.retry : state.labels.routeNew
            primary: true
            onClicked: state.act()
        }
    }

    function resultMessage() {
        const reply = panel.launched.reply
        const title = reply.result === "created" ? labels.routeCreated
            : reply.result === "started" ? labels.routeLaunchPending : labels.routeStarted
        return [title].concat(reply.warnings || []).join("\n")
    }

    // У задачи без каталога нет подтверждённого маршрута. Сначала
    // переходим в редактор проекта без каких-либо параметров запуска.
    function act() {
        if (result) {
            panel.goBack()
        } else if (existing) {
            panel.session.pipeline({task: feed.task, profile: feed.profile}, {})
        } else if (retry && !feed.profile) {
            feed.catalog.refreshWorkspace()
        } else if (retry) {
            feed.reload()
        } else {
            panel.edit(true)
        }
    }
}
