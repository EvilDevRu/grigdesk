pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: browser
    required property var pane
    readonly property var labels: pane.labels
    readonly property var fmt: pane.fmt
    readonly property string kind: pane.category
    readonly property var items: pane.inventory?.[kind] || []
    readonly property string query: search.text.toLowerCase().trim()
    readonly property var filtered: query ? items.filter(match) : items
    readonly property var current: key ? items.find(row => (row.id || row.name) === key) : null
    readonly property bool slim: width < Skin.limits.dockerSlim
    property string key: ""
    spacing: 0

    function back() {
        if (key) {
            key = ""
            return true
        }
        return false
    }

    function match(row) {
        return [row.name, row.id, row.driver, row.compose, row.tags, row.usedBy, row.subnets]
            .join(" ").toLowerCase().includes(query)
    }

    // Встроенную сеть удалить нельзя. У образа отсутствие тега
    // ещё не означает, что он свободен от ссылок контейнеров.
    function state(row) {
        if (kind === "networks") {
            return row.builtin ? labels.dockerBuiltin : labels.dockerContainers + " · " + row.containers
        }
        if (row.dangling && !row.inUse) {
            return labels.dockerNoTag
        }
        return row.inUse ? labels.dockerUsed : labels.dockerUnused
    }

    // Каждому типу ресурса соответствует свой набор открытых полей.
    // Место монтирования хоста и метки демона в ответе отсутствуют.
    function facts() {
        if (!current) {
            return []
        }
        const rows = []
        const add = (label, text) => {
            if (text) {
                rows.push({
                    label: label,
                    value: text
                })
            }
        }
        add(labels.dockerId, current.id)
        add(labels.dockerName, current.tags?.join("\n") || current.name)
        add(labels.dockerDriver, current.driver)
        add(labels.dockerProject, current.compose)
        add(labels.dockerSubnets, current.subnets?.join("\n"))
        if (kind !== "networks") {
            add(labels.dockerSize, fmt.bytes(current.size))
            add(labels.dockerUsedBy, current.usedBy?.join("\n") || labels.dockerUnused)
        } else {
            add(labels.dockerContainers, String(current.containers))
        }
        return rows
    }

    onKindChanged: {
        key = ""
        search.clear()
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.margins: browser.pane.inset
        Layout.topMargin: Skin.space.headerGap
        Layout.bottomMargin: Skin.space.lg
        spacing: Skin.space.md
        Search {
            id: search
            objectName: "docker-resource-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: !browser.current
            placeholderText: browser.labels.searchRows
            clearLabel: browser.labels.clear
        }
        DeskButton {
            objectName: "docker-resource-back"
            visible: !!browser.current
            flatStyle: true
            symbol: "back"
            description: browser.labels.panelBack
            onClicked: browser.back()
        }
        Caption {
            visible: !!browser.current
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: browser.current ? browser.fmt.title(browser.kind, browser.current) : ""
            font.weight: Skin.text.strong
            font.pixelSize: Skin.text.title
            wrapMode: Text.Wrap
            maximumLineCount: 2
        }
        DeskButton {
            objectName: "docker-resource-remove"
            visible: !!browser.current
            enabled: !!browser.current && browser.pane.writable
                && browser.fmt.removable(browser.kind, browser.current, browser.pane.settings)
            symbol: "archive"
            ink: Skin.colors.warn
            description: browser.labels.dockerRemove
            text: browser.slim ? "" : description
            onClicked: browser.pane.confirm.ask(browser.kind, browser.current, "remove")
        }
    }
    Caption {
        visible: !!browser.current
        Layout.fillWidth: true
        Layout.leftMargin: browser.pane.inset
        Layout.rightMargin: browser.pane.inset
        Layout.bottomMargin: Skin.space.lg
        text: !browser.current ? "" : browser.kind === "volumes"
            && !browser.pane.settings.allowVolumeRemoval ? browser.labels.dockerPolicy
            : browser.state(browser.current)
        color: Skin.colors.muted
        wrapMode: Text.Wrap
    }
    Separator {
        Layout.fillWidth: true
    }
    DockerFacts {
        visible: !!browser.current
        Layout.fillWidth: true
        Layout.fillHeight: true
        pane: browser.pane
        rows: browser.facts()
    }
    ListView {
        id: list
        objectName: "docker-resources"
        visible: !browser.current
        Layout.fillWidth: true
        Layout.fillHeight: true
        model: browser.filtered
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        ScrollBar.vertical: ScrollBar {}
        delegate: AbstractButton {
            id: row
            required property var modelData
            required property int index
            readonly property string title: browser.fmt.title(browser.kind, modelData)

            objectName: "docker-resource-" + index
            width: list.width
            height: Skin.sizes.row
            Accessible.name: title
            onClicked: browser.key = modelData.id || modelData.name
            background: ActionSurface {
                control: row
                radius: 0
                Separator {
                    anchors.bottom: parent.bottom
                    width: parent.width
                }
            }
            contentItem: RowLayout {
                spacing: Skin.space.lg
                Glyph {
                    Layout.leftMargin: browser.pane.inset
                    name: browser.fmt.icons[browser.kind] || ""
                    ink: Skin.colors.accent
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.micro
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: row.title
                        font.weight: Skin.text.strong
                        font.pixelSize: Skin.text.label
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: [browser.state(row.modelData), row.modelData.driver
                            || browser.fmt.shortId(row.modelData.id || "")].filter(Boolean).join(" · ")
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                    }
                }
                Caption {
                    text: browser.kind === "networks" ? "" : browser.fmt.bytes(row.modelData.size)
                    color: Skin.colors.soft
                }
                Glyph {
                    Layout.rightMargin: browser.pane.inset
                    name: "arrow"
                    rotation: -90
                    size: Skin.sizes.iconDetail
                }
            }
        }
        StateMessage {
            anchors.fill: parent
            visible: !list.count
            filtered: !!browser.query
            labels: browser.labels
        }
    }
}
