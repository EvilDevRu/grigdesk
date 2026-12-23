pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

SettingsDialog {
    id: editor

    required property var driver
    property var form: null
    property var values: ({})
    property bool tested: false
    readonly property var translations: ({
        "core.trackerPortal": labels.prefTrackerPortal,
        "core.trackerAuthMode": labels.prefTrackerAuthMode,
        "core.trackerAuthToken": labels.prefTrackerAuthToken,
        "core.trackerAuthPassword": labels.prefTrackerAuthPassword,
        "core.trackerAccessToken": labels.prefTrackerAuthToken,
        "core.trackerEmail": labels.prefTrackerEmail,
        "core.trackerLogin": labels.prefTrackerLogin,
        "core.trackerPassword": labels.prefTrackerPassword
    })

    title: driver?.name || ""
    verb: labels.prefTrackerSave
    allowed: !!form
    onProceed: submit("save")
    onDismiss: close()
    onClosed: {
        form = null
        values = {}
        tested = false
    }

    function label(field, fallback) {
        return field?.text || translations[field?.key] || fallback
    }

    function change(key, value) {
        tested = false
        actions.error = ""
        values = Object.assign({}, values, {[key]: String(value)})
    }

    // Запрашиваем значения при каждом открытии. Ключи и пароли не входят
    // в исходное состояние, а список досок продолжает жить в общем черновике.
    function start() {
        const query = {
            resource: "tracker",
            id: driver.id,
            action: "form"
        }
        actions.run(query, reply => {
            if (reply.error) {
                return
            }
            const initial = {}
            for (const field of reply.info.fields) {
                const fallback = field.type === "boolean" ? false : ""
                initial[field.key] = String(field.value ?? fallback)
            }
            values = initial
            form = reply.info
            open()
        })
    }

    // Скрытые поля другого способа входа не используются. Секреты остаются
    // только в редакторах текущего диалога до сохранения или закрытия.
    function submit(action) {
        tested = false
        const input = {}
        for (let i = 0; i < fields.count; i++) {
            const row = fields.itemAt(i)
            if (row.visible) {
                input[row.modelData.key] = row.input
            }
        }
        const query = {
            resource: "tracker",
            id: driver.id,
            action,
            revision: form.revision,
            input
        }
        actions.run(query, reply => {
            if (reply.unknown || !reply.error && action === "save") {
                const session = pane.session
                close()
                if (reply.unknown) {
                    pane.message = labels.settingsUnknown
                } else if (!session.savedTrackers.includes(query.id)) {
                    session.savedTrackers = session.savedTrackers.concat([query.id])
                }
                session.load("trackers", "", true)
            } else if (!reply.error) {
                tested = true
            }
        })
    }

    body: [
        Repeater {
            id: fields
            model: editor.form?.fields || []
            ColumnLayout {
                id: row
                required property var modelData
                readonly property string name: editor.label(modelData.label, modelData.key)
                readonly property var condition: modelData.visibleIf
                readonly property string input: modelData.secret ? field.text
                    : editor.values[modelData.key] || ""

                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !condition || editor.values[condition.field] === condition.equals
                spacing: Skin.space.sm

                Caption {
                    Layout.fillWidth: true
                    wrapMode: Text.Wrap
                    text: row.name + (row.modelData.required ? " *" : "")
                }
                Choice {
                    objectName: "trackerChoice-" + row.modelData.key
                    Layout.fillWidth: true
                    visible: row.modelData.type === "select"
                    label: row.name
                    value: row.input
                    items: (row.modelData.options || []).map(option =>
                        ({id: option.value, label: editor.label(option.label, option.value)}))
                    onPicked: id => editor.change(row.modelData.key, id)
                }
                DeskToggle {
                    objectName: "trackerToggle-" + row.modelData.key
                    visible: row.modelData.type === "boolean"
                    label: row.name
                    checked: row.input === "true"
                    onClicked: editor.change(row.modelData.key, !checked)
                }
                SettingsCredential {
                    id: field
                    objectName: "trackerField-" + row.modelData.key
                    visible: ["string", "number"].includes(row.modelData.type)
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    sensitive: row.modelData.secret
                    labels: editor.labels
                    Accessible.name: row.name
                    text: row.modelData.secret ? "" : row.input
                    placeholderText: sensitive && editor.form?.configured ? labels.prefTrackerBlank : row.name
                    onTextEdited: editor.change(row.modelData.key, sensitive ? "" : text)
                    onCleared: editor.change(row.modelData.key, "")
                }
            }
        },
        SettingsHint {
            text: editor.tested ? editor.labels.prefTrackerTested : editor.labels.prefTrackerHint
            ink: editor.tested ? Skin.colors.ok : Skin.colors.accent
        },
        DeskButton {
            objectName: "trackerTest"
            text: editor.labels.prefChannelTest
            onClicked: editor.submit("test")
        }
    ]
}
