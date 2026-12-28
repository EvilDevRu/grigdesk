pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"

SettingsDialog {
    id: login

    property string provider: ""
    property string service: ""
    property string attempt: ""
    property string link: ""
    property bool ready: false
    property bool copied: false
    property var cancellation: null

    title: labels.prefProfileLogin + " · " + service
    verb: ready ? labels.prefQuotaSave : ""
    reject: actions.error ? labels.close : labels.cancel
    dismissWhileBusy: !!attempt && !ready

    // Исполнитель фиксируется до запроса. Перечитывание карточек и смена
    // выбранной модели во время входа не перенаправляют попытку.
    function start(id, name) {
        if (cancellation) {
            pane.message = labels.settingsBusy
            return
        }

        provider = id
        service = name
        open()
        request("start")
    }

    // До явного подтверждения меняется только состояние попытки на сервере.
    // Ошибка сохранения не должна приводить к автоматическому повтору.
    function request(action) {
        if (action === "poll" && pane.busy) {
            poll.restart()
            return
        }

        poll.stop()
        actions.run({
            resource: "quotaLogin",
            id: provider,
            action,
            target: attempt
        }, reply => {
            if (!visible || cancellation) {
                return
            }
            if (reply.error) {
                ready = false
                link = ""
            } else if (action === "save") {
                pane.message = labels.prefQuotaSaved
                pane.desk.usageFeed.refresh(provider)
                pane.session.syncProviders()
                close()
            } else {
                acceptStep(reply.info)
            }
        })
    }

    /**
     * Закрываем окно сразу, а отмену отправляем с сохранённым адресом попытки.
     * Единственный канал настроек может ещё ждать ответ опроса или записи.
     */
    function cancelAttempt() {
        if (!cancellation || pane.busy) {
            return
        }

        const target = cancellation
        cancellation = null
        if (!pane.visible || target.port !== pane.desk.port) {
            return
        }

        actions.run({
            resource: "quotaLogin",
            id: target.provider,
            action: "cancel",
            target: target.attempt
        }, () => {})
    }

    // Интервал назначает сервер после завершения предыдущего запроса.
    // Ссылка одноразовая, после входа остаётся только подтверждение.
    function acceptStep(info) {
        if (info.ready) {
            link = ""
            ready = true
            return
        }

        if (info.attemptId) {
            attempt = info.attemptId
            link = info.url
        }
        poll.interval = info.retryMs
        poll.restart()
    }

    onProceed: request("save")
    onDismiss: {
        if (attempt) {
            cancellation = {
                port: pane.desk.port,
                provider: provider,
                attempt: attempt
            }
        }
        close()
        if (cancellation) {
            cancelAttempt()
        }
    }
    onClosed: {
        poll.stop()
        link = ""
        attempt = ""
        ready = false
        copied = false
    }

    Timer {
        id: poll
        onTriggered: {
            if (login.visible && login.attempt && !login.cancellation) {
                login.request("poll")
            }
        }
    }

    Connections {
        target: login.pane
        function onBusyChanged() {
            if (login.cancellation && !login.pane.busy) {
                Qt.callLater(login.cancelAttempt)
            }
        }
    }

    body: [
        SettingsHint {
            objectName: "quotaLoginStep"
            visible: !login.actions.error
            symbol: login.ready ? "check" : "lock"
            text: login.ready ? login.labels.prefQuotaConfirm.replace("{provider}", login.service)
                : login.link ? login.labels.prefProfileWait : login.labels.prefBusy
        },
        DeskButton {
            objectName: "quotaLoginOpen"
            visible: !!login.link
            Layout.maximumWidth: login.availableWidth
            symbol: "right"
            text: login.labels.prefProfileWeb
            onClicked: {
                if (!login.actions.reader.openWebLink(login.link)) {
                    login.actions.error = "prefQuotaLink"
                }
            }
        },
        DeskButton {
            objectName: "quotaLoginCopy"
            visible: !!login.link
            Layout.maximumWidth: login.availableWidth
            symbol: login.copied ? "check" : "copy"
            flatStyle: true
            text: login.copied ? login.labels.copied : login.labels.prefQuotaCopy
            onClicked: {
                login.actions.reader.copy(login.link)
                login.copied = true
            }
        }
    ]
}
