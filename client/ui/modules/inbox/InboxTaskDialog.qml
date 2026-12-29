pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: popup
    required property var labels
    required property var reader
    property var boards: []
    property var board: null
    property var callback: null
    property string hint: ""
    property bool hasFiles: false
    property bool loading: false
    property bool failed: false
    property var groups: []
    property string group: ""
    targetHeight: body.implicitHeight + 2 * padding

    // У каждой новой постановки свой снимок подключений. При нескольких
    // досках требуется явный выбор, даже если одна из них основная.
    function ask(explanation, options, files, proceed) {
        hint = explanation
        boards = options
        hasFiles = files
        callback = proceed
        open()
        select(options.length === 1 ? options[0] : null)
    }

    // Справочник связан с поколением выбранной доски. Отмена чтения
    // исключает подстановку проектов от предыдущего подключения.
    function select(entry) {
        reader?.reset()
        board = entry
        group = ""
        groups = []
        failed = false
        loading = !!entry?.projects
        if (loading) {
            reader.fetch({
                module: "board",
                kind: "createOptions",
                groupsOnly: true,
                driver: board.id,
                generation: board.generation
            })
        }
    }

    onClosed: {
        callback = null
        select(null)
        boards = []
    }
    Connections {
        target: popup.reader
        function onReceived(reply) {
            if (!popup.loading) {
                return
            }
            popup.loading = false
            popup.failed = !!reply.error || !!reply.unavailable?.includes("groups")
            popup.groups = (reply.groups || [])
                .filter(row => Number.isSafeInteger(Number(row.id)) && Number(row.id) > 0)
                .map(row => ({
                    id: row.id,
                    label: row.name
                }))
        }
    }

    contentItem: ColumnLayout {
        id: body
        spacing: Skin.space.xl
        Caption {
            Layout.fillWidth: true
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
            text: popup.labels.inboxChooseBoard
        }
        Flickable {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            implicitHeight: choices.implicitHeight
            contentHeight: choices.implicitHeight
            clip: true
            ScrollBar.vertical: ScrollBar {}

            ColumnLayout {
                id: choices
                width: parent.width
                spacing: Skin.space.md
                Caption {
                    Layout.fillWidth: true
                    text: popup.hint
                    color: Skin.colors.soft
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                Repeater {
                    model: popup.boards
                    DeskButton {
                        required property var modelData
                        objectName: "inbox-board-" + modelData.id
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: modelData.name + (modelData.primary ? "  ·  " + popup.labels.boardPrimary : "")
                        alignLeft: true
                        selected: popup.board?.id === modelData.id
                        onClicked: popup.select(modelData)
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!popup.board?.projects
                    text: popup.loading ? popup.labels.loading : popup.labels.project
                    color: Skin.colors.soft
                }
                Choice {
                    objectName: "inbox-board-project"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    visible: !!popup.board?.projects
                    enabled: popup.groups.length > 0
                    label: popup.labels.project
                    items: [{
                        id: "",
                        label: popup.board?.primary ? popup.labels.inboxRuleProject
                            : popup.labels.boardNoProject
                    }].concat(popup.groups)
                    value: popup.group
                    onPicked: id => popup.group = id
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!text
                    text: [popup.failed && popup.labels.inboxProjectsUnavailable,
                        popup.hasFiles && popup.board && !popup.board.attachments
                            && popup.labels.inboxWithoutFiles]
                        .filter(Boolean).join("\n")
                    color: Skin.colors.warn
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "inbox-board-cancel"
                text: popup.labels.cancel
                onClicked: popup.close()
            }
            DeskButton {
                objectName: "inbox-board-create"
                Layout.minimumWidth: 0
                text: popup.labels.inboxTask
                primary: true
                enabled: !!popup.board && !popup.loading && !!popup.callback
                onClicked: {
                    popup.callback(popup.board, popup.group)
                    popup.close()
                }
            }
        }
    }
}
