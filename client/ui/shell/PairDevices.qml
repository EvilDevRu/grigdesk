pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Shapes
import "../components"
import "../theme"

// На компьютере показан декоративный узор без данных приглашения.
// Экран второго устройства остаётся тёмным при любом оформлении окна.
Item {
    id: art
    required property bool tablet
    required property bool failed
    required property bool confirming
    objectName: "pairDevices"
    implicitWidth: Skin.sizes.pairingArtWidth
    implicitHeight: Skin.sizes.pairingArtHeight

    readonly property color accent: Skin.colors.accent
    readonly property color shine: Qt.tint(accent, Qt.alpha(Skin.colors.splashText, 0.66))
    readonly property color glass: Qt.darker(Skin.colors.splashBase, 1.65)
    readonly property color metal: Qt.tint(Skin.colors.splashBase, Qt.alpha(accent, 0.66))

    component Orbit: Shape {
        id: orbit
        anchors.centerIn: parent
        anchors.verticalCenterOffset: Skin.space.md
        preferredRendererType: Shape.CurveRenderer
        rotation: -18

        ShapePath {
            strokeColor: art.accent
            strokeWidth: Skin.sizes.border
            fillColor: "transparent"
            PathAngleArc {
                centerX: orbit.width / 2
                centerY: orbit.height / 2
                radiusX: orbit.width / 2
                radiusY: orbit.height / 2
                sweepAngle: 360
            }
        }
    }

    component Display: Rectangle {
        id: display
        property real bezel: 6

        gradient: Gradient {
            GradientStop {
                position: 0
                color: art.shine
            }
            GradientStop {
                position: 0.37
                color: art.metal
            }
            GradientStop {
                position: 1
                color: art.accent
            }
        }
        Rectangle {
            anchors.fill: parent
            anchors.margins: Skin.sizes.stroke
            radius: display.radius - Skin.sizes.stroke
            color: art.glass
        }
        Rectangle {
            anchors.fill: parent
            anchors.margins: display.bezel
            radius: display.radius - display.bezel / 2
            gradient: Gradient {
                GradientStop {
                    position: 0
                    color: Qt.tint(Skin.colors.splashBase, Qt.alpha(art.accent, 0.17))
                }
                GradientStop {
                    position: 0.64
                    color: art.glass
                }
                GradientStop {
                    position: 1
                    color: Qt.tint(art.glass, Qt.alpha(art.accent, 0.23))
                }
            }
        }
        Rectangle {
            anchors.horizontalCenter: parent.horizontalCenter
            y: display.bezel / 2
            width: Skin.sizes.mark
            height: width
            radius: width / 2
            color: art.metal
        }
    }

    Item {
        width: art.implicitWidth
        height: art.implicitHeight
        anchors.centerIn: parent
        scale: Math.min(art.width / width, art.height / height)

        Orbit {
            width: 376
            height: 202
            opacity: 0.14
        }
        Orbit {
            width: 340
            height: 158
            opacity: 0.32
        }
        Repeater {
            model: [Qt.point(36, 181), Qt.point(319, 59), Qt.point(315, 179)]
            Rectangle {
                required property point modelData
                x: modelData.x
                y: modelData.y
                width: Skin.sizes.dot
                height: width
                color: art.accent
                radius: width / 2
            }
        }
        Glyph {
            x: 90
            y: 34
            size: Skin.sizes.iconSmall
            ink: art.accent
            pathData: "M12 0Q12 12 24 12Q12 12 12 24Q12 12 0 12Q12 12 12 0Z"
            strokeWidth: 0
        }

        Display {
            x: art.tablet ? 50 : 62
            y: 62
            width: 228
            height: 142
            radius: width / 20

            Rectangle {
                visible: !art.failed && !art.confirming
                anchors.centerIn: parent
                width: 82
                height: width
                color: Qt.tint(Skin.colors.splashText, Qt.alpha(art.accent, 0.17))
                radius: width / 8

                Glyph {
                    anchors.centerIn: parent
                    size: 63
                    viewBox: "0 0 21 21"
                    ink: Skin.colors.splashBase
                    strokeWidth: 0
                    pathData: "M0 0h7v7H0zM1 1h5v5H1zM2 2h3v3H2zM14 0h7v7h-7zM15 1h5v5h-5z"
                        + "M16 2h3v3h-3zM0 14h7v7H0zM1 15h5v5H1zM2 16h3v3H2z"
                        + "M8 0h2v3H8zM11 1h2v2h-2zM9 4h3v2h-1v1H9zM8 5h1v3H8z"
                        + "M0 8h3v2H1v1H0zM4 8h4v1H4zM5 10h2v3H4v-1h1zM1 12h2v1H1z"
                        + "M9 9h3v2h-2v2H8v-2h1zM13 8h3v1h3v2h-4v-1h-2zM20 8h1v5h-1z"
                        + "M12 12h2v3h-2zM15 12h4v4h-4zM16 13h2v2h-2zM8 14h2v3H8z"
                        + "M10 16h4v2h-2v3h-2zM8 19h1v2H8zM15 17h2v2h3v2h-4v-1h-1zM19 16h2v2h-2z"
                }
            }
            Glyph {
                anchors.centerIn: parent
                visible: art.failed || art.confirming
                name: art.failed ? "alert" : "check"
                size: 58
                ink: art.failed ? Qt.lighter(Skin.colors.pending, Skin.colors.light ? 2 : 1) : art.shine
            }
        }
        Rectangle {
            x: art.tablet ? 33 : 45
            y: 199
            width: 262
            height: 10
            bottomLeftRadius: height
            bottomRightRadius: height
            gradient: Gradient {
                orientation: Gradient.Horizontal
                GradientStop {
                    position: 0
                    color: art.metal
                }
                GradientStop {
                    position: 0.07
                    color: art.shine
                }
                GradientStop {
                    position: 0.2
                    color: art.metal
                }
                GradientStop {
                    position: 0.54
                    color: art.shine
                }
                GradientStop {
                    position: 1
                    color: art.accent
                }
            }
            Rectangle {
                anchors.horizontalCenter: parent.horizontalCenter
                width: 50
                height: 5
                color: Skin.colors.splashBase
                bottomLeftRadius: height
                bottomRightRadius: height
            }
        }
        Display {
            x: art.tablet ? 228 : 240
            y: art.tablet ? 89 : 105
            width: art.tablet ? 102 : 66
            height: art.tablet ? 141 : 125
            radius: height / 10
            bezel: art.tablet ? 6 : 4

            GrigDeskMark {
                anchors.centerIn: parent
                ink: Skin.colors.light ? art.shine : art.accent
                width: art.tablet ? 50 : 40
                height: width
            }
            Rectangle {
                anchors.horizontalCenter: parent.horizontalCenter
                y: parent.height - Skin.space.row
                width: parent.width * 0.26
                height: Skin.sizes.emphasis
                color: art.shine
                radius: height / 2
            }
        }
    }
}
