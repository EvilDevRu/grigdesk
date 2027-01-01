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
    readonly property var session: pane.session
    readonly property bool catalog: pane.tab === 1
    readonly property bool compact: width < Skin.limits.context
    readonly property var items: grouped((installed.page.items || [])
        .map(item => pane.book.namedPlugin(item)))
    readonly property var marketItems: market.page.info?.catalog?.plugins || []
    readonly property string query: search.text.trim().toLowerCase()
    readonly property var list: (catalog ? marketItems : items).filter(matches)
    readonly property var firstBuiltin: list.find(item => item.system)
    readonly property var selection: list.find(item => item.id === pane.plugin) || list[0]
    readonly property var selected: !catalog ? selection : null

    spacing: Skin.space.xl

    // Установленные пакеты группируем до поиска. Скрытые строки сохраняют
    // загруженные значки, пока пользователь уточняет или очищает запрос.
    function grouped(entries) {
        return entries.filter(item => !item.system).concat(entries.filter(item => item.system))
    }

    function matches(item) {
        return [item.name, item.id].join(" ").toLowerCase().includes(view.query)
    }

    function choose(id) {
        pane.plugin = id
        fields.details = false
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        Search {
            id: search
            objectName: "settingsPluginSearch"
            Layout.fillWidth: true
            Layout.maximumWidth: Skin.sizes.editorMin
            Layout.minimumWidth: 0
            placeholderText: view.labels.prefShowPlugins
            clearLabel: view.labels.clear
        }
        Item { Layout.fillWidth: !view.compact }
        DeskButton {
            objectName: "packageAdd"
            symbol: "plus"
            text: view.compact ? "" : view.labels.prefInstallGit
            description: view.labels.prefInstallGit
            enabled: installer.available
            onClicked: installer.start()
        }
        DeskButton {
            objectName: "reloadPlugins"
            symbol: "refresh"
            flatStyle: true
            description: view.labels.prefRefresh
            enabled: !installed.loading && !market.loading
            onClicked: {
                if (view.pane.desk.localMode) {
                    view.session.load("packages", "", true)
                }
                view.catalog ? market.refresh() : installed.refresh()
                view.pane.desk.settingsUpdated("plugins")
            }
        }
    }
    SettingsResource {
        id: installed
        pane: view.pane
        resource: "plugins"
    }
    SettingsResource {
        id: market
        pane: view.pane
        requested: view.catalog
        resource: "market"
    }
    PluginInstall {
        id: installer
        pane: view.pane
    }
    SettingsHint {
        visible: view.catalog && market.ready && market.page.info?.state !== "fresh"
        text: market.page.info?.state === "stale" ? view.labels.prefCatalogStale
            : view.labels.prefCatalogIssue
        ink: Skin.colors.pending
    }
    SettingsHint {
        visible: !view.list.length && (view.catalog ? market.ready : installed.ready)
        text: search.text ? view.labels.prefNoResults : view.labels.prefNoPlugins
        subtle: true
        symbol: "puzzle"
    }
    Choice {
        visible: !view.catalog && view.compact && !!view.selected
        objectName: "settingsPluginChoice"
        Layout.fillWidth: true
        label: view.labels.prefPlugins
        value: view.selected?.id || ""
        items: view.list.map(item => ({id: item.id, label: item.name}))
        onPicked: id => view.choose(id)
    }
    RowLayout {
        visible: !view.catalog && !!view.selected
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.xl

        ColumnLayout {
            visible: !view.compact
            Layout.fillWidth: false
            Layout.maximumWidth: Skin.sizes.settingsMenu
            Layout.preferredWidth: Skin.sizes.settingsMenu
            Layout.minimumWidth: 0
            Layout.alignment: Qt.AlignTop
            spacing: Skin.space.xs
            Repeater {
                model: view.catalog || view.compact ? [] : view.items
                ColumnLayout {
                    id: entry
                    required property var modelData
                    readonly property bool on: !!view.session.value("plugins", modelData.id + "/enabled")
                    readonly property bool selected: modelData.id === view.selected?.id
                    readonly property bool changed: view.session.edits.some(edit =>
                        edit.resource === "plugins" && edit.entity === modelData.id)

                    visible: view.matches(modelData)
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.xs
                    Caption {
                        Layout.leftMargin: Skin.space.lg
                        Layout.topMargin: Skin.space.md
                        visible: entry.modelData.id === (entry.modelData.system
                            ? view.firstBuiltin : view.list[0])?.id
                        font.pixelSize: Skin.text.meta
                        font.weight: Skin.text.strong
                        font.letterSpacing: Skin.text.tracking
                        color: Skin.colors.muted
                        text: (entry.modelData.system ? view.labels.prefPluginBuiltIn
                            : view.labels.prefPluginExtra).toUpperCase()
                    }
                    AbstractButton {
                        id: select
                        objectName: "plugin-" + entry.modelData.id
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        implicitHeight: Math.max(Skin.sizes.settingsLine,
                            contentItem.implicitHeight + 2 * verticalPadding)
                        padding: Skin.space.lg
                        verticalPadding: Skin.space.sm
                        Accessible.name: entry.modelData.name
                        Accessible.checked: entry.selected
                        onClicked: view.choose(entry.modelData.id)
                        background: ActionSurface {
                            control: select
                            radius: Skin.radius.lg
                            selected: entry.selected
                        }
                        contentItem: RowLayout {
                            spacing: Skin.space.md
                            Item {
                                implicitWidth: Skin.sizes.icon
                                implicitHeight: Skin.sizes.icon
                                Image {
                                    id: icon
                                    objectName: "pluginIcon-" + entry.modelData.id
                                    anchors.fill: parent
                                    fillMode: Image.PreserveAspectFit
                                    mipmap: true
                                    visible: status === Image.Ready
                                        && (sourceSize.width > 1 || sourceSize.height > 1)
                                    source: entry.modelData.iconDigest
                                        ? view.session.reader.pluginIcon(icon, entry.modelData.id,
                                            entry.modelData.iconDigest) : ""
                                }
                                Glyph {
                                    objectName: "pluginGlyph-" + entry.modelData.id
                                    anchors.centerIn: parent
                                    visible: !icon.visible
                                    name: entry.modelData.system && Symbols.paths[entry.modelData.id]
                                        ? entry.modelData.id : "puzzle"
                                    ink: entry.selected ? Skin.colors.accent : Skin.colors.muted
                                }
                            }
                            ColumnLayout {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                spacing: Skin.space.xs
                                Caption {
                                    text: entry.modelData.name
                                    Layout.fillWidth: true
                                    Layout.minimumWidth: 0
                                    font.weight: Skin.text.tab
                                    wrapMode: Text.Wrap
                                    maximumLineCount: 2
                                    color: entry.selected ? Skin.colors.accent : Skin.colors.ink
                                }
                                RowLayout {
                                    spacing: Skin.space.sm
                                    Caption {
                                        visible: !!entry.modelData.version
                                        text: entry.modelData.version || ""
                                        font.pixelSize: Skin.text.caption
                                        color: Skin.colors.muted
                                    }
                                    Dot {
                                        color: entry.on ? Skin.colors.ok : Skin.colors.muted
                                    }
                                    Caption {
                                        text: entry.on ? view.labels.prefPluginOn : view.labels.prefPluginOff
                                        color: Skin.colors.muted
                                        font.pixelSize: Skin.text.caption
                                    }
                                }
                            }
                            Dot { visible: entry.changed }
                        }
                    }
                }
            }
        }
        Separator {
            vertical: true
            visible: !view.compact
            Layout.fillHeight: true
        }
        PluginFields {
            id: fields
            Layout.preferredWidth: Skin.sizes.editorMin
            Layout.alignment: Qt.AlignTop
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            pane: view.pane
            card: view.selected
            updateAvailable: installer.available
            onUpdate: installer.start(view.selected, true)
        }
    }

    Repeater {
        model: view.catalog ? view.list : []
        SettingsCard {
            id: card
            required property var modelData
            readonly property bool installed: view.items.some(item => item.id === modelData.id)
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.lg
                Glyph {
                    name: "puzzle"
                    ink: Skin.colors.accent
                }
                Caption {
                    text: card.modelData.name
                    font.pixelSize: Skin.text.brand
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                }
                DeskButton {
                    objectName: "packageCatalog-" + card.modelData.id
                    visible: !card.installed && !!card.modelData.source?.url
                    symbol: "plus"
                    text: view.compact ? "" : view.labels.prefAgentInstall
                    description: view.labels.prefAgentInstall
                    enabled: installer.available && market.page.info?.state === "fresh"
                    onClicked: installer.start(card.modelData)
                }
                DeskButton {
                    visible: card.installed
                    flatStyle: true
                    symbol: "settings"
                    description: view.labels.settings
                    onClicked: view.pane.go("plugins", 0, "", card.modelData.id)
                }
            }
            Caption {
                Layout.fillWidth: true
                text: card.modelData.summary?.[view.pane.desk.language] || card.modelData.summary?.ru || ""
                wrapMode: Text.Wrap
                color: Skin.colors.soft
            }
            SettingsDetail {
                title: view.labels.prefRepository
                value: card.modelData.repository || "—"
            }
            SettingsDetail {
                visible: !!card.modelData.license
                title: view.labels.prefLicense
                value: card.modelData.license || ""
            }
            SettingsDetail {
                title: view.labels.version
                value: card.modelData.latest?.version || "—"
            }
        }
    }
}
