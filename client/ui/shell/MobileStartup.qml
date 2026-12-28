pragma ComponentBehavior: Bound
import QtQuick
import "../state"
import "../theme"

Rectangle {
    id: page
    required property Computers machines
    required property var labels
    required property url wordmark

    readonly property bool loading: machines.loading || !!machines.current
    readonly property color accent: Skin.colors.accent
    readonly property color base: Skin.colors.base
    readonly property color glow: Qt.hsla(Math.max(0, accent.hslHue), accent.hslSaturation, 0.58,
        Skin.colors.oled ? 0.045 : 0.14)

    gradient: Gradient {
        GradientStop {
            position: 0
            color: page.base
        }
        GradientStop {
            position: 0.47
            color: Qt.tint(page.base, page.glow)
        }
        GradientStop {
            position: 1
            color: page.base
        }
    }

    // У кромки экрана остаётся только фон. При повороте или в разделённом
    // окне Android обновляет отступы без пересоздания формы и предпросмотра.
    Loader {
        anchors.fill: parent
        anchors.leftMargin: page.SafeArea.margins.left
        anchors.rightMargin: page.SafeArea.margins.right
        anchors.topMargin: page.SafeArea.margins.top
        anchors.bottomMargin: page.SafeArea.margins.bottom
        sourceComponent: page.loading ? progress : connection
    }

    Component {
        id: progress
        MobileSplash {
            wordmark: page.wordmark
            status: {
                if (page.machines.current) {
                    return page.labels.openWorkspace
                }
                if (page.machines.waiting) {
                    return page.labels.startingServer
                }
                if (page.machines.target >= 0) {
                    return page.labels.serverCheck
                }

                const name = page.machines.computer(page.machines.target)?.name

                return name ? page.labels.connectingTo.replace("{name}", () => name)
                    : page.labels.connectingNow
            }
        }
    }
    Component {
        id: connection
        MobileConnection {
            wordmark: page.wordmark
            machines: page.machines
            labels: page.labels
        }
    }
}
