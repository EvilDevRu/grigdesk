pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: view
    required property TelegramState controller
    required property bool back
    readonly property var labels: controller.labels
    readonly property var draft: controller.draft
    readonly property var value: draft.value
    readonly property var target: controller.current
    readonly property var rule: target?.rule
    readonly property bool inherited: !rule && !!target?.effective
    readonly property bool mutable: controller.editable || !controller.desk.localMode
    color: Skin.colors.side

    // Отсутствующий в справочнике проект или исполнитель остаётся выбран
    // по номеру. Сбой трекера не очищает сохранённые значения в правиле.
    function options(rows, empty, current) {
        const choices = [{id: "", label: empty}]
        for (const row of rows || []) {
            if (Number.isSafeInteger(row.id) && row.id > 0) {
                choices.push({id: String(row.id), label: row.name || "#" + row.id})
            }
        }
        if (current && !choices.some(option => option.id === current)) {
            choices.push({id: current, label: "#" + current})
        }
        return choices
    }

    component Field: ColumnLayout {
        property alias title: description.text
        property alias items: select.items
        property alias value: select.value
        property alias control: select.objectName
        signal chose(string id)
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.sm
        Caption {
            id: description
            Layout.fillWidth: true
            color: Skin.colors.soft
        }
        Choice {
            id: select
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            label: description.text
            onPicked: id => parent.chose(id)
        }
    }

    component Option: RowLayout {
        id: option
        required property string title
        required property string hint
        required property string field
        Layout.fillWidth: true
        spacing: Skin.space.md
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            Caption {
                Layout.fillWidth: true
                text: option.title
                font.pixelSize: Skin.text.label
            }
            Caption {
                Layout.fillWidth: true
                text: option.hint
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
        DeskToggle {
            objectName: "tg-" + option.field
            label: option.title
            checked: !!view.value[option.field]
            onClicked: view.draft.set(option.field, !checked)
        }
    }

    component Hint: Caption {
        Layout.fillWidth: true
        color: Skin.colors.muted
        font.pixelSize: Skin.text.caption
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.xxl
            Layout.rightMargin: Skin.space.lg
            Layout.preferredHeight: Skin.sizes.telegramHeader
            spacing: Skin.space.md
            DeskButton {
                objectName: "tg-rule-back"
                visible: view.back
                symbol: "back"
                flatStyle: true
                description: view.labels.tgBack
                onClicked: view.controller.pane = "thread"
            }
            Glyph {
                visible: !view.back
                name: "branch"
                size: Skin.sizes.iconTitle
                ink: Skin.colors.accent
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.tiny
                Caption {
                    Layout.fillWidth: true
                    text: !view.rule ? view.labels.tgNewRule : view.target?.thread
                        ? view.labels.tgTopicRule : view.labels.tgChatRule
                    font.pixelSize: Skin.text.panelTitle
                    font.weight: Skin.text.strong
                }
                Caption {
                    visible: view.back
                    Layout.fillWidth: true
                    text: view.target?.title || ""
                    color: Skin.colors.muted
                }
            }
            DeskButton {
                objectName: "tg-remove"
                visible: !!view.rule
                enabled: view.controller.editable && !view.draft.dirty
                flatStyle: true
                description: view.labels.tgDelete
                symbol: "trash"
                ink: hovered ? Skin.colors.warn : Skin.colors.muted
                onClicked: view.controller.changeRule("remove")
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            contentWidth: width
            contentHeight: form.implicitHeight + 2 * Skin.space.xxl
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            ScrollBar.vertical: ScrollBar {}
            Connections {
                target: view.controller
                function onSelectedChanged() {
                    scroll.contentY = 0
                }
            }
            ColumnLayout {
                id: form
                x: (parent.width - width) / 2
                y: view.back ? Skin.space.xl : Skin.space.xxl
                width: Math.min(scroll.width - 2 * Skin.space.xxl, Skin.sizes.telegramBubble)
                spacing: view.back ? Skin.space.lg : Skin.space.xl
                enabled: view.mutable
                Hint {
                    visible: view.inherited
                    text: view.labels.tgInherited
                    color: Skin.colors.pending
                }
                Field {
                    control: "tg-project"
                    title: view.labels.tgProject
                    value: view.value.project || ""
                    items: [{id: "", label: view.labels.tgPickProject}].concat(
                        (view.controller.policy?.projects || []).map(id => ({
                            id, label: view.controller.projectTitle(id)
                        })))
                    onChose: id => view.draft.set("project", id)
                }
                Field {
                    control: "tg-tracker"
                    title: view.labels.tgTrackerGroup
                    value: view.value.group || ""
                    items: view.options(view.controller.tracker?.groups, view.labels.tgNoGroup, value)
                    onChose: id => view.draft.set("group", id)
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.lg
                    Field {
                        title: view.labels.tgKind
                        value: view.value.kind || "bug"
                        items: [
                            {id: "bug", label: view.labels.tgBug},
                            {id: "wish", label: view.labels.tgWish}
                        ]
                        onChose: id => view.draft.set("kind", id)
                    }
                    Field {
                        title: view.labels.tgPriority
                        value: view.value.priority || "1"
                        items: [view.labels.tgLow, view.labels.tgMedium, view.labels.tgHigh]
                            .map((label, index) => ({id: String(index), label}))
                        onChose: id => view.draft.set("priority", id)
                    }
                }
                Field {
                    title: view.labels.tgAssignee
                    value: view.value.person || ""
                    items: view.options(view.controller.tracker?.users, view.labels.tgDefault, value)
                    onChose: id => view.draft.set("person", id)
                }
                Hint {
                    visible: !!view.controller.tracker?.partial
                    text: view.labels.tgTrackerFailed
                }
                Separator {
                    Layout.fillWidth: true
                    Layout.topMargin: Skin.space.xs
                    Layout.bottomMargin: Skin.space.xs
                }
                Caption {
                    text: view.labels.tgProcessing
                    font.pixelSize: Skin.text.brand
                    font.weight: Skin.text.strong
                }
                Option {
                    title: view.labels.tgAuto
                    hint: view.value.automatic ? view.labels.tgAutoDetail : view.labels.tgManual
                    field: "automatic"
                }
                GridLayout {
                    visible: !!view.value.automatic
                    Layout.fillWidth: true
                    columns: 2
                    columnSpacing: Skin.space.md
                    rowSpacing: Skin.space.xs
                    Hint {
                        text: view.labels.tgConfidence
                    }
                    Hint {
                        text: view.labels.tgDaily
                    }
                    Search {
                        objectName: "tg-confidence"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        clearLabel: view.labels.clear
                        placeholderText: view.labels.tgConfidence
                        searchIcon: false
                        text: view.draft.confidence
                        inputMethodHints: Qt.ImhFormattedNumbersOnly
                        maximumLength: 12
                        onTextEdited: view.draft.confidence = text
                        onCleared: view.draft.confidence = ""
                    }
                    Search {
                        objectName: "tg-daily"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        clearLabel: view.labels.clear
                        placeholderText: view.labels.tgDaily
                        searchIcon: false
                        text: view.draft.daily
                        inputMethodHints: Qt.ImhDigitsOnly
                        maximumLength: 3
                        onTextEdited: view.draft.daily = text
                        onCleared: view.draft.daily = ""
                    }
                }
                Hint {
                    visible: !!view.value.automatic && !!view.value.project && !view.draft.valid
                    text: view.labels.tgLimits
                    color: Skin.colors.warn
                }
                Option {
                    title: view.labels.tgNotify
                    hint: view.target?.thread ? view.labels.tgNotifyTopic : view.labels.tgNotifyChat
                    field: "notify"
                }
                Separator {
                    Layout.fillWidth: true
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    Glyph {
                        name: "lock"
                        size: Skin.sizes.iconSmall
                        ink: Skin.colors.muted
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        color: Skin.colors.soft
                        text: view.labels.tgAgent
                    }
                    DeskButton {
                        objectName: "tg-agent"
                        enabled: !!view.rule && view.controller.editable && !view.draft.dirty
                        flatStyle: true
                        text: view.controller.conflict ? view.labels.tgUnknown
                            : view.rule?.agentSearch ? view.labels.tgAllowed : view.labels.tgDenied
                        description: view.draft.dirty || !view.rule
                            ? view.labels.tgSaveBefore : view.labels.tgAgent
                        symbol: "right"
                        iconSize: Skin.sizes.iconArrow
                        onClicked: view.controller.changeRule("agent")
                    }
                }
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.xl
            Layout.rightMargin: Skin.space.xl
            Layout.preferredHeight: Skin.sizes.telegramHeader
            spacing: Skin.space.md
            readonly property bool showSave: view.draft.dirty || !view.rule
            DeskButton {
                visible: view.draft.dirty
                text: view.labels.reset
                enabled: !view.controller.writing
                onClicked: view.draft.load(view.target)
            }
            DeskButton {
                objectName: "tg-save"
                visible: parent.showSave
                enabled: view.draft.valid && view.draft.dirty && view.controller.editable
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                primary: true
                text: view.controller.writing ? view.labels.tgRulesBusy : view.labels.tgSave
                description: view.controller.desk.localMode ? text : view.labels.tgDemo
                onClicked: view.controller.changeRule("save")
            }
            Glyph {
                visible: !parent.showSave
                name: view.controller.connected ? "check" : "lock"
                ink: view.controller.connected ? Skin.colors.ok : Skin.colors.muted
            }
            Caption {
                visible: !parent.showSave
                Layout.fillWidth: true
                color: Skin.colors.muted
                text: view.controller.conflict ? view.labels.tgChanged
                    : !view.controller.connected ? view.labels.tgReadOnly : view.labels.tgSaved
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
    }
}
