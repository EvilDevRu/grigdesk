pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: row
    required property var pane
    required property var field
    property bool heading: false
    property bool divider: true
    property int inputWidth: Skin.sizes.settingsChoice

    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property string resource: field.resource
    readonly property bool plugin: resource === "plugins"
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
    readonly property string storageIssue: resource === "storage" ? session.storageProblem(resource, key) : ""
    readonly property bool invalid: !!change?.invalid || !!change?.conflict || !!storageIssue
    readonly property bool omitted: value === undefined
    readonly property bool allowed: !omitted && !field.disabled && applicable()
    readonly property var speeds: kind === "modelSpeed" ? pane.book.choices(field) : []
    readonly property bool unavailableSpeed: kind === "modelSpeed"
        && pane.book.unavailableSpeed(speeds, value)
    readonly property bool reviewModelMissing: resource === "prefs"
        && (key === "arbiterAuto" || key === "arbiterAutoApply")
        && !session.value("prefs", "arbiterModel")
    readonly property bool reviewDisabled: resource === "prefs" && key === "arbiterAutoApply"
        && !session.value("prefs", "arbiterAuto")
    readonly property bool gateModelMissing: resource === "prefs" && key === "arbiterAutoGates"
        && !pane.desk.catalog.modelByKey(session.value("prefs", "arbiterModel"))?.untrustedText
    readonly property bool publishDisabled: resource === "prefs" && key === "arbiterAutoPublish"
        && !session.value("prefs", "arbiterAutoGates")
        && !(session.value("prefs", "arbiterAuto") && session.value("prefs", "arbiterAutoApply"))
    readonly property string hint: omitted ? labels.prefMissing : invalid ? problem()
        : unavailableSpeed ? labels.prefSpeedUnavailable
        : reviewModelMissing ? labels.prefArbiterChoose
        : reviewDisabled ? labels.prefArbiterApplyDisabled
        : publishDisabled && !value ? labels.prefArbiterPublishDisabled
        : resource === "speech" && key === "device" && pane.book.speechComputeDrivers.length
            ? labels.prefSpeechComputeScope.arg(pane.book.speechComputeDrivers.join(", "))
        : gateModelMissing ? labels.prefArbiterGateModel : field.hint || ""
    readonly property int controlWidth: toggle ? Skin.sizes.switchArea : wideDensity
        ? Skin.sizes.editorMin : Math.min(width * 0.49, inputWidth)
    readonly property real captionWidth: stacked ? width : Math.max(0, width - controlWidth - Skin.space.xl)
    readonly property bool fullHint: toggle && width < Skin.limits.boardCompact
    readonly property int hintGap: stacked ? Skin.space.sm : Skin.space.tiny
    readonly property real captionHeight: title.height + (note.visible ? note.height + hintGap : 0)
    readonly property real contentHeight: stacked ? captionHeight + control.height + Skin.space.md
        : Math.max(captionHeight, toggle ? Skin.sizes.switchHeight : control.height)

    // Отступ до линии остаётся с обеих сторон даже при переносе пояснения.
    // Под саму линию резервируем тот же пиксель и в последней строке списка.
    implicitHeight: Math.max(Skin.sizes.settingsLine,
        Math.ceil(contentHeight) + 2 * Skin.space.settingsInset + Skin.sizes.border)
    Layout.fillWidth: true
    Layout.minimumWidth: 0
    visible: (resource === "device" || session.ready(resource)) && hasOptions()

    // Для настроек устройства и сервера действуют возможности одной
    // и той же модели. У названий чатов без отдельной модели нет параметров.
    function hasOptions() {
        if (resource === "speech") {
            return pane.book.speechField(key)
        }
        if (kind === "modelSpeed") {
            return pane.book.showSpeed(speeds, value)
        }
        return resource !== "prefs" || key !== "chatTitleEffort" || !!value
            || pane.book.choices(field).length > 1
    }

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
                return !!value || pane.book.choices(field).length > 1
            }
        }
        if (resource === "storage" && key === "interruptedDays") {
            return invalid || !!session.value(resource, "interruptedEnabled")
        }
        if (resource === "direct") {
            return pane.desk.port > 0 && (key === "enabled" || !!session.value(resource, "enabled"))
        }
        if (resource === "prefs" && key === "arbiterEffort") {
            return !!value || pane.book.choices(field).length > 1
        }
        if (reviewModelMissing || reviewDisabled || gateModelMissing || publishDisabled) {
            return !!value
        }
        if (resource === "prefs" && ["chatTitleModel", "chatTitleSpeed", "chatTitleEffort"].includes(key)) {
            return !!session.value("prefs", "chatTitleEnabled")
        }
        return true
    }

    // Конфликт требует решения человека независимо от формата ввода.
    // Для числа показываем границы из описания текущего поля.
    function problem() {
        if (change?.conflict) {
            return labels.settingsConflict
        }
        if (storageIssue && !change?.invalid) {
            return labels[storageIssue]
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
            const message = pane.book.confirmation(field, next)
            pane.actions.ask(field.title, message, labels.prefConfirm, () => session.put(item, next))
            return
        }
        if (resource === "direct" && key === "enabled" && !next) {
            for (const name of ["host", "port"]) {
                const input = session.edit(resource, name)
                if (input) {
                    session.undo(input)
                }
            }
        }
        if (resource === "prefs" && next !== value) {
            for (const dependent of session.modelParameters(key)) {
                session.put(pane.book.field(dependent, "prefs"), "")
            }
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
        height: row.fullHint ? Math.max(implicitHeight, Skin.sizes.switchHeight) : implicitHeight
        y: row.stacked ? Skin.space.settingsInset
            : Math.floor((row.height - Skin.sizes.border - row.captionHeight) / 2)
        text: row.field.title
        font.pixelSize: row.heading ? Skin.text.title : Skin.text.label
        font.weight: row.heading ? Skin.text.strong : Skin.text.medium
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

    // Тумблер плагина стоит напротив названия. У поля ввода своя ось,
    // чтобы при смене пояснения на ошибку курсор оставался на месте.
    Loader {
        id: control
        enabled: row.allowed
        width: row.stacked ? row.width : row.controlWidth
        x: row.width - width
        y: row.stacked ? title.y + title.height + Skin.space.md
            : (row.plugin || row.fullHint) && row.toggle
                ? Math.max(0, title.y + Math.round((title.height - height) / 2))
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
            if (row.kind === "modelKey") {
                return modelInput
            }
            return row.group ? complex : dropdown
        }
    }
    Caption {
        id: note
        objectName: "prefHint-" + row.key
        width: row.fullHint ? row.width : row.plugin
            ? Math.min(row.captionWidth, Skin.sizes.settingsHint) : row.captionWidth
        y: (row.stacked ? control.y + control.height : title.y + title.height) + row.hintGap
        visible: !!row.hint
        text: row.hint
        color: row.invalid || row.unavailableSpeed ? Skin.colors.warn : Skin.colors.muted
        elide: Text.ElideNone
        wrapMode: Text.Wrap
    }
    Separator {
        visible: row.divider
        anchors.bottom: parent.bottom
        width: parent.width
        color: Skin.colors.settingsDivider
    }

    Component {
        id: toggleInput
        DeskToggle {
            objectName: "pref-" + row.key
            leftPadding: Skin.sizes.switchArea - Skin.sizes.switchWidth
            label: row.field.title
            Accessible.description: row.hint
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
            Accessible.description: row.hint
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
        id: modelInput
        SettingModel { source: row }
    }
    Component {
        id: dropdown
        Choice {
            objectName: "pref-" + row.key
            label: row.field.title
            Accessible.description: row.hint
            items: row.kind === "modelSpeed" ? row.speeds : row.pane.book.choices(row.field)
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
