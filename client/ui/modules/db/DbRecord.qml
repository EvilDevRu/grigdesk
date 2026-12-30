pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: details
    required property var pane
    required property var names
    required property var record
    property bool header: true
    signal close()

    RowLayout {
        visible: details.header
        DeskButton {
            objectName: details.header ? "db-field-back" : ""
            flatStyle: true
            symbol: "back"
            description: details.pane.labels.panelBack
            onClicked: details.close()
        }
        Caption {
            Layout.fillWidth: true
            text: details.pane.labels.dbRow.replace("{number}", details.record?.number || "")
            font.weight: Skin.text.strong
            font.pixelSize: Skin.text.label
        }
    }
    ListView {
        id: fields
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        model: details.record ? details.names : []
        ScrollBar.vertical: ScrollBar {}
        delegate: ColumnLayout {
            id: row
            required property string modelData
            required property int index
            readonly property var value: details.record?.cells[index]
            width: fields.width - Skin.space.md
            spacing: Skin.space.xs
            RowLayout {
                Caption {
                    text: row.modelData
                    Layout.fillWidth: true
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                DeskButton {
                    symbol: "copy"
                    description: details.pane.labels.copy
                    flatStyle: true
                    enabled: row.value != null
                    onClicked: details.pane.host.reader.copy(row.value)
                }
            }
            DbText {
                text: row.value == null ? "NULL" : row.value
                color: row.value == null ? Skin.colors.muted : Skin.colors.ink
            }
            Separator {
                Layout.fillWidth: true
                Layout.topMargin: Skin.space.sm
            }
        }
    }
}
