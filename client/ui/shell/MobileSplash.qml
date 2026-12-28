pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../theme"

Item {
    id: splash
    required property url wordmark
    required property string status
    objectName: "mobileSplash"

    readonly property bool landscape: width > height
    readonly property bool shown: visible && !!Window.window?.visible
    property bool revealed: false
    property real progress: revealed ? 1 : 0

    // Отложена только прорисовка второго кадра. Готовность компьютера,
    // приглашение или ошибка сразу заменяют заставку вместе с таймером.
    Timer {
        running: splash.shown && !splash.revealed
        interval: Skin.motion.startupDelay
        onTriggered: splash.revealed = true
    }
    Behavior on progress {
        NumberAnimation {
            duration: Skin.motion.feedback * 3
            easing.type: Easing.OutCubic
        }
    }

    Loader {
        active: splash.revealed
        opacity: splash.progress
        width: splash.width
        height: splash.height * 0.43
        y: splash.height * 0.45
        sourceComponent: Component {
            StartupWaves {
                moving: splash.shown
            }
        }
    }

    GrigDeskMark {
        objectName: "startupMark"
        anchors.centerIn: parent
        anchors.alignWhenCentered: false
        anchors.verticalCenterOffset: -splash.height * splash.progress * (splash.landscape ? 0.15 : 0.1)
        width: Math.min(Skin.sizes.startupLogo, splash.width * 0.28, splash.height * 0.19)
        height: width
    }
    StartupWordmark {
        visible: splash.revealed
        source: visible ? splash.wordmark : ""
        opacity: splash.progress
        anchors.centerIn: parent
        anchors.verticalCenterOffset: splash.height * 0.01
        width: Math.min(Skin.sizes.startupLogo * 2, splash.width * 0.51, splash.height * 0.39)
    }
    RowLayout {
        id: row
        anchors.horizontalCenter: parent.horizontalCenter
        y: Math.min(splash.height * 0.89 - height / 2, splash.height - height - Skin.space.md)
        width: Math.max(0, Math.min(implicitWidth, splash.width - 2 * Skin.space.section))
        spacing: Skin.space.md
        visible: splash.revealed
        opacity: splash.progress

        Glyph {
            objectName: "startupSpinner"
            name: "loader"
            ink: Skin.colors.accent
            size: Skin.sizes.iconAction
            RotationAnimation on rotation {
                running: row.visible && splash.shown && Skin.motion.spin > 0
                duration: Skin.motion.spin
                from: 0
                to: 360
                loops: Animation.Infinite
            }
        }
        Caption {
            objectName: "startupStatus"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: splash.status
            color: Skin.colors.soft
            font.pixelSize: Skin.text.brand
        }
    }
}
