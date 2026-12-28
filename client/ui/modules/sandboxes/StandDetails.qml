pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Flickable {
    id: detail
    required property var pane
    required property var row
    readonly property var labels: pane.labels
    readonly property var view: pane.view
    readonly property var entry: row.entry
    readonly property string identity: row.key
    readonly property bool compact: width < Skin.limits.sandboxDetails
    readonly property int inset: compact ? Skin.space.xl : Skin.space.section
    readonly property var age: view.age(row)
    readonly property var alive: entry?.feAlive ?? entry?.standAlive
    readonly property color liveColor: alive == null ? Skin.colors.muted
        : alive ? Skin.colors.ok : Skin.colors.warn
    readonly property bool editable: pane.session.writable && !row.ambiguous && !row.running
    readonly property bool unknown: !row.profile && entry?.removableReason === "unknown_owner"
    readonly property bool canRemove: entry?.owner === "manual" && (unknown ? !!view.removable.length
        : !!entry.removable && view.removable.some(p => p.id === row.profile))
    property bool removing: false

    contentHeight: body.implicitHeight + 2 * inset
    contentWidth: width
    boundsBehavior: Flickable.StopAtBounds
    clip: true
    ScrollBar.vertical: ScrollBar {}

    onIdentityChanged: {
        contentY = 0
        removing = false
    }

    // На низком экране прокручиваем ровно до вариантов удаления.
    // Длинный журнал под ними не должен уводить их за край карточки.
    function showRemoval() {
        const bottom = body.y + removalOptions.y + removalOptions.height + inset

        contentY = Math.max(contentY, bottom - height)
    }

    component Meta: RowLayout {
        id: meta
        required property string iconName
        required property string label
        property color ink: Skin.colors.soft
        spacing: Skin.space.sm
        Glyph {
            name: meta.iconName
            size: Skin.sizes.iconSmall
            ink: meta.ink
        }
        Caption {
            text: meta.label
            font.pixelSize: detail.compact ? Skin.text.caption : Skin.text.body
            color: meta.ink
        }
    }

    ColumnLayout {
        id: body
        width: detail.width - 2 * detail.inset
        x: detail.inset
        y: detail.inset
        spacing: Skin.space.xl

        GridLayout {
            Layout.fillWidth: true
            columns: 2
            rowSpacing: Skin.space.sm
            columnSpacing: Skin.space.md
            RowLayout {
                Layout.fillWidth: true
                Layout.columnSpan: 2
                spacing: Skin.space.md
                Caption {
                    objectName: "sandbox-title"
                    Layout.minimumWidth: 0
                    Layout.maximumWidth: Math.max(0, body.width - copyId.width - Skin.space.lg
                        - (probe.visible ? probe.implicitWidth + Skin.space.md : 0))
                    text: (detail.compact && detail.pane.detailOnly ? "" : "#" + detail.row.task + "  ")
                        + detail.row.title
                    font.pixelSize: detail.compact ? Skin.text.panelTitle : Skin.text.dialogTitle
                    font.weight: Skin.text.bold
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                CopyValue {
                    id: copyId
                    objectName: "sandbox-copy-task"
                    pane: detail.pane
                    value: detail.row.task
                }
                Item {
                    Layout.fillWidth: true
                }
                Rectangle {
                    id: probe
                    visible: !!detail.entry && !detail.compact
                    implicitWidth: status.implicitWidth + Skin.space.xxl
                    implicitHeight: Skin.sizes.avatarRow
                    radius: Skin.radius.badge
                    color: Qt.alpha(detail.liveColor, 0.1)
                    RowLayout {
                        id: status
                        anchors.centerIn: parent
                        spacing: Skin.space.md
                        Dot {
                            color: detail.liveColor
                        }
                        Caption {
                            objectName: "sandbox-availability"
                            text: detail.view.availability(detail.entry)
                            font.pixelSize: Skin.text.caption
                            color: detail.liveColor
                        }
                    }
                }
            }

            Flow {
                Layout.columnSpan: detail.compact || !detail.canRemove ? 2 : 1
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredHeight: childrenRect.height
                spacing: detail.compact ? Skin.space.md : Skin.space.xl
                RowLayout {
                    height: Skin.sizes.avatarGroup
                    spacing: Skin.space.sm
                    Avatar {
                        project: detail.row.profile
                        title: detail.row.project
                        icon: detail.view.catalog.project(project)?.icon || ""
                        size: Skin.sizes.avatarGroup
                    }
                    Caption {
                        Layout.maximumWidth: body.width * 0.56
                        text: detail.row.project
                        color: Skin.colors.soft
                    }
                }
                Meta {
                    visible: detail.entry?.slot != null
                    height: Skin.sizes.avatarGroup
                    iconName: "server"
                    label: detail.labels.sandboxSlot.replace("{n}", detail.entry?.slot ?? "")
                }
                Meta {
                    height: Skin.sizes.avatarGroup
                    iconName: "clock"
                    label: detail.age.label
                    ink: detail.age.old ? Skin.colors.pending : Skin.colors.soft
                    ToolTip.visible: ageHover.hovered
                    ToolTip.delay: Skin.motion.hint
                    ToolTip.text: detail.age.hint
                    HoverHandler {
                        id: ageHover
                    }
                }
                Meta {
                    visible: !!detail.entry
                    height: Skin.sizes.avatarGroup
                    iconName: detail.row.pipeline ? "pipeline" : "person"
                    label: detail.row.pipeline ? detail.labels.pipeline : detail.labels.sandboxOwn
                }
                Meta {
                    visible: !!detail.entry && detail.compact
                    height: Skin.sizes.avatarGroup
                    iconName: "browser"
                    label: detail.view.availability(detail.entry)
                    ink: detail.liveColor
                }
            }
            DeskButton {
                objectName: "sandbox-removal"
                visible: detail.canRemove
                Layout.alignment: detail.compact ? Qt.AlignLeft : Qt.AlignRight
                Layout.columnSpan: detail.compact ? 2 : 1
                symbol: "trash"
                dropdown: true
                dropdownOpen: detail.removing
                hoverColor: Qt.alpha(Skin.colors.warn, 0.12)
                text: detail.labels.sandboxRemove
                ink: Skin.colors.warn
                enabled: detail.editable
                onClicked: {
                    detail.removing = !detail.removing
                    if (detail.removing) {
                        Qt.callLater(detail.showRemoval)
                    }
                }
            }
        }
        ColumnLayout {
            id: removalOptions
            Layout.fillWidth: true
            visible: detail.canRemove && detail.removing && !detail.row.running
            spacing: Skin.space.lg
            Caption {
                Layout.fillWidth: true
                text: detail.unknown ? detail.labels.sandboxOwnerHint : detail.labels.sandboxRemovalHint
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                color: Skin.colors.soft
            }
            Flow {
                Layout.fillWidth: true
                Layout.preferredHeight: childrenRect.height
                spacing: Skin.space.md
                DeskButton {
                    objectName: "sandbox-keep"
                    text: detail.labels.sandboxKeep
                    enabled: detail.editable
                    onClicked: detail.pane.form.removeStand(detail.row, false)
                }
                DeskButton {
                    objectName: "sandbox-force"
                    text: detail.labels.sandboxForce
                    ink: Skin.colors.warn
                    enabled: detail.editable
                    onClicked: detail.pane.form.removeStand(detail.row, true)
                }
            }
        }

        GridLayout {
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.md
            visible: !!detail.entry?.site || !!detail.entry?.api
            columns: detail.compact || !detail.entry?.site || !detail.entry?.api ? 1 : 2
            columnSpacing: Skin.space.lg
            rowSpacing: Skin.space.md
            uniformCellWidths: true
            StandAddress {
                Layout.fillWidth: true
                visible: !!address
                pane: detail.pane
                title: detail.labels.sandboxSite
                address: detail.entry?.site || ""
                kind: "site"
                symbol: "browser"
            }
            StandAddress {
                Layout.fillWidth: true
                visible: !!address
                pane: detail.pane
                title: detail.labels.sandboxApi
                address: detail.entry?.api || ""
                kind: "api"
                symbol: "code"
            }
        }
        Caption {
            visible: detail.row.ambiguous
            Layout.fillWidth: true
            text: detail.labels.sandboxAmbiguous
            wrapMode: Text.Wrap
            elide: Text.ElideNone
            color: Skin.colors.pending
        }
        StandActivity {
            Layout.fillWidth: true
            row: detail.row
            pane: detail.pane
        }
        StandFolders {
            Layout.fillWidth: true
            row: detail.row
            pane: detail.pane
        }
        Separator {
            Layout.fillWidth: true
            visible: actions.visible
        }
        Flow {
            id: actions
            Layout.fillWidth: true
            Layout.preferredHeight: childrenRect.height
            spacing: Skin.space.md
            visible: !!detail.entry?.actions.length && !!detail.row.profile
            Caption {
                height: Skin.sizes.button
                text: detail.labels.sandboxActions
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
                rightPadding: Skin.space.md
            }
            Repeater {
                model: detail.entry?.actions || []
                delegate: DeskButton {
                    required property var modelData
                    objectName: "sandbox-action-" + modelData.id
                    width: Math.min(implicitWidth, body.width)
                    symbol: "play"
                    text: modelData.label
                    description: modelData.description || text
                    enabled: detail.editable
                    onClicked: detail.pane.form.run(detail.row, modelData)
                }
            }
        }
        Separator {
            Layout.fillWidth: true
            visible: journal.visible
        }
        JobLog {
            id: journal
            Layout.fillWidth: true
            row: detail.row
            pane: detail.pane
        }
        Separator {
            Layout.fillWidth: true
            visible: lockReason.visible
        }
        RowLayout {
            id: lockReason
            Layout.fillWidth: true
            visible: detail.row.pipeline || (!!detail.entry && !detail.canRemove)
            spacing: Skin.space.md
            Glyph {
                name: "lock"
                ink: Skin.colors.muted
                size: Skin.sizes.iconSmall
            }
            Caption {
                objectName: "sandbox-removal-lock"
                Layout.fillWidth: true
                text: {
                    const labels = detail.labels
                    switch (detail.entry?.removableReason) {
                    case "job_running":
                        return labels.sandboxBusy
                    case "unknown_owner":
                        return labels.sandboxOwnerHint
                    case "pipeline_owned":
                        return labels.sandboxOwned
                    default:
                        return detail.row.pipeline ? labels.sandboxOwned
                            : detail.row.running ? labels.sandboxBusy : labels.sandboxUnsupported
                    }
                }
                color: Skin.colors.muted
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                font.pixelSize: Skin.text.caption
            }
        }
    }
}
