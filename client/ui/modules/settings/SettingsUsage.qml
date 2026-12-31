pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../shell"
import "../../theme"

ColumnLayout {
    id: usagePage
    required property var pane
    readonly property var desk: pane.desk
    readonly property var labels: pane.labels
    readonly property var feed: desk.usageFeed
    readonly property var providers: desk.catalog.providers
    readonly property bool showRows: feed.ready || providers.some(p => desk.agentInstaller.canUpdate(p))
    readonly property bool small: width < Skin.limits.usageStack
    readonly property bool tiny: width < Skin.limits.narrowBar
    readonly property int inset: small ? Skin.space.md : Skin.space.lg
    readonly property int first: small ? inset : Skin.sizes.usageProvider
    readonly property int end: width - inset - (small ? 0 : Skin.sizes.button + Skin.space.sm)
    readonly property int resetStart: end - Skin.sizes.usageReset + (tiny ? Skin.space.lg : 0)
    readonly property int barEnd: resetStart - (tiny ? Skin.space.md : Skin.space.xl)
    readonly property int barStart: first + Skin.sizes.usagePeriod - (tiny ? Skin.space.lg : 0)
    spacing: 0

    function reveal(row) {
        pane.reveal(row)
    }

    function updateAgent(provider) {
        desk.agentInstaller.begin(provider, "update")
    }

    function openAccess(id) {
        pane.go("agents", 1, "", id)
    }

    Caption {
        Layout.fillWidth: true
        Layout.bottomMargin: Skin.space.md
        text: usagePage.labels.usageTitle
        font.pixelSize: Skin.text.brand
        font.weight: Skin.text.strong
    }
    Caption {
        visible: usagePage.feed.loading || usagePage.feed.failed || !usagePage.providers.length
        Layout.fillWidth: true
        color: Skin.colors.muted
        wrapMode: Text.Wrap
        text: usagePage.feed.loading ? usagePage.labels.usageChecking
            : usagePage.feed.failed ? usagePage.labels.usageError
            : usagePage.labels.prefNoUsageProviders
    }
    DeskButton {
        visible: usagePage.feed.failed
        text: usagePage.labels.prefRetry
        symbol: "refresh"
        onClicked: usagePage.feed.load()
    }
    Repeater {
        model: usagePage.showRows ? usagePage.providers.length : 0
        Item {
            id: entry
            required property int index
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            implicitHeight: row.height
            UsageRow {
                id: row
                width: parent.width
                panel: usagePage
                provider: usagePage.providers[entry.index] ?? ({id: "", name: "", color: ""})
                divided: entry.index > 0
            }
        }
    }
}
