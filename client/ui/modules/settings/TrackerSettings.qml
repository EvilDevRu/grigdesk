pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: page
    required property var pane
    readonly property var labels: pane.labels
    readonly property var dataPage: pane.session.page("trackers")
    readonly property var boards: dataPage.items || []
    spacing: 0

    SettingsHint {
        visible: !page.boards.length
        text: page.labels.prefNoBoards
        subtle: true
    }
    Repeater {
        model: page.boards
        ColumnLayout {
            id: board
            required property int index
            required property var modelData
            readonly property string key: "driver/" + modelData.id
            // Доступную доску без формы можно включить сразу. Для остальных
            // ждём подтверждения от драйвера или сохранения формы на сервере.
            readonly property bool ready: !modelData.setup || modelData.configured
                || page.pane.session.savedTrackers.includes(modelData.id)
            readonly property bool selectable: modelData.status === "active"
                || modelData.status === "available" && ready
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: 0
            SettingRow {
                pane: page.pane
                divider: false
                field: ({
                    resource: "trackers",
                    section: "integrations",
                    tab: 0,
                    key: board.key,
                    title: board.modelData.name || board.modelData.id,
                    hint: board.selectable ? page.labels.prefBoardEnabled
                        : page.labels.prefNetworkFailed,
                    disabled: !board.selectable && !page.dataPage.values?.[board.key],
                    type: "toggle"
                })
            }
            DeskButton {
                objectName: "setupTracker-" + board.modelData.id
                visible: !!board.modelData.setup
                text: page.labels.prefTrackerSetup + " · " + board.modelData.name
                symbol: "settings"
                Layout.maximumWidth: page.width
                Layout.bottomMargin: Skin.space.settingsInset
                onClicked: wizard.start()
            }
            Separator {
                visible: board.index + 1 < page.boards.length
                Layout.fillWidth: true
                color: Skin.colors.settingsDivider
            }
            TrackerForm {
                id: wizard
                pane: page.pane
                driver: board.modelData
            }
        }
    }
}
