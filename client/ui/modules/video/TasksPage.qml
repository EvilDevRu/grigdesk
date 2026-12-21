pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: root
    required property var session
    required property var prompt
    readonly property var labels: session.labels
    readonly property var destination: session.target
    readonly property var draft: session.draft || empty
    readonly property bool columns: width >= Skin.limits.videoColumns
    readonly property bool showList: width >= Skin.limits.videoSplit
    readonly property int listWidth: showList ? Math.min(width * 0.245, Skin.sizes.videoDrafts) : 0
    readonly property int evidenceWidth: columns ? Math.min(width * 0.32, Skin.sizes.videoEvidence) : 0
    readonly property bool editable: !draft.locked && !destination.writing
    readonly property int inset: showList ? Skin.space.section : Skin.space.lg
    readonly property bool batchReady: destination.ready && !destination.writing
        && !session.evidence.cutting && !!session.remaining.length
        && session.remaining.every(item => !!destination.snapshot(item))

    MeetingDraft { id: empty }

    DraftSidebar {
        visible: root.showList
        width: root.listWidth
        height: parent.height
        page: root
    }

    ColumnLayout {
        x: root.listWidth
        width: root.width - root.listWidth - root.evidenceWidth
        height: root.height
        spacing: 0

        RowLayout {
            Layout.leftMargin: root.inset
            Layout.rightMargin: root.inset
            Layout.fillWidth: true
            Layout.preferredHeight: root.showList ? Skin.sizes.heading : Skin.sizes.formRow
            spacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: root.labels.videoDraftNumber.replace("{current}", root.session.selected + 1)
                    .replace("{total}", root.session.drafts.length)
                font.pixelSize: root.showList ? Skin.text.panelTitle : Skin.text.compactTitle
                font.weight: Skin.text.bold
            }
            Repeater {
                model: root.showList ? [] : [-1, 1]
                DeskButton {
                    required property int modelData
                    flatStyle: true
                    symbol: modelData === -1 ? "back" : "forward"
                    description: modelData === -1 ? root.labels.previous : root.labels.next
                    enabled: !!root.session.drafts[root.session.selected + modelData]
                    onClicked: root.session.select(root.session.selected + modelData)
                }
            }
            DeskButton {
                objectName: "videoNewDraft"
                visible: !root.showList
                flatStyle: true
                symbol: "plus"
                description: root.labels.videoNewDraft
                enabled: !root.destination.writing
                onClicked: root.session.add(null)
            }
            DeskButton {
                flatStyle: true
                symbol: "copy"
                visible: root.showList
                description: root.labels.videoCopyTask
                onClicked: {
                    const text = root.draft.title + "\n\n" + root.draft.description
                    root.session.readers.videoFiles.copy(text)
                }
            }
            DeskButton {
                objectName: "videoRemove"
                flatStyle: true
                symbol: "trash"
                description: root.labels.videoRemove
                enabled: root.editable && root.session.evidence.cutting !== root.draft
                onClicked: root.prompt.ask("remove")
            }
        }

        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
            contentWidth: width
            contentHeight: fields.implicitHeight + root.inset
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            ScrollBar.vertical: ScrollBar {}
            Connections {
                target: root.session
                function onSelectedChanged() {
                    scroll.contentY = 0
                }
            }
            ColumnLayout {
                id: fields
                x: root.inset
                width: scroll.width - x * 2
                spacing: root.showList ? Skin.space.xxl : Skin.space.lg

                DraftForm {
                    Layout.fillWidth: true
                    page: root
                }
                Loader {
                    Layout.fillWidth: true
                    active: !root.columns
                    sourceComponent: EvidencePanel { page: root }
                }
                DeskButton {
                    visible: !root.showList && root.session.remaining.length > 1
                    text: root.labels.videoApplyAll
                    enabled: root.editable && root.destination.ready
                    Layout.fillWidth: true
                    symbol: "options"
                    onClicked: root.prompt.ask("assign")
                }
                DeskButton {
                    visible: !root.showList && root.session.remaining.length > 1
                    Layout.fillWidth: true
                    text: root.labels.videoAll + " (" + root.session.remaining.length + ")"
                    enabled: root.batchReady
                    symbol: "task"
                    onClicked: root.prompt.ask("all")
                }
            }
        }

        Caption {
            Layout.leftMargin: root.inset
            Layout.rightMargin: root.inset
            Layout.bottomMargin: Skin.space.sm
            Layout.fillWidth: true
            visible: !!root.draft.error
            text: (root.draft.error === "boardUnconfirmed" ? root.draft.createdOn + "  ·  " : "")
                + root.session.message(root.draft.error)
            color: Skin.colors.warn
            wrapMode: Text.Wrap
        }
        DeskButton {
            visible: root.draft.error === "boardUnconfirmed"
            Layout.alignment: Qt.AlignHCenter
            text: root.labels.videoChecked
            onClicked: {
                root.draft.error = ""
                root.draft.createdOn = ""
            }
        }
        Separator { Layout.fillWidth: true }
        RowLayout {
            Layout.preferredHeight: Skin.sizes.heading + Skin.space.md
            Layout.fillWidth: true
            Layout.leftMargin: root.inset
            Layout.rightMargin: root.inset
            spacing: Skin.space.lg

            DeskButton {
                flatStyle: true
                symbol: "back"
                text: root.showList ? root.labels.videoToReview : ""
                description: root.labels.videoToReview
                onClicked: root.session.go(1)
            }
            Item {
                Layout.fillWidth: true
                visible: root.showList
            }
            Caption {
                objectName: "videoCreated"
                visible: !!root.draft.created
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                color: Skin.colors.ok
                text: root.labels.videoSent + "  ·  " + root.draft.createdOn + "  #" + root.draft.created
            }
            DeskButton {
                objectName: "videoSend"
                visible: !root.draft.created
                enabled: root.editable && !root.session.evidence.cutting
                    && !!root.destination.snapshot(root.draft)
                Layout.fillWidth: !root.showList
                primary: true
                symbol: "check"
                text: root.destination.writing ? root.labels.loading : root.labels.videoCreate
                font.pixelSize: Skin.text.label
                labelWeight: Skin.text.strong
                implicitHeight: Skin.sizes.navigation
                leftPadding: Skin.space.xl
                onClicked: root.prompt.ask("send")
            }
        }
    }

    Rectangle {
        anchors.right: parent.right
        width: root.evidenceWidth
        height: parent.height
        visible: root.columns
        color: Skin.colors.side
        Separator {
            height: parent.height
            vertical: true
        }
        Flickable {
            anchors.fill: parent
            clip: true
            contentWidth: width
            contentHeight: evidence.y + evidence.height + root.inset
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            Loader {
                id: evidence
                x: root.inset
                y: root.inset
                width: Math.max(0, root.evidenceWidth - x * 2)
                active: root.columns
                sourceComponent: EvidencePanel { page: root }
            }
        }
    }
}
