pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: row
    required property var pane
    required property var field

    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property string resource: field.resource
    readonly property string key: field.key
    readonly property var change: session.edit(resource, key)
    readonly property var value: session.value(resource, key)
    readonly property string kind: field.type
    readonly property bool toggle: kind === "checkbox" || kind === "toggle"
    readonly property bool number: kind === "number" || kind === "range"
    readonly property bool textField: kind === "string" || kind === "text"
    readonly property bool group: kind === "providers" || kind === "model"
    readonly property bool stacked: !toggle && (width < Skin.limits.boardCompact || group)
    readonly property bool wideDensity: kind === "density" && width >= Skin.limits.context
    readonly property bool invalid: !!change?.invalid || !!change?.conflict
    readonly property bool omitted: value === undefined
    readonly property bool allowed: !omitted && !field.disabled && applicable()
    readonly property string hint: omitted ? labels.prefMissing : invalid ? problem() : field.hint || ""
    readonly property int controlWidth: toggle ? Skin.sizes.switchArea : wideDensity
        ? Skin.sizes.editorMin : Math.min(width * 0.49, Skin.sizes.settingsChoice)
    readonly property real captionWidth: stacked ? width : width - controlWidth - Skin.space.xl
    readonly property real captionHeight: title.height + (note.visible ? note.height + Skin.space.xs : 0)

    // У строки с одной подсказкой и без неё совпадают оси полей и разделители.
    // Перенос текста или составной редактор по-прежнему увеличивают высоту.
    implicitHeight: stacked ? captionHeight + control.height + 2 * Skin.space.lg + Skin.space.md
        : Math.max(Skin.sizes.settingsLine, captionHeight + 2 * Skin.space.xs,
            control.height + Skin.space.lg)
    Layout.fillWidth: true
    Layout.minimumWidth: 0
    visible: resource === "device" || session.ready(resource)

    // Зависимые поля остаются видимыми с текущим значением. Их отключение
    // не меняет ни профиль, ни уже введённые значения в соседних вкладках.
    function applicable() {
        if (resource === "device") {
            if (key === "language") {
                return !pane.desk.profile.overrideLanguage
            }
            if (key === "quietFrom" || key === "quietTo") {
                return pane.draft.quiet
            }
            if (key === "modelsInList") {
                return pane.draft.preview
            }
            if (key.startsWith("notify")) {
                return pane.draft.notifications
            }
            if (key.startsWith("preferred") && key !== "preferred") {
                return pane.book.choices(field).length > 1
            }
        }
        if (resource === "direct") {
            return pane.desk.port > 0 && (key === "enabled" || !!session.value(resource, "enabled"))
        }
        if (resource === "prefs" && key === "arbiterEffort") {
            return pane.book.choices(field).length > 1
        }
        return true
    }

    // Конфликт требует решения человека независимо от формата ввода.
    // Для числа показываем границы из описания текущего поля.
    function problem() {
        if (change?.conflict) {
            return labels.settingsConflict
        }
        if (number && field.min !== undefined && field.max !== undefined) {
            return labels.prefRange.replace("{min}", field.min).replace("{max}", field.max)
        }
        return labels.prefInvalid
    }

    // Сервер получает подтверждение ровно для показанного текста и выбранного
    // направления. При повторном вводе прежнего значения подтверждение не нужно.
    function put(next, invalid = false) {
        if (resource === "device") {
            pane.change(key, next)
            return
        }
        const baseline = session.page(resource).values?.[key]
        const prompt = next ? field.confirmOn : field.confirmOff
        if (!invalid && prompt && !session.same(baseline, next)) {
            const item = Object.assign({}, field, {confirm: prompt})
            pane.actions.ask(field.title, prompt, labels.prefConfirm, () => session.put(item, next))
            return
        }
        if (resource === "trackers" && key.startsWith("driver/") && !next
                && session.value("trackers", "default") === key.slice(7)) {
            session.put(pane.book.field("default", "trackers"), "")
        }
        if (resource === "direct" && key === "enabled" && !next) {
            for (const name of ["host", "port"]) {
                const input = session.edit(resource, name)
                if (input) {
                    session.undo(input)
                }
            }
        }
        if (key === "arbiterModel" && next !== value) {
            session.put(pane.book.field("arbiterEffort", "prefs"), "")
        }
        session.put(field, next, invalid)
    }

    /**
     * Даже незаконченное число сохраняется в форме, но не уходит на сервер.
     * API программных модулей может объявить дробный шаг.
     */
    function editText(input) {
        if (!number) {
            const bad = resource === "vpn" && (key === "iface"
                ? !/^[a-zA-Z0-9_.:+-]{0,15}$/.test(input)
                : !/^[a-zA-Z0-9.:%-]{0,64}$/.test(input))
            put(input, bad)
            return
        }
        const next = Number(input.replace(",", "."))
        const step = field.step ?? 1
        const steps = (next - (field.min ?? 0)) / step
        const invalid = !/^-?\d+([.,]\d+)?$/.test(input) || !isFinite(next)
            || next < field.min || next > field.max
            || step > 0 && Math.abs(steps - Math.round(steps)) > 1e-6
        put(invalid ? input : next, invalid)
    }

    Caption {
        id: title
        width: Math.max(0, row.captionWidth - Skin.space.xl)
        y: row.stacked ? Skin.space.lg : Math.round((row.height - row.captionHeight) / 2)
        text: row.field.title
        font.pixelSize: Skin.text.label
        color: row.allowed ? Skin.colors.ink : Skin.colors.muted
        elide: Text.ElideNone
        wrapMode: Text.Wrap
        Dot {
            visible: !!row.change
            anchors.verticalCenter: title.verticalCenter
            x: title.paintedWidth + Skin.space.md
            color: row.invalid ? Skin.colors.warn : Skin.colors.accent
        }
    }

    // В узкой форме пояснение идёт под полем. Длина пояснения больше
    // не меняет расстояние от названия до самого элемента ввода.
    Loader {
        id: control
        enabled: row.allowed
        width: row.stacked ? row.width : row.controlWidth
        x: row.width - width
        y: row.stacked ? title.y + title.height + Skin.space.md
            : Math.round((Skin.sizes.settingsLine - height) / 2)
        sourceComponent: {
            if (row.toggle) {
                return toggleInput
            }
            if (row.number || row.textField) {
                return input
            }
            if (row.wideDensity) {
                return segments
            }
            return row.group ? complex : dropdown
        }
    }
    Caption {
        id: note
        width: Math.max(0, row.captionWidth)
        y: (row.stacked ? control.y + control.height : title.y + title.height) + Skin.space.xs
        visible: !!row.hint
        text: row.hint
        color: row.invalid ? Skin.colors.warn : Skin.colors.muted
        lineHeight: Skin.text.reading
        elide: Text.ElideNone
        wrapMode: Text.Wrap
    }
    Separator {
        anchors.bottom: parent.bottom
        width: parent.width
    }

    Component {
        id: toggleInput
        DeskToggle {
            objectName: "pref-" + row.key
            leftPadding: Skin.sizes.switchArea - Skin.sizes.switchWidth
            label: row.field.title
            checked: !!row.value
            onClicked: row.put(!row.value)
        }
    }
    Component {
        id: input
        Search {
            objectName: "pref-" + row.key
            searchIcon: false
            Accessible.name: row.field.title
            clearLabel: row.labels.clear
            placeholderText: row.number ? "0" : row.labels.prefNone
            inputMethodHints: row.number ? Qt.ImhFormattedNumbersOnly : Qt.ImhNone
            maximumLength: row.number ? 16 : row.key === "dictionary" ? 800 : 4096
            invalid: row.invalid
            text: String(row.value ?? "")
            onTextEdited: row.editText(text)
            onCleared: row.editText("")
            onActiveFocusChanged: {
                if (activeFocus) {
                    row.pane.reveal(this)
                }
            }
        }
    }
    Component {
        id: dropdown
        Choice {
            objectName: "pref-" + row.key
            label: row.field.title
            items: row.pane.book.choices(row.field)
            value: String(row.value ?? "")
            onPicked: id => {
                const item = items.find(option => option.id === id)
                row.put(item?.value ?? (typeof row.value === "number" ? Number(id) : id))
            }
        }
    }
    Component {
        id: segments
        Rectangle {
            objectName: "pref-density"
            color: Skin.colors.base
            border.color: Skin.colors.line
            radius: Skin.radius.lg
            implicitHeight: Skin.sizes.button + 2 * Skin.space.tiny
            RowLayout {
                anchors.fill: parent
                anchors.margins: Skin.space.tiny
                spacing: Skin.space.tiny
                Repeater {
                    model: row.pane.book.choices(row.field)
                    DeskButton {
                        required property int index
                        required property var modelData
                        objectName: "density-" + index
                        Layout.fillWidth: true
                        Layout.preferredWidth: 1
                        flatStyle: true
                        selected: row.value === index
                        labelWeight: selected ? Skin.text.strong : Skin.text.regular
                        text: modelData.label
                        onClicked: row.put(index)
                    }
                }
            }
        }
    }
    Component {
        id: complex
        SettingGroup { source: row }
    }
}
