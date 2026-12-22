pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../theme"

Item {
    id: pane
    required property var host
    property bool reloadable: true
    property bool busy: false
    property bool hasBack: false
    property string title: entry?.title || ""
    readonly property var nav: host.nav
    readonly property var labels: nav.labels
    readonly property var entry: host.entry
    readonly property bool dock: host.dock
    readonly property string prefix: dock ? "dock-" : "section-"
    signal back()
    signal reloadPage()

    // Шапка занимает всю ширину панели, в том числе у узких форм.
    // Перенос названия не должен сдвигать поиск или кнопки окна.
    width: parent.width
    height: Skin.sizes.heading

    RowLayout {
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.leftMargin: pane.hasBack ? Skin.space.md : Skin.space.pageInset
        anchors.rightMargin: pane.host.frameInset + Skin.space.md
        height: Skin.sizes.headingRow
        spacing: Skin.space.hairline

        DeskButton {
            objectName: pane.prefix + "back"
            symbol: "back"
            flatStyle: true
            visible: pane.hasBack
            description: pane.labels.panelBack
            onClicked: pane.back()
        }
        PanelTitle {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            symbol: pane.dock || pane.hasBack ? "" : pane.entry?.symbol || ""
            title: pane.title
            compact: pane.dock || pane.width < Skin.limits.phone
            multiline: true
        }
        DeskButton {
            objectName: pane.prefix + "refresh"
            flatStyle: true
            visible: pane.reloadable
            symbol: "refresh"
            description: pane.labels.reload
            enabled: !pane.busy && !pane.nav.loading
            onClicked: pane.reloadPage()
        }
        PanelActions {
            host: pane.host
        }
    }
    Separator {
        anchors.bottom: parent.bottom
        width: parent.width
    }
}
