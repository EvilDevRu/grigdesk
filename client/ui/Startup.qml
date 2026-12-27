pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "components"
import "services"
import "shell"
import "state"
import "theme"

QtObject {
    id: startup
    required property var options
    required property var reader
    readonly property Profile profile: DeviceProfile
    readonly property var welcomeLabels: options.catalogs[profile.prefs.language]
    property var workspace: null

    /**
     * Ни одна страница раздела не существует до подтверждения входа. Первую
     * загрузку направляем уже на выбранный компьютер, без запроса демо-данных.
     */
    function enter(port) {
        if (workspace) {
            workspace.connectTo(port)
            return
        }
        for (const queue of Object.values(options.readers)) {
            queue.usePort(port)
        }
        const source = Qt.createComponent("Main.qml")
        const props = Object.assign({}, options, {
            port: port,
            machines: machines
        })
        workspace = source.createObject(startup, props)
        if (!workspace) {
            console.error(source.errorString())
            Qt.exit(1)
            return
        }
        landing.hide()
        workspace.requestActivate()
    }

    property Computers machines: Computers {
        id: machines
        reader: startup.reader
        blocked: !!startup.workspace?.switchingBlocked
        dictating: !!startup.workspace?.dictating
        onActivated: port => startup.enter(port)
    }

    property Window landing: Window {
        id: landing
        readonly property bool mobilePairing: machines.hasScanner && machines.pairing
        objectName: "startupWindow"
        title: "GrigDesk"
        width: Skin.sizes.startupWidth
        height: Skin.sizes.startupHeight
        minimumWidth: Skin.limits.minimum
        minimumHeight: Skin.limits.minimumHeight
        color: Skin.colors.base

        WindowChrome {
            frame: landing
            visible: integrated && !splash.visible && !landing.mobilePairing
            labels: startup.welcomeLabels
            systemFrame: false
            barHeight: Skin.sizes.bar
        }

        Rectangle {
            visible: landing.mobilePairing && !splash.visible
            anchors.fill: parent
            gradient: Gradient {
                GradientStop {
                    position: 0
                    color: Qt.tint(Skin.colors.base, Qt.alpha(Skin.colors.accent, 0.09))
                }
                GradientStop {
                    position: 0.72
                    color: Skin.colors.base
                }
            }
        }
        ColumnLayout {
            anchors.fill: parent
            visible: !splash.visible
            spacing: 0

            Rectangle {
                visible: !landing.mobilePairing
                Layout.fillWidth: true
                implicitHeight: Skin.sizes.bar
                color: Skin.colors.rail

                RowLayout {
                    anchors.verticalCenter: parent.verticalCenter
                    anchors.left: parent.left
                    anchors.leftMargin: Skin.space.xl
                    spacing: Skin.space.lg
                    GrigDeskMark {
                        objectName: "startupMark"
                        Layout.preferredWidth: Skin.sizes.iconAction
                        Layout.preferredHeight: Skin.sizes.iconAction
                    }
                    Caption {
                        text: "GrigDesk"
                        font.pixelSize: Skin.text.brand
                        font.weight: Skin.text.bold
                    }
                }
            }
            Separator {
                visible: !landing.mobilePairing
                Layout.fillWidth: true
            }
            Flickable {
                id: body
                readonly property bool framed: landing.mobilePairing && width >= Skin.limits.pairingFrameWidth
                    && height >= Skin.limits.pairingFrameHeight
                readonly property int inset: framed ? Skin.space.gutter : 0
                objectName: "startupBody"
                Layout.fillWidth: true
                Layout.fillHeight: true
                clip: true
                contentWidth: width
                contentHeight: Math.max(height, form.implicitHeight + 2 * (Skin.space.section + inset))
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {}
                Rectangle {
                    visible: body.framed
                    anchors.fill: form
                    anchors.margins: -body.inset
                    radius: Skin.space.section
                    color: Skin.colors.base
                    border.color: Skin.colors.line
                }
                ColumnLayout {
                    id: form
                    x: (body.width - width) / 2
                    y: (body.contentHeight - height) / 2
                    width: landing.mobilePairing ? Math.min(380, body.width - 2 * Skin.space.section)
                        : Math.min(460, body.width - 2 * Skin.space.xl)
                    spacing: 0

                    PairComputer {
                        visible: startup.machines.pairing
                        shortScreen: body.height < Skin.limits.pairingShort
                        Layout.fillWidth: true
                        machines: startup.machines
                        labels: startup.welcomeLabels
                    }
                    StartupProblem {
                        visible: !startup.machines.pairing
                        Layout.fillWidth: true
                        machines: startup.machines
                        labels: startup.welcomeLabels
                    }
                }
            }
        }
        Splash {
            id: splash
            anchors.fill: parent
            visible: machines.loading || !!machines.current
            status: machines.current ? startup.welcomeLabels.openWorkspace
                : machines.waiting ? startup.welcomeLabels.startingServer
                : machines.target < 0 ? startup.welcomeLabels.connectingNow
                : startup.welcomeLabels.serverCheck
        }
        onClosing: event => {
            if (Skin.touch && machines.pairing && (machines.target || machines.preview)) {
                event.accepted = false
                machines.cancel()
            }
        }
    }

    Component.onCompleted: {
        // До входа используем тот же профиль, который затем получит рабочее окно.
        // После входа за предпросмотр и отмену оформления отвечает Main.qml.
        profile.restore(options.initialLanguage, options.forceLanguage)
        Skin.appearance = profile.prefs

        // Задаём координаты один раз до показа. После загрузки в том же окне
        // можно свободно перемещать и менять размер формы подключения.
        if (Qt.platform.os === "linux") {
            const screen = landing.Screen

            landing.x = screen.virtualX + Math.round((screen.width - landing.width) / 2)
            landing.y = screen.virtualY + Math.round((screen.height - landing.height) / 2)
        }

        landing.show()
        machines.start()
    }
}
