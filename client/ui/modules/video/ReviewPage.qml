pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: root
    required property var session
    required property bool expanded
    readonly property var labels: session.labels
    readonly property bool narrow: width < Skin.limits.videoSplit
    readonly property bool shortView: height < Skin.limits.videoShort
    readonly property bool compact: narrow && height < Skin.limits.videoCompact
    readonly property int inset: narrow ? Skin.space.lg : Skin.space.section
    readonly property int split: narrow || expanded ? width : Math.floor(width * 0.624)
    readonly property int heading: shortView ? 0 : narrow ? Skin.sizes.navigation : Skin.sizes.heading
    readonly property int footer: narrow && !expanded && !compact ? Skin.sizes.heading : 0
    signal expand()

    RowLayout {
        x: root.inset
        width: root.split - x * 2
        height: root.heading
        visible: !root.expanded && !root.shortView
        spacing: Skin.space.md
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: root.session.name
            font.pixelSize: root.narrow ? Skin.text.title : Skin.text.pageTitle
            font.weight: Skin.text.bold
        }
        DeskButton {
            objectName: "videoParts"
            flatStyle: true
            symbol: "clip"
            text: root.narrow ? "" : root.session.countText(root.session.queue.parts.length,
                root.labels.videoFileOne, root.labels.videoFileFew, root.labels.videoFileMany)
            description: root.labels.videoFiles
            onClicked: root.session.go(0)
        }
    }

    MeetingPlayer {
        id: player
        objectName: "meetingPlayer"
        session: root.session
        expanded: root.expanded
        onExpand: root.expand()
        x: expanded ? 0 : root.inset
        y: expanded ? 0 : root.heading
        width: root.split - x * 2
        readonly property real available: root.height - y - root.footer
        readonly property real budget: root.narrow ? available * 0.49
            : available - Math.min(available * 0.39, Skin.sizes.heading + Skin.sizes.videoDraft * 3
                + Skin.space.section)
        height: expanded ? root.height : hidePicture ? controlHeight
            : Math.min(width * 9 / 16 + controlHeight, budget)
        hidePicture: !expanded && (budget < controlHeight + Skin.sizes.videoPoster)
        hideTrack: !expanded && root.compact
    }

    ReviewDrafts {
        x: root.inset
        y: player.y + player.height + Skin.space.md
        width: root.split - x * 2
        height: Math.max(0, root.height - y - Skin.space.md)
        visible: !root.narrow && !root.expanded
        session: root.session
    }

    TranscriptPanel {
        x: root.narrow ? 0 : root.split
        y: root.narrow ? player.y + player.height + Skin.space.sm : 0
        width: root.width - x
        height: Math.max(0, root.height - y - root.footer)
        visible: !root.expanded
        session: root.session
        narrow: root.narrow
    }

    Rectangle {
        width: parent.width
        height: root.footer
        anchors.bottom: parent.bottom
        visible: !!height
        color: Skin.colors.side
        Separator { width: parent.width }
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: root.inset
            anchors.rightMargin: root.inset
            spacing: Skin.space.md
            DeskButton {
                visible: !root.session.planning && (!!action.count || action.suggest)
                enabled: !root.session.target.writing
                symbol: "plus"
                description: root.labels.videoNewDraft
                onClicked: root.session.add(null)
            }
            DraftAction {
                id: action
                Layout.fillWidth: true
                session: root.session
            }
        }
    }
}
