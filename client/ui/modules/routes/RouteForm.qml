pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

// Одинаковая область прокрутки у проверки, редактора и запуска.
// Действие остаётся внизу даже при открытой экранной клавиатуре.
Item {
    id: form
    required property var panel
    required property string heading
    readonly property var labels: panel.labels
    readonly property var view: panel.view
    readonly property var feed: panel.feed
    readonly property bool narrow: width < Skin.limits.pipelineShort
    readonly property int inset: narrow ? Skin.space.xl : Skin.space.section
    readonly property real available: Math.max(0, Math.min(width - 2 * inset, Skin.sizes.routeContent))
    property string description: ""
    property string submitText: ""
    property string submitIcon: "check"
    property string submitName: "route-submit"
    property bool allowed: true
    property string cancelText: labels.cancel
    property alias fields: body.data
    signal accepted()

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            contentHeight: body.y + body.implicitHeight + form.inset
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: body
                width: form.available
                x: Math.round((scroll.width - width) / 2)
                y: form.inset
                spacing: Skin.space.lg
                Caption {
                    objectName: "route-form-title"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: form.heading
                    font.pixelSize: form.narrow ? Skin.text.panelTitle : Skin.text.resourceValue
                    font.weight: Skin.text.bold
                    wrapMode: Text.Wrap
                }
                Paragraph {
                    visible: !!text
                    text: form.description
                }
            }
        }
        Separator { Layout.fillWidth: true }
        RowLayout {
            Layout.alignment: Qt.AlignHCenter
            Layout.preferredWidth: form.available
            Layout.topMargin: Skin.space.md
            Layout.bottomMargin: form.inset
            spacing: Skin.space.md
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "route-cancel"
                Layout.minimumWidth: 0
                text: form.cancelText
                flatStyle: true
                enabled: !form.feed.session.running
                onClicked: form.panel.goBack()
            }
            DeskButton {
                objectName: form.submitName
                visible: !!text
                Layout.minimumWidth: 0
                symbol: form.submitIcon
                text: form.submitText
                primary: true
                enabled: form.allowed && !form.feed.busy
                onClicked: form.accepted()
            }
        }
    }
}
