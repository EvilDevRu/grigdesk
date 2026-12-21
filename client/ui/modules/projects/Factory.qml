pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var page
    readonly property var labels: page.labels
    readonly property var session: page.session
    readonly property bool available: !!session.item?.profile.present && !session.archive
    readonly property bool mobile: page.mobile
    readonly property int inset: page.inset
    readonly property var categories: [labels.projectModels, labels.projectRunners, labels.projectVariables]
    readonly property var rows: (session.groups || []).filter(r => category === 0 ? r.kind === "model"
        : category === 1 ? ["runner", "raw"].includes(r.kind) : r.kind === "variable")
    property int category: 0
    spacing: 0

    /**
     * Для чтения в списке оставляем только заданные значения. Полные
     * имена полей и режим наследования видны в карточке конкретной роли.
     */
    function summary(group) {
        const parts = group.fields.filter(f => f.name !== "speed" && f.value).map(f => f.value)

        return parts.join(group.kind === "runner" ? "  →  " : "  ·  ")
            || (group.kind === "model" ? labels.projectInherit : labels.boardNone)
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.heading
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        spacing: Skin.space.md
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: view.labels.projectProfile
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "project-config-refresh"
            visible: view.available
            flatStyle: true
            enabled: !view.session.config.busy && !view.session.writing
            description: view.labels.projectReadProfile
            text: view.mobile ? "" : description
            symbol: "refresh"
            onClicked: view.session.readTab()
        }
    }
    RowLayout {
        visible: view.available
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.bottomMargin: Skin.space.lg
        spacing: Skin.space.xs
        Repeater {
            model: view.categories
            delegate: DeskButton {
                required property int index
                required property string modelData
                objectName: "project-factory-tab-" + index
                Layout.fillWidth: view.mobile
                Layout.minimumWidth: 0
                text: modelData
                selected: view.category === index
                flatStyle: true
                onClicked: view.category = index
            }
        }
        Item {
            visible: !view.mobile
            Layout.fillWidth: true
        }
    }
    Caption {
        visible: view.available && view.session.dirty
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        text: view.labels.projectSaveFirst
        color: Skin.colors.pending
        wrapMode: Text.Wrap
    }

    StateMessage {
        visible: !view.available || !view.rows.length || !!view.session.configFailure
        Layout.fillWidth: true
        Layout.fillHeight: !list.visible
        Layout.margins: view.inset
        labels: view.labels
        emptyText: view.session.archive ? labels.projectArchivedProfile
            : view.available ? labels.noRows : labels.projectNoProfile
        busy: view.session.config.busy
        failure: view.session.configFailure
    }
    ListView {
        id: list
        visible: view.available && count > 0
        objectName: "project-settings"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        Layout.minimumHeight: 0
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.bottomMargin: view.inset
        model: view.rows
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        delegate: AbstractButton {
            id: row
            required property int index
            required property var modelData
            readonly property var group: modelData
            readonly property var speed: group.fields.find(f => f.name === "speed")
            readonly property string title: group.kind === "raw" || group.kind === "variable"
                ? group.fields[0].key : group.role && group.role !== "DEFAULT"
                ? group.role : view.labels.projectDefaultRole
            readonly property string subtitle: group.provider || group.file || ""
            readonly property string details: [subtitle, view.summary(group)].filter(Boolean).join("  ·  ")
            objectName: "project-config-" + index
            width: list.width
            height: Skin.sizes.taskRow
            horizontalPadding: Skin.space.lg
            verticalPadding: 0
            enabled: !view.session.config.busy && !view.session.writing
            Accessible.name: [title, details, speed?.value].join(" ")
            onClicked: view.page.editConfig(group)
            background: ActionSurface {
                control: row
                radius: Skin.radius.button
                Separator {
                    anchors.bottom: parent.bottom
                    width: parent.width
                }
            }
            contentItem: RowLayout {
                spacing: Skin.space.md
                Glyph {
                    visible: !view.mobile
                    name: row.group.kind === "model" ? "spark" : row.group.kind === "runner"
                        ? "person" : "file"
                    ink: Skin.colors.muted
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.xs
                    Caption {
                        Layout.fillWidth: true
                        text: row.title
                        font.pixelSize: Skin.text.label
                        font.weight: Skin.text.strong
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: row.details
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                    }
                }
                Badge {
                    visible: !!row.speed
                    labelText: view.page.speedLabel(row.speed?.value)
                    tone: row.speed?.value ? Skin.colors.accent : Skin.colors.muted
                }
                Glyph {
                    name: row.group.editable && !view.session.dirty ? "edit" : "lock"
                    ink: Skin.colors.muted
                    size: Skin.sizes.iconSmall
                }
            }
        }
    }
}
