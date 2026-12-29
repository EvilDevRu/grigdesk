pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: screen
    objectName: "inbox-page"
    required property var host
    required property var memory
    required property string page
    readonly property bool single: width < Skin.limits.split
    readonly property bool reading: single && !!inbox.target
    readonly property var labels: host.nav.labels
    readonly property var dialog: destination.visible ? destination : confirm.visible ? confirm : null
    readonly property alias model: inbox

    color: Skin.colors.base

    function goBack() {
        return inbox.back()
    }

    InboxState {
        id: inbox
        host: screen.host
        memory: screen.memory
        single: screen.single
        onConfirm: (title, hint, callback) => confirm.ask(title, hint, title, callback)
        onChooseBoard: (hint, boards, hasFiles, callback) =>
            destination.ask(hint, boards, hasFiles, callback)
        onCancelConfirmation: {
            confirm.close()
            destination.close()
        }
    }
    Confirmation {
        id: confirm
        labels: screen.labels
    }
    InboxTaskDialog {
        id: destination
        labels: screen.labels
        reader: inbox.desk.readers.inboxBoard ?? null
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        GridLayout {
            visible: !screen.reading
            Layout.fillWidth: true
            Layout.leftMargin: screen.single ? Skin.space.panel : Skin.space.xxl
            Layout.rightMargin: Math.max(screen.host.frameInset, Skin.space.md)
            columnSpacing: screen.single ? Skin.space.md : Skin.space.lg
            rowSpacing: 0
            RowLayout {
                Layout.row: 0
                Layout.column: 0
                Layout.minimumWidth: 0
                Layout.preferredHeight: screen.single ? Skin.sizes.formRow : Skin.sizes.heading
                spacing: Skin.space.lg
                Glyph {
                    name: "inbox"
                    size: Skin.sizes.iconTitle
                    ink: Skin.colors.accent
                }
                Caption {
                    text: screen.labels.inbox
                    font.pixelSize: Skin.text.pageTitle
                    font.weight: Skin.text.bold
                    Layout.minimumWidth: 0
                }
                Separator {
                    visible: !screen.single
                    vertical: true
                    Layout.leftMargin: Skin.space.md
                }
            }
            RowLayout {
                Layout.row: screen.single ? 1 : 0
                Layout.column: screen.single ? 0 : 1
                Layout.columnSpan: screen.single ? 4 : 1
                Layout.minimumWidth: 0
                Layout.alignment: Qt.AlignLeft
                spacing: Skin.space.md
                DeskButton {
                    objectName: "inbox-review"
                    Layout.minimumWidth: 0
                    text: screen.labels.tgReview + "   " + inbox.queue.length
                    flatStyle: true
                    tabStyle: screen.single
                    selected: !inbox.history
                    onClicked: inbox.tab(false)
                }
                DeskButton {
                    objectName: "inbox-history"
                    Layout.minimumWidth: 0
                    text: screen.labels.inboxHistory + "   " + inbox.past.length
                    flatStyle: true
                    tabStyle: screen.single
                    selected: inbox.history
                    onClicked: inbox.tab(true)
                }
            }
            Item {
                Layout.row: 0
                Layout.column: 2
                Layout.fillWidth: true
            }
            RowLayout {
                Layout.row: 0
                Layout.column: 3
                spacing: Skin.space.xs
                DeskButton {
                    objectName: "section-refresh"
                    symbol: "refresh"
                    description: screen.labels.reload
                    flatStyle: true
                    enabled: !inbox.loading && !inbox.writer.running
                    onClicked: inbox.reload()
                }
                PanelActions {
                    host: screen.host
                }
            }
        }
        Separator {
            visible: !screen.reading
            Layout.fillWidth: true
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            spacing: 0

            InboxDirectory {
                controller: inbox
                visible: !screen.reading
                Layout.fillWidth: screen.single
                Layout.preferredWidth: Math.min(Skin.sizes.inboxDirectory,
                    Math.max(Skin.sizes.inboxMinDirectory, screen.width * 0.31))
                Layout.minimumWidth: 0
                Layout.minimumHeight: 0
                Layout.fillHeight: true
            }
            Separator {
                visible: !screen.single
                vertical: true
                Layout.fillHeight: true
            }
            InboxDetail {
                controller: inbox
                visible: !screen.single || screen.reading
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                Layout.minimumHeight: 0
            }
        }
    }
}
