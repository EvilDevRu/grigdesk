pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: bar
    Layout.fillHeight: false
    required property var pane
    readonly property var labels: pane.labels
    readonly property bool wide: width >= Skin.limits.dockerTabs
    readonly property bool slim: width < Skin.limits.dockerSlim
    readonly property bool summary: width >= Skin.limits.dockerStatus
    readonly property int running: pane.entries.filter(c => c.state === "running").length
    readonly property int stopped: pane.entries.filter(c => pane.fmt.stopped(c)).length
    readonly property var dialog: picker.popup.visible ? picker.popup : null
    readonly property var categories: ["containers", "images", "volumes", "networks", "cleanup"]
        .map(key => ({
            id: key,
            label: pane.fmt.categories[key]
        }))
    spacing: 0

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: bar.pane.single ? Skin.space.sm : bar.pane.inset
        Layout.rightMargin: bar.pane.host.frameInset + Skin.space.md
        Layout.fillHeight: false
        Layout.preferredHeight: Skin.sizes.heading - (bar.slim ? Skin.space.sm : 0)
        spacing: Skin.space.hairline

        DeskButton {
            objectName: "docker-back"
            visible: bar.pane.single
            symbol: "back"
            description: bar.labels.panelBack
            flatStyle: true
            onClicked: bar.pane.select("")
        }
        Glyph {
            visible: !bar.pane.single
            name: "docker"
            ink: Skin.colors.accent
            size: bar.slim ? Skin.sizes.iconTitle : Skin.sizes.avatarSmall
            Layout.rightMargin: Skin.space.md
        }
        Caption {
            Layout.minimumWidth: 0
            text: bar.labels.docker
            font.pixelSize: bar.slim ? Skin.text.panelTitle : Skin.text.pageTitle
            font.weight: Skin.text.strong
        }
        Separator {
            visible: !bar.slim
            Layout.leftMargin: Skin.space.xl
            Layout.rightMargin: Skin.space.xl
            vertical: true
        }
        DockerSignal {
            visible: !bar.pane.host.frameInset || !bar.slim
            Layout.leftMargin: bar.slim ? Skin.space.sm : 0
            running: bar.pane.ready
            problem: !!bar.pane.failure
        }
        Caption {
            visible: !bar.slim
            Layout.leftMargin: Skin.space.sm
            Layout.minimumWidth: 0
            text: bar.pane.desk.port < 0 ? bar.pane.desk.machines.title(bar.pane.desk.port, bar.labels)
                : bar.pane.desk.localMode ? bar.labels.dockerHost : bar.labels.demo
            color: Skin.colors.soft
        }
        Item {
            Layout.fillWidth: true
        }
        Caption {
            visible: bar.wide && bar.pane.ready
            Layout.rightMargin: Skin.space.md
            text: bar.pane.busy ? bar.labels.loading : bar.labels.dockerUpdated
                .replace("{time}", bar.pane.fmt.clock(bar.pane.updated))
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        DeskButton {
            objectName: "dock-refresh"
            symbol: "refresh"
            flatStyle: true
            description: bar.labels.reload
            enabled: !bar.pane.busy && !bar.pane.writer.running
            onClicked: bar.pane.refresh()
        }
        PanelActions {
            host: bar.pane.host
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        visible: !bar.pane.single && bar.pane.ready
        Layout.fillWidth: true
        Layout.fillHeight: false
        Layout.preferredHeight: Math.max(Skin.sizes.shortRow, Skin.sizes.button)
        Layout.leftMargin: bar.pane.inset
        Layout.rightMargin: bar.pane.inset
        spacing: Skin.space.xxl

        Repeater {
            model: bar.wide ? bar.categories : []
            delegate: DockerTab {
                required property var modelData
                objectName: "docker-category-" + modelData.id
                label: modelData.label
                symbol: bar.pane.fmt.icons[modelData.id]
                count: bar.pane.inventory?.[modelData.id]?.length ?? -1
                selected: modelData.id === bar.pane.category
                onClicked: bar.pane.choose(modelData.id)
            }
        }
        Choice {
            id: picker
            objectName: "docker-category"
            visible: !bar.wide
            Layout.preferredWidth: Skin.sizes.dockerFilter
            Layout.minimumWidth: 0
            label: bar.labels.docker
            items: bar.categories
            value: bar.pane.category
            onPicked: id => bar.pane.choose(id)
            leftPadding: 0
            background: Item {}
            contentItem: Caption {
                text: picker.displayText
                color: Skin.colors.accent
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
            }
        }
        Item {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
        }
        RowLayout {
            visible: bar.summary || !bar.wide && bar.pane.containers
            spacing: Skin.space.sm
            DockerSignal {}
            Caption {
                text: bar.summary ? bar.labels.dockerRunningCount.replace("{count}", bar.running)
                    : String(bar.running)
                color: Skin.colors.soft
                font.weight: bar.summary ? Skin.text.regular : Skin.text.strong
            }
            DockerSignal {
                Layout.leftMargin: bar.summary ? Skin.space.xl : Skin.space.sm
                running: false
            }
            Caption {
                text: bar.summary ? bar.labels.dockerStoppedCount.replace("{count}", bar.stopped)
                    : String(bar.stopped)
                color: Skin.colors.soft
                font.weight: bar.summary ? Skin.text.regular : Skin.text.strong
            }
        }
    }
    Separator {
        visible: !bar.pane.single && bar.pane.ready && bar.wide
        Layout.fillWidth: true
    }
}
