pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: view
    required property InboxState controller
    readonly property var labels: controller.labels
    readonly property var card: controller.card
    readonly property bool compact: width < Skin.limits.panel
    readonly property bool shortView: height < Skin.limits.shortSheet
    readonly property int inset: compact ? Skin.space.panel : Skin.space.section
    readonly property string url: Format.incomingLink(card)
    readonly property bool showCard: !!controller.target && (controller.single || !controller.filtered
        || controller.matches.some(row => row.ref === controller.target.ref))
    readonly property bool finished: !!card && !controller.pending.length
    readonly property string warning: controller.failure || controller.notice
        || (controller.filesOmitted ? "inboxWithoutFiles" : "")

    spacing: 0

    RowLayout {
        visible: view.showCard
        Layout.fillWidth: true
        Layout.leftMargin: view.controller.single ? Skin.space.xs : view.inset
        Layout.rightMargin: view.inset
        Layout.topMargin: view.shortView ? Skin.space.xs : Skin.space.xl
        Layout.bottomMargin: Layout.topMargin
        spacing: Skin.space.itemInset
        DeskButton {
            objectName: "inbox-close"
            visible: view.controller.single
            symbol: "back"
            flatStyle: true
            description: view.labels.panelBack
            onClicked: view.controller.back()
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm
            Caption {
                objectName: "inbox-title"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: view.compact ? Skin.text.compactTitle : Skin.text.pageTitle
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                maximumLineCount: view.shortView ? 1 : 2
                text: view.card?.title || view.card?.source?.title || view.labels.inbox
            }
            RowLayout {
                visible: !!view.card && !view.shortView
                Layout.fillWidth: true
                spacing: Skin.space.md
                InboxMark {
                    channel: view.card?.channel?.id || ""
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: [view.card?.channel?.label, view.card?.source?.title,
                        view.controller.projectTitle(view.card?.project)]
                        .filter(Boolean).join("  ·  ")
                    color: Skin.colors.muted
                    font.pixelSize: view.compact ? Skin.text.caption : Skin.text.body
                }
            }
        }
        DeskButton {
            objectName: "inbox-source"
            visible: !!view.url
            enabled: view.controller.desk.localMode
            flatStyle: true
            symbol: "external"
            description: view.card?.channel?.id === "github"
                ? view.labels.inboxGitHub : view.labels.tgExternal
            text: view.compact ? "" : description
            onClicked: view.controller.sourceReader.openWebLink(view.url)
        }
        DeskButton {
            objectName: "inbox-reload"
            visible: view.controller.single && !!view.warning
            enabled: !view.controller.loading && !view.controller.writer.running
            symbol: "refresh"
            flatStyle: true
            description: view.labels.reload
            onClicked: view.controller.reload()
        }
    }
    Separator {
        visible: view.showCard
        Layout.fillWidth: true
    }
    RowLayout {
        objectName: "inbox-analyzing"
        visible: view.showCard && view.controller.analyzing
        Layout.fillWidth: true
        Layout.topMargin: Skin.space.md
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        spacing: Skin.space.md

        BusyIndicator {
            running: visible
            Layout.preferredWidth: Skin.sizes.iconTitle
            Layout.preferredHeight: Skin.sizes.iconTitle
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: view.labels.inboxAnalyzing
            color: Skin.colors.soft
            wrapMode: Text.Wrap
        }
    }
    Caption {
        objectName: "inbox-receipt"
        visible: view.showCard && !!text
        Layout.topMargin: Skin.space.md
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.fillWidth: true
        text: view.controller.receipt
        color: Skin.colors.ok
    }
    Caption {
        objectName: "inbox-warning"
        visible: view.showCard && !!view.warning
        Layout.topMargin: Skin.space.md
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.fillWidth: true
        text: [view.labels[view.warning] || view.labels.invalid,
            view.controller.filesOmitted && view.controller.notice && view.labels.inboxWithoutFiles]
            .filter(Boolean).join("\n")
        color: Skin.colors.warn
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }

    Item {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0

        StateMessage {
            visible: !view.showCard || (!view.card && !view.warning)
            anchors.centerIn: parent
            width: parent.width - view.inset * 2
            labels: view.labels
            busy: view.controller.loading
            emptyText: view.labels.inboxPick
        }
        InboxMessages {
            visible: view.showCard
            anchors.fill: parent
            anchors.leftMargin: view.inset
            anchors.rightMargin: view.inset
            controller: view.controller
        }
    }
    Separator {
        visible: view.showCard && !!view.card
        Layout.fillWidth: true
    }
    Caption {
        visible: view.showCard && !!view.card && (view.controller.readOnly || view.finished)
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.topMargin: Skin.space.lg
        Layout.bottomMargin: Skin.space.lg
        text: view.controller.readOnly ? view.labels.inboxReadonly : view.labels.inboxReviewed
        color: view.controller.readOnly ? Skin.colors.muted : Skin.colors.ok
    }
    InboxActions {
        visible: view.showCard && !!view.card && !view.controller.readOnly && !view.finished
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.topMargin: view.shortView ? Skin.space.tiny : Skin.space.md
        Layout.bottomMargin: view.shortView ? Skin.space.xs : view.compact ? Skin.space.lg : Skin.space.xxl
        controller: view.controller
        compact: view.compact
        shortView: view.shortView
    }
}
