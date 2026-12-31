pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

SettingsDialog {
    id: wizard
    required property var profiles
    property string operation: ""
    property var profile: null
    property string methodId: ""
    property var attempt: null
    property bool inputReady: false

    readonly property var method: profiles.method(methodId)
    readonly property var step: attempt?.step
    readonly property string kind: step?.kind || ""
    readonly property bool terminal: ["saved", "failed", "expired", "interrupted", "cancelled"]
        .includes(attempt?.state)
    readonly property bool waiting: !terminal && ["display-code", "open-url", "waiting", "verifying"]
        .includes(kind)
    readonly property bool renaming: operation === "rename"
    readonly property bool initial: !attempt
    readonly property var fields: kind === "fields" ? step?.fields || method?.fields || []
        : kind === "enter-code" ? [{id: "code", kind: "secret", label: labels.prefProfileCode}] : []
    readonly property bool unresolved: !!profiles.pending
    signal changed()

    title: (renaming ? labels.rename : profile ? labels.prefProfileLogin : labels.prefProfileNew)
        + " · " + (profiles.agent?.name || profiles.provider)
    verb: unresolved ? labels.prefRefresh : terminal ? labels.prefDone : initial
        ? renaming ? labels.rename : labels.prefNext : kind === "choice" ? labels.prefProfileConfirm
        : fields.length ? labels.prefSend : actions.error ? labels.prefRetry : ""
    reject: terminal ? "" : unresolved ? labels.close : labels.cancel
    allowed: terminal || unresolved || (initial ? !!name.text.trim() && (renaming || !!method)
        : !fields.length || inputReady)

    // Окно входа не передаёт значения полей ни в каталог, ни в черновик.
    // Для повторной авторизации метод закреплён за существующим профилем.
    function start(action, target) {
        operation = action
        attempt = null
        profile = target || null
        methodId = target?.methodId || profiles.methods[0]?.id || ""
        name.text = target?.name || ""
        open()
        name.forceActiveFocus()
    }

    // Сервер может вернуть попытку после потери подтверждения.
    // Показываем её шаг в том же окне, не начиная вход заново.
    function resume(status) {
        operation = "begin"
        methodId = status.methodId
        attempt = status
        if (!visible) {
            open()
        }
    }

    // Поля принадлежали предыдущему шагу и больше не нужны.
    // Новая попытка требует нового ввода и повторной проверки готовности.
    function resetInputs() {
        for (let i = 0; i < inputs.count; i++) {
            (inputs.itemAt(i) as SettingsCredential)?.clear()
        }
        inputReady = false
    }

    // Для любого способа входа проверяем все поля текущего шага.
    // На незавершённой раскладке отсутствие редактора блокирует отправку.
    function validate() {
        for (let i = 0; i < inputs.count; i++) {
            if (!(inputs.itemAt(i) as SettingsCredential)?.text.trim()) {
                inputReady = false
                return
            }
        }
        inputReady = inputs.count > 0
    }

    // Причину запроса о замене аккаунта показываем до подтверждения.
    // Ошибка завершённой попытки не подставляет в текст данные входа.
    function description() {
        if (terminal) {
            return attempt.state === "saved" ? labels.prefProfileStored : labels.prefProfileError
        }
        if (kind === "choice") {
            if (step.reason === "account_unknown") {
                return labels.prefProfileUnclear
            }
            if (step.reason === "account_mismatch") {
                return labels.prefProfileMismatch
            }
        }
        if (kind === "verifying") {
            return labels.prefProfileVerify
        }
        return step?.message || (fields.length ? labels.prefProfileKeyHint : labels.prefProfileWait)
    }

    // Введённые секреты забираем лишь при подтверждении. Даже потеря ответа
    // не ставит секрет в очередь на повтор, дальше доступен запрос состояния.
    function takeInput() {
        if (initial) {
            return renaming ? {name: name.text.trim()} : {name: name.text.trim(), methodId}
        }
        if (kind === "choice") {
            return {choice: "confirm"}
        }
        const values = {}
        for (let i = 0; i < inputs.count; i++) {
            const field = inputs.itemAt(i) as SettingsCredential
            values[fields[i].id] = field.text
        }
        resetInputs()
        return values
    }

    // Проверка результата адресуется операции, продолжение — попытке.
    // Содержимое полей не передаётся при опросе и отмене.
    function request(action) {
        const recover = action === "resolve"
        const query = {
            resource: "access",
            id: profiles.provider,
            action,
            target: recover ? profiles.pending : attempt?.id || profile?.id || ""
        }
        // Отмена активной попытки сверяет ревизию на сервере.
        if (["begin", "rename", "submit", "cancel"].includes(action)) {
            query.revision = attempt?.revision || profile?.revision || 0
        }
        if (action === "submit") {
            query.step = step?.id || ""
        }
        if (["begin", "rename", "submit"].includes(action)) {
            query.input = takeInput()
        }
        actions.run(query, received)
    }

    // Только подтверждённое завершение обновляет состояние профилей.
    // Пока сервер проверяет доступ, следующий опрос ждёт ответа предыдущего.
    function received(reply) {
        if (reply.error) {
            return
        }
        if (!reply.info) {
            changed()
            close()
            return
        }
        resume(reply.info)
        if (terminal) {
            changed()
            if (attempt.state === "cancelled") {
                close()
            }
        }
    }

    onProceed: {
        if (unresolved) {
            request("resolve")
        } else if (terminal) {
            close()
        } else {
            request(initial ? operation : waiting ? "poll" : "submit")
        }
    }
    onDismiss: {
        resetInputs()
        if (initial || terminal || unresolved) {
            close()
        } else {
            request("cancel")
        }
    }
    onClosed: {
        resetInputs()
        attempt = null
        profile = null
        name.clear()
    }

    Timer {
        interval: 1300
        running: wizard.visible && wizard.waiting && !wizard.actions.busy && !wizard.actions.error
            && !wizard.unresolved
        onTriggered: wizard.request("poll")
    }

    body: [
        Caption {
            visible: wizard.initial
            text: wizard.labels.prefProfileName
        },
        Search {
            id: name
            visible: wizard.initial
            objectName: "settingsProfileName"
            Layout.fillWidth: true
            searchIcon: false
            maximumLength: 120
            placeholderText: wizard.labels.prefProfileName
            clearLabel: wizard.labels.clear
        },
        Caption {
            visible: wizard.initial && !wizard.renaming
            text: wizard.labels.prefProfileMethod
        },
        Choice {
            visible: wizard.initial && !wizard.renaming
            Layout.fillWidth: true
            objectName: "settingsProfileMethod"
            label: wizard.labels.prefProfileMethod
            enabled: !wizard.profile
            items: wizard.profiles.methods.map(method => ({id: method.id, label: method.label}))
            value: wizard.methodId
            onPicked: id => wizard.methodId = id
        },
        SettingsHint {
            visible: wizard.initial && !wizard.renaming
            text: wizard.method?.limitation || wizard.labels.prefProfileSeparate
        },
        SettingsHint {
            visible: !wizard.initial
            symbol: wizard.attempt?.state === "saved" ? "check" : "lock"
            text: wizard.description()
        },
        Caption {
            visible: !wizard.terminal && !!wizard.step?.url
            Layout.fillWidth: true
            text: wizard.step?.url || ""
            wrapMode: Text.Wrap
            maximumLineCount: 3
            color: Skin.colors.muted
        },
        DeskButton {
            visible: !wizard.terminal && !!wizard.step?.url
            objectName: "settingsOpenLogin"
            text: wizard.labels.prefProfileWeb
            symbol: "right"
            Layout.maximumWidth: wizard.availableWidth
            onClicked: wizard.actions.reader.openWebLink(wizard.step.url)
        },
        RowLayout {
            visible: wizard.kind === "display-code" && !wizard.terminal
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: wizard.step?.code || ""
                font.family: Skin.text.mono
                font.pixelSize: Skin.text.title
                wrapMode: Text.Wrap
            }
            DeskButton {
                text: wizard.labels.copy
                symbol: "copy"
                onClicked: wizard.actions.reader.copy(wizard.step.code)
            }
        },
        Repeater {
            id: inputs
            model: wizard.terminal ? [] : wizard.fields
            SettingsCredential {
                required property var modelData
                objectName: "settingsCredential-" + modelData.id
                Layout.fillWidth: true
                labels: wizard.labels
                placeholderText: (modelData.labelKey && wizard.labels[modelData.labelKey]) || modelData.label
                Accessible.name: placeholderText
                sensitive: modelData.kind !== "text"
                onTextEdited: wizard.validate()
                onCleared: wizard.validate()
            }
        }
    ]
}
