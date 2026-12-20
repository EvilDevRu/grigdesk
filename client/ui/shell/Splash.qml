pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../theme"

Rectangle {
    id: splash
    required property string status
    objectName: "splash"
    color: Skin.colors.splashBase

    // Фон и надпись повторяют холст desktop/assets/splash. При изменении
    // пропорций окна надпись и индикатор остаются внутри изображения.
    Item {
        id: stage
        anchors.centerIn: parent
        width: Math.min(parent.width, parent.height * 1.5)
        height: width * 2 / 3

        Image {
            anchors.fill: parent
            source: "qrc:/splash/background.png"
            mipmap: true
        }
        Image {
            id: wordmark
            objectName: "wordmark"
            x: stage.width * 0.06
            y: stage.height * 0.12 + (1 - opacity) * Skin.space.sm
            width: stage.width * 0.4
            height: width * 256 / 2488
            source: "qrc:/splash/wordmark.svg"
            mipmap: true
            sourceSize.width: Math.ceil(3 * width * Screen.devicePixelRatio)
            NumberAnimation on opacity {
                from: 0
                to: 1
                duration: Skin.motion.wordmark
                easing.type: Easing.BezierSpline
                easing.bezierCurve: [0.22, 1, 0.36, 1, 1, 1]
            }
        }
        RowLayout {
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            anchors.margins: Skin.space.section
            spacing: Skin.space.row

            Dot {
                id: indicator
                color: Skin.colors.splashDot
                SequentialAnimation on opacity {
                    running: splash.visible && !!splash.Window.window?.visible
                        && Skin.motion.feedback > 0
                    loops: Animation.Infinite
                    NumberAnimation {
                        from: 0.45
                        to: 1
                        duration: Skin.motion.pulse
                        easing.type: Easing.InOutSine
                    }
                    NumberAnimation {
                        from: 1
                        to: 0.45
                        duration: Skin.motion.pulse
                        easing.type: Easing.InOutSine
                    }
                }
            }
            Caption {
                objectName: "startupStatus"
                Layout.fillWidth: true
                text: splash.status
                color: Skin.colors.splashText
                font.pixelSize: Skin.text.label
                style: Text.Raised
                styleColor: Skin.colors.splashBase
            }
        }
    }
}
