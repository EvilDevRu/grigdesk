pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: cleanup
    required property var pane
    readonly property var labels: pane.labels
    readonly property var fmt: pane.fmt
    readonly property var reader: pane.readers.dockerUsage
    readonly property bool slim: width < Skin.limits.dockerSlim
    readonly property bool allowAll: !!pane.settings.allowImagePruneAll
    readonly property bool allowVolumes: !!pane.settings.allowVolumeRemoval
    readonly property var keys: ["containers", "images", "volumes", "networks", "buildCache"]
    property bool busy: false
    property string failure: ""
    property var usage: null
    property bool allImages: false
    property var picked: []

    readonly property double estimate: picked.reduce((sum, key) => sum + reclaimable(key), 0)

    spacing: 0

    // Запрашиваем объём только при открытии этой вкладки. Смена данных
    // отзывает прежний выбор, в том числе разрешение удалить образы с тегами.
    function load(force) {
        reader.reset()
        busy = true
        failure = ""
        picked = []
        allImages = false
        usage = null
        reader.fetch({
            module: "docker",
            kind: "usage",
            force: force
        })
    }

    // Сумма учитывает переключатель образов. Без него оценка
    // ограничена свободными образами, у которых нет тегов.
    function reclaimable(key) {
        if (!usage) {
            return 0
        }
        if (key === "images" && !allImages) {
            return usage.images.dangling.size
        }
        return usage[key].reclaimable
    }

    // Кэш показывает размер освобождаемой части. Число записей
    // в нём не равно количеству слоёв, которые демон в итоге удалит.
    function summary(key) {
        if (!usage) {
            return ""
        }
        if (key === "volumes" && !allowVolumes) {
            return labels.dockerPolicy
        }
        if (key === "buildCache") {
            return fmt.bytes(reclaimable(key))
        }
        const item = usage[key]
        const count = key === "images" && !allImages ? item.dangling.count
            : key === "containers" ? item.stopped : item.unused
        return labels.dockerCount.replace("{count}", count)
            + (key === "networks" ? "" : "  ·  " + fmt.bytes(reclaimable(key)))
    }

    // Изменение набора не отправляет команд. При снятии выбора образов
    // их расширенная очистка автоматически возвращается к безопасному режиму.
    function toggle(key) {
        if (picked.includes(key)) {
            picked = picked.filter(k => k !== key)
            if (key === "images") {
                allImages = false
            }
        } else {
            picked = picked.concat([key])
        }
    }

    Component.onCompleted: load(false)
    Component.onDestruction: {
        if (reader) {
            reader.reset()
        }
    }
    Connections {
        target: cleanup.pane
        function onRevisionChanged() {
            cleanup.load(false)
        }
    }
    Connections {
        target: cleanup.reader
        function onReceived(reply) {
            cleanup.busy = false
            cleanup.failure = reply.error || ""
            cleanup.usage = reply.usage || null
        }
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: cleanup.pane.inset
        Layout.rightMargin: cleanup.pane.inset
        Layout.topMargin: Skin.space.md
        Layout.bottomMargin: Skin.space.md
        spacing: Skin.space.sm

        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: cleanup.usage?.cached ? cleanup.labels.dockerCached.replace("{time}",
                cleanup.fmt.clock(cleanup.usage.computedAt)) : cleanup.labels.dockerCleanup
            color: Skin.colors.soft
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "docker-recalculate"
            flatStyle: true
            symbol: "refresh"
            text: cleanup.slim ? "" : description
            description: cleanup.labels.dockerRecalculate
            enabled: !cleanup.busy && cleanup.pane.writable
            onClicked: cleanup.load(true)
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    StateMessage {
        visible: !cleanup.usage
        Layout.fillHeight: true
        Layout.fillWidth: true
        Layout.margins: cleanup.pane.inset
        labels: cleanup.labels
        failure: cleanup.failure
        busy: cleanup.busy
    }
    Flickable {
        id: viewport
        visible: !!cleanup.usage
        Layout.fillWidth: true
        Layout.fillHeight: true
        contentHeight: form.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}

        ColumnLayout {
            id: form
            anchors.horizontalCenter: parent.horizontalCenter
            width: Math.min(viewport.width, Skin.limits.dockerTabs)
            spacing: 0
            Repeater {
                model: cleanup.keys
                delegate: ColumnLayout {
                    id: section
                    required property string modelData
                    readonly property bool blocked: modelData === "volumes" && !cleanup.allowVolumes

                    Layout.fillWidth: true
                    spacing: 0
                    RowLayout {
                        Layout.fillWidth: true
                        Layout.margins: cleanup.pane.inset
                        spacing: Skin.space.lg
                        Glyph {
                            visible: !cleanup.slim
                            name: cleanup.fmt.icons[section.modelData]
                            ink: section.blocked ? Skin.colors.muted : Skin.colors.accent
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            spacing: Skin.space.xs
                            Caption {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: cleanup.fmt.pruneName(section.modelData, cleanup.allImages)
                                color: section.blocked ? Skin.colors.muted : Skin.colors.ink
                                wrapMode: Text.Wrap
                                font.weight: Skin.text.strong
                            }
                            Caption {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: cleanup.summary(section.modelData)
                                color: Skin.colors.muted
                                font.pixelSize: Skin.text.caption
                                wrapMode: Text.Wrap
                            }
                        }
                        DeskToggle {
                            objectName: "docker-prune-" + section.modelData
                            label: cleanup.fmt.pruneName(section.modelData, cleanup.allImages)
                            enabled: !section.blocked && cleanup.pane.writable
                            checked: cleanup.picked.includes(section.modelData)
                            onClicked: cleanup.toggle(section.modelData)
                        }
                    }
                    RowLayout {
                        visible: section.modelData === "images" && cleanup.allowAll
                            && cleanup.picked.includes("images")
                        Layout.fillWidth: true
                        Layout.leftMargin: cleanup.pane.inset
                        Layout.rightMargin: cleanup.pane.inset
                        Layout.bottomMargin: Skin.space.md
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: cleanup.labels.dockerPruneAll
                            color: Skin.colors.pending
                            wrapMode: Text.Wrap
                        }
                        DeskToggle {
                            objectName: "docker-all-images"
                            label: cleanup.labels.dockerPruneAll
                            checked: cleanup.allImages
                            onClicked: cleanup.allImages = !cleanup.allImages
                        }
                    }
                    Separator {
                        Layout.fillWidth: true
                    }
                }
            }
        }
    }
    Separator {
        visible: !!cleanup.usage
        Layout.fillWidth: true
    }
    GridLayout {
        visible: !!cleanup.usage
        Layout.fillWidth: true
        Layout.margins: cleanup.pane.inset
        columns: cleanup.slim ? 1 : 2
        rowSpacing: Skin.space.sm
        columnSpacing: Skin.space.sm
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            color: Skin.colors.soft
            text: cleanup.labels.dockerEstimate.replace("{size}", cleanup.fmt.bytes(cleanup.estimate))
            wrapMode: Text.Wrap
        }
        DeskButton {
            objectName: "docker-clean"
            Layout.fillWidth: cleanup.slim
            symbol: "clean"
            text: cleanup.labels.dockerPrune
            ink: Skin.colors.warn
            enabled: cleanup.pane.writable && cleanup.picked.length > 0
            onClicked: cleanup.pane.confirm.cleanup(cleanup.picked, cleanup.allImages)
        }
    }
}
