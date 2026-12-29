pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: bar
    required property var pane
    readonly property var labels: pane.labels
    readonly property var tabs: pane.current[3]
    readonly property int tabCount: tabs.length
    readonly property bool compact: pane.shortForm || pane.phone
    readonly property bool agents: pane.section === "agents"
    readonly property bool picker: tabsLine.implicitWidth > width - pane.inset * 2
        || (pane.shortForm && !agents)
    readonly property bool quickTabs: agents && picker && pane.editing
    objectName: "settingsHeader"
    spacing: 0

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: bar.pane.phone ? Skin.space.sm : bar.pane.inset
        Layout.rightMargin: bar.pane.phone ? Skin.space.sm : Skin.space.xl
        Layout.preferredHeight: bar.pane.titleHeight
        spacing: Skin.space.md

        DeskButton {
            visible: bar.pane.phone || bar.pane.reviewing
            objectName: "settingsSection"
            symbol: "back"
            description: bar.labels.prefGoBack
            flatStyle: true
            onClicked: {
                if (bar.pane.reviewing) {
                    bar.pane.openReview()
                } else {
                    bar.pane.menu = true
                }
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: bar.quickTabs ? bar.pane.title + " · " + bar.pane.book.tabTitle("agents", bar.pane.tab)
                : bar.pane.title
            font.pixelSize: bar.compact ? Skin.text.panelTitle : Skin.text.resourceValue
            fontSizeMode: Text.HorizontalFit
            minimumPixelSize: Skin.text.label
            font.weight: Skin.text.strong
        }
        Glyph {
            visible: scope.visible
            name: bar.pane.server ? "rack" : "server"
            ink: Skin.colors.muted
        }
        Caption {
            id: scope
            Layout.maximumWidth: bar.width * 0.41
            visible: bar.pane.editing && !bar.pane.phone
            text: bar.pane.server ? bar.pane.machine : bar.labels.prefHere
            color: Skin.colors.muted
        }
        Separator {
            visible: scope.visible
            vertical: true
            Layout.leftMargin: Skin.space.md
            Layout.rightMargin: Skin.space.xs
        }
        DeskButton {
            objectName: "settingsHelp"
            enabled: bar.pane.desk.connected
            flatStyle: true
            symbol: "help"
            description: bar.labels.guideTitle
            onClicked: bar.pane.desk.help("settings")
        }
        DeskButton {
            objectName: "settingsFindButton"
            visible: bar.pane.phone
            flatStyle: true
            description: bar.labels.settingsFind
            symbol: "search"
            onClicked: bar.pane.findSettings()
        }
        DeskButton {
            objectName: "closeSettings"
            flatStyle: true
            description: bar.labels.prefClose
            symbol: "close"
            onClicked: bar.pane.requestClose()
        }
    }
    Caption {
        visible: bar.pane.phone && bar.pane.editing && !bar.pane.shortForm
        Layout.fillWidth: true
        Layout.leftMargin: bar.pane.inset
        Layout.rightMargin: bar.pane.inset
        Layout.bottomMargin: Skin.space.sm
        text: bar.pane.server ? bar.pane.machine : bar.labels.prefHere
        font.pixelSize: Skin.text.caption
        color: Skin.colors.muted
    }
    // У исполнителей сохраняем прямой переход на каждую вкладку.
    // В тесном окне её название переезжает в заголовок раздела.
    RowLayout {
        visible: bar.quickTabs
        Layout.fillWidth: true
        Layout.leftMargin: bar.pane.inset
        Layout.rightMargin: bar.pane.inset
        spacing: 0
        Repeater {
            model: bar.quickTabs ? bar.tabs : []
            DeskButton {
                required property int index
                objectName: "agentTab-" + index
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredHeight: bar.pane.tabsHeight
                symbol: ["grid", "key", "layers", "gauge", "download", "options", "integrate"][index]
                description: bar.pane.book.tabTitle("agents", index)
                selected: bar.pane.tab === index
                Accessible.selected: selected
                tabStyle: true
                flatStyle: true
                onClicked: bar.pane.go("agents", index)
            }
        }
    }
    Choice {
        visible: bar.pane.editing && bar.picker && !bar.agents
        objectName: "settingsTabs"
        Layout.fillWidth: true
        Layout.leftMargin: bar.pane.inset
        Layout.rightMargin: bar.pane.inset
        Layout.topMargin: bar.pane.tabInset
        Layout.bottomMargin: Layout.topMargin
        label: bar.pane.title
        items: bar.tabs.map((name, i) => ({
            id: String(i),
            label: bar.pane.book.tabTitle(bar.pane.section, i)
        }))
        value: String(bar.pane.tab)
        onPicked: id => bar.pane.go(bar.pane.section, Number(id))
    }
    // У ряда остаётся собственная ширина и во время показа списка.
    // После перехода к коротким названиям кнопки сразу возвращаются.
    Row {
        id: tabsLine
        visible: bar.pane.editing && !bar.picker
        Layout.leftMargin: bar.pane.inset - Skin.space.compact
        spacing: bar.pane.phone ? 0 : Skin.space.panel
        Repeater {
            model: bar.tabs
            DeskButton {
                required property int index
                objectName: bar.pane.section === "sidebars" ? "customize-" + (index ? "right" : "left")
                    : "settingsTab-" + index
                height: bar.pane.tabsHeight
                text: bar.pane.book.tabTitle(bar.pane.section, index)
                font.pixelSize: bar.pane.phone ? Skin.text.body : Skin.text.label
                selected: bar.pane.tab === index
                ink: selected ? Skin.colors.accent : hovered ? Skin.colors.ink : Skin.colors.muted
                tabStyle: true
                flatStyle: true
                onClicked: bar.pane.go(bar.pane.section, index)
            }
        }
    }
    Separator {
        Layout.fillWidth: true
        Layout.leftMargin: bar.pane.inset
        Layout.rightMargin: bar.pane.inset
    }
}
