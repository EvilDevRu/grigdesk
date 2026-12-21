pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: editor
    required property var page
    readonly property var labels: page.labels
    readonly property var session: page.session
    readonly property bool writable: !!group?.editable && session.writable && !session.dirty
    readonly property string title: group?.kind === "raw" || group?.kind === "variable"
        ? group.fields[0].key : group?.file || [group?.role || labels.projectDefaultRole,
            group?.provider].filter(Boolean).join("  ·  ")
    readonly property var fields: group?.fields || []
    readonly property var changed: fields.filter(f => (f.value ?? "") !== values[f.key])
    readonly property bool valid: changed.every(f => accepts(f, values[f.key]))
    property var group: null
    property var values: ({})
    property bool review: false
    objectName: "project-config-editor"
    targetHeight: body.implicitHeight + 2 * padding
    closePolicy: session.writing ? Popup.NoAutoClose : Popup.CloseOnEscape

    /**
     * Исходные значения сохраняем отдельно от ввода. Пробелы в строках
     * переменных значимы, поэтому нормализацию при подтверждении не делаем.
     */
    function show(item) {
        const initial = {}

        for (const field of item.fields) {
            initial[field.key] = field.value ?? ""
        }

        group = null
        values = initial
        review = false
        group = item
        scroll.contentY = 0
        session.failure = ""
        open()
    }

    function update(key, value) {
        const next = Object.assign({}, values)
        next[key] = value
        values = next
    }

    /**
     * Проверка до перехода к сводке повторяет ограничения полей профиля.
     * Модели и переменные используют разные наборы допустимых символов.
     */
    function accepts(field, value) {
        const provider = /^[a-z][a-z0-9_-]{0,63}$/

        if (field.name === "value") {
            return value.length <= 2000 && !/[\u0000-\u001f\u007f"'\\$\x60;]/.test(value)
        }
        if (field.name === "primary") {
            return provider.test(value)
        }
        if (field.name === "failover") {
            return value.length <= 1024 && (!value || value.split(",").every(id => provider.test(id)))
        }

        return /^[-A-Za-z0-9._,:/@=+]{0,512}$/.test(value)
    }

    /**
     * Сервер принимает пару исполнителей или связанную группу модели.
     * Для контроля конкурентной правки передаём снимок всей группы.
     */
    function submit() {
        const from = {}
        const to = {}

        for (const field of fields) {
            from[field.key] = field.value
        }
        for (const field of changed) {
            to[field.key] = values[field.key]
        }

        session.configure({
            id: group.id,
            from,
            to
        })
    }

    Connections {
        target: editor.session
        function onConfigured() {
            editor.close()
        }
    }

    contentItem: Flickable {
        id: scroll
        contentHeight: body.implicitHeight
        clip: true
        ScrollBar.vertical: ScrollBar {}
        boundsBehavior: Flickable.StopAtBounds
        ColumnLayout {
            id: body
            width: scroll.width
            spacing: Skin.space.lg
            Caption {
                Layout.fillWidth: true
                text: editor.review ? editor.labels.projectConfirmConfig : editor.title
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
            }
            Caption {
                visible: !editor.group?.editable
                Layout.fillWidth: true
                text: editor.group?.missing ? editor.labels.projectFileMissing : editor.labels.projectReadOnly
                color: Skin.colors.muted
                wrapMode: Text.Wrap
            }
            Repeater {
                model: editor.fields
                delegate: ColumnLayout {
                    id: row
                    required property var modelData
                    required property int index
                    readonly property var field: modelData
                    readonly property string value: editor.values[field.key] ?? ""
                    readonly property bool modified: value !== (field.value ?? "")
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.sm
                    Caption {
                        Layout.fillWidth: true
                        text: row.field.key
                        color: row.modified ? Skin.colors.accent : Skin.colors.soft
                        wrapMode: Text.WrapAnywhere
                        font.pixelSize: Skin.text.caption
                        font.family: Skin.text.mono
                    }
                    Choice {
                        visible: !editor.review && !!row.field.modes
                        objectName: "project-speed"
                        Layout.fillWidth: true
                        label: editor.labels.speed
                        enabled: editor.writable
                        items: [""].concat(row.field.modes || []).map(id => ({
                            id,
                            label: editor.page.speedLabel(id)
                        }))
                        value: row.value
                        onPicked: id => editor.update(row.field.key, id)
                    }
                    Search {
                        visible: !editor.review && !row.field.modes
                        objectName: "project-value-" + row.index
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: row.value
                        placeholderText: editor.labels.boardNone
                        Accessible.name: row.field.key
                        searchIcon: false
                        clearLabel: editor.labels.clear
                        maximumLength: Math.max(2000, (row.field.value || "").length)
                        invalid: row.modified && !editor.accepts(row.field, row.value)
                        readOnly: !editor.writable
                        onTextEdited: editor.update(row.field.key, text)
                        onCleared: editor.update(row.field.key, "")
                    }
                    Caption {
                        visible: editor.review
                        Layout.fillWidth: true
                        text: (row.field.value || "—") + (row.modified ? "  →  " + (row.value || "—") : "")
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                    }
                }
            }
            Caption {
                Layout.fillWidth: true
                visible: !!editor.session.failure || !editor.valid
                text: !editor.valid ? editor.labels.projectValue
                    : editor.labels[editor.session.failure] || editor.labels.invalid
                color: Skin.colors.warn
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.sm
                Item { Layout.fillWidth: true }
                DeskButton {
                    objectName: "project-config-cancel"
                    text: editor.review ? editor.labels.projectReturn : editor.labels.close
                    enabled: !editor.session.writing
                    onClicked: {
                        if (editor.review) {
                            editor.review = false
                        } else {
                            editor.close()
                        }
                    }
                }
                DeskButton {
                    objectName: "project-config-apply"
                    visible: !!editor.group?.editable && !editor.session.dirty
                    enabled: editor.writable && editor.valid && !!editor.changed.length
                    text: editor.review ? editor.labels.editorSave : editor.labels.projectReview
                    primary: true
                    onClicked: {
                        if (editor.review) {
                            editor.submit()
                        } else {
                            editor.review = true
                            scroll.contentY = 0
                        }
                    }
                }
            }
        }
    }
}
