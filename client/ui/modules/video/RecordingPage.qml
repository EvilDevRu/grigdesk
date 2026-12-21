pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import QtQuick.Dialogs
import "../../components"
import "../../theme"

Item {
    id: root
    required property var session
    readonly property var labels: session.labels
    readonly property var queue: session.queue
    readonly property bool narrow: width < Skin.limits.videoSplit
    readonly property int inset: narrow ? Skin.space.xl : Skin.space.section
    property bool editing: false

    FileDialog {
        id: picker
        title: root.labels.videoBrowse
        fileMode: FileDialog.OpenFiles
        onAccepted: root.queue.inspect(selectedFiles)
    }

    Flickable {
        id: scroll
        width: parent.width
        height: parent.height - footer.height
        clip: true
        contentWidth: width
        contentHeight: form.height + form.y + root.inset
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}

        ColumnLayout {
            id: form
            width: Math.min(scroll.width - root.inset * 2, Skin.sizes.meetingWidth)
            x: (scroll.width - width) / 2
            y: root.narrow ? root.inset : Math.max(root.inset, (scroll.height - height) / 2 - root.inset)
            spacing: root.narrow ? Skin.space.lg : Skin.space.xl

            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.sm

                Caption {
                    visible: !root.editing
                    Layout.maximumWidth: form.width - Skin.sizes.button - Skin.space.lg
                    text: root.session.title.trim() || root.labels.videoNew
                    font.pixelSize: root.narrow ? Skin.text.title : Skin.text.dialogTitle
                    font.weight: Skin.text.bold
                }
                Search {
                    id: title
                    objectName: "videoTitle"
                    visible: root.editing
                    Layout.fillWidth: true
                    text: root.session.title
                    placeholderText: root.labels.videoTitle
                    clearLabel: root.labels.clear
                    searchIcon: false
                    font.pixelSize: Skin.text.panelTitle
                    onTextEdited: root.session.title = text
                    onCleared: root.session.title = ""
                    onAccepted: root.editing = false
                }
                DeskButton {
                    id: edit
                    objectName: "videoRename"
                    symbol: root.editing ? "check" : "edit"
                    flatStyle: true
                    description: root.editing ? root.labels.boardApply : root.labels.rename
                    onClicked: {
                        root.editing = !root.editing
                        if (root.editing) {
                            title.forceActiveFocus()
                            title.selectAll()
                        }
                    }
                }
                Item {
                    Layout.fillWidth: true
                    visible: !root.editing
                }
            }

            Caption {
                Layout.fillWidth: true
                wrapMode: Text.Wrap
                color: Skin.colors.muted
                font.pixelSize: Skin.text.label
                text: root.session.demo ? root.labels.videoDemo : root.labels.videoIntro
            }

            GridLayout {
                Layout.fillWidth: true
                Layout.topMargin: root.narrow ? 0 : Skin.space.md
                columns: root.narrow ? 1 : 3
                columnSpacing: Skin.space.gutter
                rowSpacing: Skin.space.xl

                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.alignment: Qt.AlignTop
                    Layout.preferredWidth: root.narrow ? form.width : form.width * 0.59
                    spacing: Skin.space.lg
                    UploadArea {
                        Layout.fillWidth: true
                        visible: !root.session.demo && !root.queue.started
                            && (!root.narrow || !root.queue.parts.length)
                        session: root.session
                        onBrowse: picker.open()
                    }
                    RowLayout {
                        visible: !!root.queue.parts.length
                        Layout.topMargin: !root.narrow && !root.session.demo && !root.queue.started
                            ? Skin.space.xl : 0
                        Layout.fillWidth: true
                        Caption {
                            Layout.fillWidth: true
                            font.pixelSize: Skin.text.compactTitle
                            font.weight: Skin.text.strong
                            text: root.labels.videoFiles
                        }
                        Caption {
                            color: Skin.colors.soft
                            text: root.queue.parts.length + "  ·  " + root.session.size(root.queue.bytes)
                        }
                    }
                    Repeater {
                        model: root.queue.parts
                        RecordingRow {
                            Layout.fillWidth: true
                            session: root.session
                        }
                    }
                    DeskButton {
                        Layout.fillWidth: true
                        visible: root.narrow && !!root.queue.parts.length && root.queue.editable
                        symbol: "plus"
                        text: root.labels.videoAddFiles
                        onClicked: picker.open()
                    }
                    Caption {
                        Layout.fillWidth: true
                        visible: root.queue.editable && root.queue.parts.length > 1
                        text: root.labels.videoOrder
                        color: Skin.colors.muted
                        wrapMode: Text.Wrap
                    }
                    Caption {
                        Layout.fillWidth: true
                        visible: !!root.queue.error
                        text: root.session.message(root.queue.error)
                        wrapMode: Text.Wrap
                        color: Skin.colors.warn
                    }
                }

                Separator {
                    vertical: !root.narrow
                    Layout.fillWidth: root.narrow
                    Layout.fillHeight: !root.narrow
                }

                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.alignment: Qt.AlignTop
                    Layout.preferredWidth: root.narrow ? form.width : form.width * 0.35
                    spacing: Skin.space.xl
                    PlanOptions {
                        Layout.fillWidth: true
                        session: root.session
                    }
                    Separator {
                        visible: !root.narrow
                        Layout.fillWidth: true
                        Layout.topMargin: Skin.space.md
                        Layout.bottomMargin: Skin.space.lg
                    }
                    RecordingAction {
                        visible: !root.narrow
                        Layout.fillWidth: true
                        session: root.session
                    }
                    Caption {
                        Layout.fillWidth: true
                        horizontalAlignment: Text.AlignHCenter
                        wrapMode: Text.Wrap
                        visible: !root.narrow && !root.queue.ready
                        text: root.labels.videoLeave
                        color: Skin.colors.muted
                    }
                }
            }
        }
    }

    Rectangle {
        id: footer
        anchors.bottom: parent.bottom
        width: parent.width
        height: root.narrow ? action.implicitHeight + root.inset * 2 : 0
        visible: root.narrow
        color: Skin.colors.side
        Separator { width: parent.width }
        RecordingAction {
            id: action
            anchors.centerIn: parent
            width: parent.width - root.inset * 2
            session: root.session
        }
    }
}
