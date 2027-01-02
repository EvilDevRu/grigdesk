pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: dialog

    required property var session
    readonly property var labels: session.labels
    property string title: ""
    property string patch: ""
    property string failure: ""
    property bool truncated: false
    readonly property var lines: patch ? patch.split("\n") : []

    targetWidth: Skin.limits.editorSplit
    targetHeight: Skin.limits.dock

    /**
     * Модальное окно занимает канал палитры только пока оно открыто.
     * Общий обзор не заменяет сравнение файла, индекс или черновик коммита.
     */
    function show(target) {
        title = target.title + " · " + target.paths.length
        patch = ""
        truncated = false
        failure = ""
        open()
        session.request(session.palette, "patch", {section: target.section, paths: target.paths}, data => {
            truncated = data.truncated
            patch = data.patch
            list.positionViewAtBeginning()
        }, error => failure = error)
    }

    onClosed: {
        session.palette.reset()
        patch = ""
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.md
        RowLayout {
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: dialog.title
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "editor-patch-copy"
                description: dialog.labels.copy
                symbol: copied.running ? "check" : "copy"
                enabled: !!dialog.patch
                flatStyle: true
                onClicked: {
                    dialog.session.readers.editorScope.copy(dialog.patch)
                    copied.restart()
                }
                Timer {
                    id: copied
                    interval: Skin.motion.details
                }
            }
            DeskButton {
                objectName: "editor-patch-close"
                symbol: "close"
                description: dialog.labels.close
                flatStyle: true
                onClicked: dialog.close()
            }
        }
        Caption {
            visible: dialog.truncated
            Layout.fillWidth: true
            text: dialog.labels.editorPatchLimit
            color: Skin.colors.pending
            wrapMode: Text.Wrap
        }
        StateMessage {
            Layout.fillWidth: true
            Layout.fillHeight: true
            labels: dialog.labels
            visible: !dialog.lines.length
            busy: dialog.session.palette.busy
            failure: dialog.failure
            emptyText: labels.editorNoText
        }
        ListView {
            id: list
            objectName: "editor-patch"
            visible: !!count
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            model: dialog.lines
            ScrollBar.vertical: ScrollBar {}
            delegate: Rectangle {
                id: row
                required property string modelData
                readonly property bool header: modelData.startsWith("diff --git ")
                readonly property bool hunk: modelData.startsWith("@@")
                readonly property bool added: modelData.startsWith("+")
                readonly property bool removed: modelData.startsWith("-")
                readonly property color ink: added ? Skin.colors.ok : removed ? Skin.colors.warn
                    : hunk ? Skin.colors.accent : Skin.colors.ink

                width: list.width
                height: Math.max(line.implicitHeight, Skin.sizes.iconSmall) + 2 * Skin.space.tiny
                color: header ? Skin.colors.active : added || removed || hunk
                    ? Qt.alpha(ink, 0.1) : "transparent"
                Caption {
                    id: line
                    anchors.fill: parent
                    anchors.leftMargin: Skin.space.sm
                    anchors.rightMargin: Skin.space.lg
                    font.family: dialog.session.desk.appearance.editorFont || Skin.text.mono
                    font.pixelSize: Skin.text.caption
                    font.weight: row.header ? Skin.text.strong : Skin.text.regular
                    color: row.ink
                    text: row.modelData
                    wrapMode: Text.WrapAnywhere
                    elide: Text.ElideNone
                }
            }
        }
    }
}
