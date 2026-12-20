pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: message
    required property var desk
    required property Pages pages
    required property int index
    required property string role
    required property string text
    required property string files
    required property string tools
    required property string actualModel
    required property string effort
    required property double sentAt
    required property bool hit
    readonly property bool mine: role === "user"
    readonly property bool rich: !mine && role === "assistant"
        && prefs.markdown && /[*#_`]|\n|\[/.test(text)
    readonly property var prefs: desk.appearance
    readonly property var labels: desk.labels
    readonly property string dateKey: desk.day(sentAt)
    readonly property bool stamp: !!sentAt && prefs.time
    readonly property bool newDay: stamp && (index === 0 || Qt.formatDate(new Date(sentAt), "yyyyMMdd")
        !== Qt.formatDate(new Date(pages.get(index - 1)?.sentAt || 0), "yyyyMMdd"))
    readonly property bool latest: index === pages.count - 1
    height: bubble.height + (newDay ? 44 : 0)

    HoverHandler { id: hover }
    RowLayout {
        width: parent.width
        visible: message.newDay
        spacing: 15
        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 1
            color: Skin.line
        }
        Caption {
            text: message.dateKey === "earlier" ? Qt.formatDate(new Date(message.sentAt), "dd.MM.yyyy")
                : message.labels[message.dateKey]
            color: Skin.muted
            font.pixelSize: 12
        }
        Rectangle {
            Layout.fillWidth: true
            implicitHeight: 1
            color: Skin.line
        }
    }
    Rectangle {
        id: bubble
        y: message.newDay ? 44 : 0
        anchors.right: parent.right
        anchors.rightMargin: 3
        width: message.mine ? Math.min(message.width * 0.88, message.width - 39,
            Math.max(100, body.implicitWidth,
            filesText.implicitWidth) + 36 + (time.visible ? time.implicitWidth + 14 : 0)) : message.width - 3
        height: block.implicitHeight + (message.mine ? 24 : 6)
        radius: 15
        color: message.mine ? Skin.bubble : "transparent"
        border.color: message.hit ? Skin.accent : "transparent"

        ColumnLayout {
            id: block
            anchors.centerIn: parent
            width: parent.width - (message.mine ? 32 : 12)
            spacing: 9 + Skin.step * 2
            RowLayout {
                visible: !message.mine
                Layout.fillWidth: true
                spacing: 9
                Rectangle {
                    implicitWidth: 24
                    implicitHeight: 24
                    color: Skin.active
                    radius: 7
                    Glyph {
                        anchors.centerIn: parent
                        name: "spark"
                        ink: Skin.accent
                        size: 16
                    }
                }
                Caption {
                    Layout.maximumWidth: block.width * 0.58
                    text: message.actualModel || message.desk.selected?.modelRef?.provider
                        || message.labels.assistant
                    color: message.role === "error" ? Skin.warn : Skin.ink
                    font.pixelSize: 14
                    font.weight: Font.DemiBold
                }
                Caption {
                    visible: message.stamp
                    text: Qt.formatDateTime(new Date(message.sentAt), "hh:mm")
                    color: Skin.muted
                    font.pixelSize: 12
                }
                Item { Layout.fillWidth: true }
            }
            Caption {
                Layout.fillWidth: true
                visible: !!message.tools
                text: message.tools
                color: Skin.muted
                font.pixelSize: 12
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: 14
                TextEdit {
                    id: body
                    Layout.fillWidth: true
                    font.pixelSize: message.prefs.size
                    color: Skin.ink
                    readOnly: true
                    selectByMouse: true
                    wrapMode: TextEdit.Wrap
                    selectionColor: Skin.accent
                    selectedTextColor: Skin.onAccent
                    textFormat: message.rich ? TextEdit.RichText : TextEdit.PlainText
                    text: message.rich ? message.desk.readers.history.markdown(message.text,
                        message.prefs.size) : message.text || message.labels.empty
                }
                Caption {
                    id: time
                    visible: message.mine && message.stamp
                    Layout.alignment: Qt.AlignBottom
                    text: Qt.formatDateTime(new Date(message.sentAt), "hh:mm")
                    color: Skin.soft
                    font.pixelSize: 11
                }
            }
            Caption {
                id: filesText
                Layout.fillWidth: true
                visible: !!message.files
                text: message.files
                color: Skin.accent
                wrapMode: Text.Wrap
            }
            CopyAction {
                visible: !message.mine && message.latest
                text: copied.running ? message.labels.copied : message.labels.copy
                font.pixelSize: 12
            }
        }
        CopyAction {
            visible: message.mine || !message.latest
            opacity: hover.hovered || Skin.touch || visualFocus || copied.running ? 1 : 0
            x: message.mine ? -width - 1 : parent.width - width - 8
            y: message.mine ? (parent.height - height) / 2 : 1
        }
    }
    Timer {
        id: copied
        interval: 1300
    }
    component CopyAction: DeskButton {
        flatStyle: true
        implicitHeight: Skin.touch ? 36 : 25
        symbol: copied.running ? "check" : "copy"
        iconSize: 15
        description: message.labels.copy
        onClicked: {
            message.desk.readers.history.copy(message.text)
            copied.restart()
        }
    }
}
