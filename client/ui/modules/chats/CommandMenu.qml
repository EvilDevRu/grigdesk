pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Popup {
    id: menu
    objectName: "chatCommandMenu"
    required property var field
    required property var desk
    required property bool hasFiles
    required property bool canPost
    readonly property var labels: desk.labels
    readonly property var session: desk.session
    readonly property var snapshot: session.selected?.commandCatalog
    readonly property string provider: session.displayModel?.provider || ""
    readonly property var common: desk.catalog.commands[provider] || []
    readonly property string text: field.text.replace(/^\s+/, "")
    readonly property string token: text.match(/^[/$]\S*/)?.[0] || ""
    readonly property bool skillsOnly: token.startsWith("$")
    readonly property var entries: token ? catalog(skillsOnly) : []
    readonly property var matches: token && text === token ? matching(token) : []
    readonly property var exact: token ? entries.find(row => same(row.name, token)) : null
    readonly property int first: matches.findIndex(row => !reason(row))
    readonly property int current: cursor >= 0 && matches[cursor] && !reason(matches[cursor])
        ? cursor : first
    readonly property string blocked: {
        // Пока список открыт, Enter выбирает ту же доступную строку, что и щелчок.
        // После закрытия снова проверяем команду, оставшуюся в редакторе.
        if (visible && current >= 0) {
            return ""
        }
        if (exact) {
            return reason(exact)
        }
        if (!dismissed && token && text === token && token.length === 1 && !entries.length) {
            return skillsOnly ? labels.chatNoSkills : labels.chatNoCommands
        }
        return ""
    }
    property bool dismissed: false
    property int cursor: -1
    signal insert(string value)
    signal submit(string value, string slashCommand, string userCommand)

    focus: false
    modal: false
    dim: false
    closePolicy: Popup.CloseOnPressOutsideParent
    visible: !dismissed && canPost && field.activeFocus && !field.inputMethodComposing
        && matches.length > 0 && parent.visible
    padding: Skin.space.xs
    width: parent.width
    height: Math.min(Skin.sizes.choicePopupMaxHeight, Math.max(Skin.sizes.formRow, parent.y - Skin.space.md),
        matches.length * Skin.sizes.formRow + 2 * padding)
    y: -height - Skin.space.xs
    scale: Skin.zoom
    transformOrigin: Popup.BottomLeft
    background: PopupSurface {}

    function isSkill(entry) {
        return entry.kind === "skill" || entry.cmd.startsWith("$")
    }

    /**
     * В списке / показываем и команды, и навыки с родным префиксом /.
     * По $ ищем только навыки. Пустой skills/list заменяет общие навыки,
     * а совпадение имён в обоих списках разрешаем в пользу команды.
     */
    function catalog(onlySkills) {
        const commands = [...common, ...(snapshot?.commands || [])].filter(entry => !isSkill(entry))
        const skills = snapshot?.skills ?? common.filter(isSkill)
        const reserved = new Set(commands.map(entry => entry.cmd.toLowerCase()))
        const source = onlySkills ? skills : [...commands, ...skills]
        const result = new Map()
        for (const entry of source) {
            const skill = isSkill(entry)
            if (onlySkills ? !skill : !entry.cmd.startsWith("/")) {
                continue
            }
            if (skill && reserved.has(entry.cmd.toLowerCase())) {
                continue
            }
            const name = onlySkills ? "$" + entry.cmd.slice(1) : entry.cmd
            const key = name.toLowerCase()
            if (!result.has(key)) {
                result.set(key, {name, entry, skill})
            }
        }
        return Array.from(result.values())
    }

    function same(name, prefix) {
        return name.toLowerCase() === prefix.toLowerCase()
    }

    /**
     * Точное имя всегда первое. При вводе пути, переменной в середине строки
     * или аргумента подсказок нет, и клавиши навигации принадлежат редактору.
     */
    function matching(prefix) {
        const lower = prefix.toLowerCase()
        const rows = entries.filter(row => row.name.toLowerCase().startsWith(lower))
        const index = rows.findIndex(row => same(row.name, prefix))
        if (index > 0) {
            rows.unshift(rows.splice(index, 1)[0])
        }
        return rows
    }

    /**
     * Служебной команде нельзя потерять вложения или стать уточнением.
     * Для сжатия действует та же проверка, что и у кнопки памяти.
     */
    function reason(row) {
        if (row.entry.run !== "prompt") {
            return row.entry.hint || labels.chatCommandUnavailable
        }
        if (row.skill) {
            return ""
        }
        if (row.name === "/compact" && text.slice(token.length).trim()) {
            return labels.chatCompactArguments
        }
        if (row.entry.args && text !== token && !text.slice(token.length).trim()) {
            return labels.chatCommandArguments
        }
        // Директиву читает адаптер при запуске. Уточнение в уже идущем ходе
        // обошло бы обработчик и передало бы её модели как обычный текст.
        if (session.working) {
            return labels.chatCommandBusy
        }
        if (row.entry.userMessage) {
            return ""
        }
        if (hasFiles) {
            return labels.chatCommandFiles
        }
        if (row.name === "/compact" && !desk.contextDialog.canChange) {
            return labels.chatCommandMemory
        }
        return ""
    }

    /**
     * При выборе навыка и команды с аргументом сначала даём дописать запрос.
     * Сервер получает родной префикс исполнителя даже при ручном вводе через $.
     */
    function choose(row, fill) {
        if (!row || reason(row) || !canPost) {
            return
        }

        const entry = row.entry
        const skill = row.skill
        const rest = text.slice(token.length)
        if (fill || (!rest && (skill || entry.args))) {
            insert(entry.cmd + " ")
        } else if (!skill && entry.cmd === "/compact") {
            dismissed = true
            desk.contextDialog.request("compact", field.text)
        } else {
            const ordinary = skill || entry.userMessage
            const value = entry.cmd + (ordinary ? rest : rest.replace(/^\s+/, " "))
            submit(value, ordinary ? "" : entry.cmd, !skill && entry.userMessage ? entry.cmd : "")
        }
    }

    /**
     * После пробела список уже закрыт, но служебный признак ещё нужен.
     * Совпадение только части первого слова не меняет обычное сообщение.
     */
    function send() {
        if (visible) {
            choose(matches[current], false)
        } else if (exact) {
            choose(exact, false)
        } else {
            submit(field.text, "", "")
        }
    }

    /**
     * Пропускаем недоступные команды. Если весь список справочный, Enter
     * ничего не отправит исполнителю и оставит исходный черновик на месте.
     */
    function step(direction) {
        let next = current
        for (let i = 0; i < matches.length; i++) {
            next = (next + direction + matches.length) % matches.length
            if (!reason(matches[next])) {
                cursor = next
                list.positionViewAtIndex(next, ListView.Contain)
                return
            }
        }
    }

    /**
     * Обрабатываем только клавиши открытого списка. Настройки отправки,
     * перенос строки и сочетания с модификаторами остаются у поля ввода.
     */
    function handle(event) {
        if (!visible || event.modifiers !== Qt.NoModifier) {
            return false
        }
        if (event.key === Qt.Key_Escape) {
            dismissed = true
        } else if (event.key === Qt.Key_Tab) {
            choose(matches[current], true)
        } else if (event.key === Qt.Key_Up || event.key === Qt.Key_Down) {
            step(event.key === Qt.Key_Up ? -1 : 1)
        } else {
            return false
        }
        return true
    }

    onTextChanged: dismissed = false
    onProviderChanged: dismissed = false
    onMatchesChanged: {
        cursor = -1
        list.positionViewAtBeginning()
    }

    contentItem: ListView {
        id: list
        objectName: "chatCommandList"
        clip: true
        model: menu.matches
        currentIndex: menu.current
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        delegate: DeskButton {
            id: item
            required property var modelData
            required property int index
            readonly property string warning: menu.reason(modelData)
            readonly property string kind: modelData.skill && !menu.skillsOnly
                ? menu.labels.chatCommandSkill : ""
            readonly property string detail: [kind, modelData.entry.desc, warning]
                .filter(Boolean).join(" · ")
            objectName: "chatCommand" + modelData.name
            width: list.width
            height: Skin.sizes.formRow
            focusPolicy: Qt.NoFocus
            flatStyle: true
            enabled: !warning
            selected: index === menu.current
            description: modelData.name + " · " + detail
            onClicked: menu.choose(modelData, false)
            contentItem: ColumnLayout {
                spacing: 0
                Caption {
                    Layout.fillWidth: true
                    Layout.leftMargin: Skin.space.md
                    Layout.rightMargin: Skin.space.md
                    text: item.modelData.name
                    font.weight: Skin.text.strong
                    color: item.selected ? Skin.colors.accent : Skin.colors.ink
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.leftMargin: Skin.space.md
                    Layout.rightMargin: Skin.space.md
                    text: item.detail
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
            }
        }
    }
}
