pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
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
        "appearance", "messages", "sidebars", "agents", "connection", "shortcuts"
    ]
    readonly property var icons: ["theme", "chat", "panel", "spark", "server", "keyboard"]
    readonly property var fields: ({
        appearance: ["language", "theme", "dark", "light", "oled", "accent", "density", "scale"]
            .concat(Qt.platform.os === "linux" ? ["systemFrame"] : []),
        messages: ["fontSize", "markdown", "time", "sendKey", "readingWidth", "preview", "modelInList"],
        sidebars: ["leftSide", "rightSide", "projectRail"],
        agents: ["model", "mode", "effort", "speed", "preferredModel"],
        connection: ["version", "technicalBuild", "local", "demo", "serverPort"],
        shortcuts: ["newChat", "find", "settings", "newLine", "navKeys", "navShortcuts", "focusMode"]
    })
    readonly property var matches: sections.filter(key => [key].concat(fields[key]).some(
        item => labels[item].toLowerCase().includes(search.text.trim().toLowerCase())))
    readonly property string current: matches.includes(section) ? section : matches[0] || ""

    objectName: "preferences"
    targetWidth: 830
    targetHeight: 642

    /**
     * Каждое открытие начинает новую сессию правки. Переходы между разделами
     * сохраняют общий черновик, отмена не меняет живое окно.
     */
    function show(targetPage) {
        section = targetPage
        local = desk.localMode
        portField.text = String(desk.port || 8140)
        search.clear()
        draft = Object.assign({}, desk.prefs)
        open()
    }

    function change(key, value) {
        const next = Object.assign({}, draft)
        next[key] = value
        draft = next
    }

    component Line: Rectangle {
        id: line
        required property string label
        property alias control: field.data
        Layout.fillWidth: true
        implicitHeight: pane.narrow ? 53 : 55 + Skin.step * 4
        color: "transparent"
        RowLayout {
            anchors.fill: parent
            Caption {
                Layout.fillWidth: true
                text: line.label
                wrapMode: Text.Wrap
                maximumLineCount: 2
            }
            RowLayout {
                id: field
                Layout.maximumWidth: pane.narrow ? 145 : 218
                Layout.preferredWidth: pane.narrow ? 139 : 196
            }
        }
        Rectangle {
            anchors.bottom: parent.bottom
            width: parent.width
            height: 1
            color: Skin.line
        }
    }

    component ToggleLine: Line {
        id: row
        required property string key
        control: AbstractButton {
            id: toggle
            objectName: "pref-" + row.key
            Layout.alignment: Qt.AlignRight
            implicitWidth: 48
            implicitHeight: 42
            Accessible.name: row.label
            Accessible.role: Accessible.CheckBox
            checked: !!pane.draft[row.key]
            onClicked: pane.change(row.key, !pane.draft[row.key])
            background: Item {}
            Rectangle {
                anchors.centerIn: parent
                height: 24
                width: 44
                radius: 12
                color: toggle.checked ? Skin.accent : Skin.line
                border.color: toggle.visualFocus ? Skin.ink : "transparent"
                Rectangle {
                    width: 18
                    height: width
                    radius: 9
                    y: 3
                    x: toggle.checked ? 23 : 3
                    color: toggle.checked ? Skin.onAccent : Skin.muted
                }
            }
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
            Layout.preferredWidth: pane.narrow ? 139 : 196
            items: row.choices.map((v, i) => ({id:String(i), label:v}))
            value: String(row.values.indexOf(pane.draft[row.key]))
            onPicked: id => pane.change(row.key, row.values[Number(id)])
        }
    }

    component Hint: Caption {
        Layout.fillWidth: true
        color: Skin.muted
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        lineHeight: 1.24
    }

    contentItem: ColumnLayout {
        spacing: pane.narrow ? 8 : 14
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: pane.labels.settings
                font.pixelSize: 21
                font.weight: Font.DemiBold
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
            visible: (pane.narrow || pane.height <= 520) && !!pane.current
            Layout.fillWidth: true
            label: pane.labels.settings
            items: pane.matches.map(key => ({id:key, label:pane.labels[key]}))
            value: pane.current
            onPicked: id => pane.section = id
        }
        RowLayout {
            Layout.fillHeight: true
            Layout.fillWidth: true
            spacing: 20
            ColumnLayout {
                visible: !pane.narrow && pane.height > 520
                Layout.preferredWidth: 184
                Layout.maximumWidth: 184
                Layout.alignment: Qt.AlignTop
                spacing: 6
                Repeater {
                    model: pane.matches
                    AbstractButton {
                        id: nav
                        required property string modelData
                        objectName: "section-" + modelData
                        Layout.fillWidth: true
                        implicitHeight: 42
                        Accessible.name: pane.labels[modelData]
                        onClicked: pane.section = modelData
                        background: Rectangle {
                            color: pane.current === nav.modelData ? Skin.active
                                : nav.hovered ? Skin.hover : "transparent"
                            radius: 9
                        }
                        contentItem: RowLayout {
                            spacing: 10
                            Glyph {
                                Layout.leftMargin: 12
                                ink: nav.modelData === pane.current ? Skin.accent : Skin.soft
                                name: pane.icons[pane.sections.indexOf(nav.modelData)]
                            }
                            Caption {
                                Layout.fillWidth: true
                                color: nav.modelData === pane.current ? Skin.accent : Skin.soft
                                text: pane.labels[nav.modelData]
                                font.weight: Font.Medium
                            }
                        }
                    }
                }
            }
            Rectangle {
                visible: !pane.narrow && pane.height > 520
                Layout.fillHeight: true
                implicitWidth: 1
                color: Skin.line
            }
            Flickable {
                id: scroller
                Layout.fillWidth: true
                Layout.fillHeight: true
                contentWidth: width
                contentHeight: form.implicitHeight
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {}
                Connections {
                    target: pane
                    function onCurrentChanged() {
                        scroller.contentY = 0
                    }
                }
                ColumnLayout {
                    id: form
                    width: Math.max(0, scroller.width - 8)
                    spacing: 5
                    Caption {
                        Layout.fillWidth: true
                        text: pane.labels[pane.current] || pane.labels.noMatch
                        font.pixelSize: 17
                        font.weight: Font.DemiBold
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
                        SettingChoice {
                            key: "theme"
                            label: pane.labels.theme
                            choices: [pane.labels.dark, pane.labels.light, pane.labels.followSystem,
                                pane.labels.oled]
                        }
                        Line {
                            label: pane.labels.accent
                            control: RowLayout {
                                spacing: 3
                                Repeater {
                                    model: ["lavender", "blue", "green", "accentAmber", "accentPink"]
                                    AbstractButton {
                                        id: swatch
                                        required property int index
                                        required property string modelData
                                        objectName: "tint-" + index
                                        Layout.fillWidth: true
                                        implicitWidth: pane.narrow ? 25 : 36
                                        implicitHeight: 40
                                        Accessible.name: pane.labels[modelData]
                                        Accessible.checked: pane.draft.tint === index
                                        ToolTip.visible: hovered
                                        ToolTip.text: pane.labels[modelData]
                                        onClicked: pane.change("tint", index)
                                        Rectangle {
                                            anchors.centerIn: parent
                                            width: pane.narrow ? 23 : 27
                                            height: width
                                            color: Skin.accents[swatch.index]
                                            border.color: swatch.visualFocus ? Skin.ink : color
                                            radius: width / 2
                                            Glyph {
                                                anchors.centerIn: parent
                                                name: "check"
                                                visible: swatch.index === pane.draft.tint
                                                ink: Skin.onAccent
                                            }
                                        }
                                    }
                                }
                            }
                        }
                        SettingChoice {
                            key: "density"
                            label: pane.labels.density
                            choices: [pane.labels.tight, pane.labels.normal, pane.labels.relaxed]
                        }
                        SettingChoice {
                            key: "scale"
                            label: pane.labels.scale
                            choices: values.map(n => n + "%")
                            values: [90, 100, 110, 125]
                        }
                        ToggleLine {
                            visible: Qt.platform.os === "linux"
                            key: "systemFrame"
                            label: pane.labels.systemFrame
                        }
                    }
                    ColumnLayout {
                        visible: pane.current === "sidebars"
                        Layout.fillWidth: true
                        spacing: 8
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
                            Layout.topMargin: 5
                            Layout.bottomMargin: 6
                            implicitHeight: sample.implicitHeight + 20
                            radius: 11
                            color: Skin.bubble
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
                                    font.pixelSize: 11
                                    color: Skin.soft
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
                            choices: ["Enter","Ctrl + Enter"]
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
                        spacing: 12
                        Hint {
                            font.pixelSize: 13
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
                                    color: Skin.ok
                                }
                            }
                        }
                    }
                    ColumnLayout {
                        visible: pane.current === "connection"
                        Layout.fillWidth: true
                        spacing: 12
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
                                color: Skin.ok
                            }
                        }
                        Line {
                            visible: pane.desk.canSwitch
                            label: pane.labels.source
                            control: Choice {
                                objectName: "source"
                                Layout.preferredWidth: pane.narrow ? 139 : 196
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
                                Layout.preferredWidth: pane.narrow ? 139 : 196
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
                            model: ["newChat", "find", "settings", "newLine", "send", "navKeys", "focusMode"]
                            Line {
                                id: hotkey
                                required property string modelData
                                required property int index
                                label: pane.labels[modelData]
                                control: Caption {
                                    text: ["Ctrl + N","Ctrl + F","Ctrl + ,","Shift + Enter",
                                        pane.draft.ctrl ? "Ctrl + Enter" : "Enter",
                                        pane.labels.panelKeys, "Ctrl + Shift + F"][hotkey.index]
                                    color: Skin.accent
                                }
                            }
                        }
                        Caption {
                            Layout.fillWidth: true
                            color: Skin.muted
                            wrapMode: Text.Wrap
                            text: pane.labels.navShortcuts
                        }
                    }
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            DeskButton {
                objectName: "resetSettings"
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
                visible: !pane.narrow
                text: pane.labels.cancel
                onClicked: pane.close()
            }
            DeskButton {
                objectName: "applySettings"
                enabled: !pane.switching || (!pane.blocked && (!pane.local
                    || (portField.acceptableInput && pane.nextPort > 0 && pane.nextPort <= 65535)))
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
