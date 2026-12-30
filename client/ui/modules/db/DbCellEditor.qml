pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var db: pane.db
    readonly property var labels: pane.labels
    readonly property var cell: db.tabs.cell
    readonly property string field: db.result?.fields[cell?.column] || ""
    readonly property var before: cell?.cells[cell.column] ?? null
    readonly property var after: asNull ? null : editor.text
    readonly property bool wide: width >= Skin.limits.dbFilters
    property bool asNull: false
    property var plan: null
    signal close()

    spacing: Skin.space.sm

    // Передаём позицию в исходной выборке. Ключ и предыдущее значение
    // сервер читает из своего результата, клиент их не конструирует.
    function preview() {
        db.send("previewCell", {
            id: db.selected,
            sourceId: db.result.queryId,
            index: cell.index,
            field: field,
            value: after
        })
    }

    Connections {
        target: view.db
        function onCompleted(kind, page) {
            if (kind === "previewCell") {
                view.plan = page.plan
            }
        }
    }

    RowLayout {
        Layout.fillWidth: true
        DeskButton {
            objectName: "db-cancel-edit"
            symbol: "back"
            flatStyle: true
            description: view.labels.cancel
            onClicked: view.close()
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: view.db.databaseName + " / " + view.db.table + " / " + view.field
            font.weight: Skin.text.strong
        }
        DbBadge {
            label: view.labels.dbWrite
            tone: Skin.colors.warn
        }
    }
    GridLayout {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        columns: view.wide ? 2 : 1
        columnSpacing: Skin.space.lg
        rowSpacing: Skin.space.sm

        ColumnLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: 1
            Caption {
                text: view.labels.dbBefore
                color: Skin.colors.muted
                Layout.preferredHeight: Skin.sizes.button
            }
            ScrollView {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                clip: true
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                DbSource {
                    objectName: "db-cell-before"
                    extension: "txt"
                    text: view.before ?? "NULL"
                    Accessible.name: view.labels.dbBefore
                }
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.preferredWidth: 1
            RowLayout {
                Layout.fillWidth: true
                Layout.preferredHeight: Skin.sizes.button
                Caption {
                    text: view.labels.dbAfter
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: Skin.colors.accent
                }
                Caption {
                    text: "NULL"
                }
                DeskToggle {
                    objectName: "db-cell-null"
                    compact: true
                    label: "NULL"
                    checked: view.asNull
                    enabled: !view.plan
                    onClicked: view.asNull = !view.asNull
                }
            }
            ScrollView {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                clip: true
                ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
                DbSource {
                    id: editor
                    objectName: "db-cell-after"
                    extension: "txt"
                    readOnly: !!view.plan || view.asNull
                    text: view.before ?? ""
                    color: view.asNull ? "transparent" : Skin.colors.ink
                    Accessible.name: view.labels.dbAfter
                    Caption {
                        anchors.fill: parent
                        anchors.margins: Skin.space.md
                        visible: view.asNull
                        color: Skin.colors.muted
                        text: "NULL"
                    }
                }
            }
        }
    }
    DbText {
        visible: !!view.plan
        color: Skin.colors.pending
        text: view.labels.dbEditHint
    }
    ScrollView {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: Skin.sizes.field * 2
        Layout.minimumWidth: 0
        visible: !!view.plan
        clip: true
        ScrollBar.horizontal.policy: ScrollBar.AlwaysOff
        DbSource {
            objectName: "db-update-plan"
            text: !view.plan ? "" : view.plan.text + "\n\n" + view.labels.dbParams
                + "\n" + JSON.stringify(view.plan.params, null, 2)
            Accessible.name: view.labels.dbPreviewChange
        }
    }
    RowLayout {
        Layout.fillWidth: true
        DeskButton {
            visible: !!view.plan
            symbol: "edit"
            text: view.wide ? view.labels.dbReturnToEdit : ""
            description: view.labels.dbReturnToEdit
            onClicked: view.plan = null
        }
        DeskButton {
            objectName: "db-preview-edit"
            visible: !view.plan
            enabled: view.before !== view.after && (view.asNull || editor.length <= 65536)
            text: view.labels.dbPreviewChange
            Layout.fillWidth: true
            primary: true
            onClicked: view.preview()
        }
        DeskButton {
            objectName: "db-confirm-edit"
            visible: !!view.plan
            text: view.labels.dbAcceptChange
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            primary: true
            onClicked: {
                if (view.db.saveCell(view.plan)) {
                    view.close()
                }
            }
        }
    }
}
