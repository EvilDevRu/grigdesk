pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: bar
    required property var pane
    readonly property var feed: pane.feed
    readonly property var labels: pane.labels
    readonly property var names: feed.available.filter(name => name !== "runners")
    readonly property bool compact: pane.small || width < Skin.limits.pipelineResult
    readonly property int inset: pane.small ? Skin.space.md : pane.headingInset
    readonly property var icons: ({
        result: "file",
        changes: "changes",
        journal: "history",
        arbiter: "scales",
        runners: "options"
    })

    color: Skin.colors.side
    implicitHeight: compact || pane.shortView ? Skin.sizes.shortRow : Skin.sizes.pipelineTabs

    // Бейдж появляется вместе с ответом на запрос файлов. Соседние кнопки
    // остаются под указателем при любом числе файлов до четырёх цифр.
    Badge {
        id: reserve
        visible: false
        labelText: "8888"
    }

    component Tab: ListTab {
        required property string rowData
        readonly property bool pinned: rowData === "runners"
        readonly property bool changes: rowData === "changes"
        readonly property int files: bar.feed.diff?.files?.length || 0
        objectName: "pipeline-tab-" + rowData
        compact: bar.compact
        filled: true
        hoverColor: "transparent"
        inset: pinned && compact ? Skin.space.lg : compact ? Skin.space.xs : Skin.space.xl
        title: pinned && compact ? "" : bar.pane.fmt.tabs[rowData]
        symbol: !compact || pinned || rowData === "arbiter" ? bar.icons[rowData] : ""
        number: changes && files ? files : -1
        numberWidth: changes ? Math.ceil(reserve.implicitWidth) + Skin.space.xs : 0
        chosen: bar.feed.tab === rowData
        onClicked: bar.feed.show(rowData)
    }

    RowLayout {
        anchors.fill: parent
        anchors.leftMargin: bar.inset
        anchors.rightMargin: bar.inset
        spacing: bar.compact ? Skin.space.xs : Skin.space.md

        Flickable {
            id: holder
            property Tab keyboardTab: null
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            contentWidth: tabs.width
            contentHeight: height
            boundsBehavior: Flickable.StopAtBounds
            flickableDirection: Flickable.HorizontalFlick
            clip: true
            ScrollBar.horizontal: StripBar {
                policy: holder.moving ? ScrollBar.AsNeeded : ScrollBar.AlwaysOff
            }

            // Сужение окна и переключение с клавиатуры не должны обрезать
            // подпись. Видимые вкладки оставляем на прежнем месте.
            function reveal() {
                const index = bar.names.indexOf(bar.feed.tab)
                const tab = keyboardTab?.visualFocus ? keyboardTab : buttons.itemAt(index)

                if (!tab || !width) {
                    return
                }

                const left = Math.min(tab.x, Math.max(contentX, tab.x + tab.width - width))

                contentX = Math.max(0, Math.min(left, contentWidth - width))
            }

            onWidthChanged: Qt.callLater(reveal)
            onContentWidthChanged: Qt.callLater(reveal)

            Row {
                id: tabs
                height: parent.height
                spacing: bar.compact ? Skin.space.micro : Skin.space.md
                Repeater {
                    id: buttons
                    model: SnapshotModel {
                        rows: bar.names
                        keyFor: name => name
                    }
                    Tab {
                        id: entry
                        height: tabs.height
                        onChosenChanged: Qt.callLater(holder.reveal)
                        onVisualFocusChanged: {
                            if (visualFocus) {
                                holder.keyboardTab = entry
                                Qt.callLater(holder.reveal)
                            }
                        }
                    }
                }
            }
        }
        Tab {
            rowData: "runners"
            visible: bar.feed.available.includes(rowData)
            Layout.fillHeight: true
            Accessible.name: bar.labels.pipeRunnerTab
            ToolTip.visible: hovered
            ToolTip.delay: Skin.motion.hint
            ToolTip.text: bar.labels.pipeRunnerTab
        }
    }
}
