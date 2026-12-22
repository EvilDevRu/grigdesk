pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"
import "../../services"

ColumnLayout {
    id: side
    required property var pane
    readonly property var labels: pane.labels
    readonly property var book: pane.book
    readonly property bool results: pane.phone && pane.searching

    spacing: 0

    function focusSearch() {
        search.forceActiveFocus()
        search.selectAll()
    }

    component Entry: AbstractButton {
        id: button
        required property var row
        readonly property string key: row[0]
        readonly property bool selected: side.pane.editing && side.pane.section === key
        readonly property bool changed: side.pane.session.edits.some(edit => edit.section === key)
        objectName: "section-" + key
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        implicitHeight: Skin.touch ? Skin.sizes.menuItem : Skin.sizes.button + Skin.space.xs
        Accessible.name: side.book.title(key)
        Accessible.checked: selected
        onClicked: side.pane.go(key)
        background: ActionSurface {
            control: button
            selected: button.selected
            radius: Skin.radius.lg
        }
        contentItem: RowLayout {
            spacing: Skin.space.lg
            Glyph {
                Layout.leftMargin: Skin.space.panel
                name: button.row[2]
                ink: button.selected ? Skin.colors.accent : Skin.colors.muted
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: button.Accessible.name
                font.pixelSize: Skin.text.label
                font.weight: button.selected ? Skin.text.strong : Skin.text.regular
                color: button.selected ? Skin.colors.accent : Skin.colors.ink
            }
            Dot {
                visible: button.changed || button.key === "connection" && side.pane.desk.localMode
                Layout.rightMargin: Skin.space.panel
                color: button.changed ? Skin.colors.accent : side.pane.desk.connected
                    ? Skin.colors.ok : Skin.colors.warn
            }
            Caption {
                visible: button.key === "about"
                Layout.rightMargin: Skin.space.lg
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
                text: Qt.application.version
            }
        }
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.sheet
        Layout.rightMargin: Skin.space.lg
        Layout.preferredHeight: side.pane.titleHeight
        spacing: Skin.space.lg
        Image {
            source: "qrc:/icon.png"
            sourceSize: Qt.size(76, 76)
            Layout.preferredWidth: Skin.sizes.machineIcon
            Layout.preferredHeight: Skin.sizes.machineIcon
        }
        Caption {
            Layout.fillWidth: true
            text: side.labels.settings
            font.pixelSize: Skin.text.dialogTitle
            font.weight: Skin.text.strong
        }
        DeskButton {
            visible: side.pane.phone
            symbol: "close"
            description: side.labels.prefClose
            flatStyle: true
            onClicked: side.pane.requestClose()
        }
    }
    Search {
        id: search
        objectName: "settingsSearch"
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.xl
        Layout.rightMargin: Skin.space.xl
        Layout.topMargin: side.pane.tabInset
        Layout.bottomMargin: Layout.topMargin
        clearLabel: side.labels.clear
        placeholderText: side.labels.settingsFind
        text: side.pane.query
        onTextChanged: {
            if (side.pane.query !== text) {
                side.pane.query = text
                side.pane.review = false
            }
        }
        Caption {
            visible: !Skin.touch && !search.activeFocus && !search.text
                    && search.width >= Skin.sizes.choiceWidth
            anchors.right: parent.right
            anchors.rightMargin: Skin.space.md
            anchors.verticalCenter: parent.verticalCenter
            text: Commands.display("find", false)
            color: Skin.colors.muted
            font.pixelSize: Skin.text.meta
        }
    }
    Flickable {
        id: viewport
        Layout.fillWidth: true
        Layout.fillHeight: true
        contentWidth: width
        contentHeight: list.implicitHeight + Skin.space.md
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        Connections {
            target: side.pane
            function onQueryChanged() {
                if (side.pane.phone) {
                    viewport.contentY = 0
                }
            }
        }
        ColumnLayout {
            id: list
            width: viewport.width - 2 * x
            x: Skin.space.lg
            spacing: Skin.space.hairline

            Repeater {
                model: side.results ? [] : [side.book.local, side.book.remote]
                ColumnLayout {
                    id: group
                    required property int index
                    required property var modelData
                    Layout.fillWidth: true
                    spacing: Skin.space.hairline

                    Caption {
                        Layout.topMargin: Skin.space.xl
                        Layout.leftMargin: Skin.space.panel
                        Layout.bottomMargin: Skin.space.md
                        font.letterSpacing: Skin.text.tracking
                        font.pixelSize: Skin.text.meta
                        font.weight: Skin.text.strong
                        color: Skin.colors.muted
                        text: (group.index ? side.labels.prefServer : side.labels.prefDevice).toUpperCase()
                    }
                    Repeater {
                        model: group.modelData
                        Entry {
                            required property var modelData
                            row: modelData
                        }
                    }
                }
            }
            Loader {
                active: side.results
                visible: active
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                sourceComponent: SettingsResults { pane: side.pane }
            }
        }
    }
    Separator {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.xl
        Layout.rightMargin: Skin.space.xl
    }
    Entry {
        row: side.book.about
        Layout.leftMargin: Skin.space.lg
        Layout.rightMargin: Skin.space.lg
        Layout.topMargin: (side.pane.footerHeight - implicitHeight) / 2
        Layout.bottomMargin: Layout.topMargin
    }
}
