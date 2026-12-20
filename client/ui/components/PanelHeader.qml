pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../theme"

RowLayout {
    id: pane
    required property var host
    required property real inset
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

    Layout.preferredHeight: Skin.sizes.heading - 6
    Layout.rightMargin: Math.max(0, pane.host.frameInset
        - inset + Skin.space.md)
    spacing: Skin.space.hairline
    DeskButton {
        objectName: pane.prefix + "back"
        symbol: "back"
        flatStyle: true
        visible: pane.hasBack
        description: pane.labels.panelBack
        onClicked: pane.back()
    }
    Glyph {
        visible: !pane.dock
        name: pane.entry?.symbol || ""
        ink: Skin.colors.accent
        Layout.rightMargin: Skin.space.xs
        size: Skin.sizes.iconTitle
    }
    Caption {
        Layout.fillWidth: true
        text: pane.title
        font.pixelSize: Skin.text.panelTitle
        fontSizeMode: pane.hasBack ? Text.Fit : Text.FixedSize
        minimumPixelSize: Skin.text.label
        font.weight: Skin.text.strong
        wrapMode: pane.hasBack ? Text.WordWrap : Text.Wrap
        maximumLineCount: 2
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
