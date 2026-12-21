pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: inspector
    required property var pane
    readonly property var labels: pane.labels
    readonly property var fmt: pane.fmt
    readonly property var entry: pane.selected || ({
        id: "",
        name: "",
        image: "",
        state: "",
        status: ""
    })
    readonly property bool slim: width < Skin.limits.dockerSlim
    readonly property int inset: slim ? Skin.space.panel : Skin.space.sheet
    readonly property bool running: entry.state === "running"
    readonly property bool graphs: running && height >= Skin.limits.usageStack && pane.tab === "logs"
    readonly property var dialog: (consoleLoader.item as DockerTerminal)?.dialog || null
    readonly property var journal: logs.item
    readonly property var marker: pane.stats.nearest(entry.id, journal?.selectedAt)
    readonly property var marked: marker?.items[entry.id]
    readonly property var tabs: [
        {
            key: "logs",
            name: labels.dockerLogs,
            symbol: "logs"
        },
        {
            key: "terminal",
            name: labels.terminal,
            symbol: "terminal"
        },
        {
            key: "inspect",
            name: labels.dockerInspect,
            symbol: "info"
        }
    ]

    spacing: 0
    objectName: "docker-detail"

    DockerIdentity {
        Layout.fillWidth: true
        detail: inspector
    }
    RowLayout {
        visible: inspector.graphs && !inspector.pane.stats.failure
        Layout.fillWidth: true
        Layout.fillHeight: false
        Layout.preferredHeight: inspector.slim ? Skin.sizes.dockerCompactChart : Skin.sizes.dockerChart
        Layout.leftMargin: inspector.inset
        Layout.rightMargin: inspector.inset
        Layout.bottomMargin: inspector.slim ? Skin.space.lg : Skin.space.xxl
        spacing: inspector.slim ? Skin.space.lg : Skin.space.sheet

        DockerTrend {
            Layout.fillWidth: true
            Layout.fillHeight: true
            detail: inspector
            memory: false
        }
        Separator {
            Layout.fillHeight: true
            vertical: true
        }
        DockerTrend {
            Layout.fillWidth: true
            Layout.fillHeight: true
            detail: inspector
            memory: true
        }
    }
    RowLayout {
        visible: inspector.pane.tab === "logs" && !!inspector.pane.stats.failure && inspector.running
        Layout.fillWidth: true
        Layout.leftMargin: inspector.inset
        Layout.rightMargin: inspector.inset
        Caption {
            Layout.fillWidth: true
            text: inspector.labels.dockerNoStats
            color: Skin.colors.pending
        }
        DeskButton {
            flatStyle: true
            description: inspector.labels.dockerStatsRetry
            symbol: "refresh"
            onClicked: inspector.pane.stats.subscribe()
        }
    }
    Caption {
        objectName: "docker-marked"
        visible: !!inspector.journal?.selectedKey
            && (!inspector.marker || inspector.slim || !inspector.graphs)
        Layout.fillWidth: true
        Layout.leftMargin: inspector.inset
        Layout.rightMargin: inspector.inset
        Layout.bottomMargin: Skin.space.md
        color: Skin.colors.pending
        font.pixelSize: Skin.text.caption
        text: !inspector.marked ? inspector.labels.dockerNoSample : inspector.fmt.clock(inspector.marker.at)
            + "   ·   " + inspector.fmt.number(inspector.marked.cpuPercent) + " %"
            + "   ·   " + inspector.fmt.bytes(inspector.marked.memoryUsed)
    }
    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.fillHeight: false
        Layout.preferredHeight: Math.max(Skin.sizes.shortRow, Skin.sizes.button)
        Layout.leftMargin: inspector.inset
        Layout.rightMargin: inspector.inset
        spacing: inspector.slim ? Skin.space.lg : Skin.space.xxl

        Repeater {
            model: inspector.tabs
            delegate: DockerTab {
                required property var modelData
                objectName: "docker-tab-" + modelData.key
                selected: inspector.pane.tab === modelData.key
                compact: inspector.slim
                symbol: modelData.symbol
                label: modelData.name
                onClicked: inspector.pane.tab = modelData.key
            }
        }
        Item {
            Layout.fillWidth: true
        }
        RowLayout {
            visible: inspector.width >= Skin.limits.header && !!inspector.journal
            spacing: Skin.space.sm
            DockerSignal {
                running: !inspector.journal?.ended
                problem: !!inspector.journal?.failure || !!inspector.journal?.paused
            }
            Caption {
                text: inspector.journal?.status || ""
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    Loader {
        id: logs
        active: inspector.pane.tab === "logs"
        visible: active
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        sourceComponent: DockerLogs {
            detail: inspector
        }
    }
    Loader {
        id: consoleLoader
        active: inspector.pane.tab === "terminal"
        visible: active
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        sourceComponent: DockerTerminal {
            detail: inspector
        }
    }
    Loader {
        active: inspector.pane.tab === "inspect"
        visible: active
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        sourceComponent: DockerInspect {
            detail: inspector
        }
    }
}
