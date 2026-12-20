pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"
import "../../shell"

Sheet {
    id: pane
    required property var desk
    required property Navigation nav
    readonly property var labels: desk.labels
    property var draft: desk.prefs
    property string section: "appearance"
    property bool local: false
    readonly property int nextPort: local ? Number(portField.text) : 0
    readonly property bool switching: desk.canSwitch && nextPort !== desk.port
    readonly property bool blocked: desk.switchingBlocked
    readonly property var sections: [
        "appearance", "messages", "sidebars", "agents", "connection", "shortcuts", "uiKit"
    ]
    readonly property var icons: ["theme", "chat", "panel", "spark", "server", "keyboard", "showcase"]
    readonly property var fields: ({
        appearance: ["language", "theme", "dark", "light", "oled", "accent", "density", "scale"]
            .concat(["customAccent", "rounding", "typeface", "weight", "motion"], Skin.options.corners)
            .concat(Qt.platform.os === "linux" ? ["systemFrame"] : []),
        uiKit: ["kitTitle", "kitActions", "kitStates", "kitProgress"],
        messages: ["fontSize", "markdown", "time", "sendKey", "readingWidth", "preview", "modelInList"],
        sidebars: ["leftSide", "rightSide", "projectRail"],
        agents: ["model", "mode", "effort", "speed", "preferredModel"],
        connection: ["version", "technicalBuild", "local", "demo", "serverPort"],
        shortcuts: Commands.entries.concat(Commands.tools)
    })
    readonly property var matches: sections.filter(key => [key].concat(fields[key]).some(
        item => labels[item].toLowerCase().includes(search.text.trim().toLowerCase())))
    readonly property string current: matches.includes(section) ? section : matches[0] || ""

    readonly property bool validColor: !draft.customAccent || Skin.options.validAccent(draft.customAccent)
    readonly property bool pagePicker: narrow || height <= Skin.limits.shortSheet
    objectName: "preferences"
    targetWidth: 940
    targetHeight: 808

    /**
     * Каждое открытие начинает новую сессию правки. Переходы между разделами
     * сохраняют общий черновик, отмена сразу восстанавливает прежнее оформление.
     */
    function show(targetPage) {
        section = targetPage
        local = desk.localMode
        portField.text = String(desk.port || 8140)
        search.clear()
        draft = Object.assign({}, desk.prefs)
        open()
    }

    /**
     * Обновляем черновик целиком, чтобы все окна увидели одну версию.
     * Выбор готового акцента одновременно снимает пользовательский цвет.
     */
    function change(key, value) {
        const next = Object.assign({}, draft)
        next[key] = value
        if (key === "tint") {
            next.customAccent = ""
        }
        draft = next
    }

    component Line: FormLine {
        narrow: pane.narrow
    }

    component ToggleLine: Line {
        id: row
        required property string key
        control: DeskToggle {
            objectName: "pref-" + row.key
            Layout.alignment: Qt.AlignRight
            label: row.label
            checked: !!pane.draft[row.key]
            onClicked: pane.change(row.key, !pane.draft[row.key])
        }
    }

    component StyleLine: Line {
        id: row
        required property string key
        label: pane.labels[key]
        control: StyleChoice {
            objectName: "pref-" + row.key
            key: row.key
            draft: pane.draft
            labels: pane.labels
            onChange: (field, next) => pane.change(field, next)
        }
    }

    component SettingChoice: Line {
        id: row
        required property string key
        required property var choices
        property var values: choices.map((v, i) => i)
        control: Choice {
            objectName: "pref-" + row.key
            label: row.label
            Layout.fillWidth: true
            items: row.choices.map((v, i) => ({
                id: String(i),
                label: v
            }))
            value: String(row.values.indexOf(pane.draft[row.key]))
            onPicked: id => pane.change(row.key, row.values[Number(id)])
        }
    }

    component Hint: Caption {
        Layout.fillWidth: true
        color: Skin.colors.muted
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        lineHeight: Skin.text.reading
    }

    contentItem: ColumnLayout {
        spacing: pane.narrow ? Skin.space.md : Skin.space.panel
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: pane.labels.settings
                font.pixelSize: Skin.text.dialogTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "cancelSettings"
                flatStyle: true
                description: pane.labels.cancel
                symbol: "close"
                onClicked: pane.close()
            }
        }
        Search {
            id: search
            objectName: "settingsSearch"
            Layout.fillWidth: true
            clearLabel: pane.labels.clear
            placeholderText: pane.labels.settingsFind
        }
        Choice {
            objectName: "settingsSection"
            visible: pane.pagePicker && !!pane.current
            Layout.fillWidth: true
            label: pane.labels.settings
            items: pane.matches.map(key => ({id:key, label:pane.labels[key]}))
            value: pane.current
            onPicked: id => pane.section = id
        }
        RowLayout {
            Layout.fillHeight: true
            Layout.fillWidth: true
            spacing: Skin.space.xxl
            ColumnLayout {
                visible: !pane.pagePicker
                Layout.preferredWidth: 184
                Layout.maximumWidth: 184
                Layout.alignment: Qt.AlignTop
                spacing: Skin.space.sm
                Repeater {
                    model: pane.matches
                    AbstractButton {
                        id: nav
                        required property string modelData
                        objectName: "section-" + modelData
                        Layout.fillWidth: true
                        implicitHeight: Skin.sizes.navigation
                        Accessible.name: pane.labels[modelData]
                        onClicked: pane.section = modelData
                        background: ActionSurface {
                            control: nav
                            selected: pane.current === nav.modelData
                        }
                        contentItem: RowLayout {
                            spacing: Skin.space.row
                            Glyph {
                                Layout.leftMargin: Skin.space.lg
                                ink: nav.modelData === pane.current ? Skin.colors.accent : Skin.colors.soft
                                name: pane.icons[pane.sections.indexOf(nav.modelData)]
                            }
                            Caption {
                                Layout.fillWidth: true
                                color: nav.modelData === pane.current ? Skin.colors.accent : Skin.colors.soft
                                text: pane.labels[nav.modelData]
                                font.weight: Skin.text.medium
                            }
                        }
                    }
                }
            }
            Separator {
                vertical: true
                visible: !pane.pagePicker
                Layout.fillHeight: true
            }
            Flickable {
                id: scroller
                objectName: "settingsScroll"
                Layout.fillWidth: true
                Layout.fillHeight: true
                contentWidth: width
                contentHeight: form.implicitHeight
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {}
                /**
                 * После смены раздела или появления уведомления ждём пересчёта
                 * высоты формы. Видимый элемент не должен сдвигать страницу.
                 */
                function reveal(element) {
                    if (!element || !element.visible) {
                        return
                    }
                    element.parent.ensurePolished()
                    form.ensurePolished()
                    const top = element.mapToItem(form, 0, 0).y
                    const below = top + element.height + Skin.space.sm - height
                    const target = Math.min(top, Math.max(contentY, below))
                    contentY = Math.max(0, Math.min(target, contentHeight - height))
                }

                Connections {
                    target: pane
                    function onCurrentChanged() {
                        scroller.contentY = 0
                    }
                }
                ColumnLayout {
                    id: form
                    width: Math.max(0, scroller.width - Skin.space.md)
                    spacing: Skin.space.tool
                    Caption {
                        Layout.fillWidth: true
                        text: pane.labels[pane.current] || pane.labels.noMatch
                        font.pixelSize: Skin.text.title
                        font.weight: Skin.text.strong
                        visible: !pane.narrow || !pane.current
                    }
                    Hint {
                        visible: ["appearance","messages"].includes(pane.current)
                        text: pane.labels.appearanceHint
                    }
                    ColumnLayout {
                        visible: pane.current === "appearance"
                        Layout.fillWidth: true
                        spacing: 0
                        SettingChoice {
                            key: "language"
                            enabled: !pane.desk.profile.overrideLanguage
                            label: pane.labels.language
                            choices: ["Русский","English"]
                            values: ["ru","en"]
                        }
                        StyleLine { key: "theme" }
                        Line {
                            label: pane.labels.accent
                            control: AccentPicker {
                                Layout.fillWidth: true
                                draft: pane.draft
                                labels: pane.labels
                                onPick: index => pane.change("tint", index)
                            }
                        }
                        Line {
                            label: pane.labels.customAccent
                            control: Search {
                                id: accent
                                objectName: "pref-customAccent"
                                Layout.fillWidth: true
                                placeholderText: "#RRGGBB"
                                Accessible.name: pane.labels.customAccent
                                searchIcon: false
                                maximumLength: 7
                                clearLabel: pane.labels.clear
                                invalid: !pane.validColor
                                text: pane.draft.customAccent
                                onTextEdited: pane.change("customAccent", text)
                                onCleared: pane.change("customAccent", "")
                            }
                        }
                        Hint {
                            visible: !pane.validColor
                            text: pane.labels.accentError
                            color: Skin.colors.warn
                        }
                        StyleLine { key: "density" }
                        StyleLine { key: "rounding" }
                        StyleLine { key: "scale" }
                        StyleLine { key: "typeface" }
                        StyleLine { key: "weight" }
                        StyleLine { key: "motion" }
                        ToggleLine {
                            visible: Qt.platform.os === "linux"
                            key: "systemFrame"
                            label: pane.labels.systemFrame
                        }
                    }
                    Loader {
                        active: pane.current === "uiKit"
                        visible: active
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        sourceComponent: UiKit {
                            labels: pane.labels
                            draft: pane.draft
                            onChange: (key, value) => pane.change(key, value)
                            onReveal: element => Qt.callLater(scroller.reveal, element)
                        }
                    }
                    ColumnLayout {
                        visible: pane.current === "sidebars"
                        Layout.fillWidth: true
                        spacing: Skin.space.md
                        Hint { text: pane.labels.sideHint }
                        ToggleLine {
                            key: "rail"
                            label: pane.labels.projectRail
                        }
                        RailEditor {
                            Layout.fillWidth: true
                            nav: pane.nav
                            draft: pane.draft
                            onChange: (key, value) => pane.change(key, value)
                        }
                    }
                    ColumnLayout {
                        visible: pane.current === "messages"
                        Layout.fillWidth: true
                        spacing: 0
                        Rectangle {
                            Layout.fillWidth: true
                            Layout.topMargin: Skin.space.tool
                            Layout.bottomMargin: Skin.space.sm
                            implicitHeight: sample.implicitHeight + 20
                            radius: Skin.radius.notice
                            color: Skin.colors.bubble
                            RowLayout {
                                id: sample
                                anchors.centerIn: parent
                                width: parent.width - 26
                                Caption {
                                    Layout.fillWidth: true
                                    text: pane.labels.sampleMessage
                                    font.pixelSize: pane.draft.size
                                    wrapMode: Text.Wrap
                                    elide: Text.ElideNone
                                }
                                Caption {
                                    visible: pane.draft.time
                                    text: "12:30"
                                    font.pixelSize: Skin.text.meta
                                    color: Skin.colors.soft
                                }
                            }
                        }
                        SettingChoice {
                            key: "measure"
                            label: pane.labels.readingWidth
                            values: [620, 780, 960, 0]
                            choices: ["620", "780", "960", pane.labels.fullWidth]
                        }
                        SettingChoice {
                            key: "size"
                            values: [13,14,15,16,17,18,19,20]
                            label: pane.labels.fontSize
                            choices: values.map(v => String(v))
                        }
                        SettingChoice {
                            key: "ctrl"
                            label: pane.labels.sendKey
                            choices: values.map(ctrl => Commands.send(ctrl))
                            values: [false, true]
                        }
                        ToggleLine {
                            key: "time"
                            label: pane.labels.time
                        }
                        ToggleLine {
                            key: "markdown"
                            label: pane.labels.markdown
                        }
                        ToggleLine {
                            key: "preview"
                            label: pane.labels.preview
                        }
                        ToggleLine {
                            key: "modelsInList"
                            label: pane.labels.modelInList
                            enabled: pane.draft.preview
                        }
                    }
                    ColumnLayout {
                        visible: pane.current === "agents"
                        Layout.fillWidth: true
                        spacing: Skin.space.lg
                        Hint {
                            font.pixelSize: Skin.text.body
                            text: pane.desk.catalog.error ? pane.labels[pane.desk.catalog.error]
                                : !pane.desk.catalog.models.length ? pane.labels.noModel
                                : pane.labels.agentHint
                        }
                        Caption { text: pane.labels.preferredModel }
                        Choice {
                            Layout.fillWidth: true
                            label: pane.labels.preferredModel
                            value: pane.draft.preferred
                            items: [{id:"", label:pane.labels.defaults}].concat(
                                pane.desk.catalog.choices)
                            onPicked: id => pane.change("preferred", id)
                        }
                        DeskButton {
                            symbol: "refresh"
                            text: pane.labels.reload
                            enabled: !pane.desk.catalog.fetching
                            onClicked: pane.desk.catalog.refresh()
                        }
                        Repeater {
                            model: pane.desk.catalog.models
                            Line {
                                id: provider
                                required property var modelData
                                label: modelData.provider + "  ·  " + modelData.name
                                control: Caption {
                                    text: provider.modelData.context
                                        ? provider.modelData.context.toLocaleString() : "—"
                                    color: Skin.colors.ok
                                }
                            }
                        }
                    }
                    ColumnLayout {
                        visible: pane.current === "connection"
                        Layout.fillWidth: true
                        spacing: Skin.space.lg
                        Line {
                            label: pane.labels.technicalBuild
                            control: Caption {
                                objectName: "clientVersion"
                                text: "GrigDesk Qt  " + Qt.application.version
                            }
                        }
                        Line {
                            label: pane.labels.connection
                            control: Caption {
                                text: pane.desk.localMode ? "127.0.0.1:" + pane.desk.port : pane.labels.demo
                                color: Skin.colors.ok
                            }
                        }
                        Line {
                            visible: pane.desk.canSwitch
                            label: pane.labels.source
                            control: Choice {
                                objectName: "source"
                                Layout.fillWidth: true
                                label: pane.labels.source
                                value: pane.local ? "local" : "demo"
                                items: ["demo","local"].map(k => ({id:k, label:pane.labels[k]}))
                                onPicked: id => pane.local = id === "local"
                            }
                        }
                        Line {
                            visible: pane.desk.canSwitch && pane.local
                            label: pane.labels.serverPort
                            control: Search {
                                id: portField
                                objectName: "portField"
                                Layout.fillWidth: true
                                searchIcon: false
                                maximumLength: 5
                                inputMethodHints: Qt.ImhDigitsOnly
                                validator: IntValidator {
                                    bottom: 1
                                    top: 65535
                                }
                                placeholderText: pane.labels.serverPort
                                clearLabel: pane.labels.clear
                            }
                        }
                        Hint {
                            visible: pane.switching
                            text: pane.blocked ? pane.labels.switchBusy : pane.labels.switchHint
                        }
                        Hint {
                            text: pane.local ? pane.labels.localHint : pane.labels.sampleHint
                        }
                        Hint {
                            visible: !pane.desk.canSwitch && !pane.desk.localMode
                            text: Qt.platform.os === "android" ? pane.labels.unavailable
                                : pane.labels.linuxHint
                        }
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        visible: pane.current === "shortcuts"
                        Repeater {
                            model: Commands.entries
                            Line {
                                id: hotkey
                                required property string modelData
                                label: pane.labels[modelData]
                                control: Caption {
                                    text: Commands.display(hotkey.modelData, pane.draft.ctrl)
                                    color: Skin.colors.accent
                                }
                            }
                        }
                        Caption {
                            Layout.fillWidth: true
                            color: Skin.colors.muted
                            wrapMode: Text.Wrap
                            text: Commands.toolList(pane.labels)
                        }
                    }
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            DeskButton {
                objectName: "resetSettings"
                visible: !pane.narrow || pane.validColor
                flatStyle: true
                text: pane.labels.reset
                onClicked: {
                    pane.draft = Object.assign({}, pane.desk.profile.defaults, {
                        language: pane.draft.language
                    })
                }
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "fixAccent"
                visible: !pane.validColor
                flatStyle: true
                ink: Skin.colors.warn
                text: pane.labels.fixAccent
                onClicked: {
                    search.clear()
                    pane.section = "appearance"
                    Qt.callLater(scroller.reveal, accent)
                    accent.forceActiveFocus()
                }
            }
            DeskButton {
                visible: !pane.narrow
                text: pane.labels.cancel
                onClicked: pane.close()
            }
            DeskButton {
                objectName: "applySettings"
                enabled: pane.validColor && (!pane.switching || (!pane.blocked && (!pane.local
                    || (portField.acceptableInput && pane.nextPort > 0 && pane.nextPort <= 65535))))
                text: pane.labels.apply
                primary: true
                onClicked: {
                    if (pane.switching) {
                        pane.desk.connectTo(pane.nextPort)
                    }
                    pane.desk.profile.apply(pane.draft, true)
                    pane.close()
                }
            }
        }
    }
}
