pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property BrowserSession session
    required property var labels
    readonly property var tab: session.tab
    readonly property bool manual: !!tab?.paused
    readonly property int pageEpoch: tab?.pageEpoch || 0
    spacing: Skin.space.md

    /**
     * Секреты и обычный текст идут прямо в выбранное поле страницы.
     * Черновик исчезает при отправке, смене вкладки и передаче агенту.
     */
    function insert() {
        if (field.text && session.send("type", {text: field.text})) {
            field.clear()
        }
    }

    Connections {
        target: view.session
        function onSelectedChanged() {
            field.clear()
        }
    }
    onManualChanged: field?.clear()
    onPageEpochChanged: field?.clear()
    onVisibleChanged: {
        if (!visible) {
            field?.clear()
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.tool
        Caption {
            Layout.fillWidth: true
            color: view.manual ? Skin.colors.pending : Skin.colors.ok
            text: view.tab?.busy ? view.labels.browserBusy
                : view.manual ? view.labels.browserHuman : view.labels.browserAgent
        }
        DeskButton {
            objectName: "browserTake"
            enabled: !view.session.busy && (!view.manual || !view.tab?.busy)
            text: view.manual ? view.labels.browserResume : view.labels.browserPause
            primary: view.manual
            onClicked: view.session.send(view.manual ? "resume" : "pause")
        }
        DeskButton {
            objectName: "browserClose"
            enabled: !view.session.busy
            flatStyle: true
            symbol: "close"
            description: view.labels.browserClose
            onClicked: view.session.send("close")
        }
    }
    Rectangle {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 100
        Layout.maximumHeight: picture.sourceSize.width > 0
            ? Math.max(100, view.width * picture.sourceSize.height / picture.sourceSize.width) : 380
        Layout.preferredHeight: Math.min(380, Layout.maximumHeight)
        color: Skin.colors.rail
        radius: Skin.radius.field
        Image {
            id: picture
            objectName: "browserFrame"
            anchors.fill: parent
            source: view.session.image
            fillMode: Image.PreserveAspectFit
            cache: false
            asynchronous: false
        }
        Caption {
            anchors.centerIn: parent
            visible: picture.status !== Image.Ready
            text: picture.status === Image.Error ? view.labels.invalid : view.labels.loading
            color: Skin.colors.muted
        }
        MouseArea {
            objectName: "browserCanvas"
            anchors.centerIn: parent
            width: picture.paintedWidth
            height: picture.paintedHeight
            enabled: view.session.canInput && picture.status === Image.Ready
            cursorShape: enabled ? Qt.PointingHandCursor : Qt.ArrowCursor
            onClicked: mouse => {
                view.session.send("click", {x: mouse.x / width, y: mouse.y / height})
            }
            onWheel: wheel => {
                view.session.send("scroll", {deltaY: wheel.angleDelta.y > 0 ? -360 : 360})
            }
        }
    }
    Caption {
        visible: view.manual
        Layout.fillWidth: true
        text: view.labels.browserInputHint
        font.pixelSize: Skin.text.caption
        color: Skin.colors.muted
        wrapMode: Text.Wrap
    }
    RowLayout {
        visible: view.manual
        Layout.fillWidth: true
        Search {
            id: field
            objectName: "browserInput"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            maximumLength: 10000
            enabled: !!view.session.frameId
            echoMode: TextInput.Password
            inputMethodHints: Qt.ImhSensitiveData | Qt.ImhNoPredictiveText | Qt.ImhNoAutoUppercase
            searchIcon: false
            placeholderText: view.labels.browserInput
            clearLabel: view.labels.clear
            onAccepted: view.insert()
        }
        DeskButton {
            objectName: "browserInsert"
            symbol: "up"
            primary: true
            description: view.labels.browserInsert
            enabled: !!field.text && view.session.canInput
            onClicked: view.insert()
        }
    }
    RowLayout {
        visible: view.manual
        enabled: view.session.canInput
        spacing: Skin.space.tiny
        Layout.fillWidth: true
        Repeater {
            model: ["Tab", "Enter", "Backspace", "Control+a"]
            delegate: DeskButton {
                required property string modelData
                text: modelData === "Backspace" ? "⌫" : modelData === "Control+a" ? "Ctrl+A" : modelData
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                onClicked: view.session.send("key", {key: modelData})
            }
        }
    }
}
