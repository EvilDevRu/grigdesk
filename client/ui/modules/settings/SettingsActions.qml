import QtQuick
import "../../components"

QtObject {
    id: actions

    required property var pane
    readonly property var reader: pane.desk.readers.settingsAction
    readonly property bool opened: confirmation.visible || !!dialog?.visible
    readonly property bool busy: !!callback
    property var callback: null
    property var dialog: null
    property string error: ""
    property var unresolved: ({})

    property ConfirmAction confirmation: ConfirmAction {
        labels: actions.pane.labels
        prefix: "settings"
    }

    // Подтверждение открывается только при свободном окне. Пока действует
    // предыдущая команда, объясняем отказ в общей строке состояния.
    function ask(title, body, verb, execute) {
        if (pane.busy) {
            pane.message = pane.labels.settingsBusy
        } else if (!confirmation.visible) {
            confirmation.show(title, body, verb, execute)
        }
    }

    // Подтверждение находится над остальными формами. Сначала закрываем
    // его, чтобы один шаг назад не очистил ввод в родительской форме.
    function dismiss() {
        const handled = opened
        if (confirmation.visible) {
            confirmation.close()
        } else if (dialog?.visible && (!busy || dialog.dismissWhileBusy)) {
            dialog.dismiss()
        }
        return handled
    }

    // Прерываем ожидание при закрытии окна или смене машины.
    // Уже начатая операция может завершиться на сервере независимо от окна.
    function clear() {
        reader.reset()
        callback = null
        confirmation.close()
        if (dialog) {
            dialog.close()
        }
        dialog = null
        error = ""
    }

    /**
     * Действия с профилями и устройствами подтверждаются отдельно, без
     * записи в черновик. Значения одноразовых полей не удерживаются в очереди.
     */
    function run(query, done) {
        if (pane.busy) {
            pane.message = pane.labels.settingsBusy
            return
        }
        if (!pane.visible) {
            return
        }
        error = ""
        pane.message = ""
        const resolving = query.action === "resolve"
        const recover = query.resource === "access" && query.action !== "poll"
        const key = pane.desk.port + "/" + query.id
        if (recover && unresolved[key] && !resolving) {
            error = "settingsUnknown"
            return
        }
        callback = reply => {
            if (recover && reply.operation) {
                unresolved = Object.assign({}, unresolved, {[key]: reply.operation})
            } else if (recover && resolving && !reply.error) {
                unresolved = Object.assign({}, unresolved, {[key]: ""})
            }
            done(reply)
        }
        reader.fetch(Object.assign({module: "settings", kind: "action"}, query))
    }

    property Connections listener: Connections {
        target: actions.reader
        // Снимаем признак занятости до вызова обработчика ответа.
        // Тот может сразу открыть подтверждение или запросить следующий шаг.
        function onReceived(reply) {
            const done = actions.callback
            actions.callback = null
            if (!done) {
                return
            }
            if (reply.error) {
                const key = reply.unknown ? "settingsUnknown" : reply.error
                actions.error = key
                if (!actions.dialog?.visible) {
                    actions.pane.message = actions.pane.labels[key] || actions.pane.labels.invalid
                }
            }
            done(reply)
        }
    }
}
