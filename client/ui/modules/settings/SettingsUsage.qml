pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../state"
import "../../shell"
import "../../theme"

ColumnLayout {
    id: usagePage
    required property var pane
    readonly property var desk: pane.desk
    readonly property var labels: pane.labels
    readonly property alias feed: usage
    readonly property bool small: width < Skin.limits.usageStack
    readonly property bool tiny: width < Skin.limits.narrowBar
    readonly property int inset: small ? Skin.space.md : Skin.space.lg
    readonly property int first: small ? inset : Skin.sizes.usageProvider
    readonly property int end: width - inset - (small ? 0 : Skin.sizes.button + Skin.space.sm)
    readonly property int resetStart: end - Skin.sizes.usageReset + (tiny ? Skin.space.lg : 0)
    readonly property int numberEnd: resetStart - (tiny ? Skin.space.md : Skin.space.xl)
    readonly property int barStart: first + Skin.sizes.usagePeriod - (tiny ? Skin.space.lg : 0)
    property string confirmed: ""
    spacing: 0

    function reveal(row) {
        pane.reveal(row)
    }

    ProviderUsage {
        id: usage
        reader: usagePage.desk.readers.usage
        active: usagePage.visible && usagePage.pane.visible
        onMeasured: provider => {
            usagePage.confirmed = provider
            duration.restart()
        }
    }
    Timer {
        id: duration
        interval: Skin.motion.copied
        onTriggered: usagePage.confirmed = ""
    }
    Caption {
        Layout.fillWidth: true
        Layout.bottomMargin: Skin.space.md
        text: usagePage.labels.usageTitle
        font.pixelSize: Skin.text.brand
        font.weight: Skin.text.strong
    }
    Caption {
        visible: usage.loading || usage.failed || !usagePage.desk.catalog.providers.length
        Layout.fillWidth: true
        color: Skin.colors.muted
        wrapMode: Text.Wrap
        text: usage.loading ? usagePage.labels.usageChecking : usage.failed ? usagePage.labels.usageError
            : usagePage.labels.prefNoAgents
    }
    DeskButton {
        visible: usage.failed
        text: usagePage.labels.prefRetry
        symbol: "refresh"
        onClicked: usage.load()
    }
    Repeater {
        model: usage.failed || usage.loading ? [] : usagePage.desk.catalog.providers
        Item {
            id: entry
            required property int index
            required property var modelData
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            implicitHeight: row.height
            UsageRow {
                id: row
                width: parent.width
                panel: usagePage
                provider: entry.modelData
                divided: entry.index > 0
            }
        }
    }
}
