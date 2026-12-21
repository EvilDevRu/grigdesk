pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property bool compact: width < Skin.limits.dockerColumns
    readonly property int inset: compact ? Skin.space.panel : Skin.space.sheet
    readonly property int rowHeight: Skin.sizes.row
        + (Skin.touch ? Skin.space.md : compact ? 0 : -Skin.space.tiny)
    readonly property int groupHeight: Math.max(Skin.sizes.panelGroup, Skin.sizes.button)
    readonly property int portX: Math.round(width * 0.404)
    readonly property int cpuX: Math.round(width * 0.675)
    readonly property int ramX: Math.round(width * 0.825)
    readonly property bool filtered: pane.filter !== "all" || !!pane.search.trim()
    property var temporarilyFolded: []
    readonly property var rows: collect()
    readonly property var watchIds: monitored()
    readonly property var dialog: filter.popup.visible ? filter.popup : null
    spacing: 0

    // Фильтр изменяет только выдачу. Для заголовка и подтверждения всегда
    // оставляем полный состав Compose-проекта, даже когда найдена одна строка.
    function collect() {
        const query = pane.search.trim().toLowerCase()
        const groups = new Map()
        for (const c of pane.entries) {
            const key = c.compose?.project || ""
            if (!groups.has(key)) {
                groups.set(key, {
                    key: key,
                    all: [],
                    items: []
                })
            }
            const group = groups.get(key)
            group.all.push(c)
            if (pane.filter === "running" && c.state !== "running"
                || pane.filter === "stopped" && !pane.fmt.stopped(c)
                || pane.filter === "paused" && c.state !== "paused"
                || pane.filter === "unhealthy" && c.health !== "unhealthy") {
                continue
            }
            const ports = (c.ports || []).map(p => p.published + ":" + p.target).join(" ")
            const text = [c.name, c.image, c.id, key, c.compose?.service, ports].join(" ")
            if (!query || text.toLowerCase().includes(query)) {
                group.items.push(c)
            }
        }

        const result = []
        for (const group of groups.values()) {
            if (group.items.length) {
                const folded = filtered ? temporarilyFolded : pane.folded
                group.closed = folded.includes(group.key)
                result.push({group: group})
                if (!group.closed) {
                    for (const c of group.items) {
                        result.push({entry: c})
                    }
                }
            }
        }
        return result
    }

    // Поиск временно раскрывает совпадения. Во время поиска сохраняем
    // собственный выбор свёрнутых групп, исходный список остаётся как был.
    function toggle(key) {
        const old = filtered ? temporarilyFolded : pane.folded
        const next = old.includes(key) ? old.filter(k => k !== key) : old.concat([key])
        if (filtered) {
            temporarilyFolded = next
        } else {
            pane.folded = next
            pane.memory.folded = next
        }
    }

    Connections {
        target: view.pane
        function onSearchChanged() {
            view.temporarilyFolded = []
        }
        function onFilterChanged() {
            view.temporarilyFolded = []
        }
    }

    // В первую очередь наблюдаем выбранный контейнер. Остальные места
    // занимают видимые строки и ближайшие соседи, всего до 40 на сервере.
    function monitored() {
        const ids = []
        if (pane.selected?.state === "running") {
            ids.push(pane.selected.id)
        }
        if (!pane.single && list.visible && rows.length) {
            const start = Math.max(0, list.indexAt(0, list.contentY) - 1)
            const limit = Math.min(rows.length, start + Math.ceil(list.height / groupHeight) + 2)
            for (let i = start; i < limit && ids.length < 40; ++i) {
                const c = rows[i].entry
                if (c?.state === "running" && c.id !== pane.selectedId) {
                    ids.push(c.id)
                }
            }
        }
        return ids
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.topMargin: view.compact ? Skin.space.xs : Skin.space.sidebar
        Layout.bottomMargin: view.compact ? Skin.space.lg : 0
        spacing: Skin.space.row

        Search {
            objectName: "dock-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: view.pane.search
            placeholderText: view.compact ? view.labels.dockerShortSearch : view.labels.dockerSearch
            clearLabel: view.labels.clear
            onTextChanged: {
                view.pane.search = text
                view.pane.memory.search = text
            }
        }
        Choice {
            id: filter
            objectName: "docker-filter"
            Layout.preferredWidth: view.compact ? Skin.sizes.field : Skin.sizes.dockerFilter
            label: view.labels.filter
            items: [
                {
                    id: "all",
                    label: view.labels.dockerAll
                },
                {
                    id: "running",
                    label: view.labels.dockerRunningOnly
                },
                {
                    id: "stopped",
                    label: view.labels.dockerStoppedOnly
                },
                {
                    id: "paused",
                    label: view.labels.dockerPaused
                },
                {
                    id: "unhealthy",
                    label: view.labels.dockerUnhealthy
                }
            ]
            value: view.pane.filter
            onPicked: id => {
                view.pane.filter = id
                view.pane.memory.filter = id
            }
            popup.width: Skin.sizes.dockerFilter
            popup.x: width - popup.width
            contentItem.visible: !view.compact
            indicator.visible: !view.compact
            Glyph {
                anchors.centerIn: parent
                visible: view.compact
                name: "filter"
                ink: filter.value === "all" ? Skin.colors.soft : Skin.colors.accent
            }
        }
    }

    Item {
        visible: !view.compact
        Layout.fillWidth: true
        Layout.fillHeight: false
        Layout.preferredHeight: Skin.sizes.shortRow
        component Heading: Caption {
            anchors.verticalCenter: parent.verticalCenter
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Heading {
            x: view.inset
            text: view.labels.dockerContainerImage
        }
        Heading {
            x: view.portX
            text: view.labels.dockerPorts
        }
        Heading {
            x: view.cpuX - width
            text: view.labels.resourceCPU
        }
        Heading {
            x: view.ramX - width
            text: view.labels.resourceMemory
        }
    }
    Separator {
        Layout.fillWidth: true
    }

    ListView {
        id: list
        objectName: "dock-list"
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        model: view.rows
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        delegate: Loader {
            id: row
            required property var modelData
            width: list.width
            height: modelData.group ? view.groupHeight : view.rowHeight
            sourceComponent: modelData.group ? heading : entry
            Component {
                id: heading
                DockerGroup {
                    catalog: view
                    group: row.modelData.group
                }
            }
            Component {
                id: entry
                DockerRow {
                    catalog: view
                    entry: row.modelData.entry
                }
            }
        }
        StateMessage {
            anchors.fill: parent
            anchors.margins: view.inset
            visible: !list.count
            filtered: view.filtered
            labels: view.labels
        }
    }
}
