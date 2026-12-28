import QtQuick
import "../components"
import "../state"

ConfirmAction {
    required property Computers machines
    prefix: "removeComputer"

    // Имя и адрес относятся к одной записи на момент вопроса. Пока человек
    // сверяет их, фоновый вход не должен закрыть экран с подтверждением.
    function ask(id) {
        const row = machines.computer(id)

        if (!row || !machines.canChange) {
            return
        }

        machines.cancelCheck()
        machines.removing = id

        const title = labels.removeComputerTitle.replace("{name}", () => machines.title(id, labels))
        const hint = id === 1 ? labels.removeLocalHint : labels.removeRemoteHint

        show(title, [row.address, hint].filter(Boolean).join("\n\n"), labels.removeComputer,
            () => machines.removeComputer(id))
    }

    onClosed: machines.removing = 0
}
