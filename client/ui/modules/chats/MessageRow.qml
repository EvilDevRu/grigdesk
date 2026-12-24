pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Item {
    id: row
    required property var desk
    required property Pages pages
    required property int index
    required property string role
    required property string text
    required property var files
    required property var progress
    required property int actionCount
    required property bool failedAction
    required property int dropped
    required property bool opened
    required property bool stopped
    required property string changed
    required property string modelName
    required property string provider
    required property string actualModel
    required property double sentAt
    required property double startedAt
    required property bool hit
    required property int stepHit

    readonly property bool mine: role === "user"
    readonly property bool narrow: width < Skin.limits.conversation
    readonly property bool hovering: hover.hovered
    readonly property bool failed: role === "error"
    readonly property var prefs: desk.appearance
    readonly property var labels: desk.labels
    readonly property string dateKey: desk.day(sentAt)
    readonly property bool stamp: !!sentAt && prefs.time
    readonly property bool newDay: stamp && startsDay()
    readonly property bool latest: index === pages.count - 1
    readonly property int inset: narrow || failed ? 0 : Skin.sizes.avatar + Skin.space.lg

    signal interacted()
    signal reveal(Item target)
    signal reply(string source)

    objectName: "message-" + index
    height: bubble.y + bubble.height

    /**
     * У старых ответов и служебных записей может не быть времени.
     * Сравниваем с предыдущей датированной репликой, чтобы не повторять разделитель.
     */
    function startsDay() {
        for (let i = index - 1; i >= 0; --i) {
            const previous = pages.get(i)?.sentAt
            if (previous) {
                return !Format.sameDate(sentAt, previous)
            }
        }
        return true
    }

    HoverHandler {
        id: hover
    }
    RowLayout {
        id: day
        width: parent.width
        visible: row.newDay
        spacing: Skin.space.sidebar
        Separator {
            Layout.fillWidth: true
        }
        Caption {
            text: row.dateKey === "earlier" ? Format.date(row.sentAt) : row.labels[row.dateKey]
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Separator {
            Layout.fillWidth: true
        }
    }

    Rectangle {
        id: bubble
        y: row.newDay ? day.implicitHeight + Skin.space.xxl : 0
        anchors.right: parent.right
        anchors.rightMargin: Skin.space.xs
        readonly property int pad: row.mine || row.failed ? Skin.space.panel : Skin.space.tiny
        width: Math.max(0, row.mine ? Math.min(row.width * 0.9, row.width - Skin.sizes.button,
            (contents.item?.natural || 0) + pad * 2) : row.width - Skin.space.xs)
        height: contents.implicitHeight + (row.mine || row.failed ? 2 * Skin.space.lg : 0)
        radius: Skin.radius.message
        bottomRightRadius: row.mine ? Skin.radius.xs : radius
        color: row.mine ? Skin.colors.bubble : row.failed ? Qt.alpha(Skin.colors.warn, 0.05)
            : row.hit ? Skin.colors.active : "transparent"
        border.color: row.hit ? Skin.colors.accent : row.mine ? Qt.alpha(Skin.colors.accent, 0.19)
            : row.failed ? Qt.alpha(Skin.colors.warn, 0.32) : "transparent"

        Loader {
            id: contents
            anchors.centerIn: parent
            width: Math.max(0, parent.width - bubble.pad * 2)
            sourceComponent: row.mine ? question : response
        }
        MessageCopy {
            visible: row.mine && !!row.text
            opacity: row.hovering || Skin.touch || visualFocus || hovered ? 1 : 0
            x: -width - Skin.space.xs
            anchors.verticalCenter: parent.verticalCenter
            desk: row.desk
            source: row.text
        }
    }

    Component {
        id: question
        Column {
            id: user
            readonly property int natural: Math.max(Math.ceil(body.implicitWidth) + Skin.space.micro
                + (clock.visible ? Math.ceil(clock.implicitWidth) + Skin.space.panel : 0),
                row.files.count ? Skin.sizes.chatFiles : 0)
            spacing: Skin.space.md
            RowLayout {
                width: user.width
                spacing: Skin.space.panel
                MessageText {
                    id: body
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    desk: row.desk
                    text: row.text || (row.files.count ? "" : row.labels.empty)
                    visible: !!text
                }
                Caption {
                    id: clock
                    Layout.alignment: Qt.AlignBottom
                    visible: row.stamp
                    text: Format.time(row.sentAt)
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
            MessageFiles {
                width: user.width
                visible: !!row.files.count
                desk: row.desk
                files: row.files
            }
        }
    }

    Component {
        id: response
        ColumnLayout {
            id: answer
            spacing: Skin.space.message
            MessageAgent {
                Layout.fillWidth: true
                message: row
            }
            MessageProgress {
                Layout.leftMargin: row.inset
                Layout.fillWidth: true
                visible: !!row.progress.count || !!row.dropped
                message: row
            }
            MessageBody {
                Layout.fillWidth: true
                Layout.leftMargin: row.inset
                Layout.topMargin: Skin.space.xs
                visible: !!source
                desk: row.desk
                source: row.text || (row.files.count || row.progress.count ? "" : row.labels.empty)
                rich: row.role === "assistant" && row.prefs.markdown
                commandKey: row.role === "assistant" ? String(row.index) : ""
                onInteracted: row.interacted()
            }
            MessageFiles {
                Layout.leftMargin: row.inset
                Layout.fillWidth: true
                visible: !!row.files.count
                desk: row.desk
                files: row.files
            }
            Caption {
                Layout.leftMargin: row.inset
                visible: row.stopped || row.failed && !!row.provider
                text: row.stopped ? row.labels.chatStopped : row.labels.chatError
                font.pixelSize: Skin.text.caption
                color: row.failed ? Skin.colors.warn : Skin.colors.pending
            }
            DeskButton {
                objectName: "editor-turn-" + row.index
                Layout.leftMargin: row.inset
                Layout.maximumWidth: answer.width - row.inset
                readonly property var dir: row.desk.selected?.workdir
                readonly property var paths: row.changed ? row.changed.split("\n") : []
                visible: paths.length > 0 && dir?.kind === "project"
                symbol: "split"
                text: row.labels.editorTurnCount.replace("{count}", paths.length)
                description: row.labels.editorTurnOpen
                onClicked: row.desk.events.editorChanges({
                    project: dir.projectId,
                    repo: dir.repoKey || "",
                    root: dir.worktreePath || "",
                    paths
                })
            }
            Row {
                Layout.leftMargin: Math.max(0, row.inset - Skin.space.compact)
                Layout.maximumWidth: Math.max(0, answer.width - row.inset)
                visible: !!row.text && row.latest
                spacing: Skin.space.sm
                MessageCopy {
                    objectName: "copyMessage-" + row.index
                    desk: row.desk
                    source: row.text
                    withText: true
                }
                DeskButton {
                    objectName: "replyMessage-" + row.index
                    visible: !row.desk.selected?.archived && !row.desk.session.posting
                        && row.role === "assistant"
                    implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatarSmall
                    flatStyle: true
                    symbol: "reply"
                    iconSize: Skin.sizes.iconSmall
                    text: row.labels.chatReply
                    description: row.labels.chatQuote
                    font.pixelSize: Skin.text.caption
                    onClicked: row.reply(row.text)
                }
            }
        }
    }
}
