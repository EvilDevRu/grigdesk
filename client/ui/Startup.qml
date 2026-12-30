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
     * Ноль доступен только по кнопке примера. Демо получает тот же набор
     * очередей, но без профилей машин, пути черновиков и управления сервером.
     */
    function enter(port) {
        if (Qt.platform.os === "android") {
            reader.syncWidget(profile.prefs.language, true)
        }
        if (workspace) {
            workspace.connectTo(port)
            return
        }
        for (const queue of Object.values(options.readers)) {
            queue.usePort(port)
        }
        const source = Qt.createComponent("Main.qml")
        const session = port ? { port, machines } : {
            port: 0,
            width: landing.width,
            height: landing.height,
            exitReader: null,
            draftLocation: "",
            returnToPairing: startup.leave
        }
        const props = Object.assign({}, options, session)
        workspace = source.createObject(startup, props)
        if (!workspace) {
            console.error(source.errorString())
            Qt.exit(1)
            return
        }
        landing.hide()
        workspace.requestActivate()
    }

    /**
     * Сначала показываем форму, чтобы закрытие последнего окна не завершило
     * процесс. Поздние ответы не должны попасть в следующую сессию.
     */
    function leave() {
        if (Qt.platform.os === "android") {
            reader.syncWidget(profile.prefs.language, true)
        }
        landing.show()
        workspace.hide()
        workspace.destroy()
        workspace = null

        for (const queue of Object.values(options.readers)) {
            queue.reset()
        }
        landing.requestActivate()
    }

    property Computers machines: Computers {
        id: machines
        reader: startup.reader
        blocked: !!startup.workspace?.switchingBlocked || !!exitDialog.phase
        dictating: !!startup.workspace?.dictating
        onActivated: port => startup.enter(port)

        onDisconnected: startup.leave()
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
                language: startup.profile.prefs.language
                machines: startup.machines
                labels: startup.welcomeLabels
                wordmark: landing.wordmark
                onDemoRequested: {
                    if (!startup.workspace && machines.canChange && machines.pairing && !machines.current
                            && !machines.target && !machines.preview && !machines.removing) {
                        startup.enter(0)
                    }
                }
            }
        }
        Component {
            id: desktop
            DesktopStartup {
                frame: landing
                machines: startup.machines
                labels: startup.welcomeLabels
                wordmark: landing.wordmark
                systemFrame: startup.profile.prefs.systemFrame
            }
        }
        // При выходе Qt закрывает и скрытое окно запуска. Пока есть рабочее окно,
        // проверку ведёт оно. После отключения очередь возвращается окну запуска.
        property bool exitApproved: false
        ExitDialog {
            id: exitDialog
            reader: startup.workspace ? null : startup.options.exitReader
            labels: startup.welcomeLabels
            onAccepted: {
                landing.exitApproved = true
                landing.close()
            }
        }
        onClosing: event => {
            if (exitDialog.reader && !landing.exitApproved && machines.ownsServer
                    && Qt.platform.os !== "android") {
                event.accepted = false
                exitDialog.begin()
                return
            }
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
