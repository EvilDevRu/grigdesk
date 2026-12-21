pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import QtQuick.Dialogs
import "../../components"
import "../../theme"

Flickable {
    id: view
    required property var page
    readonly property var labels: page.labels
    readonly property var session: page.session
    readonly property var form: page.form
    readonly property bool writable: session.writable
    readonly property var dialog: iconPicker.visible ? iconPicker : null
    readonly property bool narrow: width < Skin.limits.panel
    clip: true
    contentHeight: body.implicitHeight + 2 * page.inset
    boundsBehavior: Flickable.StopAtBounds
    ScrollBar.vertical: ScrollBar {}

    component Heading: Caption {
        font.weight: Skin.text.medium
        color: Skin.colors.soft
    }
    component Field: Search {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        searchIcon: false
        readOnly: !view.writable
        clearLabel: view.labels.clear
    }

    FileDialog {
        id: iconPicker
        title: view.labels.projectIcon
        nameFilters: [view.labels.projectImages + " (" + view.page.host.reader.projectIconFilter() + ")"]
        onAccepted: {
            const icon = view.page.host.reader.projectIcon(selectedFile)

            if (icon) {
                view.form.icon = icon
                view.session.failure = ""
            } else {
                view.session.failure = "projectBadIcon"
            }
        }
    }

    ColumnLayout {
        id: body
        width: Math.max(0, view.width - 2 * view.page.inset)
        x: view.page.inset
        y: view.page.inset
        spacing: Skin.space.xxl
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.xl
            Avatar {
                project: view.form.project
                title: view.page.title
                icon: view.form.icon
                size: Skin.sizes.row
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.sm
                Heading {
                    text: view.labels.projectIcon
                }
                RowLayout {
                    visible: !view.session.archive
                    enabled: view.writable
                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    DeskButton {
                        objectName: "project-icon-choose"
                        visible: Qt.platform.os !== "android"
                        text: view.form.icon ? view.labels.projectReplaceIcon : view.labels.projectChooseIcon
                        symbol: "edit"
                        onClicked: iconPicker.open()
                    }
                    DeskButton {
                        visible: !!view.form.icon
                        flatStyle: true
                        text: view.narrow ? "" : view.labels.projectRemoveIcon
                        symbol: view.narrow ? "close" : ""
                        description: view.labels.projectRemoveIcon
                        onClicked: view.form.icon = ""
                    }
                    Item { Layout.fillWidth: true }
                }
            }
        }
        GridLayout {
            Layout.fillWidth: true
            columns: view.narrow ? 1 : 2
            columnSpacing: Skin.space.xl
            rowSpacing: Skin.space.lg
            ColumnLayout {
                Layout.fillWidth: true
                Layout.preferredWidth: 3
                Layout.minimumWidth: 0
                spacing: Skin.space.md
                Heading {
                    text: view.labels.projectTitle
                }
                Field {
                    objectName: "project-title"
                    text: view.form.title
                    maximumLength: 120
                    placeholderText: view.labels.projectTitle
                    invalid: !text.trim() && !activeFocus && !view.form.creating
                    onTextEdited: view.form.title = text
                    onCleared: view.form.title = ""
                }
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredWidth: 2
                spacing: Skin.space.md
                Heading {
                    text: view.labels.projectId
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.md
                    Field {
                        objectName: "project-id"
                        text: view.form.project
                        maximumLength: 41
                        readOnly: !view.form.creating || !view.writable
                        placeholderText: view.labels.projectId
                        invalid: view.form.error === "projectIdHint"
                        onTextEdited: {
                            view.form.identifier = text
                            view.form.automatic = false
                        }
                        onEditingFinished: {
                            if (!text && view.form.creating) {
                                view.form.automatic = true
                            }
                        }
                        onCleared: {
                            view.form.identifier = ""
                            view.form.automatic = true
                            text = Qt.binding(() => view.form.project)
                        }
                    }
                    DeskButton {
                        visible: !view.form.creating
                        flatStyle: true
                        symbol: "copy"
                        description: view.labels.projectCopyId
                        onClicked: view.page.host.reader.copy(view.form.project)
                    }
                }
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Heading {
                text: view.labels.boardDescription
            }
            TextArea {
                id: description
                objectName: "project-description"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.minimumHeight: Skin.sizes.composer
                text: view.form.description
                textFormat: TextEdit.PlainText
                readOnly: !view.writable
                wrapMode: Text.Wrap
                selectByMouse: true
                padding: Skin.space.lg
                color: Skin.colors.ink
                selectionColor: Skin.colors.accent
                selectedTextColor: Skin.colors.accentInk
                Accessible.name: view.labels.boardDescription
                background: FieldSurface {
                    focused: description.activeFocus
                    invalid: description.length > 2000
                }
                onTextChanged: {
                    if (activeFocus && view.writable) {
                        view.form.description = text
                    }
                }
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Heading { text: view.labels.projectTags }
            Flow {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: view.form.tags.length > 0
                spacing: Skin.space.sm
                Repeater {
                    model: view.form.tags
                    delegate: DeskButton {
                        required property string modelData
                        required property int index
                        width: Math.min(implicitWidth, body.width)
                        enabled: view.writable
                        text: modelData
                        symbol: enabled ? "close" : ""
                        description: view.labels.projectRemoveTag.replace("{tag}", modelData)
                        onClicked: view.form.tags = view.form.tags.filter((t, i) => i !== index)
                    }
                }
            }
            Field {
                visible: !view.session.archive
                objectName: "project-tags"
                maximumLength: 680
                text: view.form.newTags
                placeholderText: view.labels.projectTagInput
                invalid: view.form.error === "projectTagsHint"
                onTextEdited: view.form.newTags = text
                onCleared: view.form.newTags = ""
                onAccepted: {
                    if (!invalid && !readOnly) {
                        view.form.tags = view.form.allTags
                        view.form.newTags = ""
                    }
                }
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Heading { text: view.labels.projectMainFolder }
            Choice {
                objectName: "project-default"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                label: view.labels.projectMainFolder
                value: view.form.primary
                enabled: view.writable && view.form.repos.length > 0
                items: [{
                    id: "",
                    label: view.form.needsPrimary ? view.labels.projectPickPrimary
                        : view.form.repos.length ? view.labels.projectFirst : view.labels.boardNone
                }].concat(view.form.repos.map(r => ({
                    id: r.key,
                    label: r.key + "   ·   " + r.dir
                })))
                onPicked: id => view.form.choose(id)
            }
            DeskButton {
                visible: !view.session.archive
                objectName: "project-passport-add"
                text: view.labels.projectAddFolder
                symbol: "plus"
                flatStyle: true
                enabled: view.writable && view.form.repos.length < 32
                onClicked: view.page.editRepo()
            }
        }
        Caption {
            Layout.fillWidth: true
            visible: !!text
            text: (view.session.item?.warnings || []).join("\n")
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            color: Skin.colors.pending
        }
        Separator {
            visible: !view.form.creating
            Layout.fillWidth: true
        }
        DeskButton {
            visible: !view.form.creating
            objectName: "project-passport-links"
            symbol: view.session.archive ? "minus" : "archive"
            flatStyle: true
            ink: Skin.colors.warn
            text: view.session.archive ? view.labels.projectLinksDelete : view.labels.projectLinksArchive
            onClicked: view.session.showTab(2)
        }
    }
}
