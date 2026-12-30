pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: card
    required property var entry
    required property var db
    property bool live: !!entry?.profileId
    property bool editable: false
    property bool grouped: false
    property bool compact: false
    property bool connected: false
    signal edit()
    signal newSession()
    implicitHeight: compact ? Skin.sizes.shortRow : Skin.sizes.row
    Accessible.name: projectLabel.text + (compact ? "" : " " + detail.text)
    background: ActionSurface {
        control: card
        idle: card.live ? Skin.colors.panel : "transparent"
        radius: Skin.radius.card
        border.width: card.live || card.visualFocus ? Skin.sizes.border : 0
        border.color: card.visualFocus ? Skin.colors.accent : Skin.colors.line
    }
    contentItem: RowLayout {
        spacing: Skin.space.inlineGap
        Item {
            Layout.leftMargin: Skin.space.md
            implicitWidth: Skin.sizes.iconTitle
            implicitHeight: width
            Glyph {
                anchors.centerIn: parent
                name: "db"
                ink: card.live ? Skin.colors.ink : Skin.colors.soft
            }
            Dot {
                anchors.bottom: parent.bottom
                anchors.right: parent.right
                visible: card.live || card.connected
                color: Skin.colors.ok
            }
        }
        ColumnLayout {
            spacing: Skin.space.tiny
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            RowLayout {
                Layout.fillWidth: true
                spacing: card.width < Skin.limits.form ? Skin.space.xs : Skin.space.sm
                Caption {
                    id: projectLabel
                    Layout.minimumWidth: 0
                    Layout.fillWidth: card.compact && card.width < Skin.limits.form
                    text: !card.entry ? "" : card.grouped ? card.entry.label
                        : card.db.project(card.entry.projectId) + " / " + card.entry.label
                    font.weight: Skin.text.strong
                    font.pixelSize: Skin.text.label
                }
                DbBadge {
                    label: card.db.connectionNumber(card.entry)
                    visible: !!label
                    tone: Skin.colors.soft
                }
                DbBadge {
                    visible: !!card.entry?.prod
                    label: "PROD"
                    tone: Skin.colors.warn
                }
                DbBadge {
                    visible: card.compact && (card.entry?.role === "write" || card.width >= Skin.limits.form)
                    label: card.entry?.role === "write" ? card.db.labels.dbWrite : card.db.labels.dbReading
                    tone: card.entry?.role === "write" ? Skin.colors.warn : Skin.colors.ok
                }
                DbBadge {
                    visible: card.compact && card.live && card.entry?.via === "ssh"
                    label: "SSH"
                    tone: Skin.colors.accent
                }
                Glyph {
                    visible: !!card.entry?.agentAllowed
                    name: "shield"
                    size: Skin.sizes.iconDetail
                    ink: Skin.colors.ok
                }
                Item {
                    Layout.fillWidth: true
                    visible: !card.compact || card.width >= Skin.limits.form
                    implicitWidth: 0
                }
            }
            Caption {
                id: detail
                visible: !card.compact
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.caption
                color: card.live && card.entry?.readOnlyActive ? Skin.colors.ok : Skin.colors.muted
                text: !card.entry ? "" : card.db.info(card.entry) + " · "
                    + (card.entry.role !== "read" ? card.db.labels.dbWrite
                        : card.live || card.grouped ? card.db.labels.dbReading : card.db.labels.read)
            }
        }
        DeskButton {
            objectName: card.connected ? "db-new-session-" + card.entry.id : ""
            visible: card.connected
            symbol: "plus"
            ink: Skin.colors.accent
            description: card.db.labels.newConnectionSession
            flatStyle: true
            onClicked: card.newSession()
        }
        DeskButton {
            objectName: card.editable ? "db-edit-" + card.entry.id : ""
            visible: card.editable
            symbol: "edit"
            description: card.db.labels.dbEdit
            flatStyle: true
            onClicked: card.edit()
        }
        Glyph {
            visible: !card.editable && card.enabled
            Layout.rightMargin: Skin.space.lg
            name: "arrow"
            size: Skin.sizes.iconSmall
            ink: Skin.colors.muted
        }
    }
}
