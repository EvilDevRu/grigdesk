pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Shapes
import "../components"
import "../theme"

// Иллюстрация на экране первого входа. Условный узор на телефоне
// не содержит данных подключения и не является настоящим приглашением.
Item {
    id: art
    implicitWidth: Skin.sizes.pairingArtWidth
    implicitHeight: Skin.sizes.pairingArtHeight

    component Spark: Shape {
        id: spark
        property color ink: Skin.colors.ok
        preferredRendererType: Shape.CurveRenderer
        width: 14
        height: 14
        ShapePath {
            strokeWidth: -1
            fillColor: spark.ink
            PathSvg {
                path: "M7 0Q7 7 14 7Q7 7 7 14Q7 7 0 7Q7 7 7 0Z"
            }
        }
    }

    Item {
        width: art.implicitWidth
        height: art.implicitHeight
        anchors.centerIn: parent
        scale: Math.min(art.width / width, art.height / height)

        Repeater {
            model: 3
            Rectangle {
                required property int index
                anchors.centerIn: parent
                width: art.implicitHeight - index * 36
                height: width
                radius: width / 2
                color: Qt.alpha(Skin.colors.accent, 0.035)
                border.color: Qt.alpha(Skin.colors.accent, 0.1)
            }
        }

        Spark {
            x: 28
            y: 58
        }
        Spark {
            x: 221
            y: 26
            scale: 1.15
            ink: Skin.colors.accent
        }
        Spark {
            x: 248
            y: 111
            scale: 0.72
        }
        Rectangle {
            x: 51
            y: 41
            width: 156
            height: 102
            radius: Skin.radius.notice
            color: MarkGeometry.faceColor
            border.color: Skin.colors.accent
            border.width: Skin.sizes.border * 2

            Rectangle {
                anchors.fill: parent
                anchors.margins: Skin.space.compact
                radius: Skin.radius.sm
                gradient: Gradient {
                    GradientStop {
                        position: 0
                        color: Qt.tint(MarkGeometry.faceColor, Qt.alpha(Skin.colors.accent, 0.37))
                    }
                    GradientStop {
                        position: 1
                        color: MarkGeometry.faceColor
                    }
                }
                GrigDeskMark {
                    anchors.centerIn: parent
                    width: 64
                    height: width
                }
            }
        }
        Rectangle {
            x: 36
            y: 138
            width: 186
            height: 10
            radius: Math.min(height / 2, Skin.radius.sm)
            color: Skin.colors.accent
            Rectangle {
                anchors.horizontalCenter: parent.horizontalCenter
                width: 34
                height: 4
                radius: Skin.radius.mark
                color: MarkGeometry.faceColor
            }
        }
        Rectangle {
            x: 177
            y: 67
            width: 54
            height: 94
            radius: Skin.radius.notice
            rotation: 8
            color: MarkGeometry.faceColor
            border.color: Skin.colors.accents[2]
            border.width: Skin.sizes.border * 2
            Rectangle {
                anchors.horizontalCenter: parent.horizontalCenter
                y: 8
                width: 14
                height: 3
                radius: Skin.radius.mark
                color: MarkGeometry.letterColor
            }
            Glyph {
                anchors.centerIn: parent
                name: "qr"
                size: 37
                ink: MarkGeometry.letterColor
            }
            Rectangle {
                anchors.centerIn: parent
                width: 42
                height: 2
                color: Skin.colors.avatars[3]
            }
        }
    }
}
