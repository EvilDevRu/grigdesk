pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Flickable {
    id: editor
    required property var pane
    readonly property var labels: pane.labels
    readonly property var ssh: pane.ssh
    readonly property var record: pane.editing || ({})
    readonly property var projects: pane.catalog.projects.filter(p => !p.archivedAt)
        .map(p => ({id: p.id, label: p.title || p.id}))
    readonly property string current: pane.host.context.project
    readonly property bool existing: !!record.id
    readonly property bool valid: !!project && !!label.text.trim() && !!role.text.trim()
        && !!address.text.trim() && !!user.text.trim() && port.acceptableInput
        && /^[0-9]+$/.test(port.text)
    property string project: record.projectId || (projects.some(p => p.id === current)
        ? current : projects[0]?.id || "")
    property bool removing: false

    clip: true
    boundsBehavior: Flickable.StopAtBounds
    contentWidth: width
    contentHeight: form.implicitHeight + 2 * Skin.space.panel
    ScrollBar.vertical: ScrollBar {}

    /**
     * Форма хранит только публичные поля адреса. Пароль никогда не входит
     * в создаваемую или изменяемую запись подключения.
     */
    function save() {
        if (valid && !removing) {
            ssh.perform("save", {profile: {
                id: record.id || "",
                projectId: project,
                label: label.text.trim(),
                role: role.text.trim(),
                user: user.text.trim(),
                host: address.text.trim(),
                port: Number(port.text)
            }})
        }
    }

    ColumnLayout {
        id: form
        x: Skin.space.panel
        y: Skin.space.panel
        width: Math.max(0, parent.width - x * 2)
        spacing: Skin.space.md
        enabled: !editor.ssh.busy

        RowLayout {
            Layout.fillWidth: true
            DeskButton {
                objectName: "ssh-cancel-profile"
                flatStyle: true
                symbol: "back"
                description: editor.labels.cancel
                onClicked: editor.pane.edit(null)
            }
            Caption {
                Layout.fillWidth: true
                text: editor.existing ? editor.labels.sshEdit : editor.labels.sshAdd
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            visible: !editor.removing
            spacing: Skin.space.md
            Caption {
                text: editor.labels.project
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            Choice {
                objectName: "ssh-project"
                Layout.fillWidth: true
                label: editor.labels.project
                value: editor.project
                items: editor.projects
                onPicked: id => editor.project = id
            }
            Caption {
                visible: !editor.project
                Layout.fillWidth: true
                text: editor.labels.sshNeedProject
                color: Skin.colors.pending
                wrapMode: Text.Wrap
            }
            Field {
                id: label
                name: "ssh-label"
                title: editor.labels.sshLabel
                text: editor.record.label || ""
            }
            Field {
                id: role
                name: "ssh-role"
                title: editor.labels.sshRole
                text: editor.record.role || ""
            }
            Field {
                id: address
                name: "ssh-host"
                title: editor.labels.sshHost
                text: editor.record.host || ""
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Field {
                    id: user
                    name: "ssh-user"
                    title: editor.labels.sshUser
                    text: editor.record.user || ""
                }
                Field {
                    id: port
                    name: "ssh-port"
                    Layout.maximumWidth: Skin.sizes.button * 2 + Skin.space.section
                    title: editor.labels.sshPort
                    text: String(editor.record.port || 22)
                    inputMethodHints: Qt.ImhDigitsOnly
                    validator: IntValidator {
                        bottom: 1
                        top: 65535
                        locale: "C"
                    }
                    maximumLength: 5
                }
            }
        }
        StateMessage {
            Layout.fillWidth: true
            visible: !!editor.ssh.issue
            failure: editor.ssh.issue
            labels: editor.labels
        }
        DeskButton {
            objectName: "ssh-save"
            visible: !editor.removing
            Layout.fillWidth: true
            text: editor.labels.sshSave
            enabled: editor.valid
            primary: true
            onClicked: editor.save()
        }
        DeskButton {
            objectName: "ssh-remove"
            visible: editor.existing && !editor.removing
            Layout.fillWidth: true
            text: editor.labels.sshRemove
            flatStyle: true
            ink: Skin.colors.warn
            onClicked: editor.removing = true
        }
        Caption {
            visible: editor.removing
            Layout.fillWidth: true
            text: editor.existing ? editor.record.label + " · " + editor.record.role + "\n"
                + editor.pane.address(editor.record) + "\n\n" + editor.labels.sshRemoveHint : ""
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        DeskButton {
            objectName: "ssh-confirm-remove"
            visible: editor.removing
            Layout.fillWidth: true
            text: editor.labels.sshConfirmRemove
            ink: Skin.colors.warn
            onClicked: editor.ssh.perform("remove", {profile: editor.record})
        }
        DeskButton {
            visible: editor.removing
            Layout.fillWidth: true
            text: editor.labels.cancel
            onClicked: editor.removing = false
        }
    }

    component Field: ColumnLayout {
        id: entry
        required property string name
        required property string title
        property alias text: input.text
        property alias validator: input.validator
        property alias maximumLength: input.maximumLength
        property alias inputMethodHints: input.inputMethodHints
        readonly property alias acceptableInput: input.acceptableInput

        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.xs
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: entry.title
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Search {
            id: input
            objectName: entry.name
            Accessible.name: entry.title
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            searchIcon: false
            clearLabel: editor.labels.clear
            maximumLength: 1024
            invalid: !acceptableInput
        }
    }
}
