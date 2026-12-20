pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Item {
    id: message
    required property var desk
    required property Pages pages
    required property int index
    required property string role
    required property string text
    required property string files
    required property string tools
    required property string changed
    required property string actualModel
    required property string effort
    required property double sentAt
    required property bool hit
    readonly property bool mine: role === "user"
    readonly property var commands: role === "assistant" && desk.sshAvailable
        ? Format.excerpts("terminal", text) : []
    readonly property bool rich: !mine && role === "assistant"
        && prefs.markdown && /[*#_`]|\n|\[/.test(text)
    readonly property var prefs: desk.appearance
    readonly property var labels: desk.labels
    readonly property string dateKey: desk.day(sentAt)
    readonly property bool stamp: !!sentAt && prefs.time
    readonly property bool newDay: stamp && (index === 0
        || !Format.sameDate(sentAt, pages.get(index - 1)?.sentAt || 0))
    readonly property bool latest: index === pages.count - 1
    height: bubble.height + (newDay ? 44 : 0)

    HoverHandler { id: hover }
    RowLayout {
        width: parent.width
        visible: message.newDay
        spacing: Skin.space.sidebar
        Separator {
            Layout.fillWidth: true
        }
        Caption {
            text: message.dateKey === "earlier" ? Format.date(message.sentAt)
                : message.labels[message.dateKey]
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Separator {
            Layout.fillWidth: true
        }
    }
    Rectangle {
        id: bubble
        y: message.newDay ? 44 : 0
        anchors.right: parent.right
        anchors.rightMargin: Skin.space.tiny
        width: message.mine ? Math.min(message.width * 0.88, message.width - 39,
            Math.max(100, body.implicitWidth,
            filesText.implicitWidth) + 36 + (time.visible ? time.implicitWidth + 14 : 0)) : message.width - 3
        height: block.implicitHeight + (message.mine ? 24 : 6)
        radius: Skin.radius.message
        color: message.mine ? Skin.colors.bubble : "transparent"
        border.color: message.hit ? Skin.colors.accent : "transparent"

        ColumnLayout {
            id: block
            anchors.centerIn: parent
            width: parent.width - (message.mine ? 32 : 12)
            spacing: Skin.space.message
            RowLayout {
                visible: !message.mine
                Layout.fillWidth: true
                spacing: Skin.space.inlineGap
                Rectangle {
                    implicitWidth: 24
                    implicitHeight: 24
                    color: Skin.colors.active
                    radius: Skin.radius.badge
                    Glyph {
                        anchors.centerIn: parent
                        name: "spark"
                        ink: Skin.colors.accent
                        size: Skin.sizes.iconSmall
                    }
                }
                Caption {
                    Layout.maximumWidth: block.width * 0.58
                    text: message.actualModel || message.desk.selected?.modelRef?.provider
                        || message.labels.assistant
                    color: message.role === "error" ? Skin.colors.warn : Skin.colors.ink
                    font.pixelSize: Skin.text.label
                    font.weight: Skin.text.strong
                }
                Caption {
                    visible: message.stamp
                    text: Format.time(message.sentAt)
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Item { Layout.fillWidth: true }
            }
            Caption {
                Layout.fillWidth: true
                visible: !!message.tools
                text: message.tools
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.panel
                TextEdit {
                    id: body
                    Layout.fillWidth: true
                    font.family: Skin.text.family
                    font.weight: Skin.text.regular
                    font.pixelSize: message.prefs.size
                    color: Skin.colors.ink
                    readOnly: true
                    selectByMouse: true
                    wrapMode: TextEdit.Wrap
                    selectionColor: Skin.colors.accent
                    selectedTextColor: Skin.colors.accentInk
                    onLinkActivated: link => {
                        if (message.desk.localMode && !message.desk.readers.history.openWebLink(link)) {
                            message.desk.events.problem("invalid", false)
                        }
                    }
                    textFormat: message.rich ? TextEdit.RichText : TextEdit.PlainText
                    text: message.rich ? message.desk.readers.history.markdown(message.text,
                        message.prefs.size) : message.text || message.labels.empty
                }
                Caption {
                    id: time
                    visible: message.mine && message.stamp
                    Layout.alignment: Qt.AlignBottom
                    text: Format.time(message.sentAt)
                    color: Skin.colors.soft
                    font.pixelSize: Skin.text.meta
                }
            }
            Caption {
                id: filesText
                Layout.fillWidth: true
                visible: !!message.files
                text: message.files
                color: Skin.colors.accent
                wrapMode: Text.Wrap
            }
            Repeater {
                model: message.commands
                delegate: RowLayout {
                    id: snippet
                    required property int index
                    required property string modelData
                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    DeskButton {
                        objectName: "ssh-stage-" + message.index + "-" + snippet.index
                        flatStyle: true
                        symbol: "ssh"
                        text: message.labels.sshStage
                        font.pixelSize: Skin.text.caption
                        onClicked: message.desk.events.stageCommand(snippet.modelData)
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: message.commands.length > 1 ? snippet.modelData.split("\n")[0] : ""
                        font.pixelSize: Skin.text.caption
                        font.family: Skin.text.mono
                        color: Skin.colors.muted
                    }
                }
            }
            DeskButton {
                objectName: "editor-turn-" + message.index
                Layout.maximumWidth: block.width
                readonly property var dir: message.desk.selected?.workdir
                readonly property var paths: message.changed ? message.changed.split("\n") : []
                visible: paths.length > 0 && dir?.kind === "project"
                symbol: "split"
                text: message.labels.editorTurnCount.replace("{count}", paths.length)
                description: message.labels.editorTurnOpen
                onClicked: message.desk.events.editorChanges({
                    project: dir.projectId,
                    repo: dir.repoKey || "",
                    root: dir.worktreePath || "",
                    paths
                })
            }
            CopyAction {
                visible: !message.mine && message.latest
                text: copied.running ? message.labels.copied : message.labels.copy
                font.pixelSize: Skin.text.caption
            }
        }
        CopyAction {
            visible: message.mine || !message.latest
            opacity: hover.hovered || Skin.touch || visualFocus || copied.running ? 1 : 0
            x: message.mine ? -width - 1 : parent.width - width - 8
            y: message.mine ? (parent.height - height) / 2 : 1
        }
    }
    Timer {
        id: copied
        interval: Skin.motion.copied
    }
    component CopyAction: DeskButton {
        flatStyle: true
        implicitHeight: Skin.touch ? 36 : 25
        symbol: copied.running ? "check" : "copy"
        iconSize: Skin.sizes.iconSmall
        description: message.labels.copy
        onClicked: {
            message.desk.readers.history.copy(message.text)
            copied.restart()
        }
    }
}
