pragma ComponentBehavior: Bound
import QtQuick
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
        property bool mobile: Skin.touch
        readonly property url wordmark: Skin.colors.light ? "qrc:/splash/grigdesk-wordmark-graphite.svg"
            : "qrc:/splash/grigdesk-wordmark-light.svg"
        objectName: "startupWindow"
        title: Qt.application.displayName
        width: Skin.touch ? Screen.width : Skin.sizes.startupWidth
        height: Skin.touch ? Screen.height : Skin.sizes.startupHeight
        minimumWidth: Skin.touch ? 0 : Skin.limits.minimum
        minimumHeight: Skin.touch ? 0 : Skin.limits.minimumHeight
        color: Skin.colors.base

        Loader {
            anchors.fill: parent
            active: !startup.workspace || landing.visible
            sourceComponent: landing.mobile ? mobilePage : desktop
        }
        Component {
            id: mobilePage
            MobileStartup {
                machines: startup.machines
                labels: startup.welcomeLabels
                wordmark: landing.wordmark
            }
        }
        Component {
            id: desktop
            DesktopStartup {
                frame: landing
                machines: startup.machines
                labels: startup.welcomeLabels
                wordmark: landing.wordmark
            }
        }
        onClosing: event => {
            if (landing.mobile && machines.pairing && (machines.target || machines.preview)) {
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

        if (Skin.touch) {
            landing.showMaximized()
        } else {
            landing.show()
        }

        machines.start()
    }
}
