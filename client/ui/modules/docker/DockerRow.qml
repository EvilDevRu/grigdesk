pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: row
    required property var catalog
    required property var entry
    readonly property var pane: catalog.pane
    readonly property var labels: pane.labels
    readonly property bool compact: catalog.compact
    readonly property bool hasMenu: !compact || width >= Skin.limits.narrowBar
    readonly property bool running: entry.state === "running"
    readonly property bool unhealthy: entry.health === "unhealthy"
    readonly property bool selected: pane.selectedId === entry.id
    readonly property var mapping: pane.fmt.port(entry)
    readonly property var point: running ? pane.stats.latest[entry.id] : null
    readonly property int nameX: catalog.inset + (compact ? Skin.sizes.icon : Skin.space.section)

    objectName: "docker-row-" + entry.name
    Accessible.name: entry.name + " · " + pane.fmt.status(entry) + " · " + entry.image
    Accessible.selected: selected
    onClicked: pane.select(entry.id)
    background: ActionSurface {
        control: row
        selected: row.selected
        radius: 0
        Rectangle {
            visible: row.selected
            color: Skin.colors.accent
            width: Skin.sizes.mark
            height: parent.height
        }
        Separator {
            anchors.bottom: parent.bottom
            width: parent.width
        }
    }
    contentItem: Item {
        DockerSignal {
            x: row.catalog.inset
            y: title.y + (title.height - height) / 2
            running: row.running
            problem: row.unhealthy || row.entry.state === "paused"
        }
        Caption {
            id: title
            x: row.nameX
            y: Math.round((parent.height - height - image.height - Skin.space.micro) / 2)
            width: Math.max(0, (row.compact ? (row.hasMenu ? more.x : parent.width - row.catalog.inset)
                : row.catalog.portX) - x - Skin.space.sm)
            text: row.entry.name
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.strong
            color: row.selected ? Skin.colors.accent : row.running ? Skin.colors.ink : Skin.colors.soft
        }
        Caption {
            id: image
            x: row.nameX
            y: title.y + title.height + Skin.space.micro
            width: Math.max(0, (row.compact ? (stateLabel.visible ? stateLabel.x
                : port.visible ? port.x : parent.width) : row.catalog.portX) - x - Skin.space.lg)
            text: row.entry.image
            font.family: Skin.text.mono
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
        }
        AbstractButton {
            id: port
            visible: !!row.mapping && (!row.compact || row.running && !row.unhealthy)
            x: row.compact ? parent.width - width - row.catalog.inset : row.catalog.portX
            y: row.compact ? image.y - (height - image.height) / 2 : (parent.height - height) / 2
            height: row.compact ? Skin.sizes.usageLine : Skin.sizes.button
            width: portText.implicitWidth
            Accessible.name: (row.pane.canOpen(row.entry, row.mapping)
                ? row.labels.dockerOpenPort : row.labels.dockerCopyPort)
                .replace("{port}", row.mapping?.published || "")
            ToolTip.visible: hovered
            ToolTip.text: Accessible.name
            ToolTip.delay: Skin.motion.hint
            background: ActionSurface {
                control: port
            }
            objectName: "docker-port-" + row.entry.name
            contentItem: Caption {
                id: portText
                text: (row.compact ? ":" : "") + (row.mapping?.published || "")
                color: row.running ? Skin.colors.accents[1] : Skin.colors.muted
                font.pixelSize: row.compact ? Skin.text.caption : Skin.text.body
                font.underline: port.hovered
            }
            onClicked: row.pane.visit(row.entry, row.mapping)
        }
        RowLayout {
            visible: port.visible && !row.compact
            x: port.x + port.width + Skin.space.sm
            anchors.verticalCenter: parent.verticalCenter
            spacing: Skin.space.sm
            Glyph {
                name: "right"
                size: Skin.sizes.iconDetail
                ink: Skin.colors.muted
            }
            Caption {
                text: row.mapping?.target || ""
                color: Skin.colors.soft
            }
        }
        Caption {
            visible: !row.compact && !port.visible
            x: row.catalog.portX
            anchors.verticalCenter: parent.verticalCenter
            color: Skin.colors.muted
            text: "—"
        }
        Caption {
            id: stateLabel
            visible: !row.running || row.unhealthy
            x: (row.compact ? parent.width - row.catalog.inset : row.catalog.ramX) - width
            y: row.compact ? image.y : (parent.height - height) / 2
            text: row.pane.fmt.status(row.entry)
            color: row.unhealthy ? Skin.colors.pending : Skin.colors.muted
            font.pixelSize: row.compact ? Skin.text.caption : Skin.text.body
        }
        Caption {
            visible: !row.compact && !stateLabel.visible
            anchors.verticalCenter: parent.verticalCenter
            x: row.catalog.cpuX - width
            color: Skin.colors.soft
            text: row.point ? row.pane.fmt.number(row.point.cpuPercent) + " %" : "—"
        }
        Caption {
            visible: !row.compact && !stateLabel.visible
            anchors.verticalCenter: parent.verticalCenter
            x: row.catalog.ramX - width
            color: Skin.colors.soft
            text: row.pane.fmt.bytes(row.point?.memoryUsed)
        }
        DeskButton {
            id: more
            objectName: "docker-more-" + row.entry.name
            visible: row.hasMenu
            enabled: row.pane.writable
            anchors.right: parent.right
            anchors.rightMargin: row.compact ? Skin.space.sm : row.catalog.inset
            y: row.compact ? 0 : (parent.height - height) / 2
            flatStyle: true
            symbol: "more"
            description: row.labels.dockerActions.replace("{name}", () => row.entry.name)
            onClicked: row.pane.actions.container(this, row.entry)
        }
    }
}
